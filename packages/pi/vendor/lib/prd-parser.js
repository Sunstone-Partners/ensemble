'use strict';

/**
 * Pure PRD context extractor.
 *
 * Reads a PRD markdown string and extracts structured context for every
 * requirement and acceptance criterion referenced by TRD tasks.
 * This context is passed into buildScaffoldPlan so task bead descriptions
 * embed actual requirement/AC prose — not just IDs — eliminating the need
 * for agents to cross-reference the PRD.
 *
 * @param {string} prdMarkdown  raw PRD file content
 * @returns {PrdContext}
 */

/**
 * @typedef {Object} PrdContext
 * @property {Record<string, ReqEntry>} requirements  keyed by REQ-NNN
 * @property {Record<string, AcEntry>} acs            keyed by AC-NNN-M
 */

/**
 * @typedef {Object} ReqEntry
 * @property {string} id          e.g. "REQ-001"
 * @property {string} title       e.g. "HTTP command ingress"
 * @property {string} text        full requirement prose
 * @property {string[]} acIds     list of AC-NNN-M ids in document order
 */

/**
 * @typedef {Object} AcEntry
 * @property {string} id        e.g. "AC-001-1"
 * @property {string} reqId     e.g. "REQ-001"
 * @property {string} given
 * @property {string} when
 * @property {string} then
 * @property {string} text      full "Given...when...then..." prose
 */

/**
 * Tracks fenced code blocks (``` or ~~~, with or without an info string) so a heading, criterion or priority line inside
 * one (an example in the PRD, a quoted template) is never read as real. Returns true for the fence lines themselves and for
 * every line inside a fence. Closing needs the same character and at least the opening length, as in CommonMark. A fence is
 * recognised up to three spaces in, or at any indent inside a list item, and after blockquote or list markers
 * ("> ```", "- ```"); a fence opened in a blockquote ends when the quote does; one never closed runs to the end of the text.
 */
function makeFenceTracker() {
  let open = null;
  let inList = false;
  const track = (raw) => {
    const indent = raw.match(/^[ \t]*/)[0].replace(/\t/g, '    ').length;
    if (raw.trim() !== '' && indent === 0) inList = LIST_MARKER_RE.test(raw);
    const quoted = BLOCKQUOTE_RE.test(raw);
    let body = raw;
    while (BLOCKQUOTE_RE.test(body)) body = body.replace(BLOCKQUOTE_RE, '');
    const marker = body.match(LIST_MARKER_RE);
    const listed = marker !== null || (inList && indent > 0);
    body = body.replace(LIST_MARKER_RE, '');
    if (open && open.quoted && !quoted) open = null;
    const lead = body.match(/^ */)[0].length;
    const fenceOk = listed || lead <= 3;
    if (open) {
      const m = body.trim().match(/^(`{3,}|~{3,})$/);
      if (m && m[1][0] === open.ch && m[1].length >= open.len) open = null;
      return true;
    }
    const m = body.trim().match(/^(`{3,}|~{3,})(.*)$/);
    if (m && fenceOk && !(m[1][0] === '`' && m[2].includes('`'))) {
      open = { ch: m[1][0], len: m[1].length, quoted };
      return true;
    }
    return false;
  };
  track.isOpen = () => open !== null;
  return track;
}

/** A heading that opens a part of the PRD that is not requirements; it ends the REQ section before it (see scanOnce). */
const NON_REQ_SECTION_RE = /^#{1,6}\s+(?:\d+(?:\.\d+)*[.)]?\s+)?(?:out[ -]of[ -]scope|non[- ]?goals?|not in scope|appendix|appendices|glossary|references?|open questions?|risks?|assumptions?|dependenc(?:y|ies)|timeline|milestones?|release plan|change ?log|revision history|stakeholders?)\b/i;

const BLOCKQUOTE_RE = /^ {0,3}>\s?/;
const LIST_MARKER_RE = /^\s*(?:[-*+]|\d{1,9}[.)])\s+/;

// One REQ heading grammar for the section boundary and the priority scan (scanPrd): `REQ-NNN`
// then an optional `:`/dash separator and a title, so "### REQ-1: T", "### REQ-1 - T", "### REQ-1 (Must)" and "### REQ-1 T" all
// start a section. A heading that only the priority scan accepted used to leave its REQ without a section.
const REQ_RE = /^#{1,4}\s+(REQ-\d+)(?!\w|\.\d)\s*(?:[—–-]|:)?\s*(.*)/i;
const AC_RE = /^\s*(?:[-*+]\s+)?(?:\*\*)?(AC-\d+-\d+):?(?:\*\*)?:?\s*(.+)/i;

