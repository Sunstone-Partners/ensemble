'use strict';

const { extractPrdContext, extractReqPriorities } = require('../lib/prd-parser');

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const MINIMAL_PRD = `
# REQ-001 — HTTP command ingress

The system MUST accept commands via HTTP POST to a Phoenix endpoint.

**AC-001-1:** Given a valid JSON command payload, When the POST request is received at \`/api/commands\`, Then the system dispatches the command to the CommandRouter and returns a 202 response.

**AC-001-2:** Given an invalid JSON payload, When the POST request is received, Then the system returns a 400 response with an error message.

# REQ-002 — Event persistence

All domain events MUST be persisted to the event store before acknowledgement.

**AC-002-1:** Given a validated command, When the aggregate processes the command, Then the resulting events are appended to the event store stream before the response is returned.
`.trim();

const PRD_WITH_INFRA = `
# INFRA-001 — Database schema

Infrastructure requirements for the persistence layer.

# REQ-003 — Projection rebuild

Projection handlers MUST rebuild their read models from the event store on startup.

**AC-003-1:** Given a projection handler that has no stored checkpoint, When it starts, Then it replays all events from the beginning of the stream.
`.trim();

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('extractPrdContext', () => {
  test('returns empty context for empty/null input', () => {
    expect(extractPrdContext('')).toEqual({ requirements: {}, acs: {} });
    expect(extractPrdContext(null)).toEqual({ requirements: {}, acs: {} });
    expect(extractPrdContext(undefined)).toEqual({ requirements: {}, acs: {} });
  });

  test('parses REQ-NNN requirements with title', () => {
    const ctx = extractPrdContext(MINIMAL_PRD);
    expect(ctx.requirements['REQ-001']).toBeDefined();
    expect(ctx.requirements['REQ-001'].id).toBe('REQ-001');
    expect(ctx.requirements['REQ-001'].title).toBe('HTTP command ingress');
    expect(ctx.requirements['REQ-001'].text).toContain('MUST accept commands via HTTP POST');
  });

  test('parses AC-NNN-N acceptance criteria with Given/When/Then', () => {
    const ctx = extractPrdContext(MINIMAL_PRD);
    expect(ctx.acs['AC-001-1']).toBeDefined();
    expect(ctx.acs['AC-001-1'].reqId).toBe('REQ-001');
    expect(ctx.acs['AC-001-1'].given).toBe('a valid JSON command payload');
    expect(ctx.acs['AC-001-1'].when).toBe('the POST request is received at `/api/commands`');
    expect(ctx.acs['AC-001-1'].then).toBe('the system dispatches the command to the CommandRouter and returns a 202 response');
  });

  test('collects acIds in requirement entry in document order', () => {
    const ctx = extractPrdContext(MINIMAL_PRD);
    expect(ctx.requirements['REQ-001'].acIds).toEqual(['AC-001-1', 'AC-001-2']);
  });

  test('parses multiple requirements', () => {
    const ctx = extractPrdContext(MINIMAL_PRD);
    expect(ctx.requirements['REQ-002']).toBeDefined();
    expect(ctx.requirements['REQ-002'].acIds).toEqual(['AC-002-1']);
  });

  test('acEntry.text contains full Given/When/Then prose', () => {
    const ctx = extractPrdContext(MINIMAL_PRD);
    expect(ctx.acs['AC-001-1'].text).toContain('Given');
    expect(ctx.acs['AC-001-1'].text).toContain('When');
    expect(ctx.acs['AC-001-1'].text).toContain('Then');
  });

  test('handles INFRA/ARCH non-PRD tokens without crashing', () => {
    const ctx = extractPrdContext(PRD_WITH_INFRA);
    expect(ctx.requirements['REQ-003']).toBeDefined();
    expect(ctx.requirements['INFRA-001']).toBeUndefined();
  });

  test('requirement text strips markdown formatting', () => {
    const ctx = extractPrdContext(MINIMAL_PRD);
    // Bold markers should be stripped from text
    expect(ctx.requirements['REQ-001'].text).not.toContain('**');
  });

  test('ac.given/when/then handles missing parts gracefully', () => {
    const partial = `
# REQ-99 — Partial AC

**AC-99-1:** Given a thing, Then it should happen.
`;
    const ctx = extractPrdContext(partial);
    expect(ctx.acs['AC-99-1'].given).toBe('a thing');
    expect(ctx.acs['AC-99-1'].when).toBe('');
    expect(ctx.acs['AC-99-1'].then).toBe('it should happen');
  });

  // Real bead text read "Then a `<stem>-spec", cut off at the ".yaml" of the file name, so the
  // builder was handed half a criterion. The clause runs to the end of the criterion.
  test('a Then clause containing a period (file name, version, sentence) is kept whole', () => {
    const prd = `
# REQ-7 — Spec files

**AC-7-1:** Given a feature, When the generator runs, Then a \`<stem>-spec.yaml\` file exists next to the source, and version 1.2 of the schema is used. Nothing else is written.
`;
    const ac = extractPrdContext(prd).acs['AC-7-1'];
    expect(ac.then).toBe(
      'a `<stem>-spec.yaml` file exists next to the source, and version 1.2 of the schema is used. Nothing else is written'
    );
    expect(ac.when).toBe('the generator runs');
    expect(ac.given).toBe('a feature');
  });

  test('a Given clause containing a comma is not cut at it', () => {
    const prd = `
# REQ-8 — Reports

**AC-8-1:** Given a pair completed through two runs, one resumed, When the report is generated, Then every run is listed.
`;
    const ac = extractPrdContext(prd).acs['AC-8-1'];
    expect(ac.given).toBe('a pair completed through two runs, one resumed');
    expect(ac.when).toBe('the report is generated');
    expect(ac.then).toBe('every run is listed');
  });

  test('sub-heading words are not glued onto the requirement text', () => {
    const prd = `
# REQ-9 — Identification of the pair

The report names the PRD and the TRD it covers.

#### Placement and naming

**AC-9-1:** Given a pair, When the report is generated, Then it names both files.
`;
    const req = extractPrdContext(prd).requirements['REQ-9'];
    expect(req.text).toContain('names the PRD and the TRD');
    expect(req.text).not.toMatch(/Placement and naming/);
  });

  test('requirement and ac ids are normalized to uppercase', () => {
    const ctx = extractPrdContext(MINIMAL_PRD);
    // IDs are stored uppercase regardless of input case
    expect(ctx.requirements['REQ-001']).toBeDefined();
    expect(ctx.acs['AC-001-1']).toBeDefined();
    // Lowercase variants are not stored
    expect(ctx.requirements['req-001']).toBeUndefined();
    expect(ctx.acs['ac-001-1']).toBeUndefined();
  });
});

