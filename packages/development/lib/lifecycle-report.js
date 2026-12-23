'use strict';

/**
 * Lifecycle time and cost report engine (pure functions).
 *
 * This module currently holds tag derivation, the PRD/TRD pair check and input
 * validation (TRD-001). Later tasks add windows, attribution and rendering.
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

module.exports = {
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
