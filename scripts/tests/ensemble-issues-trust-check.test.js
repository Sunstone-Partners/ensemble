/** The ensemble-issues poller's trust check (PR #800 / #804): fail closed on anything after the label. */
const { evaluate } = require('../../rigs/ensemble-issues/bin/trust-check');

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
