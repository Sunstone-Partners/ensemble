'use strict';

/**
 * TRD-005: the Pi auto-bump only runs under release-prep (ENSEMBLE_RELEASE_PREP=1).
 * Without it, `npm run generate:pi` (postgenerate:pi) must leave every version file alone.
 * The real-bump path is never run here (it writes to the repo); only the gate is exercised.
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const SCRIPT = path.join(ROOT, 'scripts', 'bump-pi-version-if-changed.js');
const VERSION_FILES = [
  'packages/pi/package.json',
  'packages/pi/.claude-plugin/plugin.json',
  'marketplace.json',
  '.claude-plugin/marketplace.json',
];
const snapshot = () => VERSION_FILES.map((f) => fs.readFileSync(path.join(ROOT, f), 'utf8'));

function runScript(extraEnv, args = []) {
  const env = { ...process.env };
  delete env.ENSEMBLE_RELEASE_PREP;
  return spawnSync('node', [SCRIPT, ...args], { cwd: ROOT, encoding: 'utf8', env: { ...env, ...extraEnv } });
}

describe('bump-pi-version-if-changed gate', () => {
  test('without ENSEMBLE_RELEASE_PREP it exits 0 and changes no version file', () => {
    const before = snapshot();
    const res = runScript({}, ['HEAD~1000000']);
    expect(res.status).toBe(0);
    expect(res.stderr + res.stdout).toMatch(/ENSEMBLE_RELEASE_PREP/);
    expect(snapshot()).toEqual(before);
  });

  test('ENSEMBLE_RELEASE_PREP=0 is treated as unset', () => {
    const before = snapshot();
    const res = runScript({ ENSEMBLE_RELEASE_PREP: '0' }, ['HEAD~1000000']);
    expect(res.status).toBe(0);
    expect(snapshot()).toEqual(before);
  });

  test('release-prep sets ENSEMBLE_RELEASE_PREP=1 when invoking the script', () => {
    const src = fs.readFileSync(path.join(ROOT, 'scripts', 'release-prep.js'), 'utf8');
    expect(src).toMatch(/ENSEMBLE_RELEASE_PREP:\s*'1'/);
  });

  test('postgenerate:pi still routes through the gated script', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    expect(pkg.scripts['postgenerate:pi']).toContain('bump-pi-version-if-changed.js');
  });
});
