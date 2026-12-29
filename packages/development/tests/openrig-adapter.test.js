'use strict';

/**
 * OPR.99.0.1 slice 1: the OpenRig tracker and work-graph adapter.
 *
 * Three layers:
 *  1. manifest and selection (hermetic): the adapter validates, covers every required tracker
 *     capability, is never auto-detected, and the shipped default stays beads;
 *  2. the backend against an in-memory `rig scope` (hermetic): every tracker capability the slice
 *     promises, plus work-graph ready/plan/health parity with a beads-shaped fixture;
 *  3. the real `rig` binary through the runner (guarded: skipped, loudly, where `rig` is absent).
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const yaml = require('js-yaml');

const ADAPTER_DIR = path.resolve(__dirname, '..', 'skills', 'adapter-tracker-openrig');
const CATEGORIES = path.resolve(__dirname, '..', 'toolchain', 'categories');
const SCOPE = require(path.join(ADAPTER_DIR, 'openrig-scope.js'));
const GRAPH = require(path.join(ADAPTER_DIR, 'work-graph-module.js'));
const { validateAdapterDir } = require('../lib/toolchain/validate');
const { runCapability } = require('../lib/toolchain/runner');

const manifest = yaml.load(fs.readFileSync(path.join(ADAPTER_DIR, 'adapter.yaml'), 'utf8'));
const readCategory = (name) => yaml.load(fs.readFileSync(path.join(CATEGORIES, `${name}.yaml`), 'utf8'));

// ---- 1. manifest and selection ----------------------------------------------------------------

describe('openrig adapter manifest', () => {
  test('passes the static adapter gate', () => {
    expect(validateAdapterDir(ADAPTER_DIR)).toEqual({ ok: true, errors: [] });
  });

  test('declares both categories and pins the shipped contract versions', () => {
    expect(manifest.adapter).toBe('openrig');
    expect(manifest.categories).toEqual(['tracker', 'work-graph']);
    expect(manifest.contract).toEqual({ tracker: readCategory('tracker').version, 'work-graph': readCategory('work-graph').version });
  });

  test('implements every required tracker capability (and all work-graph ones)', () => {
    const required = Object.entries(readCategory('tracker').capabilities).filter(([, c]) => c.required).map(([id]) => id);
    expect(required.length).toBeGreaterThan(0);
    for (const id of required) expect(manifest.capabilities[id]).toBeDefined();
    for (const id of Object.keys(readCategory('work-graph').capabilities)) expect(manifest.capabilities[id]).toBeDefined();
  });

  test('is never auto-detected, and the shipped default stays beads', () => {
    expect(manifest.detect).toEqual([]);
    const defaults = yaml.load(fs.readFileSync(path.resolve(__dirname, '..', 'toolchain', 'toolchain.default.yaml'), 'utf8'));
    expect(defaults.tracker).toBe('beads');
  });

  test('runs only node on its own helper script: no br, bv or rig binary', () => {
    expect(manifest.binaries).toEqual(['node']);
    const text = fs.readFileSync(path.join(ADAPTER_DIR, 'adapter.yaml'), 'utf8');
    expect(text).not.toMatch(/\bbr\b|\bbv\b|\.beads/);
  });
});

// ---- 2. the backend over an in-memory rig scope ------------------------------------------------

/** A tiny `rig scope` that keeps slices as real files under `root`, enough for the adapter's verbs. */
function fakeRig(root) {
  const missions = path.join(root, 'missions');
  const slices = []; // {mission, name, id, path}
  const next = new Map();
  const ok = (extra) => JSON.stringify({ ok: true, ...extra });
  const fm = (p) => {
    const m = fs.readFileSync(path.join(p, 'SPEC.md'), 'utf8').match(/^---\n([\s\S]*?)\n---/);
    return yaml.load(m[1]);
  };
  return function exec(bin, argv) {
    expect(bin).toBe('rig');
    const args = argv.slice(1).filter((a) => a !== '--json');
    const [tier, verb] = args;
    const opt = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
    const find = (p) => slices.find((s) => s.path === p);
    if (tier === 'mission' && verb === 'ls') return ok({ missions: [] });
    if (tier !== 'slice') throw new Error(`fake rig: ${args.join(' ')}`);
    if (verb === 'create') {
      const [mission, slug] = [args[2], args[3]];
      const n = (next.get(mission) || 0) + 1;
      next.set(mission, n);
      const name = `${String(n).padStart(2, '0')}-${slug}`;
      const dir = path.join(missions, mission, 'slices', name);
      fs.mkdirSync(dir, { recursive: true });
      const id = `OPR.99.0.1.${slices.length + 1}`;
      fs.writeFileSync(path.join(dir, 'SPEC.md'), `---\nid: ${id}\nslice: ${name}\nmission: ${mission}\nstatus: placeholder\nintent: ${JSON.stringify(opt('--intent'))}\n---\n\n# Slice\n\n## Intent\n\n${opt('--intent')}\n\n## Status\n\n- TODO\n`);
      fs.writeFileSync(path.join(dir, 'PROGRESS.md'), '# Progress\n\n## Rail\n\n- [ ] start\n');
      fs.writeFileSync(path.join(dir, 'slice.yaml'), 'schema: openrig.slice/v0alpha1\nkind: slice\nexecution:\n  depends_on: []\n');
      slices.push({ mission, name, id, path: dir });
      return ok({ slice: { mission, name, id, path: dir } });
    }
    if (verb === 'ls') {
      const m = opt('--mission');
      return ok({ slices: slices.filter((s) => !m || s.mission === m).map((s) => ({ ...s, status: fm(s.path).status })) });
    }
    if (verb === 'show') {
      const s = find(args[2]);
      const frontmatter = fm(s.path);
      return ok({ slice: { ...s, status: frontmatter.status, frontmatter, readme: fs.readFileSync(path.join(s.path, 'SPEC.md'), 'utf8') } });
    }
    if (verb === 'progress') {
      const p = path.join(args[2], 'PROGRESS.md');
      let t = fs.readFileSync(p, 'utf8');
      const heading = `## ${opt('--section')}`;
      if (!t.includes(heading)) t += `\n${heading}\n`;
      t += `\n- [ ] ${opt('--add')}\n`;
      fs.writeFileSync(p, t);
      return ok({});
    }
    if (verb === 'set') {
      const p = path.join(args[2], 'slice.yaml');
      const base = 'schema: openrig.slice/v0alpha1\nkind: slice\nexecution:\n';
      const at = args.indexOf('--execution-depends-on');
      const ids = at === -1 ? [] : args.slice(at + 1).filter((a) => !a.startsWith('--'));
      fs.writeFileSync(p, `${base}  depends_on: [${ids.map((i) => `"${i}"`).join(', ')}]\n`);
      return ok({});
    }
    if (verb === 'close') {
      const p = path.join(args[2], 'SPEC.md');
      fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace('status: placeholder', 'status: done'));
      return ok({ closed: {} });
    }
    throw new Error(`fake rig: ${args.join(' ')}`);
  };
}

