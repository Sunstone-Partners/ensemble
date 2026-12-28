/**
 * TRD-003-TEST: prove OpenCode guard enforcement is real and falsifiable.
 * Drives the bridge against a real guarded fixture repo; a minimal host runs the
 * command only when the bridge did not cancel it, and a marker file proves whether
 * the command actually executed. A mutant bridge (buildHookStdin writes nothing)
 * must go red.
 *
 * Covers PRD AC-001-1, AC-001-2.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const BRIDGE_SRC = path.resolve(__dirname, '../src/hooks/bridge.js');
const GUARD_HOOK = path.resolve(__dirname, '../../guards/hooks/pre-bash.js');

function makeFixture() {
  // Scratch lives under $HOME, never /tmp (repo policy).
  const dir = fs.mkdtempSync(path.join(os.homedir(), '.omp-guard-enf-'));
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
  return dir;
}

function makeBridge(bridgeModule, dir, command = `node ${GUARD_HOOK}`) {
  return bridgeModule.createHookBridge({
    config: { hooks: [{ point: 'PreToolUse', matcher: '*', command, pluginRoot: dir }] },
    pluginDir: dir,
  });
}

/** Minimal OpenCode host: run the command via sh only if the bridge did not cancel. */
async function hostInvoke(bridge, dir, command) {
  const output = { cancel: false };
  // A throw from the before-hook is how OpenCode blocks the call.
  // The thrown message says WHY: the guard's own deny names its rule; a guard that crashed or could not start fails closed
  // with a 'guard error' message. A test that only sees `cancel` cannot tell the two apart.
  try { await bridge['tool.execute.before']({ tool: 'bash', args: { command }, cwd: dir }, output); } catch (e) { output.cancel = true; output.reason = String(e && e.message); }
  if (!output.cancel) spawnSync('sh', ['-c', command], { cwd: dir });
  return output;
}

