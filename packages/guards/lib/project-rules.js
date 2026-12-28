'use strict';
// project-rules: declarative guard rules a project keeps in .ensemble/guards.json under "rules".
//
//   { "rules": [ { "id": "no-generated", "event": "PreToolUse",
//                  "match": { "tool": "Edit|Write|MultiEdit", "path": "^src/generated/" },
//                  "action": "block", "message": "Generated files: edit the generator instead." } ] }
//
// A pure pattern rule runs no command and needs no trust step. A rule with a `run` command is
// skipped until the user accepts that exact command in their own terminal (REQ-008: acceptance.js,
// id `check:guard-<rule id>`); once accepted it fires when the command exits non-zero.
//
// Safety: the patterns come from a repository file, so they are untrusted. A pattern is rejected
// (the rule is ignored with a warning) when it is long, uses backreferences, or nests an unbounded
// quantifier inside a quantified group; matching runs in a vm context under a time limit on bounded
// input. Any error, timeout or invalid pattern means "no match": a bad rule never crashes the hook.
const path = require('path');
const vm = require('vm');
const { spawnSync } = require('child_process');

const MAX_PATTERN = 200;
const MAX_RULES = 100;
const MAX_INPUT = 65536; // bytes of subject text tested (head and tail of longer text)
const MATCH_MS = 100;
const BUDGET_MS = 5000; // total time for all rules, well under the 10 s hook timeout
const RUN_DEFAULT_SEC = 3;
const RUN_MAX_SEC = 7;
const EVENTS = new Set(['PreToolUse', 'UserPromptSubmit']);
const ACTIONS = new Set(['warn', 'block']);
const FIELDS = ['command', 'path', 'prompt'];
const FIELD_EVENT = { command: 'PreToolUse', path: 'PreToolUse', prompt: 'UserPromptSubmit' };
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

// Returns a reason string when `src` is unsafe or invalid, else null.
function unsafePattern(src) {
  if (typeof src !== 'string' || !src) return 'pattern must be a non-empty string';
  if (src.length > MAX_PATTERN) return `pattern is longer than ${MAX_PATTERN} characters`;
  if (/\\[1-9]|\\k</.test(src)) return 'backreferences are not allowed';
  try { new RegExp(src); } catch (e) { return `invalid regular expression (${e.message})`; }
  // Walk the pattern tracking groups: an unbounded quantifier inside a group that is itself
  // quantified (or holds an alternation) is the classic catastrophic-backtracking shape.
  const stack = [];
  let inClass = false;
  let unbounded = 0;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === '\\') { i++; continue; }
    if (inClass) { if (c === ']') inClass = false; continue; }
    if (c === '[') { inClass = true; continue; }
    if (c === '(') { stack.push({ unb: false, alt: false }); continue; }
    if (c === '|' && stack.length) { stack[stack.length - 1].alt = true; continue; }
    const isUnb = c === '*' || c === '+' || (c === '{' && /^\{\d+,\}/.test(src.slice(i)));
    if (isUnb) {
      unbounded++;
      if (stack.length) stack[stack.length - 1].unb = true;
    }
    if (c === ')') {
      const g = stack.pop();
      if (!g) continue;
      const rest = src.slice(i + 1);
      const quant = /^(?:[*+]|\{\d+,\})/.test(rest);
      const anyQuant = /^(?:[*+?]|\{)/.test(rest);
      if (quant && (g.unb || g.alt)) return 'a repeated group contains an unbounded quantifier or alternation (catastrophic backtracking risk)';
      if (anyQuant && g.unb) return 'a quantified group contains an unbounded quantifier (catastrophic backtracking risk)';
      if (stack.length) { if (g.unb) stack[stack.length - 1].unb = true; if (g.alt) stack[stack.length - 1].alt = true; }
    }
  }
  if (unbounded > 4) return 'more than 4 unbounded quantifiers';
  return null;
}

let ctx = null;
function sandbox() {
  if (!ctx) ctx = vm.createContext({ re: null, s: '' });
  return ctx;
}

