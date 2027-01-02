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
  const made = []; // missions created through `mission create`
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
    if (tier === 'mission' && verb === 'ls') return ok({ missions: [...next.keys()].concat(made).map((name) => ({ name })) });
    if (tier === 'mission' && verb === 'create') { made.push(args[2]); return ok({}); }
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
      // Like rig: `--execution-depends-on` replaces the list and needs at least one id; only
      // `--clear-execution-depends-on` empties it; with neither flag the file is left alone.
      const p = path.join(args[2], 'slice.yaml');
      const base = 'schema: openrig.slice/v0alpha1\nkind: slice\nexecution:\n';
      const at = args.indexOf('--execution-depends-on');
      const clear = args.includes('--clear-execution-depends-on');
      const ids = at === -1 ? [] : args.slice(at + 1).filter((a) => !a.startsWith('--'));
      if (at !== -1 && ids.length === 0) throw new Error('fake rig: --execution-depends-on needs at least one dot-ID');
      if (at !== -1 && clear) throw new Error('fake rig: --execution-depends-on and --clear-execution-depends-on conflict');
      if (at !== -1) fs.writeFileSync(p, `${base}  depends_on: [${ids.map((i) => `"${i}"`).join(', ')}]\n`);
      else if (clear) fs.writeFileSync(p, `${base}  depends_on: []\n`);
      return ok({});
    }
    if (verb === 'close') {
      const p = path.join(args[2], 'SPEC.md');
      const reason = opt('--reason');
      const word = reason === 'delivered' ? 'done' : `closed-${reason}`;
      fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace('status: placeholder', `status: ${word}`));
      return ok({ closed: {} });
    }
    throw new Error(`fake rig: ${args.join(' ')}`);
  };
}

function readEdgesOf(b, id) {
  return SCOPE.parseDependsOn(fs.readFileSync(path.join(slicePath(b, id), 'slice.yaml'), 'utf8'));
}

function backend(env = {}, wrap = (e) => e) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openrig-adapter-'));
  const exec = wrap(fakeRig(root));
  return SCOPE.makeBackend({ ENSEMBLE_OPENRIG_BIN: 'rig', ENSEMBLE_OPENRIG_MISSION: 'trd-a', ...env }, exec);
}

/** Where a slice lives, read through the backend's own `rig`. */
function slicePath(b, id) {
  return b.rig(['slice', 'ls', '--state', 'all']).slices.find((s) => s.id === id).path;
}

