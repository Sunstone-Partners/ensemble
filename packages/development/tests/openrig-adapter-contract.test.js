'use strict';

/**
 * Review of PR #808 head 767abae1 (issue #811 round 4), two bugs of the kinds the adapter's own tests kept missing:
 *
 *   (a) a contract the schema or the runner enforces, which a test that calls `show()` directly never meets. The runner validates a
 *       capability's mapped output against the normalized schema (work-item.json: `priority` and `owner` are strings), and
 *       `tracker.update` stored whatever JSON it was given (`priority: 2`), so `tracker.show` of that slice failed in the runner.
 *   (b) an argument-validation order bug: `dep-add` compared its two ids before it checked either was there, so no ids at all
 *       reported "cannot depend on itself".
 *
 * So both are audited across the whole adapter, through the real entry (a spawned `openrig-scope.js`) and the real runner:
 *   1. CONTRACT: every field the adapter reads or writes, given each edge value (numbers, null, booleans, empty and blank strings,
 *      arrays, objects, unicode, a very long string), as hand-edited state (tracker.json and SPEC.md frontmatter) and through
 *      `tracker.update` and `tracker.create`; every capability that returns data must pass the runner's validation, or fail with
 *      the documented code. No test here calls `show()` or `update()` in process for what it asserts.
 *   2. ARGUMENTS: every verb, with no arguments, with each argument missing in turn and with each argument empty or blank:
 *      INVALID_ARG naming the first missing argument, before any `rig` call (the rig binary here does not exist, so a check that
 *      ran after a lookup would exit 1, not 3).
 */

const fs = require('fs');
const path = require('path');
const { cliWorld, ADAPTER_DIR, SCOPE, manifest } = require('./helpers/openrig-cli-world');

const EXIT = SCOPE.EXIT_CODES;
const LONG = 'x'.repeat(20000);

// The edge values every field is given. Names are the test titles.
const EDGE = [
  ['a number', 2],
  ['zero', 0],
  ['a fraction', 1.5],
  ['null', null],
  ['true', true],
  ['false', false],
  ['an empty string', ''],
  ['a blank string', '   '],
  ['an empty array', []],
  ['an array of strings', ['a', 'b']],
  ['an empty object', {}],
  ['an object', { a: 1 }],
  ['unicode', 'é✓ 日本語 😀'],
  ['a numeric string', '2'],
  ['a very long string', LONG],
];

/** What `show` must report for a hand-written value: a string or a finite number is read as text, anything else is no value. */
function textOf(value) {
  if (typeof value === 'string') return value.trim() === '' ? undefined : value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return undefined;
}

