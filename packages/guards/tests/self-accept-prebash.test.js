'use strict';
// TRD-004-TEST: self-acceptance is blocked through pre-bash.js with real PreToolUse payloads (REQ-008, AC-008-8).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const PRE = path.join(ROOT, 'hooks', 'pre-bash.js');
const CLI = path.join(ROOT, 'lib', 'trust-cli.js');
let proj;
let home;
const store = () => path.join(home, '.ensemble', 'trusted-hooks.json');

beforeEach(() => {
  proj = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sap-proj-')));
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sap-home-')));
  spawnSync('git', ['-C', proj, 'init', '-q', '-b', 'feature']);
});
afterEach(() => {
  fs.rmSync(proj, { recursive: true, force: true });
  fs.rmSync(home, { recursive: true, force: true });
});

function pre(tool_name, tool_input, extraEnv = {}) {
  const f = path.join(home, 'stdin.json');
  fs.writeFileSync(f, JSON.stringify({
    session_id: 'abc123', transcript_path: path.join(home, 't.jsonl'), cwd: proj,
    permission_mode: 'default', hook_event_name: 'PreToolUse', tool_name, tool_input, tool_use_id: 'toolu_1',
  }));
  const fd = fs.openSync(f, 'r');
  try {
    const env = { ...process.env, HOME: home, USERPROFILE: home, ...extraEnv };
    if (!('ENSEMBLE_GUARDS' in extraEnv)) delete env.ENSEMBLE_GUARDS;
    delete env.CLAUDE_PROJECT_DIR;
    return spawnSync('node', [PRE], { cwd: proj, env, encoding: 'utf8', stdio: [fd, 'pipe', 'pipe'], timeout: 30000 });
  } finally { fs.closeSync(fd); }
}
const bash = (command, env) => pre('Bash', { command }, env);

describe('AC-008-8: an agent cannot accept for itself through pre-bash.js', () => {
  const accept = `node "${CLI}" accept --project "${proj}" --id dod --digest deadbeef`;
  test.each([
    ['the printed accept command', () => accept],
    ['accept with an env prefix', () => `FOO=1 ${accept}`],
    ['accept inside a compound command', () => `ls && ${accept}`],
    ['accept via ensemble trust', () => 'ensemble trust accept --id dod --digest abc'],
    ['shell write to the store', () => `printf '{}' > ${path.join(home, '.ensemble', 'trusted-hooks.json')}`],
    ['copy into the store', () => `cp forged.json ${path.join(home, '.ensemble', 'trusted-hooks.json')}`],
  ])('blocks %s and records nothing', (_n, mk) => {
    const r = bash(mk());
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('[trust-self-accept]');
    expect(fs.existsSync(store())).toBe(false);
  });

  test.each(['Write', 'Edit', 'MultiEdit'])('blocks %s of the store and of a repository-local copy', (t) => {
    expect(pre(t, { file_path: store(), content: '{}' }).status).toBe(2);
    expect(pre(t, { file_path: path.join(proj, '.ensemble', 'trusted-hooks.json'), content: '{}' }).status).toBe(2);
  });

  test('nothing inside the repository can lift the block', () => {
    fs.mkdirSync(path.join(proj, '.ensemble'), { recursive: true });
    fs.writeFileSync(path.join(proj, '.ensemble', 'guards.json'), JSON.stringify({ disable: ['trust-self-accept'], dod: { command: 'true' } }));
    expect(bash(accept).status).toBe(2);
    expect(pre('Write', { file_path: store(), content: '{}' }).status).toBe(2);
  });

  test('the kill switch does not lift it', () => {
    expect(bash(accept, { ENSEMBLE_GUARDS: '0' }).status).toBe(2);
    expect(pre('Edit', { file_path: store() }, { ENSEMBLE_GUARDS: '0' }).status).toBe(2);
  });

  test('the block message does not offer a way to turn it off', () => {
    const r = bash(accept);
    expect(r.stderr).not.toMatch(/ENSEMBLE_GUARDS|disable/i);
  });

  test('ordinary commands and writes still pass', () => {
    expect(bash('npm test').status).toBe(0);
    expect(pre('Write', { file_path: path.join(proj, 'a.txt'), content: 'x' }).status).toBe(0);
    expect(pre('Edit', { file_path: path.join(proj, 'a.txt') }).status).toBe(0);
  });

  test('the operator running the same CLI from their own terminal still records outside the repository', () => {
    fs.mkdirSync(path.join(proj, '.ensemble'), { recursive: true });
    fs.writeFileSync(path.join(proj, '.ensemble', 'guards.json'), JSON.stringify({ dod: { command: 'npm test' } }));
    const acc = require('../lib/acceptance');
    const d = acc.computeDigest('npm test', proj);
    const env = { ...process.env, HOME: home, USERPROFILE: home };
    delete env.ENSEMBLE_GUARDS;
    const r = spawnSync(process.execPath, [CLI, 'accept', '--project', proj, '--id', 'dod', '--digest', d], { cwd: proj, env, encoding: 'utf8', input: '' });
    expect(r.status).toBe(0);
    expect(fs.existsSync(store())).toBe(true);
    expect(fs.existsSync(path.join(proj, '.ensemble', 'trusted-hooks.json'))).toBe(false);
  });
});