/** Rewrite one frontmatter line of a slice's SPEC.md, the way `rig scope` would have written it. */
function setSpecLine(b, id, key, value) {
  const file = path.join(slicePath(b, id), 'SPEC.md');
  const text = fs.readFileSync(file, 'utf8');
  const re = new RegExp(`^${key}:.*$`, 'm');
  fs.writeFileSync(file, re.test(text) ? text.replace(re, `${key}: ${value}`) : text.replace('\n---\n', `\n${key}: ${value}\n---\n`));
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

  test('review round: create keeps the requested type, show reports priority and owner, a self dependency is refused', () => {
    const b = backend();
    const { id } = b.create('A bug', 'broken', 'bug');
    expect(b.show(id)).toMatchObject({ type: 'bug', priority: null, owner: null });
    expect(b.create('Plain', 'x').id && b.show(b.create('Another', 'y', 'task').id).type).toBe('task');
    expect(() => b.depAdd(id, id)).toThrow(/cannot depend on itself/);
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

// ---- review round 1 of PR #808 (issue #811) ----------------------------------------------------

describe('openrig backend: closed statuses (every word rig scope reads as finished)', () => {
  test.each([
    ['status', 'done'], ['status', 'shipped'], ['status', 'promoted'], ['status', 'closed'], ['status', 'Closed'],
    ['status', 'closed-wontfix'], ['status', 'closed-deferred'], ['status', 'closed-superseded'], ['status', 'closed-stale'],
    ['status', 'closed-somereasonaddedlater'], ['stage', 'retired'], ['stage', 'superseded'],
  ])('a slice with %s: %s is closed, leaves the open list and unblocks its dependants', (key, word) => {
    const b = backend();
    const a = b.create('A').id;
    const d = b.create('D').id;
    b.depAdd(d, a);
    expect(b.ready().items.map((i) => i.id)).toEqual([a]);
    setSpecLine(b, a, key, word);
    expect(b.show(a).status).toBe('closed');
    expect(b.list('open').items.map((i) => i.id)).toEqual([d]);
    expect(b.ready().items.map((i) => i.id)).toEqual([d]);
  });

  // SKILL.md's STATES table gives `blocked` (any word containing `block` or `park`) and `in-flight` their own
  // buckets, so they are not in this list of words that stay open.
  test.each(['placeholder', 'draft', 'active', 'complete', 'wontfix'])('status %s stays open', (word) => {
    const b = backend();
    const a = b.create('A').id;
    setSpecLine(b, a, 'status', word);
    expect(b.show(a).status).toBe('open');
  });

  test('a slice that sits under <mission>/closed/ is closed whatever its words say', () => {
    expect(SCOPE.statusOf({ status: 'placeholder' }, path.join('/ws', 'missions', 'm', 'closed', '05-x'))).toBe('closed');
    expect(SCOPE.statusOf({ status: 'placeholder' }, '/ws/missions/m/slices/05-x')).toBe('open');
    expect(SCOPE.statusOf({ status: 'placeholder', ensemble_status: 'in_progress' }, '/ws/missions/m/slices/05-x')).toBe('in_progress');
  });

  test('closing through rig with a non-delivered reason is read back as closed', () => {
    const b = backend();
    const a = b.create('A').id;
    b.rig(['slice', 'close', slicePath(b, a), '--in-place', '--reason', 'superseded']);
    expect(b.show(a).status).toBe('closed');
    expect(b.list('open').items).toEqual([]);
  });
});

describe('openrig backend: a description round-trips exactly, and SPEC.md is never written', () => {
  const tricky = 'Step one\n\n## Notes\n\nmore\n---\ntail\n\\## literal';

  test('the reviewer\'s exact string reads back unchanged after create and after update', () => {
    const b = backend();
    const id = b.create('Tricky', tricky).id;
    expect(b.show(id).description).toBe(tricky);
    b.update(id, JSON.stringify({ description: tricky }));
    expect(b.show(id).description).toBe(tricky);
    b.update(id, tricky);
    expect(b.show(id).description).toBe(tricky);
  });

  test('a SPEC.md with no Intent heading still keeps the description', () => {
    const b = backend();
    const id = b.create('No heading', 'kept').id;
    const spec = path.join(slicePath(b, id), 'SPEC.md');
    fs.writeFileSync(spec, fs.readFileSync(spec, 'utf8').replace(/## Intent[\s\S]*?(?=\n## |$)/, ''));
    expect(b.show(id).description).toBe('kept');
  });

  test('create, update, label, label-one and set-status leave SPEC.md byte-for-byte alone (a plan-approved slice locks it)', () => {
    const b = backend();
    const id = b.create('Locked', 'first', 'bug').id;
    const spec = path.join(slicePath(b, id), 'SPEC.md');
    fs.appendFileSync(spec, '\napproved-spec-by: someone\nlocked-artifacts: [SPEC.md]\n');
    fs.chmodSync(spec, 0o444); // a write would throw
    const before = fs.readFileSync(spec, 'utf8');
    b.update(id, JSON.stringify({ title: 'Locked, renamed', description: 'second', priority: 1, owner: 'sam' }));
    b.labelOne(id, 'a');
    b.labelMany(id, 'b,c');
    b.setStatus(id, 'in_progress');
    expect(fs.readFileSync(spec, 'utf8')).toBe(before);
    // A `priority` number is kept as its string (SKILL.md), so it reads back as '1'.
    expect(b.show(id)).toMatchObject({ title: 'Locked, renamed', description: 'second', priority: '1', owner: 'sam', type: 'bug', status: 'in_progress', labels: ['a', 'b', 'c'] });
    b.setStatus(id, 'open');
    expect(b.show(id).status).toBe('open');
  });

  test('tracker.update refuses a field it does not keep instead of reporting success', () => {
    const b = backend();
    const id = b.create('Strict').id;
    expect(() => b.update(id, JSON.stringify({ status: 'closed', title: 'x' }))).toThrow(/cannot set status/);
    expect(b.show(id).title).toBe('Strict');
  });

  test('two seats writing at once do not lose each other\'s update (real processes on one slice)', async () => {
    const b = backend();
    const id = b.create('Race').id;
    const dir = slicePath(b, id);
    const script = path.join(ADAPTER_DIR, 'openrig-scope.js');
    const code = (tag) => `const s=require(${JSON.stringify(script)});for(let n=0;n<15;n++)s.updateSidecar(${JSON.stringify(dir)},(d)=>({...d,labels:[...(d.labels||[]),'${tag}'+n]}));`;
    const run = (tag) => new Promise((resolve, reject) => {
      const child = require('child_process').spawn(process.execPath, ['-e', code(tag)], { stdio: 'inherit' });
      child.on('exit', (c) => (c === 0 ? resolve() : reject(new Error(`writer ${tag} exited ${c}`))));
    });
    await Promise.all([run('a'), run('b'), run('c')]);
    const labels = SCOPE.readSidecar(dir).labels;
    expect(labels).toHaveLength(45);
    expect(new Set(labels).size).toBe(45);
    expect(fs.existsSync(path.join(dir, 'tracker.json.lock'))).toBe(false);
    expect(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });

  test('a stale-lock takeover cannot remove a live lock another waiter put in its place', () => {
    const b = backend();
    const dir = slicePath(b, b.create('Takeover').id);
    const lock = path.join(dir, 'tracker.json.lock');
    const old = new Date(Date.now() - 60000);
    fs.writeFileSync(lock, '');
    fs.utimesSync(lock, old, old);
    const seen = fs.statSync(lock);
    // the faster waiter removes the stale lock and takes a fresh one before this waiter acts on what it saw. The old file
    // is held open until the new one exists, so the two cannot share an inode number whatever the file system does.
    const holdOld = fs.openSync(lock, 'r');
    fs.rmSync(lock);
    fs.writeFileSync(lock, 'live');
    const live = fs.statSync(lock).ino;
    expect(live).not.toBe(seen.ino);
    expect(SCOPE.takeOverStaleLock(lock, seen)).toBe(false);
    fs.closeSync(holdOld);
    expect(fs.statSync(lock).ino).toBe(live); // the live lock is back, same file
    expect(fs.readdirSync(dir).filter((f) => f.includes('.stale.'))).toEqual([]);
    // an untouched stale lock is taken over
    fs.rmSync(lock);
    fs.writeFileSync(lock, '');
    fs.utimesSync(lock, old, old);
    expect(SCOPE.takeOverStaleLock(lock, fs.statSync(lock))).toBe(true);
    expect(fs.existsSync(lock)).toBe(false);
  });

  test('a holder whose lock was taken while it worked does not commit over the new holder; it runs the cycle again', () => {
    const b = backend();
    const dir = slicePath(b, b.create('Lost lock').id);
    const lock = path.join(dir, 'tracker.json.lock');
    let calls = 0;
    SCOPE.updateSidecar(dir, (d) => {
      calls += 1;
      if (calls === 1) {
        // another writer judged this lock stale, took it over and now holds a fresh one (the old file is held open until the
        // new one exists, so the inode numbers differ whatever the file system does)
        const holdOld = fs.openSync(lock, 'r');
        fs.rmSync(lock);
        fs.writeFileSync(lock, 'other holder');
        fs.closeSync(holdOld);
        SCOPE.readSidecar(dir);
        fs.writeFileSync(path.join(dir, 'tracker.json'), JSON.stringify({ labels: ['theirs'] }));
        fs.rmSync(lock);
      }
      return { ...d, owner: `mine-${calls}`, labels: [...(SCOPE.readSidecar(dir).labels || []), 'mine'] };
    });
    expect(calls).toBe(2);
    expect(SCOPE.readSidecar(dir)).toMatchObject({ labels: ['theirs', 'mine'], owner: 'mine-2' });
    expect(fs.existsSync(lock)).toBe(false);
  });

  test('a lock whose owner is alive is never abandoned, however old; one whose owner is gone is, once 30 s old', () => {
    const b = backend();
    const dir = slicePath(b, b.create('Owners').id);
    const lock = path.join(dir, 'tracker.json.lock');
    const old = new Date(Date.now() - 120000);
    const age = (text) => {
      fs.writeFileSync(lock, text);
      fs.utimesSync(lock, old, old);
      return SCOPE.lockIsAbandoned(lock, fs.statSync(lock));
    };
    expect(age(String(process.pid))).toBe(false); // a live (slow) holder keeps its lock
    const gone = spawnSync(process.execPath, ['-e', '0']);
    expect(gone.status).toBe(0);
    expect(age(String(gone.pid))).toBe(true); // its owner has exited
    expect(age('')).toBe(true); // died between creating the file and writing its pid
    fs.writeFileSync(lock, String(gone.pid)); // fresh: under 30 s old
    expect(SCOPE.lockIsAbandoned(lock, fs.statSync(lock))).toBe(false);
    // a waiter does not steal the old lock of a live holder: it times out instead
    fs.writeFileSync(lock, String(process.pid));
    fs.utimesSync(lock, old, old);
    expect(() => SCOPE.updateSidecar(dir, (d) => d, { waitMs: 150 })).toThrow(/timed out waiting/);
    expect(fs.readFileSync(lock, 'utf8')).toBe(String(process.pid));
  });

  test('parseDependsOn skips blank and comment lines inside a block, allows trailing comments, and refuses forms it cannot read', () => {
    const P = SCOPE.parseDependsOn;
    expect(P('execution:\n  depends_on:\n    - A.1\n\n    # a note\n    - "B.2" # why\n    - C.3\nother: x\n')).toEqual(['A.1', 'B.2', 'C.3']);
    expect(P('execution: # the gate\n  depends_on: # edges\n    - A.1\n')).toEqual(['A.1']);
    expect(P('execution:\n  depends_on: [A.1, "B.2"] # inline\n')).toEqual(['A.1', 'B.2']);
    expect(P('execution:\n  depends_on: []\n')).toEqual([]);
    expect(P('execution:\n  other: 1\n')).toEqual([]);
    expect(P('')).toEqual([]);
    expect(() => P('execution: {depends_on: [A.1]}\n')).toThrow(/UNREADABLE|inline value/);
    expect(() => P('execution:\n  depends_on: ["a: b"]\n')).toThrow(/not a plain id/);
    expect(P('execution:\n  nested:\n    depends_on: [X.9]\n  depends_on: [A.1]\n')).toEqual(['A.1']);
    expect(P('execution:\n  nested:\n    depends_on: [X.9]\n')).toEqual([]);
    for (const empty of ['execution: {}\n', 'execution: null\n', 'execution: ~\n']) expect(P(empty)).toEqual([]);
    expect(() => P('execution:\n  depends_on: [A.1,\n    B.2]\n')).toThrow(/neither an inline list nor a block list/);
    expect(() => P('execution:\n  depends_on:\n    - {id: A.1}\n')).toThrow(/not a plain id/);
  });

  test('a slice.yaml whose depends_on cannot be parsed is unreadable: kept out of ready() and fatal for show', () => {
    const b = backend();
    const a = b.create('A').id;
    const c = b.create('C').id;
    fs.writeFileSync(path.join(slicePath(b, c), 'slice.yaml'), 'schema: x\nexecution: {depends_on: ["' + a + '"]}\n');
    expect(b.allItems('trd-a').find((i) => i.id === c).unreadable).toMatch(/cannot be read/);
    expect(b.ready().items.map((i) => i.id)).toEqual([a]);
    expect(() => b.show(c)).toThrow(/cannot be read/);
  });

  test('ready() does not offer a slice a seat has claimed with set-status in_progress', () => {
    const b = backend();
    const x = b.create('X').id;
    const y = b.create('Y').id;
    expect(b.ready().items.map((i) => i.id)).toEqual([x, y]);
    b.setStatus(x, 'in_progress');
    expect(b.ready().items.map((i) => i.id)).toEqual([y]);
    b.setStatus(x, 'open');
    expect(b.ready().items.map((i) => i.id)).toEqual([x, y]);
  });

  test('close-with-reason maps an explicit lead-in onto rig scope closure reasons and defaults to delivered', () => {
    const C = SCOPE.closureReason;
    expect(['delivered', 'wontfix', "won't fix", 'Dropped', 'deferred', 'superseded', 'stale'].map(C)).toEqual(['delivered', 'wontfix', 'wontfix', 'wontfix', 'deferred', 'superseded', 'stale']);
    expect(C('wontfix: out of scope for this release')).toBe('wontfix');
    expect(C('Superseded: replaced by TRD-014')).toBe('superseded');
    expect(C('deferred : until the API lands')).toBe('deferred');
    // free text about finished work, or one that merely contains a word, is a normal close
    expect(C('Implemented the parser; the stale cache is gone and nothing is deferred (commit abc)')).toBe('delivered');
    expect(C('Stale TRD refreshed and the task implemented')).toBe('delivered');
    expect(C('')).toBe('delivered');
    expect(C(undefined)).toBe('delivered');
    expect(C('constructor: x')).toBe('delivered');
  });

  test('close passes the mapped reason to rig scope and keeps the full text in the note', () => {
    const seen = [];
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openrig-close-'));
    const inner = fakeRig(root);
    const b = SCOPE.makeBackend({ ENSEMBLE_OPENRIG_BIN: 'rig', ENSEMBLE_OPENRIG_MISSION: 'trd-a' }, (bin, argv, o) => {
      if (argv.includes('close')) seen.push({ reason: argv[argv.indexOf('--reason') + 1], note: argv[argv.indexOf('--note') + 1] });
      return inner(bin, argv, o);
    });
    const x = b.create('X').id;
    const y = b.create('Y').id;
    const z = b.create('Z').id;
    b.close(x, 'wontfix: out of scope', 'abc123');
    b.close(y, 'Implemented and verified against the acceptance criteria');
    b.close(z);
    expect(seen.map((c) => c.reason)).toEqual(['wontfix', 'delivered', 'delivered']);
    expect(seen[0].note).toBe('wontfix: out of scope (commit abc123)');
    expect(b.show(x).status).toBe('closed');
  });

  test('a corrupt tracker.json does not block dependency edits; update can clear a field with null', () => {
    const b = backend();
    const a = b.create('A').id;
    const c = b.create('C').id;
    fs.writeFileSync(path.join(slicePath(b, c), 'tracker.json'), '{bad');
    b.depAdd(c, a);
    expect(readEdgesOf(b, c)).toEqual([a]);
    b.depRemove(c, a);
    expect(readEdgesOf(b, c)).toEqual([]);
    const d = b.create('D').id;
    b.update(d, JSON.stringify({ priority: 2, owner: 'sam', description: 'text' }));
    expect(b.show(d)).toMatchObject({ priority: '2', owner: 'sam', description: 'text' }); // a priority number is kept as its string
    b.update(d, JSON.stringify({ priority: null, owner: '', description: '' }));
    expect(b.show(d)).toMatchObject({ priority: null, owner: null });
    expect(b.show(d).description).toBe('D'); // cleared back to the slice's own Intent section
    expect(() => b.update(d, JSON.stringify({ title: '' }))).toThrow(/title cannot be empty/);
  });

  test('a legacy description with a Markdown rule in it is read whole', () => {
    const md = '---\nid: X\n---\n\n# S\n\n## Intent\n\nbefore\n\n---\n\nafter the rule\n\n## Status\n\n- TODO\n';
    expect(SCOPE.section(md, 'Intent')).toBe('before\n\n---\n\nafter the rule');
    expect(SCOPE.toItem({ id: 'X', frontmatter: {}, name: 'n' }, [], md).description).toBe('before\n\n---\n\nafter the rule');
  });

  test('work-graph.plan runs rig scope in ctx.cwd, not the process directory', async () => {
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'openrig-cwd-bin-'));
    const where = path.join(bin, 'cwd.txt');
    const other = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openrig-cwd-other-')));
    const script = path.join(bin, 'rig');
    fs.writeFileSync(script, `#!/bin/sh\npwd -P > "${where}"\necho '{"ok":true,"slices":[]}'\n`, { mode: 0o755 });
    const env = { ENSEMBLE_OPENRIG_BIN: script, ENSEMBLE_OPENRIG_MISSION: 'trd-a', PATH: process.env.PATH };
    expect(fs.realpathSync(process.cwd())).not.toBe(other);
    const plan = await GRAPH.run('work-graph.plan', {}, { manifest, env, cwd: other });
    expect(plan.ok).toBe(true);
    expect(fs.readFileSync(where, 'utf8').trim()).toBe(other);
  });

  test('a stale lock from a crashed writer is taken over, and a sidecar that is not JSON fails loudly', () => {
    const b = backend();
    const id = b.create('Crash').id;
    const dir = slicePath(b, id);
    const lock = path.join(dir, 'tracker.json.lock');
    fs.writeFileSync(lock, '');
    const old = new Date(Date.now() - 60000);
    fs.utimesSync(lock, old, old);
    b.labelOne(id, 'ok');
    expect(b.show(id).labels).toEqual(['ok']);
    fs.writeFileSync(path.join(dir, 'tracker.json'), '{not json');
    expect(() => b.show(id)).toThrow(/not valid JSON/);
    expect(() => b.labelOne(id, 'x')).toThrow(/not valid JSON/);
    expect(b.allItems('trd-a').find((i) => i.id === id).unreadable).toMatch(/not valid JSON/);
  });
});

describe('openrig backend: tracker.label with several ids and labels', () => {
  test('the manifest maps tracker.label onto the multi-id verb, not label-one', () => {
    expect(manifest.capabilities['tracker.label'].run).toContain('label');
    expect(manifest.capabilities['tracker.label'].run).not.toContain('label-one');
    expect(manifest.capabilities['tracker.label-one'].run).toContain('label-one');
  });

  test('main label adds every label to every id once; labelFinding passes labels joined by a comma', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openrig-adapter-'));
    const exec = fakeRig(root);
    const env = { ENSEMBLE_OPENRIG_BIN: 'rig', ENSEMBLE_OPENRIG_MISSION: 'trd-a' };
    const b = SCOPE.makeBackend(env, exec);
    const one = b.create('One').id;
    const two = b.create('Two').id;
    b.labelOne(one, 'keep');
    const r = SCOPE.main(['label', '--id', `${one},${two}`, '--label', 'a,b'], env, exec);
    expect(r).toMatchObject({ ids: [one, two], labels: ['a', 'b'] });
    expect(b.show(one).labels).toEqual(['keep', 'a', 'b']);
    expect(b.show(two).labels).toEqual(['a', 'b']);
    SCOPE.main(['label', '--id', one, '--label', 'a,c'], env, exec);
    expect(b.show(one).labels).toEqual(['keep', 'a', 'b', 'c']);
    expect(b.show(two).labels).not.toContain('a,b');
  });

  test('an unknown id in the list changes nothing, and empty ids or labels are refused', () => {
    const b = backend();
    const one = b.create('One').id;
    expect(() => b.labelMany(`${one},OPR.99.0.1.404`, 'x')).toThrow(/no slice with id/);
    expect(b.show(one).labels).toEqual([]);
    expect(() => b.labelMany('', 'x')).toThrow(/id is required/);
    expect(() => b.labelMany(one, ' , ')).toThrow(/label is required/);
  });
});

describe('openrig backend: an unreadable slice.yaml fails closed', () => {
  /** slice.yaml becomes a directory, so reading it fails with EISDIR (a real read error, not "not found"). */
  function breakYaml(b, id) {
    const file = path.join(slicePath(b, id), 'slice.yaml');
    fs.rmSync(file);
    fs.mkdirSync(file);
  }

  test('ready() leaves it out, list() marks it, and the dependency verbs refuse it', () => {
    const b = backend();
    const a = b.create('A').id;
    const x = b.create('X').id;
    b.depAdd(x, a);
    breakYaml(b, x);
    expect(b.ready().items.map((i) => i.id)).toEqual([a]);
    b.close(a);
    expect(b.ready().items.map((i) => i.id)).toEqual([]); // X would have been ready if its edges were forgotten
    expect(b.list('all').items.find((i) => i.id === x).unreadable).toMatch(/cannot read slice\.yaml/);
    expect(() => b.show(x)).toThrow(/cannot read slice\.yaml/);
    expect(() => b.depAdd(x, a)).toThrow(/cannot read slice\.yaml/);
    expect(() => b.depRemove(x, a)).toThrow(/cannot read slice\.yaml/);
  });

  test('the plan leaves it out so a dependant is dangling, not scheduled', async () => {
    const b = backend();
    const a = b.create('A').id;
    const x = b.create('X').id;
    breakYaml(b, x);
    const plan = await GRAPH.run('work-graph.plan', {}, { manifest, fetchItems: async () => b.allItems('trd-a') });
    expect(plan.data.items.map((i) => i.id)).toEqual([a]);
  });

  test('a slice with no slice.yaml at all has no edges and is ready', () => {
    const b = backend();
    const a = b.create('A').id;
    fs.rmSync(path.join(slicePath(b, a), 'slice.yaml'));
    expect(b.show(a).dependencies).toEqual([]);
    expect(b.ready().items.map((i) => i.id)).toEqual([a]);
  });
});

describe('openrig backend: dependencies stay inside one mission', () => {
  test('dep-add across missions is refused with the reason, and nothing is written', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openrig-adapter-'));
    const exec = fakeRig(root);
    const inMission = (m) => SCOPE.makeBackend({ ENSEMBLE_OPENRIG_BIN: 'rig', ENSEMBLE_OPENRIG_MISSION: m }, exec);
    const a = inMission('trd-a').create('A').id;
    const x = inMission('trd-b').create('X').id;
    expect(() => inMission('trd-a').depAdd(x, a)).toThrow(/cannot depend on .*mission trd-a.*one mission at a time/);
    expect(inMission('trd-b').show(x).dependencies).toEqual([]);
    const sibling = inMission('trd-b').create('Y').id;
    inMission('trd-b').depAdd(sibling, x);
    expect(inMission('trd-b').show(sibling).dependencies).toEqual([{ id: x, type: 'blocks' }]);
  });

  test('a hand-written cross-mission edge keeps its slice out of ready()', () => {
    const b = backend();
    const x = b.create('X').id;
    fs.writeFileSync(path.join(slicePath(b, x), 'slice.yaml'), 'execution:\n  depends_on: ["OTHER.1.2.3"]\n');
    expect(b.ready().items).toEqual([]);
  });
});

describe('openrig backend: clearing dependencies', () => {
  test('removing the last dependency sends --clear-execution-depends-on, never an empty --execution-depends-on', () => {
    const calls = [];
    const b = backend({}, (exec) => (bin, argv) => {
      calls.push(argv.slice(1).filter((a) => a !== '--json'));
      return exec(bin, argv);
    });
    const a = b.create('A').id;
    const x = b.create('X').id;
    b.depAdd(x, a);
    expect(b.ready().items.map((i) => i.id)).toEqual([a]);
    calls.length = 0;
    b.depRemove(x, a);
    const sets = calls.filter((c) => c[1] === 'set');
    expect(sets).toHaveLength(1);
    expect(sets[0]).toContain('--clear-execution-depends-on');
    expect(sets[0]).not.toContain('--execution-depends-on');
    expect(b.show(x).dependencies).toEqual([]);
    expect(b.ready().items.map((i) => i.id)).toEqual([a, x]);
  });

  test('removing one of two dependencies keeps the other', () => {
    const b = backend();
    const [a, c, x] = ['A', 'C', 'X'].map((t) => b.create(t).id);
    b.depAdd(x, a);
    b.depAdd(x, c);
    b.depRemove(x, a);
    expect(b.show(x).dependencies).toEqual([{ id: c, type: 'blocks' }]);
  });
});

// The same dependency graph as a beads plan track: a root, two dependants, and a join.
//   A  <-  B  <-  D
//   A  <-  C  <-  D     (C is blocked on A only)
describe('work-graph dispatch passes the adapter directory to an argv capability', () => {
  test('work-graph.ready (argv, ${ADAPTER_DIR}) resolves through dispatchWorkGraphCapability', async () => {
    const { dispatchWorkGraphCapability } = require('../lib/toolchain/work-graph-resolve');
    let seen;
    const result = await dispatchWorkGraphCapability({ manifest, dir: ADAPTER_DIR }, 'work-graph.ready', {}, {
      runCapabilityImpl: async (m, cap, args, opts) => { seen = opts; return { ok: true }; }
    });
    expect(result.ok).toBe(true);
    expect(seen.adapterDir).toBe(ADAPTER_DIR);
  });
});

describe('openrig backend: a TRD is a mission (implement-trd-tasks scaffold)', () => {
  const state = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'openrig-state-')), 'openrig-mission');
  const make = (stateFile, extra = {}) => {
    const exec = extra.exec || fakeRig(fs.mkdtempSync(path.join(os.tmpdir(), 'openrig-adapter-')));
    return { exec, b: SCOPE.makeBackend({ ENSEMBLE_OPENRIG_BIN: 'rig', ENSEMBLE_OPENRIG_STATE: stateFile }, exec) };
  };

  test('an epic create makes the mission, remembers it, and later creates go into it', () => {
    const file = state();
    const { b } = make(file);
    const epic = b.create('TRD: Widgets', 'the epic', 'epic');
    expect(fs.readFileSync(file, 'utf8').trim()).toBe('trd-widgets');
    const story = b.create('Phase 1', 's', 'story');
    const task = b.create('Take payment', 't', 'task');
    expect(b.show(epic.id).labels).toEqual(['kind:epic']);
    expect(b.show(story.id).labels).toEqual(['kind:story']);
    expect(b.show(task.id).labels).toEqual([]);
  });

  test('as in beads, the epic and stories are blocked by their children; a parent-child edge is only structure', () => {
    const { b } = make(state());
    const epic = b.create('TRD: Widgets', '', 'epic').id;
    const story = b.create('Phase 1', '', 'feature').id;
    const one = b.create('One', '', 'task').id;
    const two = b.create('Two', '', 'task').id;
    b.depAdd(epic, story, 'blocks');
    b.depAdd(story, one, 'blocks');
    b.depAdd(story, two, 'blocks');
    b.depAdd(two, one, 'blocks');
    b.depAdd(one, story, 'parent-child'); // structure only: it must not create a cycle
    expect(b.show(one).dependencies).toEqual([]);
    expect(b.show(story).labels).toEqual(['kind:story']);
    expect(b.ready().items.map((i) => i.id)).toEqual([one]);
    b.close(one, 'done', 'x');
    expect(b.ready().items.map((i) => i.id)).toEqual([two]);
    b.close(two, 'done', 'x');
    expect(b.ready().items.map((i) => i.id)).toEqual([story]);
  });

  test('a remembered mission that no longer exists lists as empty, so scaffold can create it again', () => {
    const file = state();
    fs.writeFileSync(file, 'gone-mission\n');
    const missing = (bin, argv) => {
      if (argv.includes('ls') && argv.includes('--mission')) throw new Error('Mission "gone-mission" not found under /w/missions. Command did not run.');
      throw new Error(`unexpected ${argv.join(' ')}`);
    };
    const b = SCOPE.makeBackend({ ENSEMBLE_OPENRIG_BIN: 'rig', ENSEMBLE_OPENRIG_STATE: file }, missing);
    expect(b.list('all').items).toEqual([]);
    expect(b.ready().items).toEqual([]);
  });

  test('resume: a fresh process reads the remembered mission, finds the graph, and the closed task is not offered again', () => {
    const file = state();
    const first = make(file);
    first.b.create('TRD: Widgets', '', 'epic');
    const one = first.b.create('One', '', 'task').id;
    const two = first.b.create('Two', '', 'task').id;
    first.b.depAdd(two, one, 'blocks');
    first.b.close(one, 'done', 'x');
    const second = make(file, { exec: first.exec }); // a new backend over the same workspace: a new session
    expect(second.b.list('all').items.map((i) => i.id)).toEqual(expect.arrayContaining([one, two]));
    const offered = second.b.ready().items.map((i) => i.id);
    expect(offered).toContain(two);
    expect(offered).not.toContain(one);
  });
});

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

  // One fixture graph drives both legs: the nodes below are created in this adapter's fake workspace, and the
  // same nodes, with the same edges and priorities, produce the stub `bv` answer for the beads leg. The stub
  // only formats; readiness is computed from the fixture, not from either adapter.
  const FIXTURE = [
    { key: 'A', title: 'A', priority: 1, deps: [] },
    { key: 'B', title: 'B', priority: 2, deps: ['A'] },
    { key: 'C', title: 'C', priority: 2, deps: ['A'] },
    { key: 'D', title: 'D', priority: 3, deps: ['B', 'C'] },
  ];
  const fixtureOpen = (closed) => FIXTURE.filter((n) => !closed.has(n.key));
  const fixtureReady = (closed) => fixtureOpen(closed).filter((n) => n.deps.every((d) => closed.has(d)));
  const fixtureOrder = (closed) => {
    const done = new Set(closed);
    const order = [];
    while (order.length < fixtureOpen(closed).length) {
      const next = fixtureOpen(done).filter((n) => !order.includes(n) && n.deps.every((d) => done.has(d)));
      order.push(...next);
      next.forEach((n) => done.add(n.key));
    }
    return order;
  };
  // `bv --robot-plan`: one track per ready item (independent items are parallel tracks), each item with its priority.
  const bvAnswer = (closed) => JSON.stringify({
    plan: { tracks: fixtureReady(closed).map((n) => ({ items: [{ id: `bd-${n.key}`, title: n.title, status: 'open', priority: n.priority }] })) },
  });

  async function beadsLeg(closed, capability) {
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'openrig-parity-bin-'));
    fs.writeFileSync(path.join(bin, 'bv'), `#!/bin/sh\ncat <<'EOF'\n${bvAnswer(closed)}\nEOF\n`, { mode: 0o755 });
    const beads = yaml.load(fs.readFileSync(path.resolve(__dirname, '..', 'skills', 'adapter-tracker-beads', 'adapter.yaml'), 'utf8'));
    const savedPath = process.env.PATH;
    process.env.PATH = `${bin}${path.delimiter}${savedPath}`;
    try {
      return await runCapability(beads, capability, {}, { source: 'test' });
    } finally {
      process.env.PATH = savedPath;
    }
  }

  function fixtureBackend() {
    const b = backend();
    const ids = {};
    for (const n of FIXTURE) {
      ids[n.key] = b.create(n.title).id;
      b.update(ids[n.key], JSON.stringify({ priority: n.priority }));
    }
    for (const n of FIXTURE) for (const d of n.deps) b.depAdd(ids[n.key], ids[d]);
    return { b, ids };
  }

  test('parity: work-graph.ready on the same fixture graph, at every stage of the run, in both adapters', async () => {
    const { b, ids } = fixtureBackend();
    const closed = new Set();
    const manifestItem = manifest.capabilities['work-graph.ready'].parse.arrayMap.items.item;
    expect(Object.keys(manifestItem)).toEqual(['id', 'title', 'status', 'priority']);
    for (const step of [null, 'A', 'B', 'C', 'D']) {
      if (step) {
        closed.add(step);
        b.close(ids[step]);
      }
      const expected = fixtureReady(closed).map((n) => n.title);
      const keep = Object.keys(manifestItem); // what the runner's arrayMap lets through
      const ours = b.ready().items.map((i) => Object.fromEntries(keep.filter((k) => i[k] !== undefined).map((k) => [k, i[k]])));
      const beads = await beadsLeg(closed, 'work-graph.ready');
      expect(beads.ok).toBe(true);
      // ours is every ready item; beads reads bv's first track, so it is a prefix of the ready set (documented limit)
      expect(ours.map((i) => i.title)).toEqual(expected);
      expect(beads.data.items.map((i) => i.title)).toEqual(expected.slice(0, beads.data.items.length));
      expect(beads.data.items.length).toBe(expected.length ? 1 : 0);
      for (const [o, bd] of [[ours[0], beads.data.items[0]]].filter(([x]) => x)) {
        expect(Object.keys(o).sort()).toEqual(Object.keys(bd).sort()); // the same normalized keys, priority included
        // The normalized work-item schema wants priority as a string; beads' adapter does not map it at all
        // (br reports a JSON number and the mapping engine has no type-cast operator), so compare as strings.
        expect(String(o.priority)).toBe(String(bd.priority));
        expect(o.status).toBe(bd.status);
      }
    }
  });

  test('parity: work-graph.plan on the same fixture graph orders dependency-first; beads returns its first track, a prefix of it', async () => {
    const { b, ids } = fixtureBackend();
    const closed = new Set();
    for (const step of [null, 'A', 'B']) {
      if (step) {
        closed.add(step);
        b.close(ids[step]);
      }
      const expected = fixtureOrder(closed).map((n) => n.title);
      const ours = await GRAPH.run('work-graph.plan', {}, { manifest, fetchItems: async () => b.allItems('trd-a') });
      const beads = await beadsLeg(closed, 'work-graph.plan');
      expect(ours.ok).toBe(true);
      expect(beads.ok).toBe(true);
      expect(ours.data.items.map((i) => i.title)).toEqual(expected);
      expect(beads.data.items.map((i) => i.title)).toEqual(fixtureReady(closed).map((n) => n.title).slice(0, 1));
      // ours is a superset of the beads fields callers read
      expect(ours.data.items[0]).toMatchObject({ id: expect.any(String), title: expect.any(String), status: 'open' });
      expect(beads.data.items[0]).toMatchObject({ id: expect.any(String), title: expect.any(String), status: 'open' });
      expect(ours.data).toMatchObject({ dependencyAware: true, orderingSource: 'openrig' });
    }
  });

  test('plan and graph-health read the same mission scope that ready does', async () => {
    const b = backend({ ENSEMBLE_OPENRIG_MISSION: 'trd-a' });
    b.create('In A');
    const seen = [];
    const spyBackend = (args) => {
      seen.push(args && args.scope);
      return [];
    };
    await GRAPH.run('work-graph.plan', { scope: 'trd-other' }, { manifest, fetchItems: async (a) => spyBackend(a) });
    expect(seen).toEqual(['trd-other']);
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
  test('review round: a closed ancestor folder is not a closed slice; only the parent folder counts', () => {
    expect(SCOPE.statusOf({ status: 'shaped' }, '/home/u/closed/work/missions/m/slices/01-x')).toBe('open');
    expect(SCOPE.statusOf({ status: 'shaped' }, '/w/missions/m/closed/01-x')).toBe('closed');
  });

  test('slugify, parseDependsOn, section and parseComments', () => {
    expect(SCOPE.slugify('Build the Widget, now!')).toBe('build-the-widget-now');
    expect(SCOPE.slugify('!!!')).toBe('task');
    expect(SCOPE.parseDependsOn('execution:\n  depends_on: ["A.1", B.2]\n')).toEqual(['A.1', 'B.2']);
    expect(SCOPE.parseDependsOn('execution:\n  depends_on:\n    - A.1\n    - "B.2"\nother: x\n')).toEqual(['A.1', 'B.2']);
    expect(SCOPE.parseDependsOn('kind: slice\n')).toEqual([]);
    expect(SCOPE.section('## A\nx\n## B\ny\n', 'B')).toBe('y');
    expect(SCOPE.parseComments('## Comments\n\n- [ ] one\n- [x] two\n- three\n\n## Other\n- no\n')).toEqual([{ text: 'one' }, { text: 'two' }, { text: 'three' }]);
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

// ---- 2b. the fake rig against JSON recorded from a real `rig scope` (rig 0.8.5) ----------------------------

describe('the fake rig used above answers in the shape the real rig scope does', () => {
  const fixtureDir = path.join(__dirname, 'fixtures', 'openrig-scope');
  const real = (name) => JSON.parse(fs.readFileSync(path.join(fixtureDir, name), 'utf8'));
  // Every key the adapter reads from a `rig scope --json` answer.
  const READ = {
    'slice-create.json': { at: (d) => d.slice, keys: ['id', 'path'] },
    'slice-ls.json': { at: (d) => d.slices[0], keys: ['id', 'path', 'mission', 'name', 'status'] },
    'slice-show.json': { at: (d) => d.slice, keys: ['id', 'path', 'mission', 'name', 'frontmatter', 'readme'] },
  };

  test('the recorded real answers carry every key the adapter reads', () => {
    for (const [file, { at, keys }] of Object.entries(READ)) {
      const sample = at(real(file));
      for (const k of keys) expect(Object.keys(sample)).toContain(k);
    }
    expect(Object.keys(real('slice-show.json').slice.frontmatter)).toEqual(expect.arrayContaining(['id', 'status', 'intent']));
  });

  test('the fake answers create, ls and show with the keys the adapter reads, and no key the real rig lacks', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openrig-shape-'));
    const exec = fakeRig(root);
    const run = (...args) => JSON.parse(exec('rig', ['scope', ...args, '--json']));
    const created = run('slice', 'create', 'trd-a', 'probe', '--title', 'Probe', '--intent', 'Probe');
    const ls = run('slice', 'ls', '--state', 'all');
    const show = run('slice', 'show', created.slice.path);
    const fake = { 'slice-create.json': created, 'slice-ls.json': ls, 'slice-show.json': show };
    for (const [file, { at, keys }] of Object.entries(READ)) {
      const got = at(fake[file]);
      for (const k of keys) expect(Object.keys(got)).toContain(k);
      for (const k of Object.keys(got)) expect(Object.keys(at(real(file)))).toContain(k);
    }
    // a frontmatter key the fake invents would hide a bug the real rig shows
    for (const k of Object.keys(show.slice.frontmatter)) expect(Object.keys(real('slice-show.json').slice.frontmatter)).toContain(k);
  });
});

describe('the standalone fake rig (end-to-end test) answers in the recorded real shape too', () => {
  const fixtureDir = path.join(__dirname, 'fixtures', 'openrig-scope');
  const real = (name) => JSON.parse(fs.readFileSync(path.join(fixtureDir, name), 'utf8'));

  test('create, ls and show carry the keys the adapter reads, and no key the real rig lacks', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openrig-standalone-'));
    const run = (...args) => JSON.parse(spawnSync(process.execPath, [path.join(fixtureDir, 'fake-rig.js'), root, 'scope', ...args, '--json'], { encoding: 'utf8' }).stdout);
    run('mission', 'create', 'trd-a', '--title', 'A');
    const created = run('slice', 'create', 'trd-a', 'probe', '--title', 'Probe', '--intent', 'Probe');
    const ls = run('slice', 'ls', '--state', 'all');
    const show = run('slice', 'show', created.slice.path);
    const pairs = [[created.slice, real('slice-create.json').slice, ['id', 'path']], [ls.slices[0], real('slice-ls.json').slices[0], ['id', 'path', 'mission', 'name', 'status']], [show.slice, real('slice-show.json').slice, ['id', 'path', 'mission', 'name', 'frontmatter', 'readme']]];
    for (const [got, recorded, read] of pairs) {
      for (const k of read) expect(Object.keys(got)).toContain(k);
      for (const k of Object.keys(got)) expect(Object.keys(recorded)).toContain(k);
    }
    for (const k of Object.keys(show.slice.frontmatter)) expect(Object.keys(real('slice-show.json').slice.frontmatter)).toContain(k);
  });
});

describe('tracker.list through the runner', () => {
  // A `rig` that records its argv and reports no slices: enough to prove the capability runs at all.
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'openrig-list-bin-'));
  const log = path.join(bin, 'argv.log');
  fs.writeFileSync(path.join(bin, 'rig'), `#!/bin/sh\necho "$@" >> '${log}'\necho '{"ok":true,"count":0,"slices":[]}'\n`, { mode: 0o755 });
  const call = (args) => {
    const savedEnv = { ...process.env };
    process.env.ENSEMBLE_OPENRIG_BIN = path.join(bin, 'rig');
    process.env.ENSEMBLE_OPENRIG_MISSION = 'trd-a';
    return runCapability(manifest, 'tracker.list', args, { source: 'test', adapterDir: ADAPTER_DIR, execFileOptions: { cwd: bin } }).finally(() => {
      process.env = savedEnv;
    });
  };

  test('works with no filter (the argv has no --filter) and with one', async () => {
    const none = await call({});
    expect(none.ok).toBe(true);
    expect(none.data.items).toEqual([]);
    const filtered = await call({ filter: 'label:kind:story' });
    expect(filtered.ok).toBe(true);
    const open = await call({ filter: 'open' });
    expect(open.ok).toBe(true);
    // the same helper ran each time; the manifest's base run carries no `--filter ${filter}` that an absent filter could not fill
    const run = manifest.capabilities['tracker.list'].run;
    expect(run).toEqual(['node', '${ADAPTER_DIR}/openrig-scope.js', 'list']);
    expect(manifest.capabilities['tracker.list'].variants.filter['*']).toContain('--filter');
    expect(fs.readFileSync(log, 'utf8').trim().split('\n')).toHaveLength(3);
  });
});

