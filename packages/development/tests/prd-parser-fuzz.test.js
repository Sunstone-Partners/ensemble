'use strict';

/**
 * Seeded, table-driven property test for the PRD readers (issue #827). Documents are built from the shapes the PRD
 * templates produce plus the ones that broke earlier rounds (fenced and quoted example text, repeated ids, CRLF, tabs,
 * priorities in parentheses, brackets or a Priority line), and the expected result is known by construction, so each
 * document is checked against invariants rather than against a second parser:
 *   - every Must REQ is in the plan exactly once, with only its own real criteria;
 *   - no criterion id from a fenced, quoted or pre-heading block appears anywhere;
 *   - the first heading of an id gives its title, priority and section (an H1/H2 mention yields to the first H3-H4 heading); a repeated heading changes none of them;
 *   - extractReqPriorities and extractPrdContext agree on the set of ids (a first heading at H3-H4 is in both, at H1-H2 only
 *     in the section reader);
 *   - the answer is the same for LF and CRLF line endings.
 * Deterministic: a fixed seed list, so a failure names its seed and prints the document.
 */

const { extractPrdContext, extractReqPriorities } = require('../lib/prd-parser');
const { planAcCheck } = require('../lib/ac-unmet');

const DOCS = 600;

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const TAGS = [['Must', 'Must'], ['must', 'Must'], ['MUST', 'Must'], ['Should', 'Should'], ['Could', 'Could'], ["Won't", "Won't"], ['Wont', "Won't"]];
const SEPS = [': ', ' - ', ' — ', ' – ', ' ', ':'];
const REAL_AC_SHAPES = [
  (n, k) => `- AC-${n}-${k}: given a, when b, then c`,
  (n, k) => `* **AC-${n}-${k}**: given a, when b, then c`,
  (n, k) => `AC-${n}-${k}: given a, when b, then c`,
  (n, k) => `+ AC-${n}-${k} given a, when b, then c`,
  (n, k) => `  - **AC-${n}-${k}:** given a, when b, then c`,
];
// [opener, closer, per-line prefix, needs a list item line first]
const FENCES = [
  ['```', '```', ''],
  ['~~~', '~~~', ''],
  ['```markdown title="x"', '```', ''],
  ['````md', '````', ''],
  [' ```', ' ```', ''],
  ['   ~~~ yaml', '   ~~~', ''],
  ['> ```', '> ```', '> '],
  ['> > ~~~', '> > ~~~', '> > '],
  ['- ```', '  ```', ''],
  ['1. step\n   ```', '   ```', ''],
];
const FENCED_BODY = [
  (i) => `- AC-9${i}-1: example only`,
  (i) => `**AC-9${i}-2**: example only`,
  (i) => `AC-9${i}-3: example only`,
  (i) => `### REQ-9${i} (Must)`,
  (i) => `#### REQ-9${i}: Example (Must)`,
  () => '**Priority:** Must',
  () => '## A heading inside a fence',
  () => '### REQ-001 (Must)',
  () => 'plain example text',
];
const LOOKALIKES = [
  // [line, closes the first heading's priority scope]
  ['##### REQ-099 (Must)', false],
  ['- REQ-099 (Must)', false],
  ['> ### REQ-099 (Must)', false],
  ['| REQ-099 | (Must) |', false],
  ['### REQ-9.1 (Must)', true],
  ['### REQ-9a (Must)', true],
];

