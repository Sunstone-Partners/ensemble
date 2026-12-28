// DO NOT EDIT - copied from packages/guards/lib/dedupe.js by scripts/generate-trust-runtime.js (npm run generate)
'use strict';
// Once-per-event dedupe for hooks registered by more than one plugin (REQ-002, TRD-007).
// Locks live in ~/.ensemble/locks, outside the repository, and expire after 10 minutes.
// A lock never turns a block into a pass: callers keep evaluating and exiting alike; the lock
// only decides who prints / who runs the side effect. Any failure means "evaluate normally".
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const EXPIRY_MS = 10 * 60 * 1000;

// `scope` separates independent features that hook the same event (the DoD gate and the handoff
// writer both run on Stop), so one feature's lock never suppresses the other.
function keyFor(input, scope) {
  if (!input || typeof input !== 'object') return null;
  const event = input.hook_event_name || '';
  const parts = [event, input.session_id || '', input.agent_id || ''];
  if (scope) parts.unshift(String(scope));
  if (event === 'Stop' || event === 'SubagentStop' || event === 'PreCompact' || event === 'SessionEnd') {
    if (!input.session_id) return null;
    let size;
    try { size = String(fs.statSync(input.transcript_path).size); } catch { return null; } // no size: cannot tell stops apart, so never dedupe
    parts.push(size);
  } else if (event === 'UserPromptSubmit') {
    // One prompt per (session, transcript size, prompt text): the same hook registered by two plugins prints its notes once,
    // and a repeated prompt later (transcript grew) still gets its own message. A block message does not depend on this.
    if (!input.session_id) return null;
    let size;
    try { size = String(fs.statSync(input.transcript_path).size); } catch { return null; }
    parts.push(size);
    parts.push(crypto.createHash('sha256').update(typeof input.prompt === 'string' ? input.prompt : '').digest('hex'));
  } else if (event === 'SessionStart') {
    // One session start per (session, source): the restore hook registered by two plugins runs once.
    if (!input.session_id) return null;
    parts.push(input.source || '');
    // A repeat start of one session (second compaction, repeated resume) must still restore, so the
    // transcript size tells starts apart. At a brand-new session the transcript file may not exist
    // yet; use a constant then so the two registrations still share one lock for this start.
    let size = 'no-transcript';
    try { size = String(fs.statSync(input.transcript_path).size); } catch { /* startup can precede the transcript file */ }
    parts.push(size);
  } else {
    if (!input.tool_use_id) return null;
    parts.push(input.tool_use_id);
  }
  return crypto.createHash('sha256').update(parts.join('\u0000')).digest('hex').slice(0, 40);
}

// true: this process owns the event (or dedupe is unavailable); false: another process already does.
function claim(input, opts = {}) {
  try {
    const key = keyFor(input, opts.scope);
    if (!key) return true;
    const dir = path.join(opts.home || os.homedir(), '.ensemble', 'locks');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, key);
    for (let i = 0; i < 2; i++) {
      try {
        fs.closeSync(fs.openSync(file, 'wx'));
        return true;
      } catch (e) {
        if (!e || e.code !== 'EEXIST') return true;
        let age = 0;
        try { age = Date.now() - fs.statSync(file).mtimeMs; } catch { continue; }
        if (age < EXPIRY_MS) return false;
        try { fs.unlinkSync(file); } catch { return true; }
      }
    }
    return true;
  } catch { return true; }
}

module.exports = { claim, keyFor, EXPIRY_MS };
