'use strict';

const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { STEPS, parseArgs, buildPlan, selectSteps, passKey, passRecordPath, readPasses, writePasses, formatSummary, runCi } = require('../ci-local');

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

// br-259kp.3: the one redundant local rerun is a step that already passed on this exact tree, Node and command.
describe('command selection: a recorded pass is skipped, everything else runs (br-259kp.3)', () => {
  const steps = [
    { name: 'install', cmd: 'npm ci' },
    { name: 'validate', cmd: 'npm run validate' },
    { name: 'test', cmd: 'npm test' },
  ];
  const tree = 'a'.repeat(40);
  const passFor = (names, over = {}) => names.map((n) => passKey({ tree, nodeKey: '24', step: steps.find((s) => s.name === n), ...over }));
  const pick = (extra) => selectSteps({ steps, tree, nodeKey: '24', ...extra });
  const names = (r) => r.run.map((s) => s.name);

  it('runs every step when nothing is recorded, and says nothing was skipped', () => {
    expect(names(pick({ passed: [] }))).toEqual(['install', 'validate', 'test']);
    expect(pick({ passed: [] }).skipped).toEqual([]);
  });

  it('skips a step with a recorded pass and keeps install while any other step runs', () => {
    const r = pick({ passed: passFor(['install', 'validate']) });
    expect(names(r)).toEqual(['install', 'test']);
    expect(r.skipped.map((x) => x.name)).toEqual(['validate']);
  });

  it('skips install too when every other step already passed (nothing needs it)', () => {
    const r = pick({ passed: passFor(['install', 'validate', 'test']) });
    expect(names(r)).toEqual([]);
    expect(r.skipped.map((x) => x.name).sort()).toEqual(['install', 'test', 'validate']);
    // a recorded pass for the other steps but none for install: install is not run on its own either
    expect(names(pick({ passed: passFor(['validate', 'test']) }))).toEqual([]);
  });

  it('still runs install alone when it is the only step asked for', () => {
    expect(names(selectSteps({ steps: [steps[0]], passed: [], tree, nodeKey: '24' }))).toEqual(['install']);
  });

  it.each([
    ['another tree', { tree: 'b'.repeat(40) }],
    ['another Node major', { nodeKey: '22' }],
    ['a changed command', { step: { name: 'validate', cmd: 'npm run validate -- --quick' } }],
  ])('a pass recorded for %s does not skip anything', (_n, over) => {
    // the recorded key differs from the key of the real `validate` step in exactly one field, so the step runs
    const r = pick({ passed: [passKey({ tree, nodeKey: '24', step: steps[1], ...over })] });
    expect(names(r)).toContain('validate');
    expect(r.skipped).toEqual([]);
  });

  it('--rerun and an unknown tree skip nothing, whatever is recorded', () => {
    const all = passFor(['install', 'validate', 'test']);
    expect(names(pick({ passed: all, rerun: true }))).toEqual(['install', 'validate', 'test']);
    expect(names(selectSteps({ steps, passed: all, tree: null, nodeKey: '24' }))).toEqual(['install', 'validate', 'test']);
  });

  it('parses --rerun and carries it into the plan; the default is to skip passes', () => {
    expect(parseArgs(['--rerun']).rerun).toBe(true);
    expect(buildPlan(parseArgs(['--rerun'])).rerun).toBe(true);
    expect(buildPlan(parseArgs([])).rerun).toBe(false);
  });

  it('the pass record is outside the repo, tolerates garbage and is bounded', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-local-passes-'));
    try {
      const file = path.join(dir, 'nested', 'p.json');
      expect(readPasses(file)).toEqual([]); // missing
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, '{not json');
      expect(readPasses(file)).toEqual([]); // garbage: nothing is known to have passed
      fs.writeFileSync(file, JSON.stringify({ passed: [1, 'x'] }));
      expect(readPasses(file)).toEqual(['x']);
      writePasses(file, Array.from({ length: 400 }, (_, i) => `k${i}`));
      const kept = readPasses(file);
      expect(kept).toHaveLength(300);
      expect(kept[kept.length - 1]).toBe('k399');
      expect(passRecordPath({ HOME: '/h' })).toBe(path.join('/h', '.ensemble', 'ci-local-passes.json'));
      expect(passRecordPath({ HOME: '/h', ENSEMBLE_CI_LOCAL_PASSES: '/x/p.json' })).toBe('/x/p.json');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('runCi skips a step that already passed on the same committed tree (br-259kp.3)', () => {
  let repo;
  let dir;
  beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-local-skip-'));
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-local-skip-state-'));
    const sh = (...a) => execFileSync('git', a, { cwd: repo, stdio: 'ignore' });
    sh('init', '-q');
    sh('config', 'user.email', 't@t');
    sh('config', 'user.name', 't');
    fs.writeFileSync(path.join(repo, 'a.txt'), '1\n');
    sh('add', 'a.txt');
    sh('commit', '-qm', 'one');
  });
  afterEach(() => {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const marker = () => path.join(dir, 'ran');
  const steps = () => [
    { name: 'install', cmd: `echo install >> ${marker()}` },
    { name: 'check', cmd: `echo check >> ${marker()}` },
    { name: 'bad', cmd: 'exit 1' },
  ];
  const run = (over = {}) => runCi({ repoRoot: repo, steps: steps(), stdio: 'ignore', log: () => {}, passesFile: path.join(dir, 'p.json'), ...over });
  const ran = () => (fs.existsSync(marker()) ? fs.readFileSync(marker(), 'utf8').trim().split('\n') : []);

  it('a second run on the same tree reruns only what did not pass, and a failure is never recorded', () => {
    expect(run().results.map((r) => r.status)).toEqual(['PASS', 'PASS', 'FAIL']);
    fs.rmSync(marker());
    const second = run();
    expect(ran()).toEqual(['install']); // install is kept because `bad` still runs; `check` is skipped
    expect(second.results.map((r) => `${r.name}:${r.status}`)).toEqual(['install:PASS', 'bad:FAIL', 'check:SKIPPED']);
    expect(second.code).toBe(1); // a skipped step is not a failure, and the failing one still fails
  });

  it('a new commit with different content runs everything; --rerun runs everything; a message-only amend skips', () => {
    run();
    const sh = (...a) => execFileSync('git', a, { cwd: repo, stdio: 'ignore' });
    fs.rmSync(marker());
    sh('commit', '--amend', '-qm', 'reworded');
    run();
    expect(ran()).toEqual(['install']); // same tree: check skipped
    fs.rmSync(marker());
    fs.writeFileSync(path.join(repo, 'a.txt'), '2\n');
    sh('commit', '-aqm', 'two');
    run();
    expect(ran()).toEqual(['install', 'check']); // new tree: everything runs
    fs.rmSync(marker());
    run({ rerun: true });
    expect(ran()).toEqual(['install', 'check']);
  });

  it('without a passes file nothing is read or written, so a library call never skips', () => {
    runCi({ repoRoot: repo, steps: steps().slice(0, 2), stdio: 'ignore', log: () => {} });
    fs.rmSync(marker());
    runCi({ repoRoot: repo, steps: steps().slice(0, 2), stdio: 'ignore', log: () => {} });
    expect(ran()).toEqual(['install', 'check']);
  });
});