// 'match' | 'no' | 'unknown'. 'unknown' means the answer could not be established (time limit hit,
// error, or text longer than two windows with no hit in either): block rules treat it as a hit.
function testPattern(src, text) {
  try {
    if (unsafePattern(src) || typeof text !== 'string') return 'unknown';
    const long = text.length > 2 * MAX_INPUT;
    const subjects = text.length > MAX_INPUT ? [text.slice(0, MAX_INPUT), text.slice(-MAX_INPUT)] : [text];
    const c = sandbox();
    c.re = new RegExp(src);
    for (const s of subjects) {
      c.s = s;
      if (vm.runInContext('re.test(s)', c, { timeout: MATCH_MS }) === true) return 'match';
    }
    return long ? 'unknown' : 'no';
  } catch { return 'unknown'; }
}

// True when the pattern matches `text`; false otherwise (including undetermined).
function safeTest(src, text) { return testPattern(src, text) === 'match'; }

// Validate cfg.rules. Returns {rules: [normalised], warnings: [string]}; never throws.
function loadRules(cfg) {
  const out = { rules: [], warnings: [] };
  try {
    const raw = cfg && cfg.rules;
    if (raw === undefined) return out;
    if (!Array.isArray(raw)) { out.warnings.push('"rules" in .ensemble/guards.json must be an array; project rules ignored.'); return out; }
    const seen = new Set();
    raw.slice(0, MAX_RULES).forEach((r, n) => {
      const label = r && typeof r.id === 'string' ? `"${r.id}"` : `#${n + 1}`;
      const bad = (why) => out.warnings.push(`project rule ${label} ignored: ${why}`);
      if (!r || typeof r !== 'object' || Array.isArray(r)) return bad('not an object');
      if (typeof r.id !== 'string' || !ID_RE.test(r.id)) return bad('"id" must match [A-Za-z0-9][A-Za-z0-9._-]* (up to 64 characters)');
      if (seen.has(r.id)) return bad('duplicate id');
      const event = r.event === undefined ? 'PreToolUse' : r.event;
      if (!EVENTS.has(event)) return bad('"event" must be PreToolUse or UserPromptSubmit');
      const action = r.action === undefined ? 'block' : r.action;
      if (!ACTIONS.has(action)) return bad('"action" must be warn or block');
      if (typeof r.message !== 'string' || !r.message.trim()) return bad('"message" is required');
      const m = r.match && typeof r.match === 'object' && !Array.isArray(r.match) ? r.match : null;
      if (!m) return bad('"match" must be an object');
      if (m.tool !== undefined && (typeof m.tool !== 'string' || !/^[A-Za-z_*|]+$/.test(m.tool))) return bad('"match.tool" must be a tool name or names separated by | (for example "Edit|Write")');
      const patterns = {};
      for (const f of FIELDS) {
        if (m[f] === undefined) continue;
        if (FIELD_EVENT[f] !== event) return bad(`"match.${f}" applies to ${FIELD_EVENT[f]} rules, not ${event}`);
        const why = unsafePattern(m[f]);
        if (why) return bad(`"match.${f}": ${why}`);
        patterns[f] = m[f];
      }
      let run = null;
      if (r.run !== undefined) {
        if (typeof r.run !== 'string' || !r.run.trim()) return bad('"run" must be a non-empty command string');
        if (event !== 'PreToolUse') return bad('"run" is only supported for PreToolUse rules');
        run = r.run;
      }
      if (!Object.keys(patterns).length && !run) return bad('"match" needs at least one of command, path or prompt (or the rule needs "run")');
      seen.add(r.id);
      const timeoutSec = Number(r.timeoutSec) > 0 ? Math.min(Number(r.timeoutSec), RUN_MAX_SEC) : RUN_DEFAULT_SEC;
      out.rules.push({ id: r.id, event, action, message: r.message, tool: m.tool || null, patterns, run, timeoutSec });
    });
    if (raw.length > MAX_RULES) out.warnings.push(`only the first ${MAX_RULES} project rules are used.`);
  } catch { out.rules = []; }
  return out;
}