describe('CONTRACT: hand-edited state of any shape never makes a capability fail the runner\'s validation', () => {
  let w;
  const ids = []; // [source, label, value, id]
  beforeAll(() => {
    w = cliWorld();
    for (const [label, value] of EDGE) {
      // every field at once, in the adapter's own file
      const s = w.create(`sidecar ${label}`, 'about it');
      w.writeSidecar(s, { title: value, description: value, type: value, priority: value, owner: value, labels: value, status: value });
      ids.push(['tracker.json', label, value, s]);
      // every field, each as an element of the labels list
      const l = w.create(`labels ${label}`);
      w.writeSidecar(l, { labels: [value, 'kept'] });
      ids.push(['tracker.json labels', label, value, l]);
      // the same in SPEC.md frontmatter, where `rig scope` and people write numbers (`priority: 2`)
      const f = w.create(`frontmatter ${label}`);
      w.writeFrontmatter(f, { priority: value, owner: value, ensemble_type: value, labels: value });
      ids.push(['SPEC.md frontmatter', label, value, f]);
    }
  });

  test('tracker.show passes the runner for every edge value of every field, and priority and owner come out as strings or not at all', async () => {
    const bad = [];
    for (const [source, label, value, id] of ids) {
      const r = await w.viaRunner('tracker.show', { id });
      if (!r.ok) {
        bad.push(`${source} / ${label} (${id}): ${r.error.code}: ${r.error.message}`);
        continue;
      }
      const d = r.data;
      const sidecarAll = source === 'tracker.json';
      const own = source === 'tracker.json labels' ? undefined : textOf(value);
      if (sidecarAll || source === 'SPEC.md frontmatter') {
        if (d.priority !== own) bad.push(`${source} / ${label}: priority ${JSON.stringify(d.priority)}, expected ${JSON.stringify(own)}`);
        if (d.owner !== own) bad.push(`${source} / ${label}: owner ${JSON.stringify(d.owner)}, expected ${JSON.stringify(own)}`);
      }
      for (const key of ['title', 'type', 'description', 'priority', 'owner']) {
        if (d[key] !== undefined && typeof d[key] !== 'string') bad.push(`${source} / ${label}: ${key} is ${typeof d[key]}`);
      }
      // labels are the text elements of a list, in order: a boolean, a null, an array or an object is not a label (never "true" or "[object Object]")
      const texts = (list) => (Array.isArray(list) ? list.map(textOf).filter(Boolean) : []);
      const expectedLabels = [...new Set(source === 'tracker.json labels' ? texts([value, 'kept']) : texts(value))];
      if (JSON.stringify(d.labels) !== JSON.stringify(expectedLabels)) bad.push(`${source} / ${label}: labels ${JSON.stringify(d.labels)}, expected ${JSON.stringify(expectedLabels)}`);
      if (typeof d.title !== 'string' || d.title === '') bad.push(`${source} / ${label}: title ${JSON.stringify(d.title)}`);
    }
    expect(bad).toEqual([]);
  }, 300000);

  test('a numeric priority in frontmatter or tracker.json is shown as its string, and a text one exactly', async () => {
    const two = ids.find(([s, l]) => s === 'SPEC.md frontmatter' && l === 'a number')[3];
    expect((await w.viaRunner('tracker.show', { id: two })).data).toMatchObject({ priority: '2', owner: '2' });
    const uni = ids.find(([s, l]) => s === 'tracker.json' && l === 'unicode')[3];
    expect((await w.viaRunner('tracker.show', { id: uni })).data).toMatchObject({ priority: 'é✓ 日本語 😀', owner: 'é✓ 日本語 😀' });
    const zero = ids.find(([s, l]) => s === 'tracker.json' && l === 'zero')[3];
    expect((await w.viaRunner('tracker.show', { id: zero })).data).toMatchObject({ priority: '0' });
  }, 120000);

  test.each([
    ['tracker.list', { filter: 'all' }],
    ['work-graph.ready', {}],
    ['work-graph.plan', {}],
    ['work-graph.graph-health', {}],
  ])('%s over every one of those slices passes the runner', async (capability, args) => {
    // plan and graph-health are in-process modules: the work-graph resolver dispatches them, and ready (an argv capability) too
    const r = capability === 'tracker.list' ? await w.viaRunner(capability, args) : await w.viaResolver(capability, args);
    expect([capability, r.ok, r.ok ? '' : r.error.message]).toEqual([capability, true, '']);
    if (capability === 'work-graph.plan') for (const item of r.data.items) for (const key of ['title', 'priority']) if (item[key] !== undefined && item[key] !== null) expect(typeof item[key]).toBe('string');
    if (capability === 'work-graph.ready') {
      for (const item of r.data.items) {
        for (const key of ['title', 'priority']) if (item[key] !== undefined) expect(typeof item[key]).toBe('string');
      }
      expect(r.data.items.length).toBeGreaterThan(0);
    }
    if (capability === 'tracker.list') expect(r.data.items).toHaveLength(ids.length);
  }, 300000);

  test('tracker.comments and every other read verb of those slices pass the runner', async () => {
    const id = ids[0][3];
    for (const [capability, args] of [['tracker.comments', { id }], ['tracker.sync', {}], ['tracker.stage-export', {}]]) {
      const r = await w.viaRunner(capability, args);
      expect([capability, r.ok, r.ok ? '' : r.error.message]).toEqual([capability, true, '']);
    }
  }, 60000);
});

