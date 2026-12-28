/**
 * Hook Bridge - Adapts Ensemble PreToolUse/PostToolUse hooks to OpenCode's
 * typed hook API (tool.execute.before / tool.execute.after).
 *
 * This module is the runtime component that executes at plugin load time in
 * OpenCode. It parses Ensemble hooks.json structures, matches tool names,
 * bridges environment variables, and handles hook blocking behavior.
 *
 * Task IDs: OC-S2-HK-001 through OC-S2-HK-007
 *
 * @module ensemble-opencode/hooks/bridge
 * @see {@link https://github.com/Sunstone-Partners/ensemble}
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

// ---------------------------------------------------------------------------
// OC-S2-HK-007: Unmapped OpenCode hooks for future expansion
// ---------------------------------------------------------------------------
/**
 * OpenCode hook points that could be mapped in the future but are currently
 * out of scope. These hooks have no direct Ensemble equivalent.
 *
 * Potential future mappings:
 * - chat.params: Could map to model hint overrides from agent YAML
 * - shell.env: Could inject Ensemble-specific env vars into shell tools
 * - permission.ask: Could bridge Ensemble's PermissionRequest hooks
 * - command.execute.before: Could bridge Ensemble's UserPromptSubmit hooks
 * - tool.definition: Could modify tool descriptions based on Ensemble config
 * - chat.message: Could bridge message event logging
 * - experimental.chat.system.transform: Could inject Ensemble agent prompts
 */
const UNMAPPED_OPENCODE_HOOKS = [
  'chat.params',
  'chat.headers',
  'chat.message',
  'shell.env',
  'permission.ask',
  'command.execute.before',
  'tool.definition',
  'auth',
  'config',
  'event',
  'experimental.chat.messages.transform',
  'experimental.chat.system.transform',
  'experimental.session.compacting',
  'experimental.text.complete',
];

// ---------------------------------------------------------------------------
// Hook points that can be bridged from Ensemble to OpenCode
// ---------------------------------------------------------------------------
const BRIDGEABLE_HOOK_POINTS = ['PreToolUse', 'PostToolUse'];

// ---------------------------------------------------------------------------
// OC-S2-HK-003/004: Tool name matcher
// ---------------------------------------------------------------------------

/**
 * Tests whether a tool name matches a hook matcher pattern.
 *
 * Matcher patterns follow Ensemble conventions:
 * - Exact string match: "Task" matches the tool "Task" and OpenCode's lower-case "task" (a tool matches under its own
 *   name or its Claude-cased name; OpenCode's "shell" is Claude's "Bash"), and nothing else
 * - Wildcard: "*" matches any tool name
 * - Regex with pipe: "Bash|mcp__.*" matches "Bash" or any mcp__ prefixed tool
 * - undefined/null treated as wildcard (matches everything)
 *
 * @param {string|undefined|null} matcher - The pattern from hooks.json
 * @param {string} toolName - The actual tool name from OpenCode
 * @returns {boolean} True if the tool name matches the pattern
 */
function matchToolName(matcher, toolName) {
  // Null/undefined matcher = wildcard
  if (matcher == null) return true;
  if (matcher === '*') return true;

  // Matchers are written with Claude Code's tool names (`Bash|Write|Edit|MultiEdit`); OpenCode names its tools in
  // lower case (`bash`, `write`). A tool matches under its own name or its Claude name, so the shipped guard hooks
  // reach an OpenCode call.
  const claude = claudeToolName(toolName);
  if (claude && claude !== toolName) return matchesExactly(matcher, toolName) || matchesExactly(matcher, claude);
  return matchesExactly(matcher, toolName);
}

function matchesExactly(matcher, toolName) {
  // Check for regex-style pattern (contains pipe or regex chars)
  if (matcher.includes('|') || matcher.includes('.*') || matcher.includes('[')) {
    try {
      const regex = new RegExp('^(?:' + matcher + ')$');
      return regex.test(toolName);
    } catch (_e) {
      // If regex is invalid, fall back to exact match
      return matcher === toolName;
    }
  }

  // Exact match
  return matcher === toolName;
}

// ---------------------------------------------------------------------------
// OC-S2-HK-005: Environment variable bridging
// ---------------------------------------------------------------------------

