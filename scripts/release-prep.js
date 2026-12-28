#!/usr/bin/env node
/**
 * Release preparation: compute every version bump once, at release time.
 *
 * Contributors change content and do not bump. When a release is cut, run this
 * on a branch from dev. It finds the packages whose CONTENT changed since the
 * base ref (default origin/main, the same base scripts/validate-release-bump.js
 * uses), then writes, for each of them, the four per-package version fields
 * (packages/<name>/package.json, .claude-plugin/plugin.json, and the package's
 * entry in both marketplace.json copies), then the release set once (root
 * package.json, packages/full package.json and plugin.json, marketplace.json
 * top-level version and the ensemble-full entry) and package-lock.json.
 *
 * - Idempotent: a field that already differs from the base ref counts as
 *   bumped, so a second run with no new change writes nothing.
 * - --check reports the plan and writes nothing (no bundle rebuild either).
 * - --level patch|minor|major (default patch).
 * - --base <ref> overrides the base ref.
 * - A version change with no content change is a warning, never a failure.
 * - Refuses to write over uncommitted edits to version files it did not make.
 * - packages/pi is bumped by scripts/bump-pi-version-if-changed.js, run with
 *   ENSEMBLE_RELEASE_PREP=1, so that logic is not duplicated here.
 * - Rebuilds the lifecycle-claude bundle first when anything it is built from
 *   changed; a failed rebuild stops the run before any version is written.
 *
 * Exit 0 = ok (or --check). Exit 1 = refused or failed.
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { listPackages, changedFiles, contentChangedPackages } = require('./lib/package-changes');

const DEFAULT_BASE = 'origin/main';
const LEVELS = ['patch', 'minor', 'major'];
const FULL = 'full';
const PI = 'pi';

/**
 * Paths the lifecycle-claude bundle (packages/lifecycle-claude/bundle) is built from: src/main.ts imports
 * @sunstone-partners/ensemble-agent-core, whose index.ts re-exports lifecycle-hooks, new-feature/types and
 * type-guards (isRecord), plus the Pi gate logic under packages/pi-extension/src/lifecycle/.
 */
const BUNDLE_INPUTS = [
  'packages/lifecycle-claude/src/',
  'packages/lifecycle-claude/scripts/build.mjs',
  'packages/lifecycle-claude/bundle/BUN_VERSION',
  // The bundle inlines agent-core's dependencies (js-yaml), so a dependency bump changes its bytes.
  'package-lock.json',
  'packages/agent-core/package.json',
  'packages/agent-core/src/index.ts',
  'packages/agent-core/src/type-guards.ts',
  'packages/agent-core/src/new-feature/types.ts',
  'packages/agent-core/src/lifecycle-hooks/',
  'packages/pi-extension/src/lifecycle/',
];

function parseArgs(argv) {
  const opts = { check: false, level: 'patch', base: DEFAULT_BASE };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--check') opts.check = true;
    else if (a === '--level') opts.level = argv[++i];
    else if (a.startsWith('--level=')) opts.level = a.slice('--level='.length);
    else if (a === '--base') opts.base = argv[++i];
    else if (a.startsWith('--base=')) opts.base = a.slice('--base='.length);
    else throw new Error(`Unknown argument: ${a}`);
  }
  if (!LEVELS.includes(opts.level)) {
    throw new Error(`--level must be one of ${LEVELS.join(', ')} (got ${opts.level})`);
  }
  if (!opts.base) throw new Error('--base needs a ref');
  return opts;
}

function bumpVersion(version, level) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(version || '');
  if (!m) throw new Error(`Cannot bump non-semver version: ${version}`);
  let [major, minor, patch] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (level === 'major') [major, minor, patch] = [major + 1, 0, 0];
  else if (level === 'minor') [minor, patch] = [minor + 1, 0];
  else patch += 1;
  return `${major}.${minor}.${patch}`;
}

function git(root, args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
}

function readJson(root, rel) {
  return JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8'));
}