describe('extractReqPriorities', () => {
  const REAL_WORLD_PRD = `
### REQ-011: Dependency Source Priority

**Priority:** Must | **Complexity:** Medium | [RISK: existing Beads graph may diverge]

#### REQ-012: Something Should-priority

**Priority:** Should | **Complexity:** Low

#### REQ-013: No priority line at all

Just prose, no Priority line here.

### REQ-014: Won't-priority variant

**Priority:** Won't | **Complexity:** Low
`.trim();

  test('returns empty array for empty/null input', () => {
    expect(extractReqPriorities('')).toEqual([]);
    expect(extractReqPriorities(null)).toEqual([]);
    expect(extractReqPriorities(undefined)).toEqual([]);
  });

  test('matches H3/H4 "### REQ-NNN:" heading style with colon separator', () => {
    const reqs = extractReqPriorities(REAL_WORLD_PRD);
    const ids = reqs.map((r) => r.id);
    expect(ids).toEqual(['REQ-011', 'REQ-012', 'REQ-013', 'REQ-014']);
  });

  test('reads Must/Should priority from a dedicated **Priority:** line', () => {
    const reqs = extractReqPriorities(REAL_WORLD_PRD);
    const byId = Object.fromEntries(reqs.map((r) => [r.id, r.priority]));
    expect(byId['REQ-011']).toBe('Must');
    expect(byId['REQ-012']).toBe('Should');
  });

  test('a REQ with no Priority line resolves to null', () => {
    const reqs = extractReqPriorities(REAL_WORLD_PRD);
    const byId = Object.fromEntries(reqs.map((r) => [r.id, r.priority]));
    expect(byId['REQ-013']).toBeNull();
  });

  test("normalizes Won't/Wont variants to \"Won't\"", () => {
    const reqs = extractReqPriorities(REAL_WORLD_PRD);
    const byId = Object.fromEntries(reqs.map((r) => [r.id, r.priority]));
    expect(byId['REQ-014']).toBe("Won't");
  });

  test('does not match the legacy "# REQ-NNN — Title" em-dash heading style', () => {
    const reqs = extractReqPriorities(MINIMAL_PRD);
    expect(reqs).toEqual([]);
  });

  // Regression: beads:ensemble:br-mvaw. MoSCoW priority inline in the heading
  // (the shape create-trd emits, and the one
  // docs/PRD/PRD-2026-82b6a138-pr-review-cycle-time.md uses for all 25 REQs)
  // resolved to priority: null, so completion-verification Step 3's
  // Must/Should gate was vacuous and the skill reported a clean 0-gap pass.
  const INLINE_TAG_PRD = `
### REQ-001: One shared review procedure (Must)

Body prose.

### REQ-010: Explicit overrides never relabel (Should)

Body prose.

#### REQ-017: Truthful completion messaging (Must) [RISK: weakens a human checkpoint, so the record must be unambiguous]

Body prose.

### REQ-018: Delivered in phases [Could]

Body prose.

### REQ-019: Deferred work (Wont)

Body prose.

### REQ-020: No tag at all

Body prose.
`.trim();

  test('reads a MoSCoW priority written inline as "(Must)" at the end of the heading', () => {
    const byId = Object.fromEntries(extractReqPriorities(INLINE_TAG_PRD).map((r) => [r.id, r.priority]));
    expect(byId['REQ-001']).toBe('Must');
  });

  test('reads "(Should)" and bracketed "[Could]" inline tags', () => {
    const byId = Object.fromEntries(extractReqPriorities(INLINE_TAG_PRD).map((r) => [r.id, r.priority]));
    expect(byId['REQ-010']).toBe('Should');
    expect(byId['REQ-018']).toBe('Could');
  });

  test('reads an inline tag when a "[RISK: ...]" suffix follows it', () => {
    const byId = Object.fromEntries(extractReqPriorities(INLINE_TAG_PRD).map((r) => [r.id, r.priority]));
    expect(byId['REQ-017']).toBe('Must');
  });

  test("normalizes the unapostrophised inline tag '(Wont)' to \"Won't\"", () => {
    const byId = Object.fromEntries(extractReqPriorities(INLINE_TAG_PRD).map((r) => [r.id, r.priority]));
    expect(byId['REQ-019']).toBe("Won't");
  });

  test('canonicalizes a lower/upper-case priority tag to the documented spelling', () => {
    const prd = [
      '### REQ-001: Lowercase tag (must)',
      '### REQ-002: Uppercase tag [SHOULD]',
      "### REQ-003: Mixed case (Won'T)",
      '### REQ-004: Could (COULD)',
    ].join('\n');
    const byId = Object.fromEntries(extractReqPriorities(prd).map((r) => [r.id, r.priority]));
    expect(byId['REQ-001']).toBe('Must');
    expect(byId['REQ-002']).toBe('Should');
    expect(byId['REQ-003']).toBe("Won't");
    expect(byId['REQ-004']).toBe('Could');
  });

  test('a heading with neither an inline tag nor a Priority line still resolves to null', () => {
    const byId = Object.fromEntries(extractReqPriorities(INLINE_TAG_PRD).map((r) => [r.id, r.priority]));
    expect(byId['REQ-020']).toBeNull();
  });

  test('does not misread a title word or an FR ref as a priority tag', () => {
    const prd = [
      '### REQ-001: Completion contract must be truthful (Must)',
      '### REQ-002: What the reviewer must say',
      '### REQ-003: Message should arrive',
      '### REQ-004: The Must have list',
      '### REQ-005: Titles ending in won\'t',
      '#### REQ-006 (FR1.1): Dashboard spawns in terminal',
    ].join('\n');
    const reqs = extractReqPriorities(prd);
    const byId = Object.fromEntries(reqs.map((r) => [r.id, r.priority]));
    expect(reqs.map((r) => r.id)).toEqual(['REQ-001', 'REQ-002', 'REQ-003', 'REQ-004', 'REQ-005', 'REQ-006']);
    expect(byId['REQ-001']).toBe('Must');
    expect(['REQ-002', 'REQ-003', 'REQ-004', 'REQ-005', 'REQ-006'].every((id) => byId[id] === null)).toBe(true);
  });

  test('a dedicated **Priority:** line still works when the heading has no tag', () => {
    const prd = ['### REQ-001: Inline only (Must)', '', 'Prose.', '', '### REQ-002: Line only', '', '**Priority:** Should | **Complexity:** Low'].join('\n');
    const byId = Object.fromEntries(extractReqPriorities(prd).map((r) => [r.id, r.priority]));
    expect(byId['REQ-001']).toBe('Must');
    expect(byId['REQ-002']).toBe('Should');
  });

  test('canonicalizes the case of a **Priority:** line value', () => {
    const prd = ['### REQ-001: Upper', '', '**Priority:** MUST', '', '### REQ-002: Lower', '', '**Priority:** should', '', "### REQ-003: Lower won't", '', "**Priority:** WON'T"].join('\n');
    const byId = Object.fromEntries(extractReqPriorities(prd).map((r) => [r.id, r.priority]));
    expect(byId['REQ-001']).toBe('Must');
    expect(byId['REQ-002']).toBe('Should');
    expect(byId['REQ-003']).toBe("Won't");
  });

  test('the inline-tag PRD in docs/PRD resolves every REQ to a gatable priority', () => {
    // The reported failing case end to end: pre-fix this returned 25 entries,
    // all null. Step 3 is only a real gate while the filter is non-empty.
    const fs = require('fs');
    const path = require('path');
    const prdPath = path.join(__dirname, '..', '..', '..', 'docs', 'PRD', 'PRD-2026-82b6a138-pr-review-cycle-time.md');
    const reqs = extractReqPriorities(fs.readFileSync(prdPath, 'utf8'));
    expect(reqs.length).toBeGreaterThan(0);
    expect(reqs.every((r) => r.priority === 'Must' || r.priority === 'Should')).toBe(true);
    expect(reqs.find((r) => r.id === 'REQ-001').priority).toBe('Must');
    expect(reqs.find((r) => r.id === 'REQ-010').priority).toBe('Should');
  });
});

