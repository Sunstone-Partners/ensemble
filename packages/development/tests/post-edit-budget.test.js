'use strict';
// br-o4kg6.5 (debug statements), .6 (project-scope checks), .7 (time budget, no leftover processes).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const acceptance = require('../lib/acceptance');
const { DEFAULT_BUDGET_SEC } = require('../lib/post-edit');

const HOOK = path.join(__dirname, '..', 'lib', 'post-edit.js');
let proj;
let home;

beforeEach(() => {
  proj = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'peb-proj-')));
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'peb-home-')));
  fs.writeFileSync(path.join(proj, 'a.js'), 'one\nconsole.log("dbg")\nthree\n');
  fs.writeFileSync(path.join(proj, 'b.js'), 'x\n');
});
afterEach(() => {
  fs.rmSync(proj, { recursive: true, force: true });
  fs.rmSync(home, { recursive: true, force: true });
});

function config(cfg, accept = true) {
  fs.mkdirSync(path.join(proj, '.ensemble'), { recursive: true });
  fs.writeFileSync(path.join(proj, '.ensemble', 'checks.json'), JSON.stringify(cfg));
  if (accept) for (const c of cfg.checks) acceptance.accept(proj, `check:${c.name}`, c.run.join(' '), { storePath: path.join(home, '.ensemble', 'trusted-hooks.json') });
}
// Edit-shaped response: line 2 of a.js replaced.
const patch2 = [{ oldStart: 1, oldLines: 3, newStart: 1, newLines: 3, lines: [' one', '-old', '+console.log("dbg")', ' three'] }];
function run(file = 'a.js', structuredPatch = patch2, extraEnv = {}) {
  const f = path.join(home, 'stdin.json');
  fs.writeFileSync(f, JSON.stringify({
    cwd: proj, hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_input: { file_path: path.join(proj, file) },
    tool_response: { filePath: path.join(proj, file), structuredPatch }, tool_use_id: 't',
  }));
  const fd = fs.openSync(f, 'r');
  try {
    const env = { ...process.env, HOME: home, USERPROFILE: home, ...extraEnv };
    delete env.CLAUDE_PROJECT_DIR;
    return spawnSync('node', [HOOK], { cwd: proj, env, encoding: 'utf8', stdio: [fd, 'pipe', 'pipe'], timeout: 40000 });
  } finally { fs.closeSync(fd); }
}
const warningOf = (r) => JSON.parse(r.stdout).hookSpecificOutput.additionalContext;

describe('debug statements (br-o4kg6.5)', () => {
  test('a console.log on a changed line warns, never blocks, even when no check matches', () => {
    config({ checks: [] });
    const r = run();
    expect(r.status).toBe(0);
    expect(r.stderr).toBe('');
    expect(warningOf(r)).toMatch(/a\.js:2 \[debug-statement:console-log\]/);
    expect(JSON.parse(r.stdout).systemMessage).toMatch(/debug-statement/);
  });

  test('a console.log on a line the edit did not change is not reported', () => {
    config({ checks: [] });
    const other = [{ oldStart: 3, oldLines: 1, newStart: 3, newLines: 1, lines: ['-old', '+three'] }];
    const r = run('a.js', other);
    expect(r.status).toBe(0);
    expect(r.stdout).toBe('');
  });

  test('debugStatements:false turns the warning off; no checks.json means no warning', () => {
    config({ checks: [], debugStatements: false });
    expect(run().stdout).toBe('');
    fs.rmSync(path.join(proj, '.ensemble'), { recursive: true });
    expect(run().stdout).toBe('');
  });

  test('a user pattern from checks.json is honoured', () => {
    fs.writeFileSync(path.join(proj, 'a.js'), 'one\nmyTrace("x")\nthree\n');
    config({ checks: [], debugStatements: { patterns: [{ name: 'my-trace', match: '**/*.js', pattern: '\\bmyTrace\\(' }] } });
    expect(warningOf(run())).toMatch(/debug-statement:my-trace/);
  });

  test('alongside a blocking diagnostic the warning rides in the same message (exit 2)', () => {
    fs.writeFileSync(path.join(proj, 'lint.js'), "process.stdout.write('a.js:1:1: bad\\n');process.exit(1);");
    config({ checks: [{ name: 'lint', match: '**/*.js', run: ['node', 'lint.js'] }] });
    const patch = [{ oldStart: 1, oldLines: 3, newStart: 1, newLines: 3, lines: ['-old', '+one', '-x', '+console.log("dbg")', ' three'] }];
    const r = run('a.js', patch);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('a.js:1:1');
    expect(r.stderr).toContain('debug-statement:console-log');
  });
});

describe('project-scope checks (br-o4kg6.6)', () => {
  test('runs without the file argument and reports only the edited file changed lines', () => {
    fs.writeFileSync(path.join(proj, 'tc.js'),
      "require('fs').writeFileSync('argv.json', JSON.stringify(process.argv.slice(2)));" +
      "process.stdout.write('a.js(2,1): error TS2322: bad type\\na.js(3,1): error TS1: not changed\\nb.js(1,1): error TS9: other file\\n');process.exit(2);");
    config({ debugStatements: false, checks: [{ name: 'tsc', match: '**/*.js', run: ['node', 'tc.js', '--noEmit'], scope: 'project' }] });
    const r = run();
    expect(r.status).toBe(2);
    expect(JSON.parse(fs.readFileSync(path.join(proj, 'argv.json'), 'utf8'))).toEqual(['--noEmit']);
    expect(r.stderr).toContain('a.js:2:1 [tsc] error TS2322');
    expect(r.stderr).not.toContain('b.js');
    expect(r.stderr).toMatch(/1 more problem in a\.js not on the lines you changed/);
  });
});

describe('time budget (br-o4kg6.7)', () => {
  test('the default budget is below the PostToolUse hook limit in hooks.json', () => {
    const hooks = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'hooks', 'hooks.json'), 'utf8'));
    const entry = hooks.hooks.PostToolUse.find((h) => /Edit/.test(h.matcher));
    expect(DEFAULT_BUDGET_SEC).toBeLessThan(entry.hooks[0].timeout);
  });

  test('a slow check is cut at the budget, the next is reported not run, and no process is left', () => {
    const pidFile = path.join(proj, 'grandchild.pid');
    fs.writeFileSync(path.join(proj, 'slow.js'),
      "const {spawn}=require('child_process');const c=spawn('sleep',['30'],{stdio:'ignore'});" +
      "require('fs').writeFileSync('grandchild.pid',String(c.pid));setTimeout(()=>{},60000);");
    fs.writeFileSync(path.join(proj, 'fast.js'), "process.exit(0);");
    config({ debugStatements: false, checks: [
      { name: 'slow', match: '**/*.js', run: ['node', 'slow.js'], timeoutSec: 30 },
      { name: 'fast', match: '**/*.js', run: ['node', 'fast.js'] },
    ] });
    const t0 = Date.now();
    const r = run('a.js', patch2, { ENSEMBLE_EDIT_CHECK_BUDGET_SEC: '2' });
    expect(Date.now() - t0).toBeLessThan(15000);
    expect(r.status).toBe(0);
    const w = warningOf(r);
    expect(w).toMatch(/\[slow\] cut off after 2s: the 2s edit-check time budget ran out/);
    expect(w).toMatch(/\[fast\] not run: the 2s edit-check time budget was used up/);
    const pid = Number(fs.readFileSync(pidFile, 'utf8'));
    let alive = true;
    try { process.kill(pid, 0); } catch { alive = false; }
    expect(alive).toBe(false);
  });
});
