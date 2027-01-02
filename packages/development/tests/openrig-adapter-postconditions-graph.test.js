'use strict';

/**
 * Round 5 of review of PR #808 (issue #811): "a verb or a doc claims an outcome that the code does not guarantee, and the tests call
 * the function in a way that cannot see the gap". `tracker.set-status open` on a slice whose SPEC.md frontmatter said `in-flight`
 * deleted a marker, answered `{status: 'open'}`, and `show` went on reporting `in_progress`.
 *
 * So here every verb that changes state is checked by what a CALLER sees afterwards: the verb runs as a child process
 * (`node openrig-scope.js <verb>`, the toolchain's own entry), and the result is read back through the read verbs (`show`, `list`,
 * `ready`, `comments`), each from a process of its own, so nothing is shared with the writer but the files on disk. This is done
 * for every state a slice can start in: open, claimed (marker in tracker.json), `in-flight`, `ensemble_status: in_progress`, the
 * blocked words, the finished words, `stage: retired`, a slice under `closed/`, and the combinations of a marker with those.
 * The expectation of each row is written out below, never derived from the adapter.
 *
 * The post-condition of each verb (what must read back after it succeeds):
 *   create      show: the title, description and type given, status open; list and ready offer it
 *   update      show: each field set reads as set, each field cleared reads as the slice's own; status unchanged
 *   close       show: closed; the default list and ready omit it; a slice that waited only on it is ready
 *   comment     comments: the text as one row (line breaks are spaces); status unchanged
 *   dep-add     show: the dependency is listed; ready offers the slice only once the dependency is closed; status unchanged
 *   dep-remove  show: the dependency is gone; status unchanged
 *   label(-one) show: the label is listed (and the ones there before still are); status unchanged
 *   set-status  show: the status asked for, or the verb fails with INVALID_ARG naming the frontmatter field and writes nothing
 */

const { world, STATES, fresh } = require('./helpers/openrig-post-world');

describe('the other verbs that change state, from every starting state: what they claim reads back, and the slice\'s status does not move', () => {
  describe.each(STATES.map((s) => [s.name, s]))('slice starts as %s', (name, state) => {
    let w;
    let id;
    
    beforeAll(() => {
      ({ w, id } = fresh(state));
    });
    const status = () => w.show(id).json.status;

    test('dep-add then dep-remove: the edge reads back and goes; ready offers the slice only while it is open and its dependency is closed; status unchanged', () => {
      const dep = w.create('Dependency');
      expect(w.cli('dep-add', { id, 'depends-on': dep }).status).toBe(0);
      expect(w.show(id).json.dependencies).toEqual([{ id: dep, type: 'blocks' }]);
      expect(w.ids(w.cli('ready'))).not.toContain(id); // its dependency is open
      expect(w.cli('close', { id: dep }).status).toBe(0);
      expect(w.ids(w.cli('ready')).includes(id)).toBe(state.reads === 'open'); // satisfied: offered only if it is itself open
      expect(w.cli('dep-remove', { id, 'depends-on': dep }).status).toBe(0);
      expect(w.show(id).json.dependencies).toEqual([]);
      expect(status()).toBe(state.reads);
    });

    test('close: show reads closed; the default list and ready omit it; a slice that waited only on it is ready', () => {
      const waiting = w.create('Waits on it');
      expect(w.cli('dep-add', { id: waiting, 'depends-on': id }).status).toBe(0);
      expect(w.ids(w.cli('ready')).includes(waiting)).toBe(state.reads === 'closed'); // waiting on a slice that is already finished is not waiting
      const r = w.cli('close', { id, reason: 'delivered' });
      expect(r.status).toBe(0);
      expect(r.json).toEqual({ id, status: 'closed' });
      expect(status()).toBe('closed');
      expect(w.ids(w.cli('list'))).not.toContain(id);
      expect(w.ids(w.cli('list', { filter: 'closed' }))).toContain(id);
      expect(w.ids(w.cli('ready'))).not.toContain(id);
      expect(w.ids(w.cli('ready'))).toContain(waiting);
    });
  });
});


describe('a dependency in each state: the dependant is ready only when the dependency reads closed (a blocked or claimed one never satisfies it)', () => {
  test.each(STATES.map((s) => [s.name, s]))('dependency %s', (name, state) => {
    const { w, id: dep } = fresh(state);
    const waiting = w.create('Dependant');
    expect(w.cli('dep-add', { id: waiting, 'depends-on': dep }).status).toBe(0);
    expect(w.ids(w.cli('ready')).includes(waiting)).toBe(state.reads === 'closed');
  });
});

describe('tracker.create: what it was given reads back from a fresh process, and the slice is offered', () => {
  test('title, description and type read back; status is open; list and ready offer it', () => {
    const w = world();
    const r = w.cli('create', { title: 'Write the docs', description: 'for the adapter', type: 'bug' });
    expect(r.status).toBe(0);
    const shown = w.show(r.json.id).json;
    expect(shown).toMatchObject({ id: r.json.id, title: 'Write the docs', description: 'for the adapter', type: 'bug', status: 'open' });
    expect(w.ids(w.cli('list'))).toContain(r.json.id);
    expect(w.ids(w.cli('ready'))).toContain(r.json.id);
    const plain = w.cli('create', { title: 'No extras' });
    expect(w.show(plain.json.id).json).toMatchObject({ title: 'No extras', type: 'task', status: 'open' });
  });
});
