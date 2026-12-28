'use strict';

/**
 * Baseline-aware local CI verdict (br-eup8v): with `tolerate_baseline_failures: true` in the BASE-ref config, a failed step
 * whose failing tests are all red at the base commit too does not block; anything the head adds still does. Real git
 * clones, a scripted process runner (the same approach as local-ci-runner.test.js).
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { validateConfig } = require('../lib/local-ci-config');
const { runGate, failingTestIds, residualSignals, worstCaseMs } = require('../lib/local-ci-runner');
const { postStatus } = require('../lib/local-ci-status');

const CONFIG = (tolerate) => `
workflows:
  - file: .github/workflows/test.yml
    jobs:
      - id: test
        matrix:
          node-version: [22]
steps:
  - name: test
    cmd: npm test
status_context: ensemble/local-ci
${tolerate === undefined ? '' : `tolerate_baseline_failures: ${tolerate}`}
`;
const TEST_YML = `
name: Test
jobs:
  test:
    steps:
      - uses: actions/checkout@v6
      - name: Run tests
        run: npm test
`;

function sh(cmd, args, cwd) {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}
function git(cwd, ...args) {
  return sh('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], cwd);
}
function commitAll(cwd, msg) {
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-q', '-m', msg);
  return git(cwd, 'rev-parse', 'HEAD');
}

/** What jest prints for failing tests: a FAIL header, the failure blocks, then the repeated summary. */
const jestOutput = (failures) => {
  const byFile = {};
  for (const [file, title] of failures) (byFile[file] = byFile[file] || []).push(title);
  const body = Object.entries(byFile)
    .map(([file, titles]) => `FAIL ${file}\n${titles.map((t) => `  ● ${t}\n\n    expect(received).toBe(expected)\n`).join('\n')}`)
    .join('\n');
  return `${body}\nTests:       ${failures.length} failed, 9 passed, ${failures.length + 9} total\n`;
};

let tmp;
let repo;
let baseSha;
let headSha;
const keys = (r) => r.failures.map((f) => f.kind);

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lci-baseline-'));
  repo = path.join(tmp, 'repo');
  fs.mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  fs.mkdirSync(path.join(repo, '.github', 'workflows'), { recursive: true });
  fs.writeFileSync(path.join(repo, '.github', 'workflows', 'test.yml'), TEST_YML);
  fs.writeFileSync(path.join(repo, 'marker.txt'), 'base');
  baseSha = commitAll(repo, 'base');
  fs.writeFileSync(path.join(repo, 'marker.txt'), 'head');
  headSha = commitAll(repo, 'head');
  git(repo, 'checkout', '-q', '--detach', baseSha);
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** `at` gives the step result per commit; every other command passes. Records where each command ran. */
function fakeDeps(at) {
  const ran = [];
  return {
    ran,
    resolveNodeBinDir: (major) => `/fake/node${major}/bin`,
    run(cmd, { cwd, env }) {
      if (cmd === 'node --version') return { status: 0, stdout: 'v22.0.0\n', stderr: '' };
      const sha = cwd.includes(baseSha) ? 'base' : 'head';
      ran.push({ cmd, sha });
      const r = at[sha];
      return typeof r === 'function' ? r(cmd) : r || { status: 0, stdout: '', stderr: '' };
    },
  };
}

function gate({ tolerate, at, extra }) {
  const approvalSet = validateConfig(CONFIG(tolerate)).approvalSet;
  const logDir = path.join(tmp, 'logs');
  const deps = fakeDeps(at);
  const result = runGate({ repoRoot: repo, headSha, baseSha, approvalSet, failureLogDir: logDir, ...extra }, deps);
  return { result, deps, logDir };
}

const red = (failures) => ({ status: 1, stdout: jestOutput(failures), stderr: '' });
const A = ['tests/a.test.js', 'a › old failure'];
const B = ['tests/b.test.js', 'b › another old failure'];
const NEW = ['tests/a.test.js', 'a › added by the PR'];

