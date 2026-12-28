'use strict';

/**
 * TRD-002-TEST: release-prep.js run as a CLI against fixture git repos (never the real checkout, never /tmp).
 * Fixtures live under ENSEMBLE_TEST_SCRATCH if set, else ~/.omp/ensemble-tests. The scripts under test are copied
 * into each fixture's scripts/ dir because they resolve their root from __dirname.
 * Covers AC-013-1..4, AC-004-1/2, AC-005-2, AC-006-1/2, AC-010-1.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync, execFileSync } = require('child_process');

const SCRATCH = process.env.ENSEMBLE_TEST_SCRATCH || path.join(os.homedir(), '.omp', 'ensemble-tests');
const SCRIPTS = path.resolve(__dirname, '..');
const COPY = [
  'release-prep.js',
  'validate-version-sync.js',
  'validate-release-bump.js',
  'lib/package-changes.js',
];
const PKGS = ['a', 'b', 'c'];

// The suite spawns many git/node processes; the default 5s timeout is flaky.
jest.setTimeout(60000);

const json = (v) => `${JSON.stringify(v, null, 2)}\n`;
const CLEAN_ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
const sh = (cwd, cmd, args) => execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: CLEAN_ENV });
const git = (root, ...args) => sh(root, 'git', ['-c', 'commit.gpgsign=false', ...args]);
const abs = (root, rel) => path.join(root, rel);
const read = (root, rel) => fs.readFileSync(abs(root, rel), 'utf8');
const readJson = (root, rel) => JSON.parse(read(root, rel));
const put = (root, rel, text) => {
  fs.mkdirSync(path.dirname(abs(root, rel)), { recursive: true });
  fs.writeFileSync(abs(root, rel), text);
};

function market(version) {
  return {
    name: 'fixture',
    version,
    plugins: [
      { name: 'ensemble-full', source: './packages/full', version },
      ...PKGS.map((p) => ({ name: `pkg-${p}`, source: `./packages/${p}`, version })),
    ],
  };
}

const ALL_DIRS = ['full', ...PKGS];
const pluginName = (d) => (d === 'full' ? 'ensemble-full' : `pkg-${d}`);

function makeFixture() {
  fs.mkdirSync(SCRATCH, { recursive: true });
  const root = fs.mkdtempSync(path.join(SCRATCH, 'release-prep-'));
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.email', 'test@example.com');
  git(root, 'config', 'user.name', 'Test');
  git(root, 'config', 'commit.gpgsign', 'false');
  put(root, 'package.json', json({ name: 'fixture-root', version: '1.0.0', private: true }));
  put(root, 'marketplace.json', json(market('1.0.0')));
  put(root, '.claude-plugin/marketplace.json', json(market('1.0.0')));
  for (const d of ALL_DIRS) {
    put(root, `packages/${d}/package.json`, json({ name: `@fixture/${d}`, version: '1.0.0' }));
    put(root, `packages/${d}/.claude-plugin/plugin.json`, json({ name: pluginName(d), version: '1.0.0' }));
    put(root, `packages/${d}/README.md`, `${d} v1\n`);
  }
  for (const f of COPY) put(root, `scripts/${f}`, fs.readFileSync(path.join(SCRIPTS, f), 'utf8'));
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'base');
  git(root, 'tag', 'base');
  git(root, 'checkout', '-q', '-b', 'work');
  return root;
}

function commit(root, files, msg) {
  for (const [rel, text] of Object.entries(files)) put(root, rel, text);
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', msg);
}

const roots = [];
const fixture = () => {
  const r = makeFixture();
  roots.push(r);
  return r;
};
afterAll(() => roots.forEach((r) => fs.rmSync(r, { recursive: true, force: true })));

const node = (root, script, args = []) => {
  const r = spawnSync('node', [abs(root, `scripts/${script}`), ...args], { cwd: root, encoding: 'utf8', env: CLEAN_ENV });
  return { code: r.status, out: r.stdout, err: r.stderr };
};
const prep = (root, ...extra) => node(root, 'release-prep.js', ['--base', 'base', ...extra]);
const versionSync = (root) => node(root, 'validate-version-sync.js');
const releaseBump = (root) => node(root, 'validate-release-bump.js', ['base']);

/** All four per-package version fields for packages/<dir>. */
function fields(root, d) {
  const entry = (rel) => readJson(root, rel).plugins.find((p) => p.source === `./packages/${d}`).version;
  return [
    readJson(root, `packages/${d}/package.json`).version,
    readJson(root, `packages/${d}/.claude-plugin/plugin.json`).version,
    entry('marketplace.json'),
    entry('.claude-plugin/marketplace.json'),
  ];
}
/** Release set: root, full (package.json + plugin.json + both marketplace entries) and both marketplace top-level. */
function releaseFields(root) {
  return [
    readJson(root, 'package.json').version,
    ...fields(root, 'full'),
    readJson(root, 'marketplace.json').version,
    readJson(root, '.claude-plugin/marketplace.json').version,
  ];
}
const allSame = (arr, v) => arr.every((x) => x === v);
const FILES = [
  'package.json',
  'marketplace.json',
  '.claude-plugin/marketplace.json',
  ...ALL_DIRS.flatMap((d) => [`packages/${d}/package.json`, `packages/${d}/.claude-plugin/plugin.json`]),
];
const snapshot = (root) => FILES.map((f) => read(root, f));

