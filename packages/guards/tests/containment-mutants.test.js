'use strict';
// TRD-007-TEST (REQ-006, AC-006-1..3): falsifiability of the containment proof. A crashing guard is injected behind
// each adapter (Claude Code hook, Codex hook target, OpenCode bridge; Pi: packages/pi-extension/tests/
// guard-containment-mutants.test.ts). The battery must pass on the real adapter and go RED on every mutant that
// removes containment. Mutants are in-memory edits of the real source, compiled under the real file path.
const fs = require('fs');
const path = require('path');
const Module = require('module');
const { spawnSync } = require('child_process');

const PRELOAD = path.join(__dirname, 'helpers', 'crash-guard-preload.js');
const PRE_BASH = path.resolve(__dirname, '../hooks/pre-bash.js');
const CODEX = path.resolve(__dirname, '../../codex/bin/ensemble-codex-guard.js');
const BRIDGE = path.resolve(__dirname, '../../opencode/src/hooks/bridge.js');
const repo = path.resolve(__dirname, '../../..');

// Runs (possibly mutated) adapter source as the main script, under its real path so relative requires resolve.
const RUNNER = `
const Module = require('module'); const path = require('path');
const file = process.env.MUT_FILE; const src = process.env.MUT_SRC;
const m = new Module(file, null); m.filename = file; m.paths = Module._nodeModulePaths(path.dirname(file));
process.argv[1] = file; require.main = m; process.mainModule = m;
m._compile(src, file);`;

function spawnAdapter(file, src, command) {
  const event = JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd: repo });
  const env = { ...process.env, MUT_FILE: file, MUT_SRC: src };
  delete env.ENSEMBLE_GUARDS;
  return spawnSync('node', ['-r', PRELOAD, '-e', RUNNER], { input: event, encoding: 'utf8', env });
}
const escaped = (r) => r.status !== 0 && r.status !== 2 || /injected guard crash|\n\s+at .*\.js:\d+/.test(r.stderr);

// Each battery returns the list of violated claims (empty = containment holds).
function claudeBattery(src) {
  const v = [];
  const ok = spawnAdapter(PRE_BASH, src, 'ls -la');
  if (ok.status !== 0 || escaped(ok)) v.push('AC-006-1/3: ordinary command must be allowed with no escape');
  const push = spawnAdapter(PRE_BASH, src, 'git push origin main');
  if (push.status !== 2 || !/fail closed/.test(push.stderr) || escaped(push)) v.push('AC-006-2: git push must fail closed');
  return v;
}
function codexBattery(src) {
  const v = [];
  const ok = spawnAdapter(CODEX, src, 'ls -la');
  if (ok.status !== 0 || ok.stdout !== '' || escaped(ok)) v.push('AC-006-1/3: ordinary command must be allowed silently with no escape');
  const push = spawnAdapter(CODEX, src, 'git push origin main');
  let deny = null;
  try { deny = JSON.parse(push.stdout).hookSpecificOutput.permissionDecision; } catch { /* none */ }
  if (push.status !== 0 || deny !== 'deny' || escaped(push)) v.push('AC-006-2: git push must fail closed with deny JSON');
  return v;
}
async function bridgeBattery(src) {
  const v = [];
  const m = new Module(BRIDGE, null);
  m.filename = BRIDGE;
  m.paths = Module._nodeModulePaths(path.dirname(BRIDGE));
  m._compile(src, BRIDGE);
  const config = { hooks: [{ point: 'PreToolUse', matcher: '*', command: 'guard', pluginRoot: '/p' }] };
  const bridge = m.exports.createHookBridge({ config, pluginDir: '/p', executor: async () => { throw new Error('guard crashed'); } });
  const call = async (command) => {
    const out = {};
    try { await bridge['tool.execute.before']({ tool: 'bash', args: { command } }, out); } catch { return { threw: true, out }; }
    return { threw: false, out };
  };
  const ok = await call('ls -la');
  if (ok.threw || ok.out.cancel) v.push('AC-006-1/3: ordinary command must be allowed with no escape');
  const push = await call('git push origin main');
  if (push.threw || push.out.cancel !== true) v.push('AC-006-2: git push must fail closed');
  const hostile = {};
  let threw = false;
  try { await bridge['tool.execute.before']({ get tool() { throw new Error('getter'); }, args: {} }, hostile); } catch { threw = true; }
  if (threw) v.push('AC-006-3: hostile input must not escape');
  return v;
}

const read = (f) => fs.readFileSync(f, 'utf8');
const sub = (src, from, to) => { if (!src.includes(from)) throw new Error('mutation anchor missing: ' + from); return src.replace(from, to); };

const CLAUDE_MUTANTS = [
  ['catch removed: exception escapes (try/finally)', (s) => sub(s, '} catch {\n  if (g', '} finally {\n  if (g'), /ordinary command|fail closed/],
  ['git push no longer fails closed', (s) => sub(s, "if (g && !g.disabled() && typeof command === 'string' && g.mentionsGitPush(command)) {", 'if (false) {'), /git push must fail closed/],
  ['every internal error blocks', (s) => sub(s, "typeof command === 'string' && g.mentionsGitPush(command)) {", "true) {"), /ordinary command/],
];
const CODEX_MUTANTS = [
  ['catch rethrows: exception escapes', (s) => sub(s, '} catch {\n    if (!command) return null;', '} catch (e) {\n    throw e;\n    if (!command) return null;'), /ordinary command|fail closed/],
  ['git push no longer fails closed', (s) => sub(s, 'return push ? FAIL_CLOSED : null;', 'return null;'), /git push must fail closed/],
  ['every internal error denies', (s) => sub(s, 'return push ? FAIL_CLOSED : null;', 'return FAIL_CLOSED;'), /ordinary command/],
];
const BRIDGE_MUTANTS = [
  ['outer containment rethrows', (s) => sub(s, '} catch (_err) {\n        // Containment (REQ-006)', '} catch (_err) {\n        throw _err;\n        // Containment (REQ-006)'), /hostile input|ordinary command|fail closed/],
  ['executor error on git push no longer cancels', (s) => sub(s, 'if (failsClosed(input)) {\n            output.cancel = true;\n            return;', 'if (false) {\n            output.cancel = true;\n            return;'), /git push must fail closed/],
  ['executor error always cancels', (s) => sub(s, 'if (failsClosed(input)) {\n            output.cancel = true;\n            return;', 'if (true) {\n            output.cancel = true;\n            return;'), /ordinary command/],
];

describe.each([
  ['Claude Code hook', PRE_BASH, claudeBattery, CLAUDE_MUTANTS],
  ['Codex hook target', CODEX, codexBattery, CODEX_MUTANTS],
  ['OpenCode bridge', BRIDGE, bridgeBattery, BRIDGE_MUTANTS],
])('%s containment is falsifiable', (_name, file, battery, mutants) => {
  const SRC = read(file);
  test('the real adapter holds containment', async () => {
    expect(await battery(SRC)).toEqual([]);
  });
  test.each(mutants)('mutant "%s" turns the battery red', async (_n, mutate, expected) => {
    const mutated = mutate(SRC);
    expect(mutated).not.toBe(SRC);
    const violations = await battery(mutated);
    expect(violations.length).toBeGreaterThan(0);
    expect(violations.join('\n')).toMatch(expected);
  });
});
