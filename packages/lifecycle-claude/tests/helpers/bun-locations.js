'use strict';
/**
 * Where the lifecycle-claude tests look for the bun that built the committed bundle.
 *
 * One lookup shared by tests/lifecycle.test.js (which finds bun to rebuild the bundle) and
 * tests/bundle-freshness-policy.test.js (which copies bun into a scratch tree whose child jest runs that same lookup).
 * Keeping them in one place stops the copy from missing a location the lookup accepts, which would make the child
 * report `pending` and the control run fail under CI.
 *
 * Locations, in order:
 *   1. PATH entries that are not a node_modules/.bin (npm 12 leaves that one a stub that exits 1).
 *   2. node_modules/@oven/<pkg>/bin/<bun|bun.exe>: the platform binaries npm installs as optional dependencies.
 *   3. node_modules/bun/bin/bun.exe: where npm 10/11 run bun's postinstall moves the platform binary, emptying (2).
 * (2) and (3) are looked up under the package's node_modules and the repo root's.
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const exeNameFor = (platform = process.platform) => (platform === 'win32' ? 'bun.exe' : 'bun');

/** `--version` of a candidate, or null when it does not run (a stub, a broken file). */
const bunVersionOf = (exe) => {
  const r = spawnSync(exe, ['--version'], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
};

/** The node_modules directories searched: the package's own, then the repo root's. */
const moduleRoots = (pkgDir) => [path.join(pkgDir, 'node_modules'), path.join(pkgDir, '..', '..', 'node_modules')];

/**
 * The places under node_modules that can hold bun, as { modules, rel } where the file is path.join(modules, rel).
 * Existence is not checked here. `rel` is what a copy must keep to stay findable by the same lookup.
 */
const moduleBunLocations = (pkgDir, exeName = exeNameFor()) => {
  const out = [];
  for (const modules of moduleRoots(pkgDir)) {
    const scope = path.join(modules, '@oven');
    if (!fs.existsSync(scope)) continue;
    for (const pkg of fs.readdirSync(scope)) out.push({ modules, rel: path.join('@oven', pkg, 'bin', exeName) });
  }
  // The postinstall target is spelled bun.exe on every platform.
  for (const modules of moduleRoots(pkgDir)) out.push({ modules, rel: path.join('bun', 'bin', 'bun.exe') });
  return out;
};

/** Every existing candidate, in lookup order. */
const bunCandidates = (pkgDir, { pathEnv = process.env.PATH, exeName = exeNameFor() } = {}) => {
  const out = [];
  for (const dir of (pathEnv || '').split(path.delimiter).filter(Boolean)) {
    if (!dir.split(path.sep).join('/').endsWith('node_modules/.bin')) out.push(path.join(dir, exeName));
  }
  for (const { modules, rel } of moduleBunLocations(pkgDir, exeName)) out.push(path.join(modules, rel));
  return out.filter((exe) => fs.existsSync(exe));
};

/** The first candidate whose version is `recorded`, or undefined. */
const findBun = (pkgDir, recorded, options) => bunCandidates(pkgDir, options).find((exe) => bunVersionOf(exe) === recorded);

/**
 * Copy the recorded bun from `pkgDir`'s node_modules into `scratchModules`, at the same path below node_modules, so
 * findBun over the scratch tree finds it whichever location it came from. PATH is not consulted: a child inherits PATH.
 * Returns the copy's path, or null when no module location holds the recorded bun.
 */
const placeBun = (pkgDir, scratchModules, recorded, exeName = exeNameFor()) => {
  for (const { modules, rel } of moduleBunLocations(pkgDir, exeName)) {
    const from = path.join(modules, rel);
    if (!fs.existsSync(from) || bunVersionOf(from) !== recorded) continue;
    const to = path.join(scratchModules, rel);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(fs.realpathSync(from), to);
    return to;
  }
  return null;
};

module.exports = { exeNameFor, bunVersionOf, moduleBunLocations, bunCandidates, findBun, placeBun };
