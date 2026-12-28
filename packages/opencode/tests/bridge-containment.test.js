'use strict';
/**
 * TRD-007 (REQ-006, AC-006-1..3): the OpenCode bridge contains every internal error itself and returns an
 * explicit verdict. An internal error on an ordinary command allows; on a command mentioning `git push` it
 * blocks (fail closed). The only throw out of tool.execute.before is the deliberate block (that is how OpenCode
 * cancels a call); an internal error never escapes as anything else.
 */
const { createHookBridge } = require('../src/hooks/bridge');

const config = { hooks: [{ point: 'PreToolUse', matcher: '*', command: 'guard', pluginRoot: '/p' }] };
const crash = async () => { throw new Error('guard crashed'); };
// Runs the hook the way a host does: a throw is the block. Returns what the host would see.
const run = async (bridge, tool, args) => {
  const output = {};
  let blocked = false;
  try { await bridge['tool.execute.before']({ tool, args }, output); } catch (e) { blocked = /^\[ensemble\]/.test(e.message); }
  return { ...output, blocked };
};

describe('bridge containment (REQ-006)', () => {
  const bridge = createHookBridge({ config, pluginDir: '/p', executor: crash });

  test('AC-006-1: crash on an ordinary command allows (no cancel, no throw)', async () => {
    expect(await run(bridge, 'bash', { command: 'ls -la' })).toEqual({ blocked: false });
  });

  test('AC-006-2: crash on a command mentioning git push blocks', async () => {
    for (const command of ['git push origin main', 'echo hi && git -C . push']) {
      const r = await run(bridge, 'bash', { command });
      expect(r.blocked).toBe(true);
      expect(r.cancel).toBe(true);
    }
  });

  test('AC-006-3: failures outside the executor (hostile input) never escape', async () => {
    const hostile = { get tool() { throw new Error('getter'); }, args: {} };
    await expect(bridge['tool.execute.before'](hostile, {})).resolves.toBeUndefined();
    const hostileArgs = { tool: 'bash', get args() { throw new Error('getter'); } };
    const out = {};
    await expect(bridge['tool.execute.before'](hostileArgs, out)).resolves.toBeUndefined();
    expect(out).toEqual({});
    await expect(bridge['tool.execute.before'](null, {})).resolves.toBeUndefined();
  });

  test('a throwing getter on a git push command still blocks', async () => {
    const input = { tool: 'bash', args: { command: 'git push' }, get cwd() { throw new Error('getter'); } };
    const out = {};
    await expect(bridge['tool.execute.before'](input, out)).rejects.toThrow(/^\[ensemble\]/);
    expect(out.cancel).toBe(true);
  });

  test('the command is read from output.args, where OpenCode puts the tool arguments', async () => {
    const out = { args: { command: 'git push origin main' } };
    await expect(bridge['tool.execute.before']({ tool: 'bash' }, out)).rejects.toThrow(/^\[ensemble\]/);
    const ok = { args: { command: 'ls' } };
    await expect(bridge['tool.execute.before']({ tool: 'bash' }, ok)).resolves.toBeUndefined();
  });

  test('a guard that exits 1 (an error, not a deny) allows an ordinary command and blocks a git push', async () => {
    const b = createHookBridge({ config, pluginDir: '/p', executor: async () => ({ exitCode: 1, stdout: '', stderr: 'boom' }) });
    expect(await run(b, 'bash', { command: 'ls -la' })).toEqual({ blocked: false });
    expect((await run(b, 'bash', { command: 'git push origin main' })).blocked).toBe(true);
  });

  test('a guard that exits 2 denies, with its stderr as the reason', async () => {
    const b = createHookBridge({ config, pluginDir: '/p', executor: async () => ({ exitCode: 2, stdout: '', stderr: 'no pushing to main' }) });
    await expect(b['tool.execute.before']({ tool: 'bash', args: { command: 'ls' } }, {})).rejects.toThrow('no pushing to main');
  });

  test('tool.execute.after never throws on a crashing executor', async () => {
    const b = createHookBridge({ config: { hooks: [{ point: 'PostToolUse', matcher: '*', command: 'x', pluginRoot: '/p' }] }, pluginDir: '/p', executor: crash });
    await expect(b['tool.execute.after']({ tool: 'bash', args: {} }, {})).resolves.toBeUndefined();
  });
});
