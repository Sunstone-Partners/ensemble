'use strict';

/**
 * Session handoff record (TRD-016, REQ-009).
 *
 * Collects deterministic session state (branch, worktree, commit, changed
 * files, in-progress beads, engine run state) and writes it atomically to
 * `~/.ensemble/handoff/<sha256 of worktree realpath>/<session_id>.json`.
 * Records live outside the project, so they never appear in `git status`.
 *
 * Each collected field is either its value or `{ unavailable: true, reason }`.
 * Collection never throws: a missing git, a missing `br`, or a command slower
 * than 5 seconds only marks that field unavailable. No prompt text, tool
 * output or file contents are read; only names.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const COMMAND_TIMEOUT_MS = 5000;
const MAX_CHANGED_FILES = 500;
const MAX_RUNS = 5;
const MAX_EDIT_CHECKS = 20;

const unavailable = (reason) => ({ unavailable: true, reason });

function realRun(cmd, args, opts) {
  return spawnSync(cmd, args, { encoding: 'utf8', shell: false, ...opts });
}

// Runs a command with the timeout; returns { ok, stdout } or { ok:false, reason }.
function exec(run, cmd, args, cwd) {
  let res;
  try {
    const opts = { cwd, timeout: COMMAND_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] };
    res = (run && run(cmd, args, opts)) || realRun(cmd, args, opts);
  } catch (e) {
    return { ok: false, reason: `${cmd} failed: ${e.message}` };
  }
  if (res.error) {
    if (res.error.code === 'ETIMEDOUT' || res.signal === 'SIGTERM') return { ok: false, reason: `${cmd} timed out after ${COMMAND_TIMEOUT_MS / 1000}s` };
    if (res.error.code === 'ENOENT') return { ok: false, reason: `${cmd} not installed` };
    return { ok: false, reason: `${cmd} failed: ${res.error.message}` };
  }
  if (res.status !== 0) return { ok: false, reason: `${cmd} exited ${res.status}` };
  return { ok: true, stdout: String(res.stdout || '') };
}

function safeRealpath(p) {
  try { return fs.realpathSync(p); } catch { return path.resolve(p); }
}

function sanitizeSessionId(id) {
  if (typeof id !== 'string' || id.trim() === '') return null;
  const clean = id.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '_').slice(0, 128);
  return clean || null;
}

function worktreeHash(worktree) {
  return crypto.createHash('sha256').update(worktree).digest('hex');
}

function recordPath({ home, worktree, sessionId }) {
  const sid = sanitizeSessionId(sessionId);
  if (!sid) return null;
  return path.join(home || os.homedir(), '.ensemble', 'handoff', worktreeHash(worktree), `${sid}.json`);
}

function parseStatusZ(out) {
  const parts = out.split('\0').filter(Boolean);
  const files = [];
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i];
    const xy = entry.slice(0, 2);
    files.push(entry.slice(3));
    if (/[RC]/.test(xy)) i++; // rename/copy: the next entry is the origin path
  }
  return files;
}

function collectGit(run, cwd) {
  const top = exec(run, 'git', ['rev-parse', '--show-toplevel'], cwd);
  if (!top.ok) {
    const why = top.reason;
    return { worktree: null, branch: unavailable(why), commit: unavailable(why), changed_files: unavailable(why) };
  }
  const worktree = safeRealpath(top.stdout.trim());
  const br = exec(run, 'git', ['symbolic-ref', '--short', '-q', 'HEAD'], worktree);
  const head = exec(run, 'git', ['rev-parse', 'HEAD'], worktree);
  const st = exec(run, 'git', ['status', '--porcelain=v1', '-z', '-uall'], worktree);
  let changed;
  if (st.ok) {
    const all = parseStatusZ(st.stdout);
    changed = all.slice(0, MAX_CHANGED_FILES);
    if (all.length > MAX_CHANGED_FILES) changed.push(`... ${all.length - MAX_CHANGED_FILES} more`);
  } else changed = unavailable(st.reason);
  return {
    worktree,
    branch: br.ok && br.stdout.trim() ? br.stdout.trim() : (head.ok ? 'detached' : unavailable(br.reason || 'no branch')),
    commit: head.ok && /^[0-9a-f]{40,64}$/.test(head.stdout.trim()) ? head.stdout.trim() : unavailable(head.reason || 'no commit yet'),
    changed_files: changed,
  };
}

/**
 * The in-progress work items for the record. With the default beads tracker this is `br list`, as before; when the project selects
 * another tracker adapter (for example `tracker: openrig`) the list comes from that adapter's `tracker.list`, so a project with no
 * `br` still gets its in-progress work recorded. Any failure is `unavailable`, never an error: a handoff note must not fail a session.
 */
