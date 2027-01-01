/** The ensemble-issues poller's trust check (PR #800 / #804): fail closed on anything after the label. */
const { evaluate, check, fetchEdits, pages } = require('../../rigs/ensemble-issues/bin/trust-check');

const perms = { maint: 'admin', writer: 'write', stranger: 'read', other: 'none' };
const label = (actor, at, event = 'labeled') => ({ event, label: { name: 'darkship' }, actor: { login: actor }, created_at: at });
const base = () => ({
  issue: { state: 'open' },
  events: [label('maint', '2026-01-02T00:00:00Z')],
  comments: [],
  edits: [{ createdAt: '2026-01-01T00:00:00Z', editor: { login: 'stranger' } }],
  permissions: perms,
});
const run = (patch) => evaluate({ ...base(), ...patch });

describe('trust-check evaluate', () => {
  test('trusted: label by a maintainer, only older edits by the author', () => {
    expect(run({}).trusted).toBe(true);
  });
  test.each([
    ['closed issue', { issue: { state: 'closed' } }],
    ['no label event', { events: [] }],
    ['label by a reader', { events: [label('stranger', '2026-01-02T00:00:00Z')] }],
    ['label by a deleted actor', { events: [{ event: 'labeled', label: { name: 'darkship' }, actor: null, created_at: '2026-01-02T00:00:00Z' }] }],
    ['label removed afterwards', { events: [label('maint', '2026-01-02T00:00:00Z'), label('maint', '2026-01-03T00:00:00Z', 'unlabeled')] }],
  ])('untrusted: %s', (_n, patch) => expect(run(patch).trusted).toBe(false));

  test('only the last label event counts: a stranger relabel after a maintainer is untrusted', () => {
    expect(run({ events: [label('maint', '2026-01-02T00:00:00Z'), label('stranger', '2026-01-03T00:00:00Z')] }).trusted).toBe(false);
  });
  test('a title rename after the label by a stranger is untrusted; by a writer it is fine', () => {
    const rename = (who) => ({ event: 'renamed', actor: { login: who }, created_at: '2026-01-04T00:00:00Z' });
    expect(run({ events: [label('maint', '2026-01-02T00:00:00Z'), rename('stranger')] }).trusted).toBe(false);
    expect(run({ events: [label('maint', '2026-01-02T00:00:00Z'), rename('writer')] }).trusted).toBe(true);
  });
  test('a body edit after the label by a stranger or a deleted editor is untrusted, however many edits precede it', () => {
    const early = Array.from({ length: 60 }, (_, i) => ({ createdAt: `2025-12-${String((i % 28) + 1).padStart(2, '0')}T00:00:00Z`, editor: { login: 'stranger' } }));
    const late = (editor) => ({ createdAt: '2026-01-05T00:00:00Z', editor });
    expect(run({ edits: [...early, late({ login: 'stranger' })] }).trusted).toBe(false);
    expect(run({ edits: [...early, late(null)] }).trusted).toBe(false);
    expect(run({ edits: [...early, late({ login: 'writer' })] }).trusted).toBe(true);
  });
  test('a comment created or edited after the label by a stranger is untrusted', () => {
    const c = (user, created, updated) => ({ user: { login: user }, created_at: created, updated_at: updated });
    expect(run({ comments: [c('stranger', '2026-01-06T00:00:00Z', '2026-01-06T00:00:00Z')] }).trusted).toBe(false);
    expect(run({ comments: [c('stranger', '2026-01-01T00:00:00Z', '2026-01-07T00:00:00Z')] }).trusted).toBe(false);
    expect(run({ comments: [c('stranger', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')] }).trusted).toBe(true);
    expect(run({ comments: [c('writer', '2026-01-06T00:00:00Z', '2026-01-06T00:00:00Z')] }).trusted).toBe(true);
  });
});

describe('trust-check fails closed at equal timestamps', () => {
  const same = '2026-01-02T00:00:00Z';
  test('a stranger change in the same second as the label is untrusted: rename, body edit, comment', () => {
    expect(run({ events: [label('maint', same), { event: 'renamed', actor: { login: 'stranger' }, created_at: same }] }).trusted).toBe(false);
    expect(run({ edits: [{ createdAt: same, editor: { login: 'stranger' } }] }).trusted).toBe(false);
    expect(run({ comments: [{ user: { login: 'stranger' }, created_at: same, updated_at: same }] }).trusted).toBe(false);
  });
  test('a writer change in the same second is still fine', () => {
    expect(run({ edits: [{ createdAt: same, editor: { login: 'writer' } }] }).trusted).toBe(true);
  });
});

describe('trust-check fetch loops (through a fake gh, so pagination is exercised)', () => {
  /** A fake `gh api` that serves paged GraphQL edits and slurped REST pages, and records every call. */
  function fakeGh({ editPages, restPages, issue = { state: 'open' } }) {
    const calls = [];
    const ghJson = (args) => {
      calls.push(args);
      if (args[1] === 'graphql') {
        const cursor = (args.find((a) => /^c=/.test(a)) || '').slice(2) || null;
        const index = cursor ? Number(cursor.replace('cursor-', '')) : 0;
        const nodes = editPages[index];
        const more = index + 1 < editPages.length;
        return { data: { repository: { issue: { userContentEdits: { pageInfo: { hasNextPage: more, endCursor: `cursor-${index + 1}` }, nodes } } } } };
      }
      if (args.includes('--slurp')) return restPages[args[args.length - 1].split('/').pop()];
      return issue;
    };
    return { ghJson, calls };
  }
  const edit = (createdAt, login) => ({ createdAt, editor: { login } });

  test('fetchEdits follows the cursor to the last page, so a stranger edit on page 3 is seen', () => {
    const early = Array.from({ length: 50 }, () => edit('2025-12-01T00:00:00Z', 'writer'));
    const { ghJson, calls } = fakeGh({ editPages: [early, early, [edit('2026-01-05T00:00:00Z', 'stranger')]] });
    const nodes = fetchEdits('o', 'r', 7, ghJson);
    expect(nodes).toHaveLength(101);
    expect(calls).toHaveLength(3);
    expect(nodes[100].editor.login).toBe('stranger');
  });

  test('pages flattens the slurped array of pages into one list', () => {
    const { ghJson } = fakeGh({ editPages: [[]], restPages: { events: [[{ id: 1 }, { id: 2 }], [{ id: 3 }]] } });
    expect(pages('repos/o/r/issues/7/events', ghJson).map((e) => e.id)).toEqual([1, 2, 3]);
  });

  test('check reads every page of events, comments and edits: a stranger change on a later page makes the issue untrusted', () => {
    const labelEvent = label('maint', '2026-01-02T00:00:00Z');
    const mk = (editPages, comments) => fakeGh({
      editPages,
      restPages: { events: [[labelEvent], []], comments },
    });
    const permission = (login) => perms[login] || 'none';
    // everything trusted across pages
    let fake = mk([[edit('2025-12-01T00:00:00Z', 'stranger')], [edit('2026-01-03T00:00:00Z', 'writer')]], [[], []]);
    expect(check(7, 'o/r', { ghJson: fake.ghJson, permission }).trusted).toBe(true);
    // a stranger edit only on the second page of edits
    fake = mk([[edit('2025-12-01T00:00:00Z', 'stranger')], [edit('2026-01-03T00:00:00Z', 'stranger')]], [[], []]);
    expect(check(7, 'o/r', { ghJson: fake.ghJson, permission }).trusted).toBe(false);
    // a stranger comment only on the second page of comments
    const late = { user: { login: 'stranger' }, created_at: '2026-01-06T00:00:00Z', updated_at: '2026-01-06T00:00:00Z' };
    fake = mk([[]], [[], [late]]);
    expect(check(7, 'o/r', { ghJson: fake.ghJson, permission }).trusted).toBe(false);
  });

  // round 9: the test above serves `[[labelEvent], []]`, so a check() that read only the first events page passed it. Each case here puts the
  // disqualifying event on page 2 (page 1 alone is trusted), and mutating `pages` to return its first page fails all three.
  test.each([
    ['the label is removed on page 2', [label('maint', '2026-01-03T00:00:00Z', 'unlabeled')]],
    ['a stranger renames the title on page 2', [{ event: 'renamed', actor: { login: 'stranger' }, created_at: '2026-01-03T00:00:00Z' }]],
    ['a stranger relabels on page 2 (the last label event decides)', [label('stranger', '2026-01-03T00:00:00Z')]],
  ])('check reads page 2 of events: %s', (_n, later) => {
    const permission = (login) => perms[login] || 'none';
    const labelEvent = label('maint', '2026-01-02T00:00:00Z');
    const trustedAlone = fakeGh({ editPages: [[]], restPages: { events: [[labelEvent]], comments: [[]] } });
    expect(check(7, 'o/r', { ghJson: trustedAlone.ghJson, permission }).trusted).toBe(true);
    const fake = fakeGh({ editPages: [[]], restPages: { events: [[labelEvent], later], comments: [[]] } });
    expect(check(7, 'o/r', { ghJson: fake.ghJson, permission }).trusted).toBe(false);
  });
});

describe('trust-check evaluate: an unreadable timestamp fails closed (review of PR #800 head 66058c0a)', () => {
  const rename = (at) => ({ event: 'renamed', actor: { login: 'writer' }, created_at: at });
  const comment = (created, updated) => ({ user: { login: 'writer' }, created_at: created, updated_at: updated });
  const bad = [['missing', undefined], ['null', null], ['empty', ''], ['malformed', 'last tuesday'], ['not a date', '2026-13-45T99:00:00Z']];

  test.each(bad)('a %s timestamp on the darkship label event is untrusted', (_n, at) => {
    expect(run({ events: [label('maint', at)] }).trusted).toBe(false);
  });
  test.each(bad)('a %s timestamp on a rename event is untrusted, even when a writer renamed it', (_n, at) => {
    expect(run({ events: [label('maint', '2026-01-02T00:00:00Z'), rename(at)] }).trusted).toBe(false);
  });
  test.each(bad)('a %s timestamp on a body edit is untrusted, even when a writer edited it', (_n, at) => {
    expect(run({ edits: [{ createdAt: at, editor: { login: 'writer' } }] }).trusted).toBe(false);
  });
  test.each(bad)('a %s created_at or updated_at on a comment is untrusted, even when a writer wrote it', (_n, at) => {
    expect(run({ comments: [comment(at, '2026-01-01T00:00:00Z')] }).trusted).toBe(false);
    expect(run({ comments: [comment('2026-01-01T00:00:00Z', at)] }).trusted).toBe(false);
  });
  test('with every timestamp readable the same writer-made changes are still trusted', () => {
    expect(run({ events: [label('maint', '2026-01-02T00:00:00Z'), rename('2026-01-03T00:00:00Z')], comments: [comment('2026-01-04T00:00:00Z', '2026-01-04T00:00:00Z')] }).trusted).toBe(true);
  });
});
