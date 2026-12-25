'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const handoff = require('../lib/handoff');

const dirs = [];
const mkdir = (p) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), `ensemble-handoff-${p}-`)); dirs.push(d); return fs.realpathSync(d); };
afterAll(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const git = (cwd, ...a) => spawnSync('git', a, { cwd, encoding: 'utf8' });
function repo() {
  const d = mkdir('repo');
  git(d, 'init', '-q', '-b', 'main');
  git(d, 'config', 'user.email', 't@t'); git(d, 'config', 'user.name', 't');
  fs.writeFileSync(path.join(d, 'a.txt'), '1');
  git(d, 'add', '.'); git(d, 'commit', '-qm', 'init');
  return d;
}
const brOk = (ids) => (cmd, args) => cmd === 'br'
  ? { status: 0, stdout: JSON.stringify({ issues: ids.map((id) => ({ id, title: `t ${id}`, status: 'in_progress' })) }) }
  : undefined;

describe('handoff record (TRD-016)', () => {
  test('AC-009-1: names changed files, in-progress bead, branch and commit', () => {
    const d = repo(); const home = mkdir('home');
    fs.writeFileSync(path.join(d, 'a.txt'), '2'); fs.writeFileSync(path.join(d, 'new.txt'), 'x');
    const r = handoff.write({ cwd: d, home, sessionId: 's1', run: brOk(['br-1']) });
    expect(r.ok).toBe(true);
    const rec = JSON.parse(fs.readFileSync(r.path, 'utf8'));
    expect(rec.branch).toBe('main');
    expect(rec.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(rec.worktree).toBe(d);
    expect(rec.changed_files.sort()).toEqual(['a.txt', 'new.txt']);
    expect(rec.in_progress_beads.map((b) => b.id)).toEqual(['br-1']);
    expect(rec.session_id).toBe('s1');
  });

  test('AC-009-2: no git and no beads: fields unavailable, nothing throws', () => {
    const d = mkdir('plain'); const home = mkdir('home');
    const run = (cmd) => (cmd === 'br' ? { error: Object.assign(new Error('x'), { code: 'ENOENT' }) } : undefined);
    const r = handoff.write({ cwd: d, home, sessionId: 's2', run });
    expect(r.ok).toBe(true);
    const rec = JSON.parse(fs.readFileSync(r.path, 'utf8'));
    for (const f of ['branch', 'commit', 'changed_files', 'in_progress_beads']) {
      expect(rec[f].unavailable).toBe(true);
      expect(typeof rec[f].reason).toBe('string');
    }
    expect(rec.worktree).toBe(d);
  });

  test('AC-009-2: repository without beads leaves git fields intact', () => {
    const d = repo(); const home = mkdir('home');
    const r = handoff.write({ cwd: d, home, sessionId: 's3', run: (c) => (c === 'br' ? { status: 1, stdout: '', stderr: 'no workspace' } : undefined) });
    const rec = JSON.parse(fs.readFileSync(r.path, 'utf8'));
    expect(rec.in_progress_beads.unavailable).toBe(true);
    expect(rec.branch).toBe('main');
  });

  test('slow br or git (timeout) marks the field unavailable', () => {
    const d = repo(); const home = mkdir('home');
    let seen;
    const run = (cmd, args, opts) => { seen = opts.timeout; return { error: Object.assign(new Error('t'), { code: 'ETIMEDOUT' }), signal: 'SIGTERM' }; };
    const r = handoff.write({ cwd: d, home, sessionId: 's4', run });
    const rec = JSON.parse(fs.readFileSync(r.path, 'utf8'));
    expect(seen).toBe(5000);
    expect(rec.branch.unavailable).toBe(true);
    expect(rec.in_progress_beads.reason).toMatch(/timed out/);
  });

  test('AC-009-3: two worktrees and two sessions never overwrite each other', () => {
    const a = repo(); const b = repo(); const home = mkdir('home');
    const r1 = handoff.write({ cwd: a, home, sessionId: 'same', run: brOk([]) });
    const r2 = handoff.write({ cwd: b, home, sessionId: 'same', run: brOk([]) });
    const r3 = handoff.write({ cwd: a, home, sessionId: 'other', run: brOk([]) });
    expect(new Set([r1.path, r2.path, r3.path]).size).toBe(3);
    expect(JSON.parse(fs.readFileSync(r1.path, 'utf8')).worktree).toBe(a);
    expect(JSON.parse(fs.readFileSync(r2.path, 'utf8')).worktree).toBe(b);
    expect(r1.path.startsWith(path.join(home, '.ensemble', 'handoff'))).toBe(true);
  });

  test('rewrite is atomic: no temp files left, owner-only modes, notes preserved', () => {
    const d = repo(); const home = mkdir('home');
    const r = handoff.write({ cwd: d, home, sessionId: 's5', run: brOk([]) });
    const rec = JSON.parse(fs.readFileSync(r.path, 'utf8'));
    rec.notes = 'keep me';
    fs.writeFileSync(r.path, JSON.stringify(rec));
    handoff.write({ cwd: d, home, sessionId: 's5', run: brOk([]) });
    expect(JSON.parse(fs.readFileSync(r.path, 'utf8')).notes).toBe('keep me');
    expect(fs.readdirSync(path.dirname(r.path))).toEqual(['s5.json']);
    expect(fs.statSync(r.path).mode & 0o777).toBe(0o600);
    expect(fs.statSync(path.dirname(r.path)).mode & 0o777).toBe(0o700);
  });

  test('session ids cannot escape the record directory', () => {
    const d = repo(); const home = mkdir('home');
    const r = handoff.write({ cwd: d, home, sessionId: '../../evil', run: brOk([]) });
    expect(path.dirname(path.dirname(r.path))).toBe(path.join(home, '.ensemble', 'handoff'));
    expect(handoff.write({ cwd: d, home, run: brOk([]) }).ok).toBe(false);
  });

  test('records are outside the project: not listed by git status', () => {
    const d = repo(); const home = mkdir('home');
    handoff.write({ cwd: d, home, sessionId: 's6', run: brOk([]) });
    expect(git(d, 'status', '--porcelain').stdout).toBe('');
  });

  test('run state lists engine runs from .ensemble/state/engine', () => {
    const d = repo(); const home = mkdir('home');
    fs.mkdirSync(path.join(d, '.ensemble', 'state', 'engine', 'run-abc', 'ledger'), { recursive: true });
    fs.writeFileSync(path.join(d, '.ensemble', 'state', 'engine', 'run-abc', 'ledger', '0001.json'), '{}');
    const r = handoff.write({ cwd: d, home, sessionId: 's7', run: brOk([]) });
    const rec = JSON.parse(fs.readFileSync(r.path, 'utf8'));
    expect(rec.run_state.runs[0]).toMatchObject({ run_id: 'run-abc', ledger_entries: 1 });
  });

  test('works end to end with real git and absent/real br', () => {
    const d = repo(); const home = mkdir('home');
    expect(handoff.write({ cwd: d, home, sessionId: 's8' }).ok).toBe(true);
  });

  test('AC-009-2: repository with no commit yet marks commit unavailable only', () => {
    const d = mkdir('empty'); const home = mkdir('home');
    git(d, 'init', '-q', '-b', 'main');
    const r = handoff.write({ cwd: d, home, sessionId: 'e1', run: brOk([]) });
    const rec = JSON.parse(fs.readFileSync(r.path, 'utf8'));
    expect(rec.commit.unavailable).toBe(true);
    expect(rec.branch).toBe('main');
    expect(rec.changed_files).toEqual([]);
  });

  test('detached HEAD is recorded as detached; rename lists the new path once', () => {
    const d = repo(); const home = mkdir('home');
    git(d, 'mv', 'a.txt', 'b.txt');
    git(d, 'checkout', '-q', '--detach');
    const rec = JSON.parse(fs.readFileSync(handoff.write({ cwd: d, home, sessionId: 'd1', run: brOk([]) }).path, 'utf8'));
    expect(rec.branch).toBe('detached');
    expect(rec.changed_files).toEqual(['b.txt']);
  });

  test('changed file list is capped', () => {
    const d = repo(); const home = mkdir('home');
    for (let i = 0; i < 520; i++) fs.writeFileSync(path.join(d, `f${i}.txt`), 'x');
    const rec = JSON.parse(fs.readFileSync(handoff.write({ cwd: d, home, sessionId: 'c1', run: brOk([]) }).path, 'utf8'));
    expect(rec.changed_files).toHaveLength(501);
    expect(rec.changed_files[500]).toMatch(/^\.\.\. \d+ more$/);
  });

  test('AC-009-3: parallel writer processes in two worktrees keep separate, valid records', async () => {
    const a = repo(); const b = repo(); const home = mkdir('home');
    const script = `const h=require(${JSON.stringify(path.resolve(__dirname, '../lib/handoff'))});
      const r=h.write({cwd:process.argv[1],home:process.argv[2],sessionId:'shared',run:(c)=>c==='br'?{status:1,stdout:''}:undefined});
      process.stdout.write(r.path);`;
    const spawnOne = (cwd) => new Promise((resolve) => {
      const c = require('child_process').spawn(process.execPath, ['-e', script, cwd, home]);
      let out = ''; c.stdout.on('data', (x) => { out += x; }); c.on('close', () => resolve(out));
    });
    const paths = await Promise.all([a, b, a, b].map(spawnOne));
    expect(new Set(paths).size).toBe(2);
    for (const [p, wt] of [[paths[0], a], [paths[1], b]]) {
      expect(JSON.parse(fs.readFileSync(p, 'utf8')).worktree).toBe(wt);
      expect(fs.readdirSync(path.dirname(p))).toEqual(['shared.json']);
    }
  });
});
