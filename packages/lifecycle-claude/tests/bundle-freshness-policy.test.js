'use strict';
// Tests for tests/helpers/bundle-freshness-policy.js (TRD-004-TEST, REQ-003, AC-003-2).
// The helper is pure: every case passes an env object and never touches process.env.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { SETTING, resolvePolicy, shouldCompareBundle } = require('./helpers/bundle-freshness-policy');

const PKG = path.join(__dirname, '..');

describe('resolvePolicy', () => {
  test.each([
    ['unset', {}, 'always'],
    ['empty', { [SETTING]: '' }, 'always'],
    ['always', { [SETTING]: 'always' }, 'always'],
    ['release', { [SETTING]: 'release' }, 'release'],
    ['padded and upper-case', { [SETTING]: ' RELEASE ' }, 'release'],
    ['unknown value (fails closed)', { [SETTING]: 'sometimes' }, 'always'],
  ])('%s -> %s', (_label, env, expected) => {
    expect(resolvePolicy(env)).toBe(expected);
  });
});

describe('shouldCompareBundle', () => {
  const release = { [SETTING]: 'release' };
  const prIntoDev = { GITHUB_EVENT_NAME: 'pull_request', GITHUB_BASE_REF: 'dev' };

  test.each([
    ['unset', {}],
    ['always', { [SETTING]: 'always' }],
    ['unknown value', { [SETTING]: 'bogus' }],
  ])('policy %s compares for every event, including a PR into dev', (_label, policy) => {
    for (const event of [
      {},
      prIntoDev,
      { GITHUB_EVENT_NAME: 'pull_request_target', GITHUB_BASE_REF: 'dev' },
      { GITHUB_EVENT_NAME: 'pull_request', GITHUB_BASE_REF: 'main' },
      { GITHUB_EVENT_NAME: 'push', GITHUB_REF_NAME: 'dev' },
      { GITHUB_EVENT_NAME: 'push', GITHUB_REF_NAME: 'feature/x' },
      { GITHUB_EVENT_NAME: 'workflow_dispatch' },
    ]) {
      expect(shouldCompareBundle({ ...policy, ...event })).toBe(true);
    }
  });

  test('release + pull_request into dev does not compare (AC-003-2)', () => {
    expect(shouldCompareBundle({ ...release, ...prIntoDev })).toBe(false);
  });

  test('release + pull_request_target into dev does not compare', () => {
    expect(shouldCompareBundle({ ...release, GITHUB_EVENT_NAME: 'pull_request_target', GITHUB_BASE_REF: 'dev' })).toBe(false);
  });

  test.each(['dev', 'main'])('release + push to %s compares', (branch) => {
    expect(shouldCompareBundle({ ...release, GITHUB_EVENT_NAME: 'push', GITHUB_REF_NAME: branch })).toBe(true);
  });

  test('release + push to a non-release branch does not compare', () => {
    expect(shouldCompareBundle({ ...release, GITHUB_EVENT_NAME: 'push', GITHUB_REF_NAME: 'feature/x' })).toBe(false);
  });

  test('release + pull_request into main compares', () => {
    expect(shouldCompareBundle({ ...release, GITHUB_EVENT_NAME: 'pull_request', GITHUB_BASE_REF: 'main' })).toBe(true);
  });

  test('release + padded policy value still relaxes a PR into dev', () => {
    expect(shouldCompareBundle({ [SETTING]: ' Release ', ...prIntoDev })).toBe(false);
  });

  test.each([
    ['no event (local run)', {}],
    ['unknown event', { GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_BASE_REF: 'dev' }],
    ['pull_request with missing base', { GITHUB_EVENT_NAME: 'pull_request' }],
  ])('release + %s compares', (_label, event) => {
    expect(shouldCompareBundle({ ...release, ...event })).toBe(true);
  });

  test('with no argument it reads process.env (saved and restored)', () => {
    const keys = [SETTING, 'GITHUB_EVENT_NAME', 'GITHUB_BASE_REF', 'GITHUB_REF_NAME'];
    const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
    try {
      process.env[SETTING] = 'release';
      process.env.GITHUB_EVENT_NAME = 'pull_request';
      process.env.GITHUB_BASE_REF = 'dev';
      expect(shouldCompareBundle()).toBe(false);
      expect(resolvePolicy()).toBe('release');
      delete process.env[SETTING];
      expect(shouldCompareBundle()).toBe(true);
    } finally {
      for (const k of keys) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
    }
  });
});

// Proof the comparison can still fail: run the real lifecycle.test.js in a scratch copy of the package whose committed
// bundle is stale (one byte appended), under each event, in a child jest. Bun detection is not re-implemented here: a
// CONTROL child (unmodified bundle, default policy) runs first, synchronously at module load so the proofs can be
// registered as test or test.skip. Its freshness result decides: passed -> bun is available and the proofs run;
// pending with no CI -> bun was not found, proofs are skipped; anything else (child failed, or pending under CI) -> the
// proofs are replaced by one failing test that says why.
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;]*m/g;
const FRESHNESS_NAME = 'the committed bundle matches a fresh build';
const SKIP_PLACEHOLDER = 'freshness check is skipped';

