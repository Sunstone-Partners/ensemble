'use strict';

/**
 * Lifecycle time and cost report engine (pure functions).
 *
 * This module holds tag derivation, the PRD/TRD pair check and input validation
 * (TRD-001), the span ledger helpers (TRD-002), time arithmetic (TRD-003) and
 * attribution and totals (TRD-005). Rendering comes later. Idle gaps inside a span are
 * detected from activity timestamps (options.activity); buildPhaseReport passes them.
 * Pure except readPhaseDefinitions, which reads the shipped config file.
 * Callers pass paths and text in, and get plain results back.
 */

const fs = require('fs');
const path = require('path');

const TAG_PATTERN = /^[0-9]{4}-[0-9a-f]{8}-[a-z0-9][a-z0-9-]*$/;
const REF_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;
const STEM_PREFIX = /^(?:PRD|TRD)-/;
const PHASES = ['Plan', 'Implement', 'Test', 'Verification'];
const EVENTS = ['start', 'end'];
const DEFAULT_CONFIG_PATH = path.join(__dirname, '..', 'config', 'lifecycle-report.json');
const LEDGER_DIR = path.join('.ensemble', 'state', 'lifecycle');
const REPORTS_DIR = path.join('docs', 'reports');

function isString(v) {
  return typeof v === 'string' && v.length > 0;
}

/** True when `tag` is `<year>-<8 hex>-<slug>`. */
function isValidTag(tag) {
  return isString(tag) && TAG_PATTERN.test(tag);
}

/** True when `ref` is 1-64 chars of [A-Za-z0-9._-] and not a dot-only name. */
function isValidRef(ref) {
  return isString(ref) && REF_PATTERN.test(ref) && !/^\.+$/.test(ref);
}

/** Validate a tag; returns {ok:true, tag} or {ok:false, code:'INVALID_INPUT', message}. */
function validateTag(tag) {
  if (!isValidTag(tag)) {
    return { ok: false, code: 'INVALID_INPUT', message: 'tag must match <year>-<8 hex id>-<slug> (lowercase letters, digits, hyphens)' };
  }
  return { ok: true, tag };
}

/** Validate an optional ref. undefined/null are accepted (ref is optional). */
function validateRef(ref) {
  if (ref === undefined || ref === null) return { ok: true, ref: undefined };
  if (!isValidRef(ref)) {
    return { ok: false, code: 'INVALID_INPUT', message: 'ref must be 1-64 characters of [A-Za-z0-9._-]' };
  }
  return { ok: true, ref };
}

/**
 * The shared stem of a PRD or TRD file path: the basename without the PRD-/TRD-
 * prefix and the .md extension. Returns null when the name carries no valid stem.
 */
function stemOf(filePath, role) {
  if (!isString(filePath)) return null;
  const base = path.basename(filePath.replace(/\\/g, '/')).replace(/\.md$/i, '');
  const stem = base.replace(STEM_PREFIX, '');
  if (role && !base.startsWith(`${role}-`)) return null;
  return isValidTag(stem) && STEM_PREFIX.test(base) ? stem : null;
}

/** The PRD path named by a TRD's `prd_reference:` frontmatter (or 'Based on PRD:' line). */
function prdReferenceFromTrd(trdText) {
  if (!isString(trdText)) return null;
  const m = /^prd_reference:\s*["']?([^\s"']+)["']?\s*$/m.exec(trdText)
    || /^Based on PRD:\s*(\S+)\s*$/m.exec(trdText);
  return m ? m[1] : null;
}

/**
 * Derive the report tag for a PRD/TRD pair. The tag is the shared stem.
 * Mismatch gives TAG_MISMATCH naming both stems; a path with no valid stem gives
 * INVALID_INPUT. Nothing is written here; callers must not write on ok:false.
 */
function deriveTag(prdPath, trdPath) {
  const prdStem = stemOf(prdPath, 'PRD');
  const trdStem = stemOf(trdPath, 'TRD');
  if (!prdStem || !trdStem) {
    return {
      ok: false,
      code: 'INVALID_INPUT',
      message: `cannot derive a tag: PRD stem=${prdStem || 'invalid'} (${prdPath}), TRD stem=${trdStem || 'invalid'} (${trdPath})`,
    };
  }
  if (prdStem !== trdStem) {
    return {
      ok: false,
      code: 'TAG_MISMATCH',
      prdStem,
      trdStem,
      message: `PRD stem "${prdStem}" and TRD stem "${trdStem}" differ; no report written`,
    };
  }
  return { ok: true, tag: trdStem, prdStem, trdStem };
}

