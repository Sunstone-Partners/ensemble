'use strict';

/**
 * TRD-005-TEST (TRD-2026-618a7d9b): `ensemble implement close` and the lifecycle report.
 *
 * Every scenario drives `main(argv, ctx)` through the real registry, against a real git
 * repository and the stateful tracker stub. Whether a report exists is read off the disk, never
 * off the verb's say-so; what the close commit holds off real `git` output.
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const yaml = require('js-yaml');

const { buildRegistry } = require('../lib/ensemble-cli');
const { generate } = require('../lib/lifecycle-report-cli');
const { deriveSlug } = require('../lib/trd-cli');
const { deriveStatus } = require('../lib/pr-review-status');
const { statePath, writeState } = require('../lib/pr-review-state');
const { expectMatchesOutputSchema, makeCtx, runMain } = require('./helpers/engine-run');
const { initRepo, makeRepo, writeToolchainYaml } = require('./helpers/engine-repo');
const { createTrackerStub, fixturePrd, fixtureTrd } = require('./fixtures/engine/tracker-stub');

const TAG = '2026-aaaa1111-widget-engine';
const TRD_PATH = `docs/TRD/TRD-${TAG}.md`;
const PRD_PATH = `docs/PRD/PRD-${TAG}.md`;
const UNTAGGED_TRD = 'docs/TRD/widget-engine.md';
const SLUG = deriveSlug(TRD_PATH);
const BEADS_EXPORT = '.beads/issues.jsonl';
const REPORT = `docs/reports/${TAG}-lifecycle-report.md`;
const SATISFIES = { 'TRD-001': 'REQ-001', 'TRD-003': 'REQ-002', 'TRD-004': 'REQ-003' };
const NOW = Math.floor(Date.UTC(2026, 2, 14, 12, 0, 0) / 1000);

jest.setTimeout(240000);

const spec = () => buildRegistry().get('implement', 'close');

function writeWorkflowAdapter(fx) {
  const bin = path.join(fx.binDir, 'fixture-workflow');
  const source = [
    '#!/usr/bin/env node',
    "'use strict';",
    "const { execFileSync } = require('child_process');",
    'const argv = process.argv.slice(2);',
    "const git = args => execFileSync('git', args, { encoding: 'utf8' });",
    "if (argv[0] === 'status') { process.exit(0); }",
    "if (argv[0] === 'commit') { process.stdout.write(git(['commit', '-m', argv[1]])); process.exit(0); }",
    "if (argv[0] === 'merge-base') { process.stdout.write(git(['merge-base', argv[1], argv[2]]).trim()); process.exit(0); }",
    "process.stderr.write('stub fixture-workflow: unexpected ' + JSON.stringify(argv) + '\\n');",
    'process.exit(1);',
  ].join('\n');
  fs.writeFileSync(bin, `${source}\n`, { mode: 0o755 });
  fs.chmodSync(bin, 0o755);
  const skillDir = path.join(fx.root, 'packages', 'fixture-pkg', 'skills', 'fixture-workflow');
  fs.mkdirSync(skillDir, { recursive: true });
  fs.writeFileSync(
    path.join(skillDir, 'adapter.yaml'),
    yaml.dump({
      adapter: 'fixture-workflow',
      version: '1.0.0',
      categories: ['workflow'],
      contract: { workflow: '1.0' },
      binaries: ['fixture-workflow'],
      allowlist: [{ bin: 'fixture-workflow', sub: ['status', 'commit', 'merge-base'] }],
      env: [],
      health: [],
      detect: [],
      capabilities: {
        'workflow.status': { run: ['fixture-workflow', 'status'] },
        'workflow.commit': { run: ['fixture-workflow', 'commit', '${message}'] },
        'workflow.merge-base': {
          run: ['fixture-workflow', 'merge-base', '${refA}', '${refB}'],
          parse: { format: 'text', map: { sha: '$' } },
        },
      },
    })
  );
  fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '# fixture-workflow\n');
}

function git(fx, args) {
  return execFileSync('git', args, { cwd: fx.root, env: fx.env, encoding: 'utf8' }).trim();
}

/** A tagged pair (TRD names its PRD with `prd_reference`) or, with `tagged: false`, the untagged fixture. */
function closeRepo({ tagged = true, criteria = false } = {}) {
  const trdPath = tagged ? TRD_PATH : UNTAGGED_TRD;
  const prdPath = tagged ? PRD_PATH : 'docs/PRD/PRD-fixture.md';
  let trd = fixtureTrd({
    prd: true,
    satisfies: SATISFIES,
    targetFiles: true,
    ...(criteria
      ? { validates: { 'TRD-001-TEST': 'AC-001-1, AC-001-2, AC-001-3', 'TRD-003-TEST': 'AC-002-1', 'TRD-004-TEST': 'AC-003-1' } }
      : {}),
  });
  if (tagged) trd = trd.replace('prd: docs/PRD/PRD-fixture.md', `prd: ${PRD_PATH}\nprd_reference: ${PRD_PATH}`);
  const fx = makeRepo({
    files: {
      'README.md': 'widget engine\n',
      'package.json': `${JSON.stringify({ name: SLUG, version: '1.0.0', scripts: { test: 'node -e "process.exit(0)"' } })}\n`,
      [trdPath]: trd,
      [prdPath]: fixturePrd(criteria ? { acs: true } : {}),
      ...(criteria
        ? {
            'src/render.js': 'module.exports = () => "report";\n',
            'tests/widget-store.test.js': "test('proves it', () => {});\n",
            'tests/widget-delete.test.js': "test('proves it', () => {});\n",
          }
        : {}),
      [BEADS_EXPORT]: '',
    },
    init: false,
  });
  fx.trdPath = trdPath;
  fx.slug = deriveSlug(trdPath);
  fx.tracker = createTrackerStub(fx.root, {});
  writeWorkflowAdapter(fx);
  writeToolchainYaml(
    fx.root,
    `${fs.readFileSync(path.join(fx.root, '.ensemble', 'toolchain.yaml'), 'utf8')}workflow: fixture-workflow\n`
  );
  initRepo(fx, {});
  const preflight = runMain(
    ['tool', 'preflight', '--require', 'tracker.list', '--run-id', 'r1'],
    makeCtx({ cwd: fx.root, env: fx.env })
  );
  expect(preflight.exitCode).toBe(0);
  const calls = JSON.parse(
    execFileSync(process.execPath, [path.join(__dirname, '..', 'lib', 'trd-cli.js'), 'scaffold-calls', trdPath, '--json'], {
      cwd: fx.root,
      env: fx.env,
      encoding: 'utf8',
    })
  );
  fx.ids = fx.tracker.seedFromPlan(calls);
  return fx;
}

