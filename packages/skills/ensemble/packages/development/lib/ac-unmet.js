'use strict';

/**
 * ac-unmet.js - deterministic plumbing for completion-verification's AC-UNMET step (Step 3b).
 *
 * The judgment (does the code implement this acceptance criterion?) is made by a read-only subagent and is NOT
 * decided here. This module owns the parts that are plain data handling:
 *   - planAcCheck: which Must REQs, which ACs, which implementing files the TRD tasks name (nothing else is checked);
 *   - validateFindings: keep only findings that name a Must REQ/AC from the plan, carry file:line evidence in one of that
 *     REQ's planned files, and a reason;
 *   - applyToGapSummary: fold the gaps into the report's Gap Summary and count, and change nothing when there are none
 *     or the step was skipped (so a skipped run is byte for byte today's report).
 * Report only: nothing here edits a TRD or adds tasks.
 */

const fs = require('fs');
const path = require('path');
const { extractPrdContext, extractReqPriorities, scanDiagnostics } = require('./prd-parser');

const EVIDENCE_RE = /^([^:]+?):([1-9]\d*)(?:-([1-9]\d*))?$/;

/**
 * @param {object} o
 * @param {string} o.prdMarkdown
 * @param {object} o.trd parseTRD() result (tasksById)
 * @param {boolean} [o.skip] the skip flag; true yields an empty plan
 * @returns {{skipped: boolean, reqs: Array<{req: string, title: string, acs: Array<{id: string, text: string}>, files: string[], noFiles: boolean}>, notes: string[]}}
 */
function planAcCheck(o) {
  if (o.skip) return { skipped: true, reqs: [], notes: [], gaps: [] };
  if (typeof o.prdMarkdown !== 'string') throw new Error('plan: the PRD text is not a string, so no Must REQ could be read');
  const prd = extractPrdContext(o.prdMarkdown);
  const must = new Set(extractReqPriorities(o.prdMarkdown).filter((r) => r.priority === 'Must').map((r) => r.id));
  const tasks = Object.values((o.trd && o.trd.tasksById) || {});
  const reqs = [];
  const notes = [];
  const gaps = [];
  const { unclosedFenceLine } = scanDiagnostics(o.prdMarkdown);
  if (unclosedFenceLine !== null) notes.push(`NOTE: the PRD opens a code fence at line ${unclosedFenceLine} that is never closed; it was read as plain text so later REQ headings still count, but check that the PRD really meant to leave it open`);
  for (const id of [...must].sort()) {
    const r = prd.requirements[id];
    // A Must REQ the priority scan found but the section parser did not is never dropped silently.
    if (!r) {
      notes.push(`NOTE: ${id} is a Must REQ but its PRD section was not found; AC check skipped`);
      continue;
    }
    if (r.acIds.length === 0) {
      notes.push(`NOTE: ${id} is a Must REQ with no acceptance criteria; AC check skipped`);
      continue;
    }
    const files = new Set();
    for (const t of tasks) {
      if (t.isTest || !(t.satisfies || []).includes(id)) continue;
      for (const f of t.targetFiles || []) files.add(f);
    }
    // A Must REQ whose TRD names no implementing file is not "verified by absence": it fails closed as a gap on its first criterion.
    // The same object shape `validateFindings` returns, so the Gap Summary, its count and the verdict all see it without anyone retyping it.
    if (files.size === 0) gaps.push({ req: id, ac: r.acIds[0], evidence: 'none', reason: 'no implementing files named in the TRD; the criteria were not checked' });
    reqs.push({
      req: id,
      title: r.title,
      acs: r.acIds.map((ac) => ({ id: ac, text: (prd.acs[ac] && (prd.acs[ac].text || prd.acs[ac].raw)) || '' })),
      files: [...files].sort(),
      noFiles: files.size === 0,
    });
  }
  return { skipped: false, reqs, notes, gaps };
}