/**
 * Report path for a validated tag: <root>/docs/reports/<tag>-lifecycle-report.md.
 * Refuses (PATH_ESCAPE / INVALID_INPUT) anything that would leave docs/reports.
 */
function reportPathFor(root, tag) {
  const v = validateTag(tag);
  if (!v.ok) return v;
  if (!isString(root)) return { ok: false, code: 'INVALID_INPUT', message: 'root is required' };
  const dir = path.resolve(root, REPORTS_DIR);
  const target = path.resolve(dir, `${tag}-lifecycle-report.md`);
  if (path.dirname(target) !== dir) {
    return { ok: false, code: 'PATH_ESCAPE', message: 'report path escapes docs/reports' };
  }
  return { ok: true, reportPath: target };
}

/** Validate one phase-span mark {phase, event, ref?}; ok:true carries the clean values. */
function validateMark(mark) {
  const m = mark && typeof mark === 'object' ? mark : {};
  if (!PHASES.includes(m.phase)) {
    return { ok: false, code: 'INVALID_INPUT', message: `phase must be one of ${PHASES.join(', ')}` };
  }
  if (!EVENTS.includes(m.event)) {
    return { ok: false, code: 'INVALID_INPUT', message: `event must be one of ${EVENTS.join(', ')}` };
  }
  const r = validateRef(m.ref);
  if (!r.ok) return r;
  return { ok: true, phase: m.phase, event: m.event, ref: r.ref };
}

/** Ledger path for a validated tag: <root>/.ensemble/state/lifecycle/<tag>.jsonl. */
function ledgerPathFor(root, tag) {
  const v = validateTag(tag);
  if (!v.ok) return v;
  if (!isString(root)) return { ok: false, code: 'INVALID_INPUT', message: 'root is required' };
  const dir = path.resolve(root, LEDGER_DIR);
  const target = path.resolve(dir, `${tag}.jsonl`);
  if (path.dirname(target) !== dir) {
    return { ok: false, code: 'PATH_ESCAPE', message: 'ledger path escapes .ensemble/state/lifecycle' };
  }
  return { ok: true, ledgerPath: target, ledgerDir: dir };
}

/**
 * Read the phase definitions (the activities counted in each phase) from the shipped
 * config. Identical for every report: no per-feature input is accepted. Returns
 * {ok:true, phases:[{id, activities[]}]} in the fixed lifecycle order.
 */
function readPhaseDefinitions(configPath = DEFAULT_CONFIG_PATH) {
  let cfg;
  try {
    cfg = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  } catch (e) {
    return { ok: false, code: 'CONFIG_ERROR', message: `cannot read lifecycle report config: ${e.message}` };
  }
  const list = cfg && Array.isArray(cfg.phases) ? cfg.phases : [];
  const ids = list.map(p => p && p.id);
  const okShape = ids.length === PHASES.length && PHASES.every((id, i) => ids[i] === id)
    && list.every(p => Array.isArray(p.activities) && p.activities.length > 0 && p.activities.every(isString));
  if (!okShape) {
    return { ok: false, code: 'CONFIG_ERROR', message: `config must define ${PHASES.join(', ')} in order, each with a non-empty activities list` };
  }
  return { ok: true, phases: list.map(p => ({ id: p.id, activities: p.activities.slice() })) };
}

const DEFAULT_IDLE_THRESHOLD_SEC = 1800;
const UNKNOWN = 'unknown';
const ISO_TS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

function toMs(ts) {
  if (ts instanceof Date) return ts.getTime();
  if (typeof ts === 'number') return Number.isFinite(ts) ? ts : NaN;
  if (!isString(ts) || !ISO_TS.test(ts)) return NaN;
  // Reject impossible calendar/clock values (2026-02-30, hour 24) that Date.parse would roll over.
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/.exec(ts);
  const [y, mo, d, h, mi] = m.slice(1, 6).map(Number);
  const sec = m[6] === undefined ? undefined : Number(m[6]);
  const cal = new Date(Date.UTC(y, mo - 1, d));
  if (cal.getUTCFullYear() !== y || cal.getUTCMonth() !== mo - 1 || cal.getUTCDate() !== d) return NaN;
  if (h > 23 || mi > 59 || (sec !== undefined && sec > 59)) return NaN;
  return Date.parse(ts);
}

