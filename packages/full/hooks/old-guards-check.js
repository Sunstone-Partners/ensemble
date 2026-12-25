#!/usr/bin/env node
'use strict';
// UserPromptSubmit / SessionStart: old-copy detection (TRD-025). Blocks a prompt while an old
// ensemble-guards is enabled and a gate command is configured; otherwise warns. Fails open.
try {
  const g = require('../lib/guards');
  if (!g.disabled()) {
    const input = g.readInput();
    if (input) {
      const event = input.hook_event_name;
      const dir = g.projectDir(input);
      const res = require('../lib/old-guards').evaluate(event, dir, g.loadConfig(dir));
      if (res.action === 'block') process.stdout.write(JSON.stringify({ decision: 'block', reason: res.message }) + '\n');
      else if (res.action === 'warn') process.stdout.write(JSON.stringify({ systemMessage: res.message }) + '\n');
    }
  }
} catch { /* fail open */ }
process.exit(0);