function backend(env = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openrig-adapter-'));
  const exec = fakeRig(root);
  return SCOPE.makeBackend({ ENSEMBLE_OPENRIG_BIN: 'rig', ENSEMBLE_OPENRIG_MISSION: 'trd-a', ...env }, exec);
}

describe('openrig backend: tracker capabilities', () => {
  test('create, show, update, comment, label, set-status and close round-trip', () => {
    const b = backend();
    const { id } = b.create('Build the widget', 'Make it work.');
    expect(b.show(id)).toMatchObject({ id, title: 'Build the widget', status: 'open', type: 'task', labels: [], description: 'Make it work.' });

    b.update(id, JSON.stringify({ title: 'Build the gadget', description: 'Different.' }));
    expect(b.show(id)).toMatchObject({ title: 'Build the gadget', description: 'Different.' });

    b.comment(id, 'first');
    b.comment(id, 'second');
    expect(b.comments(id)).toEqual({ comments: [{ text: 'first' }, { text: 'second' }], comments_truncated: false });

    expect(b.labelOne(id, 'p1').labels).toEqual(['p1']);
    expect(b.labelOne(id, 'p1').labels).toEqual(['p1']);
    expect(b.labelOne(id, 'area:core').labels).toEqual(['p1', 'area:core']);

    expect(b.setStatus(id, 'in_progress')).toEqual({ id, status: 'in_progress' });
    expect(b.show(id).status).toBe('in_progress');
    expect(b.setStatus(id, 'open').status).toBe('open');

    expect(b.close(id, 'done', 'abc1234')).toEqual({ id, status: 'closed' });
    expect(b.show(id).status).toBe('closed');
    expect(b.show(id).id).toBe(id); // the id survives the close
    expect(() => b.setStatus(id, 'open')).toThrow(/no reopen verb/);
  });

  test('create needs a mission and a title', () => {
    expect(() => backend({ ENSEMBLE_OPENRIG_MISSION: '' }).create('x')).toThrow(/ENSEMBLE_OPENRIG_MISSION/);
    expect(() => backend().create('')).toThrow(/title/);
  });

  test('list filters by status and label', () => {
    const b = backend();
    const a = b.create('A').id;
    const c = b.create('C').id;
    b.labelOne(a, 'x');
    b.close(c);
    expect(b.list('open').items.map((i) => i.id)).toEqual([a]);
    expect(b.list('closed').items.map((i) => i.id)).toEqual([c]);
    expect(b.list('all').items.map((i) => i.id)).toEqual([a, c]);
    expect(b.list('label:x').items.map((i) => i.id)).toEqual([a]);
  });

  test('an unknown id is a NOT_FOUND error', () => {
    expect(() => backend().show('OPR.99.0.1.404')).toThrow(/no slice with id/);
  });

  test('main dispatches the native answers and rejects an unknown verb', () => {
    const exec = fakeRig(fs.mkdtempSync(path.join(os.tmpdir(), 'openrig-adapter-')));
    expect(SCOPE.main(['sync'], { ENSEMBLE_OPENRIG_BIN: 'rig' }, exec)).toEqual({ status: 'synced' });
    expect(SCOPE.main(['stage-export'], {}, exec)).toEqual({ text: '', status: 'unavailable' });
    expect(() => SCOPE.main(['nope'], {}, exec)).toThrow(/unknown verb/);
  });
});