/**
 * Builds the environment variables that Ensemble hook scripts expect.
 *
 * Maps OpenCode hook context to Ensemble's shell environment:
 * - input.tool -> TOOL_NAME
 * - (no TOOL_INPUT: the guard reads the call from its stdin payload, and a large argument in the environment makes the spawn fail with E2BIG)
 * - pluginRoot -> CLAUDE_PLUGIN_ROOT
 * - input.output -> TOOL_OUTPUT (PostToolUse only)
 *
 * @param {object} input - The OpenCode hook input context
 * @param {string} input.tool - Tool name
 * @param {object} [input.args] - Tool arguments
 * @param {string} [input.output] - Tool output (PostToolUse only)
 * @param {string} pluginRoot - Path to the Ensemble plugin directory
 * @returns {object} Environment variables for the hook subprocess
 */
function buildHookEnv(input, pluginRoot) {
  const env = {
    TOOL_NAME: input.tool || '',
    CLAUDE_PLUGIN_ROOT: pluginRoot,
  };

  // Guards off-switch (TRD-002): forward explicitly so it survives any env filtering.
  if (process.env.ENSEMBLE_GUARDS !== undefined) {
    env.ENSEMBLE_GUARDS = process.env.ENSEMBLE_GUARDS;
  }

  if (input.output !== undefined && input.output !== null) {
    env.TOOL_OUTPUT = String(input.output);
  }

  return env;
}

// OpenCode's lower-case tool names whose Claude name is not just the first letter upper-cased.
const CLAUDE_TOOL_NAMES = {
  multiedit: 'MultiEdit',
  webfetch: 'WebFetch',
  websearch: 'WebSearch',
  notebookedit: 'NotebookEdit',
  todowrite: 'TodoWrite',
  shell: 'Bash', // the name OpenCode's shell tool carries in newer releases
  patch: 'Edit', // OpenCode's earlier patch tool; same `patchText` argument
  apply_patch: 'Edit', // the patch tool some models use instead of edit/write; it names its files inside `patchText`
};

/**
 * The files an `apply_patch` call touches, read from its `patchText` (`*** Add File: p`, `*** Update File: p`,
 * `*** Delete File: p`, `*** Move to: p`). The guards judge one `file_path`, so a path naming the trust store is
 * preferred (that is the rule keyed on it); otherwise the first.
 */
function patchTargetPath(patchText) {
  if (typeof patchText !== 'string') return undefined;
  const paths = [];
  const re = /^\*\*\* (?:Add File|Update File|Delete File|Move to):[ \t]*(.+?)[ \t]*$/gm;
  let m;
  while ((m = re.exec(patchText)) !== null) paths.push(m[1]);
  return paths.find((p) => /trusted-hook/i.test(p)) || paths[0];
}

/**
 * Maps an OpenCode (lowercase) tool name to the Claude-style name guards read.
 * @param {string} tool
 * @returns {string}
 */
function claudeToolName(tool) {
  if (typeof tool !== 'string' || !tool) return '';
  const known = CLAUDE_TOOL_NAMES[tool.toLowerCase()];
  if (known) return known;
  return tool.charAt(0).toUpperCase() + tool.slice(1);
}

/**
 * The directory the guard judges a call in. OpenCode's shell tool takes an optional `workdir` and runs the command there, so
 * the guard must read the branch and config of THAT directory: a `git commit` or `git push` aimed at another repository
 * would otherwise be judged against the project folder. A relative `workdir` resolves against the project folder (the
 * call's own `cwd` when it has one), as OpenCode does; an absolute one is used as is. Only the shell tool carries it.
 */
function hookCwd(src, args, projectDir) {
  const base = typeof src.cwd === 'string' && src.cwd ? src.cwd : (typeof projectDir === 'string' && projectDir ? projectDir : process.cwd());
  if (claudeToolName(src.tool) === 'Bash' && typeof args.workdir === 'string' && args.workdir.trim()) {
    return path.resolve(base, args.workdir);
  }
  return base;
}

/**
 * Builds the Claude-shaped JSON payload that guard hooks read from stdin
 * (`readInput()` in packages/guards). Without it every guard rule fails open.
 *
 * @param {object} input - The OpenCode hook input context
 * @param {string} [hookEventName='PreToolUse']
 * @param {string} [projectDir] - The project directory the host gave the plugin; used when the call carries no cwd
 *   (OpenCode's tool hook input has none), so the guards find the project's config and not the host's cwd.
 * @returns {string} JSON text for the hook's stdin
 */