describe('one REQ heading grammar for sections and the priority scan (issue #822 f3)', () => {
  const HEADINGS = ['### REQ-001: One (Must)', '### REQ-002 (Must)', '### REQ-003 - Three (Should)', '### REQ-004 Four (Must)', '#### REQ-005', '### REQ-006-Six (Must)'];
  const md = HEADINGS.map((h, i) => `${h}\n\n- AC-00${i + 1}-1: criterion ${i + 1}\n`).join('\n');

  test('every REQ the priority scan finds has a section holding only its own criteria', () => {
    const { requirements } = extractPrdContext(md);
    for (const { id } of extractReqPriorities(md)) {
      const n = Number(id.slice(4));
      expect(requirements[id]).toBeDefined();
      expect(requirements[id].acIds).toEqual([`AC-00${n}-1`]);
    }
    expect(Object.keys(requirements)).toEqual(['REQ-001', 'REQ-002', 'REQ-003', 'REQ-004', 'REQ-005', 'REQ-006']);
  });

  test('a parenthesised-priority heading ends the section before it (the reproduction)', () => {
    const { requirements } = extractPrdContext('### REQ-001: One (Must)\n\n- AC-001-1: a\n\n### REQ-002 (Must)\n\n- AC-002-1: b\n');
    expect(requirements['REQ-001'].acIds).toEqual(['AC-001-1']);
    expect(requirements['REQ-002'].acIds).toEqual(['AC-002-1']);
  });

  test('a sub-numbered id is not a REQ heading in either grammar', () => {
    const doc = '### REQ-001: One (Must)\n\n### REQ-1.2 (Must)\n';
    expect(extractReqPriorities(doc).map((r) => r.id)).toEqual(['REQ-001']);
    expect(Object.keys(extractPrdContext(doc).requirements)).toEqual(['REQ-001']);
  });
});