function finishBuild(fx) {
  for (const issue of fx.tracker.issues()) if (issue.type !== 'epic') fx.tracker.setStatus(issue.id, 'closed');
}

function recordReview(fx) {
  const sha = git(fx, ['rev-parse', 'HEAD']);
  const tree = git(fx, ['rev-parse', 'HEAD^{tree}']);
  const prId = `${fx.slug}-completion`;
  const status = deriveStatus({
    baseSha: sha,
    coverage: { gaps: [], status: 'complete' },
    findingCounts: { actionable: 0, awaitingDecision: 0, deferred: 0, total: 0 },
    headSha: sha,
    headTreeSha: tree,
    remotePhase: 'REMOTE_REVIEW_COMPLETE',
    reviewedHeadSha: sha,
    reviewedTreeSha: tree,
    roundsUsed: 0,
    tests: { command: 'npm test', exitCode: 0, passed: true },
  });
  expect(writeState(statePath(prId, fx.root), { ...status, headSha: sha, prId }, { cwd: fx.root }).ok).toBe(true);
}

/** Non-interactive by default; `{ interactive: true }` drops the flag. */
function close(fx, { interactive = false, args = [], confirm = false } = {}) {
  // An interactive run meets the workflow adapter's one-time confirmation gate; the env var pre-confirms it
  // without making the run non-interactive (the engine does not read it as such).
  const env = confirm ? { ...fx.env, ENSEMBLE_NON_INTERACTIVE: '1' } : fx.env;
  const globals = interactive ? ['--run-id', 'r1'] : ['--run-id', 'r1', '--non-interactive'];
  return runMain([...globals, 'implement', 'close', fx.trdPath, ...args], makeCtx({ cwd: fx.root, env, now: NOW }));
}

const readyRepo = opts => {
  const fx = closeRepo(opts);
  finishBuild(fx);
  recordReview(fx);
  return fx;
};
const exists = (fx, rel) => fs.existsSync(path.join(fx.root, rel));
const reportFiles = fx =>
  fs.existsSync(path.join(fx.root, 'docs', 'reports'))
    ? fs.readdirSync(path.join(fx.root, 'docs', 'reports')).filter(f => f.endsWith('-lifecycle-report.md'))
    : [];