function buildHookStdin(input, hookEventName, projectDir) {
  const src = input && typeof input === 'object' ? input : {};
  const args = src.args && typeof src.args === 'object' ? src.args : {};
  // OpenCode's edit and write tools name their target `filePath`; the guards read the Claude name `file_path`
  // (the trust-self-accept rule matches on it). `filePath` is the one OpenCode's tool acts on, so it wins over any
  // `file_path` the call also carries (a decoy there must not hide the real target); the rest of the args stay as they came.
  const patched = claudeToolName(src.tool) === 'Edit' && typeof args.patchText === 'string' ? patchTargetPath(args.patchText) : undefined;
  const toolInput = typeof args.filePath === 'string'
    ? { ...args, file_path: args.filePath }
    : patched ? { ...args, file_path: patched } : args;
  const payload = {
    hook_event_name: hookEventName || 'PreToolUse',
    tool_name: claudeToolName(src.tool),
    tool_input: toolInput,
    cwd: hookCwd(src, args, projectDir),
  };
  if (src.output !== undefined && src.output !== null) {
    payload.tool_response = String(src.output);
  }
  return JSON.stringify(payload);
}

// ---------------------------------------------------------------------------
// OC-S2-HK-002: hooks.json parsing
// ---------------------------------------------------------------------------

/**
 * Discovers all hooks.json files in the packages directory.
 *
 * @param {string} rootDir - Root directory of the Ensemble monorepo
 * @returns {Array<{filePath: string, packageDir: string}>} Discovered hook files
 */
function discoverHooksFiles(rootDir) {
  const packagesDir = path.join(rootDir, 'packages');
  const results = [];

  if (!fs.existsSync(packagesDir)) return results;

  const packages = fs.readdirSync(packagesDir, { withFileTypes: true });
  for (const pkg of packages) {
    if (!pkg.isDirectory()) continue;
    const hooksPath = path.join(packagesDir, pkg.name, 'hooks', 'hooks.json');
    if (fs.existsSync(hooksPath)) {
      results.push({
        filePath: hooksPath,
        packageDir: path.join(packagesDir, pkg.name),
      });
    }
  }

  return results;
}

/**
 * Parses a hooks.json object and extracts bridgeable hook entries.
 *
 * Only PreToolUse and PostToolUse hooks are bridged. Other Ensemble hook
 * points (UserPromptSubmit, PermissionRequest) are not mapped.
 *
 * @param {object} hooksJson - Parsed hooks.json content
 * @param {string} pluginRoot - Plugin root directory for resolving command paths
 * @returns {Array<{point: string, matcher: string, command: string, pluginRoot: string}>}
 */
function parseHooksJson(hooksJson, pluginRoot) {
  const results = [];

  if (!hooksJson || !hooksJson.hooks) return results;

  for (const point of BRIDGEABLE_HOOK_POINTS) {
    const entries = hooksJson.hooks[point];
    if (!Array.isArray(entries)) continue;

    for (const entry of entries) {
      const matcher = entry.matcher || '*';
      const hookDefs = entry.hooks;
      if (!Array.isArray(hookDefs)) continue;

      for (const hookDef of hookDefs) {
        if (hookDef.type !== 'command') continue;

        // Resolve ${CLAUDE_PLUGIN_ROOT} in the command string
        const command = (hookDef.command || '').replace(
          /\$\{CLAUDE_PLUGIN_ROOT\}/g,
          pluginRoot
        );

        results.push({
          point,
          matcher,
          command,
          pluginRoot,
        });
      }
    }
  }

  return results;
}

// ---------------------------------------------------------------------------
// Default command executor (uses child_process)
// ---------------------------------------------------------------------------

/**
 * Default executor that runs a shell command with the given environment.
 *
 * @param {string} command - Shell command to execute
 * @param {object} env - Environment variables to set
 * @param {string} [stdin] - Text written to the child's stdin (guard JSON payload)
 * @returns {Promise<{exitCode: number, stdout: string, stderr: string}>}
 */