describe('what the widened REQ heading grammar does with each shape (issue #825)', () => {
  const must = (md) => extractReqPriorities(md).filter((r) => r.priority === 'Must').map((r) => r.id);
  const REAL = '### REQ-001: Real (Must)\n\n- AC-001-1: the real criterion\n\n';

  test.each([
    ['the same id repeated with a colon', `${REAL}### REQ-001: Again\n\nprose\n`],
    ['the same id repeated without a colon', `${REAL}### REQ-001 Notes\n\nprose\n`],
    ['the same id repeated in another case', `${REAL}### req-001 notes\n\nprose\n`],
    ['the same id repeated at a deeper level', `${REAL}#### REQ-001 Notes\n\nprose\n`],
  ])('%s keeps the first section, its title and its criteria', (_name, md) => {
    const r = extractPrdContext(md).requirements['REQ-001'];
    expect(r.title).toBe('Real (Must)');
    expect(r.acIds).toEqual(['AC-001-1']);
    expect(must(md)).toContain('REQ-001');
  });

  test('criteria under a repeated heading join the first section and never another REQ', () => {
    const md = `${REAL}### REQ-002: Other (Must)\n\n- AC-002-1: other\n\n### REQ-001 More\n\n- AC-001-2: added later\n`;
    const { requirements } = extractPrdContext(md);
    expect(requirements['REQ-001'].acIds).toEqual(['AC-001-1', 'AC-001-2']);
    expect(requirements['REQ-002'].acIds).toEqual(['AC-002-1']);
  });

  test('a heading-looking line inside a code fence is not a heading, in either grammar', () => {
    const md = `${REAL}\`\`\`md\n### REQ-001 Example (Should)\n### REQ-009 (Must)\n- AC-009-1: example only\n\`\`\`\n\n~~~\n### REQ-008 (Must)\n~~~\n`;
    const { requirements } = extractPrdContext(md);
    expect(Object.keys(requirements)).toEqual(['REQ-001']);
    expect(requirements['REQ-001'].title).toBe('Real (Must)');
    expect(extractReqPriorities(md).map((r) => r.id)).toEqual(['REQ-001']);
  });

  test('a longer fence is closed only by a fence at least as long', () => {
    const md = `${REAL}\`\`\`\`md\n\`\`\`\n### REQ-009 (Must)\n\`\`\`\`\n\n### REQ-002 (Must)\n`;
    expect(Object.keys(extractPrdContext(md).requirements)).toEqual(['REQ-001', 'REQ-002']);
  });

  test.each([
    ['a blockquote', '> ### REQ-009 (Must)'],
    ['a table row', '| REQ-009 | (Must) |'],
    ['a list item', '- REQ-009 (Must)'],
    ['a deeper heading level', '##### REQ-009 (Must)'],
    ['a sub-numbered id', '### REQ-9.1 (Must)'],
    ['an id inside a longer word', '### REQ-9a (Must)'],
  ])('%s is not a REQ heading: it opens no section and is not read as a REQ', (_name, line) => {
    const md = `${REAL}${line}\n\n- AC-009-1: stays in the section above\n`;
    expect(Object.keys(extractPrdContext(md).requirements)).toEqual(['REQ-001']);
    expect(extractReqPriorities(md).map((r) => r.id)).toEqual(['REQ-001']);
  });

  test('trailing whitespace and CRLF line endings do not hide a Must REQ', () => {
    const md = '### REQ-001: One (Must)  \r\n\r\n- AC-001-1: a\r\n\r\n### REQ-002 (Must)\t\r\n\r\n- AC-002-1: b\r\n';
    expect(must(md)).toEqual(['REQ-001', 'REQ-002']);
    const { requirements } = extractPrdContext(md);
    expect(requirements['REQ-001'].acIds).toEqual(['AC-001-1']);
    expect(requirements['REQ-002'].acIds).toEqual(['AC-002-1']);
    expect(requirements['REQ-002'].title).toBe('(Must)');
  });

  test('an id in another case is read as the same id', () => {
    const md = '### req-001: One (must)\n\n- AC-001-1: a\n';
    expect(must(md)).toEqual(['REQ-001']);
    expect(extractPrdContext(md).requirements['REQ-001'].acIds).toEqual(['AC-001-1']);
  });
});