function unknownTime(reason) {
  return { elapsedSec: UNKNOWN, activeSec: UNKNOWN, gaps: [], reason };
}

/**
 * Pair a phase's ledger entries into closed segments. Entries are taken in ledger order
 * (append order). A start with no later end, an end with no start, an unparseable
 * timestamp, or two starts in a row (the first never ended) make the phase unknown.
 * Returns {ok:true, segments:[{startMs,endMs}]} or {ok:false, reason}.
 */
function segmentsFromEntries(entries, phase) {
  const list = (Array.isArray(entries) ? entries : []).filter(e => e && e.phase === phase);
  if (list.length === 0) return { ok: false, reason: `no ${phase} start or end record` };
  const segments = [];
  let open = null;
  for (const e of list) {
    const ms = toMs(e.ts);
    if (!Number.isFinite(ms) || !EVENTS.includes(e.event)) return { ok: false, reason: `${phase} has an unreadable record` };
    if (e.event === 'start') {
      if (open !== null) return { ok: false, reason: `${phase} has a start with no end` };
      open = ms;
    } else {
      if (open === null) return { ok: false, reason: `${phase} has an end with no start` };
      segments.push({ startMs: open, endMs: ms });
      open = null;
    }
  }
  if (open !== null) return { ok: false, reason: `${phase} has a start with no end` };
  return { ok: true, segments };
}

/**
 * Elapsed (wall-clock) and active time, in seconds, for closed segments.
 *  - elapsed: first start to last end, so it includes every gap.
 *  - active: elapsed with idle gaps removed. A gap is (a) the time between one segment's end
 *    and the next segment's start (paused, parked for failure, resumed later), or (b) a span
 *    longer than idleThresholdSec between activity timestamps inside a segment (with no
 *    activity timestamps there is no evidence of idleness, so the span counts as active).
 *  Every removed gap is listed in `gaps` ({startMs,endMs,seconds,kind}) so none is silent.
 * A negative delta (end before start) is clamped to 0, as run-trace.js does.
 * `activity` is an optional list of timestamps that show work was happening.
 */
function computeTime(segments, options = {}) {
  const threshold = Number.isFinite(options.idleThresholdSec) && options.idleThresholdSec >= 0
    ? options.idleThresholdSec : DEFAULT_IDLE_THRESHOLD_SEC;
  const segs = (Array.isArray(segments) ? segments : []).map(s => ({ startMs: toMs(s && s.startMs), endMs: toMs(s && s.endMs) }));
  if (segs.length === 0 || segs.some(s => !Number.isFinite(s.startMs) || !Number.isFinite(s.endMs))) {
    return unknownTime('missing start or end record');
  }
  const acts = (Array.isArray(options.activity) ? options.activity : []).map(toMs).filter(Number.isFinite).sort((a, b) => a - b);
  // Clamp negative deltas, then merge overlapping segments so shared time is counted once.
  const ordered = [];
  segs.map(s => ({ startMs: s.startMs, endMs: Math.max(s.startMs, s.endMs) }))
    .sort((a, b) => a.startMs - b.startMs)
    .forEach(s => {
      const prev = ordered[ordered.length - 1];
      if (prev && s.startMs <= prev.endMs) prev.endMs = Math.max(prev.endMs, s.endMs);
      else ordered.push(s);
    });
  const first = ordered[0].startMs;
  const last = ordered[ordered.length - 1].endMs;
  const elapsedMs = last - first; // >= 0: merged segments are clamped and sorted

  const gaps = [];
  let activeMs = 0;
  ordered.forEach((s, i) => {
    const { endMs: end } = s; // clamped to >= start when merging
    const inside = acts.filter(t => t > s.startMs && t < end);
    // With no activity records there is no evidence of idleness: the span counts as active.
    const points = inside.length > 0 ? [s.startMs, ...inside, end] : [s.startMs, end];
    for (let k = 1; k < points.length; k += 1) {
      const d = points[k] - points[k - 1];
      if (inside.length > 0 && d > threshold * 1000) gaps.push({ startMs: points[k - 1], endMs: points[k], seconds: d / 1000, kind: 'idle' });
      else activeMs += d;
    }
    if (i > 0) {
      const prevEnd = ordered[i - 1].endMs;
      const d = s.startMs - prevEnd;
      if (d > 0) gaps.push({ startMs: prevEnd, endMs: s.startMs, seconds: d / 1000, kind: 'parked' });
    }
  });
  gaps.sort((a, b) => a.startMs - b.startMs);
  // Merged, clamped segments keep activeMs <= elapsedMs; the min is a cheap safety bound.
  const activeSec = Math.min(activeMs, elapsedMs) / 1000;
  return { elapsedSec: elapsedMs / 1000, activeSec, gaps };
}

