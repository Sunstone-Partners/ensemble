'use strict';
// TRD-018: off switch, notes, scrubbing and size cap (REQ-011, REQ-012).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const handoff = require('../lib/handoff');

const HOOK = path.join(__dirname, '..', 'hooks', 'handoff-write.js');
const dirs = [];
const mkdir = (p) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), `ensemble-hs-${p}-`)); dirs.push(d); return fs.realpathSync(d); };
afterAll(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const git = (cwd, ...a) => spawnSync('git', a, { cwd, encoding: 'utf8' });
function fx() {
  const proj = mkdir('proj'); const home = mkdir('home');
  git(proj, 'init', '-q', '-b', 'main'); git(proj, 'config', 'user.email', 't@t'); git(proj, 'config', 'user.name', 't');
  fs.writeFileSync(path.join(proj, 'a.txt'), '1'); git(proj, 'add', '.'); git(proj, 'commit', '-qm', 'i');
  return { proj, home, run: () => ({ status: 1, stdout: '' }) };
}
const setting = (dir, cfg) => { fs.mkdirSync(path.join(dir, '.ensemble'), { recursive: true }); fs.writeFileSync(path.join(dir, '.ensemble', 'handoff.json'), JSON.stringify(cfg)); };
const w = (f, extra = {}) => handoff.write({ cwd: f.proj, home: f.home, sessionId: 's1', env: {}, ...extra });
const hasRecords = (f) => fs.existsSync(path.join(f.home, '.ensemble', 'handoff'));

describe('off switch', () => {
  test('AC-012-4: new install with no configuration writes a record', () => {
    const f = fx();
    expect(w(f).ok).toBe(true);
    expect(w(f).skipped).toBeUndefined();
    expect(hasRecords(f)).toBe(true);
  });
  test('AC-012-2: project off writes nothing', () => {
    const f = fx(); setting(f.proj, { enabled: false });
    expect(w(f).skipped).toBe('disabled');
    expect(hasRecords(f)).toBe(false);
  });
  test('AC-012-6: user off wins when project leaves it on', () => {
    const f = fx(); setting(f.home, { enabled: false }); setting(f.proj, { enabled: true });
    expect(w(f).skipped).toBe('disabled');
    expect(hasRecords(f)).toBe(false);
  });
  test('AC-012-6: project off wins when user leaves it on', () => {
    const f = fx(); setting(f.home, { enabled: true }); setting(f.proj, { enabled: false });
    expect(w(f).skipped).toBe('disabled');
  });
  test('off also blocks notes; the hook writes nothing', () => {
    const f = fx(); setting(f.proj, { enabled: false });
    expect(handoff.addNote({ cwd: f.proj, home: f.home, env: {}, text: 'x' }).disabled).toBe(true);
    const env = { ...process.env, HOME: f.home }; delete env.ENSEMBLE_HANDOFF;
    const r = spawnSync('node', [HOOK], { cwd: f.proj, env, input: JSON.stringify({ session_id: 's1', cwd: f.proj, hook_event_name: 'Stop' }), encoding: 'utf8' });
    expect(r.status).toBe(0);
    expect(hasRecords(f)).toBe(false);
  });
});

describe('notes', () => {
  test('AC-011-1: a note survives a later automatic write', () => {
    const f = fx();
    w(f);
    const r = handoff.addNote({ cwd: f.proj, home: f.home, env: {}, sessionId: 's1', text: 'tried A; next try B' });
    expect(r.ok).toBe(true);
    w(f);
    const rec = JSON.parse(fs.readFileSync(r.path, 'utf8'));
    expect(rec.notes.map((n) => n.text)).toEqual(['tried A; next try B']);
  });
  test('a note with no session id never lands in another session record', () => {
    const f = fx(); const first = w(f);
    const before = fs.readFileSync(first.path, 'utf8');
    const r = handoff.addNote({ cwd: f.proj, home: f.home, env: {}, text: 'n' });
    expect(r.path).not.toBe(first.path);
    expect(fs.readFileSync(first.path, 'utf8')).toBe(before);
  });
  test('AC-012-5: credentials are replaced', () => {
    const f = fx();
    const text = 'password=hunter2 token: abc123def api_key="zzz" ghp_abcdefghijklmnopqrstuvwxyz0123 sk-abcdefghijklmnopqrstuv AKIAABCDEFGHIJKLMNOP Authorization: Bearer abcdefghijkl.mnop';
    const r = handoff.addNote({ cwd: f.proj, home: f.home, env: {}, sessionId: 's1', text });
    const saved = JSON.parse(fs.readFileSync(r.path, 'utf8')).notes[0].text;
    for (const secret of ['hunter2', 'abc123def', 'zzz', 'ghp_abc', 'sk-abc', 'AKIAABC', 'abcdefghijkl']) expect(saved).not.toContain(secret);
    expect(saved).toContain('[REDACTED]');
  });
  test('AC-012-5: over 2000 characters is shortened and marked', () => {
    const f = fx();
    const r = handoff.addNote({ cwd: f.proj, home: f.home, env: {}, sessionId: 's1', text: 'a'.repeat(5000) });
    const n = JSON.parse(fs.readFileSync(r.path, 'utf8')).notes[0];
    expect(r.truncated).toBe(true);
    expect(n.text.startsWith('a'.repeat(2000))).toBe(true);
    expect(n.text).toMatch(/\[truncated: 3000 characters omitted\]$/);
  });
  test('the limit is configurable', () => {
    const f = fx(); setting(f.proj, { noteMaxChars: 10 });
    const r = handoff.addNote({ cwd: f.proj, home: f.home, env: {}, sessionId: 's1', text: 'b'.repeat(50) });
    expect(JSON.parse(fs.readFileSync(r.path, 'utf8')).notes[0].text).toMatch(/^b{10} \[truncated/);
  });
  test('AC-012-3: automatic fields hold no credentials from the environment', () => {
    const f = fx(); fs.writeFileSync(path.join(f.proj, 'a.txt'), 'ghp_abcdefghijklmnopqrstuvwxyz0123');
    const rec = fs.readFileSync(w(f).path, 'utf8');
    expect(rec).not.toContain('ghp_');
  });
});

describe('ensemble handoff note (CLI)', () => {
  test('saves a scrubbed note through the entry point', () => {
    const f = fx();
    const cli = path.join(__dirname, '..', 'lib', 'ensemble-cli.js');
    const env = { ...process.env, HOME: f.home }; delete env.ENSEMBLE_HANDOFF;
    const r = spawnSync('node', [cli, 'handoff', 'note', 'did X password=hunter2', '--session', 's9'], { cwd: f.proj, env, encoding: 'utf8' });
    const out = JSON.parse(r.stdout);
    expect(out.ok).toBe(true);
    const text = JSON.parse(fs.readFileSync(out.data.path, 'utf8')).notes[0].text;
    expect(text).toBe('did X password=[REDACTED]');
  });
});

describe('scrub extra credential forms', () => {
  const { scrub } = require('../lib/handoff');
  test.each([
    ['{"password":"hunter2x"}', 'hunter2x'],
    ['--token abc123xyz', 'abc123xyz'],
    ['export DB_PASSWORD hunter2', 'hunter2'],
    ['Authorization: Token abcd1234efgh', 'abcd1234efgh'],
    ['npm_' + 'a'.repeat(36), 'aaaaaaaaaaaa'],
  ])('redacts %s', (input, secret) => {
    expect(scrub(input)).not.toContain(secret);
    expect(scrub(input)).toContain('[REDACTED]');
  });
});