describe('fenced and quoted lines never name a criterion, a heading or a priority (issue #827 f1)', () => {
  const HEAD = '### REQ-001: Real (Must)\n\n- AC-001-1: the real criterion\n\n';
  const TAIL = '\n- AC-001-2: another real criterion\n\n### REQ-002: Next (Must)\n\n- AC-002-1: next\n';
  const acs = (md, id = 'REQ-001') => extractPrdContext(md).requirements[id].acIds;
  const PHANTOM = ['- AC-001-9: only an example', '**AC-001-8**: only an example', 'AC-001-7: only an example', '### REQ-009 (Must)'];

  test.each([
    ['a backtick fence', '```', '```'],
    ['a tilde fence', '~~~', '~~~'],
    ['a fence with an info string', '```markdown title="x"', '```'],
    ['a longer fence', '````md', '````'],
    ['a fence indented one space', ' ```', ' ```'],
    ['a fence indented three spaces', '   ~~~', '   ~~~'],
    ['a tilde fence with an info string', '~~~ yaml', '~~~'],
    ['a fence in a blockquote', '> ```', '> ```', '> '],
    ['a fence in a nested blockquote', '> > ```', '> > ```', '> > '],
    ['a fence opened on a list item line', '- ```', '  ```'],
    ['a fence in a numbered list item', '1. item\n   ```', '   ```'],
    ['a fence indented four spaces under a list item', '- item\n\n    ```', '    ```'],
  ])('%s hides its lines from criteria and headings', (_n, open, close, prefix = '') => {
    const inner = PHANTOM.map((l) => `${prefix}${l}`).join('\n');
    const md = `${HEAD}${open}\n${inner}\n${close}\n${TAIL}`;
    expect(acs(md)).toEqual(['AC-001-1', 'AC-001-2']);
    expect(Object.keys(extractPrdContext(md).acs).sort()).toEqual(['AC-001-1', 'AC-001-2', 'AC-002-1']);
    expect(Object.keys(extractPrdContext(md).requirements)).toEqual(['REQ-001', 'REQ-002']);
    expect(extractReqPriorities(md).map((r) => r.id)).toEqual(['REQ-001', 'REQ-002']);
  });

  test('a fence never closed is read as plain text, so it cannot hide a later Must REQ (PR #815 review round 6)', () => {
    const md = '### REQ-001: A (Must)\n\n- **AC-001-1**: one\n\n```\n\n### REQ-002: B (Must)\n\n- **AC-002-1**: two\n\n### REQ-003: C (Must)\n\n- **AC-003-1**: three\n';
    expect(extractReqPriorities(md)).toEqual([{ id: 'REQ-001', priority: 'Must' }, { id: 'REQ-002', priority: 'Must' }, { id: 'REQ-003', priority: 'Must' }]);
    expect(Object.keys(extractPrdContext(md).requirements)).toEqual(['REQ-001', 'REQ-002', 'REQ-003']);
    expect(require('../lib/prd-parser').scanDiagnostics(md).unclosedFenceLine).toBe(5);
  });

  test('a properly closed fence still hides what is inside it, and a stray opener after it is the one reported', () => {
    const md = '### REQ-001: A (Must)\n\n```\n### REQ-009 (Must)\n```\n\n- **AC-001-1**: one\n\n```\n\n### REQ-002: B (Must)\n';
    expect(extractReqPriorities(md).map((r) => r.id)).toEqual(['REQ-001', 'REQ-002']);
    expect(require('../lib/prd-parser').scanDiagnostics(md).unclosedFenceLine).toBe(9);
  });

  test('a fence opened in a blockquote ends when the quote does', () => {
    const md = `${HEAD}> \`\`\`\n> - AC-001-9: example\n\n- AC-001-2: after the quote\n`;
    expect(acs(md)).toEqual(['AC-001-1', 'AC-001-2']);
  });

  test('a fence is closed only by its own character, and an info string does not close it', () => {
    const md = `${HEAD}\`\`\`\n~~~\n\`\`\`js\n- AC-001-9: still inside\n\`\`\`\n- AC-001-2: after\n`;
    expect(acs(md)).toEqual(['AC-001-1', 'AC-001-2']);
  });

  test('a backtick opener whose info string holds a backtick is not a fence (inline code)', () => {
    const md = `${HEAD}\`\`\` use \`x\` here\n- AC-001-2: real\n`;
    expect(acs(md)).toEqual(['AC-001-1', 'AC-001-2']);
  });

  test('four spaces of indent outside a list is code, not a fence, so the lines after it stay real', () => {
    const md = '### REQ-001: Real (Must)\n\nprose\n\n    ```\n- AC-001-1: real\n';
    expect(acs(md)).toEqual(['AC-001-1']);
  });

  test('fenced lines stay in the requirement text for other readers, as before', () => {
    const md = `${HEAD}\`\`\`\nexample body text\n\`\`\`\n`;
    expect(extractPrdContext(md).requirements['REQ-001'].text).toContain('example body text');
  });

  test.each([
    ['a blockquote', '> - AC-001-9: quoted\n> **AC-001-8**: quoted'],
    ['a table row', '| AC-001-9 | quoted |'],
  ])('%s is not a criterion', (_n, block) => {
    expect(acs(`${HEAD}${block}\n${TAIL}`)).toEqual(['AC-001-1', 'AC-001-2']);
  });

  test('a priority line inside a fence or a blockquote is not read', () => {
    const fenced = '### REQ-001: One\n\n```\n**Priority:** Must\n```\n\n- AC-001-1: a\n';
    const quoted = '### REQ-001: One\n\n> **Priority:** Must\n\n- AC-001-1: a\n';
    expect(extractReqPriorities(fenced)).toEqual([{ id: 'REQ-001', priority: null }]);
    expect(extractReqPriorities(quoted)).toEqual([{ id: 'REQ-001', priority: null }]);
    expect(extractReqPriorities('### REQ-001: One\n\n**Priority:** Must\n')).toEqual([{ id: 'REQ-001', priority: 'Must' }]);
  });
});

