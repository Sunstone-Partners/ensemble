'use strict';

/**
 * Edit-check configuration: `.ensemble/checks.json` schema, validation and
 * matching (TRD-011). Pure and dependency-free; no process is spawned here
 * except through `spawnArgsFor`, which only builds argv for a no-shell spawn.
 *
 * File shape:
 *   { "checks": [ { "name": "eslint", "match": ["**\/*.js"], "run": ["npx","eslint"],
 *                   "mode": "check"|"format", "timeoutSec": 30 } ] }
 *
 * `match` is a glob (or list of globs) against the project-relative path.
 * A glob without a slash matches the basename at any depth. `run` is an argv
 * array: it is never passed through a shell, and the edited path is appended
 * as ONE final argument.
 */

const fs = require('fs');
const path = require('path');

const CHECKS_FILE = path.join('.ensemble', 'checks.json');
const MODES = ['check', 'format'];
const DEFAULT_TIMEOUT_SEC = 30;
const MAX_TIMEOUT_SEC = 600;
const ENTRY_KEYS = ['name', 'match', 'run', 'mode', 'timeoutSec'];

function isObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}
function isText(v) {
  return typeof v === 'string' && v.trim() !== '';
}

/** Validate a parsed config. Returns { ok, checks, errors }. */
function validateChecks(config) {
  const errors = [];
  if (!isObject(config)) return { ok: false, checks: [], errors: ['top level must be an object'] };
  for (const k of Object.keys(config)) {
    if (k !== 'checks') errors.push(`unknown top-level key "${k}"`);
  }
  if (!Array.isArray(config.checks)) {
    errors.push('"checks" must be an array');
    return { ok: false, checks: [], errors };
  }
  const checks = [];
  const names = new Set();
  config.checks.forEach((raw, i) => {
    const at = `checks[${i}]`;
    if (!isObject(raw)) { errors.push(`${at} must be an object`); return; }
    for (const k of Object.keys(raw)) {
      if (!ENTRY_KEYS.includes(k)) errors.push(`${at}: unknown key "${k}"`);
    }
    if (!isText(raw.name)) errors.push(`${at}: "name" must be a non-empty string`);
    else if (names.has(raw.name)) errors.push(`${at}: duplicate name "${raw.name}"`);
    else names.add(raw.name);

    const globs = typeof raw.match === 'string' ? [raw.match] : raw.match;
    if (!Array.isArray(globs) || globs.length === 0 || !globs.every(isText)) {
      errors.push(`${at}: "match" must be a non-empty glob string or array of globs`);
    }
    if (!Array.isArray(raw.run) || raw.run.length === 0 || !raw.run.every(isText)) {
      errors.push(`${at}: "run" must be a non-empty argv array of strings`);
    }
    const mode = raw.mode === undefined ? 'check' : raw.mode;
    if (!MODES.includes(mode)) errors.push(`${at}: "mode" must be one of ${MODES.join(', ')}`);
    let timeoutSec = DEFAULT_TIMEOUT_SEC;
    if (raw.timeoutSec !== undefined) {
      if (!Number.isFinite(raw.timeoutSec) || raw.timeoutSec <= 0 || raw.timeoutSec > MAX_TIMEOUT_SEC) {
        errors.push(`${at}: "timeoutSec" must be a number in (0, ${MAX_TIMEOUT_SEC}]`);
      } else timeoutSec = raw.timeoutSec;
    }
    checks.push({ name: raw.name, match: globs, run: raw.run, mode, timeoutSec });
  });
  if (errors.length) return { ok: false, checks: [], errors };
  return { ok: true, checks, errors: [] };
}

/**
 * Load `.ensemble/checks.json` under `root`.
 * Absent file: { status:'absent', checks:[] } (no command runs).
 * Malformed: { status:'invalid', checks:[], warning } with ONE warning naming the error.
 */
function loadChecks(root) {
  const file = path.join(root, CHECKS_FILE);
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e && e.code === 'ENOENT') return { status: 'absent', checks: [] };
    return { status: 'invalid', checks: [], warning: `${CHECKS_FILE}: cannot read (${e.message}); no checks run` };
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    return { status: 'invalid', checks: [], warning: `${CHECKS_FILE}: invalid JSON (${e.message}); no checks run` };
  }
  const v = validateChecks(parsed);
  if (!v.ok) {
    return { status: 'invalid', checks: [], warning: `${CHECKS_FILE}: ${v.errors.join('; ')}; no checks run` };
  }
  return { status: 'ok', checks: v.checks };
}

/** Compile a glob to a RegExp. Supports ** * ? {a,b} and character-literal rest. */
function globToRegExp(glob) {
  let re = '';
  let braces = 0;
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        i++;
        if (glob[i + 1] === '/') { i++; re += '(?:.*/)?'; } else re += '.*';
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else if (c === '{') { braces++; re += '(?:'; }
    else if (c === '}' && braces > 0) { braces--; re += ')'; }
    else if (c === ',' && braces > 0) re += '|';
    else re += c.replace(/[.+^$()|[\]\\{}]/g, '\\$&');
  }
  while (braces-- > 0) re += ')';
  return new RegExp(`^${re}$`);
}

/** Normalise an edited path to project-relative POSIX form; null when outside root. */
function relativePath(root, file) {
  const abs = path.isAbsolute(file) ? file : path.join(root, file);
  const rel = path.relative(root, abs);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return rel.split(path.sep).join('/');
}

function globMatches(glob, rel) {
  const target = glob.includes('/') ? rel : rel.slice(rel.lastIndexOf('/') + 1);
  return globToRegExp(glob.replace(/^\.\//, '')).test(target);
}

/** Checks whose `match` covers the edited file (empty when none or outside root). */
function matchChecks(checks, root, file) {
  const rel = relativePath(root, file);
  if (rel === null) return [];
  return checks.filter((c) => c.match.some((g) => globMatches(g, rel)));
}

/** argv for a no-shell spawn: the edited path is ONE final argument. */
function spawnArgsFor(check, absFile) {
  return { command: check.run[0], args: [...check.run.slice(1), absFile], options: { shell: false } };
}

module.exports = {
  CHECKS_FILE,
  DEFAULT_TIMEOUT_SEC,
  validateChecks,
  loadChecks,
  globToRegExp,
  matchChecks,
  spawnArgsFor,
};
