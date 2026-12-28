'use strict';

/**
 * TRD-005-TEST: end-to-end wiring of the Pi auto-bump gate, in fixture repos.
 *
 * Covers PRD AC-014-1 (no per-PR bump on dev), AC-014-2 / AC-009-1 (an old-flow
 * bump is tolerated), AC-014-3 (the release gate for main still fails with no
 * bump) and AC-010-1 (the gate can fail). The real repo is never written to:
 * the scripts under test are copied into a scratch git repo with an `origin`.
 * Scratch lives under ENSEMBLE_TEST_SCRATCH or ~/.omp/ensemble-tests, never /tmp.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const SCRATCH_BASE =
  process.env.ENSEMBLE_TEST_SCRATCH || path.join(os.homedir(), '.omp', 'ensemble-tests');
const VERSION_FILES = [
  'packages/pi/package.json',
  'packages/pi/.claude-plugin/plugin.json',
  'marketplace.json',
  '.claude-plugin/marketplace.json',
];

const CLEAN_ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
// Inherited GIT_* variables (as under a git hook) would point these commands at the real repo; signing is off so a
// global gpgsign setting cannot break the fixture commits.
const git = (cwd, ...args) =>
  execFileSync('git', ['-c', 'commit.gpgsign=false', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...CLEAN_ENV, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' },
  }).trim();

const writeJson = (file, data) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
};
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

function makeFixture(root) {
  const origin = path.join(root, 'origin.git');
  const work = path.join(root, 'work');
  fs.mkdirSync(work, { recursive: true });
  git(root, 'init', '--bare', '-b', 'main', origin);
  git(work, 'init', '-b', 'main');
  for (const rel of [
    'scripts/bump-pi-version-if-changed.js',
    'scripts/validate-release-bump.js',
    'scripts/lib/package-changes.js',
  ]) {
    fs.mkdirSync(path.dirname(path.join(work, rel)), { recursive: true });
    fs.copyFileSync(path.join(ROOT, rel), path.join(work, rel));
  }
  writeJson(path.join(work, 'packages/pi/package.json'), { name: 'ensemble-pi', version: '1.0.0' });
  writeJson(path.join(work, 'packages/pi/.claude-plugin/plugin.json'), { name: 'ensemble-pi', version: '1.0.0' });
  writeJson(path.join(work, 'packages/full/package.json'), { name: 'ensemble-full', version: '2.0.0' });
  const market = {
    name: 'fixture',
    plugins: [
      { name: 'ensemble-pi', source: './packages/pi', version: '1.0.0' },
      { name: 'ensemble-full', source: './packages/full', version: '2.0.0' },
    ],
  };
  writeJson(path.join(work, 'marketplace.json'), market);
  writeJson(path.join(work, '.claude-plugin/marketplace.json'), market);
  fs.mkdirSync(path.join(work, 'packages/pi/prompts'), { recursive: true });
  fs.writeFileSync(path.join(work, 'packages/pi/prompts/a.md'), 'original\n');
  git(work, 'add', '-A');
  git(work, 'commit', '-m', 'base');
  git(work, 'remote', 'add', 'origin', origin);
  git(work, 'push', 'origin', 'main');
  git(work, 'fetch', 'origin', 'main');
  git(work, 'checkout', '-b', 'feature/change');
  return work;
}

const changePiContent = (work) =>
  fs.writeFileSync(path.join(work, 'packages/pi/prompts/a.md'), 'changed\n');
const snapshot = (work) => VERSION_FILES.map((f) => fs.readFileSync(path.join(work, f), 'utf8'));

function run(work, script, { prep, args = [] } = {}) {
  const env = { ...process.env };
  delete env.ENSEMBLE_RELEASE_PREP;
  if (prep !== undefined) env.ENSEMBLE_RELEASE_PREP = prep;
  return spawnSync('node', [path.join(work, 'scripts', script), ...args], {
    cwd: work,
    encoding: 'utf8',
    env,
  });
}

describe('Pi bump wiring in a fixture repo', () => {
  let root;
  let work;

  beforeEach(() => {
    fs.mkdirSync(SCRATCH_BASE, { recursive: true });
    root = fs.mkdtempSync(path.join(SCRATCH_BASE, 'pi-bump-wiring-'));
    work = makeFixture(root);
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('AC-014-1: Pi content change without ENSEMBLE_RELEASE_PREP changes no version file', () => {
    changePiContent(work);
    const before = snapshot(work);
    const res = run(work, 'bump-pi-version-if-changed.js');
    expect(res.status).toBe(0);
    expect(snapshot(work)).toEqual(before);
    expect(git(work, 'status', '--porcelain', '--', ...VERSION_FILES)).toBe('');
  });

  test('ENSEMBLE_RELEASE_PREP values other than "1" do not bump', () => {
    changePiContent(work);
    const before = snapshot(work);
    for (const prep of ['0', 'true', '']) {
      expect(run(work, 'bump-pi-version-if-changed.js', { prep }).status).toBe(0);
      expect(snapshot(work)).toEqual(before);
    }
  });

  test('with ENSEMBLE_RELEASE_PREP=1 it bumps Pi exactly once, in every version file', () => {
    changePiContent(work);
    const res = run(work, 'bump-pi-version-if-changed.js', { prep: '1' });
    expect(res.status).toBe(0);
    expect(readJson(path.join(work, 'packages/pi/package.json')).version).toBe('1.0.1');
    expect(readJson(path.join(work, 'packages/pi/.claude-plugin/plugin.json')).version).toBe('1.0.1');
    for (const m of ['marketplace.json', '.claude-plugin/marketplace.json']) {
      const entries = readJson(path.join(work, m)).plugins;
      expect(entries.find((p) => p.name === 'ensemble-pi').version).toBe('1.0.1');
      expect(entries.find((p) => p.name === 'ensemble-full').version).toBe('2.0.0');
    }
    // A second run sees the version already moved off the baseline and does nothing more.
    const afterFirst = snapshot(work);
    expect(run(work, 'bump-pi-version-if-changed.js', { prep: '1' }).status).toBe(0);
    expect(snapshot(work)).toEqual(afterFirst);
  });

  test('AC-014-2 / AC-009-1: an old-flow bump already present is tolerated (no diff, no double bump)', () => {
    changePiContent(work);
    for (const f of ['packages/pi/package.json', 'packages/pi/.claude-plugin/plugin.json']) {
      const p = path.join(work, f);
      const j = readJson(p);
      j.version = '1.0.5';
      writeJson(p, j);
    }
    git(work, 'add', '-A');
    git(work, 'commit', '-m', 'old-flow bump');
    const before = snapshot(work);
    // Neither the gated chain nor a release-prep run stacks another bump on top.
    expect(run(work, 'bump-pi-version-if-changed.js').status).toBe(0);
    expect(run(work, 'bump-pi-version-if-changed.js', { prep: '1' }).status).toBe(0);
    expect(snapshot(work)).toEqual(before);
    expect(readJson(path.join(work, 'packages/pi/package.json')).version).toBe('1.0.5');
    expect(git(work, 'status', '--porcelain')).toBe('');
  });

  test('AC-014-3 / AC-010-1: release-bump check against main fails when content changed without a new version', () => {
    changePiContent(work);
    git(work, 'add', '-A');
    git(work, 'commit', '-m', 'content change, no bump');
    const res = run(work, 'validate-release-bump.js', { args: ['origin/main'] });
    expect(res.status).toBe(1);
    expect(res.stderr).toMatch(/packages\/pi: content changed, version still 1\.0\.0/);
  });

  test('release-bump check against main passes once release-prep has bumped (same fixture)', () => {
    changePiContent(work);
    expect(run(work, 'bump-pi-version-if-changed.js', { prep: '1' }).status).toBe(0);
    // The check also demands the aggregate package be bumped (rule 2).
    for (const m of ['marketplace.json', '.claude-plugin/marketplace.json']) {
      const p = path.join(work, m);
      const j = readJson(p);
      j.plugins.find((e) => e.name === 'ensemble-full').version = '2.0.1';
      writeJson(p, j);
    }
    git(work, 'add', '-A');
    git(work, 'commit', '-m', 'release prep');
    const res = run(work, 'validate-release-bump.js', { args: ['origin/main'] });
    expect(res.status).toBe(0);
  });
});
