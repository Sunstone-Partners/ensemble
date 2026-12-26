'use strict';
// DoD (Definition-of-Done) stop-gate status per runtime (TRD-008, REQ-009).
// The DoD gate fires on session stop, not per tool call, so it is reported separately from tool-call
// enforcement. A level is "enforced" only where the runtime's stop boundary can DENY a stop.
const DOD_RUNTIMES = ['claude-code', 'opencode', 'pi', 'codex'];

const STATUS = {
  'claude-code': {
    level: 'enforced',
    mechanism: 'hooks/stop-gate.js on Stop/SubagentStop: exit 2 + stderr refuses the stop and delivers the message',
    note: 'The stop boundary can deny; a failing accepted DoD command keeps the agent working.',
  },
  pi: {
    level: 'degraded',
    mechanism: 'agent_before_settle (continuation request only)',
    note: 'Pi cannot deny a stop: agent_before_settle can append entries and request one continuation, and an '
      + 'unconditional continuation loops. This is not equivalent to Claude Code\'s exit 2 and must not be counted as parity.',
  },
  opencode: {
    level: 'not-enforced',
    mechanism: 'none: the bridge exposes tool-call events only (PreToolUse, PostToolUse)',
    note: 'DoD parity deferred by operator decision; no session-stop surface is added.',
  },
  codex: {
    level: 'not-evaluated',
    mechanism: 'none wired',
    note: 'Codex stop-boundary delivery is out of scope for this TRD; it is not claimed as enforcing.',
  },
};

function dodStatus(runtime) {
  const s = Object.prototype.hasOwnProperty.call(STATUS, runtime) ? STATUS[runtime] : undefined;
  return s ? { runtime, ...s } : { runtime, level: 'not-enforced', mechanism: 'unknown runtime', note: 'No DoD delivery is known for this runtime.' };
}

function dodReport() {
  const out = {};
  DOD_RUNTIMES.forEach((r) => { out[r] = dodStatus(r); });
  return out;
}

module.exports = { DOD_RUNTIMES, dodStatus, dodReport };
