#!/usr/bin/env node
'use strict';

/**
 * PostToolUse hook for Edit|Write|MultiEdit (TRD-013, REQ-006).
 *
 * Runs the accepted `.ensemble/checks.json` checks that match the edited file and tells the agent
 * about problems in the same turn. Diagnostics reach the agent as stderr with exit 2 (stderr with
 * exit 0 is not shown). A clean edit prints nothing and exits 0.
 *
 *  - Only diagnostics for the edited file are attributed to the edit (AC-006-2).
 *  - Diagnostics on lines changed by the edit (from `tool_response.structuredPatch`) are reported
 *    in full; others in the same file are only counted (AC-006-5).
 *  - A formatter (`mode: "format"`) that rewrote the file is reported (AC-006-3).
 *  - A check runs only when its command is accepted in the user's trust store (REQ-008).
 *  - Output that cannot be parsed, with a non-zero exit, is passed through marked unparsed.
 *  - A missing tool, a crash or a timeout never blocks the agent (the whole process group is killed
 *    at the time limit).
 *  - All checks share one time budget below the hook's own limit (hooks.json gives PostToolUse 60 s).
 *    A check is cut at the remaining budget, or not started when none is left, and is reported as
 *    skipped. No check process outlives the hook (AC-007-2): groups are killed on exit and on SIGTERM.
 *  - Debug statements (console.log, debugger, print, ...) on changed lines give a non-blocking
 *    warning when checks.json exists; patterns live in checks.json "debugStatements".
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');

const MAX_REPORTED = 20;
const MAX_CAPTURE = 1024 * 1024;
const UNPARSED_TAIL_LINES = 15;
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit']);
// hooks.json gives PostToolUse 60 s; stay under it so the hook reports instead of being killed.
const DEFAULT_BUDGET_SEC = 50;
const MIN_RUN_SEC = 1;

function budgetSec() {
  const v = Number(process.env.ENSEMBLE_EDIT_CHECK_BUDGET_SEC);
  return Number.isFinite(v) && v > 0 ? v : DEFAULT_BUDGET_SEC;
}

// Process groups of checks still running; killed when the hook exits or is terminated.
const liveGroups = new Set();
function killGroup(pid) {
  try { process.kill(-pid, 'SIGKILL'); } catch { /* gone */ }
}
function killAllGroups() { for (const pid of liveGroups) killGroup(pid); liveGroups.clear(); }
let guardsInstalled = false;
function installExitGuards() {
  if (guardsInstalled) return;
  guardsInstalled = true;
  process.on('exit', killAllGroups);
  for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(sig, () => { killAllGroups(); process.exit(0); });
}

function realOr(p) {
  try { return fs.realpathSync(p); } catch { return path.resolve(p); }
}

/** Project root: CLAUDE_PROJECT_DIR when it contains the payload cwd, else the git root of cwd, else cwd. */
function projectRoot(input) {
  const env = process.env.CLAUDE_PROJECT_DIR;
  const cwd = input && typeof input.cwd === 'string' && input.cwd ? input.cwd : null;
  if (!cwd) return env || process.cwd();
  if (env) {
    const rel = path.relative(realOr(env), realOr(cwd));
    if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) return env;
  }
  const r = spawnSync('git', ['-C', cwd, 'rev-parse', '--show-toplevel'], { encoding: 'utf8', timeout: 3000 });
  return r.status === 0 && r.stdout.trim() ? r.stdout.trim() : cwd;
}

/**
 * Lines (1-based, post-edit numbering) changed by the edit, from a structuredPatch.
 * Returns null when the whole file must be treated as changed (no usable patch, e.g. a new file).
 */
function changedLines(response) {
  const patch = response && response.structuredPatch;
  if (!Array.isArray(patch) || patch.length === 0) return null;
  const set = new Set();
  for (const hunk of patch) {
    if (!hunk || !Array.isArray(hunk.lines) || !Number.isFinite(hunk.newStart)) return null;
    let n = hunk.newStart;
    for (const l of hunk.lines) {
      const c = typeof l === 'string' ? l[0] : '';
      if (c === '+') { set.add(n); n++; }
      else if (c === '-') { /* removed: no new line number */ }
      else if (c === '\\') { /* "\ No newline at end of file" */ }
      else n++;
    }
    // A pure deletion changes the line now sitting where the removed text was.
    if (hunk.lines.every((l) => typeof l === 'string' && l[0] !== '+')) set.add(hunk.newStart);
  }
  return set;
}

