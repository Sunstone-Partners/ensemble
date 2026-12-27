'use strict';
// br-o4kg6.3 / .4 / .9: failing checks in the handoff, notes across sessions, XDG settings.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const handoff = require('../lib/handoff');
const { restore } = require('../lib/handoff-restore');
const state = require('../lib/edit-check-state');

const dirs = [];
const mkdir = (p) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), `ensemble-hg-${p}-`)); dirs.push(d); return fs.realpathSync(d); };
afterAll(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const git = (cwd, ...a) => spawnSync('git', a, { cwd, encoding: 'utf8' });
function fx() {
  const proj = mkdir('proj'); const home = mkdir('home');
  git(proj, 'init', '-q', '-b', 'feat'); git(proj, 'config', 'user.email', 't@t'); git(proj, 'config', 'user.name', 't');
  fs.writeFileSync(path.join(proj, 'a.txt'), '1'); git(proj, 'add', '.'); git(proj, 'commit', '-qm', 'i');
  return { proj, home };
}
const w = (f, sid = 's1', extra = {}) => handoff.write({ cwd: f.proj, home: f.home, sessionId: sid, env: {}, ...extra });
const rs = (f, extra = {}) => restore({ cwd: f.proj, home: f.home, env: {}, source: 'startup', sessionId: 'new', ...extra });

describe('edit checks in the handoff (br-o4kg6.3)', () => {
  test('failed and skipped checks reach the record and the restored context; a clean run clears them', () => {
    const f = fx();
    state.record({ root: f.proj, home: f.home, outcomes: [
      { file: 'src/a.js', check: 'eslint', state: 'failed' },
      { file: 'src/b.js', check: 'tsc', state: 'skipped' },
      { file: 'src/c.js', check: 'eslint', state: 'failed' },
    ] });
    state.record({ root: f.proj, home: f.home, outcomes: [{ file: 'src/c.js', check: 'eslint', state: 'ok' }] });
    const rec = w(f).record;
    expect(rec.edit_checks.unresolved).toEqual([
      { file: 'src/a.js', check: 'eslint', state: 'failed' },
      { file: 'src/b.js', check: 'tsc', state: 'skipped' },
    ]);
    const t = rs(f);
    expect(t).toContain('edit_checks_unresolved:');
    expect(t).toMatch(/failed "eslint" on "src\/a\.js"/);
    expect(t).toMatch(/skipped \(not verified\) "tsc" on "src\/b\.js"/);
    expect(t).not.toContain('src/c.js');
  });

  test('no state means an empty list; the section is absent', () => {
    const f = fx();
    expect(w(f).record.edit_checks).toEqual({ unresolved: [] });
    expect(rs(f)).not.toContain('edit_checks_unresolved');
  });

  test('credentials in names are scrubbed and the restore stays within the limit', () => {
    const f = fx();
    state.record({ root: f.proj, home: f.home, outcomes: Array.from({ length: 60 }, (_, i) => ({ file: `f${i}.js`, check: 'lint', state: 'failed' })).concat([{ file: 'password=hunter2.js', check: 'x', state: 'failed' }]) });
    const rec = w(f).record;
    expect(rec.edit_checks.unresolved.length).toBeLessThanOrEqual(20);
    expect(JSON.stringify(rec)).not.toContain('hunter2');
    const t = rs(f, { env: { ENSEMBLE_HANDOFF_RESTORE_MAX_CHARS: '1200' } });
    expect(t.length).toBeLessThanOrEqual(1200);
  });
});

describe('notes (br-o4kg6.4)', () => {
  test('restored context tells the agent how and when to note failed approaches', () => {
    const f = fx(); w(f);
    const t = rs(f);
    expect(t).toMatch(/ensemble handoff note "/);
    expect(t).toMatch(/fails/);
    expect(t.indexOf('ensemble handoff note "')).toBeLessThan(t.indexOf('<handoff-record>'));
  });

  test('a note survives later sessions on the same worktree and branch until cleared', () => {
    const f = fx(); w(f, 's1');
    handoff.addNote({ cwd: f.proj, home: f.home, env: {}, sessionId: 's1', text: 'approach A failed' });
    w(f, 's2'); // a later session writes its own record
    const t = rs(f, { sessionId: 's3' });
    expect(t).toContain('approach A failed');
    expect(rs(f, { sessionId: 's2', source: 'resume' })).toContain('approach A failed');
    const c = handoff.clearNotes({ cwd: f.proj, home: f.home });
    expect(c).toMatchObject({ ok: true });
    expect(rs(f)).not.toContain('approach A failed');
    w(f, 's2');
    expect(rs(f)).not.toContain('approach A failed');
  });

  test('notes do not cross branches', () => {
    const f = fx(); w(f, 's1');
    handoff.addNote({ cwd: f.proj, home: f.home, env: {}, sessionId: 's1', text: 'only on feat' });
    git(f.proj, 'checkout', '-q', '-b', 'other'); w(f, 's2');
    expect(rs(f)).not.toContain('only on feat');
  });

  test('a note without --session is not written into another session record', () => {
    const f = fx(); const a = w(f, 'concurrent');
    const before = fs.readFileSync(a.path, 'utf8');
    const r = handoff.addNote({ cwd: f.proj, home: f.home, env: {}, text: 'mine' });
    expect(fs.readFileSync(a.path, 'utf8')).toBe(before);
    expect(path.basename(r.path)).toBe('notes.json');
    expect(rs(f)).toContain('mine');
  });
});

describe('XDG settings (br-o4kg6.9)', () => {
  const put = (file, cfg) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(cfg)); };
  test('<XDG config>/ensemble/handoff.json turns the handoff off; XDG_CONFIG_HOME wins over ~/.config', () => {
    const f = fx();
    put(path.join(f.home, '.config', 'ensemble', 'handoff.json'), { enabled: false });
    expect(handoff.settings({ cwd: f.proj, home: f.home, env: {} }).enabled).toBe(false);
    expect(w(f)).toMatchObject({ skipped: 'disabled' });
    const xdg = mkdir('xdg');
    expect(handoff.settings({ cwd: f.proj, home: f.home, env: { XDG_CONFIG_HOME: xdg } }).enabled).toBe(true);
    put(path.join(xdg, 'ensemble', 'handoff.json'), { enabled: false });
    expect(handoff.settings({ cwd: f.proj, home: f.home, env: { XDG_CONFIG_HOME: xdg } }).enabled).toBe(false);
  });
  test('~/.ensemble/handoff.json keeps working', () => {
    const f = fx();
    put(path.join(f.home, '.ensemble', 'handoff.json'), { enabled: false });
    expect(handoff.settings({ cwd: f.proj, home: f.home, env: {} }).enabled).toBe(false);
  });
  test('XDG restore limits apply; ~/.ensemble overrides XDG', () => {
    const f = fx(); w(f);
    put(path.join(f.home, '.config', 'ensemble', 'handoff.json'), { restoreMaxAgeDays: 0.000001 });
    // 0.000001 days is 86.4 ms; a 50 ms sleep never aged the record out, so the restore clock is moved instead of waiting.
    const later = Date.now() + 5000;
    expect(rs(f, { now: later })).toBe('');
    put(path.join(f.home, '.ensemble', 'handoff.json'), { restoreMaxAgeDays: 7 });
    expect(rs(f, { now: later })).toContain('recorded_at');
  });
});

describe('review fixes', () => {
  test('note then clear then restore shows the real session record, not the notes store', () => {
    const f = fx(); w(f, 's1'); handoff.addNote({ cwd: f.proj, home: f.home, env: {}, text: 'x' });
    w(f, 's2'); handoff.clearNotes({ cwd: f.proj, home: f.home });
    const t = rs(f, { sessionId: 'n' });
    expect(t).toContain('other_records: 1');
    expect(t).not.toMatch(/\bx\b"/);
  });
  test('a note outlives the age limit and a session that never wrote again', () => {
    const f = fx(); const r = handoff.addNote({ cwd: f.proj, home: f.home, env: {}, text: 'old note' });
    const rec = JSON.parse(fs.readFileSync(r.path, 'utf8')); rec.updated_at = new Date(Date.now() - 30 * 86400000).toISOString();
    fs.writeFileSync(r.path, JSON.stringify(rec));
    expect(rs(f)).toContain('old note');
  });
});
