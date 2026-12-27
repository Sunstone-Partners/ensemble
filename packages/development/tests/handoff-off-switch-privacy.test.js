'use strict';
// TRD-018-TEST: off switch, notes and scrubbing, exercised through the hook and CLI entry points
// (REQ-011, REQ-012: AC-011-1, AC-012-2 .. AC-012-6).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const HOOK = path.join(__dirname, '..', 'hooks', 'handoff-write.js');
const CLI = path.join(__dirname, '..', 'lib', 'ensemble-cli.js');
const dirs = [];
const mkdir = (p) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), `ensemble-hp-${p}-`)); dirs.push(d); return fs.realpathSync(d); };
afterAll(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const git = (cwd, ...a) => spawnSync('git', a, { cwd, encoding: 'utf8' });
function fx() {
  const proj = mkdir('proj'); const home = mkdir('home');
  git(proj, 'init', '-q', '-b', 'main'); git(proj, 'config', 'user.email', 't@t'); git(proj, 'config', 'user.name', 't');
  fs.writeFileSync(path.join(proj, 'a.txt'), '1'); git(proj, 'add', '.'); git(proj, 'commit', '-qm', 'i');
  return { proj, home };
}
const setting = (dir, cfg) => { fs.mkdirSync(path.join(dir, '.ensemble'), { recursive: true }); fs.writeFileSync(path.join(dir, '.ensemble', 'handoff.json'), JSON.stringify(cfg)); };
const envFor = (f, extra = {}) => { const e = { ...process.env, HOME: f.home, ...extra }; delete e.ENSEMBLE_HANDOFF; return { ...e, ...extra }; };
const fire = (f, event, extra = {}, envx = {}) => spawnSync('node', [HOOK], {
  cwd: f.proj, env: envFor(f, envx), encoding: 'utf8',
  input: JSON.stringify({ session_id: `s-${event}`, cwd: f.proj, hook_event_name: event, ...extra }),
});
const records = (f) => {
  const root = path.join(f.home, '.ensemble', 'handoff');
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root).flatMap((d) => fs.readdirSync(path.join(root, d)).filter((n) => n.endsWith('.json')).map((n) => path.join(root, d, n)));
};
const note = (f, text, extra = []) => spawnSync('node', [CLI, 'handoff', 'note', text, '--session', 's1', ...extra], { cwd: f.proj, env: envFor(f), encoding: 'utf8' });

describe('AC-012-4: default on', () => {
  test.each(['Stop', 'PreCompact', 'SessionEnd'])('%s with no configuration writes a record', (ev) => {
    const f = fx();
    const r = fire(f, ev);
    expect(r.status).toBe(0);
    expect(records(f)).toHaveLength(1);
  });
});

describe('AC-012-2 / AC-012-6: off through the hook', () => {
  const cases = [
    ['project', (f) => setting(f.proj, { enabled: false })],
    ['user', (f) => setting(f.home, { enabled: false })],
    ['user off, project on', (f) => { setting(f.home, { enabled: false }); setting(f.proj, { enabled: true }); }],
    ['project off, user on', (f) => { setting(f.home, { enabled: true }); setting(f.proj, { enabled: false }); }],
  ];
  for (const [name, arrange] of cases) {
    test.each(['Stop', 'PreCompact', 'SessionEnd'])(`${name}: %s writes nothing and prints nothing`, (ev) => {
      const f = fx(); arrange(f);
      const r = fire(f, ev);
      expect(r.status).toBe(0);
      expect(r.stdout).toBe('');
      expect(records(f)).toEqual([]);
    });
  }
  test('ENSEMBLE_HANDOFF=0 turns it off', () => {
    const f = fx();
    expect(fire(f, 'Stop', {}, { ENSEMBLE_HANDOFF: '0' }).status).toBe(0);
    expect(records(f)).toEqual([]);
  });
  test('a user setting that is not valid JSON does not turn it off', () => {
    const f = fx(); fs.mkdirSync(path.join(f.home, '.ensemble'), { recursive: true });
    fs.writeFileSync(path.join(f.home, '.ensemble', 'handoff.json'), '{not json');
    fire(f, 'Stop');
    expect(records(f)).toHaveLength(1);
  });
  test('the note verb writes nothing while off and says so', () => {
    const f = fx(); setting(f.home, { enabled: false });
    const out = JSON.parse(note(f, 'x').stdout);
    expect(out.data.saved).toBe(false);
    expect(out.data.note).toMatch(/turned off/);
    expect(records(f)).toEqual([]);
  });
});

