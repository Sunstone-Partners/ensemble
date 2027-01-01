'use strict';

// Shared by tests/openrig-adapter-postconditions-*.test.js: a world of slices served by the file-backed fake rig, driven only
// through `node openrig-scope.js <verb>` child processes, and the table of states a slice can start in (see those files).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ADAPTER_DIR = path.resolve(__dirname, '..', '..', 'skills', 'adapter-tracker-openrig');
const SCRIPT = path.join(ADAPTER_DIR, 'openrig-scope.js');
const FAKE_RIG = path.join(__dirname, '..', 'fixtures', 'openrig-scope', 'fake-rig.js');
const { EXIT_CODES: EXIT } = require(SCRIPT);

function world() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openrig-post-'));
  const env = { PATH: process.env.PATH, HOME: root, OPENRIG_WORK_ROOT: root, ENSEMBLE_OPENRIG_BIN: FAKE_RIG, ENSEMBLE_OPENRIG_MISSION: 'trd-a' };
  // The mission must exist before a slice can be created in it; `create` only makes one for an epic.
  fs.mkdirSync(path.join(root, 'missions', 'trd-a', 'slices'), { recursive: true });
  fs.writeFileSync(path.join(root, 'missions', 'trd-a', 'mission.json'), JSON.stringify({ n: 0 }));
  const cli = (verb, flags = {}) => {
    const argv = [SCRIPT, verb];
    for (const [k, v] of Object.entries(flags)) argv.push(`--${k}`, String(v));
    const r = spawnSync(process.execPath, argv, { env, encoding: 'utf8', timeout: 60000 });
    let json = null;
    try {
      json = JSON.parse(r.stdout);
    } catch {
      /* a failing verb prints nothing on stdout */
    }
    return { status: r.status, stderr: r.stderr.trim(), json };
  };
  // The fake rig keeps its state as files under `<root>/missions/<mission>/slices/<NN-slug>/`, so a slice is
  // located by reading the id out of each slice's SPEC.md frontmatter.
  const missionsDir = path.join(root, 'missions');
  const allSliceDirs = () => {
    if (!fs.existsSync(missionsDir)) return [];
    const out = [];
    for (const mission of fs.readdirSync(missionsDir)) {
      for (const place of ['slices', path.join('slices', 'closed')]) {
        const base = path.join(missionsDir, mission, place);
        if (!fs.existsSync(base)) continue;
        for (const name of fs.readdirSync(base)) {
          const dir = path.join(base, name);
          if (!fs.existsSync(path.join(dir, 'SPEC.md'))) continue;
          out.push({ mission, dir });
        }
      }
    }
    return out;
  };
  const sliceDir = (id) => {
    for (const s of allSliceDirs()) {
      const fm = fs.readFileSync(path.join(s.dir, 'SPEC.md'), 'utf8').match(/^---\n([\s\S]*?)\n---/);
      const m = fm && fm[1].match(/^id:\s*(.+)$/m);
      if (m && m[1].trim() === id) return s.dir;
    }
    throw new Error(`no slice with id ${id}`);
  };
  const create = (title, extra = {}) => {
    const r = cli('create', { title, ...extra });
    expect(r.status).toBe(0);
    return r.json.id;
  };
  const spec = (id) => path.join(sliceDir(id), 'SPEC.md');
  const setSpec = (id, key, value) => {
    const [head, ...rest] = fs.readFileSync(spec(id), 'utf8').split('\n---');
    const has = new RegExp(`^${key}:`, 'm').test(head);
    const edited = has ? head.replace(new RegExp(`^${key}:.*$`, 'm'), `${key}: ${value}`) : `${head}\n${key}: ${value}`;
    fs.writeFileSync(spec(id), [edited, ...rest].join('\n---'));
  };
  /** Move the slice under `<mission>/closed/`, where `rig scope slice ls --state closed` files a closed slice. */
  const moveToClosedFolder = (id) => {
    const from = sliceDir(id);
    const mission = path.basename(path.dirname(path.dirname(from)));
    // The fake rig files a closed slice under `<mission>/slices/closed/`.
    const target = path.join(root, 'missions', mission, 'slices', 'closed', path.basename(from));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.renameSync(from, target);
  };
  const show = (id) => cli('show', { id });
  const ids = (r) => r.json.items.map((i) => i.id);
  return { root, cli, create, sliceDir, setSpec, moveToClosedFolder, show, ids };
}