/** Time for one phase from ledger entries. Unknown (both figures) when the record is incomplete. */
function phaseTime(entries, phase, options = {}) {
  const seg = segmentsFromEntries(entries, phase);
  if (!seg.ok) return unknownTime(seg.reason);
  return computeTime(seg.segments, options);
}

/**
 * Find every run whose indexed artifacts include the pair's PRD or TRD path, through an
 * injected reader: reader(path) -> the run-index-cli `resolve-by-artifact` result
 * ({ok:true, run:<record|null>}); a bare record or null is also accepted. Runs are
 * de-duplicated by runId. Never throws: a failing lookup is recorded in `errors`.
 */
function lookupRuns(pair, reader) {
  const paths = [pair && pair.prdPath, pair && pair.trdPath].filter(isString);
  const runs = [];
  const errors = [];
  for (const p of paths) {
    let res;
    try {
      res = typeof reader === 'function' ? reader(p) : null;
    } catch (e) {
      errors.push({ path: p, message: String(e && e.message) });
      continue;
    }
    if (res && res.ok === false) { errors.push({ path: p, message: res.message || res.code || 'lookup failed' }); continue; }
    // {ok:true} with no run key means no run; a bare record (no ok key) is also accepted.
    const run = res && res.ok === true ? (res.run || null) : (res && res.run !== undefined ? res.run : res);
    if (run && typeof run === 'object' && !isString(run.runId)) { errors.push({ path: p, message: 'run record has no runId' }); continue; }
    if (run && typeof run !== 'object') { errors.push({ path: p, message: 'run lookup returned a non-object' }); continue; }
    if (run && typeof run === 'object' && isString(run.runId) && !runs.some(r => r.runId === run.runId)) runs.push(run);
  }
  return { runIds: runs.map(r => r.runId), runs, errors };
}

/** Plan window of one run: run creation to its `beads_plan` artifact. Null when either is missing. */
function planSegmentFromRun(run) {
  // A re-planned run may carry several beads_plan artifacts: the latest recordedAt closes the window.
  const plans = run && Array.isArray(run.artifacts)
    ? run.artifacts.filter(a => a && (a.producingStage === 'beads_plan' || a.type === 'beads_plan')) : [];
  const startMs = toMs(run && run.createdAt);
  const planEnds = plans.map(a => toMs(a.recordedAt)).filter(Number.isFinite);
  const endMs = planEnds.length > 0 ? Math.max(...planEnds) : NaN;
  return Number.isFinite(startMs) && Number.isFinite(endMs) ? { startMs, endMs } : null;
}

/**
 * Plan time for a pair. Runs found through the reader win (window = creation to beads_plan
 * artifact, one segment per run); with no usable run, Plan marks in the ledger are used;
 * otherwise unknown. Always returns the run ids found.
 */
function planTime(pair, reader, entries, options = {}) {
  const found = lookupRuns(pair, reader);
  const segments = found.runs.map(planSegmentFromRun).filter(Boolean);
  const skippedRunIds = found.runs.filter(r => !planSegmentFromRun(r)).map(r => r.runId);
  let time;
  let source;
  if (segments.length > 0) {
    time = computeTime(segments, options);
    source = 'run-index';
  } else {
    time = phaseTime(entries, 'Plan', options);
    source = time.elapsedSec === UNKNOWN ? 'none' : 'marks';
  }
  let planSegments = segments;
  if (source !== 'run-index') {
    const seg = segmentsFromEntries(entries, 'Plan');
    planSegments = seg.ok ? seg.segments : [];
  }
  return { ...time, source, segments: planSegments, runIds: found.runIds, skippedRunIds, lookupErrors: found.errors };
}

