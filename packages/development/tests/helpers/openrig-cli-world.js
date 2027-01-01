'use strict';

/**
 * A world for tests that run the OpenRig adapter the way the toolchain does: the real `node openrig-scope.js <verb>` as a child
 * process over the file-backed fake rig (tests/fixtures/openrig-scope/fake-rig.js), and the toolchain runner (`runCapability`)
 * over that same process, with its output validation on. Setup (creating slices, writing hand-edited state) is done in-process
 * over the same state file, so a test that needs a hundred slices does not spawn a hundred processes to get them.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const yaml = require('js-yaml');
const { fakeRig } = require('./openrig-fake-rig');
const { runCapability } = require('../../lib/toolchain/runner');
const resolver = require('../../lib/toolchain/work-graph-resolve');

const ADAPTER_DIR = path.resolve(__dirname, '..', '..', 'skills', 'adapter-tracker-openrig');
const SCRIPT = path.join(ADAPTER_DIR, 'openrig-scope.js');
const FAKE_RIG = path.join(__dirname, '..', 'fixtures', 'openrig-scope', 'fake-rig.js');
const SCOPE = require(SCRIPT);
const manifest = yaml.load(fs.readFileSync(path.join(ADAPTER_DIR, 'adapter.yaml'), 'utf8'));

/** The fake rig run in this process over the state file the child processes share. */
function sharedExec(root) {
  const stateFile = path.join(root, 'state.json');
  return (_bin, argv) => {
    const state = fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, 'utf8')) : { slices: [], next: {} };
    const out = fakeRig(root, state)('rig', argv);
    fs.writeFileSync(stateFile, JSON.stringify(state));
    return out;
  };
}

function cliWorld(extraEnv = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openrig-world-'));
  const env = {
    PATH: process.env.PATH,
    HOME: root,
    OPENRIG_WORK_ROOT: root,
    ENSEMBLE_OPENRIG_BIN: FAKE_RIG,
    ENSEMBLE_OPENRIG_MISSION: 'trd-a',
    ...extraEnv,
  };
  // The world names a mission, so the world owns it: create it up front rather than letting the first verb that
  // needs it discover it is missing (a `slice create` into a mission that does not exist fails).
  const backend = SCOPE.makeBackend({ ...env }, sharedExec(root));
  const missionsDir = path.join(root, 'missions');
  fs.mkdirSync(path.join(missionsDir, env.ENSEMBLE_OPENRIG_MISSION, 'slices'), { recursive: true });
  fs.writeFileSync(
    path.join(missionsDir, env.ENSEMBLE_OPENRIG_MISSION, 'mission.json'),
    JSON.stringify({ n: 0 })
  );
  const sliceDir = (id) => JSON.parse(fs.readFileSync(path.join(root, 'state.json'), 'utf8')).slices.find((s) => s.id === id).path;
  /** `node openrig-scope.js <verb> --flag value ...`: exit status, stdout, stderr and the parsed document. */
  const cli = (verb, flags = {}, over = {}) => {
    const argv = [SCRIPT, verb];
    for (const [k, v] of Object.entries(flags)) argv.push(`--${k}`, String(v));
    const r = spawnSync(process.execPath, argv, { env: { ...env, ...over }, encoding: 'utf8', timeout: 60000 });
    let json = null;
    try {
      json = JSON.parse(r.stdout);
    } catch {
      /* a failing verb prints nothing on stdout */
    }
    return { status: r.status, stdout: r.stdout, stderr: r.stderr.trim(), json };
  };
  /** The toolchain runner over this world: it validates what the adapter returns against the normalized schemas. */
  const viaRunner = (capability, args = {}) => {
    const saved = { ...process.env };
    Object.assign(process.env, env);
    return runCapability(manifest, capability, args, { source: 'test', adapterDir: ADAPTER_DIR, execFileOptions: { cwd: root } }).finally(() => {
      process.env = saved;
    });
  };
  /** The work-graph resolver over this world: how `work-graph.plan` and `graph-health` (in-process modules) are dispatched. */
  const viaResolver = (capability, args = {}) => {
    const saved = { ...process.env };
    Object.assign(process.env, env);
    const resolved = { value: 'openrig', source: 'project', autoVia: null, origin: 'installed', dir: ADAPTER_DIR, manifest };
    return resolver.dispatchWorkGraphCapability(resolved, capability, args, { source: 'project', cwd: root }).finally(() => {
      process.env = saved;
    });
  };
  const create = (title, description) => backend.create(title, description).id;
  /** Hand-edited adapter state: the slice's tracker.json, written whole. */
  const writeSidecar = (id, doc) => fs.writeFileSync(path.join(sliceDir(id), 'tracker.json'), `${JSON.stringify(doc)}\n`);
  /** Hand-edited frontmatter in SPEC.md (what a person or `rig scope` writes): each key replaced, or added before the closing `---`. */
  const writeFrontmatter = (id, doc) => {
    const file = path.join(sliceDir(id), 'SPEC.md');
    let text = fs.readFileSync(file, 'utf8');
    for (const [key, value] of Object.entries(doc)) {
      text = text.replace(new RegExp(`^${key}:.*\\n`, 'm'), '');
      text = text.replace(/^(---\n[\s\S]*?)\n---/, (_, head) => `${head}\n${key}: ${JSON.stringify(value)}\n---`);
    }
    fs.writeFileSync(file, text);
  };
  return { root, env, cli, viaRunner, viaResolver, create, sliceDir, writeSidecar, writeFrontmatter, backend };
}

module.exports = { cliWorld, ADAPTER_DIR, SCRIPT, SCOPE, manifest };