// ---------------------------------------------------------------------------
// extractReqPriorities — minimal REQ-NNN + MoSCoW priority scan
// ---------------------------------------------------------------------------
//
// Deliberately separate from extractPrdContext()/REQ_RE above: real-world
// create-trd-authored PRDs use "### REQ-NNN: Title" / "#### REQ-NNN: Title"
// headings (colon separator, H3 or H4) with priority on a dedicated
// "**Priority:** Must | **Complexity:** Low" line — a different shape than
// REQ_RE's "# REQ-NNN — Title" (em/en-dash, H1-H3) which does not match those
// PRDs at all and never reads priority. This is used by the
// completion-verification skill (Requirement Coverage Cross-Check, Step 3) to
// gate Must/Should requirements against closed, satisfying TRD tasks. Kept
// intentionally minimal per that skill's design notes — not a full PRD
// parser; packages/product/lib/prd-feature-parser.js#parsePRD is the full
// parser but lives in a different package and is not cross-required here.
//
// Priority comes from either shape in use in this repo's PRDs: a MoSCoW tag
// bracketed at the end of the heading ("### REQ-009: Title (Must)",
// "#### REQ-017: ... [Should]", optionally with a "[RISK: ...]" suffix) or a
// dedicated "**Priority:** Must" line (docs/PRD/PRD-2026-82b6a138-* is authored
// entirely in the former form). Without reading the tag, every REQ in such a
// PRD resolved to priority: null, which completion-verification Step 3 treats
// as informational-only, so the Must/Should coverage gate never fired and the
// skill reported a clean 0-gap pass on a PRD it had not checked.