const NO_ACTIVITY = 'no recorded activity';

/**
 * Attribute usage records to phase spans. `spans` is [{phase, startMs, endMs}]. A record
 * counts once, in the earliest-started span that covers its timestamp (ties go to the
 * earlier phase in PHASES order). A record no span covers, or whose timestamp cannot be
 * read, is `unattributed`. Returns {byPhase: {phase: records[]}, unattributed: records[]}.
 */
function attributeUsage(records, spans) {
  const order = p => { const i = PHASES.indexOf(p); return i < 0 ? PHASES.length : i; };
  const sorted = (Array.isArray(spans) ? spans : [])
    .filter(sp => sp && Number.isFinite(sp.startMs) && Number.isFinite(sp.endMs))
    .sort((a, b) => a.startMs - b.startMs || order(a.phase) - order(b.phase));
  const byPhase = {};
  for (const ph of PHASES) byPhase[ph] = [];
  const unattributed = [];
  for (const r of Array.isArray(records) ? records : []) {
    const t = toMs(r && r.ts);
    const span = Number.isFinite(t) ? sorted.find(sp => t >= sp.startMs && t <= sp.endMs) : null;
    if (span) (byPhase[span.phase] = byPhase[span.phase] || []).push(r);
    else unattributed.push(r);
  }
  return { byPhase, unattributed };
}

function sumKnown(phases, pick) {
  const known = phases.filter(p => pick(p) !== null);
  return { known, missing: phases.filter(p => pick(p) === null).map(p => p.phase), total: known.reduce((a, p) => a + pick(p), 0) };
}

/**
 * Phase figures and totals. input:
 *   entries     ledger entries ({phase,event,ts})
 *   pair        {prdPath, trdPath} for the Plan run lookup
 *   runReader   see lookupRuns (optional)
 *   usage       readUsage result ({ok, records, skippedLines} or {ok:false, reason})
 *   priceList   loadPriceList result
 *   priceUsage  optional pricing function (default: lifecycle-usage-sources.priceUsage)
 *   options     {idleThresholdSec}
 * Every phase is present. A phase with no span is marked `no recorded activity` and its
 * time and cost are unknown (never zero). Each phase's usage timestamps are passed to
 * computeTime as `activity`, so idle gaps inside a span are detected.
 */
