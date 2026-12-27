'use strict';
// TRD-013: post-edit hook with PostToolUse-shaped payloads (REQ-006, AC-006-1..5).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const acceptance = require('../lib/acceptance');
const { changedLines, parseDiagnostics } = require('../lib/post-edit');

const HOOK = path.join(__dirname, '..', 'lib', 'post-edit.js');
let proj;
let home;
const storePath = () => path.join(home, '.ensemble', 'trusted-hooks.json');

beforeEach(() => {
  proj = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pe-proj-')));
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pe-home-')));
  fs.writeFileSync(path.join(proj, 'a.js'), 'one\ntwo\nthree\nfour\n');
  fs.writeFileSync(path.join(proj, 'b.js'), 'x\n');
});
afterEach(() => {
  fs.rmSync(proj, { recursive: true, force: true });
  fs.rmSync(home, { recursive: true, force: true });
});

function configure(entry, { accept = true } = {}) {
  fs.mkdirSync(path.join(proj, '.ensemble'), { recursive: true });
  fs.writeFileSync(path.join(proj, '.ensemble', 'checks.json'), JSON.stringify({ checks: [entry] }));
  if (accept) acceptance.accept(proj, `check:${entry.name}`, entry.run.join(' '), { storePath: storePath() });
}
// A fake linter: prints the lines of LINT_OUT-file (the "report" file in the project).
function linter(output, exit = 1) {
  fs.writeFileSync(path.join(proj, 'report.txt'), output);
  fs.writeFileSync(path.join(proj, 'lint.js'), `process.stdout.write(require('fs').readFileSync(__dirname + '/report.txt','utf8'));process.exit(${exit});`);
  return { name: 'lint', match: '**/*.js', run: ['node', 'lint.js'] };
}
// Edit-shaped response: line 2 replaced.
const patchLine2 = [{ oldStart: 1, oldLines: 3, newStart: 1, newLines: 3, lines: [' one', '-old', '+two', ' three'] }];

const warningOf = (r) => JSON.parse(r.stdout).hookSpecificOutput.additionalContext;
function run(file, structuredPatch = patchLine2, tool = 'Edit') {
  const f = path.join(home, 'stdin.json');
  fs.writeFileSync(f, JSON.stringify({
    session_id: 's', transcript_path: path.join(home, 't.jsonl'), cwd: proj, permission_mode: 'default',
    hook_event_name: 'PostToolUse', tool_name: tool, tool_input: { file_path: path.join(proj, file) },
    tool_response: { filePath: path.join(proj, file), structuredPatch }, tool_use_id: 'toolu_1',
  }));
  const fd = fs.openSync(f, 'r');
  try {
    const env = { ...process.env, HOME: home, USERPROFILE: home };
    delete env.CLAUDE_PROJECT_DIR;
    return spawnSync('node', [HOOK], { cwd: proj, env, encoding: 'utf8', stdio: [fd, 'pipe', 'pipe'], timeout: 30000 });
  } finally { fs.closeSync(fd); }
}

describe('parsing', () => {
  test('both diagnostic forms', () => {
    const d = parseDiagnostics('a.js:2:5: bad thing\nb.ts(7,3): error TS1: oops\nnoise\n');
    expect(d).toEqual([
      { file: 'a.js', line: 2, col: 5, message: 'bad thing' },
      { file: 'b.ts', line: 7, col: 3, message: 'error TS1: oops' },
    ]);
  });
  test('changedLines from a structuredPatch; null when absent', () => {
    expect([...changedLines({ structuredPatch: patchLine2 })]).toEqual([2]);
    expect(changedLines({ structuredPatch: [] })).toBeNull();
    expect(changedLines({})).toBeNull();
  });
});

// Real ESLint (default stylish formatter), not a fake linter: file header line, then indented line:col rows.
const ESLINT_BIN = path.join(__dirname, '..', '..', '..', 'node_modules', 'eslint', 'bin', 'eslint.js');
function realEslint() {
  fs.writeFileSync(path.join(proj, 'eslint.config.js'), "module.exports = [{ rules: { 'no-var': 'error' } }];\n");
  fs.writeFileSync(path.join(proj, 'a.js'), 'var one = 1;\nvar two = 2;\nvar three = 3;\n');
  return { name: 'eslint', match: '**/*.js', run: ['node', ESLINT_BIN] };
}

