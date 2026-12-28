'use strict';
// TRD-008 (REQ-009, AC-009-1..3): per-runtime DoD stop-gate status is reported truthfully.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { DOD_RUNTIMES, dodStatus, dodReport } = require('../lib/dod-status');

const STOP = path.join(__dirname, '..', 'hooks', 'stop-gate.js');

describe('AC-009-1: deny-capable stop boundary (Claude Code)', () => {
  let proj; let home;
  beforeEach(() => {
    proj = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dod-')));
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'dod-home-'));
    spawnSync('git', ['-C', proj, 'init', '-q', '-b', 'feature']);
  });
  afterEach(() => { fs.rmSync(proj, { recursive: true, force: true }); fs.rmSync(home, { recursive: true, force: true }); });

  test('a failing accepted DoD command refuses the stop (exit 2) and delivers the message', () => {
    const command = 'echo dod-failure-detail; exit 1';
    fs.mkdirSync(path.join(proj, '.ensemble'));
    fs.writeFileSync(path.join(proj, '.ensemble', 'guards.json'), JSON.stringify({ dod: { command } }));
    require('../lib/acceptance').accept(proj, 'dod', command, { storePath: path.join(home, '.ensemble', 'trusted-hooks.json') });
    const env = { ...process.env, HOME: home };
    delete env.ENSEMBLE_GUARDS; delete env.CLAUDE_PROJECT_DIR;
    const r = spawnSync('node', [STOP], { cwd: proj, env, encoding: 'utf8', input: JSON.stringify({ session_id: 's', cwd: proj, hook_event_name: 'Stop', stop_hook_active: false, transcript_path: path.join(home, 't.jsonl') }) });
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/Definition-of-Done command/);
    expect(r.stderr).toMatch(/dod-failure-detail/);
  });

  test('the report marks Claude Code enforced and names the mechanism', () => {
    expect(dodStatus('claude-code')).toMatchObject({ level: 'enforced', mechanism: expect.stringMatching(/stop-gate\.js.*exit 2/) });
  });
});

describe('AC-009-2: continuation-only boundary (Pi)', () => {
  test('is reported not enforced, never enforced, and the difference is named', () => {
    const s = dodStatus('pi');
    expect(s.level).toBe('not-enforced');
    expect(s.note).toMatch(/cannot deny a stop/);
    expect(s.note).toMatch(/not equivalent/);
  });
  test('no stop gate is wired into the Pi extension, so nothing runs there', () => {
    const files = [];
    const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).forEach((e) => {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p); else if (/\.(ts|js)$/.test(e.name)) files.push(p);
    });
    walk(path.join(__dirname, '..', '..', 'pi-extension', 'src'));
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) {
      const src = fs.readFileSync(f, 'utf8');
      expect(src).not.toMatch(/stop-gate|dod-status|dodStatus|Definition-of-Done/i);
    }
    // The one Pi stop-boundary handler ends a lifecycle run; it returns nothing, so it requests no continuation.
    const adapter = fs.readFileSync(path.join(__dirname, '..', '..', 'pi-extension', 'src', 'lifecycle', 'adapter.ts'), 'utf8');
    expect(adapter).toMatch(/handleBeforeSettle\(event: AgentBeforeSettleEvent, ctx: ExtensionContext\): void;/);
  });
});

describe('AC-009-3: OpenCode', () => {
  test('is reported DoD-not-enforced and the bridge exposes no session-stop surface', () => {
    expect(dodStatus('opencode').level).toBe('not-enforced');
    const { BRIDGEABLE_HOOK_POINTS } = require('../../opencode/src/hooks/bridge.js');
    expect(BRIDGEABLE_HOOK_POINTS).toEqual(['PreToolUse', 'PostToolUse']);
    expect(BRIDGEABLE_HOOK_POINTS.some((p) => /stop/i.test(p))).toBe(false);
  });
});

describe('report shape', () => {
  test('covers every runtime and never reports an unknown runtime as enforced', () => {
    const rep = dodReport();
    expect(Object.keys(rep).sort()).toEqual([...DOD_RUNTIMES].sort());
    Object.values(rep).forEach((v) => expect(['enforced', 'degraded', 'not-enforced', 'not-evaluated']).toContain(v.level));
    expect(dodStatus('nope').level).toBe('not-enforced');
    for (const inherited of ['constructor', 'toString', '__proto__']) expect(dodStatus(inherited).level).toBe('not-enforced');
    expect(Object.values(rep).filter((v) => v.level === 'enforced').length).toBe(1);
  });
});
