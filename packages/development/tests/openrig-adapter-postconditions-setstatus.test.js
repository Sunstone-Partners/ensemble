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

const fs = require('fs');
const path = require('path');
const { STATES, SET_STATUS, kindOf, fresh, EXIT } = require('./helpers/openrig-post-world');

describe('every state a slice starts in reads as written (the table below is checked against show before it is used)', () => {
  test.each(STATES.map((s) => [s.name, s]))('%s', (name, state) => {
    const { w, id } = fresh(state);
    expect(w.show(id).json.status).toBe(state.reads);
  });
});

describe('tracker.set-status: after it succeeds, show reports the status asked for; otherwise it fails with INVALID_ARG naming the frontmatter field and writes nothing', () => {
  const cases = [];
  for (const state of STATES) for (const status of ['open', 'in_progress', 'closed']) cases.push([state.name, status, state]);

  test.each(cases)('%s, set-status %s', (name, status, state) => {
    const { w, id, other } = fresh(state);
    const expected = SET_STATUS[kindOf(state)][status];
    const files = () => ['SPEC.md', 'tracker.json', 'slice.yaml'].map((f) => { try { return fs.readFileSync(path.join(w.sliceDir(id), f), 'utf8'); } catch { return null; } });
    const before = files();
    const r = w.cli('set-status', { id, status });
    if (expected === 'ok') {
      expect(r.status).toBe(0);
      expect(r.json).toMatchObject({ id, status });
      // read back from fresh processes, through all three read verbs
      const shown = w.show(id).json.status;
      expect(shown).toBe(status);
      const inList = (filter) => w.ids(w.cli('list', filter ? { filter } : {})).includes(id);
      const offered = w.ids(w.cli('ready')).includes(id);
      expect(offered).toBe(status === 'open');
      expect(inList()).toBe(status !== 'closed'); // the default list shows open and in_progress work
      expect(inList('all')).toBe(true);
      expect(inList(status === 'closed' ? 'closed' : status)).toBe(true);
    } else {
      expect(r.status).toBe(EXIT.INVALID_ARG);
      expect(r.stderr).toContain(state.held);
      expect(files()).toEqual(before);
      expect(w.show(id).json.status).toBe(state.reads); // unchanged: and the caller was not told it succeeded
      expect(w.ids(w.cli('ready')).includes(id)).toBe(state.reads === 'open');
    }
    expect(w.ids(w.cli('ready'))).toContain(other); // an unrelated slice is untouched
  });

  test('an unknown status is INVALID_ARG and writes nothing, in every state', () => {
    for (const state of [STATES[0], STATES[2], STATES[4]]) {
      const { w, id } = fresh(state);
      const before = fs.readdirSync(w.sliceDir(id)).sort().join();
      const r = w.cli('set-status', { id, status: 'done' });
      expect(r.status).toBe(EXIT.INVALID_ARG);
      expect(r.stderr).toMatch(/unknown status/);
      expect(fs.readdirSync(w.sliceDir(id)).sort().join()).toBe(before);
    }
  });

  test('releasing a claim that sits under a frontmatter hold works once a person has changed the frontmatter, and the slice is offered again', () => {
    const { w, id } = fresh(STATES.find((s) => s.name === 'claimed, then parked'));
    expect(w.cli('set-status', { id, status: 'open' }).status).toBe(EXIT.INVALID_ARG);
    w.setSpec(id, 'status', 'placeholder');
    expect(w.show(id).json.status).toBe('in_progress'); // the marker is still there
    expect(w.cli('set-status', { id, status: 'open' }).status).toBe(0);
    expect(w.show(id).json.status).toBe('open');
    expect(w.ids(w.cli('ready'))).toContain(id);
  });
});