function toolMatches(spec, tool) {
  if (!spec) return true;
  return spec.split('|').some((t) => t === '*' || t.toLowerCase() === String(tool || '').toLowerCase());
}

function relPath(file, root, cwd) {
  const abs = path.resolve(typeof cwd === 'string' && cwd ? cwd : root || process.cwd(), file);
  const r = path.relative(path.resolve(root || cwd || process.cwd()), abs);
  return r && !r.startsWith('..') && !path.isAbsolute(r) ? r.split(path.sep).join('/') : abs.split(path.sep).join('/');
}

function accepted(root, rule) {
  try { return require('./acceptance').isAccepted(root, `check:guard-${rule.id}`, rule.run) === true; } catch { return false; }
}

// Evaluate the project rules for one event. `input` is the hook payload. Returns
// {block: {rule, message}|null, warnings: [string], notices: [string]} where notices are warn-action
// messages and warnings are config problems or skipped (unaccepted) `run` commands. Never throws.
function checkProjectRules(event, input, cfg, root) {
  const res = { block: null, warnings: [], notices: [] };
  try {
    if (!cfg || typeof cfg !== 'object' || cfg.rules === undefined) return res;
    const ruleOn = (id) => !(Array.isArray(cfg.disable) && (cfg.disable.includes(id) || cfg.disable.includes('project-rules')));
    if (!ruleOn('project-rules')) return res;
    const { rules, warnings } = loadRules(cfg);
    res.warnings.push(...warnings);
    const ti = (input && input.tool_input) || {};
    const deadline = Date.now() + BUDGET_MS;
    for (const r of rules) {
      if (r.event !== event || !ruleOn(`project-rule:${r.id}`)) continue;
      if (Date.now() > deadline) { res.warnings.push('project rules stopped early: the time budget was used up; remaining rules were not evaluated.'); break; }
      let unknown = false;
      const hit = (src, text) => { const t = testPattern(src, text); if (t === 'unknown') unknown = true; return t !== 'no'; };
      if (event === 'PreToolUse') {
        if (!toolMatches(r.tool, input.tool_name)) continue;
        if (r.patterns.command !== undefined && !(typeof ti.command === 'string' && hit(r.patterns.command, ti.command))) continue;
        if (r.patterns.path !== undefined) {
          const f = typeof ti.file_path === 'string' ? ti.file_path : null;
          if (!f || !hit(r.patterns.path, relPath(f, root, input.cwd))) continue;
        }
      } else if (r.patterns.prompt !== undefined && !hit(r.patterns.prompt, typeof input.prompt === 'string' ? input.prompt : '')) continue;
      if (unknown) res.warnings.push(`project rule "${r.id}": could not finish matching (input too long or pattern too slow), so it is treated as a match${r.action === 'block' ? ' and blocks' : ''}.`);
      if (r.run) {
        if (!accepted(root, r)) {
          let cli = 'trust-cli.js';
          try { cli = require('./trust-cli').acceptCommandLine({ project: root, id: `check:guard-${r.id}` }); } catch { /* keep the bare name */ }
          res.warnings.push(`project rule "${r.id}" was skipped: its command \`${r.run}\` has not been accepted on this machine. Review it, then accept it in your own terminal: ${cli}`);
          continue;
        }
        const p = spawnSync(r.run, { shell: true, cwd: root, input: JSON.stringify(input), encoding: 'utf8', timeout: Math.max(200, Math.min(r.timeoutSec * 1000, deadline + 2000 - Date.now())), maxBuffer: 1024 * 1024 });
        if (p.error || p.signal || p.status === 0) continue; // could not run, or the check passed: fail open
      }
      if (r.action === 'block') { res.block = { rule: `project-rule:${r.id}`, message: r.message }; break; }
      res.notices.push(`ensemble-guards [project-rule:${r.id}]: ${r.message}`);
    }
  } catch { /* fail open */ }
  return res;
}

module.exports = { testPattern, checkProjectRules, loadRules, unsafePattern, safeTest };
