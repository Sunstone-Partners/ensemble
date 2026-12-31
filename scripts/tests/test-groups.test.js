'use strict';

/**
 * br-259kp.2: the required hosted test job is split into concurrent group jobs. These tests pin what makes that safe:
 * every workspace `npm test` runs is in exactly one group (coverage cannot drop), the workflow runs every group on both
 * Node versions, and the required check contexts `test (22)` and `test (24)` still exist and fail unless every group passed.
 */

const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');
const { testWorkspaces, loadGroups, groupProblems } = require('../lib/test-groups');

const ROOT = path.join(__dirname, '..', '..');
const WORKFLOW = yaml.load(fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'test.yml'), 'utf8'));
const { groups } = loadGroups();

/** GitHub's default job name: the id, or `id (v1, v2)` with the matrix values in key order, when `name` is absent. */
function checkNames(id, job) {
  if (job.name !== undefined) throw new Error(`${id} has a custom name; the required context would not be derivable here`);
  const m = (job.strategy && job.strategy.matrix) || {};
  const keys = Object.keys(m).filter((k) => !['include', 'exclude'].includes(k));
  if (keys.length === 0) return [id];
  let combos = [[]];
  for (const k of keys) combos = combos.flatMap((c) => m[k].map((v) => [...c, v]));
  return combos.map((c) => `${id} (${c.join(', ')})`);
}

describe('test groups cover exactly the workspaces `npm test` runs', () => {
  it('root `npm test` is still the all-workspaces command this module mirrors', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    expect(pkg.scripts.test).toBe('npm run test --workspaces --if-present');
  });

  it('the union of the groups equals the test workspaces, with no duplicates and no unknowns', () => {
    const workspaces = testWorkspaces();
    expect(workspaces.length).toBeGreaterThan(0);
    expect(groupProblems(groups, workspaces)).toEqual([]);
    const all = Object.values(groups).flat();
    expect(all).toHaveLength(new Set(all).size);
    expect([...all].sort()).toEqual(workspaces);
  });

  it('fails when a new workspace with a test script is in no group', () => {
    const problems = groupProblems(groups, [...testWorkspaces(), 'packages/brand-new']);
    expect(problems).toEqual([expect.stringContaining('packages/brand-new has a test script but is in no group')]);
  });

  it('fails on a duplicate, an unknown workspace and an empty group', () => {
    const [first] = Object.values(groups)[0];
    const bad = { ...groups, dup: [first], ghost: ['packages/ghost'], none: [] };
    const problems = groupProblems(bad, testWorkspaces()).join('\n');
    expect(problems).toContain(`${first} is in two groups`);
    expect(problems).toContain('packages/ghost (group "ghost") is not a workspace');
    expect(problems).toContain('group "none" is empty');
  });

  it('testWorkspaces honours `!` exclusions and the test-script requirement', () => {
    const w = testWorkspaces();
    expect(w).not.toContain('packages/skills');
    for (const dir of w) expect(JSON.parse(fs.readFileSync(path.join(ROOT, dir, 'package.json'), 'utf8')).scripts.test).toBeTruthy();
  });
});

