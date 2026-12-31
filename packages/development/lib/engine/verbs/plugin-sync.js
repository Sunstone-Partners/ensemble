'use strict';

/**
 * `ensemble plugin sync` -- fast-forward the checkout a local marketplace or a linked Codex install
 * reads in place to the upstream branch, and report what the running sessions must do about what
 * changed. The project root is the checkout (`--project-root` or the working directory). It moves
 * only the checkout's own HEAD, records the synced commit in the checkout's git directory, and
 * sends nothing to any session: the caller reads `actions` and acts. A refusal to move (dirty,
 * diverged, a bad remote or branch, a failed merge) exits 1; an unreachable remote exits 5.
 */

const { REFUSED_STATUSES, UNAVAILABLE_STATUSES, syncPlugin } = require('../../plugin-sync');
const { refused, unavailable } = require('../result');

function handler(call) {
  const report = syncPlugin({
    root: call.projectRoot,
    remote: call.input.remote || 'origin',
    branch: call.input.branch || 'dev',
    check: Boolean(call.input.check),
  });
  // A sync that could not do its job must not look like one that did: a caller that checks the exit
  // status (cron, an orchestrator) sees REFUSED (1) or UNAVAILABLE (5), with the report in details.
  if (REFUSED_STATUSES.includes(report.status)) return refused(report.status, report.note, report);
  if (UNAVAILABLE_STATUSES.includes(report.status)) return unavailable(report.status, report.note, report);
  return report;
}

const spec = {
  exitCodes: [0, 1, 5],
  group: 'plugin',
  handler,
  inputSchema: {
    additionalProperties: false,
    properties: {
      branch: { type: 'string' },
      check: { type: 'boolean' },
      remote: { type: 'string' },
    },
    type: 'object',
  },
  name: 'sync',
  outputSchema: {
    additionalProperties: false,
    properties: {
      actions: { items: { type: 'string' }, type: 'array' },
      categories: { additionalProperties: { type: 'integer' }, type: 'object' },
      changed: { type: 'boolean' },
      current: { type: ['string', 'null'] },
      files: { type: 'integer' },
      installDependencies: { type: 'boolean' },
      note: { type: 'string' },
      previous: { type: ['string', 'null'] },
      reasons: { items: { type: 'string' }, type: 'array' },
      restartClaude: { type: 'boolean' },
      restartCodex: { type: 'boolean' },
      status: { type: 'string' },
      target: { type: ['string', 'null'] },
    },
    required: ['status', 'changed', 'actions', 'restartClaude', 'restartCodex', 'installDependencies', 'note'],
    type: 'object',
  },
  policyKeys: [],
  sideEffect: 'write',
  summary: 'fast-forward a plugin checkout to its upstream branch and report the reload each session needs',
};

module.exports = { handler, spec };
