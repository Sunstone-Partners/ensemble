#!/usr/bin/env node
'use strict';
// SessionStart: restore the session handoff record (TRD-020, REQ-010).
// Prints { hookSpecificOutput: { hookEventName, additionalContext } } when a usable record exists,
// otherwise prints nothing. Never blocks, always exits 0.
try {
  let input = null;
  try { input = JSON.parse(require('fs').readFileSync(0, 'utf8')); } catch { /* no payload */ }
  if (input && typeof input === 'object') {
    // Registered by both ensemble-full and ensemble-development: only the first prints.
    let first = true;
    try { first = require('../lib/dedupe').claim(input, { scope: 'handoff-restore' }); } catch { /* restore anyway */ }
    if (first) {
      const cwd = typeof input.cwd === 'string' && input.cwd ? input.cwd : (process.env.CLAUDE_PROJECT_DIR || process.cwd());
      const text = require('../lib/handoff-restore').restore({ cwd, sessionId: input.session_id, source: input.source });
      if (text) process.stdout.write(`${JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: text } })}\n`);
    }
  }
} catch { /* fail open */ }
process.exit(0);
