'use strict';
// TRD-025-TEST: AC-008-5 and AC-002-1 through the hooks that ensemble-full ships, plus registry edge fixtures.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const FULL = path.join(__dirname, '..');
const STOP = path.join(FULL, 'hooks', 'stop-gate.js');
const GUARDS_STOP = path.join(FULL, '..', 'guards', 'hooks', 'stop-gate.js');
const OLD = path.join(FULL, 'hooks', 'old-guards-check.js');
let proj, home;

beforeEach(() => {
  proj = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gc-proj-')));
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gc-home-')));
  spawnSync('git', ['-C', proj, 'init', '-q', '-b', 'feature']);
});
afterEach(() => {
  fs.rmSync(proj, { recursive: true, force: true });
  fs.rmSync(home, { recursive: true, force: true });
});

const marker = () => path.join(proj, 'ran');
const configure = (command) => {
  fs.mkdirSync(path.join(proj, '.ensemble'), { recursive: true });
  fs.writeFileSync(path.join(proj, '.ensemble', 'guards.json'), JSON.stringify({ dod: { command } }));
};
function stop(script) {
  const f = path.join(home, 'stdin.json');
  fs.writeFileSync(f, JSON.stringify({ session_id: 's', transcript_path: path.join(home, 't.jsonl'), cwd: proj, hook_event_name: 'Stop', stop_hook_active: false }));
  const fd = fs.openSync(f, 'r');
  try {
    const env = { ...process.env, HOME: home };
    delete env.ENSEMBLE_GUARDS; delete env.CLAUDE_PROJECT_DIR;
    return spawnSync('node', [script], { cwd: proj, env, encoding: 'utf8', stdio: [fd, 'pipe', 'pipe'], timeout: 30000 });
  } finally { fs.closeSync(fd); }
}

test('AC-008-5 via ensemble-full: unaccepted DoD command does not run, warns, does not block', () => {
  configure(`touch ${marker()}; exit 1`);
  fs.writeFileSync(path.join(home, 't.jsonl'), '{}\n');
  const r = stop(STOP);
  expect(r.status).toBe(0);
  expect(fs.existsSync(marker())).toBe(false);
  const out = JSON.parse(r.stdout.trim());
  expect(Object.keys(out)).toEqual(['systemMessage']);
  expect(out.systemMessage).toMatch(/not run/i);
  expect(fs.readFileSync(path.join(FULL, '..', 'guards', 'CHANGELOG.md'), 'utf8')).toMatch(/no longer runs until you accept it/);
});

test('AC-002-1 full + guards registered together: one message for the same stop', () => {
  configure(`touch ${marker()}; exit 1`);
  fs.writeFileSync(path.join(home, 't.jsonl'), '{}\n');
  const a = stop(STOP);
  const b = stop(GUARDS_STOP);
  const printed = [a, b].filter(r => r.stdout.trim()).length;
  expect(printed).toBe(1);
  expect(a.status).toBe(0);
  expect(b.status).toBe(0);
  expect(fs.existsSync(marker())).toBe(false);
});

test('full ships the stop gate on Stop and SubagentStop', () => {
  const h = JSON.parse(fs.readFileSync(path.join(FULL, 'hooks', 'hooks.json'), 'utf8')).hooks;
  for (const ev of ['Stop', 'SubagentStop']) expect(h[ev][0].hooks[0].command).toContain('hooks/stop-gate.js');
});

test('old-copy check: unreadable settings file with an old enabled copy still never blocks without a gate', () => {
  const cfg = path.join(home, 'cfg');
  fs.mkdirSync(path.join(cfg, 'plugins'), { recursive: true });
  fs.writeFileSync(path.join(cfg, 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: { 'ensemble-guards@ensemble': [{ scope: 'user', version: '5.2.1' }] } }));
  fs.writeFileSync(path.join(cfg, 'settings.json'), '{broken');
  const r = spawnSync('node', [OLD], {
    input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', cwd: proj }),
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_CONFIG_DIR: cfg, CLAUDE_PROJECT_DIR: proj, ENSEMBLE_GUARDS: '' },
  });
  expect(r.status).toBe(0);
  const out = r.stdout.trim() ? JSON.parse(r.stdout) : {};
  expect(out.decision).toBeUndefined();
});