function writeJson(root, rel, data) {
  fs.writeFileSync(path.join(root, rel), `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

function readJsonAtBase(root, baseRef, rel) {
  try {
    return JSON.parse(git(root, ['show', `${baseRef}:${rel}`]));
  } catch {
    return null; // absent at the base ref (new file)
  }
}

function exists(root, rel) {
  return fs.existsSync(path.join(root, rel));
}

const MARKETPLACES = ['marketplace.json', '.claude-plugin/marketplace.json'];

/** Every file this script may write a version into (relative to root). */
function versionFiles(root) {
  const files = ['package.json', 'package-lock.json', ...MARKETPLACES];
  for (const dir of listPackages(root)) {
    files.push(`packages/${dir}/package.json`, `packages/${dir}/.claude-plugin/plugin.json`);
  }
  return files.filter((f) => exists(root, f));
}

/** Version files with uncommitted edits (the tree must be clean of them before a write). */
function dirtyVersionFiles(root) {
  const files = versionFiles(root);
  const out = git(root, ['status', '--porcelain', '--', ...files]);
  return out
    .split('\n')
    .filter(Boolean)
    .map((l) => l.slice(3));
}

/** True when plugin.json and both marketplace entries already carry `version` for packages/<dir>. */
function packageFieldsAgree(root, dir, version) {
  const pj = `packages/${dir}/.claude-plugin/plugin.json`;
  if (exists(root, pj) && readJson(root, pj).version !== version) return false;
  for (const rel of MARKETPLACES) {
    if (!exists(root, rel)) continue;
    const entry = (readJson(root, rel).plugins || []).find((e) => e.source === `./packages/${dir}`);
    if (entry && entry.version !== version) return false;
  }
  return true;
}

/** True when every release-set field already carries `version`. */
function releaseFieldsAgree(root, version) {
  if (!packageFieldsAgree(root, FULL, version)) return false;
  if (readJson(root, 'packages/full/package.json').version !== version) return false;
  for (const rel of MARKETPLACES) {
    if (exists(root, rel) && readJson(root, rel).version !== version) return false;
  }
  return true;
}

/** The JSON with every workspace/root `version` removed, so only dependency-level differences remain. */
function withoutWorkspaceVersions(json) {
  const copy = JSON.parse(JSON.stringify(json));
  delete copy.version;
  if (copy.packages) {
    for (const key of Object.keys(copy.packages)) {
      if (key === '' || (key.startsWith('packages/') && !key.includes('node_modules'))) delete copy.packages[key].version;
    }
  }
  return copy;
}

/** True when `rel` differs from the base in more than version fields (or when that cannot be told). */
function depsChangedBeyondVersions(root, baseRef, rel) {
  const base = readJsonAtBase(root, baseRef, rel);
  if (!base || !exists(root, rel)) return true;
  try {
    return JSON.stringify(withoutWorkspaceVersions(base)) !== JSON.stringify(withoutWorkspaceVersions(readJson(root, rel)));
  } catch {
    return true;
  }
}

function bundleNeedsRebuild(files) {
  return files.some((f) => BUNDLE_INPUTS.some((p) => f === p || f.startsWith(p)));
}

/**
 * Compute what to do, without touching anything.
 *
 * @returns {{
 *   changed: string[], bumps: Array<{dir, from, to}>, release: null|{from, to},
 *   warnings: string[], rebuildBundle: boolean, pi: null|{from, to},
 *   syncs: Array<object>, releaseSync: null|object, status: string[]
 * }}
 */
function plan({ root, baseRef, level, files, extraChanged = [] }) {
  const fileList = files || changedFiles(root, baseRef);
  // The bundle inlines agent-core's dependencies, so a change to the lockfile or to agent-core's package.json can
  // change the bundle although no package has a content change (a package's own package.json is not content).
  // Treat it as a lifecycle-claude change so the rebuild and the bump are not skipped; the rebuild itself decides.
  // Version fields are what this script itself writes, so a diff that is only versions must not count: otherwise a
  // second run after the release commit would bump lifecycle-claude again.
  const DEP_FILES = ['package-lock.json', 'packages/agent-core/package.json'];
  const versionOnly = (f) => DEP_FILES.includes(f) && !depsChangedBeyondVersions(root, baseRef, f);
  const bundleFiles = fileList.filter((f) => !versionOnly(f));
  const bundleDepsChanged = bundleFiles.some((f) => DEP_FILES.includes(f));
  const implied = bundleDepsChanged && exists(root, 'packages/lifecycle-claude/package.json') ? ['lifecycle-claude'] : [];
  const changed = [...new Set([...contentChangedPackages({ files: fileList }), ...extraChanged, ...implied])].sort();
  const warnings = [];
  const bumps = [];
  const syncs = [];
  const status = [];
  let pi = null;

  for (const dir of listPackages(root)) {
    const rel = `packages/${dir}/package.json`;
    if (!exists(root, rel)) continue;
    const current = readJson(root, rel).version;
    const baseJson = readJsonAtBase(root, baseRef, rel);
    if (!baseJson) continue; // new package: nothing to compare against
    const base = baseJson.version;
    const isChanged = changed.includes(dir);

    if (!isChanged) {
      // full's versions are the release set: they legitimately move whenever any package changed.
      const isReleaseMove = dir === FULL && changed.length > 0;
      if (current !== base && !isReleaseMove) {
        warnings.push(`packages/${dir}: version changed ${base} -> ${current} with no content change since ${baseRef}`);
      }
      continue;
    }
    if (dir === FULL) continue; // full takes the release-set version below
    if (current !== base) {
      // Already bumped (e.g. by hand): idempotent, but pull the other fields to it.
      if (packageFieldsAgree(root, dir, current)) {
        status.push(`packages/${dir}: already bumped (${base} -> ${current})`);
      } else {
        syncs.push({ dir, version: current });
        status.push(`packages/${dir}: already bumped (${base} -> ${current}); other version fields will be synced`);
      }
      continue;
    }
    if (dir === PI) {
      pi = { from: current, to: bumpVersion(current, 'patch') };
      continue;
    }
    bumps.push({ dir, from: current, to: bumpVersion(current, level) });
  }

  // Release set: any changed package ships through ensemble-full, so it moves once.
  let release = null;
  let releaseSync = null;
  if (changed.length > 0) {
    const baseRoot = readJsonAtBase(root, baseRef, 'package.json');
    const currentRoot = readJson(root, 'package.json').version;
    if (baseRoot && baseRoot.version === currentRoot) {
      release = { from: currentRoot, to: bumpVersion(currentRoot, level) };
    } else if (baseRoot && !releaseFieldsAgree(root, currentRoot)) {
      releaseSync = currentRoot;
      status.push(`release set: already bumped (${baseRoot.version} -> ${currentRoot}); other fields will be synced`);
    } else if (baseRoot) {
      status.push(`release set: already bumped (${baseRoot.version} -> ${currentRoot})`);
    }
  }

  return {
    changed, bumps, syncs, release, releaseSync, warnings, pi, status,
    rebuildBundle: bundleNeedsRebuild(bundleFiles),
  };
}

/** Set `version` on the marketplace entry whose source is ./packages/<dir>. */
function setMarketplaceEntry(root, dir, version) {
  for (const rel of MARKETPLACES) {
    if (!exists(root, rel)) continue;
    const market = readJson(root, rel);
    const entry = (market.plugins || []).find((p) => p.source === `./packages/${dir}`);
    if (entry && entry.version !== version) {
      entry.version = version;
      writeJson(root, rel, market);
    }
  }
}

function setJsonVersion(root, rel, version) {
  if (!exists(root, rel)) return;
  const file = path.join(root, rel);
  const text = fs.readFileSync(file, 'utf8');
  const json = JSON.parse(text);
  if (json.version === version) return;
  // Edit the top-level version line in place so files that are not in JSON.stringify's
  // canonical layout (inline arrays) keep their formatting and the release diff stays small.
  const edited = text.replace(/^( {2}"version": )"[^"]*"/m, `$1"${version}"`);
  if (edited !== text && JSON.parse(edited).version === version) {
    fs.writeFileSync(file, edited, 'utf8');
  } else {
    json.version = version;
    writeJson(root, rel, json);
  }
}

function setPackageVersion(root, dir, version) {
  setJsonVersion(root, `packages/${dir}/package.json`, version);
  setJsonVersion(root, `packages/${dir}/.claude-plugin/plugin.json`, version);
  setMarketplaceEntry(root, dir, version);
}

function setLockVersions(root, updates) {
  if (!exists(root, 'package-lock.json')) return;
  const lock = readJson(root, 'package-lock.json');
  let touched = false;
  for (const [key, version] of Object.entries(updates)) {
    const entry = key === '' ? lock.packages && lock.packages[''] : lock.packages && lock.packages[key];
    if (entry && entry.version !== version) {
      entry.version = version;
      touched = true;
    }
  }
  if (updates[''] && lock.version !== updates['']) {
    lock.version = updates[''];
    touched = true;
  }
  if (touched) writeJson(root, 'package-lock.json', lock);
}

function applyRelease(root, version) {
  setJsonVersion(root, 'package.json', version);
  setPackageVersion(root, FULL, version);
  for (const rel of MARKETPLACES) {
    if (!exists(root, rel)) continue;
    const market = readJson(root, rel);
    if (market.version !== version) {
      market.version = version;
      writeJson(root, rel, market);
    }
  }
}

function runPiBump(root, baseRef) {
  execFileSync('node', [path.join(root, 'scripts', 'bump-pi-version-if-changed.js'), baseRef], {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, ENSEMBLE_RELEASE_PREP: '1' },
  });
}

/** The package's own build script, run through its workspace name. */
const BUNDLE_BUILD = ['run', 'build', '--workspace', '@sunstone-partners/ensemble-lifecycle'];
/**
 * main.ts imports @sunstone-partners/ensemble-agent-core through its gitignored dist/index.js, and the lifecycle
 * build only runs tsc when that dist is missing. Build agent-core first so a stale dist can never reach the bundle.
 */
const AGENT_CORE_BUILD = ['run', 'build', '--workspace', '@sunstone-partners/ensemble-agent-core'];

function rebuildBundle(root) {
  execFileSync('npm', AGENT_CORE_BUILD, { cwd: root, stdio: 'inherit' });
  execFileSync('npm', BUNDLE_BUILD, { cwd: root, stdio: 'inherit' });
}

function report(p, baseRef, log) {
  log(`Base: ${baseRef}`);
  log(`Packages with changed content: ${p.changed.length ? p.changed.join(', ') : '(none)'}`);
  for (const t of p.status) log(`  ${t}`);
  for (const b of p.bumps) log(`  bump packages/${b.dir}: ${b.from} -> ${b.to}`);
  if (p.pi) log(`  bump packages/pi: ${p.pi.from} -> ${p.pi.to} (via bump-pi-version-if-changed.js)`);
  if (p.release) log(`  bump release set: ${p.release.from} -> ${p.release.to}`);
  if (p.rebuildBundle) log('  lifecycle-claude bundle inputs changed: bundle will be rebuilt');
  for (const w of p.warnings) console.warn(`  [warn] ${w}`);
}

function main(argv, root) {
  const opts = parseArgs(argv);
  let p;
  try {
    p = plan({ root, baseRef: opts.base, level: opts.level });
  } catch (e) {
    console.error(`Cannot diff against ${opts.base}. In CI this needs fetch-depth: 0.`);
    console.error(e.message);
    return 1;
  }
  report(p, opts.base, console.log);

  const hasWork = p.bumps.length > 0 || p.syncs.length > 0 || p.pi || p.release || p.releaseSync;
  if (!hasWork) {
    console.log('Nothing to do: every changed package already carries a new version.');
    return 0;
  }
  if (opts.check) {
    console.log('--check: nothing written.');
    return 0;
  }

  const dirty = dirtyVersionFiles(root);
  if (dirty.length > 0) {
    console.error('\nRefusing to write: uncommitted edits to version files this script did not make:');
    for (const f of dirty) console.error(`  - ${f}`);
    console.error('Commit or discard them, then re-run.');
    return 1;
  }

  const extra = [];
  if (p.rebuildBundle) {
    // Reached only when version work is pending, so an idempotent re-run never rebuilds.
    try {
      rebuildBundle(root);
    } catch (e) {
      console.error(`\nBundle rebuild failed; no version file was written.\n${e.message}`);
      return 1;
    }
    // A rebuild that changed the bundle is itself a content change to lifecycle-claude.
    if (git(root, ['status', '--porcelain', '--', 'packages/lifecycle-claude/bundle']).trim()) {
      extra.push('lifecycle-claude');
    }
    p = plan({ root, baseRef: opts.base, level: opts.level, extraChanged: extra });
  }

  if (p.pi) {
    runPiBump(root, opts.base);
    const now = readJson(root, 'packages/pi/package.json').version;
    if (now === p.pi.from) {
      console.error(
        'packages/pi changed but bump-pi-version-if-changed.js did not bump it ' +
          '(its content paths are unchanged); bump packages/pi by hand.',
      );
      return 1;
    }
    p.pi.to = now;
  }

  for (const b of p.bumps) setPackageVersion(root, b.dir, b.to);
  for (const t of p.syncs) setPackageVersion(root, t.dir, t.version);
  if (p.release) applyRelease(root, p.release.to);
  else if (p.releaseSync) applyRelease(root, p.releaseSync);

  const lock = {};
  for (const b of p.bumps) lock[`packages/${b.dir}`] = b.to;
  if (p.pi) lock['packages/pi'] = p.pi.to;
  for (const t of p.syncs) lock[`packages/${t.dir}`] = t.version;
  const relVersion = p.release ? p.release.to : p.releaseSync;
  if (relVersion) {
    lock[''] = relVersion;
    lock['packages/full'] = relVersion;
  }
  setLockVersions(root, lock);

  console.log('Release preparation written. Review the diff and commit it as the release PR.');
  return 0;
}

if (require.main === module) {
  try {
    process.exitCode = main(process.argv.slice(2), path.resolve(__dirname, '..'));
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}

module.exports = { parseArgs, bumpVersion, plan, bundleNeedsRebuild, dirtyVersionFiles, main, BUNDLE_INPUTS, BUNDLE_BUILD, AGENT_CORE_BUILD };
