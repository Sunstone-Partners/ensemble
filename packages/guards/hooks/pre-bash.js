#!/usr/bin/env node
'use strict';
// PreToolUse(Bash): exit 2 + stderr blocks. An unrelated internal error fails open, but never
// for text that mentions `git ... push`: that fails closed (no verdict must not mean "allowed").
let g;
let command;
// Two registrations of this hook both block; only the first to claim the event prints.
function say(input, msg) {
  let first = true;
  try { first = require('../lib/dedupe').claim(input); } catch { /* evaluate normally */ }
  if (first) process.stderr.write(msg + '\n');
}
// `ask` rules do not block: they hand the user a confirmation prompt (exit 0 + JSON on stdout).
function ask(input, reason) {
  let first = true;
  try { first = require('../lib/dedupe').claim(input); } catch { /* evaluate normally */ }
  if (first) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: reason } }) + '\n');
}
// Non-blocking output: notes reach the model as context and the user as a system message.
function note(input, notes) {
  if (!notes.length) return;
  let first = true;
  try { first = require('../lib/dedupe').claim(input); } catch { /* evaluate normally */ }
  if (first) process.stdout.write(JSON.stringify({ systemMessage: notes.join('\n'), hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: notes.join('\n') } }) + '\n');
}
try {
  g = require('../lib/guards');
  const input = g.readInput();
  // trust-self-accept runs first and ignores ENSEMBLE_GUARDS=0 and the repository `disable` list.
  const self = g.checkSelfAccept(input && input.tool_name, input && input.tool_input);
  if (self) { say(input, self.message); process.exit(2); }
  if (!g.disabled() && input && (input.tool_name === 'Write' || input.tool_name === 'Edit' || input.tool_name === 'MultiEdit')) {
    const root = g.projectDir(input);
    const res = g.checkEdit(input.tool_name, input.tool_input, g.loadConfig(root), input.cwd, root);
    if (res && !res.ask) { say(input, res.message); process.exit(2); }
    const proj = g.checkProject('PreToolUse', input, g.loadConfig(root), root);
    if (proj.block) { say(input, proj.block.message); process.exit(2); }
    if (res && res.ask) { ask(input, [res.message, ...proj.notes].join('\n')); process.exit(0); }
    note(input, proj.notes);
  }
  if (!g.disabled() && input && input.tool_name !== 'Write' && input.tool_name !== 'Edit' && input.tool_name !== 'MultiEdit') {
    command = input && input.tool_input && input.tool_input.command;
    if (typeof command === 'string' && command) {
      const cwd = input.cwd || process.cwd();
      const root = g.projectDir(input);
      const res = g.checkBash(command, g.loadConfig(root), cwd, root);
      if (res) { say(input, res.message); process.exit(2); }
      const proj = g.checkProject('PreToolUse', input, g.loadConfig(root), root);
      if (proj.block) { say(input, proj.block.message); process.exit(2); }
      note(input, proj.notes);
    }
  }
} catch {
  if (g && !g.disabled() && typeof command === 'string' && g.mentionsGitPush(command)) {
    process.stderr.write('ensemble-guards [protected-branch]: internal error while analyzing a command that mentions git push; blocked (fail closed). Run the git command directly.\n');
    process.exit(2);
  }
}
process.exit(0);
