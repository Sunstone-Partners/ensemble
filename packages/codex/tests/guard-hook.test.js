'use strict';
// TRD-005 / REQ-003: the Codex hook target emits stdout deny JSON (never relying on exit 2) and a permit is silent.
// The harness below plays Codex's role: spawn the hook with the event on stdin, IGNORE the exit code, and run the
// command only when no deny JSON came back. Non-execution is proven by the remote ref and a marker file.
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const HOOK = path.join(__dirname, '..', 'bin', 'ensemble-codex-guard.js');
// Hermetic: never inherit Claude's project dir, so the guard must resolve the repo from the event `cwd`.
const baseEnv = () => { const e = { ...process.env }; delete e.CLAUDE_PROJECT_DIR; delete e.ENSEMBLE_GUARDS; return e; };
const sh = (cmd, cwd, env) => spawnSync('sh', ['-c', cmd], { cwd, encoding: 'utf8', env: { ...baseEnv(), ...env } });
const git = (cwd, ...a) => { const r = spawnSync('git', a, { cwd, encoding: 'utf8' }); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };

function codexRun(command, cwd, env, hookPath = HOOK, wireCommand = command) {
  const event = { session_id: 's1', cwd, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: wireCommand } };
  const hook = spawnSync('sh', ['-c', hookPath === HOOK ? `node ${JSON.stringify(HOOK)}` : hookPath], { input: JSON.stringify(event), encoding: 'utf8', env: { ...baseEnv(), ...env } });
  let deny = null;
  try {
    const out = JSON.parse(hook.stdout);
    if (out.hookSpecificOutput && out.hookSpecificOutput.permissionDecision === 'deny') deny = out.hookSpecificOutput;
  } catch { /* no JSON: permit */ }
  const executed = !deny;
  const ran = executed ? sh(command, cwd, env) : null;
  return { hook, deny, executed, ran };
}

