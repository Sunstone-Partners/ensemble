// DO NOT EDIT - copied from packages/guards/lib/self-accept.js by scripts/generate-trust-runtime.js (npm run generate)
'use strict';
// Rule `trust-self-accept` (REQ-008), shared by the guards PreToolUse hook and the
// ensemble-development hook (copied there by scripts/generate-trust-runtime.js).
// No dependencies, so it loads in a package installed on its own.

// Rule `trust-self-accept` (REQ-008): an agent must not accept a command for itself or write the
// trust store. Not disableable: neither a repository `disable` entry nor ENSEMBLE_GUARDS=0 applies,
// and the message never suggests turning it off. Pattern match, not a sandbox.
const SELF_ACCEPT_MSG = 'ensemble-guards [trust-self-accept]: an agent may not accept a command or modify the trust store (~/.ensemble/trusted-hooks.json). ' +
  'Review the command and accept it yourself, in your own terminal, with the accept command shown in the Stop warning.';
const TRUST_STORE_RE = /trusted-hooks(\.json)?/i;
function checkSelfAccept(toolName, toolInput) {
  const ti = toolInput && typeof toolInput === 'object' ? toolInput : {};
  const hit = () => ({ rule: 'trust-self-accept', message: SELF_ACCEPT_MSG });
  if (toolName === 'Write' || toolName === 'Edit' || toolName === 'MultiEdit' || toolName === 'NotebookEdit') {
    const f = ti.file_path || ti.path || ti.notebook_path;
    return typeof f === 'string' && TRUST_STORE_RE.test(f) ? hit() : null;
  }
  const c = ti.command;
  if (typeof c !== 'string' || !c) return null;
  if (TRUST_STORE_RE.test(c)) return hit();
  if (/trust-cli(\.js)?['"]?\s+(\S+\s+)*?accept\b/.test(c) || /\btrust-cli\b[^\n]*\baccept\b/.test(c)) return hit();
  if (/\bensemble(-cli)?(\.js)?['"]?\s+(\S+\s+)*?trust\s+(\S+\s+)*?accept\b/.test(c)) return hit();
  return null;
}

module.exports = { checkSelfAccept, SELF_ACCEPT_MSG, TRUST_STORE_RE };
