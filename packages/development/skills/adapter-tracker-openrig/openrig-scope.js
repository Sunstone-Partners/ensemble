#!/usr/bin/env node
'use strict';

/**
 * OpenRig tracker backend (OPR.99.0.1 slice 1): the `tracker` and `work-graph` capabilities over
 * `rig scope`. A mission is a TRD, a slice is a task, and a slice's `slice.yaml`
 * `execution.depends_on` holds the dependency edges. Task id = the slice dot-ID (`OPR.99.0.1.3`),
 * which does not change when a slice is closed in place.
 *
 * Run by `adapter.yaml` as `node ${ADAPTER_DIR}/openrig-scope.js <verb> [--flag value ...]`: every
 * verb prints one JSON document on stdout and exits 0, or prints the reason on stderr and exits non-zero: 1 for any failure, or the
 * code in `EXIT_CODES` (adapter.yaml `exitCodeNames`) for a coded `ScopeError`, which is how the code survives the process boundary.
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

class ScopeError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'ScopeError';
    this.code = code || 'SCOPE_FAILED';
  }
}

/**
 * The process exit code for each `ScopeError.code`, declared to the toolchain as `exitCodeNames` in adapter.yaml. The runner
 * (lib/toolchain/runner.js, `nonZeroExitEnvelope`) keeps `error.code` as `TOOL_FAILED` for every non-zero exit, but names an
 * exit the manifest lists: the message reads `exit <n> (<name>)` ahead of the tool's own words and the error carries
 * `exitCode` and `exitName`. That is how a code crosses the process boundary; the CLI writes only the message to stderr.
 * Exit 1 (any other failure, including a `rig` error) and 2 (usage) are left unnamed, as in the kata adapter.
 */
const EXIT_CODES = { INVALID_ARG: 3, NOT_FOUND: 4, UNREADABLE: 5, LOCKED: 6, BAD_OUTPUT: 7 };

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

/** A required argument that was not given: absent, empty or blank. */
const blank = (value) => value === undefined || value === null || String(value).trim() === '';

/** Throw `INVALID_ARG` with `message` when a required argument is missing. Called before any lookup or comparison that uses it. */
function need(value, message) {
  if (blank(value)) throw new ScopeError(message, 'INVALID_ARG');
}

/**
 * A stored or hand-written value as the string the normalized work item types it as: a string (not blank) or a finite number
 * is text (`priority: 2` in SPEC.md frontmatter, which `rig scope` and people write, is `'2'`); null, a boolean, an array and an
 * object are no value, so the field is left out instead of failing the runner's schema check ("must be string").
 */