/** A fixture with content changes to a and b on top of base (c untouched). */
function changedFixture() {
  const root = fixture();
  commit(root, { 'packages/a/README.md': 'a v2\n' }, 'change a');
  commit(root, { 'packages/b/README.md': 'b v2\n' }, 'change b');
  return root;
}

describe('release-prep against a fixture repo', () => {
  test('changed packages are bumped across all four fields, unchanged package is untouched (AC-013-1)', () => {
    const root = changedFixture();
    const r = prep(root);
    expect(r.code).toBe(0);
    for (const d of ['a', 'b']) expect(fields(root, d)).toEqual(['1.0.1', '1.0.1', '1.0.1', '1.0.1']);
    expect(fields(root, 'c')).toEqual(['1.0.0', '1.0.0', '1.0.0', '1.0.0']);
    expect(git(root, 'status', '--porcelain', '--', 'packages/c')).toBe('');
  });

  test('the release set moves together and higher (AC-013-2)', () => {
    const root = changedFixture();
    expect(prep(root).code).toBe(0);
    expect(releaseFields(root)).toHaveLength(7);
    expect(allSame(releaseFields(root), '1.0.1')).toBe(true);
  });

  test('version-sync and release-bump gates pass afterwards (AC-013-3, AC-004-1)', () => {
    const root = changedFixture();
    expect(releaseBump(root).code).toBe(1); // before: stale versions would ship
    expect(prep(root).code).toBe(0);
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'release prep');
    const sync = versionSync(root);
    expect(sync.code).toBe(0);
    const bump = releaseBump(root);
    expect(bump.code).toBe(0);
    expect(bump.out).toMatch(/All changed packages were bumped/);
  });

  test('a second run with no new change writes nothing (AC-013-4)', () => {
    const root = changedFixture();
    expect(prep(root).code).toBe(0);
    const after1 = snapshot(root);

    // uncommitted: still idempotent
    const again = prep(root);
    expect(again.code).toBe(0);
    expect(again.out).toMatch(/Nothing to do/);
    expect(snapshot(root)).toEqual(after1);

    // committed: still idempotent
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'release prep');
    const third = prep(root);
    expect(third.code).toBe(0);
    expect(third.out).toMatch(/Nothing to do/);
    expect(snapshot(root)).toEqual(after1);
    expect(git(root, 'status', '--porcelain')).toBe('');
  });

  test('--check reports the plan and writes nothing', () => {
    const root = changedFixture();
    const before = snapshot(root);
    const r = prep(root, '--check');
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/bump packages\/a: 1\.0\.0 -> 1\.0\.1/);
    expect(r.out).toMatch(/bump release set: 1\.0\.0 -> 1\.0\.1/);
    expect(r.out).toMatch(/--check: nothing written/);
    expect(snapshot(root)).toEqual(before);
    expect(git(root, 'status', '--porcelain')).toBe('');
  });

  test('--level minor bumps minor for changed packages and the release set', () => {
    const root = changedFixture();
    expect(prep(root, '--level', 'minor').code).toBe(0);
    expect(fields(root, 'a')).toEqual(['1.1.0', '1.1.0', '1.1.0', '1.1.0']);
    expect(allSame(releaseFields(root), '1.1.0')).toBe(true);
  });

  test('no content change means no bump', () => {
    const root = fixture();
    const before = snapshot(root);
    const r = prep(root);
    expect(r.code).toBe(0);
    expect(snapshot(root)).toEqual(before);
  });

  test('refuses to write over uncommitted version-file edits', () => {
    const root = changedFixture();
    const pj = readJson(root, 'packages/c/package.json');
    pj.version = '9.9.9';
    put(root, 'packages/c/package.json', json(pj));
    const before = snapshot(root);
    const r = prep(root);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/Refusing to write/);
    expect(snapshot(root)).toEqual(before);
  });
});

