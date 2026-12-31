'use strict';

const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { STEPS, parseArgs, buildPlan, formatSummary, runCi } = require('../ci-local');

describe('buildPlan', () => {
  const names = (p) => p.steps.map((s) => s.name);

  it('includes install, validate, generate-validate, tests in CI order', () => {
    const n = names(buildPlan({}));
    const idx = ['install', 'validate', 'generate-validate', 'test'].map((x) => n.indexOf(x));
    expect(idx.every((i) => i >= 0)).toBe(true);
    expect([...idx].sort((a, b) => a - b)).toEqual(idx);
    expect(n).toContain('scripts-tests');
  });

  it('honors --steps (canonical order) and rejects unknown names', () => {
    const p = buildPlan(parseArgs(['--steps', 'validate,install']));
    expect(names(p)).toEqual(['install', 'validate']);
    expect(() => buildPlan({ steps: ['nope'] })).toThrow(/Unknown step/);
  });

  it('honors --fail-fast and defaults to continuing', () => {
    expect(buildPlan(parseArgs(['--fail-fast'])).failFast).toBe(true);
    expect(buildPlan(parseArgs([])).failFast).toBe(false);
    expect(parseArgs(['--list']).list).toBe(true);
  });

  it('mirrors CI: nothing runs before `test` that test.yml does not run, and the pi build stays in the drift step', () => {
    const runs = (f) =>
      fs
        .readFileSync(path.join(__dirname, '..', '..', '.github', 'workflows', f), 'utf8')
        .split('\n')
        .map((l) => l.match(/^\s*(?:-\s*)?run:\s*(.+)$/))
        .filter(Boolean)
        .map((m) => m[1].trim());
    const testYml = runs('test.yml');
    const driftYml = runs('generated-drift.yml');
    // the CI test group job installs then runs its group of `npm test` directly (scripts/test-groups.json partitions the
    // workspaces `npm test` runs; scripts/tests/test-groups.test.js pins that), with no build in between
    const groupRun = testYml.findIndex((c) => c.startsWith('node scripts/run-test-group.js '));
    expect(groupRun).toBeGreaterThan(-1);
    expect(testYml.slice(0, groupRun + 1)).toEqual(['npm ci --legacy-peer-deps', testYml[groupRun]]);

    const names = STEPS.map((s) => s.name);
    const buildPi = driftYml.find((c) => /npm run build --workspace=packages\/pi/.test(c));
    expect(buildPi).toBeDefined();
    const before = STEPS.slice(0, names.indexOf('test'));
    // no step ahead of `test` may run a build that test.yml does not
    before.forEach((s) => {
      if (s.name !== 'generated-drift') expect(s.cmd).not.toMatch(/\bbuild\b/);
    });
    // the build still precedes the generate chain inside the drift step, as in generated-drift.yml
    const drift = STEPS.find((s) => s.name === 'generated-drift').cmd;
    expect(drift.indexOf(buildPi)).toBeGreaterThanOrEqual(0);
    expect(drift.indexOf(buildPi)).toBeLessThan(drift.indexOf('npm run generate &&'));
  });

  it('every step is {name, cmd}', () => {
    STEPS.forEach((s) => expect(typeof s.cmd).toBe('string'));
  });
});

describe('formatSummary', () => {
  it('lists steps and reports failures', () => {
    const out = formatSummary([
      { name: 'a', status: 'PASS', seconds: 1.25 },
      { name: 'bb', status: 'FAIL', seconds: 2 },
    ]);
    expect(out).toMatch(/a\s+PASS\s+1\.3|a\s+PASS\s+1\.2/);
    expect(out).toMatch(/bb\s+FAIL\s+2\.0/);
    expect(out).toMatch(/1 step\(s\) FAILED/);
  });
});

describe('runCi clean-clone semantics', () => {
  let repo;
  beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-local-fixture-'));
    const sh = (...a) => execFileSync('git', a, { cwd: repo, stdio: 'ignore' });
    sh('init', '-q');
    sh('config', 'user.email', 't@t');
    sh('config', 'user.name', 't');
    fs.writeFileSync(path.join(repo, '.gitignore'), 'dist/\n');
    fs.writeFileSync(path.join(repo, 'test.js'), "require('./dist/x.js');\n");
    fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ name: 'f', scripts: { test: 'node test.js' } }));
    sh('add', '.gitignore', 'test.js', 'package.json');
    sh('commit', '-qm', 'init');
    // gitignored build artifact, present only in the dirty working copy
    fs.mkdirSync(path.join(repo, 'dist'));
    fs.writeFileSync(path.join(repo, 'dist', 'x.js'), 'module.exports = 1;\n');
  });
  afterEach(() => fs.rmSync(repo, { recursive: true, force: true }));

  const quiet = { stdio: 'ignore', log: () => {} };

  it('plain npm test passes in the dirty working copy', () => {
    expect(() => execFileSync('npm', ['test'], { cwd: repo, stdio: 'ignore' })).not.toThrow();
  });

  it('fails in the clean clone because the ignored dist/ is absent', () => {
    const r = runCi({ repoRoot: repo, steps: [{ name: 'test', cmd: 'npm test' }], ...quiet });
    expect(r.code).toBe(1);
    expect(r.results[0].status).toBe('FAIL');
    expect(fs.existsSync(r.dir)).toBe(false); // temp clone cleaned
  });

  it('does not touch the working tree and keeps the clone with keep', () => {
    const r = runCi({ repoRoot: repo, steps: [{ name: 'ls', cmd: 'test ! -e dist' }], keep: true, ...quiet });
    try {
      expect(r.code).toBe(0);
      expect(fs.existsSync(path.join(r.dir, 'test.js'))).toBe(true);
      expect(fs.existsSync(path.join(repo, 'dist', 'x.js'))).toBe(true);
    } finally {
      fs.rmSync(r.dir, { recursive: true, force: true });
    }
  });

  it('continues past failures by default and stops with failFast', () => {
    const steps = [{ name: 'bad', cmd: 'exit 3' }, { name: 'good', cmd: 'true' }];
    expect(runCi({ repoRoot: repo, steps, ...quiet }).results.map((x) => x.status)).toEqual(['FAIL', 'PASS']);
    expect(runCi({ repoRoot: repo, steps, failFast: true, ...quiet }).results).toHaveLength(1);
  });
});