// The same dependency graph as a beads plan track: a root, two dependants, and a join.
//   A  <-  B  <-  D
//   A  <-  C  <-  D     (C is blocked on A only)
describe('openrig backend: work-graph', () => {
  function graph() {
    const b = backend();
    const A = b.create('A').id;
    const B = b.create('B').id;
    const C = b.create('C').id;
    const D = b.create('D').id;
    b.depAdd(B, A);
    b.depAdd(C, A);
    b.depAdd(D, B);
    b.depAdd(D, C);
    return { b, A, B, C, D };
  }

  test('ready is the open items with every dependency closed, then moves as items close', () => {
    const { b, A, B, C, D } = graph();
    expect(b.ready().items.map((i) => i.id)).toEqual([A]);
    b.close(A);
    expect(b.ready().items.map((i) => i.id)).toEqual([B, C]);
    b.close(B);
    expect(b.ready().items.map((i) => i.id)).toEqual([C]);
    b.close(C);
    expect(b.ready().items.map((i) => i.id)).toEqual([D]);
  });

  test('parity: work-graph.ready through the beads adapter (stub bv) and through this adapter give the same ready set in the same shape', async () => {
    const { b, A } = graph();
    const expectedReady = ['A']; // the fixture graph's ready set by title: only the root is unblocked

    // Beads leg: the real beads manifest and parse mapping, a stub `bv` that answers with the plan
    // track bv would print for this graph (only the root is unblocked).
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'openrig-parity-bin-'));
    const plan = { plan: { tracks: [{ items: [{ id: 'bd-1', title: 'A', status: 'open' }] }] } };
    fs.writeFileSync(path.join(bin, 'bv'), `#!/bin/sh\ncat <<'EOF'\n${JSON.stringify(plan)}\nEOF\n`, { mode: 0o755 });
    const beads = yaml.load(fs.readFileSync(path.resolve(__dirname, '..', 'skills', 'adapter-tracker-beads', 'adapter.yaml'), 'utf8'));
    const savedPath = process.env.PATH;
    process.env.PATH = `${bin}${path.delimiter}${savedPath}`;
    let beadsReady;
    try {
      beadsReady = await runCapability(beads, 'work-graph.ready', {}, { source: 'test' });
    } finally {
      process.env.PATH = savedPath;
    }
    expect(beadsReady.ok).toBe(true);

    const ours = b.ready().items;
    expect(ours.map((i) => i.title)).toEqual(expectedReady);
    expect(beadsReady.data.items.map((i) => i.title)).toEqual(expectedReady);
    expect(ours[0].id).toBe(A);
    // the same normalized keys on both sides: id, title, status
    const keys = (item) => ['id', 'title', 'status'].filter((k) => item[k] !== undefined);
    expect(keys(ours[0])).toEqual(keys(beadsReady.data.items[0]));
    expect(Object.keys(manifest.capabilities['work-graph.ready'].parse.arrayMap.items.item)).toEqual(['id', 'title', 'status']);
  });

  test('dep-add is idempotent and dep-remove undoes it', () => {
    const { b, A, B } = graph();
    b.depAdd(B, A);
    expect(b.show(B).dependencies).toEqual([{ id: A, type: 'blocks' }]);
    b.depRemove(B, A);
    expect(b.show(B).dependencies).toEqual([]);
  });

  test('plan orders dependency-first and graph-health is healthy', async () => {
    const { b, A, B, C, D } = graph();
    const ctx = { manifest, fetchItems: async () => b.allItems('trd-a') };
    const plan = await GRAPH.run('work-graph.plan', {}, ctx);
    expect(plan.ok).toBe(true);
    const order = plan.data.items.map((i) => i.id);
    expect(order.indexOf(A)).toBeLessThan(order.indexOf(B));
    expect(order.indexOf(A)).toBeLessThan(order.indexOf(C));
    expect(order.indexOf(B)).toBeLessThan(order.indexOf(D));
    expect(order.indexOf(C)).toBeLessThan(order.indexOf(D));
    expect(plan.data).toMatchObject({ orderingSource: 'openrig', dependencyAware: true });
    const health = await GRAPH.run('work-graph.graph-health', {}, ctx);
    expect(health.data.status).toBe('healthy');
  });

  test('a closed dependency is satisfied, a cycle is reported', async () => {
    const closed = [
      { id: 'X', status: 'closed', dependencies: [] },
      { id: 'Y', status: 'open', dependencies: [{ id: 'X', type: 'blocks' }] },
    ];
    const plan = await GRAPH.run('work-graph.plan', {}, { manifest, fetchItems: async () => closed });
    expect(plan.data.items.map((i) => i.id)).toEqual(['Y']);
    expect(plan.data.findings).toEqual([]);

    const cyc = [
      { id: 'P', status: 'open', dependencies: [{ id: 'Q', type: 'blocks' }] },
      { id: 'Q', status: 'open', dependencies: [{ id: 'P', type: 'blocks' }] },
    ];
    const health = await GRAPH.run('work-graph.graph-health', {}, { manifest, fetchItems: async () => cyc });
    expect(health.data.status).not.toBe('healthy');
    expect(health.data.findings.length).toBeGreaterThan(0);
  });

  test('the module refuses a capability it does not own', async () => {
    const r = await GRAPH.run('work-graph.ready', {}, { manifest, fetchItems: async () => [] });
    expect(r).toMatchObject({ ok: false, error: { code: 'NOT_ALLOWED' } });
  });
});

