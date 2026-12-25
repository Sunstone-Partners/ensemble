'use strict';
// TRD-025-TEST: old-copy detection against recorded installed_plugins.json / settings fixtures.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const HOOK = path.join(__dirname, '..', 'hooks', 'old-guards-check.js');
let proj, cfg;
const KEY = 'ensemble-guards@ensemble';

beforeEach(() => {
  proj = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'og-proj-')));
  cfg = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'og-cfg-')));
  fs.mkdirSync(path.join(cfg, 'plugins'));
  spawnSync('git', ['-C', proj, 'init', '-q', '-b', 'feature']);
});
afterEach(() => {
  fs.rmSync(proj, { recursive: true, force: true });
  fs.rmSync(cfg, { recursive: true, force: true });
});

const registry = (entries) => fs.writeFileSync(path.join(cfg, 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: { [KEY]: entries } }));
const userSettings = (ep) => fs.writeFileSync(path.join(cfg, 'settings.json'), JSON.stringify({ enabledPlugins: ep }));
const gate = () => { fs.mkdirSync(path.join(proj, '.ensemble')); fs.writeFileSync(path.join(proj, '.ensemble', 'guards.json'), JSON.stringify({ dod: { command: 'npm test' } })); };
const entry = (over = {}) => ({ scope: 'user', installPath: '/x', version: '5.2.1', ...over });

function run(event) {
  const r = spawnSync('node', [HOOK], {
    input: JSON.stringify({ hook_event_name: event, cwd: proj, session_id: 's' }),
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_CONFIG_DIR: cfg, CLAUDE_PROJECT_DIR: proj, ENSEMBLE_GUARDS: '' },
  });
  expect(r.status).toBe(0);
  return r.stdout.trim() ? JSON.parse(r.stdout) : null;
}

test('old enabled copy + gate command: prompt blocked, telling the user to update or remove', () => {
  registry([entry()]); userSettings({ [KEY]: true }); gate();
  const out = run('UserPromptSubmit');
  expect(out.decision).toBe('block');
  expect(out.reason).toMatch(/update/i);
  expect(out.reason).toMatch(/remove|uninstall/i);
});

test('old enabled copy + gate command: session start does not also warn (one message)', () => {
  registry([entry()]); userSettings({ [KEY]: true }); gate();
  expect(run('SessionStart')).toBeNull();
});

test('old enabled copy, no gate command: session start warns once, prompt proceeds', () => {
  registry([entry()]); userSettings({ [KEY]: true });
  expect(run('SessionStart').systemMessage).toMatch(/update/i);
  expect(run('UserPromptSubmit')).toBeNull();
});

test('disabled old copy proceeds silently', () => {
  registry([entry()]); userSettings({ [KEY]: false }); gate();
  expect(run('UserPromptSubmit')).toBeNull();
  expect(run('SessionStart')).toBeNull();
});

test('project-level disable overrides user-level enable', () => {
  registry([entry()]); userSettings({ [KEY]: true }); gate();
  fs.mkdirSync(path.join(proj, '.claude'));
  fs.writeFileSync(path.join(proj, '.claude', 'settings.local.json'), JSON.stringify({ enabledPlugins: { [KEY]: false } }));
  expect(run('UserPromptSubmit')).toBeNull();
});

test('project-scope install for another project proceeds silently', () => {
  registry([entry({ scope: 'project', projectPath: '/somewhere/else' })]);
  fs.mkdirSync(path.join(proj, '.claude'));
  fs.writeFileSync(path.join(proj, '.claude', 'settings.json'), JSON.stringify({ enabledPlugins: { [KEY]: true } }));
  gate();
  expect(run('UserPromptSubmit')).toBeNull();
});

test('project-scope install for this project, enabled in project settings, blocks', () => {
  registry([entry({ scope: 'project', projectPath: proj })]);
  fs.mkdirSync(path.join(proj, '.claude'));
  fs.writeFileSync(path.join(proj, '.claude', 'settings.json'), JSON.stringify({ enabledPlugins: { [KEY]: true } }));
  gate();
  expect(run('UserPromptSubmit').decision).toBe('block');
});

test('a copy at the acceptance release or newer is fine', () => {
  registry([entry({ version: '5.3.0' })]); userSettings({ [KEY]: true }); gate();
  expect(run('UserPromptSubmit')).toBeNull();
});

test('unreadable installed-plugins record: prompt proceeds with a warning', () => {
  fs.writeFileSync(path.join(cfg, 'plugins', 'installed_plugins.json'), '{not json');
  gate();
  const out = run('UserPromptSubmit');
  expect(out.decision).toBeUndefined();
  expect(out.systemMessage).toMatch(/installed-plugins/);
});

test('no installed-plugins record at all proceeds silently', () => {
  gate();
  expect(run('UserPromptSubmit')).toBeNull();
});

test('ENSEMBLE_GUARDS=0 and a disabled dod rule are not gates', () => {
  registry([entry()]); userSettings({ [KEY]: true });
  fs.mkdirSync(path.join(proj, '.ensemble'));
  fs.writeFileSync(path.join(proj, '.ensemble', 'guards.json'), JSON.stringify({ dod: { command: 'npm test' }, disable: ['dod'] }));
  expect(run('UserPromptSubmit')).toBeNull();
});