describe('the guards fail when an input is broken (mutation)', () => {
  test('one release-set field edited to a different value makes validate-version-sync fail (AC-004-2, AC-010-1)', () => {
    const root = changedFixture();
    expect(prep(root).code).toBe(0);
    expect(versionSync(root).code).toBe(0);

    const m = readJson(root, 'marketplace.json');
    m.plugins.find((p) => p.name === 'ensemble-full').version = '1.0.7';
    put(root, 'marketplace.json', json(m));

    const r = versionSync(root);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/Release version mismatch/);
    expect(r.err).toMatch(/marketplace\.json \(ensemble-full\): 1\.0\.7/);
  });

  test('a per-package field edited to a different value fails validate-version-sync', () => {
    const root = changedFixture();
    expect(prep(root).code).toBe(0);
    const pj = readJson(root, 'packages/a/.claude-plugin/plugin.json');
    pj.version = '1.0.9';
    put(root, 'packages/a/.claude-plugin/plugin.json', json(pj));
    const r = versionSync(root);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/Per-package version drift/);
  });

  test('a skipped package (changed, never bumped) fails validate-release-bump (AC-004-1 inverse)', () => {
    const root = changedFixture();
    expect(prep(root).code).toBe(0);
    // Undo only package a's version, as if release-prep had skipped it.
    for (const rel of ['packages/a/package.json', 'packages/a/.claude-plugin/plugin.json']) {
      const j = readJson(root, rel);
      j.version = '1.0.0';
      put(root, rel, json(j));
    }
    for (const rel of ['marketplace.json', '.claude-plugin/marketplace.json']) {
      const m = readJson(root, rel);
      m.plugins.find((p) => p.source === './packages/a').version = '1.0.0';
      put(root, rel, json(m));
    }
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'release prep (a skipped)');
    const r = releaseBump(root);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/packages\/a: content changed, version still 1\.0\.0/);
  });

  test('a fresh release-set mismatch (full not bumped) fails validate-release-bump', () => {
    const root = changedFixture();
    expect(prep(root).code).toBe(0);
    for (const rel of ['packages/full/package.json', 'packages/full/.claude-plugin/plugin.json']) {
      const j = readJson(root, rel);
      j.version = '1.0.0';
      put(root, rel, json(j));
    }
    for (const rel of ['marketplace.json', '.claude-plugin/marketplace.json']) {
      const m = readJson(root, rel);
      m.plugins.find((p) => p.source === './packages/full').version = '1.0.0';
      put(root, rel, json(m));
    }
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'release prep (full skipped)');
    const r = releaseBump(root);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/packages\/full: version still 1\.0\.0/);
  });
});

