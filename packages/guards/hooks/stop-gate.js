#!/usr/bin/env node
'use strict';
// Stop/SubagentStop: opt-in DoD gate. Exit 2 + stderr keeps the model working. Fails open.
// A command the user has not accepted is not run: a systemMessage warning is printed and the stop proceeds.
try {
  const g = require('../lib/guards');
  if (!g.disabled()) {
    const input = g.readInput();
    if (input) {
      // A second registration of this hook for the same stop exits 0 without running the command.
      let first = true;
      try { first = require('../lib/dedupe').claim(input); } catch { /* evaluate normally */ }
      if (!first) process.exit(0);
      const dir = g.projectDir(input);
      const res = g.checkStop(input, g.loadConfig(dir), dir);
      if (res && res.warn) process.stdout.write(JSON.stringify({ systemMessage: res.message }) + '\n');
      else if (res) { process.stderr.write(res.message + '\n'); process.exit(2); }
    }
  }
} catch { /* fail open */ }
process.exit(0);
