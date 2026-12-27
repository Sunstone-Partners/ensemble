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
 * as ONE final argument, unless `"scope": "project"` (project-wide checker such as
 * `tsc --noEmit`): then it runs as written and only the edited file's changed lines
 * are reported. Optional `"debugStatements"` (true | false | {enabled, defaults,
 * patterns:[{name,match,pattern}]}) tunes the non-blocking debug-statement warning.
 */

const fs = require('fs');
const path = require('path');

const CHECKS_FILE = path.join('.ensemble', 'checks.json');
const MODES = ['check', 'format'];
const DEFAULT_TIMEOUT_SEC = 30;
const MAX_TIMEOUT_SEC = 600;
const ENTRY_KEYS = ['name', 'match', 'run', 'mode', 'timeoutSec', 'scope'];
const SCOPES = ['file', 'project'];
const DEBUG_KEYS = ['enabled', 'defaults', 'patterns'];
const DEBUG_PATTERN_KEYS = ['name', 'match', 'pattern'];
const MAX_PATTERN_LEN = 200;
const MAX_SCAN_LINE = 500; // lines are truncated before matching so no pattern can run long
const TOP_KEYS = ['checks', 'debugStatements'];

/**
 * Built-in debug-statement patterns (br-o4kg6.5), chosen by the edited file's extension (the stack).
 * Overridable in checks.json under "debugStatements" (see validateDebugStatements).
 */
const DEFAULT_DEBUG_PATTERNS = [
  { name: 'console-log', match: ['**/*.{js,jsx,mjs,cjs,ts,tsx}'], pattern: '\\bconsole\\.(log|debug|trace)\\s*\\(' },
  { name: 'debugger', match: ['**/*.{js,jsx,mjs,cjs,ts,tsx}'], pattern: '^\\s*debugger;?\\s*$' },
  { name: 'python-print', match: ['**/*.py'], pattern: '^\\s*print\\s*\\(' },
  { name: 'python-breakpoint', match: ['**/*.py'], pattern: '\\b(breakpoint\\s*\\(|pdb\\.set_trace\\s*\\()' },
  { name: 'rust-dbg', match: ['**/*.rs'], pattern: '\\bdbg!\\s*\\(' },
  { name: 'ruby-debugger', match: ['**/*.rb'], pattern: '\\b(binding\\.pry|byebug|debugger)\\b' },
];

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
    if (!TOP_KEYS.includes(k)) errors.push(`unknown top-level key "${k}"`);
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
    const scope = raw.scope === undefined ? 'file' : raw.scope;
    if (!SCOPES.includes(scope)) errors.push(`${at}: "scope" must be one of ${SCOPES.join(', ')}`);
    else if (scope === 'project' && mode === 'format') errors.push(`${at}: a "format" check cannot have scope "project"`);
    checks.push({ name: raw.name, match: globs, run: raw.run, mode, timeoutSec, scope });
  });
  const debug = validateDebugStatements(config.debugStatements, errors);
  if (errors.length) return { ok: false, checks: [], errors };
  return { ok: true, checks, debug, errors: [] };
}

/**
 * Normalise "debugStatements": absent => defaults on; `false` => off; `{enabled, defaults, patterns}`.
 * `patterns` are added to the built-ins unless `defaults` is false. Returns { enabled, rules }.
 */
function validateDebugStatements(raw, errors) {
  const at = 'debugStatements';
  const builtin = DEFAULT_DEBUG_PATTERNS.map((r) => ({ ...r, regex: new RegExp(r.pattern) }));
  if (raw === undefined) return { enabled: true, rules: builtin };
  if (raw === false) return { enabled: false, rules: [] };
  if (raw === true) return { enabled: true, rules: builtin };
  if (!isObject(raw)) { errors.push(`${at}: must be true, false or an object`); return { enabled: false, rules: [] }; }
  for (const k of Object.keys(raw)) if (!DEBUG_KEYS.includes(k)) errors.push(`${at}: unknown key "${k}"`);
  for (const k of ['enabled', 'defaults']) {
    if (raw[k] !== undefined && typeof raw[k] !== 'boolean') errors.push(`${at}: "${k}" must be a boolean`);
  }
  const custom = [];
  if (raw.patterns !== undefined && !Array.isArray(raw.patterns)) errors.push(`${at}: "patterns" must be an array`);
  else (raw.patterns || []).forEach((p, i) => {
    const pat = `${at}.patterns[${i}]`;
    if (!isObject(p)) { errors.push(`${pat} must be an object`); return; }
    for (const k of Object.keys(p)) if (!DEBUG_PATTERN_KEYS.includes(k)) errors.push(`${pat}: unknown key "${k}"`);
    const globs = typeof p.match === 'string' ? [p.match] : p.match;
    if (!isText(p.name)) errors.push(`${pat}: "name" must be a non-empty string`);
    if (!Array.isArray(globs) || globs.length === 0 || !globs.every(isText)) errors.push(`${pat}: "match" must be a non-empty glob string or array of globs`);
    if (!isText(p.pattern)) { errors.push(`${pat}: "pattern" must be a non-empty regular expression string`); return; }
    if (p.pattern.length > MAX_PATTERN_LEN) { errors.push(`${pat}: "pattern" is longer than ${MAX_PATTERN_LEN} characters`); return; }
    if (/\([^)]*[+*][^)]*\)\s*[+*{]/.test(p.pattern)) { errors.push(`${pat}: "pattern" has a nested quantifier (risk of catastrophic backtracking)`); return; }
    let regex;
    try { regex = new RegExp(p.pattern); } catch (e) { errors.push(`${pat}: "pattern" is not a valid regular expression (${e.message})`); return; }
    custom.push({ name: p.name, match: globs, pattern: p.pattern, regex });
  });
  const enabled = raw.enabled !== false;
  return { enabled, rules: enabled ? [...(raw.defaults === false ? [] : builtin), ...custom] : [] };
}

/**
 * Debug statements in `text` for the edited file `rel`. `changed` is a Set of 1-based line
 * numbers, or null for the whole file. Lines that are only a comment are skipped.
 * Returns [{ line, name, text }] in line order.
 */
function findDebugStatements(debug, rel, text, changed) {
  if (!debug || !debug.enabled) return [];
  const rules = debug.rules.filter((r) => r.match.some((g) => globMatches(g, rel)));
  if (rules.length === 0) return [];
  const found = [];
  String(text).split(/\r?\n/).forEach((line, i) => {
    let src = line;
    const n = i + 1;
    if (src.length > MAX_SCAN_LINE) src = src.slice(0, MAX_SCAN_LINE);
    if (changed !== null && !changed.has(n)) return;
    if (/^\s*(\/\/|#|\*|\/\*)/.test(src)) return;
    const hit = rules.find((r) => r.regex.test(src));
    if (hit) found.push({ line: n, name: hit.name, text: src.trim().slice(0, 120) });
  });
  return found;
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
  return { status: 'ok', checks: v.checks, debug: v.debug };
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

/**
 * argv for a no-shell spawn. A file-scope check gets the edited path as ONE final argument; a
 * project-scope check (a type checker that needs tsconfig.json) runs without it.
 */
function spawnArgsFor(check, absFile) {
  const rest = check.run.slice(1);
  return { command: check.run[0], args: check.scope === 'project' ? rest : [...rest, absFile], options: { shell: false } };
}

module.exports = {
  CHECKS_FILE,
  DEFAULT_TIMEOUT_SEC,
  validateChecks,
  loadChecks,
  globToRegExp,
  matchChecks,
  spawnArgsFor,
  findDebugStatements,
  DEFAULT_DEBUG_PATTERNS,
};