function textOf(value) {
  if (typeof value === 'string') return blank(value) ? null : value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

const stripComment = (text) => String(text).replace(/\s+#.*$/, '').replace(/^#.*$/, '').trim();

/**
 * A slice dot-ID as it may be passed to `rig scope slice set --execution-depends-on <dot-id...>`: no whitespace or YAML
 * punctuation, and no leading dash (rig would read it as an option; the option is variadic, so a `--` separator cannot
 * be used). `PLAIN_ID` is the shape of a parsed list item; `SAFE_ID` is what is passed on the rig command line (rig checks the
 * dot-ID format itself and writes nothing for an id it refuses), so only what would be read as an option or split is refused here.
 */
const PLAIN_ID = /^(?!-)[^\s{}[\],:#]+$/;
const SAFE_ID = /^(?!-)\S+$/;

/**
 * `execution.depends_on` from slice.yaml text. Understood, and nothing else:
 *   - an inline list `[a, "b"]` (also `[]`), or `null` or `~` (no dependencies; rig writes the inline form);
 *   - a block list under the key, items at or deeper than the key, in which blank and `#` comment lines are skipped;
 *   - a trailing `# comment` after `execution:` or `depends_on:`; `execution: {}` or `null` (no dependencies);
 *   - LF or CRLF line ends and a leading byte-order mark.
 * Every other form throws `UNREADABLE`, so the slice is kept out of `ready()` instead of being read as having no
 * dependencies: a scalar or a mapping as the value, a bare `depends_on:` with no value and no items, anything nested under the key that is not a list item (a mapping, a
 * continuation line), a list item that is not one plain id (empty, quoted on one side, holding a colon or whitespace), a
 * flow list that does not close on its line or holds an empty entry, a tab in the indentation of a line under `execution:`
 * (YAML forbids it), a second `execution:` or a second `depends_on:`, and any `depends_on` in a file that has no `execution:`
 * block to hold it (which is also what a document written as a flow mapping, `{"execution": {...}}`, looks like to this reader).
 */
function parseDependsOn(yamlText) {
  const lines = String(yamlText || '').replace(/^\uFEFF/, '').split(/\r?\n/);
  const unreadable = (why) => new ScopeError(`slice.yaml execution.depends_on cannot be read: ${why}`, 'UNREADABLE');
  const idOf = (raw) => {
    const text = stripComment(raw);
    const quoted = text.match(/^(["'])(.*)\1$/);
    const id = quoted ? quoted[2] : text;
    if ((!quoted && /["']/.test(text)) || !PLAIN_ID.test(id)) throw unreadable(`list item '${text}' is not a plain id`);
    return id;
  };
  let sawExecution = false;
  let inExecution = false;
  let executionIndent = null;
  let found = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const top = line.match(/^execution:(.*)$/);
    if (top) {
      if (sawExecution) throw unreadable("'execution:' appears twice");
      sawExecution = true;
      const inlineValue = stripComment(top[1]);
      if (['{}', 'null', '~'].includes(inlineValue)) {
        found = [];
        inExecution = false;
        continue;
      }
      if (inlineValue !== '') throw unreadable(`'execution:' has an inline value (${inlineValue})`);
      inExecution = true;
      executionIndent = null;
      continue;
    }
    if (inExecution && /^\S/.test(line) && !/^\s*#/.test(line)) inExecution = false;
    if (!inExecution) continue;
    if (/^\s*$/.test(line) || /^\s*#/.test(line)) continue;
    if (/^[ ]*\t/.test(line)) throw unreadable('a line under execution: is indented with a tab');
    // The first content line under `execution:` sets the indent of its keys; a `depends_on:` nested deeper (under another
    // key) is not the slice's own.
    const indent = line.match(/^( +)\S/);
    if (indent && executionIndent === null) executionIndent = indent[1].length;
    const key = line.match(/^( +)depends_on:(.*)$/);
    if (!key || key[1].length !== executionIndent) continue;
    if (found !== null) throw unreadable("'depends_on:' appears twice under execution:");
    const value = stripComment(key[2]);
    if (value === '') {
      const ids = [];
      for (let j = i + 1; j < lines.length; j++) {
        const text = lines[j];
        if (/^\s*$/.test(text) || /^\s*#/.test(text)) continue;
        const depth = text.match(/^( *)/)[1].length;
        const item = text.match(/^ *-(?:\s+(.*))?$/);
        if (item && depth >= key[1].length) {
          ids.push(idOf(item[1] || ''));
          continue;
        }
        if (depth > key[1].length) throw unreadable(`'${text.trim()}' under depends_on: is not a list item`);
        break;
      }
      if (ids.length === 0) throw unreadable("'depends_on:' has no value and no list items (write [] for no dependencies)");
      found = ids;
    } else if (value === 'null' || value === '~') {
      found = [];
    } else if (value.startsWith('[') && value.endsWith(']')) {
      const entries = value.slice(1, -1).split(',').map((x) => x.trim());
      if (entries.slice(0, -1).includes('')) throw unreadable('the inline list holds an empty entry');
      found = entries.filter(Boolean).map(idOf);
    } else {
      throw unreadable(`value '${value}' is neither an inline list nor a block list`);
    }
  }
  if (!sawExecution && lines.some((l) => !/^\s*#/.test(l) && /depends_on/.test(l))) {
    throw unreadable("'depends_on' appears in a file with no execution: block that holds it");
  }
  return found || [];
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
 * Frontmatter `status:` words rig scope reads as finished, by the rig indexer's own predicate: `sliceStatusBucket` in the
 * installed rig (`@openrig/cli` daemon `dist/domain/slices/slice-indexer.js`, rig 0.8.5; sdlc-conventions.md, "status:"
 * table). It lowercases and trims the word, looks it up in a table (`done`, `shipped`, `promoted`, `closed` are the `done`
 * bucket; `closed-wontfix`, `closed-deferred`, `closed-superseded`, `closed-stale` the `closed` bucket), and for a word the
 * table does not hold falls back to a substring rule: a word containing `done`, `ship` or `close` is finished, then a word
 * containing `block` or `park` is blocked, then `draft` or `pending` is a draft, and anything else is active. This function
 * applies the same rule in the same order, so `shipped-pending`, `close-pending`, `almost-done` and `closed-anything` are
 * finished here exactly as rig reads them. What checks that, and where: `tests/openrig-adapter.test.js` holds the rig's rule as a
 * recorded table (`RIG_BUCKETS`) and tests this function against it, in every run. Whether the recorded table is still what a
 * rig answers is checked against the installed rig's own `sliceStatusBucket` only in a run where `rig` is on PATH (the last
 * `describeReal` block there; it is skipped otherwise, and `ENSEMBLE_REQUIRE_REAL_RIG=1` makes a missing rig a failure). The
 * `openrig-conformance` workflow installs rig 0.8.5 and sets that variable, so drift fails there; the main hosted test jobs do not install
 * rig, and the local gate runs the real-rig check only on a machine that has rig. (The rig's table is the exact-word step; a word it lists is also caught by the
 * substring rule except `promoted`, which is the one exact word kept here.) A slice whose `stage:` is one of the exits
 * `retired` or `superseded`, or that sits under `<mission>/closed/`, is closed too (`rig scope slice ls --state closed`).
 *
 * Two more words are not open work either: the blocked bucket (`blocked`, `parked-with-evidence`, any word containing
 * `block` or `park`, read as `blocked`) and `in-flight` (read as `in_progress`). `ready()` leaves both out. The default
 * `list` shows `in_progress` slices (an in-flight slice is listed) and leaves `blocked` out; `list all` and `list blocked`
 * show a blocked slice.
 */
const CLOSED_EXACT = new Set(['promoted']);
const CLOSED_SUBSTRINGS = ['done', 'ship', 'close'];
const CLOSED_STAGES = new Set(['retired', 'superseded']);

/**
 * What `blocked` means to every consumer of this adapter, decided once here so the entry points cannot drift apart.
 * A blocked slice (rig scope's blocked bucket) is unavailable work: somebody has said it cannot move. So it is:
 *   - never offered by `work-graph.ready` (`isOffered`: open, readable);
 *   - never scheduled by `work-graph.plan` or `work-graph.graph-health` (`isPlanned`: not closed, not blocked, readable);
 *     a slice that depends on it gets a dangling-edge finding and is left out of the plan's order (the shared scan does
 *     not place an item as though its blocker were done), as for an unreadable slice: the blocker is outside the
 *     schedulable set and the dependant is waiting on it;
 *   - never done: it does not satisfy a dependency, and nothing here reads it as closed;
 *   - reported as `in_progress` by `tracker.show` and `tracker.list` (the normalized work-item vocabulary has no
 *     `blocked`; see adapter.yaml): unavailable, never free work;
 *   - not claimable or releasable through `tracker.set-status` (`setStatus` refuses it).
 * A claimed (`in_progress`) slice is different: it stays in the plan, since its dependants are waiting on work somebody is doing.
 */
const isOffered = (item) => item.status === 'open' && !item.unreadable;
const isPlanned = (item) => item.status !== 'closed' && item.status !== 'blocked' && !item.unreadable;

/**
 * Normalized lifecycle status of a slice's frontmatter, and WHERE it is held: `field` names what in the slice's own files
 * decides it (`status: in-flight`, `ensemble_status: in_progress`, `stage: retired`, the `closed/` folder), or is null when
 * nothing does and the slice is open. `statusOf` is the status alone; `set-status` uses `field` to say what a person has to change.
 * `slicePath` is the slice directory when known.
 */
function statusHolder(frontmatter, slicePath) {
  const raw = String(frontmatter.status || '').trim();
  const status = raw.toLowerCase();
  const stage = String(frontmatter.stage || '').toLowerCase();
  // `rig scope` files a closed slice directly under a `closed/` folder; only that parent counts, never an ancestor.
  const inClosedDir = typeof slicePath === 'string' && path.basename(path.dirname(slicePath)) === 'closed';
  if (CLOSED_EXACT.has(status) || CLOSED_SUBSTRINGS.some((word) => status.includes(word))) return { status: 'closed', field: `status: ${raw}` };
  if (CLOSED_STAGES.has(stage)) return { status: 'closed', field: `stage: ${String(frontmatter.stage).trim()}` };
  if (inClosedDir) return { status: 'closed', field: 'the closed/ folder' };
  // rig scope's blocked bucket: `blocked`, `parked-with-evidence`, and any other word containing `block` or `park`.
  // Somebody has said this slice cannot move, so it is neither offered as ready work nor listed as open.
  if (status.includes('block') || status.includes('park')) return { status: 'blocked', field: `status: ${raw}` };
  // rig scope's `in-flight` (active bucket): another seat is working it. A hand-authored `ensemble_status: in_progress` in the
  // frontmatter reads the same way; `set-status` itself records a claim in the slice's `tracker.json`, not in the frontmatter.
  if (status === 'in-flight') return { status: 'in_progress', field: `status: ${raw}` };
  if (frontmatter.ensemble_status === 'in_progress') return { status: 'in_progress', field: 'ensemble_status: in_progress' };
  return { status: 'open', field: null };
}

const statusOf = (frontmatter, slicePath) => statusHolder(frontmatter, slicePath).status;

function toItem(slice, dependsOn, markdown, sidecar = {}) {
  const fm = slice.frontmatter || {};
  // the adapter's own file first, then the frontmatter; a value of no usable type (`textOf`) falls through to the next
  const pick = (key, fmKey) => textOf(sidecar[key]) || textOf(fm[fmKey || key]);
  const listed = (value) => (Array.isArray(value) ? value.map(textOf).filter(Boolean) : []);
  const labels = [...listed(fm.labels), ...listed(sidecar.labels)];
  const status = statusOf(fm, slice.path);
  const item = {
    id: slice.id,
    title: textOf(sidecar.title) || textOf(fm.intent) || textOf(slice.name) || String(slice.id),
    type: pick('type', 'ensemble_type') || 'task',
    priority: pick('priority') || null,
    owner: pick('owner') || null,
    status: status === 'open' && sidecar.status === 'in_progress' ? 'in_progress' : status,
    labels: [...new Set(labels)],
    dependencies: dependsOn.map((id) => ({ id, type: 'blocks' })),
  };
  const description = textOf(sidecar.description) || section(markdown, 'Intent');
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
  const mission = () => env.ENSEMBLE_OPENRIG_MISSION || '';

  function findSlice(id) {
    need(id, 'an id is required');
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
    const doc = rig(['slice', 'ls', '--state', 'all', ...(missionName ? ['--mission', missionName] : [])]);
    return (doc.slices || []).map((s) => readItem(s).item);
  }

  function list(filter, missionName) {
    // `show` and the runner's status map report a blocked slice as `in_progress`, so asking for `in_progress` finds it too.
    const wanted = !filter || filter === 'open' ? ['open', 'in_progress'] : filter === 'all' ? null : filter === 'in_progress' ? ['in_progress', 'blocked'] : [filter];
    let items = allItems(missionName || mission());
    if (wanted && !String(filter || '').startsWith('label:')) items = items.filter((i) => wanted.includes(i.status));
    if (String(filter || '').startsWith('label:')) {
      const label = filter.slice(6);
      items = items.filter((i) => i.labels.includes(label));
    }
    return { items };
  }

  function create(title, description, type) {
    need(title, 'a title is required');
    const m = mission();
    if (!m) throw new ScopeError('ENSEMBLE_OPENRIG_MISSION must name the mission a new task is created in', 'INVALID_ARG');
    const doc = rig(['slice', 'create', m, slugify(title), '--title', title, '--intent', title]);
    const entry = { path: doc.slice.path, id: doc.slice.id };
    // SPEC.md is left alone (a plan-approved slice locks it); the description and the requested type (bug, feature, ...)
    // live in the adapter's own file, which show reads back.
    const extra = {};
    if (description) extra.description = String(description);
    if (type && type !== 'task') extra.type = String(type);
    if (Object.keys(extra).length > 0) updateSidecar(entry.path, (doc) => ({ ...doc, ...extra }));
    return { id: doc.slice.id };
  }

  const UPDATABLE = ['title', 'description', 'priority', 'owner'];

  /**
   * What `update` accepts for each field, so that what it stores is what `tracker.show` can report (the normalized work item
   * types all four as strings, and the runner refuses a slice whose `priority` is a number): a string for every field, and for
   * `priority` also a finite number, which is stored as its string. `null` or a blank string clears the field back to the
   * slice's own (a title cannot be cleared). Any other value (a boolean, an array, an object) is `INVALID_ARG` naming the field.
   */
  function checkedPatch(patch) {
    const set = {};
    const clear = [];
    for (const key of UPDATABLE) {
      const value = patch[key];
      if (value === undefined) continue;
      if (value === null || (typeof value === 'string' && blank(value))) {
        if (key === 'title') throw new ScopeError('a title cannot be empty', 'INVALID_ARG');
        clear.push(key);
      } else if (typeof value === 'string') {
        set[key] = value;
      } else if (key === 'priority' && typeof value === 'number') {
        set[key] = String(value);
      } else {
        const kind = Array.isArray(value) ? 'an array' : value === null ? 'null' : typeof value === 'object' ? 'an object' : `a ${typeof value}`;
        throw new ScopeError(`${key} must be ${key === 'priority' ? 'a string or a number' : 'a string'}, not ${kind}`, 'INVALID_ARG');
      }
    }
    return { set, clear };
  }

  function update(id, fields) {
    need(id, 'an id is required');
    need(fields, 'fields is required: a JSON object of the fields to set, or the new description');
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
    const { set, clear } = checkedPatch(patch);
    const entry = findSlice(id);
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
    // Post-condition: `show` reads the slice as closed. rig said it closed it; check, so a close that did not take is never reported.
    const after = readItem(entry).item.status;
    if (after !== 'closed') throw new ScopeError(`rig closed '${id}' but it still reads as ${after}`);
    return { id, status: 'closed' };
  }

  function comment(id, text) {
    need(id, 'an id is required');
    need(text, 'comment text is required');
    // rig writes the text raw into PROGRESS.md, so a newline followed by `## ` would start a new section and cut every later
    // comment off. A comment is one row (`comments` reads one row per comment), so line breaks become spaces.
    const row = String(text).replace(/\s*\r?\n\s*/g, ' ').trim();
    rig(['slice', 'progress', findSlice(id).path, '--add', row, '--section', 'Comments']);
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

  function setDeps(entry, ids) {
    const bad = ids.find((id) => !SAFE_ID.test(id));
    if (bad !== undefined) throw new ScopeError(`'${bad}' is not an id that can be passed to rig scope as an execution dependency (it starts with a dash or holds whitespace)`, 'INVALID_ARG');
    if (ids.length === 0) rig(['slice', 'set', entry.path, '--clear-execution-depends-on']);
    else rig(['slice', 'set', entry.path, '--execution-depends-on', ...ids]);
  }

  // dep-add and dep-remove read the dependency list and write the replacement, so two at once could each keep only their own
  // edge. They run under a lock of their own (`slice-deps.lock`, taken like the sidecar's; `updateSidecar` keeps its own lock file).
  function withDepsLock(entry, fn) {
    const lock = path.join(entry.path, 'slice-deps.lock');
    const mine = acquireLock(lock);
    try {
      return fn();
    } finally {
      try {
        if (fs.statSync(lock).ino === mine) fs.rmSync(lock, { force: true });
      } catch {
        /* already gone */
      }
    }
  }

  function depAdd(id, dependsOnId) {
    need(id, 'an id is required');
    need(dependsOnId, 'a dependency id is required');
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
    withDepsLock(entry, () => {
      const deps = readItem(entry, { strict: true, withSidecar: false }).item.dependencies.map((d) => d.id);
      if (!deps.includes(dependsOnId)) setDeps(entry, [...deps, dependsOnId]);
    });
    return { id };
  }

  function depRemove(id, dependsOnId) {
    need(id, 'an id is required');
    need(dependsOnId, 'a dependency id is required');
    const entry = findSlice(id);
    // dependency edges live in slice.yaml: a corrupt tracker.json must not block them
    withDepsLock(entry, () => {
      const deps = readItem(entry, { strict: true, withSidecar: false }).item.dependencies.map((d) => d.id);
      if (deps.includes(dependsOnId)) setDeps(entry, deps.filter((d) => d !== dependsOnId));
    });
    return { id };
  }

  function labelOne(id, label) {
    need(id, 'an id is required');
    need(label, 'a label is required');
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

  /**
   * `tracker.set-status`. The contract: after it succeeds, `show` reports the status asked for (`closed`, `in_progress`, `open`;
   * a blocked slice is reported as `in_progress` only by the runner's statusMap, never as `open`). Enforced, not assumed:
   *   - `closed` is rig's own close, re-read afterwards (`close`);
   *   - `in_progress` and `open` write only the claim marker in `tracker.json` (SPEC.md is never written: a plan-approved slice
   *     locks it), so a slice whose frontmatter already decides its state keeps reading that way. The status the slice WOULD read
   *     with the new marker is computed with the same `toItem`/`statusOf` path `show` uses BEFORE anything is written, and a
   *     mismatch is `INVALID_ARG` naming the frontmatter field a person has to change; nothing is written. After the write the
   *     slice is read back once more; if it still does not read as asked (somebody changed SPEC.md in between) the marker is
   *     put back and the call fails.
   */
  function setStatus(id, status) {
    need(id, 'an id is required');
    need(status, 'a status is required');
    const entry = findSlice(id);
    if (status === 'closed') return { ...close(id), owner: undefined };
    if (status !== 'open' && status !== 'in_progress') throw new ScopeError(`unknown status '${status}'`, 'INVALID_ARG');
    const { item, slice } = readItem(entry);
    const held = statusHolder(slice.frontmatter || {}, slice.path);
    if (item.status === 'closed') {
      throw new ScopeError(`'${id}' is closed (${held.field}) and rig scope has no reopen verb`, 'INVALID_ARG');
    }
    const marker = (doc) => {
      const next = { ...doc };
      if (status === 'in_progress') next.status = 'in_progress';
      else delete next.status;
      return next;
    };
    // What `show` would report once the marker is written: the same function, over the sidecar as it would then be.
    const sidecar = readSidecar(entry.path);
    const reports = toItem(slice, [], slice.readme, marker(sidecar)).status;
    if (reports !== status) {
      const claim = status === 'in_progress' ? 'claim' : 'release';
      throw new ScopeError(
        `'${id}' is ${held.status === 'blocked' ? 'blocked (rig scope\'s blocked bucket)' : held.status} because of \`${held.field}\` in its SPEC.md frontmatter: tracker.set-status only writes the claim marker in tracker.json and never SPEC.md, so it cannot ${claim} it (it would still read as ${reports}). A person changes \`${held.field.split(':')[0]}\` in SPEC.md`,
        'INVALID_ARG',
      );
    }
    updateSidecar(entry.path, marker);
    const after = readItem(entry).item.status;
    if (after !== status) {
      updateSidecar(entry.path, () => sidecar);
      throw new ScopeError(`'${id}' reads as ${after}, not ${status}, after the marker was written (its frontmatter changed meanwhile); the marker was put back`, 'INVALID_ARG');
    }
    return { id, status };
  }

  /** Open items whose every dependency is closed, in slice order. */
  function ready(missionName) {
    const items = allItems(missionName || mission());
    const byId = new Map(items.map((i) => [i.id, i]));
    // Only open slices are offered: one a seat has claimed (`in_progress`) must not go to a second seat, and a blocked one is unavailable.
    const open = items.filter(isOffered);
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
    case 'list': return b.list(f.filter);
    case 'create': return b.create(f.title, f.description, f.type);
    case 'update': return b.update(f.id, f.fields);
    case 'close': return b.close(f.id, f.reason, f.commit);
    case 'comment': return b.comment(f.id, f.text);
    case 'comments': return b.comments(f.id);
    case 'dep-add': return b.depAdd(f.id, f['depends-on']);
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
    process.exit((err instanceof ScopeError && EXIT_CODES[err.code]) || 1);
  }
}

module.exports = {
  ScopeError,
  EXIT_CODES,
  makeRig,
  makeBackend,
  main,
  slugify,
  parseDependsOn,
  parseComments,
  section,
  statusOf,
  statusHolder,
  isOffered,
  isPlanned,
  toItem,
  closureReason,
  readSidecar,
  updateSidecar,
  takeOverStaleLock,
  lockIsAbandoned,
};