const epicClosed = fx => fx.tracker.issues().find(i => i.type === 'epic').status === 'closed';
const checked = (fx, result) => {
  expectMatchesOutputSchema(spec(), result.envelope);
  return result;
};

describe('close writes the lifecycle report', () => {
  test('report on close: the file exists, the result names it, the commit holds only the beads export', () => {
    const fx = readyRepo();
    const { envelope, exitCode } = checked(fx, close(fx));
    expect(exitCode).toBe(0);
    expect(envelope.status).toBe('OK');
    expect(exists(fx, REPORT)).toBe(true);
    expect(envelope.data.LIFECYCLE_REPORT_PATH).toBe(REPORT);
    expect(envelope.data.MESSAGE).toContain(REPORT);
    expect(git(fx, ['show', '--name-only', '--format=', 'HEAD']).split('\n')).toEqual([BEADS_EXPORT]);
    expect(git(fx, ['status', '--porcelain', '--', REPORT])).toMatch(/^\?\?/);
    // The report records a COMPLETE close: no override statement.
    expect(fs.readFileSync(path.join(fx.root, REPORT), 'utf8')).not.toMatch(/Close override/);
  });

  test('success has no failure line: MESSAGE is clean and WARNINGS has no report entry', () => {
    const fx = readyRepo();
    const { envelope } = checked(fx, close(fx));
    expect(envelope.data.MESSAGE).not.toContain('LIFECYCLE REPORT FAILED');
    expect(envelope.data.WARNINGS.join('\n')).not.toMatch(/lifecycle report/i);
  });

  test('report already present: exactly one report for the tag remains', () => {
    const fx = readyRepo();
    expect(generate({ trd: fx.trdPath, root: fx.root }, { runReader: () => ({ ok: true, run: null }) }).ok).toBe(true);
    expect(reportFiles(fx)).toEqual([`${TAG}-lifecycle-report.md`]);
    const { envelope } = checked(fx, close(fx));
    expect(envelope.data.LIFECYCLE_REPORT_PATH).toBe(REPORT);
    expect(reportFiles(fx)).toEqual([`${TAG}-lifecycle-report.md`]);
  });

  test('override close: the report states INCOMPLETE and overridden; a COMPLETE close states no override', () => {
    const fx = readyRepo();
    fx.tracker.setSuite({ exitCode: 1, output: 'FAIL tests/widget-store.test.js\n' });
    const r0 = close(fx, { interactive: true, args: ['--override-incomplete'], confirm: true });
    const { envelope, exitCode } = checked(fx, r0);
    expect(exitCode).toBe(0);
    expect(envelope.data).toMatchObject({ OVERRIDDEN: true, VERDICT: 'INCOMPLETE', LIFECYCLE_REPORT_PATH: REPORT });
    const text = fs.readFileSync(path.join(fx.root, REPORT), 'utf8');
    expect(text).toMatch(/Close override/);
    expect(text).toMatch(/Verdict: INCOMPLETE/);
    expect(text).toMatch(/Close: overridden/);
    expect(envelope.data.COMMIT.committed).toBe(true);
    expect(text).toMatch(/Gap count: 1/);
    expect(git(fx, ['show', '--name-only', '--format=', 'HEAD']).split('\n')).toEqual([BEADS_EXPORT]);
  });
});

describe('an override of the missing criterion review is not an INCOMPLETE override', () => {
  test('review-skipped override close: ordinary report, no Close override section, no INCOMPLETE statement', () => {
    const fx = readyRepo({ criteria: true });
    const { envelope, exitCode } = checked(fx, close(fx, { interactive: true, args: ['--override-incomplete'], confirm: true }));
    expect(exitCode).toBe(0);
    expect(envelope.data).toMatchObject({ OVERRIDDEN: true, VERDICT: 'COMPLETE', LIFECYCLE_REPORT_PATH: REPORT });
    const text = fs.readFileSync(path.join(fx.root, REPORT), 'utf8');
    expect(text).not.toMatch(/Close override/);
    expect(text).not.toMatch(/INCOMPLETE/);
  });
});

