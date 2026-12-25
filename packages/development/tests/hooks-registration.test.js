'use strict';
// TRD-015: ensemble-development registers the edit hook and the trust-self-accept rule on its own
// (no guards, no full), and the hooks dedupe when another plugin registers them too.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const acceptance = require('../lib/acceptance');

const DEV = path.join(__dirname, '..');
const HOOKS_JSON = path.join(DEV, 'hooks', 'hooks.json');
let proj; let home;

beforeEach(() => {
  proj = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hr-proj-')));
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hr-home-')));
  fs.writeFileSync(path.join(proj, 'a.js'), 'one\ntwo\n');
  fs.writeFileSync(path.join(proj, 'report.txt'), 'a.js:2:1: bad\n');
  fs.writeFileSync(path.join(proj, 'lint.js'), "process.stdout.write(require('fs').readFileSync(__dirname+'/report.txt','utf8'));process.exit(1);");
  fs.mkdirSync(path.join(proj, '.ensemble'));
  const entry = { name: 'lint', match: '**/*.js', run: ['node', 'lint.js'] };
  fs.writeFileSync(path.join(proj, '.ensemble', 'checks.json'), JSON.stringify({ checks: [entry] }));
  acceptance.accept(proj, 'check:lint', 'node lint.js', { storePath: path.join(home, '.ensemble', 'trusted-hooks.json') });
});
afterEach(() => {
  fs.rmSync(proj, { recursive: true, force: true });
  fs.rmSync(home, { recursive: true, force: true });
});

const hook = (rel, input, extraEnv = {}) => spawnSync(process.execPath, [path.join(DEV, rel)], {
  cwd: proj, input: JSON.stringify(input), encoding: 'utf8', timeout: 30000,
  env: { ...process.env, HOME: home, USERPROFILE: home, ...extraEnv },
});
const regs = () => JSON.parse(fs.readFileSync(HOOKS_JSON, 'utf8')).hooks;

describe('hooks.json', () => {
  test('registers pre-bash on PreToolUse and post-edit on PostToolUse; every path resolves', () => {
    const h = regs();
    const pre = h.PreToolUse.flatMap((g) => g.hooks.map((x) => x.command)).join('\n');
    const post = h.PostToolUse[0];
    expect(pre).toContain('hooks/pre-bash.js');
    expect(post.matcher).toBe('Edit|Write|MultiEdit');
    expect(post.hooks[0].command).toContain('hooks/post-edit.js');
    const text = fs.readFileSync(HOOKS_JSON, 'utf8');
    const rels = [...text.matchAll(/\$\{CLAUDE_PLUGIN_ROOT\}\/([A-Za-z0-9._/-]+)/g)].map((m) => m[1]);
    expect(rels).toEqual(expect.arrayContaining(['hooks/pre-bash.js', 'hooks/post-edit.js']));
    for (const rel of rels) expect(fs.statSync(path.join(DEV, rel)).isFile()).toBe(true);
  });
});

describe('trust-self-accept with only ensemble-development', () => {
  const pre = (tool_name, tool_input, id = `tu-${Math.random()}`, env) => hook('hooks/pre-bash.js',
    { hook_event_name: 'PreToolUse', session_id: 's', tool_use_id: id, tool_name, cwd: proj, tool_input }, env);

  test.each([
    ['Bash', { command: 'node packages/guards/lib/trust-cli.js accept --project . --id dod' }],
    ['Bash', { command: 'ensemble trust accept dod' }],
    ['Bash', { command: 'echo {} > ~/.ensemble/trusted-hooks.json' }],
    ['Write', { file_path: '/home/u/.ensemble/trusted-hooks.json', content: '{}' }],
    ['Edit', { file_path: '/home/u/.ensemble/trusted-hooks.json', old_string: 'a', new_string: 'b' }],
  ])('%s %j is blocked with exit 2', (tool, input) => {
    const r = pre(tool, input);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('[trust-self-accept]');
  });

  test('ENSEMBLE_GUARDS=0 does not disable it', () => {
    expect(pre('Bash', { command: 'ensemble trust accept dod' }, 'tu-off', { ENSEMBLE_GUARDS: '0' }).status).toBe(2);
  });

  test('ordinary commands and edits pass, and the other guard rules are not part of this hook', () => {
    expect(pre('Bash', { command: 'ls' }).status).toBe(0);
    expect(pre('Write', { file_path: path.join(proj, 'x.txt'), content: 'x' }).status).toBe(0);
    spawnSync('git', ['-C', proj, 'init', '-q', '-b', 'main']);
    expect(pre('Bash', { command: 'git commit -m x' }).status).toBe(0);
  });

  test('registered twice: both block, one message', () => {
    const a = pre('Bash', { command: 'ensemble trust accept dod' }, 'tu-dup');
    const b = pre('Bash', { command: 'ensemble trust accept dod' }, 'tu-dup');
    expect([a.status, b.status]).toEqual([2, 2]);
    expect([a.stderr, b.stderr].filter(Boolean).length).toBe(1);
  });
});

describe('post-edit hook script', () => {
  const edit = (id) => hook('hooks/post-edit.js', {
    session_id: 's', cwd: proj, hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_use_id: id,
    tool_input: { file_path: path.join(proj, 'a.js') },
    tool_response: { filePath: path.join(proj, 'a.js'), structuredPatch: [{ oldStart: 1, oldLines: 2, newStart: 1, newLines: 2, lines: [' one', '-x', '+two'] }] },
  });

  test('reports an accepted check on the edited file', () => {
    const r = edit('tu-1');
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('a.js:2:1');
  });

  test('registered twice: the second process for the same tool use stays silent', () => {
    const a = edit('tu-2');
    const b = edit('tu-2');
    expect(a.status).toBe(2);
    expect(b.status).toBe(0);
    expect(b.stderr).toBe('');
  });

  test('a different tool use is checked again', () => {
    expect(edit('tu-3').status).toBe(2);
    expect(edit('tu-4').status).toBe(2);
  });
});
