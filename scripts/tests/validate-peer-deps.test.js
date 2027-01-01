'use strict';

const path = require('path');
const { spawnSync } = require('child_process');

const script = path.join(__dirname, '..', 'validate-peer-deps.js');
const fixture = (name) => path.join(__dirname, 'fixtures', 'peer-deps', name);
const run = (root) => spawnSync(process.execPath, [script, root], { encoding: 'utf8' });

describe('validate-peer-deps (br-e4f0y)', () => {
  test('passes on the real tree and scans a nonzero number of ranges', () => {
    const r = run(path.join(__dirname, '..', '..'));
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/\d+ intra-workspace peer range/);
  });

  test('passes on a fixture whose ranges are satisfied; the excluded workspace is not scanned', () => {
    const r = run(fixture('ok'));
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/1 intra-workspace peer range/);
  });

  test('fails on a fixture with a stale range and names the package and range', () => {
    const r = run(fixture('stale'));
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/@fx\/b.*@fx\/a.*\^6\.0\.0.*7\.0\.0/);
  });

  test('fails on an empty scan (no intra-workspace peer ranges found)', () => {
    const r = run(fixture('empty'));
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/no intra-workspace peer ranges/i);
  });
});
