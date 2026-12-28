#!/usr/bin/env node
'use strict';
// UserPromptSubmit: project-defined `UserPromptSubmit` rules from .ensemble/guards.json. A block
// rule rejects the prompt (exit 2, stderr shown to the user); a warn rule adds context. Fails open.
try {
  const g = require('../lib/guards');
  if (!g.disabled()) {
    const input = g.readInput();
    if (input && typeof input.prompt === 'string') {
      let first = true;
      try { first = require('../lib/dedupe').claim(input); } catch { /* evaluate normally */ }
      const root = g.projectDir(input);
      const res = g.checkProject('UserPromptSubmit', input, g.loadConfig(root), root);
      // A block is always explained: if a retry finds the lock held (`first` false) the prompt is still refused, and a refusal with no
      // message would leave the user with nothing to act on.
      if (res.block) { process.stderr.write(res.block.message + '\n'); process.exit(2); }
      if (!res.block && first && res.notes.length) {
        const text = res.notes.join('\n');
        process.stdout.write(JSON.stringify({ systemMessage: text, hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: text } }) + '\n');
      }
    }
  }
} catch { /* fail open */ }
process.exit(0);
