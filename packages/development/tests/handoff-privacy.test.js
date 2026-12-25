'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const handoff = require('../lib/handoff');

const dirs = [];
const mkdir = (p) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), `ensemble-hoprivacy-${p}-`)); dirs.push(d); return fs.realpathSync(d); };
afterAll(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const git = (cwd, ...a) => spawnSync('git', a, { cwd, encoding: 'utf8' });

function repoWithLinked() {
  const d = mkdir('repo');
  git(d, 'init', '-q', '-b', 'main');
  git(d, 'config', 'user.email', 't@t'); git(d, 'config', 'user.name', 't');
  fs.writeFileSync(path.join(d, 'a.txt'), '1');
  git(d, 'add', '.'); git(d, 'commit', '-qm', 'init');
  const linked = path.join(mkdir('wt'), 'linked');
  git(d, 'worktree', 'add', '-q', '-b', 'other', linked);
  return { main: d, linked: fs.realpathSync(linked) };
}

describe('handoff privacy assertion (TRD-019, AC-012-1)', () => {
  test('records written for linked worktrees never appear in any git status', () => {
    const { main, linked } = repoWithLinked();
    const home = mkdir('home');
    expect(handoff.write({ cwd: main, home, sessionId: 's1' }).ok).toBe(true);
    expect(handoff.write({ cwd: linked, home, sessionId: 's2' }).ok).toBe(true);
    expect(handoff.addNote({ cwd: linked, home, sessionId: 's2', text: 'note' }).ok).toBe(true);
    expect(git(main, 'status', '--porcelain').stdout).toBe('');
    expect(git(linked, 'status', '--porcelain').stdout).toBe('');
  });

  test('refuses to write when home places the record inside a linked worktree', () => {
    const { main, linked } = repoWithLinked();
    const r = handoff.write({ cwd: main, home: linked, sessionId: 's1' });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/inside worktree/);
    expect(fs.existsSync(path.join(linked, '.ensemble'))).toBe(false);
    const n = handoff.addNote({ cwd: main, home: main, sessionId: 's1', text: 'x' });
    expect(n.ok).toBe(false);
    expect(git(linked, 'status', '--porcelain').stdout).toBe('');
  });
});