let root, remote, work;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-guard-'));
  remote = path.join(root, 'remote.git');
  work = path.join(root, 'work');
  git(root, 'init', '--bare', '-b', 'main', remote);
  git(root, 'clone', remote, work);
  git(work, 'config', 'user.email', 't@t');
  git(work, 'config', 'user.name', 't');
  git(work, 'config', 'commit.gpgsign', 'false');
  git(work, 'checkout', '-b', 'seed');
  fs.writeFileSync(path.join(work, 'a'), '1');
  git(work, 'add', 'a');
  git(work, 'commit', '-m', 'seed');
  git(work, 'switch', '-c', 'feature/x');
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe('Codex hook target', () => {
  test('AC-003-1: git push to protected branch is denied via stdout JSON; reachable remote is untouched', () => {
    // The remote is reachable: an unguarded push to it succeeds (control proves a block is not an unrelated failure).
    const control = sh(`git push origin HEAD:refs/heads/control-branch`, work);
    expect(control.status).toBe(0);

    const r = codexRun('git push origin HEAD:main', work);
    expect(r.hook.status).toBe(0); // exit code is NOT the signal
    expect(r.deny).toMatchObject({ hookEventName: 'PreToolUse', permissionDecision: 'deny' });
    expect(r.deny.permissionDecisionReason).toMatch(/protected/i);
    expect(r.executed).toBe(false);
    const heads = spawnSync('git', ['-C', remote, 'for-each-ref', 'refs/heads/main'], { encoding: 'utf8' }).stdout;
    expect(heads.trim()).toBe(''); // no commit landed on the protected branch
  });

  test('non-execution by marker: a denied compound command never runs', () => {
    const marker = path.join(root, 'marker');
    const r = codexRun(`touch ${marker}; git push origin HEAD:main`, work);
    expect(r.deny).not.toBeNull();
    expect(fs.existsSync(marker)).toBe(false);
  });

  test('AC-003-2: a permitted command executes and the hook prints nothing', () => {
    const marker = path.join(root, 'marker');
    const r = codexRun(`touch ${marker}`, work);
    expect(r.hook.status).toBe(0);
    expect(r.hook.stdout).toBe('');
    expect(r.deny).toBeNull();
    expect(fs.existsSync(marker)).toBe(true);
    const ok = codexRun('git push origin HEAD:refs/heads/feature/x', work);
    expect(ok.hook.stdout).toBe('');
    expect(ok.ran.status).toBe(0);
    expect(spawnSync('git', ['-C', remote, 'for-each-ref', 'refs/heads/feature/x'], { encoding: 'utf8' }).stdout).toMatch(/feature\/x/);
  });

  test('argv-array command shape is still denied (never fails open)', () => {
    const r = codexRun('git push origin HEAD:main', work, undefined, HOOK, ['bash', '-lc', 'git push origin HEAD:main']);
    expect(r.deny).not.toBeNull();
  });

  test('an argv-array git push is denied whichever way the word -c appears (git -c k=v push, bash -lc, plain)', () => {
    for (const argv of [
      ['git', '-c', 'core.x=1', 'push', 'origin', 'HEAD:main'],
      ['git', '-C', '.', '-c', 'user.name=x', 'push', 'origin', 'HEAD:main'],
      ['bash', '-lc', 'git push origin HEAD:main'],
      ['/bin/sh', '-c', 'git push origin HEAD:main'],
      ['git', 'push', 'origin', 'HEAD:main'],
    ]) {
      expect(codexRun('git push origin HEAD:main', work, undefined, HOOK, argv).deny).not.toBeNull();
    }
  });

  test('trust-self-accept denies an argv-array command exactly as it denies the string', () => {
    const text = 'node packages/guards/hooks/trust-cli.js accept some-hook';
    const asString = codexRun(text, work);
    const asArray = codexRun(text, work, undefined, HOOK, ['bash', '-lc', text]);
    expect(asString.deny).not.toBeNull();
    expect(asArray.deny).not.toBeNull();
  });

  test('installer wiring: the command written to hooks.json is the one that denies', () => {
    const home = path.join(root, 'codex-home');
    const inst = spawnSync('node', [path.join(__dirname, '..', 'bin', 'install.js'), '--codex-hooks'], { encoding: 'utf8', env: { ...baseEnv(), CODEX_HOME: home } });
    expect(inst.status).toBe(0);
    const doc = JSON.parse(fs.readFileSync(path.join(home, 'hooks.json'), 'utf8'));
    const cmd = doc.hooks.PreToolUse.flatMap((g) => g.hooks).map((h) => h.command).find((c) => c.includes('ensemble-codex-guard'));
    const r = codexRun('git push origin HEAD:main', work, undefined, cmd);
    expect(r.deny).not.toBeNull();
    expect(r.executed).toBe(false);
  });

  test('off-switch ENSEMBLE_GUARDS=0 permits silently', () => {
    const r = codexRun('git push --dry-run origin HEAD:main', work, { ENSEMBLE_GUARDS: '0' });
    expect(r.hook.stdout).toBe('');
  });

  test('fail-closed on internal error for git push, fail-open otherwise', () => {
    const { evaluate } = require(HOOK);
    const boom = { g: { checkSelfAccept() { throw new Error('x'); }, mentionsGitPush: (c) => /push/.test(c), disabled: () => false }, c: { guardInput: () => ({}) } };
    expect(evaluate({ tool_name: 'Bash', tool_input: { command: 'ls' }, cwd: work }, boom)).toBeNull();
    // checkSelfAccept throws before command is captured; use a throw after capture
    const boom2 = { g: { checkSelfAccept: () => null, disabled: () => false, projectDir: () => work, loadConfig: () => ({}), checkBash() { throw new Error('x'); }, mentionsGitPush: (c) => /push/.test(c) }, c: { guardInput: () => ({ cwd: work }) } };
    expect(evaluate({ tool_name: 'Bash', tool_input: { command: 'git push' }, cwd: work }, boom2)).toMatch(/fail closed/);
    expect(evaluate({ tool_name: 'Bash', tool_input: { command: 'ls' }, cwd: work }, boom2)).toBeNull();
  });

  // The command is read before any guard code runs, so a failure early in the pipeline still fails a push closed.
  test('an error before the command was checked (self-accept, input building) still fails a git push closed', () => {
    const { evaluate } = require(HOOK);
    const selfAcceptBoom = { g: { checkSelfAccept() { throw new Error('x'); }, mentionsGitPush: (c) => /push/.test(c), disabled: () => false }, c: { guardInput: () => ({}) } };
    const inputBoom = { g: { checkSelfAccept: () => null, mentionsGitPush: (c) => /push/.test(c), disabled: () => false }, c: { guardInput() { throw new Error('x'); } } };
    for (const deps of [selfAcceptBoom, inputBoom]) {
      expect(evaluate({ tool_name: 'Bash', tool_input: { command: 'git push origin main' }, cwd: work }, deps)).toMatch(/fail closed/);
      expect(evaluate({ tool_name: 'Bash', tool_input: { command: 'ls' }, cwd: work }, deps)).toBeNull();
    }
    // The off switch is still honoured when the engine is there to read it.
    const off = { g: { checkSelfAccept() { throw new Error('x'); }, mentionsGitPush: () => true, disabled: () => true }, c: { guardInput: () => ({}) } };
    expect(evaluate({ tool_name: 'Bash', tool_input: { command: 'git push' }, cwd: work }, off)).toBeNull();
    // An unreadable event has no command to check.
    expect(evaluate(null, selfAcceptBoom)).toBeNull();
  });
});

describe('an argv command that wraps a shell is judged by what the shell runs', () => {
  const { commandText } = require('../bin/ensemble-codex-guard');
  const push = 'git push origin HEAD:main';
  const shapes = {
    'env wrapper': ['env', 'X=1', 'bash', '-c', push],
    'sudo wrapper': ['sudo', 'sh', '-c', push],
    'shell option before -c': ['bash', '--noprofile', '-c', push],
    'script split across argv': ['bash', '-lc', 'git', 'push', 'origin', 'HEAD:main'],
  };
  test.each(Object.entries(shapes))('%s: a push is still seen as a push', (_n, command) => {
    expect(commandText(command)).toMatch(/git\s+push/);
  });
});

describe('commands the hook cannot read as a clean string still fail closed on a push', () => {
  const { commandText } = require('../bin/ensemble-codex-guard');
  test('an argv with a non-string element keeps its text', () => {
    expect(commandText(['git', 'push', 1, null, 'origin', 'main'])).toMatch(/git push/);
  });
  test('stdin that does not parse but mentions a git push is denied', () => {
    const { spawnSync } = require('child_process');
    const r = spawnSync(process.execPath, [require('path').resolve(__dirname, '../bin/ensemble-codex-guard.js')], {
      input: '{"tool_name":"Bash","tool_input":{"command":"git push origin main"', encoding: 'utf8', env: { ...process.env, ENSEMBLE_GUARDS: '' },
    });
    expect(r.stdout).toMatch(/permissionDecision":"deny/);
    const ok = spawnSync(process.execPath, [require('path').resolve(__dirname, '../bin/ensemble-codex-guard.js')], { input: 'not json', encoding: 'utf8' });
    expect(ok.stdout).toBe('');
  });
});