describe('the first heading of an id defines its priority and its section, for both readers (issue #827 f2)', () => {
  const prio = (md) => Object.fromEntries(extractReqPriorities(md).map((r) => [r.id, r.priority]));
  const ACS = '\n- AC-001-1: a\n';

  test.each([
    ['Should then a repeated (Must)', `### REQ-001: One (Should)\n${ACS}\n### REQ-001 Notes (Must)\n\nmore\n`, 'Should'],
    ['Should then a repeated (Must), colon form', `### REQ-001: One (Should)\n${ACS}\n### REQ-001: Notes (Must)\n\nmore\n`, 'Should'],
    ['Must then a repeated (Should)', `### REQ-001: One (Must)\n${ACS}\n### REQ-001 Notes (Should)\n\nmore\n`, 'Must'],
    ['Must then a repeated (Should), colon form', `### REQ-001: One (Must)\n${ACS}\n### REQ-001: Notes (Should)\n\nmore\n`, 'Must'],
    ['Should then a repeated (Must) at H4', `### REQ-001: One (Should)\n${ACS}\n#### REQ-001: Notes (Must)\n\nmore\n`, 'Should'],
    ['no priority then a repeated (Must)', `### REQ-001: One\n${ACS}\n### REQ-001: Notes (Must)\n\nmore\n`, null],
    ['a Priority line then a repeated (Must)', `### REQ-001: One\n\n**Priority:** Should\n${ACS}\n### REQ-001: Notes (Must)\n`, 'Should'],
    ['a repeated heading followed by a Priority line', `### REQ-001: One (Should)\n${ACS}\n### REQ-001: Notes\n\n**Priority:** Must\n`, 'Should'],
    ['no priority, a repeated heading, then a Priority line', `### REQ-001: One\n${ACS}\n### REQ-001: Notes\n\n**Priority:** Must\n`, null],
  ])('%s: priority stays the first heading\'s', (_n, md, expected) => {
    expect(prio(md)).toEqual({ 'REQ-001': expected });
    expect(extractReqPriorities(md)).toHaveLength(1);
    expect(extractPrdContext(md).requirements['REQ-001'].title).toMatch(/^One/);
  });

  test('planAcCheck does not promote a Should REQ whose id is repeated with (Must)', () => {
    const { planAcCheck } = require('../lib/ac-unmet');
    const md = `### REQ-001: One (Should)\n${ACS}\n### REQ-001: Notes (Must)\n\nmore\n`;
    expect(planAcCheck({ prdMarkdown: md, trd: { tasksById: {} } }).reqs).toEqual([]);
    const must = `### REQ-001: One (Must)\n${ACS}\n### REQ-001: Notes (Should)\n\nmore\n`;
    expect(planAcCheck({ prdMarkdown: must, trd: { tasksById: {} } }).reqs.map((r) => r.req)).toEqual(['REQ-001']);
  });

  test('the two readers agree on which ids exist: every H3-H4 defining heading is in both, an H1-H2-only id is only in the section reader', () => {
    const md = '## REQ-001: Legacy (Must)\n\n- AC-001-1: a\n\n### REQ-001: Again (Must)\n\n### REQ-002: Two (Must)\n\n#### REQ-003: Three\n\n- AC-003-1: c\n';
    expect(Object.keys(extractPrdContext(md).requirements)).toEqual(['REQ-001', 'REQ-002', 'REQ-003']);
    // REQ-001's first heading is H2 (a mention); its first H3 heading defines it, so it is a priority heading too
    expect(extractReqPriorities(md).map((r) => r.id).sort()).toEqual(['REQ-001', 'REQ-002', 'REQ-003']);
  });
});