describe('config: tolerate_baseline_failures', () => {
  test('defaults to off, accepts a boolean, refuses anything else', () => {
    expect(validateConfig(CONFIG()).approvalSet.tolerateBaselineFailures).toBe(false);
    expect(validateConfig(CONFIG(true)).approvalSet.tolerateBaselineFailures).toBe(true);
    const bad = validateConfig(CONFIG('"yes"'));
    expect(bad.ok).toBe(false);
    expect(bad.problems.join()).toMatch(/tolerate_baseline_failures: must be true or false/);
  });

  test('the gate lock is sized for the second run when it is on', () => {
    const off = validateConfig(CONFIG()).approvalSet;
    const on = validateConfig(CONFIG(true)).approvalSet;
    expect(worstCaseMs(on)).toBe(2 * worstCaseMs(off));
  });
});

describe('failingTestIds', () => {
  test('lists file :: title from the failure blocks once, sorted', () => {
    expect(failingTestIds(jestOutput([B, A]))).toEqual(['tests/a.test.js :: a › old failure', 'tests/b.test.js :: b › another old failure']);
  });

  test('a slow-suite timing suffix on the FAIL line is not part of the file name', () => {
    const slow = 'FAIL tests/a.test.js (5.2 s)\n  ● a › old failure\n\nTests:       1 failed, 3 passed, 4 total\n';
    const fast = 'FAIL tests/a.test.js\n  ● a › old failure\n\nTests:       1 failed, 3 passed, 4 total\n';
    const ms = 'FAIL  tests/a.test.js (312 ms)\n  ● a › old failure\n\nTests:       1 failed, 3 passed, 4 total\n';
    expect(failingTestIds(slow)).toEqual(['tests/a.test.js :: a › old failure']);
    expect(failingTestIds(slow)).toEqual(failingTestIds(fast));
    expect(failingTestIds(ms)).toEqual(failingTestIds(fast));
  });

  test('the ids must add up to the failed-test count jest reports in every run (workspaces included)', () => {
    const one = jestOutput([A]);
    // a second workspace whose jest run failed tests we cannot see blocks for
    expect(failingTestIds(`${one}\nTests:       2 failed, 1 passed, 3 total\n`)).toBeNull();
    // two workspaces that each fail the same file and title: one id, two failures
    expect(failingTestIds(`${one}\n${one}`)).toBeNull();
    // no summary line at all
    expect(failingTestIds('FAIL tests/a.test.js\n  ● a › old\n')).toBeNull();
    // two workspaces with distinct failures add up
    expect(failingTestIds(`${jestOutput([A])}\n${jestOutput([B])}`)).toHaveLength(2);
  });

  test.each([
    ['no jest output', 'npm ERR! lint failed'],
    ['a suite that failed to run', 'FAIL tests/a.test.js\n  ● Test suite failed to run\n'],
    ['a failing file without a failure block', 'FAIL tests/a.test.js\n'],
    ['a failure block before any FAIL header', '  ● orphan\n'],
    ['only a console block', 'FAIL tests/a.test.js\n  ● Console\n'],
  ])('cannot tell %s apart, so null', (_name, text) => {
    expect(failingTestIds(text)).toBeNull();
  });
});