function collectBeads(run, cwd) {
  const viaTracker = collectFromTracker(cwd);
  if (viaTracker) return viaTracker;
  const r = exec(run, 'br', ['list', '--status=in_progress', '--json'], cwd);
  if (!r.ok) return unavailable(r.reason);
  try {
    const parsed = JSON.parse(r.stdout);
    return inProgress(parsed);
  } catch {
    return unavailable('br output not JSON');
  }
}

function inProgress(parsed) {
  const list = Array.isArray(parsed) ? parsed : parsed && Array.isArray(parsed.issues) ? parsed.issues : parsed && Array.isArray(parsed.items) ? parsed.items : null;
  if (!list) return unavailable('unrecognised tracker output');
  return list
    .filter((b) => b && typeof b.id === 'string' && (b.status === undefined || b.status === 'in_progress'))
    .map((b) => ({ id: b.id, title: typeof b.title === 'string' ? b.title.slice(0, 200) : '' }));
}

/** Null when the project's tracker is beads (or cannot be resolved), so the caller keeps its `br` path. */
function collectFromTracker(cwd) {
  let loaded;
  try {
    const { resolveCategory } = require('./toolchain/config');
    const { loadAdapter } = require('./toolchain/adapters');
    const { detectAdapter } = require('./toolchain/detect');
    const resolved = resolveCategory('tracker', { projectRoot: cwd, env: process.env, detect: detectAdapter });
    if (!resolved || resolved.value === 'beads') return null;
    loaded = loadAdapter(resolved.value, { projectRoot: cwd, env: process.env, category: 'tracker', interactive: false });
  } catch {
    return null;
  }
  try {
    const { runCapabilitySync } = require('./toolchain/runner');
    const result = runCapabilitySync(loaded.manifest, 'tracker.list', {}, { timeoutMs: 10000, execFileOptions: { cwd } });
    if (!result.ok) return unavailable(result.error && result.error.message ? result.error.message : 'tracker.list failed');
    return inProgress(typeof result.data === 'string' ? JSON.parse(result.data) : result.data);
  } catch (error) {
    return unavailable(`tracker.list: ${error && error.message ? error.message : error}`);
  }
}

function collectRunState(root) {
  const dir = path.join(root, '.ensemble', 'state', 'engine');
  let names;
  try { names = fs.readdirSync(dir); } catch { return unavailable('no engine run state'); }
  const runs = [];
  for (const name of names) {
    try {
      const st = fs.statSync(path.join(dir, name));
      if (!st.isDirectory()) continue;
      let entries = 0;
      try { entries = fs.readdirSync(path.join(dir, name, 'ledger')).filter((f) => f.endsWith('.json')).length; } catch { /* no ledger */ }
      runs.push({ run_id: name, ledger_entries: entries, updated_at: st.mtime.toISOString(), _t: st.mtimeMs });
    } catch { /* vanished */ }
  }
  runs.sort((a, b) => b._t - a._t);
  return { runs: runs.slice(0, MAX_RUNS).map(({ _t, ...r }) => r) };
}

/**
 * Unresolved edit-check failures and checks that were skipped (not verified), from the state the
 * post-edit hook keeps (br-o4kg6.3). Names and states only: no tool output, no command text.
 */
function collectEditChecks(root, home) {
  let list;
  try { list = require('./edit-check-state').unresolved({ root, home }); } catch { return unavailable('no edit-check state'); }
  const entries = list.slice(-MAX_EDIT_CHECKS).map((e) => ({ file: scrub(e.file), check: scrub(e.check), state: e.state }));
  const out = { unresolved: entries };
  if (list.length > MAX_EDIT_CHECKS) out.more = list.length - MAX_EDIT_CHECKS;
  return out;
}

// ---- Off switch, notes, scrubbing (TRD-018, REQ-011, REQ-012) ----

const NOTE_MAX_CHARS_DEFAULT = 2000;
const MAX_NOTES = 20;
const REDACTED = '[REDACTED]';

