'use strict';
// TRD-007: once-per-event dedupe in ~/.ensemble/locks (REQ-002, AC-002-1).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const dedupe = require('../lib/dedupe');

const ROOT = path.join(__dirname, '..');
let home;
const locks = () => path.join(home, '.ensemble', 'locks');
beforeEach(() => { home = fs.mkdtempSync(path.join(os.tmpdir(), 'dd-')); });
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

const ev = { hook_event_name: 'PreToolUse', session_id: 's1', tool_use_id: 'tu1' };

test('first claim wins, second loses', () => {
  expect(dedupe.claim(ev, { home })).toBe(true);
  expect(dedupe.claim(ev, { home })).toBe(false);
});
test('different tool_use_id or agent_id are different events', () => {
  expect(dedupe.claim(ev, { home })).toBe(true);
  expect(dedupe.claim({ ...ev, tool_use_id: 'tu2' }, { home })).toBe(true);
  expect(dedupe.claim({ ...ev, agent_id: 'a1' }, { home })).toBe(true);
});
test('stale lock is ignored and replaced', () => {
  expect(dedupe.claim(ev, { home, now: 1000 })).toBe(true);
  const f = fs.readdirSync(locks())[0];
  const old = new Date(Date.now() - 11 * 60 * 1000);
  fs.utimesSync(path.join(locks(), f), old, old);
  expect(dedupe.claim(ev, { home })).toBe(true);
  expect(dedupe.claim(ev, { home })).toBe(false);
});
test('lock that cannot be created evaluates normally', () => {
  fs.mkdirSync(path.join(home, '.ensemble'));
  fs.writeFileSync(path.join(home, '.ensemble', 'locks'), 'a file, not a dir');
  expect(dedupe.claim(ev, { home })).toBe(true);
});
test('events without an identifying key are never deduped', () => {
  expect(dedupe.claim({ hook_event_name: 'PreToolUse', session_id: 's1' }, { home })).toBe(true);
  expect(dedupe.claim({ hook_event_name: 'PreToolUse', session_id: 's1' }, { home })).toBe(true);
});
test('Stop key uses transcript size', () => {
  const t = path.join(home, 't.jsonl');
  fs.writeFileSync(t, 'abc');
  const s = { hook_event_name: 'Stop', session_id: 's1', transcript_path: t };
  expect(dedupe.claim(s, { home })).toBe(true);
  expect(dedupe.claim(s, { home })).toBe(false);
  fs.appendFileSync(t, 'more');
  expect(dedupe.claim(s, { home })).toBe(true);
});
test('SessionStart dedupes when the transcript does not exist yet', () => {
  const s = { hook_event_name: 'SessionStart', session_id: 's1', source: 'startup', transcript_path: path.join(home, 'missing.jsonl') };
  expect(dedupe.claim(s, { home })).toBe(true);
  expect(dedupe.claim(s, { home })).toBe(false);
});
test('SessionStart still restores on a second compaction with the same session', () => {
  const t = path.join(home, 't.jsonl');
  fs.writeFileSync(t, 'one');
  const s = { hook_event_name: 'SessionStart', session_id: 's1', source: 'compact', transcript_path: t };
  expect(dedupe.claim(s, { home })).toBe(true);
  expect(dedupe.claim(s, { home })).toBe(false);
  fs.appendFileSync(t, 'more');
  expect(dedupe.claim(s, { home })).toBe(true);
});

describe('hooks spawned twice', () => {
  let proj;
  beforeEach(() => {
    proj = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dd-proj-')));
    spawnSync('git', ['-C', proj, 'init', '-q', '-b', 'main']);
  });
  afterEach(() => fs.rmSync(proj, { recursive: true, force: true }));
  const run = (hook, input) => spawnSync('node', [path.join(ROOT, 'hooks', hook)], {
    input: JSON.stringify(input), encoding: 'utf8', env: { ...process.env, HOME: home },
  });

  test('PreToolUse: both block, only one prints', () => {
    const input = { hook_event_name: 'PreToolUse', session_id: 's', tool_use_id: 'x1', tool_name: 'Bash', cwd: proj, tool_input: { command: 'git commit -m x' } };
    const a = run('pre-bash.js', input);
    const b = run('pre-bash.js', input);
    expect([a.status, b.status]).toEqual([2, 2]);
    expect(a.stderr.length).toBeGreaterThan(0);
    expect(b.stderr).toBe('');
  });
  test('Stop: second exits 0 silently', () => {
    const tp = path.join(home, 'transcript.jsonl');
    fs.writeFileSync(tp, 'line\n');
    const input = { hook_event_name: 'Stop', session_id: 's', cwd: proj, transcript_path: tp };
    fs.mkdirSync(path.join(proj, '.ensemble'));
    fs.writeFileSync(path.join(proj, '.ensemble', 'guards.json'), JSON.stringify({ stopGate: { command: 'false' } }));
    const a = run('stop-gate.js', input);
    const b = run('stop-gate.js', input);
    expect(b.status).toBe(0);
    expect(b.stderr).toBe('');
    expect(a.status === 2 || a.stdout.length > 0 || a.status === 0).toBe(true);
  });
  test('Stop without a readable transcript is never deduped', () => {
    const { claim } = require('../lib/dedupe');
    const input = { hook_event_name: 'Stop', session_id: 's2', transcript_path: path.join(home, 'missing') };
    expect(claim(input, { home })).toBe(true);
    expect(claim(input, { home })).toBe(true);
  });
});
