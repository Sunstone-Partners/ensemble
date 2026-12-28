'use strict';

/**
 * TRD-001-TEST: behaviour of scripts/validate-release-bump.js after it was refactored onto
 * scripts/lib/package-changes.js. Proves AC-005-1 (changed content on an unchanged version
 * fails the release gate) and AC-011-1 (a package added later is covered with no gate edit).
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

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

const repos = [];
function repo(versions = { core: '1.0.0', full: '1.0.0' }) {
  fs.mkdirSync(SCRATCH, { recursive: true });
  const root = fs.mkdtempSync(path.join(SCRATCH, 'relbump-'));
  repos.push(root);
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.email', 't@example.com');
  git(root, 'config', 'user.name', 't');
  git(root, 'config', 'commit.gpgsign', 'false');
  write(root, 'marketplace.json', market(versions));
  write(root, 'packages/core/package.json', '{"version":"1.0.0"}\n');
  write(root, 'packages/core/agents/a.md', 'a\n');
  write(root, 'packages/full/package.json', '{"version":"1.0.0"}\n');
  write(root, 'packages/full/README.md', 'full\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'base');
  git(root, 'checkout', '-q', '-b', 'topic');
  return root;
}

const commitAll = (root) => {
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'change');
};

function gate(root, ...args) {
  fs.mkdirSync(path.join(root, 'scripts', 'lib'), { recursive: true });
  for (const f of ['validate-release-bump.js', 'lib/package-changes.js']) {
    fs.copyFileSync(path.join(REAL_ROOT, 'scripts', f), path.join(root, 'scripts', f));
  }
  return spawnSync('node', ['scripts/validate-release-bump.js', ...args], { cwd: root, encoding: 'utf8', env: CLEAN_ENV });
}

afterAll(() => { for (const r of repos) fs.rmSync(r, { recursive: true, force: true }); });

describe('validate-release-bump.js', () => {
  test('AC-005-1: changed files with an unchanged version exit non-zero and name the package', () => {
    const root = repo();
    write(root, 'packages/core/agents/a.md', 'changed\n');
    commitAll(root);
    const r = gate(root, 'main');
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('packages/core: content changed, version still 1.0.0');
  });

  test('a bumped version passes', () => {
    const root = repo();
    write(root, 'packages/core/agents/a.md', 'changed\n');
    write(root, 'marketplace.json', market({ core: '1.0.1', full: '1.0.1' }));
    commitAll(root);
    expect(gate(root, 'main').status).toBe(0);
  });

  test('bumping the package but not ensemble-full fails rule 2', () => {
    const root = repo();
    write(root, 'packages/core/agents/a.md', 'changed\n');
    write(root, 'marketplace.json', market({ core: '1.0.1', full: '1.0.0' }));
    commitAll(root);
    const r = gate(root, 'main');
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('packages/full: version still 1.0.0');
    expect(r.stderr).not.toContain('packages/core: content changed');
  });

  test('a version-file-only edit is not content and needs no bump', () => {
    const root = repo();
    write(root, 'packages/core/package.json', '{"version":"1.0.1"}\n');
    commitAll(root);
    const r = gate(root, 'main');
    expect(r.status).toBe(0);
    expect(r.stdout).toBe('No package content changed; nothing to bump.\n');
  });

  test('AC-011-1: a package added after the gate was written is covered with no gate edit', () => {
    const root = repo({ core: '1.0.0', full: '1.0.0', extra: '1.0.0' });
    write(root, 'packages/extra/package.json', '{"version":"1.0.0"}\n');
    write(root, 'packages/extra/skills/s.md', 's\n');
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'main gets extra');
    git(root, 'branch', '-f', 'main', 'HEAD');
    write(root, 'packages/extra/skills/s.md', 'changed\n');
    commitAll(root);
    const r = gate(root, 'main');
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('packages/extra: content changed, version still 1.0.0');
  });

  test('a brand-new package (absent at the base) is not failed for lack of a prior version', () => {
    const root = repo();
    write(root, 'packages/fresh/skills/s.md', 's\n');
    write(root, 'marketplace.json', market({ core: '1.0.0', full: '1.0.1', fresh: '0.1.0' }));
    commitAll(root);
    const r = gate(root, 'main');
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('Packages with changed content: fresh');
  });

  test('a retired marketplace entry warns instead of failing', () => {
    const root = repo();
    write(root, 'packages/core/agents/a.md', 'changed\n');
    write(root, 'marketplace.json', market({ full: '1.0.1' }));
    commitAll(root);
    const r = gate(root, 'main');
    expect(r.status).toBe(0);
    expect(r.stderr).toContain('[warn] packages/core: marketplace.json entry removed');
  });

  test('an unresolvable base ref exits 1 with the fetch-depth hint', () => {
    const r = gate(repo(), 'no-such-ref');
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('Cannot diff against no-such-ref');
  });
});