describe('CONTRACT: tracker.update stores only what tracker.show can then report', () => {
  const FIELDS = ['title', 'description', 'priority', 'owner'];
  // what the write side takes: a string for every field and, for priority, a finite number too (kept as its string);
  // null or a blank string clears a field (an empty title is refused); everything else is INVALID_ARG naming the field
  const takes = (field, v) => (typeof v === 'string' ? true : field === 'priority' && typeof v === 'number');
  const clears = (field, v) => v === null || (typeof v === 'string' && v.trim() === '');

  let w;
  beforeAll(() => {
    w = cliWorld();
  });

  test.each(FIELDS)('%s given each edge value, through the runner: accepted and then shown, cleared, or refused as INVALID_ARG naming the field', async (field) => {
    const bad = [];
    for (const [label, value] of EDGE) {
      const id = w.create(`${field} ${label}`, 'about it');
      const sidecar = path.join(w.sliceDir(id), 'tracker.json');
      const before = fs.existsSync(sidecar) ? fs.readFileSync(sidecar, 'utf8') : null;
      const r = await w.viaRunner('tracker.update', { id, fields: JSON.stringify({ [field]: value }) });
      const shown = await w.viaRunner('tracker.show', { id });
      if (!shown.ok) bad.push(`${label}: update ${r.ok ? 'accepted' : 'refused'}, but tracker.show then fails: ${shown.error.message}`);
      const emptyTitle = field === 'title' && (value === null || (typeof value === 'string' && value.trim() === ''));
      if (emptyTitle) {
        // an empty title is refused
        if (r.ok || !(r.error && r.error.exitName === 'INVALID_ARG')) bad.push(`${label}: an empty title must be INVALID_ARG, got ${JSON.stringify(r)}`);
      } else if (clears(field, value) || takes(field, value)) {
        if (!r.ok) bad.push(`${label}: refused: ${r.error.message}`);
        else if (!clears(field, value)) {
          const expected = typeof value === 'number' ? String(value) : value;
          if (shown.ok && shown.data[field] !== expected && !(field === 'title' && shown.data.title === expected)) bad.push(`${label}: shows ${JSON.stringify(shown.data[field])}, expected ${JSON.stringify(expected)}`);
        }
      } else {
        if (r.ok) bad.push(`${label}: a ${typeof value} was accepted`);
        else if (r.error.exitName !== 'INVALID_ARG' || !new RegExp(field).test(r.error.message)) bad.push(`${label}: refused as ${r.error.exitName}: ${r.error.message}`);
        const after = fs.existsSync(sidecar) ? fs.readFileSync(sidecar, 'utf8') : null;
        if (after !== before) bad.push(`${label}: a refused update wrote tracker.json`);
      }
    }
    expect(bad).toEqual([]);
  }, 300000);

  test('the finding: a numeric priority set through update is shown as a string, not a validation failure', async () => {
    const id = w.create('Numeric priority');
    expect((await w.viaRunner('tracker.update', { id, fields: JSON.stringify({ priority: 2, owner: 'sam' }) })).ok).toBe(true);
    const r = await w.viaRunner('tracker.show', { id });
    expect(r.ok).toBe(true);
    expect(r.data).toMatchObject({ priority: '2', owner: 'sam' });
    // what is stored is the string too, so nothing that reads tracker.json by hand meets a number where show says a string
    expect(JSON.parse(fs.readFileSync(path.join(w.sliceDir(id), 'tracker.json'), 'utf8'))).toMatchObject({ priority: '2', owner: 'sam' });
  }, 60000);

  test('plain text that is not an object is the description, whatever it looks like', async () => {
    const id = w.create('Plain text');
    for (const text of ['5', 'true', 'null', '[1,2]', 'é✓', LONG]) {
      expect((await w.viaRunner('tracker.update', { id, fields: text })).ok).toBe(true);
      const r = await w.viaRunner('tracker.show', { id });
      expect([text.length, r.ok]).toEqual([text.length, true]);
    }
  }, 120000);

  test('tracker.create with unicode and very long titles, descriptions and types passes the runner and reads back', async () => {
    for (const [title, description, type] of [['é✓ 日本語 😀', 'é✓', 'bug'], [LONG, LONG, 'feature'], ['a title', '', 'task']]) {
      const made = await w.viaRunner('tracker.create', { title, description, type });
      expect(made).toMatchObject({ ok: true });
      const r = await w.viaRunner('tracker.show', { id: made.data.id });
      expect(r.ok).toBe(true);
      expect(r.data.title).toBe(title);
      expect(r.data.type).toBe(type);
    }
  }, 120000);
});

describe('CONTRACT: the manifest maps every string field of the work item through asString where its source may be a number', () => {
  test.each(['tracker.show', 'work-graph.ready'])('%s maps priority with asString', (capability) => {
    const parse = manifest.capabilities[capability].parse;
    const spec = parse.map.priority || parse.arrayMap.items.item.priority;
    expect(spec).toMatchObject({ path: '$.priority', asString: true, optional: true });
  });
});