describe('openrig helpers', () => {
  test('slugify, parseDependsOn, section and parseComments', () => {
    expect(SCOPE.slugify('Build the Widget, now!')).toBe('build-the-widget-now');
    expect(SCOPE.slugify('!!!')).toBe('task');
    expect(SCOPE.parseDependsOn('execution:\n  depends_on: ["A.1", B.2]\n')).toEqual(['A.1', 'B.2']);
    expect(SCOPE.parseDependsOn('execution:\n  depends_on:\n    - A.1\n    - "B.2"\nother: x\n')).toEqual(['A.1', 'B.2']);
    expect(SCOPE.parseDependsOn('kind: slice\n')).toEqual([]);
    expect(SCOPE.section('## A\nx\n## B\ny\n', 'B')).toBe('y');
    expect(SCOPE.parseComments('## Comments\n\n- [ ] one\n- [x] two\n- three\n\n## Other\n- no\n')).toEqual([{ text: 'one' }, { text: 'two' }, { text: 'three' }]);
  });

  test('setFrontmatterLine replaces, inserts and removes a key', () => {
    const t = '---\nid: 1\nlabels: ["a"]\n---\nbody';
    expect(SCOPE.setFrontmatterLine(t, 'labels', '["b"]')).toBe('---\nid: 1\nlabels: ["b"]\n---\nbody');
    expect(SCOPE.setFrontmatterLine(t, 'extra', 'y')).toBe('---\nid: 1\nlabels: ["a"]\nextra: y\n---\nbody');
    expect(SCOPE.setFrontmatterLine(t, 'labels', null)).toBe('---\nid: 1\n---\nbody');
  });

  test('a rig failure surfaces rig\'s own words', () => {
    const exec = () => {
      const e = new Error('boom');
      e.stdout = JSON.stringify({ ok: false, error: { fact: 'No such mission.', consequence: 'Nothing created.' } });
      throw e;
    };
    expect(() => SCOPE.makeRig({}, exec)(['slice', 'ls'])).toThrow(/No such mission\. Nothing created\./);
  });
});

