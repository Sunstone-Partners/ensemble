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

const { STATES, fresh } = require('./helpers/openrig-post-world');

describe('the other verbs that change state, from every starting state: what they claim reads back, and the slice\'s status does not move', () => {
  describe.each(STATES.map((s) => [s.name, s]))('slice starts as %s', (name, state) => {
    let w;
    let id;
    let other;
    beforeAll(() => {
      ({ w, id, other } = fresh(state));
    });
    const status = () => w.show(id).json.status;

    test('update: each field set reads back as set, each cleared reads as the slice\'s own, status unchanged', () => {
      const own = w.show(id).json;
      expect(w.cli('update', { id, fields: JSON.stringify({ title: 'New title', description: 'New words', priority: 2, owner: 'ann' }) }).status).toBe(0);
      const set = w.show(id).json;
      expect(set).toMatchObject({ title: 'New title', description: 'New words', priority: '2', owner: 'ann', status: state.reads });
      expect(w.cli('update', { id, fields: JSON.stringify({ description: null, priority: '', owner: null }) }).status).toBe(0);
      const cleared = w.show(id).json;
      expect(cleared.priority).toBe(own.priority);
      expect(cleared.owner).toBe(own.owner);
      expect(cleared.title).toBe('New title');
      expect(cleared.status).toBe(state.reads);
    });

    test('comment: the text reads back as one row in comments; status unchanged', () => {
      expect(w.cli('comment', { id, text: 'first line\n## not a heading\nlast' }).status).toBe(0);
      expect(w.cli('comment', { id, text: 'second' }).status).toBe(0);
      const rows = w.cli('comments', { id }).json.comments.map((c) => c.text);
      expect(rows).toEqual(['first line ## not a heading last', 'second']);
      expect(status()).toBe(state.reads);
    });

    test('label-one and label: every label given reads back, the earlier ones stay; status unchanged', () => {
      expect(w.cli('label-one', { id, label: 'one' }).status).toBe(0);
      expect(w.cli('label', { id: `${id},${other}`, label: 'two,three' }).status).toBe(0);
      expect(w.show(id).json.labels).toEqual(['one', 'two', 'three']);
      expect(w.show(other).json.labels).toEqual(['two', 'three']);
      expect(status()).toBe(state.reads);
    });

  });
});
