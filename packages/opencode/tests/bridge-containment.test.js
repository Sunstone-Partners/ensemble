'use strict';
/**
 * TRD-007 (REQ-006, AC-006-1..3): the OpenCode bridge contains every internal error itself and returns an
 * explicit verdict. An internal error on an ordinary command allows; on a command mentioning `git push` it
 * blocks (fail closed). No exception escapes tool.execute.before.
 */
const { createHookBridge } = require('../src/hooks/bridge');

const config = { hooks: [{ point: 'PreToolUse', matcher: '*', command: 'guard', pluginRoot: '/p' }] };
const crash = async () => { throw new Error('guard crashed'); };
const run = async (bridge, tool, args) => {
  const output = {};
  await bridge['tool.execute.before']({ tool, args }, output);
  return output;
};

describe('bridge containment (REQ-006)', () => {
  const bridge = createHookBridge({ config, pluginDir: '/p', executor: crash });

  test('AC-006-1: crash on an ordinary command allows (no cancel, no throw)', async () => {
    expect(await run(bridge, 'bash', { command: 'ls -la' })).toEqual({});
  });

  test('AC-006-2: crash on a command mentioning git push blocks', async () => {
    expect((await run(bridge, 'bash', { command: 'git push origin main' })).cancel).toBe(true);
    expect((await run(bridge, 'bash', { command: 'echo hi && git -C . push' })).cancel).toBe(true);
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
    await bridge['tool.execute.before'](input, out);
    expect(out.cancel).toBe(true);
  });

  test('tool.execute.after never throws on a crashing executor', async () => {
    const b = createHookBridge({ config: { hooks: [{ point: 'PostToolUse', matcher: '*', command: 'x', pluginRoot: '/p' }] }, pluginDir: '/p', executor: crash });
    await expect(b['tool.execute.after']({ tool: 'bash', args: {} }, {})).resolves.toBeUndefined();
  });
});