describe('residualSignals', () => {
  test('keeps every line jest does not account for, and drops jest\'s own report and the npm wrapper', () => {
    const sha = 'a'.repeat(40);
    const out = [
      '> pkg@1.0.0 test',
      '> jest',
      '',
      'FAIL tests/a.test.js (5.2 s)',
      '  ● a › old',
      '',
      '    expect(received).toBe(expected)',
      '      at Object.<anonymous> (tests/a.test.js:3:9)',
      'Test Suites: 1 failed, 1 total',
      'Tests:       1 failed, 3 passed, 4 total',
      `npm error path /runs/${sha}/packages/x`,
      'Jest: "global" coverage threshold for lines (90%) not met',
      '✖ 3 problems (3 errors, 0 warnings)',
      'workspace foo exited with 3 after 12ms',
    ].join('\n');
    expect(residualSignals(out)).toEqual([
      'Jest: "global" coverage threshold for lines (90%) not met',
      'npm error path /runs/<sha>/packages/x',
      'workspace foo exited with # after #ms',
      '✖ 3 problems (3 errors, 0 warnings)',
    ]);
  });

  test.each([
    ['FAIL: schema drift in api.json'],
    ['fail: lint'],
    ['Pass 0 of 4 gates'],
    ['FAIL schema drift in api.json'],
    ['RUNS: 3 workers died'],
    ['pass 1 fail 2'],
  ])('a non-jest line that only starts like a jest one (%s) is kept, never taken for jest\'s report', (line) => {
    expect(residualSignals(`${line}\n`)).toHaveLength(1);
  });

  test('indented lines are jest\'s only inside a jest block', () => {
    // alone, or after a line jest does not print, an indented line is residue
    expect(residualSignals('  indented error alone\n')).toEqual(['indented error alone']);
    expect(residualSignals('FAIL tests/a.test.js\n  ● a\n    frame\nlint failed\n  indented after non-jest\n')).toEqual(['indented after non-jest', 'lint failed']);
    // inside a block (failure header, frame, console block, project-name header) it is jest's
    expect(residualSignals('FAIL tests/a.test.js (5.2 s)\n  ● a › b\n\n    expect(1)\n      at x (a.js:1:1)\n')).toEqual([]);
    expect(residualSignals('PASS server tests/a.test.js\n  console.log\n    hello\n')).toEqual([]);
  });

  test('a per-run timestamp in npm\'s debug-log line does not make two runs of one failure differ', () => {
    const line = (t) => `npm error A complete log of this run can be found in: /home/u/.npm/_logs/${t}-debug-0.log`;
    expect(residualSignals(line('2026-12-28T10_11_23_123Z'))).toEqual(residualSignals(line('2026-12-28T11_59_01_987Z')));
  });

  test('the strong lines keep their digits: 2 problems and 5 problems are different failures', () => {
    expect(residualSignals('✖ 2 problems')).not.toEqual(residualSignals('✖ 5 problems'));
  });
});

