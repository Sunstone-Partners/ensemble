#!/usr/bin/env node
'use strict';
// Stop / PreCompact / SessionEnd: write the session handoff record (TRD-017, REQ-009).
// Records branch, worktree, commit, changed files, in-progress beads and run state under
// ~/.ensemble/handoff. Never blocks, prints nothing, always exits 0.
try {
  let input = null;
  try { input = JSON.parse(require('fs').readFileSync(0, 'utf8')); } catch { /* no payload */ }
  if (input && typeof input === 'object' && typeof input.session_id === 'string' && input.session_id) {
    // A second registration of this hook (ensemble-full and ensemble-development both enabled)
    // for the same event exits 0 without writing again. Scoped so the DoD gate's lock on Stop
    // does not suppress this writer.
    let first = true;
    try { first = require('../lib/dedupe').claim(input, { scope: 'handoff' }); } catch { /* write anyway */ }
    if (first) {
      const cwd = typeof input.cwd === 'string' && input.cwd ? input.cwd : (process.env.CLAUDE_PROJECT_DIR || process.cwd());
      require('../lib/handoff').write({ cwd, sessionId: input.session_id });
    }
  }
} catch { /* fail open */ }
process.exit(0);
