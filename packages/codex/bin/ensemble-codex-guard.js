#!/usr/bin/env node
'use strict';
// Codex PreToolUse hook target (TRD-005, REQ-003). Codex IGNORES `exit 2`, so a block is expressed ONLY as
// stdout deny JSON with exit 0. A permit prints nothing at all. The decision engine is the shared,
// unmodified packages/guards/lib/guards.js; this file is a thin translation layer (Codex event -> guard
// input -> Codex deny JSON). Internal errors fail open, except for a command mentioning `git push`, which
// fails closed (REQ-006 preserved).
const fs = require('fs');
const path = require('path');

function loadGuards() {
  // Resolved at call time so a monorepo checkout and an installed layout both work.
  const candidates = [
    path.join(__dirname, '..', '..', 'guards', 'lib'),
    // npm puts a package installed beside this one in the same scope directory, not under this package.
    path.join(__dirname, '..', '..', 'ensemble-guards', 'lib'),
    path.join(__dirname, '..', 'node_modules', '@sunstone-partners', 'ensemble-guards', 'lib'),
  ];
  let last;
  for (const dir of candidates) {
    try { return { g: require(path.join(dir, 'guards')), c: require(path.join(dir, 'adapter-contract')) }; } catch (e) { last = e; }
  }
  throw last;
}

const GIT_PUSH = /\bgit\b[\s\S]*\bpush\b/;
const FAIL_CLOSED ='ensemble-guards [protected-branch]: internal error while analyzing a command that mentions git push; blocked (fail closed). Run the git command directly.';

// Codex documents `command` as a string; an argv array is tolerated defensively (never fail open on it).
function commandText(cmd) {
  if (typeof cmd === 'string') return cmd;
  // An element that is not a string cannot be a shell script; read it as its text rather than dropping the command.
  if (Array.isArray(cmd) && !cmd.every((x) => typeof x === 'string')) return cmd.map((x) => String(x)).join(' ');
  if (Array.isArray(cmd)) {
    // Unwrap only a shell invocation (`bash -lc "<script>"`): a `-c` that belongs to another program (`git -c k=v push`)
    // is an argument, and taking the word after it as the command would hide the push.
    const isShell = (x) => /^(?:.*\/)?(?:ba|z|da|k|fi|c|tc|a)?sh$/.test(x || '');
    if (cmd.length === 3 && isShell(cmd[0]) && /^-[a-zA-Z]*c$/.test(cmd[1])) return cmd[2];
    // A shell behind a wrapper (`env X=1 bash -c ...`, `sudo sh -c ...`) or after options (`bash --noprofile -c ...`):
    // judge the joined argv and also what the shell is told to run (the word after -c, and the rest as the shell would join it).
    const at = cmd.findIndex((x, i) => isShell(x) && cmd.slice(i + 1).some((y) => /^-[a-zA-Z]*c$/.test(y)));
    if (at >= 0) {
      const flag = cmd.findIndex((y, i) => i > at && /^-[a-zA-Z]*c$/.test(y));
      return [cmd.join(' '), cmd[flag + 1], cmd.slice(flag + 1).join(' ')].filter((x) => typeof x === 'string').join('\n');
    }
    return cmd.join(' ');
  }
  return '';
}

// Returns the deny reason string, or null to permit.
function evaluate(event, deps) {
  let g = deps && deps.g;
  // The command is read before anything that can throw (loading the guard engine, building its input, the
  // self-accept check), so a failure in any of those still reaches the fail-closed branch below. Reading it
  // here touches no guard code.
  const toolName = event && typeof event.tool_name === 'string' ? event.tool_name : '';
  const toolInput = event && event.tool_input && typeof event.tool_input === 'object' ? event.tool_input : {};
  const command = toolName === 'Bash' ? commandText(toolInput.command) : '';
  try {
    const loaded = deps && deps.g ? deps : loadGuards();
    g = loaded.g;
    const input = loaded.c.guardInput({ toolName, toolInput, cwd: event && event.cwd, sessionId: event && event.session_id });
    // The normalised command text, so an argv-array command meets the same trust-self-accept rule as a string.
    const self = g.checkSelfAccept(toolName, command ? { ...toolInput, command } : toolInput);
    if (self) return self.message;
    if (g.disabled() || toolName !== 'Bash') return null;
    if (!command) return null;
    const res = g.checkBash(command, g.loadConfig(g.projectDir(input)), input.cwd);
    return res ? res.message : null;
  } catch {
    if (!command) return null;
    let push;
    // With no guard engine (it could not be loaded) the config cannot be read, so a push fails closed; the
    // environment off switch (ENSEMBLE_GUARDS=0, the one the engine's disabled() reads) is still honoured.
    const off = process.env.ENSEMBLE_GUARDS === '0';
    try { push = g ? !g.disabled() && g.mentionsGitPush(command) : !off && GIT_PUSH.test(command); } catch {
      push = !off && GIT_PUSH.test(command);
    }
    return push ? FAIL_CLOSED : null;
  }
}

function denyJson(reason) {
  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: reason,
    },
  });
}

function main() {
  let event = null;
  let raw = '';
  try { raw = fs.readFileSync(0, 'utf8'); event = JSON.parse(raw); } catch { /* unreadable stdin: nothing to evaluate */ }
  // Stdin that does not parse has no command to read; if its text mentions a git push, fail closed like any other
  // internal error on a push (the off switch still applies).
  const unparsedPush = event === null && GIT_PUSH.test(raw) && process.env.ENSEMBLE_GUARDS !== '0';
  const reason = unparsedPush ? FAIL_CLOSED : evaluate(event);
  if (reason) process.stdout.write(`${denyJson(reason)}\n`);
  process.exit(0);
}

if (require.main === module) main();
// True when the guard engine can be found from this package (the installer warns when it cannot).
function guardsAvailable() {
  try { loadGuards(); return true; } catch { return false; }
}

module.exports = { evaluate, denyJson, guardsAvailable, commandText };
