'use strict';
// config-protection: block edits that weaken lint / format / type-check / test configuration.
// The check compares the text before and after an edit and counts weakening signals; an edit is
// blocked only when it ADDS signals (or lowers a coverage threshold), so strengthening and
// unrelated edits pass. Heuristic by design: any internal error or odd input means "allowed".
const fs = require('fs');
const path = require('path');

const count = (re, s) => (s.match(re) || []).length;
const TS_STRICT = 'strict|noImplicitAny|strictNullChecks|strictFunctionTypes|strictBindCallApply|strictPropertyInitialization|noImplicitThis|alwaysStrict|useUnknownInCatchVariables|noUncheckedIndexedAccess|noImplicitReturns|noFallthroughCasesInSwitch|noUnusedLocals|noUnusedParameters|exactOptionalPropertyTypes|noImplicitOverride|checkJs';
const THRESHOLD_RE = /\b(branches|functions|lines|statements|fail[_-]under|cov-fail-under|minimum[_-]coverage|coverage[_-]threshold)\b["']?\s*(?:[:=]\s*)?["']?(\d+(?:\.\d+)?)/gi;

// Each signal: [label, fn(text) -> number]. More after than before = weakened.
// A rule's severity is written quoted (JSON, JS: "off", 'warn') or bare (YAML, JS keys: `semi: 0`, `no-console: off`).
// The bare form may only start where the run of key characters starts ((?<!...)); otherwise every position inside a long run
// is a start that scans to the end of the run, which is quadratic and can outlast the hook's timeout (a timed-out hook allows).
const RULE_KEY = '(?:["\'][@\\w\\/.-]+["\']|(?<![@\\w\\/.-])[@\\w\\/.-]+)';
const LINT_OFF = [
  ['turns a rule off', (s) => count(/["']off["']/g, s) + count(new RegExp(`${RULE_KEY}\\s*:\\s*(?:0|off)(?![\\w.-])`, 'g'), s) + count(/\[\s*0\s*[,\]]/g, s)],
  // An error turned into a warn: warns rise while errors fall, or one rule that was an error is now a warn. A new rule added at
  // warn raises the warn count only, so it is a strengthening edit and passes.
  ['downgrades a rule to a warning', null, (before, after) =>
    (severities(after, 'warn') > severities(before, 'warn') && severities(after, 'error') < severities(before, 'error')) ||
    downgradedRules(before, after)],
  ['adds an ignore or inline disable', (s) => count(/\b(?:ignores|ignorePatterns|eslint-disable)\b/g, s)],
];
// Rule name -> severity ('error' or 'warn') for every rule written with one, so a rule that was an error and is now a warn is seen
// even when the edit also adds an error elsewhere.
function ruleSeverities(s) {
  const m = new Map();
  for (const x of s.matchAll(new RegExp(`(${RULE_KEY})\\s*:\\s*(?:\\[\\s*)?["']?(error|warn|2|1)(?![\\w.-])`, 'g'))) {
    m.set(x[1].replace(/^["']|["']$/g, ''), x[2] === 'error' || x[2] === '2' ? 'error' : 'warn');
  }
  return m;
}
function downgradedRules(before, after) {
  const a = ruleSeverities(after);
  for (const [k, v] of ruleSeverities(before)) if (v === 'error' && a.get(k) === 'warn') return true;
  return false;
}
function severities(s, word) {
  return count(new RegExp(`["']${word}["']`, 'g'), s) + count(new RegExp(`:\\s*${word}(?![\\w.-])`, 'g'), s);
}
const KINDS = [
  { re: /^(\.eslintrc(\..+)?|eslint\.config\..+)$/, signals: LINT_OFF },
  { re: /^(biome\.jsonc?)$/, signals: [...LINT_OFF, ['disables a check', (s) => count(/["']enabled["']\s*:\s*false/g, s)]] },
  { re: /^(\.prettierrc(\..+)?|prettier\.config\..+)$/, signals: [['formats only files carrying a pragma', (s) => count(/requirePragma["']?\s*[:=]\s*true/g, s)]] },
  { re: /^tsconfig([.\-].*)?\.json$/, signals: [
    ['turns a strictness flag off', (s) => count(new RegExp(`["'](?:${TS_STRICT})["']\\s*:\\s*false`, 'g'), s)],
    ['removes a strictness flag', (s) => -count(new RegExp(`["'](?:${TS_STRICT})["']\\s*:\\s*true`, 'g'), s)],
  ] },
  { re: /^(\.?ruff\.toml)$/, signals: [
    ['adds ignored rules or excluded paths', (s) => (s.match(/\b(?:ignore|extend-ignore|per-file-ignores|exclude|extend-exclude|unfixable)\b[^\n=]{0,200}=\s*(\[[^\]]{0,5000}\]|\{[^}]{0,5000}\})/g) || []).reduce((n, m) => n + count(/["'][^"']+["']/g, m), 0)],
  ] },
  { re: /^(\.rubocop(_todo)?\.yml)$/, signals: [
    ['disables a cop', (s) => count(/\bEnabled:\s*false/gi, s)],
    ['excludes paths or adds a todo file', (s) => count(/\bExclude:|rubocop_todo|rubocop:disable/g, s)],
  ] },
  { re: /^(jest\.config\..+|vitest\.(config|workspace)\..+|\.nycrc(\..+)?|\.c8rc(\..+)?|\.coveragerc|pytest\.ini|tox\.ini|setup\.cfg|\.rspec|phpunit\.xml(\.dist)?|codecov\.ya?ml|\.codecov\.ya?ml|karma\.conf\..+|playwright\.config\..+|\.simplecov|nyc\.config\..+)$/, signals: [
    ['adds ignored or skipped tests/paths', (s) => (s.match(/\b(?:testPathIgnorePatterns|coveragePathIgnorePatterns|modulePathIgnorePatterns|exclude|omit|skip|ignore)\b["']?\s*[:=]\s*(\[[^\]]{0,5000}\]|["'][^"'\n]{0,5000}["'])/g) || []).reduce((n, m) => n + 1 + count(/["'][^"']+["']/g, m), 0) + count(/\bpassWithNoTests\b["']?\s*[:=]\s*true/g, s)],
    ['switches coverage enforcement off', (s) => count(/\b(?:check-coverage|checkCoverage|skip_covered_check)\b["']?\s*[:=]\s*false/g, s)],
  ], thresholds: true },
  // vite.config also configures the bundler (`optimizeDeps.exclude`, `build` options), where exclude/ignore/skip are not test
  // settings, so only the keys that are unambiguously the test runner's count there.
  { re: /^vite\.config\..+$/, signals: [
    ['adds ignored or skipped tests/paths', (s) => (s.match(/\b(?:testPathIgnorePatterns|coveragePathIgnorePatterns|modulePathIgnorePatterns)\b["']?\s*[:=]\s*(\[[^\]]{0,5000}\]|["'][^"'\n]{0,5000}["'])/g) || []).reduce((n, m) => n + 1 + count(/["'][^"']+["']/g, m), 0) + count(/\bpassWithNoTests\b["']?\s*[:=]\s*true/g, s)],
    ['switches coverage enforcement off', (s) => count(/\b(?:check-coverage|checkCoverage|skip_covered_check)\b["']?\s*[:=]\s*false/g, s)],
  ], thresholds: true },
];

function thresholds(s) {
  const m = new Map();
  for (const x of s.matchAll(THRESHOLD_RE)) {
    const k = x[1].toLowerCase().replace(/-/g, '_');
    const v = parseFloat(x[2]);
    m.set(k, m.has(k) ? Math.min(m.get(k), v) : v);
  }
  return m;
}

function reasonsFor(kind, before, after) {
  const reasons = [];
  for (const [label, fn, changed] of kind.signals) if (changed ? changed(before, after) : fn(after) > fn(before)) reasons.push(label);
  if (kind.thresholds) {
    const b = thresholds(before);
    const a = thresholds(after);
    for (const [k, v] of b) {
      if (!a.has(k)) reasons.push(`removes the ${k} coverage threshold`);
      else if (a.get(k) < v) reasons.push(`lowers the ${k} coverage threshold (${v} to ${a.get(k)})`);
    }
    if (count(/coverageThreshold\b/g, before) > count(/coverageThreshold\b/g, after)) reasons.push('removes coverageThreshold');
  }
  return reasons;
}

// Returns {file, reasons} when the edit weakens a protected config, else null.
function checkConfigEdit(toolName, ti, cwd) {
  try {
    if (!ti || typeof ti !== 'object' || typeof ti.file_path !== 'string' || !ti.file_path) return null;
    const file = path.isAbsolute(ti.file_path) && !cwd ? ti.file_path : path.resolve(typeof cwd === 'string' && cwd ? cwd : process.cwd(), ti.file_path);
    const kind = KINDS.find((k) => k.re.test(path.basename(file)));
    if (!kind) return null;
    const str = (v) => (typeof v === 'string' ? v : null);
    let pairs = [];
    const edits = toolName === 'Edit' ? [ti] : toolName === 'MultiEdit' && Array.isArray(ti.edits) ? ti.edits : [];
    if (toolName === 'Edit' || toolName === 'MultiEdit') {
      // Prefer whole-file before/after so a value change without its key in old_string is seen.
      let disk = null;
      try { disk = fs.readFileSync(file, 'utf8'); } catch { /* fall back to fragments */ }
      let cur = disk;
      let ok = disk !== null;
      for (const e of edits) {
        const o = str(e && e.old_string); const n = str(e && e.new_string);
        if (!ok || o === null || n === null || !o || !cur.includes(o)) { ok = false; break; }
        cur = e.replace_all ? cur.split(o).join(n) : cur.replace(o, () => n);
      }
      pairs = ok ? [[disk, cur]] : edits.map((e) => [str(e && e.old_string), str(e && e.new_string)]);
    } else if (toolName === 'Write') {
      if (!fs.existsSync(file)) return null; // creating a config weakens nothing
      pairs = [[fs.readFileSync(file, 'utf8'), str(ti.content)]];
    }
    const valid = pairs.filter(([o, n]) => o !== null && n !== null);
    if (!valid.length) return null;
    const before = valid.map((p) => p[0]).join('\n');
    const after = valid.map((p) => p[1]).join('\n');
    const reasons = reasonsFor(kind, before, after);
    return reasons.length ? { file, reasons } : null;
  } catch { return null; }
}

module.exports = { checkConfigEdit };
