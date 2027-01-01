'use strict';
// Issue #828: every spelling of a laxer install flag must be refused as an equivalent of a stricter workflow step.
const { findUnmirroredSteps } = require('../lib/local-ci-runner');

function reasonsFor(workflowRun, localCmd) {
  return findUnmirroredSteps({
    workflows: [{ file: 'w.yml', doc: { jobs: { j: { steps: [{ name: 'Step', run: workflowRun }] } } } }],
    approvalSet: { workflows: [{ file: 'w.yml', jobs: [{ id: 'j' }] }] },
    runnable: [{ name: 'local', cmd: localCmd }],
    equivalents: [{ workflowStep: 'Step', runs: 'local' }],
  }).map((u) => u.reason);
}

describe('laxer spellings are refused (#828)', () => {
  test.each([
    'npm ci --legacy-peer-deps=true',
    'npm ci --legacy-peer-deps',
    'npm ci -f',
    'npm ci --force',
    'npm ci --omit peer',
    'npm ci --omit=peer,dev',
    'npm ci --engine-strict=false',
    'npm_config_legacy_peer_deps=true npm ci',
    'env npm_config_legacy_peer_deps=true npm ci',
  ])('%s does not cover plain npm ci', (local) => {
    expect(reasonsFor('npm ci', local)).not.toEqual([]);
  });

  test('a local command that drops a strict flag is refused', () => {
    expect(reasonsFor('npm ci --engine-strict', 'npm ci')).not.toEqual([]);
  });
});
