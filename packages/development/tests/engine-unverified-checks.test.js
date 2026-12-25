'use strict';

/**
 * TRD-006 (TRD-2026-4550f62d, AC-008-9): the engine `implement close` and `implement report` verbs
 * list a configured command the user has not accepted as not verified, with no pre-written
 * `unverified-checks.jsonl`. Driven through the real registry against a real git repository.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const { buildRegistry } = require('../lib/ensemble-cli');
const { statePath, writeState } = require('../lib/pr-review-state');
const { deriveStatus } = require('../lib/pr-review-status');
const acceptance = require('../lib/acceptance');
const { listUnverified } = require('../lib/engine/unverified-checks');
const { expectMatchesOutputSchema, makeCtx, runMain } = require('./helpers/engine-run');
const { closeRepo } = require('./helpers/close-repo-fixture');

jest.setTimeout(240000);

const NOW = Math.floor(Date.UTC(2026, 2, 14, 12, 0, 0) / 1000);
const DOD = 'npm test';
let home;
let prevHome;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.homedir(), '.omp-trd006-'));
  prevHome = process.env.HOME;
  process.env.HOME = home;
});
afterEach(() => {
  process.env.HOME = prevHome;
  fs.rmSync(home, { recursive: true, force: true });
});

function git(fx, args) {
  return execFileSync('git', args, { cwd: fx.root, env: fx.env, encoding: 'utf8' }).trim();
}

function readyRepo() {
  const fx = closeRepo();
  for (const i of fx.tracker.issues()) if (i.type !== 'epic') fx.tracker.setStatus(i.id, 'closed');
  const sha = git(fx, ['rev-parse', 'HEAD']);
  const tree = git(fx, ['rev-parse', 'HEAD^{tree}']);
  const prId = `${fx.slug}-completion`;
  const status = deriveStatus({
    baseSha: sha, coverage: { gaps: [], status: 'complete' },
    findingCounts: { actionable: 0, awaitingDecision: 0, deferred: 0, total: 0 },
    headSha: sha, headTreeSha: tree, remotePhase: 'REMOTE_REVIEW_COMPLETE', reviewedHeadSha: sha,
    reviewedTreeSha: tree, roundsUsed: 0, tests: { command: 'npm test', exitCode: 0, passed: true },
  });
  writeState(statePath(prId, fx.root), { ...status, headSha: sha, prId }, { cwd: fx.root });
  return fx;
}

function configure(fx) {
  fs.mkdirSync(path.join(fx.root, '.ensemble'), { recursive: true });
  fs.writeFileSync(path.join(fx.root, '.ensemble', 'guards.json'), JSON.stringify({ dod: { command: DOD } }));
  fs.writeFileSync(
    path.join(fx.root, '.ensemble', 'checks.json'),
    JSON.stringify({ checks: [{ name: 'lint', match: '*.js', run: ['npx', 'eslint'] }] })
  );
}

const run = (fx, verb, extra = []) =>
  runMain(['--run-id', 'r1', '--non-interactive', 'implement', verb, fx.trdPath, ...extra], makeCtx({ cwd: fx.root, env: fx.env, now: NOW }));

describe('TRD-006 unverified checks in the engine close and report', () => {
  test('close lists an unaccepted dod command and check as not verified, with no state file seeded', () => {
    const fx = readyRepo();
    configure(fx);
    expect(fs.existsSync(path.join(fx.root, '.ensemble', 'state', 'unverified-checks.jsonl'))).toBe(false);
    const r = run(fx, 'close');
    expectMatchesOutputSchema(buildRegistry().get('implement', 'close'), r.envelope);
    const out = r.envelope.data || r.envelope;
    expect(out.UNVERIFIED_CHECKS.map(c => c.id).sort()).toEqual(['check:lint', 'dod']);
    expect(out.MESSAGE).toMatch(/Not verified/);
    expect(out.MESSAGE).toContain('dod `npm test`');
    expect(out.WARNINGS.join('\n')).toMatch(/Not verified/);
  });

  test('an accepted command is not listed; the unaccepted one still is', () => {
    const fx = readyRepo();
    configure(fx);
    acceptance.accept(fx.root, 'dod', DOD);
    const out = (r => r.envelope.data || r.envelope)(run(fx, 'close'));
    expect(out.UNVERIFIED_CHECKS.map(c => c.id)).toEqual(['check:lint']);
  });

  test('nothing configured: no field content and no message line', () => {
    const fx = readyRepo();
    const out = (r => r.envelope.data || r.envelope)(run(fx, 'close'));
    expect(out.UNVERIFIED_CHECKS).toEqual([]);
    expect(out.MESSAGE).not.toMatch(/Not verified/);
  });

  test('report lists the unaccepted commands too', () => {
    const fx = closeRepo();
    configure(fx);
    const r = run(fx, 'report');
    expectMatchesOutputSchema(buildRegistry().get('implement', 'report'), r.envelope);
    const out = r.envelope.data || r.envelope;
    expect(out.UNVERIFIED_CHECKS.map(c => c.id).sort()).toEqual(['check:lint', 'dod']);
    expect(out.WARNINGS.join('\n')).toMatch(/Not verified/);
  });

  test('listUnverified treats a changed command as unaccepted', () => {
    const fx = closeRepo();
    configure(fx);
    acceptance.accept(fx.root, 'dod', 'npm run other');
    expect(listUnverified(fx.root).map(c => c.id)).toContain('dod');
  });
});