describe('AC-012-3: automatic fields hold no prompt text, tool output or credentials', () => {
  test('payload prompt, tool output and env credentials never reach the record', () => {
    const f = fx();
    const secret = 'ghp_abcdefghijklmnopqrstuvwxyz0123';
    fire(f, 'Stop', {
      prompt: 'PROMPT-CANARY please do it',
      tool_input: { command: `echo ${secret}` },
      tool_response: { stdout: 'TOOL-OUTPUT-CANARY' },
      transcript_path: '/x/transcript.jsonl',
    }, { SECRET_TOKEN: secret, ANTHROPIC_API_KEY: 'sk-abcdefghijklmnopqrstuvwxyz' });
    const [file] = records(f);
    const text = fs.readFileSync(file, 'utf8');
    for (const bad of ['PROMPT-CANARY', 'TOOL-OUTPUT-CANARY', secret, 'sk-abcdef', 'transcript.jsonl']) expect(text).not.toContain(bad);
    const rec = JSON.parse(text);
    expect(Object.keys(rec).sort()).toEqual(['branch', 'changed_files', 'commit', 'edit_checks', 'in_progress_beads', 'run_state', 'session_id', 'updated_at', 'version', 'worktree']);
  });
  test('the record file and its directory are owner-only', () => {
    const f = fx(); fire(f, 'Stop');
    const [file] = records(f);
    expect(fs.statSync(file).mode & 0o077).toBe(0);
    expect(fs.statSync(path.dirname(file)).mode & 0o077).toBe(0);
  });
});

describe('AC-011-1: notes survive later automatic writes (through the entry points)', () => {
  test('note, then Stop, PreCompact and SessionEnd on the same session keep it', () => {
    const f = fx();
    const sid = 's-keep';
    const fireSid = (ev) => spawnSync('node', [HOOK], { cwd: f.proj, env: envFor(f), input: JSON.stringify({ session_id: sid, cwd: f.proj, hook_event_name: ev }), encoding: 'utf8' });
    fireSid('Stop');
    const out = JSON.parse(spawnSync('node', [CLI, 'handoff', 'note', 'tried A, next B', '--session', sid], { cwd: f.proj, env: envFor(f), encoding: 'utf8' }).stdout);
    expect(out.data.saved).toBe(true);
    for (const ev of ['Stop', 'PreCompact', 'SessionEnd']) fireSid(ev);
    const rec = JSON.parse(fs.readFileSync(out.data.path, 'utf8'));
    expect(rec.notes.map((n) => n.text)).toEqual(['tried A, next B']);
  });
  test('several notes accumulate in order', () => {
    const f = fx();
    for (const t of ['one', 'two', 'three']) note(f, t);
    const [file] = records(f);
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).notes.map((n) => n.text)).toEqual(['one', 'two', 'three']);
  });
});

describe('AC-012-5: scrubbing and cap through the CLI', () => {
  test('a credential is removed and the saved note keeps the surrounding words', () => {
    const f = fx();
    const out = JSON.parse(note(f, 'login failed with api_key=sk-abcdefghijklmnopqrstuv so use env').stdout);
    const text = JSON.parse(fs.readFileSync(out.data.path, 'utf8')).notes[0].text;
    expect(text).not.toContain('sk-abcdef');
    expect(text).toContain('login failed');
    expect(text).toContain('so use env');
  });
  test('a long note is shortened and the result says so', () => {
    const f = fx();
    const out = JSON.parse(note(f, 'z'.repeat(2500)).stdout);
    expect(out.data.truncated).toBe(true);
    expect(out.data.note).toMatch(/shortened/);
    const saved = JSON.parse(fs.readFileSync(out.data.path, 'utf8')).notes[0];
    expect(saved.truncated).toBe(true);
    expect(saved.text).toMatch(/\[truncated: 500 characters omitted\]$/);
  });
  test('a note at the limit is not marked', () => {
    const f = fx();
    const out = JSON.parse(note(f, 'y'.repeat(2000)).stdout);
    expect(out.data.truncated).toBe(false);
    expect(JSON.parse(fs.readFileSync(out.data.path, 'utf8')).notes[0].text).not.toMatch(/truncated/);
  });
  test('the smaller of the project and user limits applies', () => {
    const f = fx(); setting(f.home, { noteMaxChars: 50 }); setting(f.proj, { noteMaxChars: 20 });
    const out = JSON.parse(note(f, 'q'.repeat(100)).stdout);
    expect(JSON.parse(fs.readFileSync(out.data.path, 'utf8')).notes[0].text).toMatch(/^q{20} \[truncated: 80 /);
  });
  test('a credential straddling the cap cannot leak: it is scrubbed before it is cut', () => {
    const f = fx(); setting(f.proj, { noteMaxChars: 30 });
    const out = JSON.parse(note(f, `${'x'.repeat(25)} password=hunter2hunter2`).stdout);
    expect(JSON.parse(fs.readFileSync(out.data.path, 'utf8')).notes[0].text).not.toContain('hunter');
  });
});