function evidenceOk(evidence, root) {
  const m = typeof evidence === 'string' ? evidence.trim().match(EVIDENCE_RE) : null;
  if (!m) return false;
  if (path.isAbsolute(m[1]) || m[1].split(/[\\/]/).includes('..')) return false;
  if (m[3] && Number(m[3]) < Number(m[2])) return false;
  if (root == null) return true;
  try {
    const real = fs.realpathSync(path.join(root, m[1]));
    const base = fs.realpathSync(root);
    if (real !== base && !real.startsWith(base + path.sep)) return false;
    const parts = fs.readFileSync(real, 'utf8').split('\n');
    const lines = parts[parts.length - 1] === '' ? parts.length - 1 : parts.length;
    return Number(m[3] || m[2]) <= lines;
  } catch (_e) {
    return false;
  }
}

/** A plan file as a repo-relative posix path ('' when it cannot be one), with a trailing "/" kept (a planned directory). */
function plannedPath(file, root) {
  if (typeof file !== 'string' || file.trim() === '') return '';
  let s = file.trim().replace(/\\/g, '/');
  if (path.isAbsolute(s)) {
    if (root == null) return '';
    s = path.relative(root, s).replace(/\\/g, '/');
  }
  const dir = s.endsWith('/');
  s = path.posix.normalize(s);
  if (s === '..' || s.startsWith('../') || s === '.') return '';
  return dir && !s.endsWith('/') ? `${s}/` : s;
}

/**
 * Is the evidence file one of the REQ's planned files? Compared as normalised repo-relative paths (leading ./, doubled
 * slashes, absolute-under-root), then, when a root is given, by identity on disk, so a symlink to a planned file, a
 * different case on a case-insensitive filesystem, or a planned directory containing the file all match, and an unplanned
 * file never does. An empty planned list matches nothing.
 */
function inPlannedFiles(evidenceFile, planned, root) {
  const ev = path.posix.normalize(evidenceFile.replace(/\\/g, '/'));
  let evStat = null;
  let evReal = null;
  if (root != null) {
    try { evStat = fs.statSync(path.join(root, ev)); evReal = fs.realpathSync.native(path.join(root, ev)); } catch (_e) { /* judged lexically only */ }
  }
  for (const entry of planned) {
    const p = plannedPath(entry, root);
    if (p === '') continue;
    if (p === ev || (p.endsWith('/') && ev.startsWith(p))) return true;
    if (root == null || evStat == null) continue;
    try {
      const target = path.join(root, p);
      const st = fs.statSync(target);
      if (st.isFile() && st.dev === evStat.dev && st.ino === evStat.ino) return true;
      if (st.isDirectory() && evReal.startsWith(fs.realpathSync.native(target) + path.sep)) return true;
    } catch (_e) { /* a planned file that is not there matches only lexically */ }
  }
  return false;
}

/**
 * @param {object} plan planAcCheck() result
 * @param {Array<{req:string, ac:string, evidence:string, reason:string}>} findings AC-UNMET candidates from the subagent
 * @param {{root?: string}} [opts] root: when given, the evidence file must exist there and the line must be inside it.
 * Whatever the root, the evidence file must be one of the REQ's planned `files` (the only files the subagent was told to read).
 * @returns {{gaps: Array, rejected: Array<{finding: object, why: string}>}}
 */
function validateFindings(plan, findings, opts) {
  const root = opts && opts.root != null ? opts.root : null;
  const gaps = [];
  const rejected = [];
  // An empty result must only ever mean "checked, nothing unmet": a plan or a findings value that cannot be read is an error.
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) throw new Error('validate: the plan is not a JSON object');
  if (plan.skipped) return { gaps, rejected };
  if (!Array.isArray(plan.reqs)) throw new Error('validate: the plan has no reqs array');
  if (!Array.isArray(findings)) throw new Error(`validate: the findings are ${findings === null ? 'null' : typeof findings === 'object' ? 'an object' : `a ${typeof findings}`}, not a JSON array of findings; an unusable subagent result is a failed check, not "no findings"`);
  const known = new Map();
  for (const r of plan.reqs) {
    if (!Array.isArray(r.acs) || !Array.isArray(r.files)) throw new Error(`validate: the plan entry for ${r && r.req} has no acs and files arrays`);
    for (const a of r.acs) known.set(`${r.req}/${a.id}`, r);
  }
  // The plan's own gaps (a Must REQ with no implementing files) come first, in the same shape, so the section, the count and the
  // verdict include them with no step left to the executing model.
  if (Array.isArray(plan.gaps)) for (const g of plan.gaps) if (g && typeof g === 'object') gaps.push({ req: g.req, ac: g.ac, evidence: g.evidence, reason: g.reason });
  const seen = new Set();
  for (const f of findings) {
    const reject = (why) => rejected.push({ finding: f, why });
    if (!f || typeof f !== 'object') { reject('not an object'); continue; }
    const key = `${f.req}/${f.ac}`;
    if (!known.has(key)) { reject('not an AC of a Must REQ in the plan'); continue; }
    if (!evidenceOk(f.evidence, root)) { reject('evidence is not a usable file:line'); continue; }
    if (!inPlannedFiles(f.evidence.trim().match(EVIDENCE_RE)[1], known.get(key).files, root)) { reject('evidence file is not one of the files planned for this REQ'); continue; }
    if (typeof f.reason !== 'string' || f.reason.trim() === '') { reject('no reason'); continue; }
    if (seen.has(key)) { reject('duplicate'); continue; }
    seen.add(key);
    gaps.push({ req: f.req, ac: f.ac, evidence: f.evidence.trim(), reason: f.reason.trim().replace(/\s+/g, ' ') });
  }
  return { gaps, rejected };
}