describe('runGate with tolerate_baseline_failures', () => {
  test('a slow-suite timing suffix at one commit and not at the other still matches', () => {
    const slow = { status: 1, stdout: `${jestOutput([A]).replace('FAIL tests/a.test.js', 'FAIL tests/a.test.js (5.2 s)')}`, stderr: '' };
    const { result } = gate({ tolerate: true, at: { head: slow, base: red([A]) } });
    expect(result.ok).toBe(true);
  });

  test('a non-jest failure in the same step blocks even when every jest failure is baseline (the red head cannot pass)', () => {
    const lint = (extra) => ({ status: 1, stdout: `${jestOutput([A])}\n${extra}\n`, stderr: '' });
    const { result } = gate({ tolerate: true, at: { head: lint('✖ 2 problems (2 errors, 0 warnings)'), base: red([A]) } });
    expect(result.ok).toBe(false);
    expect(result.baseline.steps[0].introduced).toEqual(['(not part of a jest failure) ✖ 2 problems (2 errors, 0 warnings)']);
  });

  test('a line shape nobody listed (a workspace whose command died) blocks, even when every jest failure is baseline', () => {
    const died = (out) => ({ status: 1, stdout: `${jestOutput([A])}\n${out}\n`, stderr: '' });
    const { result } = gate({ tolerate: true, at: { head: died('workspace packages/foo: command "build" exited with code 3'), base: red([A]) } });
    expect(result.ok).toBe(false);
    expect(result.baseline.steps[0].introduced).toEqual(['(not part of a jest failure) workspace packages/foo: command "build" exited with code #']);
  });

  test.each([
    ['an unindented line that starts like a jest header', 'FAIL: schema drift in api.json'],
    ['a line that starts with "Pass"', 'Pass 0 of 4 gates'],
    ['an indented error after a line jest does not print', 'lint failed\n  src/x.js: unexpected token'],
  ])('%s at the head only blocks even when every jest failure is baseline', (_name, extra) => {
    const head = { status: 1, stdout: `${jestOutput([A])}\n${extra}\n`, stderr: '' };
    const { result } = gate({ tolerate: true, at: { head, base: red([A]) } });
    expect(result.ok).toBe(false);
    expect(result.baseline.steps[0].introduced.length).toBeGreaterThan(0);
  });

  test('the same unlisted line at the base, with different numbers and a different timestamp, is baseline', () => {
    const died = (n, t) => ({ status: 1, stdout: `${jestOutput([A])}\nworkspace packages/foo: command "build" exited with code ${n}\nnpm error A complete log of this run can be found in: /h/_logs/${t}-debug-0.log\n`, stderr: '' });
    const { result } = gate({ tolerate: true, at: { head: died(3, '2026-12-28T10_11_23_123Z'), base: died(3, '2026-12-28T09_00_00_000Z') } });
    expect(result.ok).toBe(true);
  });

  test('the same non-jest line at the base is baseline too', () => {
    const lint = (extra) => ({ status: 1, stdout: `${jestOutput([A])}\n${extra}\n`, stderr: '' });
    const { result } = gate({ tolerate: true, at: { head: lint('npm error code 1'), base: lint('npm error code 1') } });
    expect(result.ok).toBe(true);
  });

  test('failures jest reports but prints no block for (a second workspace) block', () => {
    const extra = { status: 1, stdout: `${jestOutput([A])}\nTests:       2 failed, 1 passed, 3 total\n`, stderr: '' };
    const { result, deps } = gate({ tolerate: true, at: { head: extra, base: extra } });
    expect(result.ok).toBe(false);
    expect(deps.ran.filter((c) => c.sha === 'base')).toEqual([]);
  });

  test('off (the default): a red step blocks and the base commit is never run', () => {
    const { result, deps } = gate({ tolerate: undefined, at: { head: red([A]), base: red([A]) } });
    expect(result.ok).toBe(false);
    expect(keys(result)).toEqual(['step-failed']);
    expect(deps.ran.filter((c) => c.sha === 'base')).toEqual([]);
    expect(result.baseline).toBeUndefined();
  });

  test('every failing test is also red at the base: the run passes and the failures are reported as baseline', () => {
    const { result, deps, logDir } = gate({ tolerate: true, at: { head: red([A, B]), base: red([B, A]) } });
    expect(result.ok).toBe(true);
    expect(result.failures).toEqual([]);
    expect(result.nodes[0]).toMatchObject({ node: 22, ok: true });
    expect(result.nodes[0].steps).toEqual([{ name: 'test', status: 'FAIL', baseline: true }]);
    expect(result.baselineFailures).toHaveLength(1);
    expect(result.baselineFailures[0]).toMatchObject({ kind: 'baseline-failure', step: 'test', node: 22, sha: headSha });
    expect(result.baselineFailures[0].failing).toEqual(['tests/a.test.js :: a › old failure', 'tests/b.test.js :: b › another old failure']);
    expect(result.baseline).toMatchObject({ baseSha, tolerated: true });
    expect(deps.ran.filter((c) => c.sha === 'base')).toHaveLength(1);
    // the baseline output is kept beside the head's, named by commit
    const logs = fs.readdirSync(logDir);
    expect(logs.some((f) => f.startsWith(baseSha.slice(0, 12)))).toBe(true);
    expect(logs.some((f) => f.startsWith(headSha.slice(0, 12)))).toBe(true);
    expect(fs.existsSync(result.baselineFailures[0].baselineLog)).toBe(true);
  });

  test('a test the head adds in a file that is already red at the base still blocks', () => {
    const { result } = gate({ tolerate: true, at: { head: red([A, NEW]), base: red([A]) } });
    expect(result.ok).toBe(false);
    expect(keys(result)).toEqual(['step-failed']);
    expect(result.baselineFailures).toBeUndefined();
    expect(result.baseline).toMatchObject({ tolerated: false });
    expect(result.baseline.steps[0].introduced).toEqual(['tests/a.test.js :: a › added by the PR']);
  });

  test('a step that passes at the base but fails at the head blocks', () => {
    const { result } = gate({ tolerate: true, at: { head: red([A]), base: { status: 0, stdout: '', stderr: '' } } });
    expect(result.ok).toBe(false);
    expect(keys(result)).toEqual(['step-failed']);
  });

  test('output that cannot be told apart is the head\'s own failure and the base is not even run', () => {
    const { result, deps } = gate({ tolerate: true, at: { head: { status: 1, stdout: 'npm ERR! something', stderr: '' }, base: red([A]) } });
    expect(result.ok).toBe(false);
    expect(deps.ran.filter((c) => c.sha === 'base')).toEqual([]);
  });

  test('a different exit status at the base is not the same failure', () => {
    const { result } = gate({ tolerate: true, at: { head: red([A]), base: { ...red([A]), status: 2 } } });
    expect(result.ok).toBe(false);
  });

  test('a timed-out step is never tolerated', () => {
    const { result } = gate({ tolerate: true, at: { head: () => ({ status: null, timedOut: true, stdout: jestOutput([A]), stderr: '' }), base: red([A]) } });
    expect(result.ok).toBe(false);
    expect(keys(result)).toEqual(['step-failed']);
  });

  test('without a base commit, or with the head as its own base, nothing is tolerated', () => {
    expect(gate({ tolerate: true, extra: { baseSha: undefined }, at: { head: red([A]), base: red([A]) } }).result.ok).toBe(false);
    expect(gate({ tolerate: true, extra: { baseSha: headSha }, at: { head: red([A]), base: red([A]) } }).result.ok).toBe(false);
    expect(gate({ tolerate: true, extra: { baseSha: 'main' }, at: { head: red([A]), base: red([A]) } }).result.ok).toBe(false);
  });

  test('a base that cannot be fetched leaves the run red', () => {
    const { result } = gate({ tolerate: true, extra: { baseSha: 'f'.repeat(40) }, at: { head: red([A]), base: red([A]) } });
    expect(result.ok).toBe(false);
    expect(result.baseline).toMatchObject({ tolerated: false });
    expect(result.baseline.error).toMatch(/base commit could not be run/);
  });

  test('another kind of failure in the same run (a tampered clone) is not tolerated', () => {
    const at = { head: red([A]), base: red([A]) };
    const approvalSet = validateConfig(CONFIG(true)).approvalSet;
    const deps = fakeDeps(at);
    const base = deps.run;
    // the head's step plants an untracked file outside output_paths: kind unexpected-output
    deps.run = (cmd, o) => {
      if (cmd === 'npm test' && !o.cwd.includes(baseSha)) fs.writeFileSync(path.join(o.cwd, 'planted.txt'), 'x');
      return base(cmd, o);
    };
    const result = runGate({ repoRoot: repo, headSha, baseSha, approvalSet, failureLogDir: path.join(tmp, 'logs') }, deps);
    expect(result.ok).toBe(false);
    expect(keys(result)).toEqual(expect.arrayContaining(['unexpected-output']));
    expect(result.baselineFailures).toBeUndefined();
    expect(deps.ran.filter((c) => c.sha === 'base')).toEqual([]);
  });
});

describe('postStatus target_url', () => {
  const base = { repo: 'o/r', sha: 'a'.repeat(40), state: 'success', context: 'c', description: 'd' };
  const ok = () => ({ status: 0, stdout: '{"id":1}', stderr: '' });

  test('is sent as target_url when given, and omitted when not', () => {
    let argv;
    expect(postStatus({ ...base, targetUrl: 'https://github.com/o/r/pull/7', run: (_c, a) => ((argv = a), ok()) }).published).toBe(true);
    expect(argv).toEqual(expect.arrayContaining(['-f', 'target_url=https://github.com/o/r/pull/7']));
    postStatus({ ...base, run: (_c, a) => ((argv = a), ok()) });
    expect(argv.join(' ')).not.toMatch(/target_url/);
  });

  test.each(['http://x.test/a', 'javascript:alert(1)', 'https://x.test/a b', 'https://x.test/' + 'a'.repeat(300), 7])('refuses %p', (u) => {
    const r = postStatus({ ...base, targetUrl: u, run: ok });
    expect(r.published).toBe(false);
    expect(r.reason).toMatch(/targetUrl/);
  });
});