describe('ARGUMENTS: every verb names the first missing argument before it reads anything', () => {
  // [verb, required arguments in the order they are checked: [flag, stderr]]. `close` takes a reason and a commit, both optional.
  const REQUIRED = {
    show: [['id', /an id is required/]],
    comments: [['id', /an id is required/]],
    close: [['id', /an id is required/]],
    update: [['id', /an id is required/], ['fields', /fields is required/]],
    comment: [['id', /an id is required/], ['text', /comment text is required/]],
    'label-one': [['id', /an id is required/], ['label', /a label is required/]],
    label: [['id', /an id is required/], ['label', /a label is required/]],
    'dep-add': [['id', /an id is required/], ['depends-on', /a dependency id is required/]],
    'dep-remove': [['id', /an id is required/], ['depends-on', /a dependency id is required/]],
    'set-status': [['id', /an id is required/], ['status', /a status is required/]],
    create: [['title', /a title is required/]],
  };
  const VALID = { id: 'OPR.99.0.1.1', fields: '{"owner":"sam"}', text: 'a comment', label: 'x', 'depends-on': 'OPR.99.0.1.2', status: 'open', title: 'A task' };

  let w;
  beforeAll(() => {
    // no rig binary: a `rig` call made before the argument check would exit 1 (rig failed), never 3
    w = cliWorld({ ENSEMBLE_OPENRIG_BIN: path.join(ADAPTER_DIR, 'no-such-rig') });
  });

  // every verb with no arguments, and with each required argument missing, empty and blank in turn
  const cases = [];
  for (const [verb, required] of Object.entries(REQUIRED)) {
    cases.push([verb, 'no arguments at all', {}]);
    for (const [flag] of required) {
      const others = Object.fromEntries(required.filter(([f]) => f !== flag).map(([f]) => [f, VALID[f]]));
      cases.push([verb, `${flag} missing`, others]);
      cases.push([verb, `${flag} empty`, { ...others, [flag]: '' }]);
      cases.push([verb, `${flag} blank`, { ...others, [flag]: '   ' }]);
    }
  }

  test.each(cases)('%s with %s is INVALID_ARG naming the first missing argument, before any rig call', (verb, what, flags) => {
    // the first required argument that is absent, empty or blank is the one named
    const missing = REQUIRED[verb].find(([flag]) => flags[flag] === undefined || String(flags[flag]).trim() === '');
    const r = w.cli(verb, flags);
    expect(r.status).toBe(EXIT.INVALID_ARG);
    expect(r.stdout).toBe('');
    expect(r.stderr).toMatch(missing[1]);
  });

  test('create names the missing title even when the mission is missing too', () => {
    const r = w.cli('create', {}, { ENSEMBLE_OPENRIG_MISSION: '' });
    expect(r.status).toBe(EXIT.INVALID_ARG);
    expect(r.stderr).toMatch(/a title is required/);
  });

  test.each([
    ['a field it does not keep', { id: 'OPR.99.0.1.1', fields: '{"assignee":"x"}' }, /assignee/],
    ['a boolean priority', { id: 'OPR.99.0.1.1', fields: '{"priority":true}' }, /priority/],
    ['an object owner', { id: 'OPR.99.0.1.1', fields: '{"owner":{"a":1}}' }, /owner/],
    ['an empty title', { id: 'OPR.99.0.1.1', fields: '{"title":""}' }, /title/],
  ])('update with %s is refused before any lookup', (what, flags, stderr) => {
    const r = w.cli('update', flags);
    expect(r.status).toBe(EXIT.INVALID_ARG);
    expect(r.stderr).toMatch(stderr);
  });

  test('dep-add and dep-remove with neither id are not a self dependency', () => {
    for (const verb of ['dep-add', 'dep-remove']) {
      const r = w.cli(verb, {});
      expect(r.status).toBe(EXIT.INVALID_ARG);
      expect(r.stderr).toMatch(/an id is required/);
      expect(r.stderr).not.toMatch(/itself|depend on/);
    }
  });

  test('dep-add with an id and no depends-on names depends-on, not the id', () => {
    const r = w.cli('dep-add', { id: 'OPR.99.0.1.1' });
    expect(r.status).toBe(EXIT.INVALID_ARG);
    expect(r.stderr).toMatch(/a dependency id is required/);
  });

  test('a self dependency is still refused, once both ids are given', () => {
    const r = w.cli('dep-add', { id: 'OPR.99.0.1.1', 'depends-on': 'OPR.99.0.1.1' });
    expect(r.status).toBe(EXIT.INVALID_ARG);
    expect(r.stderr).toMatch(/cannot depend on itself/);
  });

  test('set-status checks its status before it looks the slice up', () => {
    const r = w.cli('set-status', { id: 'OPR.99.0.1.1' });
    expect(r.status).toBe(EXIT.INVALID_ARG);
    expect(r.stderr).toMatch(/a status is required/);
  });

  test('the verbs that take no required argument still run with none (list, ready, sync, stage-export, health)', () => {
    const ok = cliWorld();
    for (const verb of ['list', 'ready', 'sync', 'stage-export', 'health']) expect([verb, ok.cli(verb).status]).toEqual([verb, 0]);
  });
});