// The priority scan reads the same headings as REQ_RE, at H3-H4 only (a legacy "# REQ-NNN — Title" heading is deliberately not a
// priority heading), so a REQ found here always has a section there.
const REQ_PRIORITY_MIN_LEVEL = 3;
const REQ_PRIORITY_SCOPE_END_RE = /^#{1,4}\s+/;
const REQ_PRIORITY_LINE_RE = /\*\*Priority:\*\*\s*(Must|Should|Could|Won'?t)/i;
// A priority tag is bracketed AND at end of the heading (a "[RISK: ...]" or
// "[NEEDS CLARIFICATION: ...]" suffix may follow it), so ordinary title words
// ("... what the reviewer must say") and FR refs ("REQ-001 (FR1.1)") are
// never mistaken for a priority.
const REQ_PRIORITY_INLINE_RE = /[[\(]\s*(Must|Should|Could|Wont|Won'?t)\s*[\])]\s*(?:\[|$)/i;

/**
 * Normalize one captured MoSCoW tag to canonical spelling. The tag regexes are
 * case-insensitive, so captured casing is arbitrary ("(must)" is as valid as
 * "(Must)") and must not leak out: callers compare 'Must'|'Should'|'Could'|
 * "Won't" verbatim.
 *
 * @param {string} raw
 * @returns {'Must'|'Should'|'Could'|"Won't"}
 */
function normalizeMoscowTag(raw) {
  const tag = String(raw).toLowerCase();
  if (tag === "won't" || tag === "wont") return "Won't";
  if (tag === "must") return "Must";
  if (tag === "should") return "Should";
  return "Could";
}

/**
 * The one pass both public functions read, so they cannot disagree about which headings are REQs, which heading of an id
 * counts, or where a section runs. Fenced lines are kept in a section's `lines` (flagged) and are never read as a heading,
 * a criterion or a priority.
 *
 * The FIRST heading of an id (any of H1-H4, REQ_RE; an H1/H2 mention yields to the first H3-H4 heading) defines it: its title, its level, its section and its priority. A later
 * heading for the same id never changes any of them; the lines under it join the first section. Priority comes from a
 * bracketed tag at the end of that first heading or, when it has none, a "**Priority:**" line before the next heading of any
 * kind; only a first heading at H3-H4 is a priority heading (a legacy "# REQ-NNN — Title" is not), and a blockquote line is
 * never read as a priority.
 *
 * @param {string} prdMarkdown
 * @returns {Map<string, {id: string, title: string, level: number, priority: string|null, lines: Array<{text: string, fenced: boolean}>}>}
 */
function scanOnce(text, ignored) {
  const sections = new Map();
  const inFence = makeFenceTracker();
  let unclosedFenceLine = null; // 1-based line of a fence that opens and never closes: it hides every later line
  let current = null;
  let priorityScope = null;
  const allLines = text.split('\n');
  for (let n = 0; n < allLines.length; n++) {
    const line = allLines[n];
    const wasOpen = inFence.isOpen();
    // A fence opener this scan was told is stray is plain text: it neither opens a fence nor hides what follows.
    const fenced = ignored.has(n + 1) ? false : inFence(line);
    if (!wasOpen && fenced) unclosedFenceLine = n + 1; // overwritten by the next opener; kept only if the last one never closes
    const reqMatch = fenced ? null : line.match(REQ_RE);
    if (reqMatch) {
      const id = reqMatch[1].toUpperCase();
      let section = sections.get(id);
      priorityScope = null;
      const level0 = line.match(/^#+/)[0].length;
      // A summary or index mention at H1/H2 ("## REQ-003 summary") is not the definition: the first heading at a priority level
      // (H3-H4) replaces it, so the requirement keeps its title, section and priority.
      if (section && section.level < REQ_PRIORITY_MIN_LEVEL && level0 >= REQ_PRIORITY_MIN_LEVEL) {
        sections.delete(id);
        section = undefined;
      }
      if (!section) {
        const level = line.match(/^#+/)[0].length;
        section = { id, title: reqMatch[2].trim(), level, priority: null, lines: [] };
        sections.set(id, section);
        if (level >= REQ_PRIORITY_MIN_LEVEL) {
          const inline = reqMatch[2].match(REQ_PRIORITY_INLINE_RE);
          if (inline) section.priority = normalizeMoscowTag(inline[1]);
          priorityScope = section;
        }
      }
      current = section;
    } else if (!fenced && REQ_PRIORITY_SCOPE_END_RE.test(line)) {
      // Any other heading ends the first heading's priority scope. It ends the SECTION only when it opens a part of the document that
      // is not requirements (Out of scope, Appendix, Glossary, ...) at the section's level or above: lines under "## Out of scope"
      // never become acceptance criteria of the REQ before it. Any other heading, deeper or not ("## Acceptance Criteria" after
      // "### REQ-001"), stays inside the section, as before this change: reading too little silently skips the AC check, reading too
      // much only adds a visible gap.
      priorityScope = null;
      if (current && line.match(/^#+/)[0].length <= current.level && NON_REQ_SECTION_RE.test(line)) current = null;
    } else if (!fenced && priorityScope && !priorityScope.priority && !BLOCKQUOTE_RE.test(line)) {
      const priorityMatch = line.match(REQ_PRIORITY_LINE_RE);
      if (priorityMatch) priorityScope.priority = normalizeMoscowTag(priorityMatch[1]);
    }
    if (current) current.lines.push({ text: line, fenced });
  }
  sections.unclosedFenceLine = inFence.isOpen() ? unclosedFenceLine : null;
  return sections;
}

/**
 * The one pass both public functions read. A fence that opens and never closes would hide every later REQ heading, so the gate
 * would not see a later Must REQ at all: it is read as plain text instead (fail closed: at worst an example line is read as a
 * REQ, which shows up as a gap; the alternative silently drops requirements) and its line is reported on `unclosedFenceLine`.
 */
function scanPrd(prdMarkdown) {
  const text = String(prdMarkdown || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const ignored = new Set();
  let first = null;
  for (let pass = 0; pass < 20; pass++) {
    const sections = scanOnce(text, ignored);
    const stray = sections.unclosedFenceLine;
    if (stray === null) { sections.unclosedFenceLine = first; return sections; }
    if (first === null) first = stray;
    ignored.add(stray);
  }
  const last = scanOnce(text, ignored);
  last.unclosedFenceLine = first;
  return last;
}

/** Facts about how the PRD scan read the text that a caller must surface rather than guess: today, a fence that never closes. */
function scanDiagnostics(prdMarkdown) {
  return { unclosedFenceLine: scanPrd(prdMarkdown).unclosedFenceLine };
}

/**
 * Scan a PRD's REQ-NNN headings and each requirement's MoSCoW priority, read
 * from an inline bracketed tag on the heading or, when it carries none, from
 * the requirement's "**Priority:**" line. One entry per id, from its first heading (see scanPrd).
 *
 * @param {string} prdMarkdown
 * @returns {Array<{id: string, priority: 'Must'|'Should'|'Could'|"Won't"|null}>}
 */
function extractReqPriorities(prdMarkdown) {
  return [...scanPrd(prdMarkdown).values()]
    .filter((s) => s.level >= REQ_PRIORITY_MIN_LEVEL)
    .map((s) => ({ id: s.id, priority: s.priority }));
}

/**
 * Parse a requirement section's lines ({text, fenced}) to extract the full req text
 * and list of AC ids.
 */
function parseReqSection(reqId, title, lines) {
  const acIds = [];
  const textParts = [title];

  for (const { text: line, fenced } of lines) {
    // A fenced line is example text: it stays in the prose below but never names a criterion.
    const acMatch = fenced ? null : line.match(AC_RE);
    if (acMatch) {
      acIds.push(acMatch[1].toUpperCase());
    } else if (/^\s*#{1,6}\s+/.test(line)) {
      // A sub-heading ("#### Placement and naming") is structure, not requirement prose; its words
      // used to be appended to the requirement's text.
      continue;
    } else {
      // Strip markdown heading markers, **bold**, and leading bullet/list markers
      const stripped = line
        .replace(/^#{1,3}\s+/, '')
        .replace(/\*\*([^*]+)\*\*/g, '$1')
        .replace(/^[-*+]\s+/, '')
        .replace(/^\s+\|\s+/, '')
        .trim();
      if (stripped && stripped !== title && !REQ_RE.test(line)) {
        textParts.push(stripped);
      }
    }
  }

  return { text: textParts.join(' ').replace(/\s+/g, ' ').trim(), acIds };
}

/**
 * Parse a single AC line to extract Given/When/Then parts.
 */
function parseAcLine(acId, reqId, body) {
  const clean = body.replace(/\s+/g, ' ').replace(/\*\*([^*]+)\*\*/g, '$1').trim();
  const { given, when, then } = splitGivenWhenThen(clean);
  return { id: acId, reqId, given, when, then, text: clean };
}

const GWT_KEYWORD_RE = /\b(Given|When|Then)\b/gi;
const GWT_ORDER = ['given', 'when', 'then'];

/**
 * Split a criterion at its Given / When / Then keywords, each clause running to the next
 * keyword (or the end). The clauses used to be read with `[^,]*` and `[^.]*`, which stopped at the
 * first comma or period, so a criterion mentioning a file name ("spec.yaml"), a version, or a
 * second sentence reached a builder cut in half.
 */
function splitGivenWhenThen(clean) {
  const marks = [];
  let next = 0;
  for (const m of clean.matchAll(GWT_KEYWORD_RE)) {
    const keyword = m[1].toLowerCase();
    // Keywords count in order, each once: a "when" inside the Then clause is prose, not a marker.
    if (GWT_ORDER.indexOf(keyword) >= next) {
      marks.push({ keyword, start: m.index, end: m.index + m[0].length });
      next = GWT_ORDER.indexOf(keyword) + 1;
    }
  }
  const out = { given: '', when: '', then: '' };
  marks.forEach((mark, i) => {
    const stop = i + 1 < marks.length ? marks[i + 1].start : clean.length;
    out[mark.keyword] = clean
      .slice(mark.end, stop)
      .replace(/^[\s,;:]+/, '')
      .replace(/[\s,;:]+$/, '')
      .replace(/\.$/, '')
      .trim();
  });
  return out;
}

/**
 * Main entry point. Returns a flat map of all requirements and ACs.
 *
 * @param {string} prdMarkdown
 * @returns {PrdContext}
 */
function extractPrdContext(prdMarkdown) {
  if (!prdMarkdown || typeof prdMarkdown !== 'string') {
    return { requirements: {}, acs: {} };
  }

  const requirements = {};
  const acs = {};

  for (const [reqId, { title, lines: reqLines }] of scanPrd(prdMarkdown)) {
    const { text, acIds } = parseReqSection(reqId, title, reqLines);
    requirements[reqId] = { id: reqId, title, text, acIds };

    for (const { text: line, fenced } of reqLines) {
      const acMatch = fenced ? null : line.match(AC_RE);
      if (acMatch) {
        const acId = acMatch[1].toUpperCase();
        acs[acId] = parseAcLine(acId, reqId, acMatch[2]);
      }
    }
  }

  return { requirements, acs };
}

module.exports = { extractPrdContext, extractReqPriorities, scanDiagnostics };