describe('real ESLint stylish output', () => {
  test('parseDiagnostics attributes indented line:col rows to the header file', () => {
    const out = '/p/a.js\n  2:1  error  Unexpected var, use let or const instead  no-var\n  3:5  warning  Meh  some-rule\n\n\u2716 2 problems (1 error, 1 warning)\n';
    expect(parseDiagnostics(out)).toEqual([
      { file: '/p/a.js', line: 2, col: 1, message: 'error  Unexpected var, use let or const instead  no-var' },
      { file: '/p/a.js', line: 3, col: 5, message: 'warning  Meh  some-rule' },
    ]);
  });
  test('hook reports a lint error on the edited line from real eslint output', () => {
    configure(realEslint());
    const r = run('a.js');
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('a.js:2:1');
    expect(r.stderr).toContain('no-var');
    expect(r.stderr).toMatch(/2 more problems in a\.js not on the lines you changed/);
  });
  test('unparseable eslint failure (broken config) is passed through, not swallowed', () => {
    configure(realEslint());
    fs.writeFileSync(path.join(proj, 'eslint.config.js'), 'module.exports = [{ rules: { "no-var": "nonsense" } }];\n');
    const r = run('a.js');
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('exited');
  });
});

describe('post-edit hook', () => {
  test('AC-006-1: error on a changed line gives file, line and message on stderr, exit 2', () => {
    configure(linter('a.js:2:3: Unexpected token\n'));
    const r = run('a.js');
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('a.js:2:3');
    expect(r.stderr).toContain('Unexpected token');
  });

  test('AC-006-2: errors only in other files are not attributed to the edit', () => {
    configure(linter('b.js:1:1: other file broke\n'));
    const r = run('a.js');
    expect(r.status).toBe(0);
    expect(r.stderr).toBe('');
  });

  test('AC-006-3: a formatter that rewrites the file is reported', () => {
    fs.writeFileSync(path.join(proj, 'fmt.js'), "const fs=require('fs');fs.writeFileSync(process.argv[2],'formatted\\n');");
    configure({ name: 'fmt', match: '**/*.js', run: ['node', 'fmt.js'], mode: 'format' });
    const r = run('a.js');
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('formatter changed a.js');
  });

  test('AC-006-3: a formatter that changes nothing says nothing', () => {
    fs.writeFileSync(path.join(proj, 'fmt.js'), '');
    configure({ name: 'fmt', match: '**/*.js', run: ['node', 'fmt.js'], mode: 'format' });
    const r = run('a.js');
    expect(r.status).toBe(0);
    expect(r.stderr).toBe('');
  });

  test('AC-006-4: clean edit adds nothing', () => {
    configure(linter('', 0));
    const r = run('a.js');
    expect(r.status).toBe(0);
    expect(r.stdout + r.stderr).toBe('');
  });

  test('AC-006-5: changed-line errors in full, pre-existing ones only counted', () => {
    configure(linter('a.js:2:1: new problem\na.js:4:1: old one\na.js:3:9: old two\n'));
    const r = run('a.js');
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('a.js:2:1');
    expect(r.stderr).not.toContain('old one');
    expect(r.stderr).toMatch(/2 more problems in a\.js not on the lines you changed/);
  });

  test('unparseable output with non-zero exit is passed through marked unparsed', () => {
    configure(linter('something exploded\nsecond line\n'));
    const r = run('a.js');
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('unparsed');
    expect(r.stderr).toContain('something exploded');
  });

  test('an unaccepted check never runs', () => {
    fs.writeFileSync(path.join(proj, 'ran'), '');
    const e = linter('a.js:2:3: boom\n');
    fs.writeFileSync(path.join(proj, 'lint.js'), "require('fs').unlinkSync(__dirname+'/ran');process.stdout.write('a.js:2:3: boom');process.exit(1);");
    configure(e, { accept: false });
    const r = run('a.js');
    expect(r.status).toBe(0);
    expect(fs.existsSync(path.join(proj, 'ran'))).toBe(true);
  });

  test('an unaccepted check is reported as not run, with the accept command to copy', () => {
    const e = linter('a.js:2:3: boom\n');
    configure(e, { accept: false });
    const r = run('a.js');
    expect(r.status).toBe(0);
    const w = warningOf(r);
    expect(w).toContain('[lint]');
    expect(w).toContain('did not run');
    expect(w).toContain('node lint.js');
    expect(w).toContain('trust-cli.js');
    expect(w).toContain('accept');
    expect(w).toContain('check:lint');
    expect(w).not.toContain('--command');
    expect(JSON.parse(r.stdout).systemMessage).toContain('did not run');
  });

  test('the accept command shown is still blocked for an agent (trust-self-accept intact)', () => {
    const { checkSelfAccept } = require('../lib/self-accept');
    configure(linter('a.js:2:3: boom\n'), { accept: false });
    const line = warningOf(run('a.js')).split('\n').find((l) => l.includes('trust-cli.js'));
    expect(line).toBeTruthy();
    const hit = checkSelfAccept('Bash', { command: line.trim() });
    expect(hit && hit.rule).toBe('trust-self-accept');
  });

  test('no configuration and non-matching files run nothing', () => {
    expect(run('a.js').status).toBe(0);
    configure({ name: 'ts', match: '**/*.ts', run: ['node', 'lint.js'] });
    expect(run('a.js').status).toBe(0);
  });

  test('Write of a new file (empty structuredPatch) reports every error', () => {
    configure(linter('a.js:4:1: late line\n'));
    const r = run('a.js', [], 'Write');
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('a.js:4:1');
  });


  test('AC-007-1: missing tool fails open with one short warning', () => {
    configure({ name: 'gone', match: '**/*.js', run: ['definitely-not-a-binary-xyz'] });
    const r = run('a.js');
    expect(r.status).toBe(0);
    const w = warningOf(r);
    expect(w).toContain('[gone] tool not found');
    expect(w.split('\n')).toHaveLength(1);
  });

  test('AC-007-1: a crashed check fails open with a warning', () => {
    fs.writeFileSync(path.join(proj, 'crash.js'), "process.kill(process.pid, 'SIGKILL');");
    configure({ name: 'boom', match: '**/*.js', run: ['node', 'crash.js'] });
    const r = run('a.js');
    expect(r.status).toBe(0);
    expect(warningOf(r)).toContain('[boom] crashed');
  });

  test('AC-007-2: a check over its limit is stopped with its whole process group and reported', () => {
    const pidFile = path.join(proj, 'child.pid');
    fs.writeFileSync(path.join(proj, 'child.js'), `require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(()=>{},1000);`);
    fs.writeFileSync(path.join(proj, 'slow.js'),
      "require('child_process').spawn('node',['child.js'],{stdio:'ignore'});setInterval(()=>{},1000);");
    configure({ name: 'slow', match: '**/*.js', run: ['node', 'slow.js'], timeoutSec: 1 });
    const t0 = Date.now();
    const r = run('a.js');
    expect(Date.now() - t0).toBeLessThan(15000);
    expect(r.status).toBe(0);
    expect(warningOf(r)).toContain('[slow] timed out after 1s and was stopped');
    const pid = Number(fs.readFileSync(pidFile, 'utf8'));
    let alive = true;
    for (let i = 0; i < 20 && alive; i++) {
      try { process.kill(pid, 0); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100); } catch { alive = false; }
    }
    expect(alive).toBe(false);
  });

  test('a warning accompanies diagnostics from other checks (exit 2, one stream)', () => {
    fs.mkdirSync(path.join(proj, '.ensemble'), { recursive: true });
    const lint = linter('a.js:2:1: bad\n');
    const gone = { name: 'gone', match: '**/*.js', run: ['definitely-not-a-binary-xyz'] };
    fs.writeFileSync(path.join(proj, '.ensemble', 'checks.json'), JSON.stringify({ checks: [lint, gone] }));
    for (const e of [lint, gone]) acceptance.accept(proj, `check:${e.name}`, e.run.join(' '), { storePath: storePath() });
    const r = run('a.js');
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('a.js:2:1');
    expect(r.stderr).toContain('[gone] tool not found');
  });
});
