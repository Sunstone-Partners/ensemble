'use strict';
// TRD-013-TEST: edit-check behaviour driven by realistic PostToolUse payloads (REQ-006, AC-006-1..5).
// Complements post-edit.test.js with full Edit/Write/MultiEdit payload shapes, the paren
// diagnostic form, multi-hunk patches, deletions, and the CLAUDE_PROJECT_DIR path.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const acceptance = require('../lib/acceptance');

const HOOK = path.join(__dirname, '..', 'lib', 'post-edit.js');
let proj;
let home;

beforeEach(() => {
  proj = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pep-proj-')));
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pep-home-')));
  fs.mkdirSync(path.join(proj, 'src'));
  fs.writeFileSync(path.join(proj, 'src', 'app.ts'), Array.from({ length: 12 }, (_, i) => `l${i + 1}`).join('\n') + '\n');
  fs.writeFileSync(path.join(proj, 'src', 'other.ts'), 'x\n');
});
afterEach(() => {
  fs.rmSync(proj, { recursive: true, force: true });
  fs.rmSync(home, { recursive: true, force: true });
});

function configure(entry) {
  fs.mkdirSync(path.join(proj, '.ensemble'), { recursive: true });
  fs.writeFileSync(path.join(proj, '.ensemble', 'checks.json'), JSON.stringify({ checks: [entry] }));
  acceptance.accept(proj, `check:${entry.name}`, entry.run.join(' '), { storePath: path.join(home, '.ensemble', 'trusted-hooks.json') });
}
function checker(output, exit = 1) {
  fs.writeFileSync(path.join(proj, 'report.txt'), output);
  fs.writeFileSync(path.join(proj, 'chk.js'), "process.stdout.write(require('fs').readFileSync(__dirname+'/report.txt','utf8'));process.exit(" + exit + ');');
  return { name: 'tsc', match: 'src/**/*.ts', run: ['node', 'chk.js'] };
}

function payload(tool, file, response, extraInput = {}) {
  return {
    session_id: 'sess-1', transcript_path: path.join(home, 't.jsonl'), cwd: proj, permission_mode: 'default',
    hook_event_name: 'PostToolUse', tool_name: tool,
    tool_input: { file_path: path.join(proj, file), ...extraInput },
    tool_response: { filePath: path.join(proj, file), ...response }, tool_use_id: 'toolu_01ABC',
  };
}
function run(input, { projectDirEnv = false } = {}) {
  const f = path.join(home, 'stdin.json');
  fs.writeFileSync(f, JSON.stringify(input));
  const fd = fs.openSync(f, 'r');
  try {
    const env = { ...process.env, HOME: home, USERPROFILE: home };
    delete env.CLAUDE_PROJECT_DIR;
    if (projectDirEnv) env.CLAUDE_PROJECT_DIR = proj;
    return spawnSync('node', [HOOK], { cwd: os.tmpdir(), env, encoding: 'utf8', stdio: [fd, 'pipe', 'pipe'], timeout: 30000 });
  } finally { fs.closeSync(fd); }
}
const editResponse = (patch) => ({ oldString: 'o', newString: 'n', originalFile: 'x', structuredPatch: patch, userModified: false, replaceAll: false });
const hunk = (newStart, lines) => ({ oldStart: newStart, oldLines: lines.length, newStart, newLines: lines.length, lines });

describe('AC-006-1: lint error from an edit reaches the agent with file, line and message', () => {
  test('Edit payload, colon form, relative path in output', () => {
    configure(checker('src/app.ts:5:7: error TS2322: Type string is not assignable to number\n'));
    const r = run(payload('Edit', 'src/app.ts', editResponse([hunk(4, [' l4', '-old', '+l5', ' l6'])]), { old_string: 'old', new_string: 'l5' }));
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('src/app.ts:5:7');
    expect(r.stderr).toContain('TS2322');
    expect(r.stdout).toBe('');
  });
  test('absolute path and parenthesised form are recognised', () => {
    configure(checker(`${path.join(proj, 'src', 'app.ts')}(5,7): error TS1005: ';' expected.\n`));
    const r = run(payload('Edit', 'src/app.ts', editResponse([hunk(4, [' l4', '-old', '+l5', ' l6'])])));
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('src/app.ts:5:7');
    expect(r.stderr).toContain("';' expected");
  });
  test('MultiEdit payload is handled and attributed to changed lines of both hunks', () => {
    configure(checker('src/app.ts:2:1: first\nsrc/app.ts:10:1: second\nsrc/app.ts:6:1: untouched\n'));
    const r = run(payload('MultiEdit', 'src/app.ts', editResponse([hunk(1, [' l1', '-a', '+l2', ' l3']), hunk(9, [' l9', '-b', '+l10', ' l11'])]), { edits: [] }));
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('src/app.ts:2:1');
    expect(r.stderr).toContain('src/app.ts:10:1');
    expect(r.stderr).not.toContain('untouched');
    expect(r.stderr).toMatch(/1 more problem in src\/app\.ts not on the lines you changed/);
  });
  test('works when only CLAUDE_PROJECT_DIR locates the project', () => {
    configure(checker('src/app.ts:5:1: boom\n'));
    const r = run(payload('Edit', 'src/app.ts', editResponse([hunk(4, [' l4', '-old', '+l5'])])), { projectDirEnv: true });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('src/app.ts:5:1');
  });
});

