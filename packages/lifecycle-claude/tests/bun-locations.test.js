'use strict';
// Tests for tests/helpers/bun-locations.js: the bun lookup shared by lifecycle.test.js and the scratch tree that
// bundle-freshness-policy.test.js builds. The bug these pin: the scratch copy placed bun only under
// node_modules/@oven/<pkg>/bin, but the lookup also accepts node_modules/bun/bin/bun.exe (where npm 10/11 leave it), so
// with bun only there the child found none, reported `pending`, and the control run failed under CI.
// No real bun is needed: the fake answers `--version` (a shell script, or a copy of node on Windows, which has no scripts
// that run as an .exe).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { exeNameFor, moduleBunLocations, bunCandidates, findBun, placeBun } = require('./helpers/bun-locations');

const HELPER = path.join(__dirname, 'helpers', 'bun-locations.js');
const FAKE_VERSION = '9.9.9';

let work;
beforeEach(() => {
  work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bun-locations-')));
});
afterEach(() => {
  fs.rmSync(work, { recursive: true, force: true });
});

// A file that runs and prints a version for `--version`; returns that version.
const writeFakeBun = (file, version = FAKE_VERSION) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (process.platform === 'win32') {
    fs.copyFileSync(process.execPath, file);
    return spawnSync(file, ['--version'], { encoding: 'utf8' }).stdout.trim();
  }
  fs.writeFileSync(file, `#!/bin/sh\necho ${version}\n`, { mode: 0o755 });
  return version;
};

// <work>/<name>/packages/lifecycle-claude, the shape of the repo, with nothing installed.
const makePkg = (name) => {
  const pkg = path.join(work, name, 'packages', 'lifecycle-claude');
  fs.mkdirSync(pkg, { recursive: true });
  return pkg;
};
const rootModules = (pkg) => path.join(pkg, '..', '..', 'node_modules');
const pkgModules = (pkg) => path.join(pkg, 'node_modules');

// Where each kind of install leaves bun, relative to a node_modules directory.
const LOCATIONS = {
  'node_modules/@oven/<pkg>/bin (platform optional dependency)': (exeName) => path.join('@oven', 'bun-test-arch', 'bin', exeName),
  'node_modules/bun/bin/bun.exe (moved there by the postinstall of npm 10/11)': () => path.join('bun', 'bin', 'bun.exe'),
};
const ROOTS = { 'the repo root node_modules': rootModules, "the package's own node_modules": pkgModules };

describe('moduleBunLocations', () => {
  test('lists the postinstall target under both node_modules roots, spelled bun.exe on every platform', () => {
    const pkg = makePkg('list');
    const rels = moduleBunLocations(pkg, 'bun').map(({ modules, rel }) => path.relative(pkg, path.join(modules, rel)).split(path.sep).join('/'));
    expect(rels).toEqual(['node_modules/bun/bin/bun.exe', '../../node_modules/bun/bin/bun.exe']);
  });

  test('lists each @oven platform package with the platform exe name', () => {
    const pkg = makePkg('oven');
    fs.mkdirSync(path.join(rootModules(pkg), '@oven', 'bun-a'), { recursive: true });
    fs.mkdirSync(path.join(rootModules(pkg), '@oven', 'bun-b'), { recursive: true });
    const rels = moduleBunLocations(pkg, 'bun').map(({ rel }) => rel.split(path.sep).join('/'));
    expect(rels).toEqual(['@oven/bun-a/bin/bun', '@oven/bun-b/bin/bun', 'bun/bin/bun.exe', 'bun/bin/bun.exe']);
  });
});

describe('findBun', () => {
  test('ignores a node_modules/.bin entry on PATH (npm 12 leaves a stub there) and a version that is not the recorded one', () => {
    const pkg = makePkg('stub');
    writeFakeBun(path.join(work, 'stub', 'node_modules', '.bin', exeNameFor()), '1.0.0');
    writeFakeBun(path.join(rootModules(pkg), 'bun', 'bin', 'bun.exe'), '2.0.0');
    const pathEnv = path.join(work, 'stub', 'node_modules', '.bin');
    expect(bunCandidates(pkg, { pathEnv })).toEqual([path.join(rootModules(pkg), 'bun', 'bin', 'bun.exe')]);
    expect(findBun(pkg, '9.9.9', { pathEnv })).toBeUndefined();
  });
});

describe('placeBun gives a scratch tree a bun that the same lookup finds', () => {
  for (const [rootLabel, modulesOf] of Object.entries(ROOTS)) {
    for (const [locLabel, relOf] of Object.entries(LOCATIONS)) {
      test(`bun only in ${locLabel} of ${rootLabel}`, () => {
        const src = makePkg('src');
        const rel = relOf(exeNameFor());
        const version = writeFakeBun(path.join(modulesOf(src), rel));
        // Nothing else installs bun, and PATH is empty, so a miss here is the `pending` the control run reports.
        expect(findBun(src, version, { pathEnv: '' })).toBe(path.join(modulesOf(src), rel));

        const scratchRoot = path.join(work, 'scratch');
        const scratchPkg = path.join(scratchRoot, 'packages', 'lifecycle-claude');
        fs.mkdirSync(scratchPkg, { recursive: true });
        const placed = placeBun(src, path.join(scratchRoot, 'node_modules'), version);

        expect(placed).toBe(path.join(scratchRoot, 'node_modules', rel));
        expect(findBun(scratchPkg, version, { pathEnv: '' })).toBe(placed);
        expect(spawnSync(placed, ['--version'], { encoding: 'utf8' }).stdout.trim()).toBe(version);
      });
    }
  }

  test('the scratch copy of the helper, run as the child runs it, finds the placed bun', () => {
    // What the child jest does at module load: require the helper from the scratch package and look bun up.
    const src = makePkg('child-src');
    const version = writeFakeBun(path.join(rootModules(src), 'bun', 'bin', 'bun.exe'));
    const scratchRoot = path.join(work, 'child-scratch');
    const scratchPkg = path.join(scratchRoot, 'packages', 'lifecycle-claude');
    const scratchHelper = path.join(scratchPkg, 'tests', 'helpers', 'bun-locations.js');
    fs.mkdirSync(path.dirname(scratchHelper), { recursive: true });
    fs.copyFileSync(HELPER, scratchHelper);
    placeBun(src, path.join(scratchRoot, 'node_modules'), version);

    const script = `const h = require(${JSON.stringify(scratchHelper)}); const exe = h.findBun(${JSON.stringify(scratchPkg)}, ${JSON.stringify(version)}, { pathEnv: '' }); process.stdout.write(exe || 'NONE');`;
    const r = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8' });
    expect(r.stdout).toBe(path.join(scratchRoot, 'node_modules', 'bun', 'bin', 'bun.exe'));
  });

  test('returns null, copying nothing, when no location holds the recorded bun', () => {
    const src = makePkg('none');
    writeFakeBun(path.join(rootModules(src), 'bun', 'bin', 'bun.exe'), '1.0.0');
    const scratchModules = path.join(work, 'none-scratch', 'node_modules');
    expect(placeBun(src, scratchModules, '2.0.0')).toBeNull();
    expect(fs.existsSync(scratchModules)).toBe(false);
  });
});
