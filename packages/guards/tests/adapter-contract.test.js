'use strict';
// TRD-002 / TRD-002-TEST (REQ-007, AC-007-1, AC-007-2): off-switch and project config work through every adapter.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { guardEnv, guardInput } = require('../lib/adapter-contract');
const { PRE_BASH } = require('./helpers/parity-probe');

let repo, elsewhere;
const git = (...a) => spawnSync('git', ['-C', repo, ...a], { encoding: 'utf8' });
beforeAll(() => {
  repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'adapter-contract-')));
  elsewhere = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'adapter-elsewhere-')));
  git('init', '-q', '-b', 'main');
  git('-c', 'user.email=p@e.x', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init');
  git('checkout', '-q', '-b', 'release-x');
  fs.mkdirSync(path.join(repo, 'src'));
  fs.mkdirSync(path.join(repo, '.ensemble'));
  fs.writeFileSync(path.join(repo, '.ensemble', 'guards.json'), JSON.stringify({ protectedBranches: ['release-x'] }));
});
afterAll(() => { fs.rmSync(repo, { recursive: true, force: true }); fs.rmSync(elsewhere, { recursive: true, force: true }); });

// Simulates what every non-Claude adapter does: native event -> guardInput/guardEnv -> engine. The host
// process cwd is deliberately NOT the repo, and CLAUDE_PROJECT_DIR is never set.
function run({ cwd = repo, hostEnv = {}, withCwd = true } = {}) {
  const input = guardInput({ toolName: 'Bash', toolInput: { command: 'git commit --allow-empty -m x' }, cwd });
  if (!withCwd) delete input.cwd;
  const base = { ...process.env, ...hostEnv };
  delete base.CLAUDE_PROJECT_DIR;
  if (!('ENSEMBLE_GUARDS' in hostEnv)) delete base.ENSEMBLE_GUARDS;
  return spawnSync('node', [PRE_BASH], { cwd: elsewhere, env: guardEnv(base), input: JSON.stringify(input), encoding: 'utf8' });
}

describe('guardInput', () => {
  test('always populates an absolute cwd', () => {
    expect(guardInput({ toolName: 'Bash', cwd: 'rel/dir' }).cwd).toBe(path.resolve('rel/dir'));
    expect(path.isAbsolute(guardInput({}).cwd)).toBe(true);
  });
  test('is Claude-shaped', () => {
    expect(guardInput({ toolName: 'Bash', toolInput: { command: 'ls' }, cwd: repo })).toMatchObject({
      hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'ls' }, cwd: repo,
    });
  });
});

describe('guardEnv', () => {
  test('forwards ENSEMBLE_GUARDS and does not invent CLAUDE_PROJECT_DIR', () => {
    const e = guardEnv({ ENSEMBLE_GUARDS: '0', PATH: 'x' });
    expect(e.ENSEMBLE_GUARDS).toBe('0');
    expect(e.CLAUDE_PROJECT_DIR).toBeUndefined();
  });
  test('the host value wins over an ENSEMBLE_GUARDS key in extra', () => {
    expect(guardEnv({ ENSEMBLE_GUARDS: '1' }, { ENSEMBLE_GUARDS: '0' }).ENSEMBLE_GUARDS).toBe('1');
  });
  test('an ENSEMBLE_GUARDS key in extra cannot switch the guards off when the host sets none', () => {
    expect(guardEnv({ PATH: 'x' }, { ENSEMBLE_GUARDS: '0', FOO: 'bar' })).toEqual({ PATH: 'x', FOO: 'bar' });
  });
});

describe('AC-007-2: project config found from adapter-supplied cwd', () => {
  test('guards.json in the repo is read although the host cwd is elsewhere and CLAUDE_PROJECT_DIR is unset', () => {
    expect(run().status).toBe(2);
  });
  test('a subdirectory cwd still resolves to the repo toplevel config', () => {
    expect(run({ cwd: path.join(repo, 'src') }).status).toBe(2);
  });
  test('mutant: an adapter that omits cwd cannot find the config (suite can fail)', () => {
    expect(run({ withCwd: false }).status).toBe(0);
  });
});

describe('AC-007-1: ENSEMBLE_GUARDS=0 allows through the adapter path', () => {
  test('off-switch allows the otherwise-blocked command', () => {
    expect(run({ hostEnv: { ENSEMBLE_GUARDS: '0' } }).status).toBe(0);
  });
  test('any other value does not disable', () => {
    expect(run({ hostEnv: { ENSEMBLE_GUARDS: '1' } }).status).toBe(2);
  });
});
