'use strict';
// TRD-017: the writer hook on Stop, PreCompact and SessionEnd, as registered in hooks.json.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const handoff = require('../lib/handoff');

const DEV = path.join(__dirname, '..');
const FULL = path.join(DEV, '..', 'full');
const HOOK = path.join(DEV, 'hooks', 'handoff-write.js');
const dirs = [];
const mkdir = (p) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), `ensemble-hh-${p}-`)); dirs.push(d); return fs.realpathSync(d); };
afterAll(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const git = (cwd, ...a) => spawnSync('git', a, { cwd, encoding: 'utf8' });

function fixture() {
  const proj = mkdir('proj'); const home = mkdir('home'); const bin = mkdir('bin');
  git(proj, 'init', '-q', '-b', 'main'); git(proj, 'config', 'user.email', 't@t'); git(proj, 'config', 'user.name', 't');
  fs.writeFileSync(path.join(proj, 'a.txt'), '1'); git(proj, 'add', '.'); git(proj, 'commit', '-qm', 'init');
  fs.writeFileSync(path.join(proj, 'a.txt'), '2'); fs.writeFileSync(path.join(proj, 'new.txt'), 'x');
  fs.writeFileSync(path.join(bin, 'br'), `#!/bin/sh\necho '[{"id":"br-9","title":"work","status":"in_progress"}]'\n`, { mode: 0o755 });
  const transcript = path.join(home, 't.jsonl'); fs.writeFileSync(transcript, 'turn1\n');
  return { proj, home, bin, transcript };
}
function run(script, f, payload) {
  const file = path.join(f.home, `in-${Math.random()}.json`);
  fs.writeFileSync(file, JSON.stringify(payload));
  const fd = fs.openSync(file, 'r');
  try {
    const env = { ...process.env, HOME: f.home, PATH: `${f.bin}${path.delimiter}${process.env.PATH}` };
    delete env.CLAUDE_PROJECT_DIR;
    return spawnSync('node', [script], { cwd: f.proj, env, encoding: 'utf8', stdio: [fd, 'pipe', 'pipe'], timeout: 30000 });
  } finally { fs.closeSync(fd); }
}
const payload = (f, event, extra = {}) => ({ session_id: 'sess-1', transcript_path: f.transcript, cwd: f.proj, hook_event_name: event, ...extra });
const recordOf = (f) => JSON.parse(fs.readFileSync(handoff.recordPath({ home: f.home, worktree: f.proj, sessionId: 'sess-1' }), 'utf8'));

describe('handoff writer hook (TRD-017)', () => {
  test('Stop payload updates the record and exits 0 with no output', () => {
    const f = fixture();
    const r = run(HOOK, f, payload(f, 'Stop', { stop_hook_active: false }));
    expect(r.status).toBe(0);
    expect(r.stdout).toBe(''); expect(r.stderr).toBe('');
    expect(recordOf(f).changed_files).toEqual(expect.arrayContaining(['a.txt', 'new.txt']));
  });

  test('AC-009-1: PreCompact record names changed files and the in-progress bead', () => {
    const f = fixture();
    const r = run(HOOK, f, payload(f, 'PreCompact', { trigger: 'manual' }));
    expect(r.status).toBe(0);
    const rec = recordOf(f);
    expect(rec.changed_files).toEqual(expect.arrayContaining(['a.txt', 'new.txt']));
    expect(rec.in_progress_beads.map((b) => b.id)).toEqual(['br-9']);
  });

  test('SessionEnd writes the record', () => {
    const f = fixture();
    expect(run(HOOK, f, payload(f, 'SessionEnd', { reason: 'other' })).status).toBe(0);
    expect(recordOf(f).branch).toBe('main');
  });

  test('AC-009-4: a record from a completed turn survives the session being killed', () => {
    const f = fixture();
    expect(run(HOOK, f, payload(f, 'Stop')).status).toBe(0);
    // no SessionEnd ever arrives; a later session finds the record on disk
    const dir = path.dirname(handoff.recordPath({ home: f.home, worktree: f.proj, sessionId: 'sess-1' }));
    expect(fs.readdirSync(dir)).toEqual(['sess-1.json']);
  });

  test('AC-009-4: after the kill, a new session starts and the earlier turn record is still complete and untouched', () => {
    const f = fixture();
    expect(run(HOOK, f, payload(f, 'Stop')).status).toBe(0);
    const before = fs.readFileSync(handoff.recordPath({ home: f.home, worktree: f.proj, sessionId: 'sess-1' }), 'utf8');
    // the new session writes its own record; the killed session's record is not clobbered
    const next = { ...payload(f, 'Stop'), session_id: 'sess-2' };
    expect(run(HOOK, f, next).status).toBe(0);
    expect(fs.readFileSync(handoff.recordPath({ home: f.home, worktree: f.proj, sessionId: 'sess-1' }), 'utf8')).toBe(before);
    const rec = JSON.parse(before);
    expect(rec.session_id).toBe('sess-1');
    expect(rec.changed_files).toEqual(expect.arrayContaining(['a.txt', 'new.txt']));
    expect(rec.in_progress_beads.map((b) => b.id)).toEqual(['br-9']);
    const dir = path.dirname(handoff.recordPath({ home: f.home, worktree: f.proj, sessionId: 'sess-1' }));
    expect(fs.readdirSync(dir).sort()).toEqual(['sess-1.json', 'sess-2.json']);
  });

  test('a second registration of the same stop does not rewrite the record', () => {
    const f = fixture();
    run(HOOK, f, payload(f, 'Stop'));
    const file = handoff.recordPath({ home: f.home, worktree: f.proj, sessionId: 'sess-1' });
    fs.writeFileSync(file, JSON.stringify({ marker: 'first' }));
    expect(run(HOOK, f, payload(f, 'Stop')).status).toBe(0);
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ marker: 'first' });
    fs.appendFileSync(f.transcript, 'turn2\n'); // a new turn is a new event
    run(HOOK, f, payload(f, 'Stop'));
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).marker).toBeUndefined();
  });

  test('the DoD stop gate lock does not suppress the writer', () => {
    const f = fixture();
    const dedupe = require('../lib/dedupe');
    expect(dedupe.claim(payload(f, 'Stop'), { home: f.home })).toBe(true); // stop-gate's claim, unscoped
    run(HOOK, f, payload(f, 'Stop'));
    expect(recordOf(f).session_id).toBe('sess-1');
  });

  test.each([['garbage', 'not json'], ['no session id', JSON.stringify({ hook_event_name: 'Stop' })]])('%s exits 0 and writes nothing', (_n, body) => {
    const f = fixture();
    const file = path.join(f.home, 'in.json'); fs.writeFileSync(file, body);
    const fd = fs.openSync(file, 'r');
    const r = spawnSync('node', [HOOK], { cwd: f.proj, env: { ...process.env, HOME: f.home }, encoding: 'utf8', stdio: [fd, 'pipe', 'pipe'] });
    fs.closeSync(fd);
    expect(r.status).toBe(0);
    expect(fs.existsSync(path.join(f.home, '.ensemble', 'handoff'))).toBe(false);
  });

  test('hooks.json in development and full register Stop, PreCompact and SessionEnd to a script that exists', () => {
    for (const root of [DEV, FULL]) {
      const cfg = JSON.parse(fs.readFileSync(path.join(root, 'hooks', 'hooks.json'), 'utf8'));
      for (const ev of ['Stop', 'PreCompact', 'SessionEnd']) {
        const cmds = (cfg.hooks[ev] || []).flatMap((g) => g.hooks.map((h) => h.command));
        const mine = cmds.filter((c) => c.includes('hooks/handoff-write.js'));
        expect(mine).toHaveLength(1);
        const rel = /\$\{CLAUDE_PLUGIN_ROOT\}\/(hooks\/handoff-write\.js)/.exec(mine[0])[1];
        expect(fs.existsSync(path.join(root, rel))).toBe(true);
      }
    }
  });

  test('the full registration spawns the mirrored script and it works', () => {
    const f = fixture();
    expect(run(path.join(FULL, 'hooks', 'handoff-write.js'), f, payload(f, 'PreCompact')).status).toBe(0);
    expect(recordOf(f).in_progress_beads).toHaveLength(1);
  });
});