// ---- 3. the real rig, through the runner (guarded) ---------------------------------------------

const rigPresent = spawnSync('rig', ['--version'], { encoding: 'utf8' }).status === 0;
const describeReal = rigPresent ? describe : describe.skip;
if (!rigPresent) {
  console.warn('openrig-adapter real-rig suite SKIPPED: `rig` is not on PATH (set ENSEMBLE_REQUIRE_REAL_RIG=1 to fail instead)');
}
test('the real-rig suite runs where ENSEMBLE_REQUIRE_REAL_RIG=1 says it must', () => {
  if (process.env.ENSEMBLE_REQUIRE_REAL_RIG === '1') expect(rigPresent).toBe(true);
});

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
    expect((await call('tracker.label', { ids: `${idA},${idB}`, labels: 'area:core,p2' })).ok).toBe(true);
    expect((await call('tracker.show', { id: idB })).data.labels).toEqual(['area:core', 'p2']);
    expect((await call('tracker.show', { id: idA })).data.labels).toEqual(['p1', 'area:core', 'p2']);
    expect((await call('tracker.dep-add', { id: idB, dependsOnId: idA, type: 'blocks' })).ok).toBe(true);
    expect((await call('tracker.show', { id: idB })).data).toMatchObject({ id: idB, title: 'Second', status: 'open' });

    expect((await call('work-graph.ready')).data.items.map((i) => i.id)).toEqual([idA]);
    expect((await call('tracker.close', { id: idA })).data.status).toBe('closed');
    expect((await call('work-graph.ready')).data.items.map((i) => i.id)).toEqual([idB]);
    expect((await call('tracker.sync', {})).data.status).toBe('synced');
  }, 120000);
});
