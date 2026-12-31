'use strict';

const fs = require('fs');
const path = require('path');
const { buildPlan, parseArgs, runPlan, isReviewControl, parsePorcelain, POLICY_TESTS } = require('../pre-push');

const root = path.join(__dirname, '..', '..');
const names = (files) => buildPlan(files).map((s) => s.name);
const quiet = { log: () => {}, stdio: 'ignore' };

describe('pre-push plan', () => {
  it('a docs-only change runs validate and nothing else', () => {
    expect(names(['CONTRIBUTING.md', 'docs/guides/x.md'])).toEqual(['validate']);
  });

  it('a low-risk package change runs validate, lint and that package\'s related tests, but not the policy tests', () => {
    const plan = buildPlan(['packages/toolchain/lib/foo.js']);
    expect(plan.map((s) => s.name)).toEqual(['validate', 'lint', 'tests:packages/toolchain']);
    const t = plan[2];
    expect(t.cwd).toBe('packages/toolchain');
    expect(t.args).toEqual(expect.arrayContaining(['--findRelatedTests', 'lib/foo.js']));
  });

  it('a review-control change adds the exact policy tests', () => {
    for (const f of ['REVIEW.md', 'packages/development/lib/pr-review-policy.js']) {
      expect(isReviewControl(f)).toBe(true);
    }
    const n = names(['packages/development/lib/pr-review-policy.js']);
    expect(n[n.length - 1]).toBe('policy-tests');
    expect(names(['REVIEW.md'])).toEqual(['validate', 'policy-tests']);
    expect(isReviewControl('packages/development/lib/lifecycle-report.js')).toBe(false);
  });

  it('every pinned policy test exists', () => {
    for (const t of POLICY_TESTS) expect(fs.existsSync(path.join(root, t))).toBe(true);
  });

  it('parses flags and rejects unknown ones', () => {
    expect(parseArgs(['--base', 'x', '--files', 'a,b', '--fail-fast'])).toMatchObject({ base: 'x', files: ['a', 'b'], failFast: true });
    expect(() => parseArgs(['--nope'])).toThrow(/Unknown argument/);
  });
});

describe('pre-push working-tree paths', () => {
  it('drops deleted files and keeps the new path of a rename', () => {
    const out = [' M a.js', '?? b.js', ' D gone.js', 'D  staged-gone.js', 'R  old.js -> new.js', ''].join('\n');
    expect(parsePorcelain(out)).toEqual(['a.js', 'b.js', 'new.js']);
  });
});

describe('pre-push runPlan', () => {
  const step = (name, code) => ({ name, cmd: process.execPath, args: ['-e', `process.exit(${code})`], cwd: '.' });

  it('passes a representative low-risk change (every step green)', () => {
    expect(runPlan([step('validate', 0), step('lint', 0)], { ...quiet })).toBe(0);
  });

  it('catches a representative failure and still reports later steps unless --fail-fast', () => {
    const lines = [];
    const log = (l) => lines.push(l);
    expect(runPlan([step('lint', 1), step('tests', 0)], { ...quiet, log })).toBe(1);
    expect(lines.join('\n')).toMatch(/FAIL {2}lint/);
    expect(lines.join('\n')).toMatch(/PASS {2}tests/);
    const ff = [];
    expect(runPlan([step('lint', 1), step('tests', 0)], { ...quiet, failFast: true, log: (l) => ff.push(l) })).toBe(1);
    expect(ff.join('\n')).not.toMatch(/tests/);
  });

  it('states that hosted CI stays the required check', () => {
    const lines = [];
    runPlan([step('validate', 0)], { ...quiet, log: (l) => lines.push(l) });
    expect(lines.join('\n')).toMatch(/Hosted CI .* remains the required check/);
  });
});