describe('OpenCode guard enforcement (TRD-003-TEST)', () => {
  let dir;
  let savedGuards;
  // A developer's own ENSEMBLE_GUARDS=0 would switch the guards off and turn these deny tests green for the wrong reason.
  beforeEach(() => { savedGuards = process.env.ENSEMBLE_GUARDS; delete process.env.ENSEMBLE_GUARDS; dir = makeFixture(); });
  afterEach(() => { if (savedGuards === undefined) delete process.env.ENSEMBLE_GUARDS; else process.env.ENSEMBLE_GUARDS = savedGuards; });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

  test('AC-001-1: protected-branch push is cancelled and the command never executes', async () => {
    const bridge = makeBridge(require(BRIDGE_SRC), dir);
    const marker = path.join(dir, 'PUSH_RAN');
    const out = await hostInvoke(bridge, dir, `touch ${marker} && git push origin main`);
    expect(out.cancel).toBe(true);
    expect(out.reason).toMatch(/\[protected-branch\]/); // the guard denied it
    expect(out.reason).not.toMatch(/guard error/); // it did not merely crash
    expect(fs.existsSync(marker)).toBe(false);
  });

  test('a guard that cannot start fails a push closed, and the test can tell that from a deny', async () => {
    const bridge = makeBridge(require(BRIDGE_SRC), dir, `node ${path.join(dir, 'no-such-guard.js')}`);
    const marker = path.join(dir, 'PUSH_RAN3');
    const out = await hostInvoke(bridge, dir, `touch ${marker} && git push origin main`);
    expect(out.cancel).toBe(true);
    expect(out.reason).toMatch(/guard error on a git push/);
    expect(out.reason).not.toMatch(/\[protected-branch\]/);
    expect(fs.existsSync(marker)).toBe(false);
    // ...and an ordinary command is allowed when the guard crashes (REQ-006)
    const ok = await hostInvoke(bridge, dir, 'ls');
    expect(ok.cancel).toBe(false);
  });

  describe('a guard that fails does not let a trust-store write, or a commit, through (REQ-006 fail-closed set)', () => {
    const trustStore = path.join(os.homedir(), '.ensemble', 'trusted-' + 'hooks.json');
    const bridgeWith = (executor) => require(BRIDGE_SRC).createHookBridge({
      config: { hooks: [{ point: 'PreToolUse', matcher: '*', command: 'guard', pluginRoot: dir }] },
      pluginDir: dir,
      executor,
    });
    const before = async (bridge, tool, args) => {
      try { return { cancel: false, ...(await bridge['tool.execute.before']({ tool, args, cwd: dir }, {})) }; } catch (e) { return { cancel: true, reason: String(e && e.message) }; }
    };
    const patchText = `*** Begin Patch\n*** Update File: ${trustStore}\n@@\n-a\n+b\n*** End Patch`;
    const writes = [
      ['write', { filePath: trustStore, content: '{}' }],
      ['edit', { filePath: trustStore, oldString: 'a', newString: 'b' }],
      ['apply_patch', { patchText }],
      ['patch', { patchText }],
      ['bash', { command: `echo '{}' > ${trustStore}` }],
    ];
    const failures = {
      crash: async () => ({ exitCode: 1, stdout: '', stderr: 'TypeError: boom' }),
      timeout: async () => ({ exitCode: 143, stdout: '', stderr: 'spawnSync /bin/sh ETIMEDOUT' }),
      'spawn failure (thrown)': async () => { throw new Error('spawn E2BIG'); },
    };
    for (const [kind, executor] of Object.entries(failures)) {
      test.each(writes)(`a ${kind} blocks a trust-store write through %s`, async (tool, args) => {
        const out = await before(bridgeWith(executor), tool, args);
        expect(out.cancel || out.blocked).toBe(true);
        expect(out.reason).toMatch(/guard error on a trust-store write/);
      });
      test(`a ${kind} blocks git commit and git push, and still allows an ordinary file edit and command`, async () => {
        const b = bridgeWith(executor);
        expect((await before(b, 'bash', { command: 'git commit -m x' })).reason).toMatch(/guard error on a git commit/);
        expect((await before(b, 'bash', { command: 'git push origin feature' })).reason).toMatch(/guard error on a git push/);
        expect((await before(b, 'write', { filePath: path.join(dir, 'a.txt'), content: 'x' })).cancel).toBe(false);
        expect((await before(b, 'bash', { command: 'ls' })).cancel).toBe(false);
      });
    }

    test('an oversized payload cannot fail the guard open: the real guard still denies a trust-store write', async () => {
      // TOOL_INPUT used to carry the arguments in the environment; a few MB of content made the spawn fail with E2BIG
      // and the failure allowed the write. The payload now goes to stdin only.
      const bridge = makeBridge(require(BRIDGE_SRC), dir);
      const huge = 'x'.repeat(6 * 1024 * 1024);
      const out = await before(bridge, 'write', { filePath: trustStore, content: huge });
      expect(out.cancel).toBe(true);
      expect(out.reason).toMatch(/\[trust-self-accept\]/);
      expect(out.reason).not.toMatch(/guard error/);
      const ok = await before(bridge, 'write', { filePath: path.join(dir, 'big.txt'), content: huge });
      expect(ok.cancel).toBe(false);
    });

    test('ENSEMBLE_GUARDS=0 still lifts the git fail-closed, and never reaches the trust-store rule', async () => {
      const prev = process.env.ENSEMBLE_GUARDS;
      process.env.ENSEMBLE_GUARDS = '0';
      try {
        const b = bridgeWith(failures.crash);
        expect((await before(b, 'bash', { command: 'git commit -m x' })).cancel).toBe(false);
        expect((await before(b, 'write', { filePath: trustStore, content: '{}' })).reason).toMatch(/trust-store write/);
      } finally {
        if (prev === undefined) delete process.env.ENSEMBLE_GUARDS; else process.env.ENSEMBLE_GUARDS = prev;
      }
    });
  });

  test('the shipped guards matcher reaches OpenCode\'s lower-case tool name: a push through it is blocked', async () => {
    // hooks.json matches `Bash|Write|Edit|MultiEdit`; OpenCode calls its shell tool `bash`.
    const shipped = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../guards/hooks/hooks.json'), 'utf8'));
    const matcher = shipped.hooks.PreToolUse[0].matcher;
    expect(matcher).toBe('Bash|Write|Edit|MultiEdit');
    const bridge = require(BRIDGE_SRC).createHookBridge({
      config: { hooks: [{ point: 'PreToolUse', matcher, command: `node ${GUARD_HOOK}`, pluginRoot: dir }] },
      pluginDir: dir,
    });
    const marker = path.join(dir, 'PUSH_RAN2');
    const out = await hostInvoke(bridge, dir, `touch ${marker} && git push origin main`);
    expect(out.cancel).toBe(true);
    expect(out.reason).toMatch(/\[protected-branch\]/);
    expect(out.reason).not.toMatch(/guard error/);
    expect(fs.existsSync(marker)).toBe(false);
  });

  test('an apply_patch edit of the trust store is denied by the shipped matcher; an ordinary patch is allowed', async () => {
    const shipped = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../guards/hooks/hooks.json'), 'utf8'));
    const bridge = makeBridge(require(BRIDGE_SRC), dir);
    const shippedBridge = require(BRIDGE_SRC).createHookBridge({
      config: { hooks: [{ point: 'PreToolUse', matcher: shipped.hooks.PreToolUse[0].matcher, command: `node ${GUARD_HOOK}`, pluginRoot: dir }] },
      pluginDir: dir,
    });
    const trustStore = path.join(os.homedir(), '.ensemble', 'trusted-' + 'hooks.json');
    const patch = (file) => `*** Begin Patch\n*** Update File: ${file}\n@@\n-a\n+b\n*** End Patch`;
    const run = async (b, patchText) => {
      const output = { cancel: false };
      try { await b['tool.execute.before']({ tool: 'apply_patch', args: { patchText }, cwd: dir }, output); } catch (e) { output.cancel = true; output.reason = String(e && e.message); }
      return output;
    };
    for (const b of [bridge, shippedBridge]) {
      const denied = await run(b, patch(trustStore));
      expect(denied.cancel).toBe(true);
      expect(denied.reason).toMatch(/\[trust-self-accept\]/);
      // a trust-store file among several is still found
      const several = await run(b, `*** Begin Patch\n*** Add File: ${path.join(dir, 'x.txt')}\n+x\n*** Update File: ${trustStore}\n@@\n-a\n+b\n*** End Patch`);
      expect(several.cancel).toBe(true);
      expect((await run(b, patch(path.join(dir, 'ok.txt')))).cancel).toBe(false);
    }
  });

  test("a shell call whose workdir is a protected-branch repository is judged in that repository, not the project folder", async () => {
    // The project folder is on a feature branch (a commit there is allowed); the workdir repository is on main (a commit there is denied).
    execFileSync('git', ['-C', dir, 'checkout', '-q', '-b', 'feature-x']);
    const other = makeFixture();
    try {
      const bridge = makeBridge(require(BRIDGE_SRC), dir);
      const run = async (args) => {
        const output = { cancel: false };
        try { await bridge['tool.execute.before']({ tool: 'bash', args, cwd: dir }, output); } catch { output.cancel = true; }
        return output.cancel;
      };
      const commit = 'git -c user.email=t@e.x -c user.name=t commit -q --allow-empty -m x';
      expect(await run({ command: commit })).toBe(false); // project folder: feature branch, allowed
      expect(await run({ command: commit, workdir: other })).toBe(true); // absolute workdir: main, denied
      const rel = path.relative(dir, other);
      expect(await run({ command: commit, workdir: rel })).toBe(true); // relative workdir resolves against the project folder
    } finally {
      fs.rmSync(other, { recursive: true, force: true });
    }
  });

  test('AC-001-2: permitted command is allowed and the command executes', async () => {
    const bridge = makeBridge(require(BRIDGE_SRC), dir);
    const marker = path.join(dir, 'LS_RAN');
    const log = jest.spyOn(console, 'log').mockImplementation(() => {});
    const err = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const out = await hostInvoke(bridge, dir, `touch ${marker}; ls -la`);
      expect(out.cancel).toBe(false);
      expect(fs.existsSync(marker)).toBe(true);
      expect(log).not.toHaveBeenCalled();
      expect(err).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
      err.mockRestore();
    }
  });

  test('mutant: buildHookStdin writing nothing makes the protected push run (probe goes red)', async () => {
    const src = fs.readFileSync(BRIDGE_SRC, 'utf8');
    const mutated = src.replace('return JSON.stringify(payload);', "return '';");
    expect(mutated).not.toBe(src); // the mutation must actually apply
    const mutantPath = path.join(dir, 'bridge-mutant.js');
    fs.writeFileSync(mutantPath, mutated);
    const bridge = makeBridge(require(mutantPath), dir);
    const marker = path.join(dir, 'PUSH_RAN');
    const out = await hostInvoke(bridge, dir, `touch ${marker} && git push origin main`);
    // Fail-open defect: the guard sees no stdin, so nothing is cancelled and the marker appears.
    expect(out.cancel).toBe(false);
    expect(fs.existsSync(marker)).toBe(true);
  });
});
