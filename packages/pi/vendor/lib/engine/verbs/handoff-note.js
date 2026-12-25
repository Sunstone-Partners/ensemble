'use strict';

/**
 * TRD-018: `ensemble handoff note` -- add a short note (what failed, what is next) to the
 * session handoff record. The text is scrubbed of credentials and capped before it is saved.
 */

const { addNote } = require('../../handoff');

function handler(call) {
  const text = call.input.text || '';
  const r = addNote({ cwd: call.projectRoot, sessionId: call.input.session, text });
  if (r.disabled) return { saved: false, path: '', truncated: false, note: 'The handoff is turned off; nothing was written.' };
  if (!r.ok) return { saved: false, path: '', truncated: false, note: `Note not saved: ${r.error}` };
  return { saved: true, path: r.path, truncated: r.truncated, note: r.truncated ? 'Note saved; it was longer than the limit and was shortened.' : 'Note saved.' };
}

const spec = {
  exitCodes: [0],
  group: 'handoff',
  handler,
  inputSchema: {
    additionalProperties: false,
    properties: {
      session: { type: 'string' },
      text: { type: 'string', 'x-operand': true },
    },
    type: 'object',
  },
  name: 'note',
  outputSchema: {
    additionalProperties: false,
    properties: {
      note: { type: 'string' },
      path: { type: 'string' },
      saved: { type: 'boolean' },
      truncated: { type: 'boolean' },
    },
    required: ['saved', 'path', 'truncated', 'note'],
    type: 'object',
  },
  policyKeys: [],
  sideEffect: 'write',
  summary: 'add a scrubbed, size-capped note to the session handoff record',
};

module.exports = { handler, spec };
