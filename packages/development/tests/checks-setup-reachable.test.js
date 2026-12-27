'use strict';

/** br-o4kg6.8: check setup, `ensemble trust`, notes and off switches are reachable and documented. */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const DEV = path.join(__dirname, '..');
const ROOT = path.join(DEV, '..', '..');
const CLI = path.join(DEV, 'lib', 'ensemble-cli.js');
const BIN = path.join(DEV, 'bin', 'ensemble');

const run = (args, opts = {}) => spawnSync(process.execPath, args, { encoding: 'utf8', ...opts });

describe('ensemble trust verb', () => {
  test('is registered with accept, digest, list and revoke', () => {
    const out = JSON.parse(run([CLI, '--describe']).stdout);
    const verbs = JSON.stringify(out.data);
    for (const v of ['accept', 'digest', 'list', 'revoke']) expect(verbs).toContain(`"name":"${v}"`);
    expect(JSON.stringify(out.data)).toContain('"group":"trust"');
  });

  test('delegates byte for byte to the trust CLI', () => {
    const store = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'trust-')), 'store.json');
    const via = run([CLI, 'trust', 'list', '--store', store]);
    const direct = run([path.join(DEV, 'lib', 'trust-cli.js'), 'list', '--store', store]);
    expect(via.status).toBe(direct.status);
    expect(via.stdout).toBe(direct.stdout);
    expect(via.stdout).toMatch(/No accepted commands/);
  });
});

describe('development-only install', () => {
  test('ships a bin/ensemble launcher that runs the engine', () => {
    expect(fs.existsSync(BIN)).toBe(true);
    const pkg = JSON.parse(fs.readFileSync(path.join(DEV, 'package.json'), 'utf8'));
    expect(pkg.bin.ensemble).toBe('bin/ensemble');
    const r = run([BIN, '--describe']);
    expect(JSON.parse(r.stdout).ok).toBe(true);
  });

  test('ajv and js-yaml resolve from the development package', () => {
    const r = run(['-e', "require.resolve('ajv');require.resolve('js-yaml')"], { cwd: DEV });
    expect(r.status).toBe(0);
  });
});

describe('full install', () => {
  test('ships the skill and the launcher', () => {
    expect(fs.readFileSync(path.join(ROOT, 'packages/full/skills/ensemble-checks-setup/SKILL.md'), 'utf8')).toMatch(/checks propose/);
    expect(fs.existsSync(path.join(ROOT, 'packages/full/bin/ensemble'))).toBe(true);
  });
});

describe('check setup skill and command', () => {
  const skill = fs.readFileSync(path.join(DEV, 'skills', 'ensemble-checks-setup', 'SKILL.md'), 'utf8');
  test('proposes, asks, saves on approval, then accepts', () => {
    expect(skill).toMatch(/checks propose/);
    expect(skill).toMatch(/\.ensemble\/checks\.json/);
    expect(skill).toMatch(/approv/i);
    expect(skill).toMatch(/trust accept/);
    expect(skill.indexOf('checks propose')).toBeLessThan(skill.indexOf('Step 5'));
  });
  test('a skill-backed command exposes it', () => {
    const y = fs.readFileSync(path.join(DEV, 'commands', 'checks-setup.yaml'), 'utf8');
    expect(y).toMatch(/skill: ensemble-checks-setup/);
  });
});

describe('guide', () => {
  const guide = fs.readFileSync(path.join(ROOT, 'docs', 'guides', 'edit-checks-and-handoff.md'), 'utf8');
  test.each([
    'checks.json', 'checks propose', 'trust accept', 'handoff note', 'handoff.json',
    'ENSEMBLE_HANDOFF', 'XDG_CONFIG_HOME', '~/.ensemble/handoff.json', 'ensemble-full',
  ])('covers %s', (term) => expect(guide).toContain(term));
  test('is linked from the development README', () => {
    expect(fs.readFileSync(path.join(DEV, 'README.md'), 'utf8')).toContain('edit-checks-and-handoff');
  });
});