const childJest = (pkgCopy, env) => {
  const childEnv = { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0', ...env };
  for (const k of ['GITHUB_EVENT_NAME', 'GITHUB_REF_NAME', 'GITHUB_BASE_REF', SETTING]) if (!(k in env)) delete childEnv[k];
  return spawnSync(process.execPath, [require.resolve('jest/bin/jest'), 'tests/lifecycle.test.js', '-t', FRESHNESS_NAME, '--runInBand', '--json', '--rootDir', pkgCopy], {
    cwd: pkgCopy,
    env: childEnv,
    encoding: 'utf8',
    timeout: 120000,
  });
};

// The child's `--json` report: the freshness assertion (the real test when comparing, else the skip placeholder).
const freshnessResult = (r) => {
  const report = JSON.parse(r.stdout);
  const all = report.testResults.flatMap((t) => t.assertionResults);
  const placeholder = all.find((a) => a.title.includes(SKIP_PLACEHOLDER));
  if (placeholder) return placeholder;
  const hit = all.filter((a) => a.title.includes(FRESHNESS_NAME));
  if (hit.length !== 1) throw new Error(`expected exactly one freshness assertion in the child report, found ${hit.length}`);
  return hit[0];
};

const setUpScratch = () => {
  // Layout mirrors the repo so src/main.ts's ../../pi-extension and agent-core imports resolve.
  const created = fs.mkdtempSync(path.join(os.tmpdir(), 'lc-stale-'));
  try {
    return buildScratch(created);
  } catch (err) {
    fs.rmSync(created, { recursive: true, force: true });
    throw err;
  }
};

const buildScratch = (initialRoot) => {
  const root = fs.realpathSync(initialRoot);
  const packages = path.join(root, 'packages');
  const pkgCopy = path.join(packages, 'lifecycle-claude');
  fs.mkdirSync(packages);
  for (const entry of ['src', 'bundle', 'tests', 'hooks', 'scripts', 'package.json']) {
    fs.cpSync(path.join(PKG, entry), path.join(pkgCopy, entry), { recursive: true });
  }
  for (const sibling of ['agent-core', 'pi-extension']) {
    // Copied, not symlinked: bun records resolved real paths in the bundle's comments, so symlinks would change its bytes.
    fs.cpSync(path.join(PKG, '..', sibling), path.join(packages, sibling), { recursive: true, filter: (src) => path.basename(src) !== 'node_modules' });
  }
  // bun records resolved real paths in the bundle's comments, so the scratch tree must be real, not symlinked, for the
  // unmodified copy to rebuild byte-for-byte. node_modules gets a copy of just the packages the bundle names in those
  // comments, plus workspace links (e.g. @sunstone-partners/ensemble-agent-core) repointed at the scratch copies.
  const repoModules = path.join(PKG, '..', '..', 'node_modules');
  const repoPackages = fs.realpathSync(path.join(PKG, '..'));
  const bundled = new Set();
  for (const m of fs.readFileSync(path.join(PKG, 'bundle', 'lifecycle.cjs'), 'utf8').matchAll(/node_modules\/((?:@[^/\s]+\/)?[^/\s]+)\//g)) bundled.add(m[1]);
  // The child needs a real bun to rebuild the bundle, and bun's own tree is never named in the bundle's comments, so
  // the copy would have no bun at all and the freshness assertion would skip as `pending` -- which the control check
  // reads as a failed control rather than a missing tool. The binary is placed under node_modules/@oven/<pkg>/bin/,
  // which is the only candidate the child resolves with a platform exe name: its node_modules/bun/bin path is spelled
  // with bun.exe on every platform, so a Linux child never finds a binary placed there.
  const placeBun = () => {
    const exeName = process.platform === 'win32' ? 'bun.exe' : 'bun';
    const recorded = fs.readFileSync(path.join(PKG, 'bundle', 'BUN_VERSION'), 'utf8').trim();
    const versionOf = (exe) => {
      const r = spawnSync(exe, ['--version'], { encoding: 'utf8' });
      return r.status === 0 ? r.stdout.trim() : null;
    };
    const candidates = [];
    for (const modules of [path.join(PKG, 'node_modules'), repoModules]) {
      const scope = path.join(modules, '@oven');
      if (!fs.existsSync(scope)) continue;
      for (const pkg of fs.readdirSync(scope)) candidates.push(path.join(scope, pkg, 'bin', exeName));
    }
    const exe = candidates.find((c) => fs.existsSync(c) && versionOf(c) === recorded);
    if (!exe) return;
    // Mirror the layout the child scans: node_modules/@oven/<pkg>/bin/<exeName>, whatever package the real binary
    // came from and whether it was found under the package or the root node_modules.
    const pkgName = path.basename(path.dirname(path.dirname(exe))); // <exe> sits in <pkg>/bin
    const to = path.join(scratchModules, '@oven', pkgName, 'bin', exeName);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(fs.realpathSync(exe), to);
  };
  const scratchModules = path.join(root, 'node_modules');
  fs.mkdirSync(scratchModules);
  const place = (name) => {
    const from = path.join(repoModules, name);
    const to = path.join(scratchModules, name);
    if (!fs.existsSync(from)) return;
    fs.mkdirSync(path.dirname(to), { recursive: true });
    const real = fs.realpathSync(from);
    if (real.startsWith(repoPackages + path.sep)) fs.symlinkSync(path.join(packages, path.relative(repoPackages, real)), to, 'dir');
    else if (bundled.has(name)) fs.cpSync(real, to, { recursive: true, filter: (src) => path.basename(src) !== 'node_modules' });
  };
  for (const name of fs.readdirSync(repoModules)) {
    if (name.startsWith('@')) {
      for (const child of fs.readdirSync(path.join(repoModules, name))) place(`${name}/${child}`);
    } else {
      place(name);
    }
  }
  placeBun();
  return { root, pkgCopy };
};

const scratch = setUpScratch();
let controlProblem = null;
let controlSkipped = false;
try {
  const r = childJest(scratch.pkgCopy, {});
  const result = freshnessResult(r);
  if (result.status === 'passed' && r.status === 0) {
    // bun is available and the unmodified bundle is fresh: the proofs can run.
  } else if (result.status === 'pending' && r.status === 0 && !process.env.CI) {
    controlSkipped = true; // no matching bun here and no CI: mirror lifecycle.test.js and skip
  } else {
    controlProblem = `control child (unmodified bundle, default policy): freshness test is '${result.status}', jest exit ${r.status}${result.status === 'pending' ? ' (recorded bun not found while CI is set)' : ''}.\n${(r.stderr || '').replace(ANSI, '').slice(-2000)}`;
  }
} catch (err) {
  controlProblem = `control child did not produce a usable report: ${err.message}`;
}
const removeScratch = () => fs.rmSync(scratch.root, { recursive: true, force: true });
// Registered at file level, not inside the describe: jest skips a describe's hooks when all its tests are skipped,
// which would leak the scratch tree whenever the control run is skipped. The exit hook covers a throw below.
afterAll(removeScratch);
process.once('exit', removeScratch);
if (!controlProblem && !controlSkipped) {
  try {
    const bundle = path.join(scratch.pkgCopy, 'bundle', 'lifecycle.cjs');
    fs.writeFileSync(bundle, `${fs.readFileSync(bundle, 'utf8')}// stale\n`);
  } catch (err) {
    removeScratch();
    throw err;
  }
}

describe('the freshness test in lifecycle.test.js, run against a stale bundle', () => {

  if (controlProblem) {
    test('the control run (unmodified bundle) passes the freshness test, so the stale-bundle proofs can run', () => {
      throw new Error(controlProblem);
    });
  }
  const maybe = controlProblem || controlSkipped ? test.skip : test;
  const staleFailure = (r) => {
    expect(r.status).not.toBe(0);
    const result = freshnessResult(r);
    expect(result.status).toBe('failed');
    // A byte mismatch, not a bun build failure: the build step asserts `status` is 0 and the mismatch compares strings.
    const messages = result.failureMessages.join('\n').replace(ANSI, '');
    expect(messages).not.toBe('');
    expect(messages).toMatch(/toBe/);
    expect(messages).not.toMatch(/Expected: 0\b/);
    expect(messages).toMatch(/\/\/ stale/);
  };

  maybe('a merge into dev under release with a stale bundle fails the freshness test', () => {
    staleFailure(childJest(scratch.pkgCopy, { GITHUB_EVENT_NAME: 'push', GITHUB_REF_NAME: 'dev', [SETTING]: 'release' }));
  }, 150000);

  maybe('the default policy with a stale bundle fails the freshness test', () => {
    staleFailure(childJest(scratch.pkgCopy, {}));
  }, 150000);

  maybe('a PR into dev under release with the same stale bundle skips the freshness test and passes', () => {
    const r = childJest(scratch.pkgCopy, { GITHUB_EVENT_NAME: 'pull_request', GITHUB_BASE_REF: 'dev', [SETTING]: 'release' });
    expect(r.status).toBe(0);
    const result = freshnessResult(r);
    expect(result.status).toBe('pending'); // jest reports a skipped test as pending
    expect(result.title).toMatch(/skipped by ENSEMBLE_BUNDLE_FRESHNESS=release/);
  }, 150000);
});
