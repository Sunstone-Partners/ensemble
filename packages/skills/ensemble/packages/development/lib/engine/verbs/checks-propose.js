'use strict';

/**
 * TRD-012: `ensemble checks propose` -- print the edit checks the detected stack suggests.
 * Read-only: it never writes `.ensemble/checks.json`. The user saves a proposal only on approval.
 */

const { detectStack, proposeChecks } = require('../../checks-propose');

function handler(call) {
  const stack = detectStack(call.projectRoot);
  const checks = proposeChecks(stack);
  return {
    stack,
    proposed: { checks },
    written: false,
    target: '.ensemble/checks.json',
    note: checks.length
      ? 'Nothing was written. Save these to .ensemble/checks.json only after the user approves them.'
      : 'No known stack detected; nothing to propose. Nothing was written.',
  };
}

const spec = {
  exitCodes: [0],
  group: 'checks',
  handler,
  inputSchema: { additionalProperties: false, properties: {}, type: 'object' },
  name: 'propose',
  outputSchema: {
    additionalProperties: false,
    properties: {
      note: { type: 'string' },
      proposed: { type: 'object' },
      stack: { items: { type: 'string' }, type: 'array' },
      target: { type: 'string' },
      written: { type: 'boolean' },
    },
    required: ['stack', 'proposed', 'written', 'target', 'note'],
    type: 'object',
  },
  policyKeys: [],
  sideEffect: 'read',
  summary: 'propose edit checks from the detected stack; prints them and writes nothing',
};

module.exports = { handler, spec };