function readJson(file) {
  try { const v = JSON.parse(fs.readFileSync(file, 'utf8')); return v && typeof v === 'object' && !Array.isArray(v) ? v : null; } catch { return null; }
}

/**
 * User-wide settings files, in precedence order (later wins for restore settings):
 * `<XDG config>/ensemble/handoff.json` (XDG_CONFIG_HOME, else `~/.config`), then
 * `~/.ensemble/handoff.json`. Both are honoured (br-o4kg6.9).
 */
function userSettingsFiles({ home, env } = {}) {
  const e = env || process.env;
  const h = home || os.homedir();
  const xdg = typeof e.XDG_CONFIG_HOME === 'string' && path.isAbsolute(e.XDG_CONFIG_HOME) ? e.XDG_CONFIG_HOME : path.join(h, '.config');
  return [path.join(xdg, 'ensemble', 'handoff.json'), path.join(h, '.ensemble', 'handoff.json')];
}

/**
 * Settings: `<project>/.ensemble/handoff.json`, `~/.ensemble/handoff.json` and
 * `<XDG config>/ensemble/handoff.json`, each `{ "enabled": false, "noteMaxChars": 2000 }`.
 * On by default; off if ANY file says `enabled:false` (or ENSEMBLE_HANDOFF=0).
 * The smaller valid noteMaxChars wins.
 */
function settings({ cwd, home, env } = {}) {
  const e = env || process.env;
  const start = safeRealpath(cwd || process.cwd());
  const top = exec(null, 'git', ['rev-parse', '--show-toplevel'], start);
  const roots = [...new Set([start, top.ok ? safeRealpath(top.stdout.trim()) : null].filter(Boolean))];
  const files = [...userSettingsFiles({ home, env: e }), ...roots.map((r) => path.join(r, '.ensemble', 'handoff.json'))];
  let enabled = !(e.ENSEMBLE_HANDOFF === '0' || e.ENSEMBLE_HANDOFF === 'off' || e.ENSEMBLE_HANDOFF === 'false');
  let noteMaxChars = NOTE_MAX_CHARS_DEFAULT;
  let first = true;
  for (const f of files) {
    const cfg = readJson(f);
    if (!cfg) continue;
    if (cfg.enabled === false) enabled = false;
    if (Number.isInteger(cfg.noteMaxChars) && cfg.noteMaxChars > 0) noteMaxChars = first ? cfg.noteMaxChars : Math.min(noteMaxChars, cfg.noteMaxChars);
    first = false;
  }
  return { enabled, noteMaxChars };
}

function isEnabled(opts) { return settings(opts).enabled; }

