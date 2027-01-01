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

const { fakeRig } = require('./helpers/openrig-fake-rig');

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

// Review of PR #808 head 20331aba: this suite claimed every word rig scope reads as finished, but the rig indexer also reads any
// word containing `done`, `ship` or `close` as finished, so `shipped-pending`, `close-pending` and `almost-done` read as open here
// and `ready()` could offer a finished slice. The reference is `sliceStatusBucket` in the installed rig (rig 0.8.5:
// @openrig/cli daemon/dist/domain/slices/slice-indexer.js, the code `GET /api/slices` and `rig scope slice ls` use). RIG_BUCKETS is
// its answer for each word, recorded from that function. This file tests the adapter against the recorded table in every run. The
// real-rig suite at the end of this file re-asks the installed rig for every word here and every combination of the fragments
// below, but only in a run where `rig` is on PATH: it is skipped otherwise. The hosted openrig-conformance workflow installs rig 0.8.5 and sets
// ENSEMBLE_REQUIRE_REAL_RIG=1 (.github/workflows/openrig-conformance.yml), so there a missing rig, or drift from it, fails.
const RIG_BUCKETS = {
  done: 'done', shipped: 'done', promoted: 'done', closed: 'done', Closed: 'done', DONE: 'done', ' done ': 'done', ' promoted ': 'done',
  'closed-wontfix': 'closed', 'closed-deferred': 'closed', 'closed-superseded': 'closed', 'closed-stale': 'closed',
  'closed-somereasonaddedlater': 'done', 'closed-blocked': 'done',
  'shipped-pending': 'done', 'close-pending': 'done', 'almost-done': 'done', 'done-but-blocked': 'done', 'parked-and-closed': 'done',
  'ship-it': 'done', 'closure-note': 'active', undone: 'done', disclosed: 'done', 'blocked-done': 'done',
  blocked: 'blocked', Blocked: 'blocked', 'parked-with-evidence': 'blocked', parked: 'blocked', 'blocked-on-review': 'blocked',
  unblocking: 'blocked', 'PARKED-until-q3': 'blocked',
  placeholder: 'draft', draft: 'draft', 'draft-pending': 'draft', pending: 'draft', '': 'draft',
  active: 'active', 'in-flight': 'active', ratified: 'active', complete: 'active', wontfix: 'active', review: 'active',
};
const FROM_BUCKET = { done: 'closed', closed: 'closed', blocked: 'blocked', draft: 'open', active: 'open' };
const adapterReading = (word) => SCOPE.statusOf({ status: word }, '/ws/missions/m/slices/05-x');