describe('release-prep edge cases', () => {
  test('a version change with no content change is a warning, exit zero (AC-005-2)', () => {
    const root = fixture();
    const pj = readJson(root, 'packages/c/package.json');
    pj.version = '1.0.5';
    commit(root, { 'packages/c/package.json': json(pj) }, 'version-only change to c');
    const before = snapshot(root);

    const r = prep(root);
    expect(r.code).toBe(0);
    expect(r.err).toMatch(/\[warn\].*packages\/c: version changed 1\.0\.0 -> 1\.0\.5 with no content change/);
    expect(snapshot(root)).toEqual(before);
  });

  function mergedSamePackagePrs({ bumpInPr }) {
    const root = fixture();
    const bumpFiles = () => {
      const files = {};
      const pj = readJson(root, 'packages/a/package.json');
      pj.version = '1.0.1';
      files['packages/a/package.json'] = json(pj);
      const pl = readJson(root, 'packages/a/.claude-plugin/plugin.json');
      pl.version = '1.0.1';
      files['packages/a/.claude-plugin/plugin.json'] = json(pl);
      for (const rel of ['marketplace.json', '.claude-plugin/marketplace.json']) {
        const m = readJson(root, rel);
        m.plugins.find((p) => p.source === './packages/a').version = '1.0.1';
        files[rel] = json(m);
      }
      return files;
    };
    for (const [branch, file] of [['pr1', 'one.md'], ['pr2', 'two.md']]) {
      git(root, 'checkout', '-q', '-b', branch, 'base');
      commit(root, { [`packages/a/${file}`]: `${branch} change\n`, ...(bumpInPr ? bumpFiles() : {}) }, branch);
    }
    git(root, 'checkout', '-q', 'work');
    git(root, 'merge', '-q', '--no-edit', 'pr1');
    git(root, 'merge', '-q', '--no-edit', 'pr2');
    return root;
  }

  test('two PRs that each set the same new version for one package end on one version holding both changes (AC-006-1, AC-006-2)', () => {
    const root = mergedSamePackagePrs({ bumpInPr: true });
    expect(prep(root).code).toBe(0);
    expect(fields(root, 'a')).toEqual(['1.0.1', '1.0.1', '1.0.1', '1.0.1']);
    expect(read(root, 'packages/a/one.md')).toMatch(/pr1 change/);
    expect(read(root, 'packages/a/two.md')).toMatch(/pr2 change/);
    expect(allSame(releaseFields(root), '1.0.1')).toBe(true);
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'release prep', '--allow-empty');
    expect(versionSync(root).code).toBe(0);
    expect(releaseBump(root).code).toBe(0);
    // 1.0.0 (the earlier, released version) is not reused for the changed content.
    // 1.0.0 is the only previously released version in this fixture, so this covers all prior versions.
    expect(fields(root, 'a')).not.toContain('1.0.0');
  });

  test('two PRs that do not bump are bumped exactly once at release time (AC-006-1, AC-006-2)', () => {
    const root = mergedSamePackagePrs({ bumpInPr: false });
    expect(prep(root).code).toBe(0);
    expect(fields(root, 'a')).toEqual(['1.0.1', '1.0.1', '1.0.1', '1.0.1']);
    expect(allSame(releaseFields(root), '1.0.1')).toBe(true);
    expect(read(root, 'packages/a/one.md')).toMatch(/pr1 change/);
    expect(read(root, 'packages/a/two.md')).toMatch(/pr2 change/);
    expect(fields(root, 'b')).toEqual(['1.0.0', '1.0.0', '1.0.0', '1.0.0']);
  });
});