/** `### AC-UNMET (n)` section, or '' when there are no gaps. */
function renderSection(gaps) {
  if (!gaps || gaps.length === 0) return '';
  const lines = gaps.map((g) => `- ${g.req} ${g.ac}: ${g.reason} (${g.evidence})`);
  return `### AC-UNMET (${gaps.length})\n${lines.join('\n')}\n`;
}

/**
 * Fold the gaps into the report's Gap Summary body (the text after "Total gaps: N" and its blank line, each section
 * ending in a newline). Inserted before `### TEST-SUITE-FAILURE` when present, else appended. Returns the inputs
 * unchanged when there are no gaps.
 */
function applyToGapSummary(gapSummary, gapCount, gaps) {
  if (!Array.isArray(gaps)) throw new Error('apply: the gaps are not a JSON array');
  const section = renderSection(gaps);
  if (section === '') return { gapSummary, gapCount };
  const at = gapSummary.indexOf('### TEST-SUITE-FAILURE');
  const body = at === -1 ? `${gapSummary}${gapSummary === '' || gapSummary.endsWith('\n\n') ? '' : '\n'}${section}`
    : `${gapSummary.slice(0, at)}${section}\n${gapSummary.slice(at)}`;
  return { gapSummary: body, gapCount: gapCount + gaps.length };
}

/**
 * CLI (JSON on stdout): `plan <prd.md> <trd.md> [--skip]` and `validate <plan.json> <findings.json> <root>`, `apply <gapSummary.txt> <count> <gaps.json>`.
 * @param {string[]} argv
 * @returns {object}
 */
function run(argv) {
  const [cmd, a, b, c] = argv;
  if (cmd === 'plan' && a && b) {
    const { parseTRD } = require('./trd-parser');
    return planAcCheck({
      prdMarkdown: fs.readFileSync(a, 'utf8'),
      trd: parseTRD(fs.readFileSync(b, 'utf8')),
      skip: argv.includes('--skip'),
    });
  }
  if (cmd === 'validate' && a && b && c) {
    return validateFindings(JSON.parse(fs.readFileSync(a, 'utf8')), JSON.parse(fs.readFileSync(b, 'utf8')), { root: c });
  }
  if (cmd === 'apply' && a && b && c) {
    if (!/^\d+$/.test(b)) throw new Error(`apply: count must be a non-negative integer, got "${b}"`);
    return applyToGapSummary(fs.readFileSync(a, 'utf8'), Number(b), JSON.parse(fs.readFileSync(c, 'utf8')));
  }
  throw new Error('usage: ac-unmet.js plan <prd.md> <trd.md> [--skip] | validate <plan.json> <findings.json> <root> | apply <gapSummary.txt> <count> <gaps.json>');
}

if (require.main === module) {
  try {
    process.stdout.write(`${JSON.stringify(run(process.argv.slice(2)))}\n`);
  } catch (e) {
    process.stderr.write(`${e.message}\n`);
    process.exit(1);
  }
}

module.exports = { planAcCheck, validateFindings, renderSection, applyToGapSummary, run, EVIDENCE_RE };