describe('openrig backend: closed statuses (the rig indexer\'s predicate, sliceStatusBucket)', () => {
  test.each(Object.entries(RIG_BUCKETS))('status %j: rig reads bucket %s, the adapter reads it as the matching status', (word, bucket) => {
    const expected = word === 'in-flight' ? 'in_progress' : FROM_BUCKET[bucket];
    expect(adapterReading(word)).toBe(expected);
  });

  test.each(['shipped-pending', 'close-pending', 'almost-done', 'closed-anything', 'unshipped', 'Shipped (pending review)'])(
    'a slice whose status is %s is finished: ready() does not offer it and its dependants are unblocked',
    (word) => {
      const b = backend();
      const a = b.create('A').id;
      const d = b.create('D').id;
      b.depAdd(d, a);
      expect(b.ready().items.map((i) => i.id)).toEqual([a]);
      setSpecLine(b, a, 'status', JSON.stringify(word));
      expect(b.show(a).status).toBe('closed');
      expect(b.list('open').items.map((i) => i.id)).toEqual([d]);
      expect(b.ready().items.map((i) => i.id)).toEqual([d]);
    }
  );

  test('the done, ship and close substrings win over the block and park ones, in rig\'s order', () => {
    expect(adapterReading('parked-and-closed')).toBe('closed');
    expect(adapterReading('blocked-done')).toBe('closed');
    expect(adapterReading('unblocking')).toBe('blocked');
  });

  test.each([
    ['status', 'done'], ['status', 'shipped'], ['status', 'promoted'], ['status', 'closed'], ['status', 'Closed'],
    ['status', 'closed-wontfix'], ['status', 'closed-deferred'], ['status', 'closed-superseded'], ['status', 'closed-stale'],
    ['status', 'closed-somereasonaddedlater'], ['status', 'shipped-pending'], ['status', 'close-pending'], ['status', 'almost-done'],
    ['stage', 'retired'], ['stage', 'superseded'],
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

  test.each(['placeholder', 'draft', 'active', 'ratified', 'complete', 'wontfix'])('status %s stays open', (word) => {
    const b = backend();
    const a = b.create('A').id;
    setSpecLine(b, a, 'status', word);
    expect(b.show(a).status).toBe('open');
    expect(b.ready().items.map((i) => i.id)).toEqual([a]);
  });

  // review of PR #808 head 9ea3a4a9: a slice another seat marked blocked, parked or in flight was handed out as free work
  test.each([
    ['blocked', 'blocked'], ['Blocked', 'blocked'], ['parked-with-evidence', 'blocked'], ['parked', 'blocked'],
    ['blocked-on-review', 'blocked'], ['unblocking', 'blocked'], ['PARKED-until-q3', 'blocked'],
    ['in-flight', 'in_progress'], ['In-Flight', 'in_progress'],
  ])('status %s is %s: not offered by ready, not in the open list', (word, expected) => {
    const b = backend();
    const a = b.create('A').id;
    const free = b.create('B').id;
    setSpecLine(b, a, 'status', word);
    expect(b.show(a).status).toBe(expected);
    expect(b.ready().items.map((i) => i.id)).toEqual([free]);
    const open = b.list('open').items.map((i) => i.id);
    expect(open.includes(a)).toBe(expected === 'in_progress');
    expect(open.includes(free)).toBe(true);
    expect(b.list('all').items.map((i) => i.id)).toContain(a);
  });

  test('a blocked slice is listed by `list blocked`, and does not unblock its dependants', () => {
    const b = backend();
    const a = b.create('A').id;
    const d = b.create('D').id;
    b.depAdd(d, a);
    setSpecLine(b, a, 'status', 'parked-with-evidence');
    expect(b.list('blocked').items.map((i) => i.id)).toEqual([a]);
    expect(b.ready().items).toEqual([]);
  });

  test('closed wins over blocked: `closed-blocked` is a closed slice', () => {
    const b = backend();
    const a = b.create('A').id;
    setSpecLine(b, a, 'status', 'closed-blocked');
    expect(b.show(a).status).toBe('closed');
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

  test('a takeover removes only the lock file it judged abandoned: a different file that also looks abandoned is put back', () => {
    const b = backend();
    const dir = slicePath(b, b.create('Replaced').id);
    const lock = path.join(dir, 'tracker.json.lock');
    fs.writeFileSync(lock, '');
    const old = new Date(Date.now() - 60000);
    fs.utimesSync(lock, old, old);
    const seen = fs.statSync(lock);
    expect(SCOPE.lockIsAbandoned(lock, seen)).toBe(true);
    // another waiter took the abandoned lock over and a third writer's lock took its name; that file is stale too (empty, 60 s old),
    // but it is not the file this caller judged, so this caller must not remove it
    const holdOld = fs.openSync(lock, 'r');
    fs.rmSync(lock);
    fs.writeFileSync(lock, '');
    fs.utimesSync(lock, old, old);
    fs.closeSync(holdOld);
    expect(fs.statSync(lock).ino).not.toBe(seen.ino);
    expect(SCOPE.takeOverStaleLock(lock, seen)).toBe(false);
    expect(fs.existsSync(lock)).toBe(true);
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

  // Review of PR #808 head 20331aba: a block `depends_on:` whose value was not a list broke out of the loop and returned [] instead of
  // throwing UNREADABLE, so ready() could offer work whose edges were malformed. Every malformed form below must throw and none may
  // return a silent empty (audit class c).
  test.each([
    ['a mapping under depends_on', 'execution:\n  depends_on:\n    foo: bar\n'],
    ['a mapping as the whole value', 'execution:\n  depends_on: {a: b}\n'],
    ['a scalar', 'execution:\n  depends_on: foo\n'],
    ['a quoted scalar', 'execution:\n  depends_on: "A.1"\n'],
    ['an empty value with nothing under it', 'execution:\n  depends_on:\nother: 1\n'],
    ['an empty value at the end of the file', 'execution:\n  depends_on:\n'],
    ['an empty value followed by a sibling key', 'execution:\n  depends_on:\n  owner: x\n'],
    ['a tab-indented list item', 'execution:\n  depends_on:\n\t- A.1\n'],
    ['a tab-indented key', 'execution:\n\tdepends_on: [A.1]\n'],
    ['a list item after a tab-indented one', 'execution:\n  depends_on:\n    - A.1\n\t- B.2\n'],
    ['a continuation line under an item', 'execution:\n  depends_on:\n    - A.1\n      B.2\n'],
    ['a mapping item', 'execution:\n  depends_on:\n    - id: A.1\n'],
    ['an empty item', 'execution:\n  depends_on:\n    -\n'],
    ['an item with a one-sided quote', 'execution:\n  depends_on:\n    - "A.1\n'],
    ['an inline entry with a one-sided quote', 'execution:\n  depends_on: ["A.1]\n'],
    ['an inline list with an empty entry', 'execution:\n  depends_on: [A.1,,B.2]\n'],
    ['an inline list that does not close', 'execution:\n  depends_on: [A.1,\n    B.2]\n'],
    ['a duplicate depends_on', 'execution:\n  depends_on: [A.1]\n  depends_on: [B.2]\n'],
    ['a duplicate execution block', 'execution:\n  depends_on: [A.1]\nexecution:\n  depends_on: [B.2]\n'],
    ['a second execution block that holds no depends_on', 'execution:\n  depends_on: [A.1]\nexecution:\n  other: 1\n'],
    ['a document in flow style', '{"execution": {"depends_on": ["A.1"]}}'],
    ['depends_on with no execution block', 'schema: x\ndepends_on: [A.1]\n'],
    ['an item that starts with a dash', 'execution:\n  depends_on: [-x]\n'],
    ['CRLF with a mapping under depends_on', 'execution:\r\n  depends_on:\r\n    foo: bar\r\n'],
  ])('parseDependsOn throws UNREADABLE for %s, never an empty list', (name, text) => {
    let err = null;
    let result;
    try {
      result = SCOPE.parseDependsOn(text);
    } catch (e) {
      err = e;
    }
    expect(result).toBeUndefined();
    expect(err).toBeInstanceOf(SCOPE.ScopeError);
    expect(err.code).toBe('UNREADABLE');
  });

  test.each([
    ['CRLF line ends in a block list', 'execution:\r\n  depends_on:\r\n    - A.1\r\n    - "B.2"\r\nother: x\r\n', ['A.1', 'B.2']],
    ['CRLF in an inline list', 'execution:\r\n  depends_on: [A.1, B.2]\r\n', ['A.1', 'B.2']],
    ['a leading byte-order mark', '\uFEFFexecution:\n  depends_on: [A.1]\n', ['A.1']],
    ['items at the key\'s own indent', 'execution:\n  depends_on:\n  - A.1\n  - B.2\n', ['A.1', 'B.2']],
    ['a trailing-comma inline list', 'execution:\n  depends_on: [A.1, B.2, ]\n', ['A.1', 'B.2']],
    ['a comment between items and after the list', 'execution:\n  depends_on:\n    - A.1\n    # note\n\n    - B.2\n  # tail\n  other: 1\n', ['A.1', 'B.2']],
    ['a comment at column 0 inside the execution block', 'execution:\n# note\n  depends_on: [A.1]\n', ['A.1']],
    ['null', 'execution:\n  depends_on: null\n', []],
    ['an empty inline list', 'execution:\n  depends_on: []\n', []],
    ['no execution block and no depends_on at all', 'schema: x\nkind: slice\n', []],
    ['a depends_on nested under another key is not the slice\'s own', 'execution:\n  gate:\n    depends_on: [X.9]\n', []],
  ])('parseDependsOn reads %s', (name, text, expected) => {
    expect(SCOPE.parseDependsOn(text)).toEqual(expected);
  });

  test('a slice whose depends_on holds a mapping is unreadable end to end: kept out of ready(), fatal for show, dep-add and dep-remove', () => {
    const b = backend();
    const a = b.create('A').id;
    const m = b.create('Malformed').id;
    fs.writeFileSync(path.join(slicePath(b, m), 'slice.yaml'), 'schema: x\nexecution:\n  depends_on:\n    foo: bar\n');
    expect(b.allItems('trd-a').find((i) => i.id === m).unreadable).toMatch(/cannot be read/);
    expect(b.ready().items.map((i) => i.id)).toEqual([a]);
    for (const call of [() => b.show(m), () => b.depAdd(m, a), () => b.depRemove(m, a)]) {
      expect(call).toThrow(expect.objectContaining({ code: 'UNREADABLE' }));
    }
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

  test('labelling twice with the same label stores it once in tracker.json, not only in what show reads back', () => {
    const b = backend();
    const id = b.create('Twice').id;
    b.labelOne(id, 'p1');
    b.labelOne(id, 'p1');
    expect(SCOPE.readSidecar(slicePath(b, id)).labels).toEqual(['p1']);
    b.labelMany(id, 'p1,p2');
    b.labelMany(id, 'p2');
    expect(SCOPE.readSidecar(slicePath(b, id)).labels).toEqual(['p1', 'p2']);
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
    // the normalized work item types priority as a string (work-item.json), so a number set through update is shown as its string
    expect(b.show(d)).toMatchObject({ priority: '2', owner: 'sam', description: 'text' });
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
        // the beads work-graph.ready has no schema gate and reports its raw number; ours is the normalized string of the same value
        expect(typeof o.priority).toBe('string');
        expect(o.priority).toBe(String(bd.priority));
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

  // Review of PR #808 head 20331aba: the test of this name injected a `fetchItems` spy into plan with an explicit scope, so it bypassed
  // the default scope resolution it named, never called graph-health or ready, and the slice it made was unused. This one runs the
  // three entry points with NO explicit scope, against a rig that serves two missions, and each must read the mission named by
  // ENSEMBLE_OPENRIG_MISSION: `ready` is the argv capability through the runner (a child process), `plan` and `graph-health` are the
  // in-process module on its default fetch. trd-a is healthy; trd-b holds a slice with a dangling edge, so graph-health differs by
  // mission and plan's and ready's items differ by mission. (Mutation check: make any one of them ignore the mission and this fails.)
  describe('ready, plan and graph-health read the same mission when no scope is given', () => {
    // set up in beforeAll, so a fault in the adapter fails these tests one by one instead of the whole file at collection
    let root;
    let a1;
    let a2;
    let b1;
    let b2;
    beforeAll(() => {
      root = fs.mkdtempSync(path.join(os.tmpdir(), 'openrig-scope-'));
      const state = { slices: [], next: {} };
      const exec = fakeRig(root, state);
      const inA = SCOPE.makeBackend({ ENSEMBLE_OPENRIG_BIN: 'rig', ENSEMBLE_OPENRIG_MISSION: 'trd-a' }, exec);
      const inB = SCOPE.makeBackend({ ENSEMBLE_OPENRIG_BIN: 'rig', ENSEMBLE_OPENRIG_MISSION: 'trd-b' }, exec);
      a1 = inA.create('A one').id;
      a2 = inA.create('A two').id;
      inA.depAdd(a2, a1);
      b1 = inB.create('B one').id;
      b2 = inB.create('B two').id;
      fs.writeFileSync(path.join(slicePath(inB, b2), 'slice.yaml'), 'schema: x\nexecution:\n  depends_on: ["OPR.99.0.1.404"]\n');
      fs.writeFileSync(path.join(root, 'state.json'), JSON.stringify(state));
    });
    const bin = path.join(__dirname, 'fixtures', 'openrig-scope', 'fake-rig.js');
    const envFor = (mission) => ({ ...process.env, OPENRIG_WORK_ROOT: root, ENSEMBLE_OPENRIG_BIN: bin, ENSEMBLE_OPENRIG_MISSION: mission });

    const entryPoints = async (mission) => {
      const env = envFor(mission);
      const saved = process.env;
      process.env = env;
      let ready;
      try {
        ready = await runCapability(manifest, 'work-graph.ready', {}, { source: 'test', adapterDir: ADAPTER_DIR, execFileOptions: { cwd: root } });
      } finally {
        process.env = saved;
      }
      const plan = await GRAPH.run('work-graph.plan', {}, { manifest, env, cwd: root });
      const health = await GRAPH.run('work-graph.graph-health', {}, { manifest, env, cwd: root });
      expect(ready.ok && plan.ok && health.ok).toBe(true);
      return { ready: ready.data.items.map((i) => i.id), plan: plan.data.items.map((i) => i.id), health: health.data };
    };

    test('with ENSEMBLE_OPENRIG_MISSION=trd-a all three see only trd-a, which is healthy', async () => {
      const seen = await entryPoints('trd-a');
      expect(seen.ready).toEqual([a1]);
      expect(seen.plan).toEqual([a1, a2]);
      expect(seen.health).toMatchObject({ status: 'healthy', findings: [] });
    });

    test('with ENSEMBLE_OPENRIG_MISSION=trd-b all three see only trd-b, whose dangling edge graph-health reports and plan leaves out', async () => {
      const seen = await entryPoints('trd-b');
      expect(seen.ready).toEqual([b1]);
      expect(seen.plan).toEqual([b1]);
      expect(seen.health.status).not.toBe('healthy');
      expect(JSON.stringify(seen.health.findings)).toContain(b2);
    });

    test('an explicit scope still wins over the environment, for all three', async () => {
      const env = envFor('trd-a');
      const plan = await GRAPH.run('work-graph.plan', { scope: 'trd-b' }, { manifest, env, cwd: root });
      expect(plan.data.items.map((i) => i.id)).toEqual([b1]);
      const health = await GRAPH.run('work-graph.graph-health', { scope: 'trd-b' }, { manifest, env, cwd: root });
      expect(health.data.status).not.toBe('healthy');
      const r = spawnSync(process.execPath, [path.join(ADAPTER_DIR, 'openrig-scope.js'), 'ready', '--scope', 'trd-b'], { env, encoding: 'utf8' });
      expect(JSON.parse(r.stdout).items.map((i) => i.id)).toEqual([b1]);
    });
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
    expect(SCOPE.slugify('  (!) Leading punctuation')).toBe('leading-punctuation');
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

describe('tracker.show and tracker.list through the runner for a blocked slice (review of PR #808 head 0a65494d)', () => {
  // A `rig` that serves one slice whose frontmatter status word is in the file `status` beside it: the runner's status map is what is under test.
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'openrig-blocked-bin-'));
  const sliceDir = path.join(bin, 'slice');
  fs.mkdirSync(sliceDir);
  fs.writeFileSync(path.join(bin, 'rig'), `#!/usr/bin/env node
const args = process.argv.slice(2);
const status = require('fs').readFileSync(${JSON.stringify(path.join(bin, 'status'))}, 'utf8');
const dir = ${JSON.stringify(sliceDir)};
if (args[1] === 'slice' && args[2] === 'ls') console.log(JSON.stringify({ ok: true, slices: [{ id: 'M.1', name: '01-a', path: dir }] }));
else if (args[1] === 'slice' && args[2] === 'show') console.log(JSON.stringify({ ok: true, slice: { id: 'M.1', name: '01-a', path: dir, frontmatter: { status, intent: 'A' }, readme: '# S\\n\\n## Intent\\n\\nA\\n' } }));
else { console.error('unexpected: ' + args.join(' ')); process.exit(2); }
`, { mode: 0o755 });
  const call = (status, cap, args) => {
    const savedEnv = { ...process.env };
    process.env.ENSEMBLE_OPENRIG_BIN = path.join(bin, 'rig');
    process.env.ENSEMBLE_OPENRIG_MISSION = 'trd-a';
    fs.writeFileSync(path.join(bin, 'status'), status);
    return runCapability(manifest, cap, args, { source: 'test', adapterDir: ADAPTER_DIR, execFileOptions: { cwd: bin } }).finally(() => {
      process.env = savedEnv;
    });
  };

  test.each(['blocked', 'parked-with-evidence', 'parked', 'in-flight', 'placeholder', 'done'])('tracker.show succeeds for a slice whose status word is %s, with a normalized status', async (word) => {
    const r = await call(word, 'tracker.show', { id: 'M.1' });
    expect(r.ok).toBe(true);
    const expected = { blocked: 'in_progress', 'parked-with-evidence': 'in_progress', parked: 'in_progress', 'in-flight': 'in_progress', placeholder: 'open', done: 'closed' }[word];
    expect(r.data.status).toBe(expected);
  });

  test('tracker.list: a blocked slice is left out of the default list and shown by `blocked` and `all`', async () => {
    expect((await call('blocked', 'tracker.list', {})).data.items).toEqual([]);
    expect((await call('blocked', 'tracker.list', { filter: 'blocked' })).data.items.map((i) => [i.id, i.status])).toEqual([['M.1', 'in_progress']]);
    expect((await call('blocked', 'tracker.list', { filter: 'all' })).data.items.map((i) => i.status)).toEqual(['in_progress']);
  });

  test('work-graph.ready never offers a blocked slice', async () => {
    expect((await call('blocked', 'work-graph.ready', {})).data.items).toEqual([]);
    expect((await call('placeholder', 'work-graph.ready', {})).data.items.map((i) => i.id)).toEqual(['M.1']);
  });
});

// ---- 2c. what a blocked or parked slice means at every entry point (review of PR #808 head 3f2a637d) -------------
//
// One rule, tested at each entry point: a slice in rig scope's blocked bucket is unavailable work. show and list report it
// as in_progress (the work-item vocabulary has no `blocked`); ready never offers it; plan and graph-health do not schedule
// it, and a slice waiting on it is reported with a dangling edge; it never satisfies a dependency; set-status cannot claim it.

describe('a blocked or parked slice means the same at show, list, ready, plan and graph-health', () => {
  const WORDS = ['blocked', 'parked-with-evidence', 'parked', 'blocked-on-review'];

  function blockedGraph(word) {
    const b = backend();
    const free = b.create('Free').id;
    const stuck = b.create('Stuck').id;
    const waiting = b.create('Waiting').id;
    b.depAdd(waiting, stuck);
    setSpecLine(b, stuck, 'status', word);
    return { b, free, stuck, waiting };
  }
  const plan = (b) => GRAPH.run('work-graph.plan', {}, { manifest, fetchItems: async () => b.allItems('trd-a') });
  const health = (b) => GRAPH.run('work-graph.graph-health', {}, { manifest, fetchItems: async () => b.allItems('trd-a') });

  test.each(WORDS)('plan does not schedule a slice whose status word is %s, though ready also leaves it out', async (word) => {
    const { b, free, stuck, waiting } = blockedGraph(word);
    expect(b.ready().items.map((i) => i.id)).toEqual([free]);
    const planned = await plan(b);
    expect(planned.ok).toBe(true);
    expect(planned.data.items.map((i) => i.id)).not.toContain(stuck);
    // the slice waiting on it is not placed as though its blocker were done (the scan leaves an item with a dangling edge out
    // of the order and names it in the findings), so the plan holds only what can be picked up
    expect(planned.data.items.map((i) => i.id)).toEqual([free]);
    expect(planned.data.findings).toEqual([expect.objectContaining({ type: 'dangling-edge', items: [waiting], dependency: stuck })]);
  });

  test.each(WORDS)('graph-health reports the slice waiting on a %s slice, and does not report a blocked slice nobody waits on', async (word) => {
    const { b, stuck, waiting } = blockedGraph(word);
    const unhealthy = await health(b);
    expect(unhealthy.data.status).toBe('unhealthy');
    expect(unhealthy.data.findings).toEqual([expect.objectContaining({ type: 'dangling-edge', items: [waiting], dependency: stuck })]);
    b.depRemove(waiting, stuck);
    const healthy = await health(b);
    expect(healthy.data).toMatchObject({ status: 'healthy', findings: [] });
  });

  test('a blocked slice never satisfies a dependency: its dependant is not ready, and is ready once the blocker is closed', () => {
    const { b, stuck, waiting } = blockedGraph('blocked');
    expect(b.ready().items.map((i) => i.id)).not.toContain(waiting);
    setSpecLine(b, stuck, 'status', 'closed');
    expect(b.ready().items.map((i) => i.id)).toContain(waiting);
  });

  test('a claimed (in_progress) slice stays in the plan: the slices waiting on it are waiting on work somebody is doing', async () => {
    const b = backend();
    const a = b.create('A').id;
    const c = b.create('C').id;
    b.depAdd(c, a);
    b.setStatus(a, 'in_progress');
    expect(b.ready().items).toEqual([]);
    const planned = await plan(b);
    expect(planned.data.items.map((i) => i.id)).toEqual([a, c]);
    expect(planned.data.findings).toEqual([]);
  });

  test('every entry point agrees for one blocked slice: show/list report in_progress, ready and plan leave it out', async () => {
    const { b, stuck } = blockedGraph('blocked');
    expect(b.show(stuck).status).toBe('blocked'); // the backend's own word; the runner's status map carries it to in_progress
    expect(b.list().items.map((i) => i.id)).not.toContain(stuck);
    expect(b.list('blocked').items.map((i) => i.id)).toEqual([stuck]);
    expect(b.list('all').items.map((i) => i.id)).toContain(stuck);
    expect(b.ready().items.map((i) => i.id)).not.toContain(stuck);
    expect((await plan(b)).data.items.map((i) => i.id)).not.toContain(stuck);
    expect(SCOPE.isOffered(b.show(stuck))).toBe(false);
    expect(SCOPE.isPlanned(b.show(stuck))).toBe(false);
  });

  test('tracker.set-status in_progress refuses a blocked slice instead of replying success for a claim that changes nothing', () => {
    const { b, stuck } = blockedGraph('parked-with-evidence');
    expect(() => b.setStatus(stuck, 'in_progress')).toThrow(/blocked.*cannot claim it/);
    expect(fs.existsSync(path.join(slicePath(b, stuck), 'tracker.json'))).toBe(false);
  });

  test('a seat that parks its own claimed slice cannot release the claim while it is parked (round 5 of #811: set-status open must leave show reporting open); once a person unparks it the release works and it is offered again', () => {
    const b = backend();
    const id = b.create('A').id;
    b.setStatus(id, 'in_progress');
    setSpecLine(b, id, 'status', 'parked-with-evidence');
    const marker = fs.readFileSync(path.join(slicePath(b, id), 'tracker.json'), 'utf8');
    expect(() => b.setStatus(id, 'open')).toThrow(/status: parked-with-evidence/);
    expect(fs.readFileSync(path.join(slicePath(b, id), 'tracker.json'), 'utf8')).toBe(marker); // nothing written by the refusal
    setSpecLine(b, id, 'status', 'placeholder');
    expect(b.show(id).status).toBe('in_progress'); // the marker is still there
    expect(b.setStatus(id, 'open')).toEqual({ id, status: 'open' });
    expect(b.show(id).status).toBe('open');
    expect(b.ready().items.map((i) => i.id)).toEqual([id]);
  });

  test('list in_progress agrees with show: a blocked slice, reported as in_progress, is found by it', () => {
    const { b, stuck } = blockedGraph('blocked');
    expect(b.list('in_progress').items.map((i) => i.id)).toEqual([stuck]);
    expect(b.list('open').items.map((i) => i.id)).not.toContain(stuck);
  });
});

describe('plan and graph-health through the runner for a blocked slice', () => {
  // A `rig` serving two slices: M.1 carries the status word written to the file `status`, M.2 is open and depends on nothing.
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'openrig-plan-bin-'));
  const dirs = { 'M.1': path.join(bin, 'one'), 'M.2': path.join(bin, 'two') };
  Object.values(dirs).forEach((d) => fs.mkdirSync(d));
  fs.writeFileSync(path.join(bin, 'rig'), `#!/usr/bin/env node
const args = process.argv.slice(2);
const dirs = ${JSON.stringify(dirs)};
const word = require('fs').readFileSync(${JSON.stringify(path.join(bin, 'status'))}, 'utf8');
const word2 = (id) => (id === 'M.1' ? word : 'placeholder');
const entry = (id) => ({ id, name: id, path: dirs[id], mission: 'trd-a' });
if (args[1] === 'slice' && args[2] === 'ls') console.log(JSON.stringify({ ok: true, slices: Object.keys(dirs).map(entry) }));
else if (args[1] === 'slice' && args[2] === 'show') {
  const id = Object.keys(dirs).find((k) => dirs[k] === args[3]);
  console.log(JSON.stringify({ ok: true, slice: { ...entry(id), frontmatter: { status: word2(id), intent: id }, readme: '## Intent\\n\\n' + id + '\\n' } }));
} else { console.error('unexpected: ' + args.join(' ')); process.exit(2); }
`, { mode: 0o755 });
  const call = (word, cap) => {
    const savedEnv = { ...process.env };
    process.env.ENSEMBLE_OPENRIG_BIN = path.join(bin, 'rig');
    process.env.ENSEMBLE_OPENRIG_MISSION = 'trd-a';
    fs.writeFileSync(path.join(bin, 'status'), word);
    return runCapability(manifest, cap, {}, { source: 'test', adapterDir: ADAPTER_DIR, execFileOptions: { cwd: bin } }).finally(() => {
      process.env = savedEnv;
    });
  };
  const viaModule = (word, cap) => {
    const savedEnv = { ...process.env };
    process.env.ENSEMBLE_OPENRIG_BIN = path.join(bin, 'rig');
    fs.writeFileSync(path.join(bin, 'status'), word);
    return GRAPH.run(cap, {}, { manifest, env: { ...process.env, ENSEMBLE_OPENRIG_MISSION: 'trd-a' }, cwd: bin }).finally(() => {
      process.env = savedEnv;
    });
  };

  test.each(['blocked', 'parked-with-evidence'])('work-graph.plan leaves a %s slice out and still lists the open one', async (word) => {
    const planned = await viaModule(word, 'work-graph.plan');
    expect(planned.ok).toBe(true);
    expect(planned.data.items.map((i) => i.id)).toEqual(['M.2']);
  });

  test('the same plan lists both slices when the status word is not a blocked one', async () => {
    expect((await viaModule('placeholder', 'work-graph.plan')).data.items.map((i) => i.id)).toEqual(['M.1', 'M.2']);
  });

  test('work-graph.graph-health is healthy with a blocked slice nobody waits on', async () => {
    expect((await viaModule('blocked', 'work-graph.graph-health')).data).toMatchObject({ status: 'healthy', findings: [] });
  });

  test('work-graph.ready through the runner offers only the open slice', async () => {
    expect((await call('blocked', 'work-graph.ready')).data.items.map((i) => i.id)).toEqual(['M.2']);
    expect((await call('placeholder', 'work-graph.ready')).data.items.map((i) => i.id)).toEqual(['M.1', 'M.2']);
  });
});

// ---- 2d. every rig command the adapter runs, checked against `rig scope ... --help` captured in a fixture -----------
//
// Review of PR #808 head 3f2a637d: the fake rig above takes any flag, and the real-rig suite is skipped where `rig` is not
// installed, so a flag the real rig rejects would pass every CI run. This check needs no rig binary: the help text of every
// command the adapter calls is a fixture (tests/fixtures/openrig-scope/help, captured from rig 0.8.5 by running
// `rig scope <tier> <verb> --help`), and the argv the adapter builds for every verb is parsed against it the way the CLI's
// own option parser would: a command that does not exist, a flag the command does not list, a flag that needs a value and
// has none, a variadic flag with no ids, or the wrong number of operands is a failure. Where `rig` IS installed, the same
// argv is also checked against the live help (describeReal below), which catches a rig that dropped a flag since the capture.

const HELP_DIR = path.join(__dirname, 'fixtures', 'openrig-scope', 'help');
const helpText = (name) => fs.readFileSync(path.join(HELP_DIR, `${name}.txt`), 'utf8');

/** `{ operands, options: Map(flag -> { takesValue, variadic }), commands: Set }` from one `--help` text. */
function parseHelp(text) {
  const usage = (text.match(/^Usage: rig (.*)$/m) || [null, ''])[1];
  const operands = (usage.match(/<[^>]+>/g) || []).length;
  const options = new Map();
  const commands = new Set();
  let section = null;
  for (const line of text.split('\n')) {
    if (/^\S/.test(line)) section = line.replace(/:.*$/, '');
    if (section === 'Options') {
      const m = line.match(/^ {2}(?:-\w, )?(--[a-z][a-z-]*)(?: (<[^>]+>))?/);
      if (m) options.set(m[1], { takesValue: !!m[2], variadic: !!m[2] && /\.\.\.>$/.test(m[2]) });
    }
    if (section === 'Commands') {
      const m = line.match(/^ {2}([a-z][a-z-]*)\b/);
      if (m) commands.add(m[1]);
    }
  }
  return { operands, options, commands };
}

/** What is wrong with one `rig` argv the adapter built, judged against the help fixtures (or `helpFor`, the live help). */
function argvProblems(argv, helpFor = (name) => helpText(name)) {
  const problems = [];
  const args = [...argv];
  if (args.shift() !== 'scope') return ['not a `rig scope` call'];
  const top = parseHelp(helpFor('scope'));
  if (args[0] === '--workspace') {
    if (!top.options.has('--workspace')) problems.push('`rig scope` does not list --workspace');
    args.splice(0, 2);
  }
  const [tier, verb] = [args.shift(), args.shift()];
  if (!parseHelp(helpFor(tier)).commands.has(verb)) return [...problems, `\`rig scope ${tier}\` has no command '${verb}'`];
  const help = parseHelp(helpFor(`${tier}-${verb}`));
  const operands = [];
  for (let i = 0; i < args.length; i++) {
    const t = args[i];
    if (!t.startsWith('--')) {
      operands.push(t);
      continue;
    }
    const opt = help.options.get(t);
    if (!opt) {
      problems.push(`\`rig scope ${tier} ${verb}\` does not list ${t}`);
      continue;
    }
    if (!opt.takesValue) continue;
    if (opt.variadic) {
      let n = 0;
      while (i + 1 < args.length && !args[i + 1].startsWith('-')) { // rig stops a variadic list at any option-like word, `-x` included
        i++;
        n++;
      }
      if (n === 0) problems.push(`${t} needs at least one value`);
    } else if (i + 1 >= args.length) problems.push(`${t} needs a value`);
    else i++;
  }
  if (operands.length !== help.operands) problems.push(`\`rig scope ${tier} ${verb}\` takes ${help.operands} operand(s), got ${operands.length}`);
  return problems;
}

/** Run every verb the adapter has through the fake rig, returning each `rig` argv it built. */
function recordEveryRigCall() {
  const calls = [];
  const env = { ENSEMBLE_OPENRIG_BIN: 'rig', ENSEMBLE_OPENRIG_MISSION: 'trd-a', ENSEMBLE_OPENRIG_WORKSPACE: '/work/space' };
  // the fake rig knows no --workspace; the argv is recorded as the adapter built it, and the fake gets it without
  const strip = (argv) => (argv[1] === '--workspace' ? [argv[0], ...argv.slice(3)] : argv);
  const b = backend(env, (exec) => (bin, argv, o) => {
    calls.push(argv);
    return exec(bin, strip(argv), o);
  });
  const a = b.create('First', 'one', 'bug').id;
  const c = b.create('Second', 'two').id;
  const d = b.create('Third', 'three').id;
  b.comment(a, 'a note');
  b.depAdd(c, a);
  b.depAdd(c, d); // two ids in one --execution-depends-on
  b.depRemove(c, a);
  b.depRemove(c, d); // the last edge: --clear-execution-depends-on
  b.labelOne(a, 'p1');
  b.labelMany(`${a},${c}`, 'x,y');
  b.update(a, JSON.stringify({ title: 'Renamed' }));
  b.setStatus(a, 'in_progress');
  b.setStatus(a, 'open');
  b.show(a);
  b.comments(a);
  b.list('all');
  b.ready();
  b.close(a, 'wontfix: not needed', 'abc1234');
  b.close(c);
  expect(SCOPE.main(['health'], env, (bin, argv) => {
    calls.push(argv);
    return JSON.stringify({ ok: true, missions: [] });
  })).toEqual({ status: 'ok' });
  return calls;
}

describe('every rig command the adapter runs exists, with the flags it passes (rig scope --help fixtures)', () => {
  let calls;
  beforeAll(() => {
    calls = recordEveryRigCall();
  });
  const commandOf = (argv) => {
    const a = argv.slice(1);
    if (a[0] === '--workspace') a.splice(0, 2);
    return a.slice(0, 2).join(' ');
  };
  const flagsUsedBy = (cmd) => new Set(calls.filter((a) => commandOf(a) === cmd).flatMap((a) => a.filter((t) => t.startsWith('--') && t !== '--workspace')));
  const idsAfter = (argv, flag) => {
    const out = [];
    for (let j = argv.indexOf(flag) + 1; j < argv.length && !argv[j].startsWith('--'); j++) out.push(argv[j]);
    return out;
  };

  test('the help fixtures are of a real `rig scope`, with the version recorded', () => {
    expect(helpText('VERSION')).toMatch(/^\d+\.\d+\.\d+ /);
    expect(parseHelp(helpText('slice-set')).options.get('--execution-depends-on')).toEqual({ takesValue: true, variadic: true });
    expect(parseHelp(helpText('slice-set')).options.get('--clear-execution-depends-on')).toEqual({ takesValue: false, variadic: false });
    expect(parseHelp(helpText('slice')).commands).toEqual(new Set(['ls', 'show', 'create', 'set', 'ship', 'close', 'move', 'progress', 'repair', 'stage', 'verified', 'approve', 'help']));
  });

  test('every argv the adapter built for every verb is valid for the command it names', () => {
    expect(calls.length).toBeGreaterThan(20);
    const bad = calls.map((argv) => ({ argv: argv.join(' '), problems: argvProblems(argv) })).filter((r) => r.problems.length > 0);
    expect(bad).toEqual([]);
  });

  test('the run covers each command the adapter calls, and the mutating flags: close, comment (progress), dependency set and clear', () => {
    const commands = new Set(calls.map(commandOf));
    expect([...commands].sort()).toEqual(['mission ls', 'slice close', 'slice create', 'slice ls', 'slice progress', 'slice set', 'slice show']);
    expect(flagsUsedBy('slice set')).toEqual(new Set(['--execution-depends-on', '--clear-execution-depends-on', '--json']));
    expect(flagsUsedBy('slice close')).toEqual(new Set(['--in-place', '--reason', '--note', '--json']));
    expect(flagsUsedBy('slice progress')).toEqual(new Set(['--add', '--section', '--json']));
    expect(flagsUsedBy('slice create')).toEqual(new Set(['--title', '--intent', '--json']));
    // two ids reached one --execution-depends-on, and the last removal used the clear flag
    const sets = calls.filter((a) => commandOf(a) === 'slice set');
    expect(sets.some((a) => a.includes('--execution-depends-on') && idsAfter(a, '--execution-depends-on').length === 2)).toBe(true);
    expect(sets.some((a) => a.includes('--clear-execution-depends-on'))).toBe(true);
    // The help text does not mark required options or "one of these" rules, so they are pinned here (rig fails a close with
    // no --reason, a progress with no --add, and a set with neither flag).
    for (const argv of calls.filter((a) => commandOf(a) === 'slice close')) expect(argv).toContain('--reason');
    for (const argv of calls.filter((a) => commandOf(a) === 'slice progress')) expect(argv).toContain('--add');
    for (const argv of sets) expect(argv.includes('--execution-depends-on') !== argv.includes('--clear-execution-depends-on')).toBe(true);
    // the global option goes before the tier, as `rig scope --help` documents
    expect(calls.every((a) => a[1] === '--workspace' && a[2] === '/work/space')).toBe(true);
  });

  describe('the check itself fails on what the real rig would reject', () => {
    const p = '/work/missions/trd-a/slices/01-a';
    test.each([
      [['scope', 'slice', 'set', p, '--clear-dependencies', '--json'], /does not list --clear-dependencies/],
      [['scope', 'slice', 'set', p, '--execution-depends-on', '--json'], /needs at least one value/],
      [['scope', 'slice', 'close', p, '--reason'], /--reason needs a value/],
      [['scope', 'slice', 'set', p, '--execution-depends-on', 'A.1', '-x', '--json'], /takes 1 operand\(s\), got 2/],
      [['scope', 'slice', 'close', '--in-place', '--json'], /takes 1 operand\(s\), got 0/],
      [['scope', 'slice', 'frobnicate', p, '--json'], /has no command 'frobnicate'/],
      [['scope', 'slice', 'progress', p, '--add', 'x', '--sections', 'Comments', '--json'], /does not list --sections/],
      [['scope', 'mission', 'ls', 'extra', '--json'], /takes 0 operand\(s\), got 1/],
    ])('%j', (argv, expected) => {
      expect(argvProblems(argv).join('; ')).toMatch(expected);
    });

    test('and accepts the calls it should', () => {
      expect(argvProblems(['scope', '--workspace', '/w', 'slice', 'set', p, '--execution-depends-on', 'A.1', 'A.2', '--json'])).toEqual([]);
      expect(argvProblems(['scope', 'slice', 'set', p, '--clear-execution-depends-on', '--json'])).toEqual([]);
      expect(argvProblems(['scope', 'slice', 'close', p, '--in-place', '--reason', 'delivered', '--note', 'a b', '--json'])).toEqual([]);
    });
  });
});

describe('a value that rig would read as an option cannot reach it (review of PR #808 head 0a65494d and 3f2a637d)', () => {
  test('a dependency id with a leading dash is not read from slice.yaml, and is refused on the way out', () => {
    expect(() => SCOPE.parseDependsOn('execution:\n  depends_on: ["-x"]\n')).toThrow(/not a plain id/);
    expect(() => SCOPE.parseDependsOn('execution:\n  depends_on:\n    - --json\n')).toThrow(/not a plain id/);
    // a rig that names the second slice `-x`: the id reaches setDeps from rig's own listing, not from slice.yaml
    const calls = [];
    const b = backend({}, (exec) => (bin, argv, o) => {
      calls.push(argv);
      const out = exec(bin, argv, o);
      if (!argv.includes('ls')) return out;
      const doc = JSON.parse(out);
      return JSON.stringify({ ...doc, slices: doc.slices.map((s) => (s.name.endsWith('-c') ? { ...s, id: '-x' } : s)) });
    });
    const a = b.create('A').id;
    b.create('C');
    expect(() => b.depAdd(a, '-x')).toThrow(/'-x' is not an id that can be passed to rig scope/);
    expect(calls.filter((argv) => argv.includes('set'))).toEqual([]);
  });

  test('a multi-line comment is one row: a `## ` line in it cannot start a section and hide later comments', () => {
    const b = backend();
    const id = b.create('A').id;
    b.comment(id, 'first line\n## Hijacked\nsecond line\r\nthird');
    b.comment(id, 'after');
    const progress = fs.readFileSync(path.join(slicePath(b, id), 'PROGRESS.md'), 'utf8');
    expect(progress).not.toMatch(/^## Hijacked/m);
    expect(b.comments(id).comments).toEqual([{ text: 'first line ## Hijacked second line third' }, { text: 'after' }]);
    expect(() => b.comment(id, ' \n ')).toThrow(/comment text is required/);
  });

  test('tracker.update with no fields, or an empty string, is refused (the other verbs\' missing arguments are in openrig-adapter-cli.test.js)', () => {
    const b = backend();
    const id = b.create('A').id;
    expect(() => b.update(id)).toThrow(/fields is required/);
    expect(() => b.update(id, '')).toThrow(/fields is required/);
  });
});

// ---- 2e. the resolver's own dispatch, with the openrig adapter (finding f7 of the review of PR #808) --------------------

describe('dispatchWorkGraphCapability with the openrig adapter (f7: the resolver passes the adapter directory on)', () => {
  const resolver = require('../lib/toolchain/work-graph-resolve');
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'openrig-resolver-bin-'));
  const sliceDir = path.join(bin, 'one');
  fs.mkdirSync(sliceDir);
  fs.writeFileSync(path.join(bin, 'rig'), `#!/usr/bin/env node
const args = process.argv.slice(2);
const dir = ${JSON.stringify(sliceDir)};
if (args[1] === 'slice' && args[2] === 'ls') console.log(JSON.stringify({ ok: true, slices: [{ id: 'M.1', name: '01-a', path: dir, mission: 'trd-a' }] }));
else if (args[1] === 'slice' && args[2] === 'show') console.log(JSON.stringify({ ok: true, slice: { id: 'M.1', name: '01-a', path: dir, frontmatter: { status: 'placeholder', intent: 'A' }, readme: '## Intent\\n\\nA\\n' } }));
else { console.error('unexpected: ' + args.join(' ')); process.exit(2); }
`, { mode: 0o755 });
  const resolved = { value: 'openrig', source: 'project', autoVia: null, origin: 'installed', dir: ADAPTER_DIR, manifest };
  const dispatch = (capability) => {
    const savedEnv = { ...process.env };
    process.env.ENSEMBLE_OPENRIG_BIN = path.join(bin, 'rig');
    process.env.ENSEMBLE_OPENRIG_MISSION = 'trd-a';
    return resolver.dispatchWorkGraphCapability(resolved, capability, {}, { source: 'project', cwd: bin }).finally(() => {
      process.env = savedEnv;
    });
  };

  test('work-graph.ready (an argv capability that names ${ADAPTER_DIR}) runs the adapter helper through the resolver', async () => {
    const r = await dispatch('work-graph.ready');
    expect(r.ok).toBe(true);
    expect(r.data.items.map((i) => i.id)).toEqual(['M.1']);
  });

  test('work-graph.plan and work-graph.graph-health (in-process modules) answer through the resolver', async () => {
    expect((await dispatch('work-graph.plan')).data.items.map((i) => i.id)).toEqual(['M.1']);
    expect((await dispatch('work-graph.graph-health')).data.status).toBe('healthy');
  });

  test('without adapterDir the argv capability cannot run: the resolver line the review asked about is load-bearing', async () => {
    const savedEnv = { ...process.env };
    process.env.ENSEMBLE_OPENRIG_BIN = path.join(bin, 'rig');
    try {
      const r = await resolver.dispatchWorkGraphCapability(resolved, 'work-graph.ready', {}, {
        source: 'project',
        cwd: bin,
        runCapabilityImpl: (m, cap, args, opts) => runCapability(m, cap, args, { ...opts, adapterDir: undefined }),
      });
      expect(r.ok).toBe(false);
    } finally {
      process.env = savedEnv;
    }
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

describeReal('every rig command the adapter runs is valid against the installed rig\'s own --help', () => {
  const liveHelp = (name) => {
    const [tier, verb] = name === 'scope' ? [] : name.split('-');
    const args = name === 'scope' ? ['scope'] : verb ? ['scope', tier, verb] : ['scope', tier];
    const r = spawnSync('rig', [...args, '--help'], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`rig ${args.join(' ')} --help failed: ${r.stderr}`);
    return r.stdout;
  };

  test('the argv the adapter builds for every verb names only commands and flags the installed rig lists', () => {
    const bad = recordEveryRigCall().map((argv) => ({ argv: argv.join(' '), problems: argvProblems(argv, liveHelp) })).filter((r) => r.problems.length > 0);
    expect(bad).toEqual([]);
  });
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
    fs.rmSync(root, { recursive: true, force: true });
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
    expect((await call('tracker.dep-add', { id: idB, dependsOnId: idA })).ok).toBe(true);
    expect((await call('tracker.show', { id: idB })).data).toMatchObject({ id: idB, title: 'Second', status: 'open' });

    // removing the only edge runs `rig scope slice set --clear-execution-depends-on` on the real rig (review of PR #808 head 3f2a637d)
    expect((await call('work-graph.ready')).data.items.map((i) => i.id)).toEqual([idA]);
    expect((await call('tracker.dep-remove', { id: idB, dependsOnId: idA })).ok).toBe(true);
    expect((await call('work-graph.ready')).data.items.map((i) => i.id)).toEqual([idA, idB]);
    expect((await call('tracker.dep-add', { id: idB, dependsOnId: idA })).ok).toBe(true);

    expect((await call('work-graph.ready')).data.items.map((i) => i.id)).toEqual([idA]);
    expect((await call('tracker.close', { id: idA })).data.status).toBe('closed');
    expect((await call('work-graph.ready')).data.items.map((i) => i.id)).toEqual([idB]);
    expect((await call('tracker.sync', {})).data.status).toBe('synced');
  }, 120000);
});

describeReal('the status words: the adapter reads each as the installed rig\'s own indexer does (sliceStatusBucket)', () => {
  // Ask the installed rig, not a copy of its rule: import its indexer in a child process and print its bucket for each word.
  const bucketsFromRig = (words) => {
    const bin = fs.realpathSync(spawnSync('which', ['rig'], { encoding: 'utf8' }).stdout.trim());
    let dir = path.dirname(bin);
    while (dir !== path.dirname(dir) && !fs.existsSync(path.join(dir, 'daemon', 'dist', 'domain', 'slices', 'slice-indexer.js'))) dir = path.dirname(dir);
    const indexer = path.join(dir, 'daemon', 'dist', 'domain', 'slices', 'slice-indexer.js');
    if (!fs.existsSync(indexer)) return null;
    const code = `import(${JSON.stringify(indexer)}).then((m) => console.log(JSON.stringify(${JSON.stringify(words)}.map((w) => m.sliceStatusBucket(w)))))`;
    const r = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8' });
    return r.status === 0 ? JSON.parse(r.stdout) : null;
  };

  test('the recorded table is what the installed rig answers, and the adapter agrees on every word (and on every join of the fragments)', () => {
    const fragments = ['done', 'ship', 'shipped', 'close', 'closed', 'block', 'blocked', 'park', 'parked', 'draft', 'pending', 'active', 'in-flight', 'promoted', 'wontfix', 'x'];
    const words = [...Object.keys(RIG_BUCKETS)];
    for (const f of fragments) {
      words.push(f, f.toUpperCase());
      for (const g of fragments) words.push(`${f}-${g}`, `${f}${g}`);
    }
    const live = bucketsFromRig(words);
    if (live === null) {
      console.warn('status-word conformance SKIPPED: the installed rig\'s slice-indexer.js was not found (set ENSEMBLE_REQUIRE_REAL_RIG=1 to fail instead)');
      expect(process.env.ENSEMBLE_REQUIRE_REAL_RIG).not.toBe('1');
      return;
    }
    const wrong = [];
    words.forEach((word, i) => {
      const expected = word.trim().toLowerCase() === 'in-flight' ? 'in_progress' : FROM_BUCKET[live[i]];
      if (adapterReading(word) !== expected) wrong.push({ word, rig: live[i], adapter: adapterReading(word) });
      if (word in RIG_BUCKETS && !(live[i] === RIG_BUCKETS[word] || (RIG_BUCKETS[word] === 'done' && live[i] === 'closed') || (RIG_BUCKETS[word] === 'closed' && live[i] === 'done'))) {
        wrong.push({ word, recorded: RIG_BUCKETS[word], rig: live[i] });
      }
    });
    expect(wrong).toEqual([]);
  });
});
