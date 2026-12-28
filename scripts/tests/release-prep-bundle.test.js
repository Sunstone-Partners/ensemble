'use strict';

/**
 * TRD-003: release-prep rebuilds the lifecycle-claude bundle once, with the bump, when the bundle's inputs changed,
 * and stops before writing any version file when the build fails. Every run happens in a fixture git repo under
 * ~/.omp/ensemble-tests, never in the real checkout and never under /tmp.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { main, bundleNeedsRebuild, BUNDLE_INPUTS, BUNDLE_BUILD, AGENT_CORE_BUILD } = require('../release-prep');

// Real npm builds and git subprocesses run in these tests; jest's 5s default is too tight on a loaded runner.
jest.setTimeout(60000);

const FIXTURE_PARENT = path.join(os.homedir(), '.omp', 'ensemble-tests');
const BUNDLE = 'packages/lifecycle-claude/bundle/lifecycle.cjs';
const PKG_NAME = '@sunstone-partners/ensemble-lifecycle';
const CORE_NAME = '@sunstone-partners/ensemble-agent-core';
const BUILD_RAN = 'packages/lifecycle-claude/.build-ran';
const INPUT_FILES = {
  main: 'packages/lifecycle-claude/src/main.ts',
  guards: 'packages/agent-core/src/type-guards.ts',
  gate: 'packages/pi-extension/src/lifecycle/adapter.ts',
};
// agent-core's build regenerates its gitignored dist from src (like tsc); the lifecycle build reads that dist, as
// main.ts does through the package "main", so a stale dist yields a stale bundle. "equals a fresh build" is checkable.
const CORE_BUILD_SCRIPT = `
const fs = require('fs');
const path = require('path');
fs.mkdirSync(path.join(__dirname, '..', 'dist'), { recursive: true });
fs.copyFileSync(path.join(__dirname, '..', 'src', 'type-guards.ts'), path.join(__dirname, '..', 'dist', 'index.js'));
`;
const BUILD_SCRIPT = `
const fs = require('fs');
const path = require('path');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', '..', '..', f), 'utf8');
fs.mkdirSync(path.join(__dirname, '..', 'bundle'), { recursive: true });
fs.appendFileSync(path.join(__dirname, '..', '.build-ran'), 'build\\n');
fs.writeFileSync(path.join(__dirname, '..', 'bundle', 'lifecycle.cjs'),
  ['${INPUT_FILES.main}', 'packages/agent-core/dist/index.js', '${INPUT_FILES.gate}'].map(read).join('\\n'));
`;

// An inherited GIT_DIR or GIT_INDEX_FILE (jest run from a git hook) would point the fixture's git at the real
// checkout, in the child processes and in the in-process main() call alike, so drop every GIT_* variable first.
for (const key of Object.keys(process.env)) if (key.startsWith('GIT_')) delete process.env[key];
const sh = (cwd, cmd, args) => execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const git = (root, ...args) => sh(root, 'git', args);
const put = (root, rel, text) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), text);
};
const json = (v) => `${JSON.stringify(v, null, 2)}\n`;
const read = (root, rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const VERSION_FILES = [
  'package.json',
  'marketplace.json',
  '.claude-plugin/marketplace.json',
  'packages/full/package.json',
  'packages/full/.claude-plugin/plugin.json',
  'packages/lifecycle-claude/package.json',
  'packages/lifecycle-claude/.claude-plugin/plugin.json',
];
const snapshot = (root) => VERSION_FILES.map((f) => read(root, f));

function makeFixture({ failingBuild = false, failingCore = false } = {}) {
  fs.mkdirSync(FIXTURE_PARENT, { recursive: true });
  const root = fs.mkdtempSync(path.join(FIXTURE_PARENT, 'release-prep-bundle-'));
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.email', 'test@example.com');
  git(root, 'config', 'user.name', 'Test');
  git(root, 'config', 'commit.gpgsign', 'false');
  const market = {
    name: 'fixture',
    version: '1.0.0',
    plugins: [
      { name: 'full', source: './packages/full', version: '1.0.0' },
      { name: 'lifecycle', source: './packages/lifecycle-claude', version: '1.0.0' },
    ],
  };
  put(root, 'package.json', json({ name: 'fixture-root', version: '1.0.0', private: true, workspaces: ['packages/*'] }));
  put(root, 'marketplace.json', json(market));
  put(root, '.claude-plugin/marketplace.json', json(market));
  put(root, '.gitignore', 'dist/\n.build-ran\n');
  put(root, 'packages/full/package.json', json({ name: 'ensemble-full', version: '1.0.0' }));
  put(root, 'packages/full/.claude-plugin/plugin.json', json({ name: 'full', version: '1.0.0' }));
  put(root, 'packages/lifecycle-claude/package.json', json({
    name: PKG_NAME,
    version: '1.0.0',
    scripts: { build: failingBuild ? 'node scripts/fail.js' : 'node scripts/build.js' },
  }));
  put(root, 'packages/lifecycle-claude/.claude-plugin/plugin.json', json({ name: 'lifecycle', version: '1.0.0' }));
  put(root, 'packages/agent-core/package.json', json({
    name: CORE_NAME,
    version: '1.0.0',
    scripts: { build: failingCore ? 'node scripts/fail.js' : 'node scripts/build.js' },
  }));
  put(root, 'packages/agent-core/scripts/build.js', CORE_BUILD_SCRIPT);
  put(root, 'packages/agent-core/scripts/fail.js', "console.error('FIXTURE CORE BOOM'); process.exit(4);\n");
  put(root, 'packages/lifecycle-claude/scripts/build.js', BUILD_SCRIPT);
  put(root, 'packages/lifecycle-claude/scripts/fail.js', "console.error('FIXTURE BUILD BOOM'); process.exit(3);\n");
  put(root, INPUT_FILES.main, 'main v1\n');
  put(root, INPUT_FILES.guards, 'guards v1\n');
  put(root, INPUT_FILES.gate, 'gate v1\n');
  sh(root, 'node', ['packages/agent-core/scripts/build.js']); // dist is gitignored: seeded at v1, goes stale
  sh(root, 'node', ['packages/lifecycle-claude/scripts/build.js']);
  fs.rmSync(path.join(root, BUILD_RAN)); // the marker now shows only builds that release-prep itself starts
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'base');
  git(root, 'checkout', '-q', '-b', 'work');
  return root;
}

function commit(root, files, msg) {
  for (const [rel, text] of Object.entries(files)) put(root, rel, text);
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', msg);
}

/** What a fresh build of the current sources produces. */
function freshBundle(root) {
  const copy = `${root}.fresh`;
  fs.cpSync(root, copy, { recursive: true });
  try {
    sh(copy, 'node', ['packages/agent-core/scripts/build.js']);
    sh(copy, 'node', ['packages/lifecycle-claude/scripts/build.js']);
    return read(copy, BUNDLE);
  } finally {
    fs.rmSync(copy, { recursive: true, force: true });
  }
}

