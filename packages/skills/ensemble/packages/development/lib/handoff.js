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

function collectBeads(run, cwd) {
  const r = exec(run, 'br', ['list', '--status=in_progress', '--json'], cwd);
  if (!r.ok) return unavailable(r.reason);
  try {
    const parsed = JSON.parse(r.stdout);
    const list = Array.isArray(parsed) ? parsed : parsed && Array.isArray(parsed.issues) ? parsed.issues : null;
    if (!list) return unavailable('unrecognised br output');
    return list.filter((b) => b && typeof b.id === 'string').map((b) => ({ id: b.id, title: typeof b.title === 'string' ? b.title.slice(0, 200) : '' }));
  } catch {
    return unavailable('br output not JSON');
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

function collect({ cwd, sessionId, run, now } = {}) {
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
  };
}

function readExisting(file) {
  try { const v = JSON.parse(fs.readFileSync(file, 'utf8')); return v && typeof v === 'object' ? v : null; } catch { return null; }
}

/**
 * Collect and atomically write the record. Returns { ok, path, record } or
 * { ok:false, error }; never throws. `notes` already in the record survive.
 */
function write(opts = {}) {
  try {
    const record = collect(opts);
    const file = recordPath({ home: opts.home, worktree: record.worktree, sessionId: opts.sessionId });
    if (!file) return { ok: false, error: 'missing session_id' };
    const dir = path.dirname(file);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    try { fs.chmodSync(path.join(dir, '..'), 0o700); fs.chmodSync(dir, 0o700); } catch { /* best effort */ }
    const prev = readExisting(file);
    if (prev && prev.notes !== undefined) record.notes = prev.notes;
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

module.exports = { collect, write, recordPath, worktreeHash, sanitizeSessionId, COMMAND_TIMEOUT_MS };