describe('review round 4 (PR #815): the definition heading, and where a section ends', () => {
  const { extractReqPriorities, extractPrdContext } = require('../lib/prd-parser');
  it('an H1/H2 mention before the definition does not drop the priority', () => {
    const prd = '## REQ-003 summary\n\nsee below\n\n### REQ-003: Export (Must)\n\n- **AC-003-1**: exports a file\n';
    expect(extractReqPriorities(prd)).toEqual([{ id: 'REQ-003', priority: 'Must' }]);
    const ctx = extractPrdContext(prd);
    expect(ctx.requirements['REQ-003'].title).toMatch(/Export/);
    expect(ctx.requirements['REQ-003'].acIds).toEqual(['AC-003-1']);
  });
  it('a later non-REQ heading ABOVE the section level ends it; a deeper one stays inside', () => {
    const prd = '### REQ-001: A (Must)\n\n- **AC-001-1**: one\n\n#### Notes\n\n- **AC-001-2**: two\n\n## Out of scope\n\n- **AC-009-9**: not a criterion of REQ-001\n';
    const r = extractPrdContext(prd).requirements['REQ-001'];
    expect(r.acIds).toEqual(['AC-001-1', 'AC-001-2']);
  });
  it('a SHALLOWER heading that is not a non-requirement section keeps the criteria: "## Acceptance Criteria" after "### REQ-001" (round 6)', () => {
    const prd = '### REQ-001: A (Must)\n\n## Acceptance Criteria\n\n- **AC-001-1**: one\n\n## Out of scope\n\n- **AC-009-9**: not a criterion of REQ-001\n';
    expect(extractPrdContext(prd).requirements['REQ-001'].acIds).toEqual(['AC-001-1']);
  });
  it('the non-requirement headings that end a section are a closed list, at the same level or above', () => {
    for (const h of ['## Out of scope', '### Non-goals', '## Appendix A', '## 7. Glossary', '### Open questions', '## Risks']) {
      const prd = `### REQ-001: A (Must)\n\n- **AC-001-1**: one\n\n${h}\n\n- **AC-001-2**: stray\n`;
      expect(extractPrdContext(prd).requirements['REQ-001'].acIds).toEqual(['AC-001-1']);
    }
  });
  it('a same-level non-REQ heading keeps the criteria under it ("### Acceptance Criteria" after "### REQ-001")', () => {
    const prd = '### REQ-001: A (Must)\n\n### Acceptance Criteria\n\n- **AC-001-1**: one\n- **AC-001-2**: two\n';
    expect(extractPrdContext(prd).requirements['REQ-001'].acIds).toEqual(['AC-001-1', 'AC-001-2']);
  });
});
