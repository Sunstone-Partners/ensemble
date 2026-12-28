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
try {
  g = require('../lib/guards');
  const input = g.readInput();
  // trust-self-accept runs first and ignores ENSEMBLE_GUARDS=0 and the repository `disable` list.
  const self = g.checkSelfAccept(input && input.tool_name, input && input.tool_input);
  if (self) { say(input, self.message); process.exit(2); }
  if (!g.disabled() && input && (input.tool_name === 'Write' || input.tool_name === 'Edit' || input.tool_name === 'MultiEdit')) {
    const res = g.checkEdit(input.tool_name, input.tool_input, g.loadConfig(g.projectDir(input)), input.cwd);
    if (res) { say(input, res.message); process.exit(2); }
  }
  if (!g.disabled() && input && input.tool_name !== 'Write' && input.tool_name !== 'Edit' && input.tool_name !== 'MultiEdit') {
    command = input && input.tool_input && input.tool_input.command;
    if (typeof command === 'string' && command) {
      const cwd = input.cwd || process.cwd();
      const res = g.checkBash(command, g.loadConfig(g.projectDir(input)), cwd);
      if (res) { say(input, res.message); process.exit(2); }
    }
  }
} catch {
  if (g && !g.disabled() && typeof command === 'string' && g.mentionsGitPush(command)) {
    process.stderr.write('ensemble-guards [protected-branch]: internal error while analyzing a command that mentions git push; blocked (fail closed). Run the git command directly.\n');
    process.exit(2);
  }
}
process.exit(0);