describe('a refused close writes nothing', () => {
  test('open beads: refused, no report file, the result names none', () => {
    const fx = readyRepo();
    fx.tracker.setStatus(fx.ids[`[trd:${fx.slug}:task:TRD-004]`], 'open');
    const { envelope, exitCode } = close(fx);
    expect(exitCode).toBe(1);
    expect(envelope.status).toBe('REFUSED');
    expect(reportFiles(fx)).toEqual([]);
    expect(JSON.stringify(envelope)).not.toContain('LIFECYCLE_REPORT_PATH');
    expect(JSON.stringify(envelope)).not.toContain('lifecycle-report');
    expect(epicClosed(fx)).toBe(false);
  });

  test('non-interactive INCOMPLETE with the override flag: refused, no report', () => {
    const fx = readyRepo();
    fx.tracker.setSuite({ exitCode: 1, output: 'FAIL tests/widget-store.test.js\n' });
    const { envelope, exitCode } = close(fx, { args: ['--override-incomplete'] });
    expect(exitCode).toBe(1);
    expect(envelope.status).toBe('REFUSED');
    expect(envelope.error.code).toBe('COMPLETION_INCOMPLETE');
    expect(reportFiles(fx)).toEqual([]);
    expect(JSON.stringify(envelope)).not.toContain('LIFECYCLE_REPORT_PATH');
    expect(epicClosed(fx)).toBe(false);
  });
});

describe('a failed report is visible and changes nothing else', () => {
  test('a symbolic link at the report path: failure line in MESSAGE and WARNINGS, no path, same verdict and exit', () => {
    const passing = readyRepo();
    const pass = checked(passing, close(passing));

    const fx = readyRepo();
    fs.mkdirSync(path.join(fx.root, 'docs', 'reports'), { recursive: true });
    const outside = path.join(fx.root, 'fixture-home', 'elsewhere.md');
    fs.writeFileSync(outside, 'untouched\n');
    fs.symlinkSync(outside, path.join(fx.root, REPORT));
    const fail = checked(fx, close(fx));

    expect(fail.exitCode).toBe(pass.exitCode);
    expect(fail.envelope.status).toBe(pass.envelope.status);
    expect(fail.envelope.data.MESSAGE).toMatch(/LIFECYCLE REPORT FAILED: .+/);
    expect(fail.envelope.data.MESSAGE.endsWith(fail.envelope.data.WARNINGS[fail.envelope.data.WARNINGS.length - 1])).toBe(true);
    expect(fail.envelope.data.WARNINGS.some(w => w.startsWith('LIFECYCLE REPORT FAILED'))).toBe(true);
    expect(fail.envelope.data).not.toHaveProperty('LIFECYCLE_REPORT_PATH');
    for (const key of ['VERDICT', 'OVERRIDDEN', 'MODE', 'REVIEW']) expect(fail.envelope.data[key]).toBe(pass.envelope.data[key]);
    expect(fail.envelope.data.EPIC_ID).toBeTruthy();
    expect(epicClosed(fx)).toBe(true);
    // The planted link is the only thing at the report path: nothing written through it, no temp or partial file.
    expect(fs.lstatSync(path.join(fx.root, REPORT)).isSymbolicLink()).toBe(true);
    expect(fs.readFileSync(outside, 'utf8')).toBe('untouched\n');
    expect(fs.readdirSync(path.join(fx.root, 'docs', 'reports')).filter(f => f.includes('lifecycle-report'))).toEqual([
      `${TAG}-lifecycle-report.md`,
    ]);
    expect(fs.readdirSync(path.join(fx.root, 'docs', 'reports')).filter(f => /tmp|\.partial|\.new/i.test(f))).toEqual([]);
    expect(git(fx, ['show', '--name-only', '--format=', 'HEAD']).split('\n')).toEqual([BEADS_EXPORT]);
  });

  test('untagged pair still closes: epic closed, no report written, the failure line names the cause', () => {
    const fx = readyRepo({ tagged: false });
    const { envelope, exitCode } = checked(fx, close(fx));
    expect(exitCode).toBe(0);
    expect(envelope.status).toBe('OK');
    expect(envelope.data.VERDICT).toBe('COMPLETE');
    expect(epicClosed(fx)).toBe(true);
    expect(reportFiles(fx)).toEqual([]);
    expect(envelope.data).not.toHaveProperty('LIFECYCLE_REPORT_PATH');
    expect(envelope.data.MESSAGE).toMatch(/LIFECYCLE REPORT FAILED: \S+/);
    expect(envelope.data.WARNINGS.some(w => /^LIFECYCLE REPORT FAILED: \S+/.test(w))).toBe(true);
  });
});
