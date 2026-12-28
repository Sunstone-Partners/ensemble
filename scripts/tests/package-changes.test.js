'use strict';

/**
 * TRD-001: scripts/lib/package-changes.js discovers packages from packages/* and reports
 * content changes against a base ref; validate-release-bump.js is a thin consumer of it.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const lib = require('../lib/package-changes');

const REAL_ROOT = path.join(__dirname, '..', '..');
// Throwaway fixture repos, removed in afterAll. Override the location with ENSEMBLE_TEST_SCRATCH.
const SCRATCH = process.env.ENSEMBLE_TEST_SCRATCH || path.join(os.homedir(), '.omp', 'ensemble-tests');

const CLEAN_ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
// No inherited GIT_DIR/GIT_INDEX_FILE (as under a git hook), and no signing, so fixture commands stay in the fixture.
const git = (cwd, ...args) => execFileSync('git', ['-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', env: CLEAN_ENV });
const write = (root, rel, content) => {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
};

function market(versions) {
  return JSON.stringify({
    plugins: Object.entries(versions).map(([dir, version]) => ({ name: dir, source: `./packages/${dir}`, version })),
  }, null, 2);
}

function makeRepo() {
  fs.mkdirSync(SCRATCH, { recursive: true });
  const root = fs.mkdtempSync(path.join(SCRATCH, 'pkgchanges-'));
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.email', 't@example.com');
  git(root, 'config', 'user.name', 't');
  git(root, 'config', 'commit.gpgsign', 'false');
  write(root, 'marketplace.json', market({ core: '1.0.0', full: '1.0.0' }));
  write(root, 'packages/core/package.json', '{"version":"1.0.0"}\n');
  write(root, 'packages/core/.claude-plugin/plugin.json', '{"version":"1.0.0"}\n');
  write(root, 'packages/core/agents/a.md', 'a\n');
  write(root, 'packages/full/package.json', '{"version":"1.0.0"}\n');
  write(root, 'packages/full/README.md', 'full\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'base');
  git(root, 'checkout', '-q', '-b', 'topic');
  return root;
}

const commitAll = (root, msg = 'change') => {
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', msg);
};

const repos = [];
const repo = () => { const r = makeRepo(); repos.push(r); return r; };
afterAll(() => { for (const r of repos) fs.rmSync(r, { recursive: true, force: true }); });

describe('isVersionFile', () => {
  test('keeps the exact existing rule', () => {
    expect(lib.isVersionFile('packages/core/package.json')).toBe(true);
    expect(lib.isVersionFile('packages/core/.claude-plugin/plugin.json')).toBe(true);
    expect(lib.isVersionFile('packages/core/agents/a.md')).toBe(false);
    // nested or look-alike names are content, not the package's own version files
    expect(lib.isVersionFile('packages/core/tests/fixtures/package.json')).toBe(false);
    expect(lib.isVersionFile('packages/core/skills/x/package.json')).toBe(false);
    expect(lib.isVersionFile('packages/core/my-package.json')).toBe(false);
    expect(lib.isVersionFile('packages/core/other/.claude-plugin/plugin.json')).toBe(false);
    expect(lib.contentChangedPackages({ files: ['packages/core/tests/fixtures/package.json'] })).toEqual(['core']);
    expect(lib.isVersionFile('packages/core/.claude-plugin/marketplace.json')).toBe(false);
  });
});

describe('touchedPackages / contentChangedPackages with injected files', () => {
  test('version-files-only change is touched but not reported as content', () => {
    const files = ['packages/core/package.json', 'packages/core/.claude-plugin/plugin.json'];
    expect([...lib.touchedPackages(files).entries()]).toEqual([['core', { content: false }]]);
    expect(lib.contentChangedPackages({ files })).toEqual([]);
  });

  test('content change alongside version files is reported once', () => {
    const files = ['packages/core/package.json', 'packages/core/agents/a.md', 'packages/full/README.md', 'docs/x.md'];
    expect(lib.contentChangedPackages({ files })).toEqual(['core', 'full']);
  });

  test('files outside packages/ are ignored', () => {
    expect(lib.contentChangedPackages({ files: ['README.md', 'scripts/x.js'] })).toEqual([]);
  });
});

describe('against a real git repo', () => {
  test('listPackages discovers directories and ignores loose files', () => {
    const root = repo();
    write(root, 'packages/NOTES.md', 'x');
    expect(lib.listPackages(root)).toEqual(['core', 'full']);
  });

  test('AC1: a new directory under packages/ is covered with no helper edit', () => {
    const root = repo();
    write(root, 'packages/brand-new/skills/s/SKILL.md', 's\n');
    commitAll(root);
    expect(lib.listPackages(root)).toContain('brand-new');
    expect(lib.contentChangedPackages({ root, baseRef: 'main' })).toEqual(['brand-new']);
  });

  test('AC2: a change touching only version files is not reported', () => {
    const root = repo();
    write(root, 'packages/core/package.json', '{"version":"1.0.1"}\n');
    write(root, 'packages/core/.claude-plugin/plugin.json', '{"version":"1.0.1"}\n');
    commitAll(root);
    expect(lib.changedFiles(root, 'main')).toEqual([
      'packages/core/.claude-plugin/plugin.json',
      'packages/core/package.json',
    ]);
    expect(lib.contentChangedPackages({ root, baseRef: 'main' })).toEqual([]);
  });

  test('a file moved from one package to another reports both packages as content-changed', () => {
    const root = repo();
    fs.mkdirSync(path.join(root, 'packages/full/agents'), { recursive: true });
    git(root, 'mv', 'packages/core/agents/a.md', 'packages/full/agents/a.md');
    commitAll(root);
    expect(lib.changedFiles(root, 'main')).toEqual(['packages/core/agents/a.md', 'packages/full/agents/a.md']);
    expect(lib.contentChangedPackages({ root, baseRef: 'main' })).toEqual(['core', 'full']);
  });

  test('a package whose only change is a non-ASCII file name is still detected', () => {
    const root = repo();
    write(root, 'packages/core/skills/caf\u00e9/SKILL.md', 's\n');
    commitAll(root);
    expect(lib.changedFiles(root, 'main')).toEqual(['packages/core/skills/caf\u00e9/SKILL.md']);
    expect(lib.contentChangedPackages({ root, baseRef: 'main' })).toEqual(['core']);
  });

  test('changedFiles throws for an unknown base ref', () => {
    expect(() => lib.changedFiles(repo(), 'no-such-ref')).toThrow();
  });
});

describe('validate-release-bump.js is unchanged in behaviour', () => {
  const gate = (root, ...args) => {
    fs.mkdirSync(path.join(root, 'scripts', 'lib'), { recursive: true });
    for (const f of ['validate-release-bump.js', 'lib/package-changes.js']) {
      fs.copyFileSync(path.join(REAL_ROOT, 'scripts', f), path.join(root, 'scripts', f));
    }
    return spawnSync('node', ['scripts/validate-release-bump.js', ...args], { cwd: root, encoding: 'utf8', env: CLEAN_ENV });
  };

  test('no package content changed: exit 0, same message', () => {
    const root = repo();
    write(root, 'docs/x.md', 'x');
    commitAll(root);
    const r = gate(root, 'main');
    expect(r.status).toBe(0);
    expect(r.stdout).toBe('No package content changed; nothing to bump.\n');
  });

  test('stale version fails with exit 1 and the exact findings', () => {
    const root = repo();
    write(root, 'packages/core/agents/a.md', 'changed\n');
    commitAll(root);
    const r = gate(root, 'main');
    expect(r.status).toBe(1);
    expect(r.stdout).toBe('Base: main\nPackages with changed content: core\n');
    expect(r.stderr).toBe(
      '\nRelease blocked -- stale versions would ship:\n\n' +
      '  - packages/core: content changed, version still 1.0.0\n' +
      '  - packages/full: version still 1.0.0, but it serves changed package(s) [core] through symlinks -- ensemble-full consumers would never re-sync\n' +
      '\nBump the affected versions, then re-run scripts/validate-version-sync.js\n' +
      'so every version field for those packages stays in agreement.\n',
    );
  });

  test('bumped versions pass with exit 0', () => {
    const root = repo();
    write(root, 'packages/core/agents/a.md', 'changed\n');
    write(root, 'marketplace.json', market({ core: '1.0.1', full: '1.0.1' }));
    commitAll(root);
    const r = gate(root, 'main');
    expect(r.status).toBe(0);
    expect(r.stdout).toBe('Base: main\nPackages with changed content: core\nAll changed packages were bumped.\n');
  });

  test('unknown base ref keeps the Cannot diff error path', () => {
    const r = gate(repo(), 'no-such-ref');
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/^Cannot diff against no-such-ref\. In CI this needs fetch-depth: 0\.$/m);
  });
});