const roots = [];
let logSpy, errSpy;
beforeEach(() => {
  logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());
afterAll(() => roots.forEach((r) => fs.rmSync(r, { recursive: true, force: true })));
const fixture = (opts) => {
  const r = makeFixture(opts);
  roots.push(r);
  return r;
};
const run = (root, ...extra) => main(['--base', 'main', ...extra], root);
const output = (spy) => spy.mock.calls.map((c) => c.join(' ')).join('\n');

describe('bundleNeedsRebuild', () => {
  test.each([
    'packages/lifecycle-claude/src/main.ts',
    'packages/lifecycle-claude/scripts/build.mjs',
    'packages/lifecycle-claude/bundle/BUN_VERSION',
    'packages/agent-core/src/index.ts',
    'packages/agent-core/src/type-guards.ts',
    'packages/agent-core/src/new-feature/types.ts',
    'packages/agent-core/src/lifecycle-hooks/config.ts',
    'packages/pi-extension/src/lifecycle/adapter.ts',
    'package-lock.json',
    'packages/agent-core/package.json',
  ])('%s -> true', (f) => expect(bundleNeedsRebuild([f])).toBe(true));

  test.each([
    'packages/lifecycle-claude/tests/main.test.ts',
    'packages/lifecycle-claude/README.md',
    'packages/lifecycle-claude/package.json',
    'packages/agent-core/src/run-index-core.ts',
    'packages/pi-extension/src/other/x.ts',
    'docs/README.md',
  ])('%s -> false', (f) => expect(bundleNeedsRebuild([f])).toBe(false));

  test('the build runs the package by its workspace name', () => {
    expect(BUNDLE_BUILD).toEqual(['run', 'build', '--workspace', PKG_NAME]);
    expect(AGENT_CORE_BUILD).toEqual(['run', 'build', '--workspace', CORE_NAME]);
    expect(BUNDLE_INPUTS).toContain('packages/agent-core/src/type-guards.ts');
  });
});

describe('release-prep bundle rebuild', () => {
  test('one rebuild covers two merged PRs and the bundle equals a fresh build of the merged source', () => {
    const root = fixture();
    commit(root, { [INPUT_FILES.main]: 'main v2 (PR A)\n' }, 'PR A');
    commit(root, { [INPUT_FILES.guards]: 'guards v2 (PR B)\n' }, 'PR B');
    expect(read(root, BUNDLE)).toContain('main v1'); // stale: neither PR rebuilt it

    expect(run(root)).toBe(0);

    const bundle = read(root, BUNDLE);
    expect(bundle).toContain('main v2 (PR A)');
    expect(bundle).toContain('guards v2 (PR B)');
    expect(bundle).toBe(freshBundle(root));
    expect(read(root, BUILD_RAN).trim().split('\n')).toHaveLength(1); // exactly one lifecycle build
    expect(read(root, 'package.json')).toContain('"version": "1.0.1"');
    expect(read(root, 'packages/lifecycle-claude/package.json')).toContain('"version": "1.0.1"');
  });

  test('a stale agent-core dist is rebuilt first, so the bundle reflects the new agent-core source', () => {
    const root = fixture();
    commit(root, { [INPUT_FILES.guards]: 'guards v2 (new core source)\n' }, 'PR B');
    expect(read(root, 'packages/agent-core/dist/index.js')).toBe('guards v1\n'); // stale gitignored dist

    expect(run(root)).toBe(0);

    expect(read(root, 'packages/agent-core/dist/index.js')).toBe('guards v2 (new core source)\n');
    expect(read(root, BUNDLE)).toContain('guards v2 (new core source)');
    expect(read(root, BUNDLE)).not.toContain('guards v1');
    // the rebuild changed the bundle, so lifecycle-claude is bumped although none of its own files changed
    expect(read(root, 'packages/lifecycle-claude/package.json')).toContain('"version": "1.0.1"');
    expect(read(root, 'packages/lifecycle-claude/.claude-plugin/plugin.json')).toContain('"version": "1.0.1"');
  });

  test('an agent-core build failure exits 1, skips the bundle build and leaves every version file byte-identical', () => {
    const root = fixture({ failingCore: true });
    commit(root, { [INPUT_FILES.guards]: 'guards v2\n' }, 'PR B');
    const before = snapshot(root);
    const bundleBefore = read(root, BUNDLE);

    expect(run(root)).toBe(1);

    expect(output(errSpy)).toMatch(/Bundle rebuild failed; no version file was written/);
    expect(output(errSpy)).toMatch(/Command failed/);
    expect(read(root, BUNDLE)).toBe(bundleBefore);
    expect(fs.existsSync(path.join(root, BUILD_RAN))).toBe(false); // the lifecycle build never started
    expect(snapshot(root)).toEqual(before);
    expect(git(root, 'status', '--porcelain', '--', ...VERSION_FILES)).toBe('');
  });

  test('a build failure exits 1, prints the failure and leaves every version file byte-identical', () => {
    const root = fixture({ failingBuild: true });
    commit(root, { [INPUT_FILES.main]: 'main v2\n' }, 'PR A');
    const before = snapshot(root);

    expect(run(root)).toBe(1);

    expect(output(errSpy)).toMatch(/Bundle rebuild failed; no version file was written/);
    expect(output(errSpy)).toMatch(/Command failed/);
    expect(snapshot(root)).toEqual(before);
    expect(git(root, 'status', '--porcelain', '--', ...VERSION_FILES)).toBe('');
  });

  test('--check never builds and writes nothing', () => {
    const root = fixture({ failingBuild: true }); // a build here would fail loudly
    commit(root, { [INPUT_FILES.gate]: 'gate v2\n' }, 'PR A');
    const before = snapshot(root);

    expect(run(root, '--check')).toBe(0);

    expect(output(errSpy)).not.toMatch(/Bundle rebuild/);
    expect(read(root, BUNDLE)).toContain('gate v1');
    expect(snapshot(root)).toEqual(before);
  });

  test('a change outside the bundle inputs does not build', () => {
    const root = fixture({ failingBuild: true });
    commit(root, { 'packages/lifecycle-claude/tests/main.test.ts': 'test\n' }, 'tests only');

    expect(run(root)).toBe(0); // would be 1 if it built
    expect(read(root, BUNDLE)).toContain('main v1');
  });

  test.each([
    ['package-lock.json', json({ lockfileVersion: 3, note: 'dependency update' })],
    ['packages/agent-core/package.json', json({ name: CORE_NAME, version: '1.0.0', dependencies: { yaml: '^2.0.0' }, scripts: { build: 'node scripts/build.js' } })],
  ])('a change to only %s still rebuilds the bundle and bumps lifecycle-claude', (file, text) => {
    const root = fixture();
    commit(root, { [file]: text }, 'dependency update');

    expect(run(root)).toBe(0);

    expect(fs.existsSync(path.join(root, BUILD_RAN))).toBe(true); // the lifecycle build ran
    expect(read(root, 'packages/lifecycle-claude/package.json')).toContain('"version": "1.0.1"');
    expect(read(root, 'package.json')).toContain('"version": "1.0.1"');
  });

  test('a lockfile that only carries this script\'s own version writes does not imply a lifecycle-claude change', () => {
    const root = fixture();
    const lock = (v) => json({
      lockfileVersion: 3,
      packages: { '': { name: 'fixture-root', version: v }, 'packages/full': { name: 'ensemble-full', version: v } },
    });
    commit(root, { 'package-lock.json': lock('1.0.0') }, 'add lockfile');
    git(root, 'branch', '-f', 'main', 'HEAD'); // the lockfile is part of the base
    commit(root, { 'packages/full/README.md': 'full changed\n' }, 'PR on full only');
    expect(run(root)).toBe(0);
    expect(read(root, 'packages/lifecycle-claude/package.json')).toContain('"version": "1.0.0"');
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'release prep');
    expect(read(root, 'package-lock.json')).toContain('1.0.1'); // the script wrote the lockfile
    fs.rmSync(path.join(root, BUILD_RAN), { force: true });
    logSpy.mockClear();

    expect(run(root)).toBe(0);

    expect(read(root, 'packages/lifecycle-claude/package.json')).toContain('"version": "1.0.0"');
    expect(fs.existsSync(path.join(root, BUILD_RAN))).toBe(false); // no rebuild
    expect(output(logSpy)).toMatch(/Nothing to do/);
  });

  test('an idempotent second run does not rebuild', () => {
    const root = fixture();
    commit(root, { [INPUT_FILES.main]: 'main v2\n' }, 'PR A');
    expect(run(root)).toBe(0);
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'release prep');
    // Make a rebuild impossible: if the second run builds, it fails.
    put(root, 'packages/lifecycle-claude/scripts/build.js', 'process.exit(9);\n');
    git(root, 'commit', '-q', '-am', 'break build');
    logSpy.mockClear();

    expect(run(root)).toBe(0);

    expect(output(logSpy)).toMatch(/Nothing to do/);
    expect(output(errSpy)).not.toMatch(/Bundle rebuild/);
  });
});
