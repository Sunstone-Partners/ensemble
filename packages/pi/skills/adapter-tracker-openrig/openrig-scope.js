#!/usr/bin/env node
'use strict';

/**
 * OpenRig tracker backend (OPR.99.0.1 slice 1): the `tracker` and `work-graph` capabilities over
 * `rig scope`. A mission is a TRD, a slice is a task, and a slice's `slice.yaml`
 * `execution.depends_on` holds the dependency edges. Task id = the slice dot-ID (`OPR.99.0.1.3`),
 * which does not change when a slice is closed in place.
 *
 * Run by `adapter.yaml` as `node ${ADAPTER_DIR}/openrig-scope.js <verb> [--flag value ...]`: every
 * verb prints one JSON document on stdout and exits 0, or prints the reason on stderr and exits 1.
 * `work-graph-module.js` requires this file for the in-process plan/graph-health capabilities.
 *
 * Where `rig scope` has no verb, the adapter keeps its own state outside SPEC.md (a plan-approved slice locks
 * SPEC.md, `approved-spec-by` / `locked-artifacts`, so a routine label must never rewrite it):
 *   - comments   -> `## Comments` section of PROGRESS.md (via `rig scope slice progress --add`)
 *   - labels, in_progress, type, priority, owner, a changed title or description
 *                -> `tracker.json` in the slice folder, written whole to a temp file and renamed, under a lock file
 *                   so two seats cannot lose each other's update
 * `rig scope` reads stay the base: a label written in SPEC.md frontmatter by rig or a person is still shown.
 *
 * Environment (names only): ENSEMBLE_OPENRIG_BIN (the rig binary, default `rig`),
 * ENSEMBLE_OPENRIG_WORKSPACE (passed as `rig scope --workspace`), OPENRIG_WORK_ROOT (read by rig
 * itself), ENSEMBLE_OPENRIG_MISSION (the mission `create` writes into and the default listing scope).
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

/** The exit code each coded error leaves behind (SKILL.md's table). */
const EXIT_CODES = {
  INVALID_ARG: 3,
  NOT_FOUND: 4,
  UNREADABLE: 5,
  LOCKED: 6,
  BAD_OUTPUT: 7,
};

class ScopeError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'ScopeError';
    this.code = code || 'SCOPE_FAILED';
    this.exitCode = EXIT_CODES[this.code] || 1;
  }
}

