'use strict';
// Shared adapter contract (TRD-002, REQ-007). Every non-Claude runtime adapter builds the guard's
// Claude-shaped stdin and subprocess environment through these two helpers so that `disabled()` and
// `loadConfig()` behave identically across runtimes. No non-Claude runtime sets CLAUDE_PROJECT_DIR, so the
// project directory is carried on the input's `cwd`, which guards.js projectDir() resolves to a git toplevel.
const path = require('path');

// Forward ENSEMBLE_GUARDS explicitly (never dropped by an env allowlist) on top of the host environment. The off switch
// comes from the host environment only: an ENSEMBLE_GUARDS key in `extra` is ignored, so a caller cannot turn the guards
// off (or silently lose to the host value) through it.
function guardEnv(base = process.env, extra = {}) {
  const { ENSEMBLE_GUARDS: ignored, ...rest } = extra || {};
  const env = { ...base, ...rest };
  if (base && base.ENSEMBLE_GUARDS !== undefined) env.ENSEMBLE_GUARDS = base.ENSEMBLE_GUARDS;
  else delete env.ENSEMBLE_GUARDS;
  return env;
}

// One Claude-shaped PreToolUse payload. `cwd` is always an absolute path (falls back to process.cwd()).
function guardInput({ toolName, toolInput, cwd, sessionId } = {}) {
  const dir = typeof cwd === 'string' && cwd ? path.resolve(cwd) : process.cwd();
  return {
    session_id: sessionId || 'adapter',
    cwd: dir,
    hook_event_name: 'PreToolUse',
    tool_name: toolName || '',
    tool_input: toolInput && typeof toolInput === 'object' ? toolInput : {},
  };
}

module.exports = { guardEnv, guardInput };
