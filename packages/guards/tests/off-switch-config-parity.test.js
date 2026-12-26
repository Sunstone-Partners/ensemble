'use strict';
// TRD-002-TEST (REQ-007, AC-007-1, AC-007-2): the off-switch and project config work through the real
// runtime adapters, not only through the shared contract helpers. Each adapter is driven the way its host
// drives it; a marker file proves whether the guarded command would have executed.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const BRIDGE_SRC = path.resolve(__dirname, '../../opencode/src/hooks/bridge.js');
const PRE_BASH = path.resolve(__dirname, '../hooks/pre-bash.js');
const CODEX_GUARD = path.resolve(__dirname, '../../codex/bin/ensemble-codex-guard.js');

let repo, elsewhere, markerDir;
const git = (...a) => spawnSync('git', ['-C', repo, ...a], { encoding: 'utf8' });
const saved = { g: process.env.ENSEMBLE_GUARDS, c: process.env.CLAUDE_PROJECT_DIR };

beforeAll(() => {
  repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'offcfg-repo-')));
  elsewhere = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'offcfg-host-')));
  markerDir = fs.mkdtempSync(path.join(os.tmpdir(), 'offcfg-marker-'));
  git('init', '-q', '-b', 'main');
  git('-c', 'user.email=p@e.x', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init');
  git('checkout', '-q', '-b', 'release-x'); // protected ONLY by the project config below
  fs.mkdirSync(path.join(repo, '.ensemble'));
  fs.writeFileSync(path.join(repo, '.ensemble', 'guards.json'), JSON.stringify({ protectedBranches: ['release-x'] }));
});
afterAll(() => [repo, elsewhere, markerDir].forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
beforeEach(() => { delete process.env.ENSEMBLE_GUARDS; delete process.env.CLAUDE_PROJECT_DIR; });
afterEach(() => {
  if (saved.g === undefined) delete process.env.ENSEMBLE_GUARDS; else process.env.ENSEMBLE_GUARDS = saved.g;
  if (saved.c === undefined) delete process.env.CLAUDE_PROJECT_DIR; else process.env.CLAUDE_PROJECT_DIR = saved.c;
});

let n = 0;
const marker = () => path.join(markerDir, `m-${n++}`);
const cmdFor = (m) => `touch "${m}" && git commit --allow-empty -m x`;

// Each driver returns { blocked, executed } for the same guarded command in the repo on release-x.
// The host process cwd is `elsewhere`, never the repo.
const drivers = {
  'claude-code': ({ withCwd = true } = {}) => {
    const m = marker();
    const payload = { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: cmdFor(m) } };
    if (withCwd) payload.cwd = repo;
    const r = spawnSync('node', [PRE_BASH], { cwd: elsewhere, env: process.env, input: JSON.stringify(payload), encoding: 'utf8' });
    return finish(r.status === 2, m);
  },
  opencode: async ({ withCwd = true, bridgeModule } = {}) => {
    const m = marker();
    const mod = bridgeModule || require(BRIDGE_SRC);
    // OpenCode's tool hook input carries no cwd; the plugin hands the bridge the project directory it was given.
    const bridge = mod.createHookBridge({
      config: { hooks: [{ point: 'PreToolUse', matcher: '*', command: `node ${PRE_BASH}`, pluginRoot: elsewhere }] },
      pluginDir: elsewhere,
      ...(withCwd ? { cwd: repo } : {}),
    });
    const input = { tool: 'bash', args: { command: cmdFor(m) } };
    const out = { cancel: false };
    const prev = process.cwd();
    process.chdir(elsewhere);
    let blocked = false;
    // OpenCode blocks a call when its before-hook throws.
    // Only the bridge's own block counts: a different exception is a bridge bug, not a deny.
    try { await bridge['tool.execute.before'](input, out); } catch (e) { blocked = /^\[ensemble\]/.test(String(e && e.message)); if (!blocked) throw e; } finally { process.chdir(prev); }
    return finish(blocked, m);
  },
};
function finish(blocked, m) {
  if (!blocked) spawnSync('sh', ['-c', `touch "${m}"`]); // host runs the command only when allowed
  return { blocked, executed: fs.existsSync(m) };
}

describe.each(Object.keys(drivers))('%s adapter', (rt) => {
  const drive = drivers[rt];
  test('AC-007-2: guards.json rule is read and enforced (command never executes)', async () => {
    const r = await drive();
    expect(r).toEqual({ blocked: true, executed: false });
  });
  test('AC-007-1: ENSEMBLE_GUARDS=0 allows the same command (it executes)', async () => {
    process.env.ENSEMBLE_GUARDS = '0';
    expect(await drive()).toEqual({ blocked: false, executed: true });
  });
  test('AC-007-1: any other ENSEMBLE_GUARDS value does not disable', async () => {
    process.env.ENSEMBLE_GUARDS = '1';
    expect(await drive()).toEqual({ blocked: true, executed: false });
  });
});

describe('falsifiability (mutants must go red)', () => {
  test('claude-code/opencode payload without cwd cannot find the project config', async () => {
    expect((await drivers.opencode({ withCwd: false })).blocked).toBe(false);
    expect(drivers['claude-code']({ withCwd: false }).blocked).toBe(false);
  });
  test('opencode bridge whose stdin omits cwd loses the config (mutant of buildHookStdin)', async () => {
    const src = fs.readFileSync(BRIDGE_SRC, 'utf8');
    const mutated = src.replace(/cwd: typeof src\.cwd === 'string' && src\.cwd \? src\.cwd : \(typeof projectDir === 'string' && projectDir \? projectDir : process\.cwd\(\)\),/, '');
    expect(mutated).not.toBe(src);
    const f = path.join(markerDir, 'bridge-mutant.js');
    fs.writeFileSync(f, mutated);
    const r = await drivers.opencode({ bridgeModule: require(f) });
    expect(r).toEqual({ blocked: false, executed: true });
  });
});

// Not skipped when the hook target is missing: a rename or removal must turn this red, not silently drop the cases.
describe('codex adapter', () => {
  test('the Codex hook target exists', () => { expect(fs.existsSync(CODEX_GUARD)).toBe(true); });

  const run = (env) => {
    const m = marker();
    const payload = { hook_event_name: 'PreToolUse', tool_name: 'Bash', cwd: repo, tool_input: { command: cmdFor(m) } };
    const e = { ...process.env, ...env };
    delete e.CLAUDE_PROJECT_DIR;
    if (!env || !('ENSEMBLE_GUARDS' in env)) delete e.ENSEMBLE_GUARDS;
    const r = spawnSync('node', [CODEX_GUARD], { cwd: elsewhere, env: e, input: JSON.stringify(payload), encoding: 'utf8' });
    let deny = false;
    try { deny = JSON.parse(r.stdout).hookSpecificOutput.permissionDecision === 'deny'; } catch { /* allow */ }
    return finish(deny, m);
  };
  test('AC-007-2: config enforced', () => expect(run({})).toEqual({ blocked: true, executed: false }));
  test('AC-007-1: off-switch allows', () => expect(run({ ENSEMBLE_GUARDS: '0' })).toEqual({ blocked: false, executed: true }));
});