describe('AC-006-2: errors in other files are not blamed on the edit', () => {
  test('project-wide checker output about other files is dropped', () => {
    configure(checker('src/other.ts:1:1: broken elsewhere\nsrc/other.ts:9:2: also broken\n'));
    const r = run(payload('Edit', 'src/app.ts', editResponse([hunk(4, [' l4', '-old', '+l5'])])));
    expect(r.status).toBe(0);
    expect(r.stdout + r.stderr).toBe('');
  });
  test('mixed output reports only the edited file', () => {
    configure(checker('src/other.ts:1:1: elsewhere\nsrc/app.ts:5:1: mine\n'));
    const r = run(payload('Edit', 'src/app.ts', editResponse([hunk(4, [' l4', '-old', '+l5'])])));
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('mine');
    expect(r.stderr).not.toContain('elsewhere');
    expect(r.stderr).not.toMatch(/more problem/);
  });
});

describe('AC-006-3: formatter changes are announced', () => {
  const fmt = (body) => {
    fs.writeFileSync(path.join(proj, 'fmt.js'), body);
    return { name: 'fmt', match: 'src/**/*.ts', run: ['node', 'fmt.js'], mode: 'format' };
  };
  test('rewritten file is reported and the agent is told to re-read', () => {
    configure(fmt("require('fs').appendFileSync(process.argv[2],'// formatted\\n');"));
    const r = run(payload('Write', 'src/app.ts', { type: 'update', content: 'c', structuredPatch: [], originalFile: 'o' }));
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('formatter changed src/app.ts');
    expect(r.stderr).toMatch(/re-read/);
  });
  test('an unchanged file produces no message', () => {
    configure(fmt(''));
    const r = run(payload('Edit', 'src/app.ts', editResponse([hunk(4, [' l4', '-old', '+l5'])])));
    expect(r.status).toBe(0);
    expect(r.stderr).toBe('');
  });
});

describe('AC-006-4: a clean edit adds nothing to context', () => {
  test('clean checker: no stdout, no stderr, exit 0', () => {
    configure(checker('', 0));
    const r = run(payload('Edit', 'src/app.ts', editResponse([hunk(4, [' l4', '-old', '+l5'])])));
    expect(r.status).toBe(0);
    expect(r.stdout).toBe('');
    expect(r.stderr).toBe('');
  });
  test('non-edit tool and missing file_path are ignored', () => {
    configure(checker('src/app.ts:5:1: boom\n'));
    expect(run({ ...payload('Bash', 'src/app.ts', {}), tool_name: 'Bash' }).status).toBe(0);
    const noPath = payload('Edit', 'src/app.ts', {});
    noPath.tool_input = {};
    expect(run(noPath).status).toBe(0);
  });
  test('garbage stdin never blocks', () => {
    const f = path.join(home, 'bad.json');
    fs.writeFileSync(f, 'not json');
    const fd = fs.openSync(f, 'r');
    const r = spawnSync('node', [HOOK], { encoding: 'utf8', stdio: [fd, 'pipe', 'pipe'] });
    fs.closeSync(fd);
    expect(r.status).toBe(0);
  });
});

describe('AC-006-5: pre-existing errors are only counted', () => {
  test('changed-line error in full; other lines in the file counted', () => {
    configure(checker('src/app.ts:5:1: fresh\nsrc/app.ts:1:1: stale a\nsrc/app.ts:12:1: stale b\nsrc/app.ts:8:1: stale c\n'));
    const r = run(payload('Edit', 'src/app.ts', editResponse([hunk(4, [' l4', '-old', '+l5', ' l6'])])));
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('fresh');
    expect(r.stderr).not.toMatch(/stale/);
    expect(r.stderr).toMatch(/3 more problems in src\/app\.ts not on the lines you changed/);
  });
  test('only pre-existing errors: nothing in full, just the count', () => {
    configure(checker('src/app.ts:1:1: stale a\n'));
    const r = run(payload('Edit', 'src/app.ts', editResponse([hunk(4, [' l4', '-old', '+l5'])])));
    expect(r.stderr).toMatch(/1 more problem in src\/app\.ts/);
    expect(r.stderr).not.toContain('stale a');
  });
  test('a deletion counts the line now at the deletion point as changed', () => {
    configure(checker('src/app.ts:4:1: at the seam\n'));
    const r = run(payload('Edit', 'src/app.ts', editResponse([hunk(4, [' l3', '-gone'])].map((h) => ({ ...h, newStart: 4 })))));
    expect(r.stderr).toContain('src/app.ts:4:1');
  });
  test('Write with an empty patch treats the whole file as changed', () => {
    configure(checker('src/app.ts:9:1: anywhere\n'));
    const r = run(payload('Write', 'src/app.ts', { type: 'create', content: 'c', structuredPatch: [], originalFile: null }));
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('src/app.ts:9:1');
  });
});