const COLON_FORM = /^(.+?):(\d+)(?::(\d+))?:?\s+(.*\S.*)$/;
const PAREN_FORM = /^(.+?)\((\d+)(?:,(\d+))?\)\s*:?\s*(.*\S.*)$/;

// ESLint's default "stylish" format: a bare file-path header line, then indented `line:col  severity  msg  rule`.
const STYLISH_ROW = /^\s+(\d+):(\d+)\s+(\S.*\S|\S)\s*$/;
// The stylish summary ("✖ 3 problems (...)") and "N errors and M warnings potentially fixable" footers.
const STYLISH_FOOTER = /^(\u2716|\u2714|\d+ errors? and\b)/;

/** Parse `file:line:col msg`, `file(line,col): msg` and ESLint stylish output. Paths are returned as written. */
function parseDiagnostics(output) {
  const out = [];
  let header = null; // current stylish file header
  for (const raw of String(output).split(/\r?\n/)) {
    const noAnsi = raw.replace(/\u001b\[[0-9;]*m/g, '');
    const line = noAnsi.trim();
    if (!line) { header = null; continue; }
    const row = STYLISH_ROW.exec(noAnsi);
    if (row) {
      if (header !== null) out.push({ file: header, line: Number(row[1]), col: Number(row[2]), message: row[3] });
      continue; // an indented line:col row with no header is not a `file:line` diagnostic
    }
    const m = PAREN_FORM.exec(line) || COLON_FORM.exec(line);
    if (m) { header = null; out.push({ file: m[1], line: Number(m[2]), col: m[3] ? Number(m[3]) : null, message: m[4] }); continue; }
    header = /^\s/.test(noAnsi) || STYLISH_FOOTER.test(line) ? null : line;
  }
  return out;
}

function sameFile(root, diagFile, absEdited) {
  const abs = path.isAbsolute(diagFile) ? diagFile : path.resolve(root, diagFile);
  return abs === absEdited || realOr(abs) === realOr(absEdited);
}

function digestOf(file) {
  try { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'); } catch { return null; }
}

/** Run argv with no shell; kill the whole process group at the limit. Never rejects. */
function runCommand(command, args, cwd, timeoutSec) {
  return new Promise((resolve) => {
    let child;
    let out = '';
    let done = false;
    let timer = null;
    const finish = (r) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      if (child && child.pid) { killGroup(child.pid); liveGroups.delete(child.pid); } // no grandchild outlives the check
      resolve(r);
    };
    try {
      child = spawn(command, args, { cwd, shell: false, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch { return finish({ ok: false, reason: 'spawn-failed' }); }
    if (child.pid) liveGroups.add(child.pid);
    const take = (b) => { if (out.length < MAX_CAPTURE) out += b.toString('utf8'); };
    child.stdout.on('data', take);
    child.stderr.on('data', take);
    child.on('error', (e) => finish({ ok: false, reason: e && (e.code === 'ENOENT' || e.code === 'EACCES') ? 'missing-tool' : 'spawn-failed' }));
    child.on('close', (code, signal) => {
      if (code === null && signal) return finish({ ok: false, reason: 'crash' });
      finish({ ok: true, code: code === null ? 0 : code, output: out });
    });
    timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* gone */ }
      finish({ ok: false, reason: 'timeout' });
    }, Math.max(MIN_RUN_SEC, timeoutSec) * 1000);
  });
}

/** One short warning for checks that could not run or finish (REQ-007). The edit always stands. */
function describeSkips(skips) {
  const parts = skips.map((s) => {
    if (s.reason === 'budget') return `[${s.name}] not run: the ${s.budgetSec}s edit-check time budget was used up`;
    if (s.reason === 'timeout' && s.cutByBudget) return `[${s.name}] cut off after ${s.timeoutSec}s: the ${s.budgetSec}s edit-check time budget ran out (its own limit is ${s.configuredSec}s)`;
    if (s.reason === 'timeout') return `[${s.name}] timed out after ${s.timeoutSec}s and was stopped`;
    if (s.reason === 'missing-tool') return `[${s.name}] tool not found`;
    return `[${s.name}] crashed`;
  });
  return `ensemble edit-check: skipped ${parts.join('; ')}. Your edit was kept.`;
}

/**
 * Tell the agent and the user that unaccepted checks did not run, with the full accept command to
 * copy. The command needs no typed argv: trust-cli reads it from checks.json and shows it for
 * confirmation. The agent is told to relay it, not to run it (trust-self-accept blocks that).
 */
function describeNotAccepted(checks, root) {
  let cli;
  try { cli = require('./trust-cli'); } catch { cli = null; }
  const blocks = checks.map((c) => {
    const head = `ensemble edit-check [${c.name}] did not run: \`${c.run.join(' ')}\` has not been accepted on this machine.`;
    if (!cli) return head;
    return `${head}\n  To accept it, the user runs this in their own terminal (it shows the command and asks for confirmation):\n  ${cli.acceptCommandLine({ project: root, id: `check:${c.name}` })}`;
  });
  return `${blocks.join('\n')}\nTell the user this check was skipped and give them that command; an agent may not accept it.`;
}

function tailLines(text, n) {
  return String(text).split(/\r?\n/).filter((l) => l.trim() !== '').slice(-n);
}

/**
 * Evaluate one PostToolUse payload.
 * @param {object} input hook payload
 * @param {{trust?: object}} [opts] `trust` = options for the trust store (tests point it at a temp store)
 * @returns {Promise<{code: 0|2, message: string}>}
 */
async function evaluate(input, opts = {}) {
  const none = { code: 0, message: '' };
  const skips = [];
  const notRun = [];
  const warns = []; // non-blocking notes (debug statements)
  const outcomes = []; // per file+check state for the session handoff (br-o4kg6.3)
  const done = (code, lines) => {
    for (const c of notRun) outcomes.push({ file: rel, check: c.name, state: 'skipped' });
    for (const s of skips) outcomes.push({ file: rel, check: s.name, state: 'skipped' });
    const res = done0(code, lines);
    res.outcomes = outcomes;
    return res;
  };
  const done0 = (code, lines) => {
    if (warns.length > 0) lines = lines.concat(warns);
    if (skips.length > 0) lines = lines.concat(describeSkips(skips));
    if (notRun.length > 0) lines = lines.concat(describeNotAccepted(notRun, root));
    if (lines.length === 0) return none;
    return code === 2 ? { code: 2, message: lines.join('\n') } : { code: 0, message: '', warning: lines.join('\n') };
  };
  if (!input || !EDIT_TOOLS.has(input.tool_name)) return none;
  const filePath = input.tool_input && input.tool_input.file_path;
  if (typeof filePath !== 'string' || !filePath) return none;
  const root = projectRoot(input);
  const absEdited = path.isAbsolute(filePath) ? filePath : path.resolve(input.cwd || root, filePath);
  const rel = path.relative(root, absEdited).split(path.sep).join('/');

  const { loadChecks, matchChecks, spawnArgsFor } = require('./checks');
  const loaded = loadChecks(root);
  if (loaded.status === 'invalid') return { code: 2, message: `ensemble edit-check: ${loaded.warning}` };
  const matched = matchChecks(loaded.checks, root, absEdited);
  let changed = changedLines(input.tool_response);

  // Debug statements on changed lines: in-process, non-blocking, scanned before any formatter moves lines.
  if (loaded.status === 'ok' && loaded.debug && loaded.debug.enabled) {
    let text = null;
    try { text = fs.readFileSync(absEdited, 'utf8'); } catch { /* unreadable: nothing to scan */ }
    if (text !== null) {
      const { findDebugStatements } = require('./checks');
      const hits = findDebugStatements(loaded.debug, rel, text, changed);
      for (const h of hits.slice(0, MAX_REPORTED)) {
        warns.push(`${rel}:${h.line} [debug-statement:${h.name}] leftover debug statement: ${h.text} (warning only; tune or turn off "debugStatements" in .ensemble/checks.json)`);
      }
      if (hits.length > MAX_REPORTED) warns.push(`ensemble edit-check: ${hits.length - MAX_REPORTED} more debug statements on changed lines in ${rel}.`);
    }
  }
  if (matched.length === 0) return done(0, []);

  let acceptance = null;
  try { acceptance = require('./acceptance'); } catch { return none; }
  const accepted = [];
  for (const c of matched) {
    let ok = false;
    try { ok = acceptance.isAccepted(root, `check:${c.name}`, c.run.join(' '), opts.trust) === true; } catch { ok = false; }
    (ok ? accepted : notRun).push(c);
  }
  if (accepted.length === 0) return done(0, []);

  const lines = [];
  const formatters = accepted.filter((c) => c.mode === 'format');
  const checkers = accepted.filter((c) => c.mode !== 'format');

  installExitGuards();
  const total = budgetSec();
  const deadline = Date.now() + total * 1000;
  // Run one check inside the shared budget. Returns the run result, or null when it was skipped.
  const runBudgeted = async (c) => {
    const left = (deadline - Date.now()) / 1000;
    if (left < MIN_RUN_SEC) { skips.push({ name: c.name, reason: 'budget', budgetSec: total }); return null; }
    const limit = Math.min(c.timeoutSec, left);
    const { command, args } = spawnArgsFor(c, absEdited);
    const r = await runCommand(command, args, root, limit);
    if (!r.ok) {
      skips.push({ name: c.name, reason: r.reason, timeoutSec: Math.round(limit * 10) / 10, cutByBudget: limit < c.timeoutSec, budgetSec: total, configuredSec: c.timeoutSec });
      return null;
    }
    return r;
  };

  for (const c of formatters) {
    const before = digestOf(absEdited);
    const r = await runBudgeted(c);
    if (r === null) continue;
    outcomes.push({ file: rel, check: c.name, state: 'ok' });
    const after = digestOf(absEdited);
    if (before !== null && after !== null && before !== after) {
      lines.push(`ensemble edit-check [${c.name}]: formatter changed ${rel}; re-read it before editing further (line numbers may have moved).`);
      changed = null; // patch line numbers are stale once the file was rewritten
    }
  }

  for (const c of checkers) {
    const r = await runBudgeted(c); // fail open, warn once
    if (r === null) continue;
    const diags = parseDiagnostics(r.output);
    const start = lines.length;
    if (diags.length === 0) {
      if (r.code !== 0) {
        lines.push(c.scope === 'project'
          ? `ensemble edit-check [${c.name}] project-wide check exited ${r.code} (unparsed output; not necessarily caused by your edit to ${rel}), last lines:`
          : `ensemble edit-check [${c.name}] exited ${r.code} for ${rel} (unparsed output, last lines):`);
        for (const l of tailLines(r.output, UNPARSED_TAIL_LINES)) lines.push(`  ${l}`);
      }
    } else {
      const mine = diags.filter((d) => sameFile(root, d.file, absEdited));
      const inChange = mine.filter((d) => changed === null || changed.has(d.line));
      const others = mine.length - inChange.length;
      for (const d of inChange.slice(0, MAX_REPORTED)) {
        lines.push(`${rel}:${d.line}${d.col === null ? '' : `:${d.col}`} [${c.name}] ${d.message}`);
      }
      if (inChange.length > MAX_REPORTED) lines.push(`ensemble edit-check [${c.name}]: ${inChange.length - MAX_REPORTED} more on changed lines in ${rel}.`);
      if (others > 0) lines.push(`ensemble edit-check [${c.name}]: ${others} more problem${others === 1 ? '' : 's'} in ${rel} not on the lines you changed.`);
    }
    outcomes.push({ file: rel, check: c.name, state: lines.length > start ? 'failed' : 'ok' });
  }

  return done(lines.length > 0 ? 2 : 0, lines);
}

function readStdin() {
  try { return JSON.parse(fs.readFileSync(0, 'utf8')); } catch { return null; }
}

// opts.dedupe: when another plugin registers this same hook, only the first process for a tool use
// runs the checks and reports; the others exit 0. Any lock failure means "run normally".
async function main(opts = {}) {
  let res = { code: 0, message: '' };
  try {
    const input = readStdin();
    let first = true;
    if (opts.dedupe) { try { first = require('./dedupe').claim(input); } catch { /* run normally */ } }
    if (first) res = await evaluate(input);
    // Remember unresolved failures and skipped checks for the session handoff; never blocks.
    if (res.outcomes && res.outcomes.length > 0) {
      try {
        if (require('./handoff').isEnabled({ cwd: projectRoot(input) })) require('./edit-check-state').record({ root: projectRoot(input), outcomes: res.outcomes });
      } catch { /* the handoff is best effort */ }
    }
  } catch { /* an internal error never blocks an edit */ }
  if (res.message) process.stderr.write(`${res.message}\n`);
  else if (res.warning) {
    // additionalContext reaches the agent; systemMessage is shown to the user.
    process.stdout.write(`${JSON.stringify({ systemMessage: res.warning, hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: res.warning } })}\n`);
  }
  process.exit(res.code);
}

if (require.main === module) main();

module.exports = { main, evaluate, changedLines, parseDiagnostics, projectRoot, DEFAULT_BUDGET_SEC };