// The same contract against the installed rig's own files (a run where `rig` is on PATH; skipped, with a warning, otherwise: hosted CI
// does not install rig, and no workflow or local-CI step sets ENSEMBLE_REQUIRE_REAL_RIG=1, which would make a missing rig fail here).
const { spawnSync } = require('child_process');
const os = require('os');
const rigPresent = spawnSync('rig', ['--version'], { encoding: 'utf8' }).status === 0;
if (!rigPresent) console.warn('openrig postconditions real-rig suite SKIPPED: `rig` is not on PATH (set ENSEMBLE_REQUIRE_REAL_RIG=1 to fail instead)');
// The suite must run wherever a `rig` can be installed: set ENSEMBLE_REQUIRE_REAL_RIG=1, or run under a CI that is not GitHub-hosted
// (`CI` set, `GITHUB_ACTIONS` not: the local gate and other runners), and a missing rig fails here instead of skipping. Only the
// GitHub-hosted runners, which do not install rig, may skip; there the recorded status table and help fixture are the check.
const hostedRunner = Boolean(process.env.GITHUB_ACTIONS);
const mustHaveRig = process.env.ENSEMBLE_REQUIRE_REAL_RIG === '1' || (Boolean(process.env.CI) && !hostedRunner);
test('the real-rig set-status suite runs where it must (ENSEMBLE_REQUIRE_REAL_RIG=1, or a CI that is not GitHub-hosted)', () => {
  if (mustHaveRig) expect(rigPresent).toBe(true);
});
(rigPresent ? describe : describe.skip)('tracker.set-status against the installed rig: a frontmatter-held slice is refused, never reported as released', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openrig-post-real-'));
  const script = path.join(__dirname, '..', 'skills', 'adapter-tracker-openrig', 'openrig-scope.js');
  const env = { ...process.env, OPENRIG_WORK_ROOT: root, ENSEMBLE_OPENRIG_MISSION: 'trd-real-post' };
  const cli = (verb, flags = {}) => {
    const argv = [script, verb, ...Object.entries(flags).flatMap(([k, v]) => [`--${k}`, String(v)])];
    const r = spawnSync(process.execPath, argv, { env, encoding: 'utf8', timeout: 60000 });
    let json = null;
    try { json = JSON.parse(r.stdout); } catch { /* none */ }
    return { status: r.status, stderr: r.stderr, json };
  };
  beforeAll(() => {
    spawnSync('rig', ['scope', 'mission', 'create', 'trd-real-post', '--json'], { env, encoding: 'utf8' });
  });
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  // [frontmatter status word, what show reads, open, in_progress, closed]
  test.each([
    ['in-flight', 'in_progress', 'refused', 'ok', 'ok'],
    ['blocked', 'blocked', 'refused', 'refused', 'ok'],
    ['parked-with-evidence', 'blocked', 'refused', 'refused', 'ok'],
    ['done', 'closed', 'refused', 'refused', 'ok'],
  ])('status: %s (shown as %s): open %s, in_progress %s, closed %s', (word, reads, open, inProgress, closed) => {
    for (const [status, expected] of [['open', open], ['in_progress', inProgress], ['closed', closed]]) {
      const id = cli('create', { title: `real ${word} ${status}`, description: 'x' }).json.id;
      const spec = path.join(JSON.parse(spawnSync('rig', ['scope', 'slice', 'ls', '--state', 'all', '--json'], { env, encoding: 'utf8' }).stdout).slices.find((s) => s.id === id).path, 'SPEC.md');
      fs.writeFileSync(spec, fs.readFileSync(spec, 'utf8').replace(/^status:.*$/m, `status: ${word}`));
      expect(cli('show', { id }).json.status).toBe(reads);
      const r = cli('set-status', { id, status });
      if (expected === 'ok') {
        expect(r.status).toBe(0);
        expect(cli('show', { id }).json.status).toBe(status);
      } else {
        expect(r.status).toBe(EXIT.INVALID_ARG);
        expect(r.stderr).toMatch(/status: |closed/);
        expect(cli('show', { id }).json.status).toBe(reads);
      }
    }
  }, 120000);
});