/** Build a `rig scope ... --json` caller. `exec` is injectable so tests need no rig binary. */
function makeRig(env = process.env, exec = execFileSync, cwd) {
  const bin = env.ENSEMBLE_OPENRIG_BIN || 'rig';
  return function rig(args) {
    const argv = ['scope'];
    if (env.ENSEMBLE_OPENRIG_WORKSPACE) argv.push('--workspace', env.ENSEMBLE_OPENRIG_WORKSPACE);
    argv.push(...args, '--json');
    let out;
    try {
      out = exec(bin, argv, { encoding: 'utf8', env, maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'], ...(cwd ? { cwd } : {}) });
    } catch (err) {
      const stdout = err && err.stdout ? String(err.stdout) : '';
      let detail;
      try {
        const parsed = JSON.parse(stdout);
        detail = parsed && parsed.error ? [parsed.error.fact, parsed.error.consequence].filter(Boolean).join(' ') : '';
      } catch {
        detail = stdout.trim();
      }
      const stderr = err && err.stderr ? String(err.stderr).trim() : '';
      throw new ScopeError(`rig ${argv.slice(0, 3).join(' ')} failed: ${detail || stderr || err.message}`);
    }
    let doc;
    try {
      doc = JSON.parse(out);
    } catch (e) {
      throw new ScopeError(`rig scope output is not JSON: ${e.message}`, 'BAD_OUTPUT');
    }
    if (doc && doc.ok === false) {
      const e = doc.error || {};
      throw new ScopeError([e.fact, e.consequence].filter(Boolean).join(' ') || 'rig scope refused');
    }
    return doc;
  };
}

// ---- pure helpers -----------------------------------------------------------------------------

function slugify(title) {
  const slug = String(title || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/g, '');
  return slug || 'task';
}

const stripComment = (text) => String(text).replace(/\s+#.*$/, '').replace(/^#.*$/, '').trim();
const unquote = (text) => text.trim().replace(/^["']|["']$/g, '');

/**
 * `execution.depends_on` from slice.yaml text. Understood: an inline list `[a, "b"]`, or a block list under the key in which
 * blank lines and `#` comment lines are skipped; a trailing `# comment` after `execution:` or `depends_on:` is allowed.
 * Anything else under `execution:` that holds the key in a form this parser cannot read (a flow mapping, a multi-line flow
 * list, an item that is not a plain id) throws `UNREADABLE`, so the slice is kept out of `ready()` instead of being read as
 * having no dependencies.
 */
function parseDependsOn(yamlText) {
  const lines = String(yamlText || '').split(/\r?\n/);
  const unreadable = (why) => new ScopeError(`slice.yaml execution.depends_on cannot be read: ${why}`, 'UNREADABLE');
  let inExecution = false;
  let executionIndent = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const top = line.match(/^execution:(.*)$/);
    if (top) {
      const inlineValue = stripComment(top[1]);
      if (['{}', 'null', '~'].includes(inlineValue)) return [];
      if (inlineValue !== '') throw unreadable(`'execution:' has an inline value (${inlineValue})`);
      inExecution = true;
      executionIndent = null;
      continue;
    }
    if (inExecution && /^\S/.test(line) && !/^\s*#/.test(line)) inExecution = false;
    if (!inExecution) continue;
    // The first non-blank, non-comment line under `execution:` sets the indent of its keys; a `depends_on:` nested deeper
    // (under another key) is not the slice's own.
    const indent = line.match(/^(\s+)\S/);
    if (indent && !/^\s*#/.test(line) && executionIndent === null) executionIndent = indent[1].length;
    const key = line.match(/^(\s+)depends_on:(.*)$/);
    if (!key || key[1].length !== executionIndent) continue;
    const value = stripComment(key[2]);
    if (value === '') {
      const ids = [];
      for (let j = i + 1; j < lines.length; j++) {
        const text = lines[j];
        if (/^\s*$/.test(text) || /^\s*#/.test(text)) continue;
        const item = text.match(/^\s+-\s+(.*)$/);
        if (!item) {
          // A line at or left of the `depends_on:` key ends the list; only a line indented deeper than it is
          // something this parser cannot read (a `key: value` child, say).
          const indentMatch = text.match(/^(\s*)\S/);
          const indent = indentMatch ? indentMatch[1].length : 0;
          if (indent <= key[1].length) break;
          const otherKey = text.match(/^\s+(\S[^:]*):(.*)$/);
          if (otherKey) throw unreadable(`'${otherKey[1].trim()}' under depends_on is not a list item`);
          throw unreadable(`unexpected content under depends_on: '${stripComment(text)}'`);
        }
        const id = unquote(stripComment(item[1]));
        if (!/^[^\s{}[\],:#]+$/.test(id)) throw unreadable(`list item '${stripComment(item[1])}' is not a plain id`);
        ids.push(id);
      }
      return ids;
    }
    if (value === 'null' || value === '~') return [];
    if (value.startsWith('[') && value.endsWith(']')) {
      return value.slice(1, -1).split(',').map((x) => unquote(x)).filter(Boolean).map((id) => {
        if (!/^[^\s{}[\],:#]+$/.test(id)) throw unreadable(`list item '${id}' is not a plain id`);
        return id;
      });
    }
    throw unreadable(`value '${value}' is neither an inline list nor a block list`);
  }
  return [];
}

/** The text of one `## Heading` section, without the heading. */
function section(markdown, heading) {
  const lines = String(markdown || '').split(/\r?\n/);
  const start = lines.findIndex((l) => l.trim() === `## ${heading}`);
  if (start === -1) return null;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    // Only the next `## ` heading ends a section: a Markdown rule (`---`) inside a description is part of it.
    if (/^## /.test(lines[i])) {
      end = i;
      break;
    }
  }
  return lines.slice(start + 1, end).join('\n').trim();
}

/** Comment rows of a PROGRESS.md `## Comments` section: `- [ ] text` / `- [x] text` / `- text`. */
function parseComments(progressMarkdown) {
  const body = section(progressMarkdown, 'Comments');
  if (!body) return [];
  return body
    .split(/\r?\n/)
    .map((l) => l.match(/^\s*-\s+(?:\[[ xX]\]\s+)?(.*\S)\s*$/))
    .filter(Boolean)
    .map((m) => ({ text: m[1] }));
}

/**
 * Frontmatter `status:` words rig scope reads as finished (sdlc-conventions.md, "status:" table: the `done` and
 * `closed` buckets), matched ignoring case: `done`, `shipped`, `promoted`, `closed`, and the `closed-<reason>` words
 * `rig scope slice close` writes (`closed-wontfix`, `closed-deferred`, `closed-superseded`, `closed-stale`). Any
 * `closed-*` word counts, so a reason rig adds later is not read as open. A slice whose `stage:` is one of the exits
 * `retired` or `superseded`, or that sits under `<mission>/closed/`, is closed too (`rig scope slice ls --state closed`).
 */
const CLOSED_STATUS = new Set(['done', 'shipped', 'promoted', 'closed']);
const CLOSED_STAGES = new Set(['retired', 'superseded']);

/** Normalized lifecycle status of a slice's frontmatter; `slicePath` is the slice directory when known. */
function statusOf(frontmatter, slicePath) {
  const status = String(frontmatter.status || '').toLowerCase();
  const stage = String(frontmatter.stage || '').toLowerCase();
  // `rig scope` files a closed slice directly under a `closed/` folder; only that parent counts, never an ancestor.
  const inClosedDir = typeof slicePath === 'string' && path.basename(path.dirname(slicePath)) === 'closed';
  // The rig indexer's rule: the lowercased, trimmed status is `promoted` or contains `done`, `ship` or `close`.
  if (status === 'promoted' || status.includes('done') || status.includes('ship') || status.includes('close')) return 'closed';
  if (CLOSED_STATUS.has(status) || CLOSED_STAGES.has(stage) || inClosedDir) return 'closed';
  // The blocked bucket: the word `blocked`, `parked-with-evidence`, or any word containing `block` or `park`.
  if (status.includes('block') || status.includes('park')) return 'blocked';
  if (frontmatter.ensemble_status === 'in_progress') return 'in_progress';
  // `in_progress` is its own word, or the rig's word for work in flight (SKILL.md's STATES row).
  if (status === 'in-flight' || status === 'in_progress') return 'in_progress';
  return 'open';
}

/**
 * A field the normalized work-item schema wants as text. Only text is read: a number is kept as its string (a
 * `priority` number is the one that arrives as a number), and anything else -- null, a boolean, an object -- is
 * left out rather than passed on, because the schema has no way to carry it.
 */
/** A required argument is present when it is a non-blank string: absent, empty and whitespace-only all read as missing. */
function isPresent(value) {
  return typeof value === 'string' && value.trim() !== '';
}

function asText(value) {
  if (typeof value === 'string') return value.trim() === '' ? undefined : value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return undefined;
}

function toItem(slice, dependsOn, markdown, sidecar = {}) {
  const fm = slice.frontmatter || {};
  const pick = (key, fmKey) => (sidecar[key] !== undefined ? sidecar[key] : fm[fmKey || key]);
  const labels = [...(Array.isArray(fm.labels) ? fm.labels : []), ...(Array.isArray(sidecar.labels) ? sidecar.labels : [])]
    .map(asText)
    .filter((l) => l !== undefined);
  const status = statusOf(fm, slice.path);
  const item = {
    id: slice.id,
    // The first field that reads as text names the slice: a hand-written value that is not text (an array, an object,
    // a null) is skipped rather than stringified into an empty title.
    title: String([asText(sidecar.title), asText(fm.intent), slice.name, slice.id].find((t) => t !== undefined)),
    type: String(pick('type', 'ensemble_type') || 'task'),
    priority: asText(pick('priority')) === undefined ? null : asText(pick('priority')),
    owner: asText(pick('owner')) === undefined ? null : asText(pick('owner')),
    status: status === 'open' && sidecar.status === 'in_progress' ? 'in_progress' : status,
    labels: [...new Set(labels)],
    dependencies: dependsOn.map((id) => ({ id, type: 'blocks' })),
  };
  const description = asText(sidecar.description !== undefined ? sidecar.description : section(markdown, 'Intent'));
  if (description) item.description = description;
  return item;
}

/**
 * The `rig scope slice close --reason` word for a caller's reason. `tracker.close-with-reason` takes free text (the
 * build skills pass a sentence about the work), so only an explicit lead-in is read: the whole reason is one of the words,
 * or it starts with `<word>:` (`wontfix: out of scope`, `superseded: replaced by TRD-014`). `dropped` and `won't fix` mean
 * `wontfix`. Anything else, including a sentence that merely contains one of the words, closes as `delivered`, which is what a
 * close after finished work is. A slice cannot be reopened, so the lead-in is the only way to record another outcome.
 */
const CLOSURE_WORDS = { delivered: 'delivered', wontfix: 'wontfix', "won't fix": 'wontfix', 'wont fix': 'wontfix', dropped: 'wontfix', deferred: 'deferred', superseded: 'superseded', stale: 'stale' };
function closureReason(reason) {
  const text = String(reason || '').trim().toLowerCase();
  if (Object.prototype.hasOwnProperty.call(CLOSURE_WORDS, text)) return CLOSURE_WORDS[text];
  const lead = text.match(/^([a-z' ]+?)\s*:/);
  return lead && Object.prototype.hasOwnProperty.call(CLOSURE_WORDS, lead[1].trim()) ? CLOSURE_WORDS[lead[1].trim()] : 'delivered';
}

/** One slice's adapter-owned state file. Absent means empty; a file that is not a JSON object is a hard error. */
const SIDECAR = 'tracker.json';

function readSidecar(dir) {
  let text;
  try {
    text = fs.readFileSync(path.join(dir, SIDECAR), 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') return {};
    throw new ScopeError(`cannot read ${SIDECAR} in '${dir}': ${(err && err.message) || err}`, 'UNREADABLE');
  }
  let doc;
  try {
    doc = JSON.parse(text);
  } catch (err) {
    throw new ScopeError(`${SIDECAR} in '${dir}' is not valid JSON: ${err.message}`, 'UNREADABLE');
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new ScopeError(`${SIDECAR} in '${dir}' is not a JSON object`, 'UNREADABLE');
  return doc;
}

const LOCK_STALE_MS = 30000;

/** True when no process with this pid exists on this machine (`kill -0`: EPERM means it exists, ESRCH that it does not). */
function pidIsGone(pid) {
  try {
    process.kill(pid, 0);
    return false;
  } catch (err) {
    return !!err && err.code === 'ESRCH';
  }
}

/**
 * Is this lock left behind by a writer that is gone? The lock file holds its owner's pid. It is abandoned only when it is
 * older than 30 s AND its owner process no longer exists (or it was never written: a writer that died between creating
 * the file and writing its pid). A live owner is never judged abandoned, however old the lock, so a holder that is slow
 * cannot lose its lock to a waiter, and a takeover only ever removes the lock of a writer that can no longer commit.
 * The guarantee is for writers on one machine: the pid is not meaningful across hosts sharing a file system.
 */
function lockIsAbandoned(lock, seen) {
  if (Date.now() - seen.mtimeMs <= LOCK_STALE_MS) return false;
  let text;
  try {
    text = fs.readFileSync(lock, 'utf8').trim();
  } catch {
    return false; // gone or replaced while we looked: not ours to remove
  }
  if (text === '') return true;
  const pid = Number(text);
  return Number.isInteger(pid) && pid > 0 && pidIsGone(pid);
}

/**
 * Take over a lock judged abandoned, atomically. `seen` is the stat taken when it was judged. The lock is renamed to a
 * name only this caller knows, so of several waiters only one rename succeeds; the renamed file is then compared by
 * device and inode with `seen`. If it is a different file, another waiter had already replaced the abandoned lock with a
 * live one and this call moved that one aside: it is put back, and the takeover is reported as not done.
 */
function takeOverStaleLock(lock, seen) {
  const aside = `${lock}.stale.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
  try {
    fs.renameSync(lock, aside);
  } catch (err) {
    if (err && err.code === 'ENOENT') return false;
    throw err;
  }
  let moved;
  try {
    moved = fs.statSync(aside);
  } catch {
    return false;
  }
  // The renamed file must be the very one judged abandoned (same inode) and still look abandoned (its owner is gone): a
  // live lock that took the old one's name between the judgement and the rename is put back below.
  if (moved.ino === seen.ino && moved.dev === seen.dev && lockIsAbandoned(aside, moved)) {
    fs.rmSync(aside, { force: true });
    return true;
  }
  try {
    fs.linkSync(aside, lock); // put the live lock back (fails if a third writer has already taken the free name)
  } catch {
    // the holder's own check before it commits (below) notices a lost lock
  }
  fs.rmSync(aside, { force: true });
  return false;
}

/** Take the lock (its file holds this process's pid); returns the lock file's inode, which the holder re-checks before it commits. */
function acquireLock(lock, waitMs = 10000) {
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      const fd = fs.openSync(lock, 'wx');
      try {
        fs.writeSync(fd, String(process.pid));
        return fs.fstatSync(fd).ino;
      } finally {
        fs.closeSync(fd);
      }
    } catch (err) {
      if (!err || err.code !== 'EEXIST') throw err;
    }
    let seen;
    try {
      seen = fs.statSync(lock);
    } catch {
      continue; // released between the open and the stat
    }
    if (lockIsAbandoned(lock, seen) && takeOverStaleLock(lock, seen)) continue;
    if (Date.now() > deadline) throw new ScopeError(`timed out waiting for ${lock}`, 'LOCKED');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
  }
}

/**
 * Read-modify-write of the sidecar under an exclusive lock file (`tracker.json.lock`, created with `wx`, holding its
 * owner's pid), written to a temp file and renamed so a reader never sees half a file.
 *
 * What is guaranteed: a lock is taken over only when it is older than 30 s and its owner process is gone
 * (`lockIsAbandoned`), so a holder that is alive keeps its lock for as long as it runs and no waiter can commit in the gap
 * between the holder's last check and its rename. A takeover removes the lock of a writer that cannot commit any more. As a
 * second line, the holder checks its lock file is still the one it created just before it commits, and runs the cycle
 * again if not. The limit: the pid test is meaningful for writers on one machine only; seats on different hosts sharing a
 * file system could judge each other's live lock abandoned. `waitMs` bounds how long a waiter waits for a live holder.
 */
function updateSidecar(dir, edit, { waitMs } = {}) {
  const lock = path.join(dir, `${SIDECAR}.lock`);
  for (let attempt = 0; attempt < 5; attempt++) {
    const mine = acquireLock(lock, waitMs);
    let committed = false;
    try {
      const next = edit(readSidecar(dir));
      const tmp = path.join(dir, `${SIDECAR}.${process.pid}.tmp`);
      fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`);
      let still = false;
      try {
        still = fs.statSync(lock).ino === mine;
      } catch {
        still = false;
      }
      if (still) {
        fs.renameSync(tmp, path.join(dir, SIDECAR));
        committed = true;
      } else {
        fs.rmSync(tmp, { force: true });
      }
    } finally {
      try {
        if (fs.statSync(lock).ino === mine) fs.rmSync(lock, { force: true });
      } catch {
        // already gone
      }
    }
    if (committed) return;
  }
  throw new ScopeError(`could not commit ${SIDECAR} in '${dir}': the lock was lost five times`, 'LOCKED');
}

// ---- the backend ------------------------------------------------------------------------------

function makeBackend(env = process.env, exec = execFileSync, cwd) {
  const rig = makeRig(env, exec, cwd);
  // The mission new tasks go in: ENSEMBLE_OPENRIG_MISSION, else the one the TRD's epic created (kept in the project so a
  // later session resumes into the same graph).
  const stateFile = () => env.ENSEMBLE_OPENRIG_STATE || path.join(cwd || process.cwd(), '.ensemble', 'openrig-mission');
  function mission() {
    if (env.ENSEMBLE_OPENRIG_MISSION) return env.ENSEMBLE_OPENRIG_MISSION;
    try {
      return fs.readFileSync(stateFile(), 'utf8').trim();
    } catch {
      return '';
    }
  }

  /** The TRD is the mission: an `epic` create makes (or reuses) the mission named for the epic's title and remembers it. */
  function ensureMission(title) {
    const name = slugify(title);
    const known = (rig(['mission', 'ls']).missions || []).some((m) => m.name === name);
    if (!known) rig(['mission', 'create', name, '--title', title]);
    fs.mkdirSync(path.dirname(stateFile()), { recursive: true });
    fs.writeFileSync(stateFile(), `${name}\n`);
    return name;
  }

  function findSlice(id) {
    if (!isPresent(id)) throw new ScopeError('an id is required', 'INVALID_ARG');
    const doc = rig(['slice', 'ls', '--state', 'all']);
    const hit = (doc.slices || []).find((s) => s.id === id);
    if (!hit) throw new ScopeError(`no slice with id '${id}'`, 'NOT_FOUND');
    return hit;
  }

  /**
   * A slice with no slice.yaml has no dependency edges. Any other read error means the edges are unknown, so the item
   * is marked `unreadable` and kept out of `ready()`; `strict` (every verb that writes or reports edges) throws
   * instead, so an unreadable file is never overwritten with a list rebuilt from nothing.
   */
  function readItem(entry, { strict = false, withSidecar = true } = {}) {
    const doc = rig(['slice', 'show', entry.path]);
    const slice = doc.slice;
    let yamlText = '';
    let unreadable = null;
    try {
      yamlText = fs.readFileSync(path.join(entry.path, 'slice.yaml'), 'utf8');
    } catch (err) {
      if (!err || err.code !== 'ENOENT') unreadable = `cannot read slice.yaml of '${entry.id}': ${(err && err.message) || err}`;
    }
    if (unreadable && strict) throw new ScopeError(unreadable, 'UNREADABLE');
    let sidecar = {};
    if (withSidecar) {
      try {
        sidecar = readSidecar(entry.path);
      } catch (err) {
        if (strict) throw err;
        unreadable = unreadable || err.message;
      }
    }
    let dependsOn = [];
    try {
      dependsOn = parseDependsOn(yamlText);
    } catch (err) {
      if (strict) throw err;
      unreadable = unreadable || `${err.message} (slice '${entry.id}')`;
    }
    const item = toItem(slice, dependsOn, slice.readme, sidecar);
    if (unreadable) item.unreadable = unreadable;
    return { item, slice };
  }

  const show = (id) => readItem(findSlice(id), { strict: true }).item;

  function allItems(missionName) {
    let doc;
    try {
      doc = rig(['slice', 'ls', '--state', 'all', ...(missionName ? ['--mission', missionName] : [])]);
    } catch (error) {
      // A remembered mission that no longer exists (a new workspace, a removed mission) holds no items yet; the epic create
      // makes it again. Any other failure is a real one.
      if (missionName && /Mission ".*" not found/.test(String(error && error.message))) return [];
      throw error;
    }
    return (doc.slices || []).map((s) => readItem(s).item);
  }

  function list(filter, missionName) {
    const wanted = !filter || filter === 'open' ? ['open', 'in_progress'] : filter === 'all' ? null : [filter];
    let items = allItems(missionName || mission());
    if (wanted && !String(filter || '').startsWith('label:')) items = items.filter((i) => wanted.includes(i.status));
    if (String(filter || '').startsWith('label:')) {
      const label = filter.slice(6);
      items = items.filter((i) => i.labels.includes(label));
    }
    return { items };
  }

  function create(title, description, type) {
    // Every missing argument is named before anything is read, so a caller gets INVALID_ARG rather than a rig failure.
    if (!isPresent(title)) throw new ScopeError('a title is required', 'INVALID_ARG');
    if (type === 'epic') ensureMission(title);
    const m = mission();
    if (!isPresent(m)) throw new ScopeError('ENSEMBLE_OPENRIG_MISSION must name the mission a new task is created in', 'INVALID_ARG');
    const doc = rig(['slice', 'create', m, slugify(title), '--title', title, '--intent', title]);
    const entry = { path: doc.slice.path, id: doc.slice.id };
    // SPEC.md is left alone (a plan-approved slice locks it); the description and the requested type (bug, feature, ...)
    // live in the adapter's own file, which show reads back.
    const extra = {};
    if (description) extra.description = String(description);
    if (type && type !== 'task') extra.type = String(type);
    if (Object.keys(extra).length > 0) updateSidecar(entry.path, (doc) => ({ ...doc, ...extra }));
    // The epic and the phase stories are slices too (so they can be shown and closed) and carry a kind: label. As in beads
    // they are blocked by their children, so they become ready only after every task under them is closed.
    if (type === 'epic' || type === 'feature' || type === 'story') labelOne(doc.slice.id, `kind:${type === 'epic' ? 'epic' : 'story'}`);
    return { id: doc.slice.id };
  }

  const UPDATABLE = ['title', 'description', 'priority', 'owner'];

  function update(id, fields) {
    // Both required arguments are named, and the fields checked, before the slice is read: a bad call never
    // reaches the rig.
    if (!isPresent(id)) throw new ScopeError('an id is required', 'INVALID_ARG');
    if (!isPresent(fields)) throw new ScopeError('fields is required', 'INVALID_ARG');
    let patch = { description: fields };
    try {
      const parsed = JSON.parse(fields);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) patch = parsed;
    } catch {
      // plain text: the new description
    }
    const unknown = Object.keys(patch).filter((k) => !UPDATABLE.includes(k));
    if (unknown.length > 0) {
      throw new ScopeError(`tracker.update cannot set ${unknown.join(', ')}; the fields it keeps are ${UPDATABLE.join(', ')}`, 'INVALID_ARG');
    }
    // A text field takes text; only a priority may arrive as a number, which is kept as its string. Anything else
    // is refused by name rather than coerced.
    for (const key of UPDATABLE) {
      const v = patch[key];
      if (v === null || v === undefined) continue;
      const ok = typeof v === 'string' || (key === 'priority' && typeof v === 'number' && Number.isFinite(v));
      if (!ok) throw new ScopeError(`tracker.update cannot set ${key}: a non-string value is INVALID_ARG (expected ${key})`, 'INVALID_ARG');
    }
    // A title is the one field that is never cleared: an empty or blank value (or a null) would leave the slice
    // unnamed, so all of them are refused. Every other updatable field takes null as "clear".
    if (patch.title !== undefined && (patch.title === null || typeof patch.title !== 'string' || patch.title.trim() === '')) {
      throw new ScopeError('a title cannot be empty', 'INVALID_ARG');
    }
    const entry = findSlice(id);
    // A value sets the field; null (or an empty description, priority or owner) clears it back to the slice's own.
    const set = {};
    const clear = [];
    for (const key of UPDATABLE) {
      if (patch[key] === undefined) continue;
      if (patch[key] === null || patch[key] === '') clear.push(key);
      else set[key] = key === 'priority' && typeof patch[key] === 'number' ? String(patch[key]) : patch[key];
    }
    if (clear.length > 0 || Object.keys(set).length > 0) {
      updateSidecar(entry.path, (doc) => {
        const next = { ...doc, ...set };
        for (const key of clear) delete next[key];
        return next;
      });
    }
    return { id };
  }

  function close(id, reason, commit) {
    const entry = findSlice(id);
    const note = [reason, commit ? `(commit ${commit})` : ''].filter(Boolean).join(' ');
    rig(['slice', 'close', entry.path, '--in-place', '--reason', closureReason(reason), ...(note ? ['--note', note] : [])]);
    return { id, status: 'closed' };
  }

  function comment(id, text) {
    if (!isPresent(id)) throw new ScopeError('an id is required', 'INVALID_ARG');
    if (!isPresent(text)) throw new ScopeError('comment text is required', 'INVALID_ARG');
    // `slice progress --add` writes the text raw: a newline followed by `## ` would start a section and hide
    // later comments, so the line breaks of a comment become spaces and it stays one row.
    const oneRow = text.replace(/\s*\r?\n\s*/g, ' ');
    rig(['slice', 'progress', findSlice(id).path, '--add', oneRow, '--section', 'Comments']);
    return { id };
  }

  function comments(id) {
    const entry = findSlice(id);
    let text;
    try {
      text = fs.readFileSync(path.join(entry.path, 'PROGRESS.md'), 'utf8');
    } catch {
      text = '';
    }
    return { comments: parseComments(text), comments_truncated: false };
  }

  // Dependency edges live in slice.yaml, so the rewrite takes a lock of its own: a live holder elsewhere must make
  // this LOCKED rather than racing two writers over the same file.
  const DEP_LOCK = 'slice-deps.lock';
  function setDeps(entry, ids) {
    const lock = path.join(entry.path, DEP_LOCK);
    const mine = acquireLock(lock);
    try {
      if (ids.length === 0) rig(['slice', 'set', entry.path, '--clear-execution-depends-on']);
      else rig(['slice', 'set', entry.path, '--execution-depends-on', ...ids]);
    } finally {
      // `acquireLock` returns the lock file's inode and closes its own descriptor, so releasing is an unlink
      // guarded by that inode: if the lock was abandoned and taken over, deleting it would break the new owner.
      try {
        if (fs.statSync(lock).ino === mine) fs.rmSync(lock, { force: true });
      } catch {
        // already gone
      }
    }
  }

  function depAdd(id, dependsOnId, type) {
    // `blocks` edges are execution dependencies. Any other type (a parent-child edge) is structure the mission already carries.
    if (type && type !== 'blocks') return { id };
    if (!isPresent(id)) throw new ScopeError('an id is required', 'INVALID_ARG');
    if (!isPresent(dependsOnId)) throw new ScopeError('a dependency id is required', 'INVALID_ARG');
    if (id === dependsOnId) throw new ScopeError(`'${id}' cannot depend on itself`, 'INVALID_ARG');
    const entry = findSlice(id);
    const target = findSlice(dependsOnId);
    if (entry.mission !== target.mission) {
      throw new ScopeError(
        `'${id}' (mission ${entry.mission}) cannot depend on '${dependsOnId}' (mission ${target.mission}): rig scope execution dependencies are sibling slices in one mission, and ready() reads one mission at a time`,
        'INVALID_ARG',
      );
    }
    // dependency edges live in slice.yaml: a corrupt tracker.json must not block them
    const deps = readItem(entry, { strict: true, withSidecar: false }).item.dependencies.map((d) => d.id);
    if (!deps.includes(dependsOnId)) setDeps(entry, [...deps, dependsOnId]);
    return { id };
  }

  function depRemove(id, dependsOnId) {
    if (!isPresent(id)) throw new ScopeError('an id is required', 'INVALID_ARG');
    if (!isPresent(dependsOnId)) throw new ScopeError('a dependency id is required', 'INVALID_ARG');
    const entry = findSlice(id);
    // dependency edges live in slice.yaml: a corrupt tracker.json must not block them
    const deps = readItem(entry, { strict: true, withSidecar: false }).item.dependencies.map((d) => d.id);
    // The rewrite takes the deps lock whether or not the edge is there: a live holder elsewhere must make this LOCKED,
    // not let the no-op branch report success while another writer holds the file.
    setDeps(entry, deps.filter((d) => d !== dependsOnId));
    return { id };
  }

  function labelOne(id, label) {
    if (!isPresent(id)) throw new ScopeError('an id is required', 'INVALID_ARG');
    if (!isPresent(label)) throw new ScopeError('a label is required', 'INVALID_ARG');
    const entry = findSlice(id);
    let next = [];
    updateSidecar(entry.path, (doc) => {
      const mine = Array.isArray(doc.labels) ? doc.labels : [];
      next = mine.includes(label) ? mine : [...mine, label];
      return { ...doc, labels: next };
    });
    return { id, label, labels: [...new Set([...readItem(entry).item.labels, ...next])] };
  }

  /**
   * `tracker.label`: every label on every id, both comma-separated lists (`labelFinding` joins with a comma).
   * All ids are resolved before any file is written, so an unknown id changes nothing.
   */
  function labelMany(ids, labels) {
    const idList = String(ids || '').split(',').map((s) => s.trim()).filter(Boolean);
    const labelList = String(labels || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (idList.length === 0) throw new ScopeError('an id is required', 'INVALID_ARG');
    if (labelList.length === 0) throw new ScopeError('a label is required', 'INVALID_ARG');
    const entries = idList.map(findSlice);
    for (const entry of entries) {
      updateSidecar(entry.path, (doc) => {
        const mine = Array.isArray(doc.labels) ? doc.labels : [];
        return { ...doc, labels: [...mine, ...labelList.filter((l) => !mine.includes(l))] };
      });
    }
    return { id: idList[0], label: labelList[0], ids: idList, labels: labelList };
  }

  function setStatus(id, status) {
    if (!isPresent(id)) throw new ScopeError('an id is required', 'INVALID_ARG');
    if (!isPresent(status)) throw new ScopeError('a status is required', 'INVALID_ARG');
    const entry = findSlice(id);
    if (status === 'closed') return { ...close(id), owner: undefined };
    if (status !== 'open' && status !== 'in_progress') throw new ScopeError(`unknown status '${status}'`, 'INVALID_ARG');
    // A slice whose SPEC.md frontmatter holds the status keeps it: the adapter may not clear a marker it does not own.
    const fm = (rig(['slice', 'show', entry.path]).slice || {}).frontmatter || {};
    const fmStatus = String(fm.status || '');
    const stage = String(fm.stage || '');
    const closedDir = path.basename(path.dirname(entry.path)) === 'closed';
    // A slice whose own files hold the status keeps it: the adapter may not clear a marker it does not own.
    const isBlocked = Boolean(fmStatus && /block|park/.test(fmStatus));
    const isClosed = closedDir || status === 'promoted' || fmStatus.includes('done') || fmStatus.includes('ship') || fmStatus.includes('close') || ['retired', 'superseded'].includes(stage);
    const holdsProgress = fmStatus === 'in-flight' || fmStatus === 'in_progress' || fm.ensemble_status === 'in_progress';
    if (isBlocked) {
      throw new ScopeError(`'${id}' is blocked by status: ${fmStatus}; that field decides its status, so set-status cannot change it`, 'INVALID_ARG');
    }
    if (isClosed) {
      const held = closedDir
        ? 'the closed/ folder'
        : ['retired', 'superseded'].includes(stage)
          ? `stage: ${stage}`
          : `status: ${fmStatus}`;
      throw new ScopeError(`'${id}' is closed by ${held}; that field decides its status, so set-status cannot change it: there is no reopen verb`, 'INVALID_ARG');
    }
    if (holdsProgress && status === 'open') {
      const held = fm.ensemble_status === 'in_progress' ? 'ensemble_status: in_progress' : 'status: ' + fmStatus;
      throw new ScopeError(`'${id}' is held by ${held}; that field decides its status, so set-status cannot change it`, 'INVALID_ARG');
    }
    updateSidecar(entry.path, (doc) => {
      const next = { ...doc };
      if (status === 'in_progress') next.status = 'in_progress';
      else delete next.status;
      return next;
    });
    return { id, status };
  }

  /** Open items whose every dependency is closed, in slice order. */
  function ready(missionName) {
    const items = allItems(missionName || mission());
    const byId = new Map(items.map((i) => [i.id, i]));
    // Only open slices are offered: one a seat has claimed (`in_progress`) must not go to a second seat.
    const open = items.filter((i) => i.status === 'open' && !i.unreadable);
    return {
      items: open.filter((i) => i.dependencies.every((d) => byId.has(d.id) && byId.get(d.id).status === 'closed')),
    };
  }

  return { show, list, create, update, close, comment, comments, depAdd, depRemove, labelOne, labelMany, setStatus, ready, allItems, rig };
}

// ---- CLI --------------------------------------------------------------------------------------

function flagsOf(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) continue;
    out[argv[i].slice(2)] = argv[i + 1];
    i++;
  }
  return out;
}

function main(argv, env = process.env, exec = execFileSync) {
  const [verb, ...rest] = argv;
  const f = flagsOf(rest);
  const b = makeBackend(env, exec);
  switch (verb) {
    case 'show': return b.show(f.id);
    // The bare CLI lists the open work; `all` is an explicit choice. The adapter's manifest asks for `all`
    // explicitly, because a caller matching existing work by key has to see the closed rows too.
    case 'list': return b.list(f.filter || 'open');
    case 'create': return b.create(f.title, f.description, f.type);
    case 'update': return b.update(f.id, f.fields);
    case 'close': return b.close(f.id, f.reason, f.commit);
    case 'comment': return b.comment(f.id, f.text);
    case 'comments': return b.comments(f.id);
    case 'dep-add': return b.depAdd(f.id, f['depends-on'], f.type);
    case 'dep-remove': return b.depRemove(f.id, f['depends-on']);
    case 'label': return b.labelMany(f.id, f.label);
    case 'label-one': return b.labelOne(f.id, f.label);
    case 'set-status': return b.setStatus(f.id, f.status);
    case 'ready': return b.ready(f.scope);
    case 'sync': return { status: 'synced' };
    case 'stage-export': return { text: '', status: 'unavailable' };
    case 'health': b.rig(['mission', 'ls']); return { status: 'ok' };
    default: throw new ScopeError(`unknown verb '${verb}'`, 'INVALID_ARG');
  }
}

if (require.main === module) {
  try {
    process.stdout.write(`${JSON.stringify(main(process.argv.slice(2)))}\n`);
  } catch (err) {
    process.stderr.write(`${err && err.message ? err.message : err}\n`);
    process.exit(err && err.exitCode ? err.exitCode : 1);
  }
}

module.exports = {
  EXIT_CODES,
  ScopeError,
  makeRig,
  makeBackend,
  main,
  slugify,
  parseDependsOn,
  parseComments,
  section,
  statusOf,
  toItem,
  closureReason,
  readSidecar,
  updateSidecar,
  takeOverStaleLock,
  lockIsAbandoned,
};
