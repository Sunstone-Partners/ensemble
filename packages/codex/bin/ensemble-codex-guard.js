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
    path.join(__dirname, '..', 'node_modules', '@sunstone-partners', 'ensemble-guards', 'lib'),
  ];
  let last;
  for (const dir of candidates) {
    try { return { g: require(path.join(dir, 'guards')), c: require(path.join(dir, 'adapter-contract')) }; } catch (e) { last = e; }
  }
  throw last;
}

const FAIL_CLOSED = 'ensemble-guards [protected-branch]: internal error while analyzing a command that mentions git push; blocked (fail closed). Run the git command directly.';

// Codex documents `command` as a string; an argv array is tolerated defensively (never fail open on it).
function commandText(cmd) {
  if (typeof cmd === 'string') return cmd;
  if (Array.isArray(cmd) && cmd.every((x) => typeof x === 'string')) {
    const i = cmd.findIndex((x) => x === '-c' || x === '-lc');
    return i >= 0 && typeof cmd[i + 1] === 'string' ? cmd[i + 1] : cmd.join(' ');
  }
  return '';
}

// Returns the deny reason string, or null to permit.
function evaluate(event, deps) {
  let g = deps && deps.g;
  let command;
  try {
    const loaded = deps && deps.g ? deps : loadGuards();
    g = loaded.g;
    const toolName = event && typeof event.tool_name === 'string' ? event.tool_name : '';
    const toolInput = event && event.tool_input && typeof event.tool_input === 'object' ? event.tool_input : {};
    const input = loaded.c.guardInput({ toolName, toolInput, cwd: event && event.cwd, sessionId: event && event.session_id });
    const self = g.checkSelfAccept(toolName, toolInput);
    if (self) return self.message;
    if (g.disabled() || toolName !== 'Bash') return null;
    command = commandText(toolInput.command);
    if (!command) return null;
    const res = g.checkBash(command, g.loadConfig(g.projectDir(input)), input.cwd);
    return res ? res.message : null;
  } catch {
    let push;
    try { push = !!g && typeof command === 'string' && !g.disabled() && g.mentionsGitPush(command); } catch {
      push = typeof command === 'string' && /\bgit\b[\s\S]*\bpush\b/.test(command);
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
  try { event = JSON.parse(fs.readFileSync(0, 'utf8')); } catch { /* unreadable stdin: nothing to evaluate */ }
  const reason = evaluate(event);
  if (reason) process.stdout.write(`${denyJson(reason)}\n`);
  process.exit(0);
}

if (require.main === module) main();
module.exports = { evaluate, denyJson };
