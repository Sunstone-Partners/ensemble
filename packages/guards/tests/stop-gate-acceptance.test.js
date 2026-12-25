'use strict';
// TRD-005-TEST: Stop-gate acceptance with realistic Claude Code Stop payloads (REQ-008, AC-008-1, AC-008-5).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const acc = require('../lib/acceptance');

const ROOT = path.join(__dirname, '..');
const STOP = path.join(ROOT, 'hooks', 'stop-gate.js');
let proj;
let home;
const store = () => path.join(home, '.ensemble', 'trusted-hooks.json');

beforeEach(() => {
  proj = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sga-')));
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'sga-home-'));
  spawnSync('git', ['-C', proj, 'init', '-q', '-b', 'feature']);
});
afterEach(() => {
  fs.rmSync(proj, { recursive: true, force: true });
  fs.rmSync(home, { recursive: true, force: true });
});

// Payload shaped like the one Claude Code sends to Stop hooks.
const payload = (over = {}) => ({
  session_id: 'abc123-session',
  transcript_path: path.join(home, 'transcript.jsonl'),
  cwd: proj,
  permission_mode: 'default',
  hook_event_name: 'Stop',
  stop_hook_active: false,
  ...over,
});

function runStop(p, script = STOP) {
  // A real transcript grows between stops; TRD-007 dedupe keys on its size.
  fs.appendFileSync(path.join(home, 'transcript.jsonl'), '{}\n');
  const f = path.join(home, 'stdin.json');
  fs.writeFileSync(f, JSON.stringify(p));
  const fd = fs.openSync(f, 'r');
  try {
    const env = { ...process.env, HOME: home };
    delete env.ENSEMBLE_GUARDS;
    delete env.CLAUDE_PROJECT_DIR;
    return spawnSync('node', [script], { cwd: proj, env, encoding: 'utf8', stdio: [fd, 'pipe', 'pipe'], timeout: 30000 });
  } finally { fs.closeSync(fd); }
}

const marker = () => path.join(proj, 'ran');
const configure = (command) => {
  fs.mkdirSync(path.join(proj, '.ensemble'), { recursive: true });
  fs.writeFileSync(path.join(proj, '.ensemble', 'guards.json'), JSON.stringify({ dod: { command } }));
};

describe('AC-008-1: freshly cloned repository', () => {
  test.each(['Stop', 'SubagentStop'])('%s: configured command does not run until accepted, then runs', (event) => {
    configure(`touch ${marker()}; exit 1`);
    const r = runStop(payload({ hook_event_name: event, agent_id: event === 'SubagentStop' ? 'sub-1' : undefined }));
    expect(r.status).toBe(0);
    expect(fs.existsSync(marker())).toBe(false);

    acc.accept(proj, 'dod', `touch ${marker()}; exit 1`, { storePath: store() });
    const r2 = runStop(payload({ hook_event_name: event }));
    expect(fs.existsSync(marker())).toBe(true);
    expect(r2.status).toBe(2); // accepted + failing command still blocks
  });

  test('a project-local trust file shipped in the repository does not count as acceptance', () => {
    configure(`touch ${marker()}`);
    fs.mkdirSync(path.join(proj, '.ensemble'), { recursive: true });
    fs.writeFileSync(path.join(proj, '.ensemble', 'trusted-hooks.json'), JSON.stringify({ trusted: true }));
    expect(runStop(payload()).status).toBe(0);
    expect(fs.existsSync(marker())).toBe(false);
  });
});

describe('AC-008-5: existing user with unaccepted definition-of-done command', () => {
  test('does not run, warns visibly, does not block, and the changelog describes the change', () => {
    configure(`touch ${marker()}; exit 1`);
    const r = runStop(payload());
    expect(r.status).toBe(0);
    expect(fs.existsSync(marker())).toBe(false);
    expect(r.stderr).toBe('');
    const out = JSON.parse(r.stdout.trim());
    expect(Object.keys(out)).toEqual(['systemMessage']);
    expect(out.systemMessage).toMatch(/not run/i);
    expect(out.systemMessage).toMatch(/accept/);
    const cl = fs.readFileSync(path.join(ROOT, 'CHANGELOG.md'), 'utf8');
    expect(cl).toMatch(/Definition-of-Done command[\s\S]*no longer runs until you accept it/);
  });

  test('stop_hook_active loop payload stays silent and unblocked', () => {
    configure('exit 1');
    const r = runStop(payload({ stop_hook_active: true }));
    expect(r.status).toBe(0);
    expect(r.stdout).toBe('');
  });

  test('hooks.json wires the same stop-gate to Stop and SubagentStop', () => {
    const h = JSON.parse(fs.readFileSync(path.join(ROOT, 'hooks', 'hooks.json'), 'utf8')).hooks;
    for (const ev of ['Stop', 'SubagentStop']) {
      expect(h[ev][0].hooks[0].command).toContain('hooks/stop-gate.js');
    }
  });

  test('a copy of the plugin installed elsewhere behaves the same', () => {
    const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'sga-copy-'));
    try {
      fs.cpSync(path.join(ROOT, 'lib'), path.join(copy, 'lib'), { recursive: true });
      fs.cpSync(path.join(ROOT, 'hooks'), path.join(copy, 'hooks'), { recursive: true });
      configure(`touch ${marker()}; exit 1`);
      const r = runStop(payload(), path.join(copy, 'hooks', 'stop-gate.js'));
      expect(r.status).toBe(0);
      expect(fs.existsSync(marker())).toBe(false);
      expect(JSON.parse(r.stdout).systemMessage).toBeTruthy();
    } finally { fs.rmSync(copy, { recursive: true, force: true }); }
  });
});