async function defaultExecutor(command, env, stdin) {
  try {
    const mergedEnv = { ...process.env, ...env };
    const stdout = execSync(command, {
      env: mergedEnv,
      encoding: 'utf-8',
      timeout: 30000,
      input: typeof stdin === 'string' ? stdin : '',
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    return { exitCode: 0, stdout: stdout || '', stderr: '' };
  } catch (err) {
    return {
      exitCode: err.status || 1,
      stdout: err.stdout || '',
      stderr: err.stderr || err.message || '',
    };
  }
}

// ---------------------------------------------------------------------------
// TRD-007 (REQ-006): containment. Every internal error is converted to an explicit verdict here; nothing
// is allowed to escape the handler. Ordinary call -> allow; a trust-store write, or a command mentioning `git push` or `git commit` -> block.
// ---------------------------------------------------------------------------

/**
 * The host's view of one call. OpenCode hands a `tool.execute.before` hook the arguments on `output.args` (the
 * object the tool will run with); `input` carries only the tool name and ids. `output.args` wins; `input.args`
 * is the fallback for a host or test that supplies them there. Never throws.
 */
function callView(input, output) {
  try {
    const out = output && typeof output === 'object' ? output.args : undefined;
    if (out && typeof out === 'object') return { ...input, args: out };
  } catch (_e) { /* fall through to the input as given */ }
  return input;
}

/** The deny exit a guard uses (Claude Code's convention); any other non-zero exit is a guard error, not a verdict. */
const GUARD_DENY_EXIT = 2;

/** Best-effort command text of a tool call; never throws. */
function safeCommandText(input) {
  try {
    const c = input && input.args && input.args.command;
    return typeof c === 'string' ? c : '';
  } catch (_e) {
    return '';
  }
}

const TRUST_STORE_RE = /trusted-hook/i;

/**
 * True when the call names the trust store: a file tool whose target path does, a patch whose file headers do, or a shell
 * command that mentions it. The trust-self-accept rule behind it is not disableable, so a guard that fails must not let
 * such a call through. Never throws.
 */
function touchesTrustStore(input) {
  try {
    const args = input && input.args && typeof input.args === 'object' ? input.args : {};
    for (const key of ['filePath', 'file_path', 'path', 'notebook_path']) {
      if (typeof args[key] === 'string' && TRUST_STORE_RE.test(args[key])) return true;
    }
    if (typeof args.command === 'string' && TRUST_STORE_RE.test(args.command)) return true;
    if (typeof args.patchText === 'string' && /^\*\*\* (?:Add File|Update File|Delete File|Move to):.*trusted-hook/im.test(args.patchText)) return true;
  } catch (_e) { /* not readable: not provably a trust-store call */ }
  return false;
}

/**
 * What an internal guard error must fail closed for, or '' when the call is allowed (REQ-006: an error on an ordinary call
 * allows it). A trust-store write is one (the rule is not disableable); a command that mentions `git push` or `git commit`
 * is the other (those are what the protected-branch and bypass-flag rules guard), unless ENSEMBLE_GUARDS=0.
 */
function failClosedKind(input) {
  if (touchesTrustStore(input)) return 'trust-store write';
  const command = safeCommandText(input);
  if (!command) return '';
  try {
    if (process.env.ENSEMBLE_GUARDS === '0') return '';
  } catch (_e) { /* fall through */ }
  let push;
  try {
    push = !!require('../../../guards/lib/shell').mentionsGitPush(command);
  } catch (_e) {
    push = /\bgit\b[\s\S]*\bpush\b/.test(command);
  }
  if (push) return 'git push';
  return /\bgit\b[\s\S]*\bcommit\b/.test(command) ? 'git commit' : '';
}

/** True when an internal error must fail closed for this call. */
function failsClosed(input) {
  return failClosedKind(input) !== '';
}

// ---------------------------------------------------------------------------
// OC-S2-HK-003/004/006: Hook bridge creation
// ---------------------------------------------------------------------------

/**
 * Creates OpenCode hook registrations from a parsed hook bridge configuration.
 *
 * Returns an object with `tool.execute.before` and `tool.execute.after` async
 * functions that can be spread into the OpenCode plugin return object.
 *
 * For PreToolUse hooks (tool.execute.before):
 * - If a hook command exits 2 (the guards' deny), the handler throws, which is how OpenCode blocks the call
 *   (OC-S2-HK-006); output.cancel is also set. Any other non-zero exit is a hook error: allow, except a
 *   command mentioning git push, which is blocked (REQ-006)
 * - Stops executing further hooks after a blocking hook
 *
 * For PostToolUse hooks (tool.execute.after):
 * - Exit code is logged but does not affect tool execution
 *
 * @param {object} options
 * @param {object} options.config - Hook bridge config with hooks array
 * @param {string} options.pluginDir - Plugin directory for env var resolution
 * @param {boolean} [options.verbose=false] - Enable verbose logging
 * @param {function} [options.executor] - Custom command executor (for testing)
 * @param {string} [options.cwd] - The project directory (the plugin context's `directory`); the working directory the
 *   guards resolve the project's config from when a call carries none
 * @returns {{ "tool.execute.before": function, "tool.execute.after": function }}
 */
function createHookBridge(options) {
  const { config, pluginDir, verbose = false, executor = defaultExecutor, cwd: projectDir } = options;
  const hooks = config.hooks || [];

  const preHooks = hooks.filter(h => h.point === 'PreToolUse');
  const postHooks = hooks.filter(h => h.point === 'PostToolUse');

  // Returns { blocked: true, reason } when a guard denies the call, else { blocked: false }.
  async function runPreHooks(rawInput, output) {
    const input = callView(rawInput, output);
    for (const hook of preHooks) {
        if (!matchToolName(hook.matcher, input.tool)) continue;

        const env = buildHookEnv(input, hook.pluginRoot || pluginDir);

        if (verbose) {
          console.log(
            `[ensemble-opencode] PreToolUse hook: ${hook.command} (tool=${input.tool}, matcher=${hook.matcher})`
          );
        }

        try {
          const result = await executor(hook.command, env, buildHookStdin(input, 'PreToolUse', projectDir));

          if (result.exitCode === GUARD_DENY_EXIT) {
            if (verbose) {
              console.log(
                `[ensemble-opencode] PreToolUse hook blocked execution: ${hook.command} (exit=${result.exitCode})`
              );
            }
            const why = typeof result.stderr === 'string' ? result.stderr.trim() : '';
            return { blocked: true, reason: why || `blocked by ${hook.command}` }; // Stop processing further hooks
          }
          if (result.exitCode !== 0) {
            // The hook failed (crash, timeout, bad exit); that is an error, not a deny. Same policy as a thrown
            // error: allow, except a trust-store write or a git push/commit fails closed (REQ-006).
            if (verbose) {
              console.error(
                `[ensemble-opencode] PreToolUse hook error: ${hook.command} (exit=${result.exitCode})`
              );
            }
            if (failsClosed(input)) {
              return { blocked: true, reason: `guard error on a ${failClosedKind(input)} (${hook.command}, exit=${result.exitCode})` };
            }
          }
        } catch (err) {
          if (verbose) {
            console.error(
              `[ensemble-opencode] PreToolUse hook error: ${hook.command}`,
              err && err.message
            );
          }
          // Internal error: allow, except a trust-store write or a git push/commit fails closed (REQ-006).
          if (failsClosed(input)) {
            return { blocked: true, reason: `guard error on a ${failClosedKind(input)} (${hook.command})` };
          }
        }
      }
    return { blocked: false };
  }

  return {
    /**
     * tool.execute.before - Maps to Ensemble's PreToolUse hooks.
     *
     * For each registered PreToolUse hook whose matcher matches the current
     * tool name, executes the hook command with bridged environment variables.
     * If a hook denies (exit 2), the handler throws to block the call and stops.
     */
    'tool.execute.before': async (input, output) => {
      let verdict = { blocked: false };
      try {
        verdict = await runPreHooks(input, output);
      } catch (_err) {
        // Containment (REQ-006): an internal error becomes an explicit verdict, never a stray exception.
        try {
          if (failsClosed(callView(input, output))) verdict = { blocked: true, reason: 'guard error on a git push' };
        } catch (_e) { /* allow */ }
      }
      if (verdict && verdict.blocked) {
        // OpenCode blocks a tool call when its before-hook throws; this is the one deliberate throw.
        try { if (output && typeof output === 'object') output.cancel = true; } catch (_e) { /* the throw below blocks */ }
        throw new Error(`[ensemble] ${verdict.reason}`);
      }
    },

    /**
     * tool.execute.after - Maps to Ensemble's PostToolUse hooks.
     *
     * For each registered PostToolUse hook whose matcher matches the current
     * tool name, executes the hook command with bridged environment variables.
     * Exit codes are logged but do not affect the result.
     */
    'tool.execute.after': async (input, output) => {
      try {
        for (const hook of postHooks) {
          if (!matchToolName(hook.matcher, input.tool)) continue;

          const env = buildHookEnv(input, hook.pluginRoot || pluginDir);

          if (verbose) {
            console.log(
              `[ensemble-opencode] PostToolUse hook: ${hook.command} (tool=${input.tool}, matcher=${hook.matcher})`
            );
          }

          try {
            await executor(hook.command, env, buildHookStdin(input, 'PostToolUse', projectDir));
          } catch (err) {
            if (verbose) {
              console.error(
                `[ensemble-opencode] PostToolUse hook error: ${hook.command}`,
                err.message
              );
            }
          }
        }
      } catch (_err) {
        // Containment (REQ-006): PostToolUse never affects the tool result.
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Exports
// ---------------------------------------------------------------------------

module.exports = {
  // Core functions
  createHookBridge,
  parseHooksJson,
  discoverHooksFiles,
  matchToolName,
  buildHookEnv,
  buildHookStdin,

  // Constants
  UNMAPPED_OPENCODE_HOOKS,
  BRIDGEABLE_HOOK_POINTS,

  // Utilities (exported for testing)
  defaultExecutor,
};
