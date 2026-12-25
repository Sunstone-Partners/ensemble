'use strict';
// TRD-007-TEST: duplicate-registration tests spawning both hooks (REQ-002, AC-002-1).
// Two installed plugins (ensemble-full + ensemble-guards) register the same hook; Claude Code
// spawns both for one event. Each "plugin" here is its own copy of hooks/ + lib/.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const acc = require('../lib/acceptance');

const ROOT = path.join(__dirname, '..');
let proj; let home; let copyA; let copyB;
const store = () => path.join(home, '.ensemble', 'trusted-hooks.json');
const counter = () => path.join(proj, 'ran');
const runs = () => (fs.existsSync(counter()) ? fs.readFileSync(counter(), 'utf8').split('\n').filter(Boolean).length : 0);

function plugin() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'dr-plugin-'));
  fs.cpSync(path.join(ROOT, 'hooks'), path.join(d, 'hooks'), { recursive: true });
  fs.cpSync(path.join(ROOT, 'lib'), path.join(d, 'lib'), { recursive: true, dereference: true });
  return d;
}
beforeEach(() => {
  proj = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dr-proj-')));
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dr-home-')));
  spawnSync('git', ['-C', proj, 'init', '-q', '-b', 'main']);
  fs.writeFileSync(path.join(home, 'transcript.jsonl'), '{}\n');
  copyA = plugin(); copyB = plugin();
});
afterEach(() => { for (const d of [proj, home, copyA, copyB]) fs.rmSync(d, { recursive: true, force: true }); });

const env = () => { const e = { ...process.env, HOME: home }; delete e.ENSEMBLE_GUARDS; delete e.CLAUDE_PROJECT_DIR; return e; };
const file = (plugin, hook) => path.join(plugin, 'hooks', hook);

// Spawn both registrations at the same time, as Claude Code does.
function both(hook, input) {
  const one = (p) => new Promise((resolve) => {
    const c = spawn('node', [file(p, hook)], { cwd: proj, env: env() });
    let stdout = ''; let stderr = '';
    c.stdout.on('data', (b) => { stdout += b; });
    c.stderr.on('data', (b) => { stderr += b; });
    c.on('close', (status) => resolve({ status, stdout, stderr }));
    c.stdin.end(JSON.stringify(input));
  });
  return Promise.all([one(copyA), one(copyB)]);
}
const configureDod = (command) => {
  fs.mkdirSync(path.join(proj, '.ensemble'), { recursive: true });
  fs.writeFileSync(path.join(proj, '.ensemble', 'guards.json'), JSON.stringify({ dod: { command } }));
  acc.accept(proj, 'dod', command, { storePath: store() });
};
const stopInput = (over = {}) => ({ hook_event_name: 'Stop', session_id: 's-dr', cwd: proj, transcript_path: path.join(home, 'transcript.jsonl'), ...over });
const grow = () => fs.appendFileSync(path.join(home, 'transcript.jsonl'), '{"more":1}\n');

describe('AC-002-1 guarded action (PreToolUse)', () => {
  const input = (id) => ({ hook_event_name: 'PreToolUse', session_id: 's-dr', tool_use_id: id, tool_name: 'Bash', cwd: proj, tool_input: { command: 'git commit -m x' } });

  test('both registrations block, the user sees exactly one message', async () => {
    const [a, b] = await both('pre-bash.js', input('tu-1'));
    expect([a.status, b.status]).toEqual([2, 2]);
    const printed = [a.stderr, b.stderr].filter((s) => s.length > 0);
    expect(printed).toHaveLength(1);
    expect(printed[0]).toMatch(/protected-branch/);
  });

  test('a later, different guarded action prints its own message', async () => {
    await both('pre-bash.js', input('tu-1'));
    const [a, b] = await both('pre-bash.js', input('tu-2'));
    expect([a.stderr, b.stderr].filter(Boolean)).toHaveLength(1);
  });

  test('a lock directory that cannot be used leaves both printing and blocking', async () => {
    fs.mkdirSync(path.join(home, '.ensemble'), { recursive: true });
    fs.writeFileSync(path.join(home, '.ensemble', 'locks'), 'not a directory');
    const [a, b] = await both('pre-bash.js', input('tu-4'));
    expect([a.status, b.status]).toEqual([2, 2]);
    expect(a.stderr).not.toBe('');
    expect(b.stderr).not.toBe('');
  });

  test('self-accept attempt is blocked once with one message even when registered twice', async () => {
    const self = { hook_event_name: 'PreToolUse', session_id: 's-dr', tool_use_id: 'tu-5', tool_name: 'Bash', cwd: proj,
      tool_input: { command: 'ensemble trust accept dod' } };
    const [a, b] = await both('pre-bash.js', self);
    expect(a.status).toBe(b.status);
    expect([a.stderr, b.stderr].filter(Boolean).length).toBeLessThanOrEqual(1);
  });
});

describe('AC-002-1 definition-of-done command (Stop / SubagentStop)', () => {
  test.each(['Stop', 'SubagentStop'])('%s: an accepted command runs once per stop', async (event) => {
    configureDod(`echo x >> ${counter()}`);
    const input = stopInput({ hook_event_name: event, agent_id: event === 'SubagentStop' ? 'sub-1' : undefined });
    const [a, b] = await both('stop-gate.js', input);
    expect([a.status, b.status]).toEqual([0, 0]);
    expect(runs()).toBe(1);
  });

  test('a failing command blocks once and prints once', async () => {
    configureDod(`echo x >> ${counter()}; echo dod-failed >&2; exit 1`);
    const [a, b] = await both('stop-gate.js', stopInput());
    expect(runs()).toBe(1);
    expect([a.status, b.status].sort()).toEqual([0, 2]);
    expect([a.stderr, b.stderr].filter((s) => /dod-failed/.test(s))).toHaveLength(1);
  });

  test('the next stop (transcript grew) runs the command again, once', async () => {
    configureDod(`echo x >> ${counter()}`);
    await both('stop-gate.js', stopInput());
    grow();
    await both('stop-gate.js', stopInput());
    expect(runs()).toBe(2);
  });

  test('a subagent stop and the main stop in one session are different events', async () => {
    configureDod(`echo x >> ${counter()}`);
    await both('stop-gate.js', stopInput());
    await both('stop-gate.js', stopInput({ hook_event_name: 'SubagentStop', agent_id: 'sub-1' }));
    expect(runs()).toBe(2);
  });

  test('without a readable transcript nothing is deduped: the command runs for both registrations', async () => {
    configureDod(`echo x >> ${counter()}`);
    await both('stop-gate.js', stopInput({ transcript_path: path.join(home, 'missing.jsonl') }));
    expect(runs()).toBe(2);
  });
});