describe('.github/workflows/test.yml', () => {
  const jobs = WORKFLOW.jobs;
  const required = jobs.test;
  const NODES = [22, 24];
  const steps = (j) => j.steps.map((s) => s.run || s.uses || '');
  const groupJobs = NODES.flatMap((n) => Object.keys(groups).map((g) => [n, g, `test-${n}-${g}`]));

  it('has one concurrent job per Node version and group; none is a required context name', () => {
    for (const [n, g, id] of groupJobs) {
      const j = jobs[id];
      expect(j).toBeDefined();
      expect(steps(j)).toContain(`node scripts/run-test-group.js ${g}`);
      expect(j.steps.find((s) => String(s.uses).startsWith('actions/setup-node@')).with['node-version']).toBe(n);
      // No matrix, no custom name and no needs: the hosted-CI reuse of the local gate derives the job name from the id.
      expect(j.strategy).toBeUndefined();
      expect(j.name).toBeUndefined();
      expect(j.needs).toBeUndefined();
    }
    // every job but the aggregate and test-no-kata is a group job (an orphan group job would run tests nobody gates on)
    expect(Object.keys(jobs).filter((k) => k !== 'test' && k !== 'test-no-kata').sort()).toEqual(groupJobs.map((x) => x[2]).sort());
  });

  it('each group job runs exactly one group, so a workspace runs once per Node version', () => {
    const runs = (id) => steps(jobs[id]).filter((r) => r.includes('run-test-group.js') || /npm (run )?test/.test(r));
    for (const [, g, id] of groupJobs) expect(runs(id)).toEqual([`node scripts/run-test-group.js ${g}`]);
  });

  it('keeps tiering, full-history checkout, install and pinned actions in every group job', () => {
    for (const [, , id] of groupJobs) {
      const j = jobs[id];
      expect(j.env.ENSEMBLE_CI_TIERING).toBe('1');
      const checkout = j.steps.find((s) => String(s.uses).startsWith('actions/checkout@'));
      expect(checkout.uses).toMatch(/^actions\/checkout@[0-9a-f]{40}$/);
      expect(checkout.with['fetch-depth']).toBe(0);
      // the first group job proves plain `npm ci` (the peer-range check); the others keep --legacy-peer-deps until it is proven
      expect(steps(j).some((c) => /^npm ci( --legacy-peer-deps)?$/.test(c))).toBe(true);
      for (const s of j.steps) if (s.uses) expect(s.uses).toMatch(/@[0-9a-f]{40}$/);
    }
  });

  it('still runs the deterministic engine entry evals on Node 22 and 24, once each', () => {
    for (const n of NODES) {
      const withEvals = groupJobs.filter(([m, , id]) => m === n && jobs[id].steps.some((s) => s.name === 'Run deterministic engine entry evals'));
      expect(withEvals).toHaveLength(1);
      const run = jobs[withEvals[0][2]].steps.find((s) => s.name === 'Run deterministic engine entry evals').run;
      for (const f of ['evals/tests/ensemble-engine-workdir.test.js', 'evals/tests/skills/ensemble-implement-trd-tasks.test.js', 'evals/tests/skills/ensemble-implement-trd-tasks-mutation.test.js']) expect(run).toContain(f);
    }
  });

  it('uploads coverage on Node 24 only, once per group with a distinct flag', () => {
    const uploads = groupJobs.flatMap(([n, g, id]) => jobs[id].steps.filter((s) => s.name === 'Upload coverage').map((s) => ({ n, g, s })));
    expect(uploads.map((u) => u.n)).toEqual(Object.keys(groups).map(() => 24));
    expect(uploads.map((u) => u.s.with.flags).sort()).toEqual(Object.keys(groups).sort());
    for (const { s } of uploads) expect(s.uses).toMatch(/^codecov\/codecov-action@[0-9a-f]{40}$/);
  });

  it('keeps the required contexts `test (22)` and `test (24)` (and nothing else named test)', () => {
    expect(checkNames('test', required)).toEqual(['test (22)', 'test (24)']);
    expect(Object.keys(jobs).filter((k) => /^test( |$)/.test(k))).toEqual(['test']);
  });

  it('the required `test` job needs every group job, runs always(), and fails unless they all succeeded', () => {
    expect([...required.needs].sort()).toEqual(groupJobs.map((x) => x[2]).sort());
    expect(required.if).toBe('${{ always() }}');
    expect(required.strategy.matrix).toEqual({ 'node-version': NODES });
    expect(required['continue-on-error']).toBeUndefined();
    expect(required.steps).toHaveLength(1);
    expect(required.steps[0]['continue-on-error']).toBeUndefined();
  });

  describe('the check step, executed', () => {
    const check = required.steps[0];
    const needsJson = (results) => JSON.stringify(Object.fromEntries(Object.entries(results).map(([k, v]) => [k, { result: v, outputs: {} }])));
    const allOk = Object.fromEntries(groupJobs.map(([, , id]) => [id, 'success']));
    const run = (results, node) => require('child_process').spawnSync('bash', ['-c', check.run], {
      env: { PATH: process.env.PATH, NEEDS_JSON: needsJson(results), NODE_VERSION: String(node) }, encoding: 'utf8',
    });

    it('is fed the needs context and the matrix Node version', () => {
      expect(check.env.NEEDS_JSON).toBe('${{ toJSON(needs) }}');
      expect(check.env.NODE_VERSION).toBe('${{ matrix.node-version }}');
    });

    it('passes when every group of its Node version succeeded', () => {
      for (const n of NODES) expect(run(allOk, n).status).toBe(0);
    });

    it.each(['failure', 'cancelled', 'skipped'])('fails when any group of its Node version is %s, and only that Node version', (bad) => {
      for (const [n, , id] of groupJobs) {
        expect(run({ ...allOk, [id]: bad }, n).status).not.toBe(0);
        const other = NODES.find((m) => m !== n);
        expect(run({ ...allOk, [id]: bad }, other).status).toBe(0);
      }
    });

    it('fails when its groups are missing from needs (never a vacuous pass)', () => {
      expect(run({}, 22).status).not.toBe(0);
      expect(run(Object.fromEntries(Object.entries(allOk).filter(([k]) => k.startsWith('test-24-'))), 22).status).not.toBe(0);
    });
  });

  it('leaves test-no-kata alone', () => {
    expect(steps(jobs['test-no-kata'])).toContain('node scripts/check-kata-skips.js');
    expect(fs.existsSync(path.join(ROOT, '.github', 'workflows', 'validate.yml'))).toBe(true);
  });
});