const SECRET_PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g,
  /\bAIza[A-Za-z0-9_-]{30,}/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
  /\b[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s:/@]+:[^\s@/]+@/g,
];
const KEY_VALUE = /\b([A-Za-z0-9_.-]*(?:password|passwd|pwd|secret|token|api[_-]?key|apikey|access[_-]?key|private[_-]?key|credential|authorization)[A-Za-z0-9_.-]*)(["']?\s*[:=]\s*|\s+is\s+)(?:Bearer\s+|Basic\s+|Token\s+)?("[^"]*"|'[^']*'|[^\s,;]+)/gi;
const FLAG_VALUE = /((?:--?|\b[A-Za-z0-9_]*_)(?:password|passwd|secret|token|api[_-]?key|apikey|access[_-]?key)[A-Za-z0-9_-]*\s+)(?!--)("[^"]*"|'[^']*'|[^\s,;]+)/gi;
const NPM_TOKEN = /\bnpm_[A-Za-z0-9]{30,}\b/g;
const BEARER = /\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{8,}/g;

/** Replaces credential-looking values with [REDACTED]. */
function scrub(text) {
  let out = String(text == null ? '' : text);
  for (const re of SECRET_PATTERNS) out = out.replace(re, (m) => (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(m) ? m.replace(/\/\/[^\s:/@]+:[^\s@/]+@/, `//${REDACTED}@`) : REDACTED));
  out = out.replace(NPM_TOKEN, REDACTED);
  out = out.replace(BEARER, `$1 ${REDACTED}`);
  out = out.replace(FLAG_VALUE, (m, k) => `${k}${REDACTED}`);
  out = out.replace(KEY_VALUE, (m, k, sep) => `${k}${sep}${REDACTED}`);
  return out;
}

/** Scrubs, then caps at `max` characters, appending a marker when shortened. */
function prepareNote(text, max = NOTE_MAX_CHARS_DEFAULT) {
  const clean = scrub(text).trim();
  if (clean.length <= max) return { text: clean, truncated: false };
  const omitted = clean.length - max;
  return { text: `${clean.slice(0, max)} [truncated: ${omitted} characters omitted]`, truncated: true };
}

/**
 * Privacy assertion (TRD-019, AC-012-1). Returns an error string when `file` would sit inside
 * the given worktree or any linked worktree of its repository (so `git status` could list it),
 * else null. Only checks locations; a missing git or failed listing falls back to `worktree`.
 */
function privacyViolation(file, worktree, run) {
  const roots = new Set([worktree].filter(Boolean));
  const r = exec(run, 'git', ['worktree', 'list', '--porcelain'], worktree);
  if (r.ok) for (const line of r.stdout.split('\n')) if (line.startsWith('worktree ')) roots.add(safeRealpath(line.slice(9).trim()));
  const target = path.resolve(safeRealpath(path.dirname(file)), path.basename(file));
  for (const root of roots) {
    const rel = path.relative(root, target);
    if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) return `handoff record path ${target} is inside worktree ${root}; refusing to write`;
  }
  return null;
}

function writeAtomic(file, record) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(path.join(dir, '..'), 0o700); fs.chmodSync(dir, 0o700); } catch { /* best effort */ }
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`);
  try {
    fs.writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(tmp, file);
  } finally {
    try { fs.rmSync(tmp, { force: true }); } catch { /* already renamed */ }
  }
}

/**
 * Appends a scrubbed, size-capped note to the session's record (creating the record when
 * none exists). Without `sessionId`, uses the worktree's own "notes" record.
 * Returns { ok, path, note, truncated } | { ok:false, disabled?, error }. Never throws.
 */
function addNote(opts = {}) {
  try {
    const cfg = settings(opts);
    if (!cfg.enabled) return { ok: false, disabled: true, error: 'handoff is turned off' };
    if (typeof opts.text !== 'string' || opts.text.trim() === '') return { ok: false, error: 'empty note' };
    const g = collectGit(opts.run, safeRealpath(opts.cwd || process.cwd()));
    const worktree = g.worktree || safeRealpath(opts.cwd || process.cwd());
    // Without a session id the note goes to this worktree's own "notes" record, never into
    // another (possibly concurrent) session's record. Restore shows notes from every record of
    // the worktree and branch, so a note is not lost to the session split.
    const sid = sanitizeSessionId(opts.sessionId) || 'notes';
    const file = recordPath({ home: opts.home, worktree, sessionId: sid });
    const bad = privacyViolation(file, worktree, opts.run);
    if (bad) return { ok: false, error: bad };
    let record = readExisting(file);
    if (!record) record = collect({ ...opts, sessionId: sid });
    const { text, truncated } = prepareNote(opts.text, cfg.noteMaxChars);
    const notes = Array.isArray(record.notes) ? record.notes : (typeof record.notes === 'string' && record.notes ? [{ at: record.updated_at, text: record.notes }] : []);
    const note = { at: (opts.now ? opts.now() : new Date()).toISOString(), text, truncated };
    record.notes = [...notes, note].slice(-MAX_NOTES);
    writeAtomic(file, record);
    return { ok: true, path: file, note, truncated };
  } catch (e) {
    return { ok: false, error: e && e.message ? e.message : String(e) };
  }
}

/**
 * Removes the notes from every record of this worktree and branch (notes otherwise survive later
 * sessions). Returns { ok, cleared } | { ok:false, error }. Never throws.
 */
function clearNotes(opts = {}) {
  try {
    const g = collectGit(opts.run, safeRealpath(opts.cwd || process.cwd()));
    const worktree = g.worktree || safeRealpath(opts.cwd || process.cwd());
    const dir = path.dirname(recordPath({ home: opts.home, worktree, sessionId: 'x' }));
    let names = [];
    try { names = fs.readdirSync(dir); } catch { return { ok: true, cleared: 0 }; }
    let cleared = 0;
    for (const n of names) {
      if (!n.endsWith('.json') || n.startsWith('.')) continue;
      const file = path.join(dir, n);
      const rec = readExisting(file);
      if (!rec || rec.worktree !== worktree || rec.branch !== g.branch) continue;
      const count = Array.isArray(rec.notes) ? rec.notes.length : (rec.notes ? 1 : 0);
      if (!count) continue;
      delete rec.notes;
      const st = fs.statSync(file);
      writeAtomic(file, rec);
      try { fs.utimesSync(file, st.atime, st.mtime); } catch { /* best effort */ } // keep restore's choice of newest record
      cleared += count;
    }
    return { ok: true, cleared };
  } catch (e) {
    return { ok: false, error: e && e.message ? e.message : String(e) };
  }
}

function collect({ cwd, sessionId, run, now, home } = {}) {
  const start = safeRealpath(cwd || process.cwd());
  const g = collectGit(run, start);
  const worktree = g.worktree || start;
  return {
    version: 1,
    session_id: typeof sessionId === 'string' ? sessionId : null,
    updated_at: (now ? now() : new Date()).toISOString(),
    worktree,
    branch: g.branch,
    commit: g.commit,
    changed_files: g.changed_files,
    in_progress_beads: collectBeads(run, worktree),
    run_state: collectRunState(worktree),
    edit_checks: collectEditChecks(worktree, home),
  };
}

function readExisting(file) {
  try { const v = JSON.parse(fs.readFileSync(file, 'utf8')); return v && typeof v === 'object' ? v : null; } catch { return null; }
}

function noteList(rec) {
  if (!rec) return [];
  if (Array.isArray(rec.notes)) return rec.notes.filter((n) => n && typeof n.text === 'string');
  return typeof rec.notes === 'string' && rec.notes ? [{ at: rec.updated_at, text: rec.notes }] : [];
}

// Own notes plus those of the other records for the same worktree and branch, oldest first,
// without duplicates, capped at MAX_NOTES. Returns null when there is nothing to change.
function carriedNotes(dir, file, record, prev) {
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return null; }
  const all = [...noteList(prev)];
  let found = false;
  for (const n of names) {
    if (!n.endsWith('.json') || n.startsWith('.') || path.join(dir, n) === file) continue;
    const other = readExisting(path.join(dir, n));
    if (!other || other.worktree !== record.worktree || other.branch !== record.branch) continue;
    const list = noteList(other);
    if (list.length) { found = true; all.push(...list); }
  }
  if (!found) return null;
  const seen = new Set();
  const out = [];
  for (const n of all) {
    const key = `${n.at}\u0000${n.text}`;
    if (seen.has(key)) continue;
    seen.add(key); out.push(n);
  }
  out.sort((a, b) => String(a.at || '').localeCompare(String(b.at || '')));
  return out.slice(-MAX_NOTES);
}

/**
 * Collect and atomically write the record. Returns { ok, path, record } or
 * { ok:false, error }; never throws. `notes` already in the record survive.
 */
function write(opts = {}) {
  try {
    if (!settings(opts).enabled) return { ok: true, skipped: 'disabled' };
    const record = collect(opts);
    const file = recordPath({ home: opts.home, worktree: record.worktree, sessionId: opts.sessionId });
    if (!file) return { ok: false, error: 'missing session_id' };
    const bad = privacyViolation(file, record.worktree, opts.run);
    if (bad) return { ok: false, error: bad };
    const dir = path.dirname(file);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    try { fs.chmodSync(path.join(dir, '..'), 0o700); fs.chmodSync(dir, 0o700); } catch { /* best effort */ }
    const prev = readExisting(file);
    if (prev && prev.notes !== undefined) record.notes = prev.notes;
    // Notes stay for this worktree and branch across sessions until cleared (br-o4kg6.4):
    // carry over notes held by this worktree's other records on the same branch.
    const carried = carriedNotes(dir, file, record, prev);
    if (carried) record.notes = carried;
    const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`);
    try {
      fs.writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
      fs.renameSync(tmp, file);
    } finally {
      try { fs.rmSync(tmp, { force: true }); } catch { /* already renamed */ }
    }
    return { ok: true, path: file, record };
  } catch (e) {
    return { ok: false, error: e && e.message ? e.message : String(e) };
  }
}

module.exports = { collect, write, addNote, clearNotes, userSettingsFiles, scrub, prepareNote, settings, isEnabled, NOTE_MAX_CHARS_DEFAULT, recordPath, privacyViolation, worktreeHash, sanitizeSessionId, COMMAND_TIMEOUT_MS };
