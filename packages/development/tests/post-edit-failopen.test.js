'use strict';
// TRD-014-TEST: missing-tool, crash and timeout behaviour of the post-edit hook (REQ-007, AC-007-1, AC-007-2).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const acceptance = require('../lib/acceptance');

const HOOK = path.join(__dirname, '..', 'lib', 'post-edit.js');
let proj;
let home;

beforeEach(() => {
  proj = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pef-proj-')));
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pef-home-')));
  fs.writeFileSync(path.join(proj, 'a.js'), 'one\ntwo\n');
});
afterEach(() => {
  fs.rmSync(proj, { recursive: true, force: true });
  fs.rmSync(home, { recursive: true, force: true });
});

function configure(entries) {
  fs.mkdirSync(path.join(proj, '.ensemble'), { recursive: true });
  fs.writeFileSync(path.join(proj, '.ensemble', 'checks.json'), JSON.stringify({ checks: entries }));
  for (const e of entries) {
    acceptance.accept(proj, `check:${e.name}`, e.run.join(' '), { storePath: path.join(home, '.ensemble', 'trusted-hooks.json') });
  }
}

function run() {
  const f = path.join(home, 'stdin.json');
  fs.writeFileSync(f, JSON.stringify({
    cwd: proj, hook_event_name: 'PostToolUse', tool_name: 'Edit',
    tool_input: { file_path: path.join(proj, 'a.js') },
    tool_response: { structuredPatch: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['+one'] }] },
  }));
  const fd = fs.openSync(f, 'r');
  try {
    const env = { ...process.env, HOME: home, USERPROFILE: home };
    delete env.CLAUDE_PROJECT_DIR;
    return spawnSync('node', [HOOK], { cwd: proj, env, encoding: 'utf8', stdio: [fd, 'pipe', 'pipe'], timeout: 30000 });
  } finally { fs.closeSync(fd); }
}
const warningOf = (r) => JSON.parse(r.stdout).hookSpecificOutput.additionalContext;

describe('REQ-007 fail open', () => {
  test('AC-007-1: a missing formatter fails open with a warning', () => {
    configure([{ name: 'fmtgone', match: '**/*.js', run: ['no-such-formatter-xyz'], mode: 'format' }]);
    const r = run();
    expect(r.status).toBe(0);
    expect(r.stderr).toBe('');
    expect(warningOf(r)).toContain('[fmtgone] tool not found');
  });

  test('AC-007-1: a non-executable tool fails open', () => {
    fs.writeFileSync(path.join(proj, 'noexec.sh'), '#!/bin/sh\nexit 1\n', { mode: 0o644 });
    configure([{ name: 'noexec', match: '**/*.js', run: [path.join(proj, 'noexec.sh')] }]);
    const r = run();
    expect(r.status).toBe(0);
    expect(warningOf(r)).toContain('[noexec] tool not found');
  });

  test('AC-007-1: several broken checks give a single short warning line', () => {
    fs.writeFileSync(path.join(proj, 'crash.js'), "process.kill(process.pid, 'SIGKILL');");
    configure([
      { name: 'gone', match: '**/*.js', run: ['no-such-tool-xyz'] },
      { name: 'boom', match: '**/*.js', run: ['node', 'crash.js'] },
    ]);
    const r = run();
    expect(r.status).toBe(0);
    const w = warningOf(r);
    expect(w.split('\n')).toHaveLength(1);
    expect(w).toContain('[gone] tool not found');
    expect(w).toContain('[boom] crashed');
    expect(w).toContain('Your edit was kept');
  });

  test('AC-007-1: a healthy edit with a working check stays silent', () => {
    fs.writeFileSync(path.join(proj, 'ok.js'), '');
    configure([{ name: 'ok', match: '**/*.js', run: ['node', 'ok.js'] }]);
    const r = run();
    expect(r.status).toBe(0);
    expect(r.stdout + r.stderr).toBe('');
  });

  test('AC-007-2: a slow formatter is stopped and reported, and a later check still runs', () => {
    fs.writeFileSync(path.join(proj, 'slow.js'), 'setInterval(()=>{},1000);');
    fs.writeFileSync(path.join(proj, 'lint.js'), "process.stdout.write('a.js:1:1: still ran');process.exit(1);");
    configure([
      { name: 'slowfmt', match: '**/*.js', run: ['node', 'slow.js'], mode: 'format', timeoutSec: 1 },
      { name: 'lint', match: '**/*.js', run: ['node', 'lint.js'] },
    ]);
    const r = run();
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('a.js:1:1');
    expect(r.stderr).toContain('[slowfmt] timed out after 1s and was stopped');
  });

  test('AC-007-2: the time limit defaults to 30 seconds and is configurable', () => {
    const { loadChecks, DEFAULT_TIMEOUT_SEC } = require('../lib/checks');
    expect(DEFAULT_TIMEOUT_SEC).toBe(30);
    configure([
      { name: 'dflt', match: '**/*.js', run: ['x'] },
      { name: 'cfg', match: '**/*.js', run: ['y'], timeoutSec: 5 },
    ]);
    const { checks } = loadChecks(proj);
    expect(checks.map((c) => c.timeoutSec)).toEqual([30, 5]);
  });
});