function buildPhaseReport(input = {}) {
  const entries = Array.isArray(input.entries) ? input.entries : [];
  const options = input.options || {};
  const priceFn = input.priceUsage || require('./lifecycle-usage-sources').priceUsage;
  const usage = input.usage || { ok: false, status: 'unavailable', reason: 'no usage source' };
  const records = usage.ok ? usage.records || [] : [];

  const plan = planTime(input.pair || {}, input.runReader, entries, options);
  const segmentsOf = {};
  const reasonOf = {};
  for (const ph of PHASES) {
    if (ph === 'Plan') {
      segmentsOf[ph] = plan.segments;
      reasonOf[ph] = plan.reason;
    } else {
      const seg = segmentsFromEntries(entries, ph);
      segmentsOf[ph] = seg.ok ? seg.segments : [];
      reasonOf[ph] = seg.ok ? null : seg.reason;
    }
  }
  const spans = [];
  for (const ph of PHASES) for (const sg of segmentsOf[ph] || []) spans.push({ phase: ph, startMs: sg.startMs, endMs: sg.endMs });
  const att = attributeUsage(records, spans);

  const unavailableCost = () => ({ label: 'unknown', currency: 'USD', usd: null, reason: usage.reason || 'usage unavailable', models: [] });
  const phases = PHASES.map(ph => {
    const segs = segmentsOf[ph] || [];
    const mine = att.byPhase[ph] || [];
    const hasEntries = entries.some(e => e && e.phase === ph);
    let time;
    if (segs.length > 0) time = computeTime(segs, { ...options, activity: mine.map(r => r.ts) });
    else time = unknownTime(reasonOf[ph] || `no ${ph} start or end record`);
    const cost = usage.ok ? priceFn(mine, input.priceList) : unavailableCost();
    const status = segs.length === 0 && !hasEntries && !(ph === 'Plan' && plan.runIds.length > 0) ? NO_ACTIVITY
      : segs.length === 0 ? 'unknown' : 'recorded';
    return {
      phase: ph,
      status,
      elapsedSec: time.elapsedSec,
      activeSec: time.activeSec,
      gaps: time.gaps,
      cost,
      usageRecords: mine.length,
      ...(time.reason ? { reason: time.reason } : {}),
    };
  });

  const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const tElapsed = sumKnown(phases, p => num(p.elapsedSec));
  const tActive = sumKnown(phases, p => num(p.activeSec));
  const tCost = sumKnown(phases, p => (p.cost.label === 'measured' ? num(p.cost.usd) : null));
  for (const p of phases) {
    p.share = {
      elapsed: num(p.elapsedSec) !== null && tElapsed.total > 0 ? p.elapsedSec / tElapsed.total : null,
      cost: num(p.cost.label === 'measured' ? p.cost.usd : null) !== null && tCost.total > 0 ? p.cost.usd / tCost.total : null,
    };
  }
  const totals = {
    elapsedSec: tElapsed.known.length > 0 ? tElapsed.total : UNKNOWN,
    activeSec: tActive.known.length > 0 ? tActive.total : UNKNOWN,
    time: { partial: tElapsed.missing.length > 0, phasesKnown: tElapsed.known.length, phasesUnknown: tElapsed.missing.length, missingPhases: tElapsed.missing },
    cost: {
      label: tCost.known.length === 0 ? 'unknown' : tCost.missing.length > 0 ? 'partial' : 'measured',
      currency: 'USD',
      usd: tCost.known.length > 0 ? tCost.total : null,
      partial: tCost.missing.length > 0,
      excludesUnattributed: att.unattributed.length > 0,
      phasesKnown: tCost.known.length,
      phasesUnknown: tCost.missing.length,
      missingPhases: tCost.missing,
    },
  };
  const unattributed = {
    records: att.unattributed.length,
    cost: !usage.ok ? unavailableCost()
      : att.unattributed.length === 0 ? { label: 'measured', currency: 'USD', usd: 0 }
        : priceFn(att.unattributed, input.priceList),
  };
  return {
    phases,
    totals,
    unattributed,
    usage: { ok: Boolean(usage.ok), status: usage.ok ? 'available' : usage.status || 'unavailable', reason: usage.reason || null, records: records.length, skippedLines: usage.skippedLines || 0 },
    plan: { source: plan.source, runIds: plan.runIds, skippedRunIds: plan.skippedRunIds, lookupErrors: plan.lookupErrors },
  };
}

/**
 * Default reader: runs `run-index-cli.js resolve-by-artifact` for one path and returns its
 * parsed JSON. `exec(file, args, input)` is injectable (default child_process.execFileSync).
 */
function makeRunIndexReader(projectRoot, exec) {
  const run = exec || ((file, args, input) => require('child_process').execFileSync(file, args, { input, encoding: 'utf8', timeout: 15000, maxBuffer: 4 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] }));
  const cli = path.join(__dirname, 'run-index-cli.js');
  return artifactPath => {
    try {
      return JSON.parse(run(process.execPath, [cli, 'resolve-by-artifact'], JSON.stringify({ projectRoot, path: artifactPath })));
    } catch (e) {
      // The CLI exits non-zero with a JSON {ok:false, code, message} on stdout; keep that detail.
      try {
        const body = JSON.parse(String(e && e.stdout));
        if (body && body.ok === false) return body;
      } catch (_ignored) { /* not JSON: fall through */ }
      throw e;
    }
  };
}

module.exports = {
  NO_ACTIVITY,
  attributeUsage,
  buildPhaseReport,
  makeRunIndexReader,
  DEFAULT_IDLE_THRESHOLD_SEC,
  UNKNOWN,
  segmentsFromEntries,
  computeTime,
  phaseTime,
  lookupRuns,
  planSegmentFromRun,
  planTime,
  PHASES,
  EVENTS,
  DEFAULT_CONFIG_PATH,
  validateMark,
  ledgerPathFor,
  readPhaseDefinitions,
  TAG_PATTERN,
  REF_PATTERN,
  isValidTag,
  isValidRef,
  validateTag,
  validateRef,
  stemOf,
  prdReferenceFromTrd,
  deriveTag,
  reportPathFor,
};