function genDoc(seed) {
  const r = rng(seed);
  const pick = (xs) => xs[Math.floor(r() * xs.length)];
  const lines = [];
  const model = new Map(); // id -> {n, level, title, priority, acIds, scope}
  let owner = null; // id whose section the next line belongs to
  let afterOther = false; // a non-REQ heading came since the last REQ heading: add no real criteria here
  let acCounter = 0;
  let unclosed = false;
  let phantom = 0;
  const phantomIds = [];
  const preambleIds = [];

  const heading = (forcedId) => {
    const n = forcedId != null ? forcedId : 1 + Math.floor(r() * 5);
    const id = `REQ-00${n}`;
    const seen = model.get(id);
    const level = seen ? 1 + Math.floor(r() * 4) : pick([3, 3, 3, 4, 4, 2, 1]);
    const word = pick(['Alpha', 'Beta', 'Gamma notes', 'Delta']);
    const [tagText, tagNorm] = pick(TAGS);
    const style = pick(['paren', 'bracket', 'none', 'none', 'risk']);
    let rest = word;
    let inline = null;
    if (style === 'paren') { rest = `${word} (${tagText})`; inline = tagNorm; }
    else if (style === 'bracket') { rest = `${word} [${tagText}]`; inline = tagNorm; }
    else if (style === 'risk') { rest = `${word} (${tagText}) [RISK: x]`; inline = tagNorm; }
    const sep = rest === '' ? '' : pick(SEPS);
    const trail = pick(['', '', ' ', '\t', '  ']);
    lines.push(`${'#'.repeat(level)} ${id}${sep}${rest}${trail}`);
    // Any REQ heading closes every open priority scope; only a first H3-H4 heading without a tag opens its own.
    for (const m of model.values()) m.scope = false;
    // An H1/H2 mention yields to the first H3-H4 heading of the id: that heading defines it, from a clean section (and the id
    // moves to the end of the first-heading order, as the reader re-inserts it).
    if (seen && seen.level < 3 && level >= 3) model.delete(id);
    if (!seen || (seen.level < 3 && level >= 3)) {
      // The expected title is whatever follows the id and its separator, trimmed.
      model.set(id, { n, level, title: rest.trim(), priority: level >= 3 ? inline : null, acIds: [], scope: level >= 3 && inline === null });
    }
    owner = id;
    afterOther = false;
  };

  const closeScopes = () => { for (const m of model.values()) m.scope = false; };

  const steps = 8 + Math.floor(r() * 30);
  for (let i = 0; i < steps; i++) {
    const roll = r();
    if (roll < 0.2 || (owner === null && roll < 0.4)) {
      if (owner === null && r() < 0.5) {
        // Before any REQ heading: a criterion that belongs to nothing and must not be read as one.
        phantom += 1;
        preambleIds.push(`AC-8${phantom}-1`);
        lines.push(`- AC-8${phantom}-1: preamble criterion`);
      } else {
        heading(r() < 0.5 ? undefined : 1 + Math.floor(r() * 3));
      }
    } else if (roll < 0.42 && owner !== null && !afterOther) {
      const m = model.get(owner);
      acCounter += 1;
      lines.push(pick(REAL_AC_SHAPES)(m.n, acCounter));
      m.acIds.push(`AC-${m.n}-${acCounter}`);
    } else if (roll < 0.55) {
      const [open, close, prefix] = pick(FENCES);
      phantom += 1;
      lines.push(open);
      for (let j = 0; j < 1 + Math.floor(r() * 4); j++) {
        const body = pick(FENCED_BODY)(phantom);
        const m = body.match(/AC-9\d+-\d+/);
        if (m) phantomIds.push(m[0]);
        lines.push(`${prefix}${body}`);
      }
      if (r() < 0.9) lines.push(close); else { unclosed = !prefix.trim().startsWith('>'); break; } // a quoted fence ends with the quote (the trailing blank line), so it hides nothing // an unclosed fence hides the rest of the text
    } else if (roll < 0.62) {
      phantom += 1;
      const q = pick([`> - AC-7${phantom}-1: quoted`, `> **AC-7${phantom}-2**: quoted`, `| AC-7${phantom}-3 | in a table |`]);
      phantomIds.push(q.match(/AC-7\d+-\d+/)[0]);
      lines.push(q);
    } else if (roll < 0.72 && owner !== null) {
      const m = model.get(owner);
      const level = pick(['**Priority:** ', '- **Priority:** ', '> **Priority:** ']);
      const [tagText, tagNorm] = pick(TAGS);
      lines.push(`${level}${tagText}${pick(['', ' | **Complexity:** Low'])}`);
      // Counts only for the first heading's own scope, never from a quote, and the first one wins.
      if (m.scope && !level.startsWith('>') && m.priority === null) m.priority = tagNorm;
    } else if (roll < 0.82) {
      const text = pick(['## Notes', '#### Sub heading', '# Title', '##### Deep heading', '###### Deeper']);
      lines.push(text);
      if (/^#{1,4}\s/.test(text)) { closeScopes(); if (owner !== null) afterOther = true; }
    } else if (roll < 0.88) {
      const [text, endsScope] = pick(LOOKALIKES);
      lines.push(text);
      if (endsScope) closeScopes();
      if (endsScope && owner !== null) afterOther = true;
    } else if (roll < 0.94) {
      lines.push(pick(['', '', 'Some prose about the requirement.', '- a plain bullet', '| col | col |']));
    } else if (owner !== null) {
      heading(Number(owner.slice(-1))); // a repeated heading of the current id, or of an earlier one
    }
  }
  return { md: `${lines.join('\n')}\n`, model, phantomIds, preambleIds, unclosed };
}

describe('PRD readers over generated documents (issue #827)', () => {
  const trdFor = (ids) => ({ tasksById: { T1: { isTest: false, satisfies: ids, targetFiles: ['a.js'] } } });

  it(`holds its invariants for ${DOCS} seeded documents`, () => {
    let withFence = 0;
    let withRepeat = 0;
    let mustCount = 0;
    for (let seed = 1; seed <= DOCS; seed++) {
      const { md, model, phantomIds, preambleIds, unclosed } = genDoc(seed);
      const fail = (msg) => { throw new Error(`seed ${seed}: ${msg}\n--- document ---\n${md}--- end ---`); };
      const ctx = extractPrdContext(md);
      const pr = extractReqPriorities(md);
      const ids = [...model.keys()];
      if (/^ {0,3}(```|~~~|> ```|- ```)/m.test(md)) withFence += 1;
      if (new Set(md.match(/^#{1,4} REQ-\d+/gm) || []).size < (md.match(/^#{1,4} REQ-\d+/gm) || []).length) withRepeat += 1;

      // Same sections, titles and criteria as the model, in first-heading order.
      if (JSON.stringify(Object.keys(ctx.requirements)) !== JSON.stringify(ids)) fail(`section ids ${Object.keys(ctx.requirements)} != ${ids}`);
      for (const [id, m] of model) {
        const got = ctx.requirements[id];
        if (JSON.stringify(got.acIds) !== JSON.stringify(m.acIds)) fail(`${id} criteria ${got.acIds} != ${m.acIds}`);
        if (got.title !== m.title) fail(`${id} title "${got.title}" != "${m.title}"`);
      }
      // No criterion from fenced, quoted or pre-heading text, anywhere.
      const everyAc = new Set([...Object.keys(ctx.acs), ...Object.values(ctx.requirements).flatMap((x) => x.acIds)]);
      for (const bad of [...phantomIds, ...preambleIds]) if (everyAc.has(bad)) fail(`${bad} (not a real criterion) was read as one`);

      // The priority reader: one entry per id, from its first heading, only H3-H4 first headings.
      const expectedPr = ids.filter((id) => model.get(id).level >= 3).map((id) => ({ id, priority: model.get(id).priority }));
      if (JSON.stringify(pr) !== JSON.stringify(expectedPr)) fail(`priorities ${JSON.stringify(pr)} != ${JSON.stringify(expectedPr)}`);
      const prIds = new Set(pr.map((x) => x.id));
      for (const id of prIds) if (!ctx.requirements[id]) fail(`${id} has a priority but no section`);
      for (const id of ids) if (!prIds.has(id) && model.get(id).level >= 3) fail(`${id} has a section and an H3-H4 heading but no priority entry`);

      // The plan: each Must REQ once, with only its own criteria.
      const plan = planAcCheck({ prdMarkdown: md, trd: trdFor(ids) });
      const mustIds = expectedPr.filter((x) => x.priority === 'Must').map((x) => x.id);
      mustCount += mustIds.length;
      const withAcs = mustIds.filter((id) => model.get(id).acIds.length > 0).sort();
      if (JSON.stringify(plan.reqs.map((x) => x.req)) !== JSON.stringify(withAcs)) fail(`plan reqs ${plan.reqs.map((x) => x.req)} != ${withAcs}`);
      for (const entry of plan.reqs) {
        if (JSON.stringify(entry.acs.map((a) => a.id)) !== JSON.stringify(model.get(entry.req).acIds)) fail(`plan ${entry.req} acs ${entry.acs.map((a) => a.id)}`);
      }
      const noAc = mustIds.filter((id) => model.get(id).acIds.length === 0);
      // One extra note when the document ends inside a fence that never closed (it says so instead of silently hiding the rest).
      const expectedNotes = noAc.length + (unclosed ? 1 : 0);
      if (plan.notes.length !== expectedNotes) fail(`plan notes ${plan.notes.length} != ${expectedNotes}`);

      // Line endings do not matter.
      const crlf = md.replace(/\n/g, '\r\n');
      if (JSON.stringify(extractPrdContext(crlf)) !== JSON.stringify(ctx)) fail('CRLF changes the sections');
      if (JSON.stringify(extractReqPriorities(crlf)) !== JSON.stringify(pr)) fail('CRLF changes the priorities');
    }
    // The generator really exercises what it claims to.
    expect(withFence).toBeGreaterThan(DOCS / 5);
    expect(withRepeat).toBeGreaterThan(DOCS / 10);
    expect(mustCount).toBeGreaterThan(DOCS / 4);
  });
});