// ---- 3. the real rig, through the runner (guarded) ---------------------------------------------

const rigPresent = spawnSync('rig', ['--version'], { encoding: 'utf8' }).status === 0;
const describeReal = rigPresent ? describe : describe.skip;
if (!rigPresent) {
  console.warn('openrig-adapter real-rig suite SKIPPED: `rig` is not on PATH');
}

describeReal('openrig adapter through the runner, real rig, no beads', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openrig-real-'));
  const saved = { ...process.env };
  const opts = { source: 'test', adapterDir: ADAPTER_DIR, execFileOptions: { cwd: root } };
  const call = (cap, args = {}) => runCapability(manifest, cap, args, opts);

  beforeAll(() => {
    process.env.OPENRIG_WORK_ROOT = root;
    process.env.ENSEMBLE_OPENRIG_MISSION = 'trd-real';
    spawnSync('rig', ['scope', 'mission', 'create', 'trd-real', '--json'], { env: process.env, encoding: 'utf8' });
  });
  afterAll(() => {
    process.env = saved;
  });

  test('create, comment, label, dependency, ready and close with no .beads and no br or bv', async () => {
    expect(fs.existsSync(path.join(root, '.beads'))).toBe(false);
    const a = await call('tracker.create', { title: 'First', description: 'one', type: 'task' });
    expect(a.ok).toBe(true);
    const b = await call('tracker.create', { title: 'Second', description: 'two', type: 'task' });
    const idA = a.data.id;
    const idB = b.data.id;

    expect((await call('tracker.comment', { id: idA, text: 'hello' })).ok).toBe(true);
    expect((await call('tracker.comments', { id: idA })).data.comments).toEqual([{ text: 'hello' }]);
    expect((await call('tracker.label-one', { id: idA, label: 'p1' })).data.labels).toEqual(['p1']);
    expect((await call('tracker.dep-add', { id: idB, dependsOnId: idA })).ok).toBe(true);
    expect((await call('tracker.show', { id: idB })).data).toMatchObject({ id: idB, title: 'Second', status: 'open' });

    expect((await call('work-graph.ready')).data.items.map((i) => i.id)).toEqual([idA]);
    expect((await call('tracker.close', { id: idA })).data.status).toBe('closed');
    expect((await call('work-graph.ready')).data.items.map((i) => i.id)).toEqual([idB]);
    expect((await call('tracker.sync', {})).data.status).toBe('synced');
  }, 120000);
});
