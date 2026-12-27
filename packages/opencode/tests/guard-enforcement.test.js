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

function makeBridge(bridgeModule, dir) {
  return bridgeModule.createHookBridge({
    config: { hooks: [{ point: 'PreToolUse', matcher: '*', command: `node ${GUARD_HOOK}`, pluginRoot: dir }] },
    pluginDir: dir,
  });
}

/** Minimal OpenCode host: run the command via sh only if the bridge did not cancel. */
async function hostInvoke(bridge, dir, command) {
  const output = { cancel: false };
  // A throw from the before-hook is how OpenCode blocks the call.
  try { await bridge['tool.execute.before']({ tool: 'bash', args: { command }, cwd: dir }, output); } catch { output.cancel = true; }
  if (!output.cancel) spawnSync('sh', ['-c', command], { cwd: dir });
  return output;
}

describe('OpenCode guard enforcement (TRD-003-TEST)', () => {
  let dir;
  beforeEach(() => { dir = makeFixture(); });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

  test('AC-001-1: protected-branch push is cancelled and the command never executes', async () => {
    const bridge = makeBridge(require(BRIDGE_SRC), dir);
    const marker = path.join(dir, 'PUSH_RAN');
    const out = await hostInvoke(bridge, dir, `touch ${marker} && git push origin main`);
    expect(out.cancel).toBe(true);
    expect(fs.existsSync(marker)).toBe(false);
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
    expect(fs.existsSync(marker)).toBe(false);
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