/**
 * Every state a slice can start in. `reads` is what `show` reports for it, written by hand from SKILL.md's model table:
 * a claim marker or `in-flight` is in_progress, the blocked words are blocked (the runner maps that to in_progress), the finished words,
 * `stage: retired|superseded` and `closed/` are closed. `held` is what a person has to change in SPEC.md (what the error must name),
 * or null when nothing in the frontmatter decides it.
 */
const STATES = [
  { name: 'open (placeholder)', reads: 'open', held: null, apply: () => {} },
  { name: 'claimed (marker in tracker.json)', reads: 'in_progress', held: null, apply: (w, id) => w.cli('set-status', { id, status: 'in_progress' }) },
  { name: 'status: in-flight', reads: 'in_progress', held: 'status: in-flight', apply: (w, id) => w.setSpec(id, 'status', 'in-flight') },
  { name: 'ensemble_status: in_progress', reads: 'in_progress', held: 'ensemble_status: in_progress', apply: (w, id) => w.setSpec(id, 'ensemble_status', 'in_progress') },
  { name: 'status: blocked', reads: 'blocked', held: 'status: blocked', apply: (w, id) => w.setSpec(id, 'status', 'blocked') },
  { name: 'status: parked', reads: 'blocked', held: 'status: parked', apply: (w, id) => w.setSpec(id, 'status', 'parked') },
  { name: 'status: parked-with-evidence', reads: 'blocked', held: 'status: parked-with-evidence', apply: (w, id) => w.setSpec(id, 'status', 'parked-with-evidence') },
  { name: 'status: blocked-on-review', reads: 'blocked', held: 'status: blocked-on-review', apply: (w, id) => w.setSpec(id, 'status', 'blocked-on-review') },
  { name: 'claimed, then parked', reads: 'blocked', held: 'status: parked', apply: (w, id) => { w.cli('set-status', { id, status: 'in_progress' }); w.setSpec(id, 'status', 'parked'); } },
  { name: 'claimed, then in-flight', reads: 'in_progress', held: 'status: in-flight', apply: (w, id) => { w.cli('set-status', { id, status: 'in_progress' }); w.setSpec(id, 'status', 'in-flight'); } },
  { name: 'status: done', reads: 'closed', held: 'status: done', apply: (w, id) => w.setSpec(id, 'status', 'done') },
  { name: 'status: shipped-pending', reads: 'closed', held: 'status: shipped-pending', apply: (w, id) => w.setSpec(id, 'status', 'shipped-pending') },
  { name: 'status: closed-wontfix', reads: 'closed', held: 'status: closed-wontfix', apply: (w, id) => w.setSpec(id, 'status', 'closed-wontfix') },
  { name: 'stage: retired', reads: 'closed', held: 'stage: retired', apply: (w, id) => w.setSpec(id, 'stage', 'retired') },
  { name: 'stage: superseded', reads: 'closed', held: 'stage: superseded', apply: (w, id) => w.setSpec(id, 'stage', 'superseded') },
  { name: 'under closed/', reads: 'closed', held: 'the closed/ folder', apply: (w, id) => w.moveToClosedFolder(id) },
];

/** Written out, per state: which `set-status` calls succeed. A refused one is INVALID_ARG, names `held`, and writes nothing. */
const SET_STATUS = {
  open: { open: 'ok', in_progress: 'ok', closed: 'ok' },
  'claimed (marker in tracker.json)': { open: 'ok', in_progress: 'ok', closed: 'ok' },
  'status: in-flight': { open: 'refused', in_progress: 'ok', closed: 'ok' },
  'ensemble_status: in_progress': { open: 'refused', in_progress: 'ok', closed: 'ok' },
  blocked: { open: 'refused', in_progress: 'refused', closed: 'ok' },
  closed: { open: 'refused', in_progress: 'refused', closed: 'ok' },
};
const kindOf = (state) => {
  if (state.reads === 'blocked') return 'blocked';
  if (state.reads === 'closed') return 'closed';
  if (state.name === 'open (placeholder)') return 'open';
  if (state.name.startsWith('claimed (')) return 'claimed (marker in tracker.json)';
  return state.name.includes('ensemble_status') ? 'ensemble_status: in_progress' : 'status: in-flight';
};

const fresh = (state) => {
  const w = world();
  const id = w.create(`Slice in ${state.name}`, { description: 'about it' });
  state.apply(w, id);
  const other = w.create('A bystander');
  return { w, id, other };
};

module.exports = { world, STATES, SET_STATUS, kindOf, fresh, EXIT, SCRIPT };
