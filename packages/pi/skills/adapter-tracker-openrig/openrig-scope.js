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
 * Where `rig scope` has no verb, this file edits the slice's own files:
 *   - comments   -> `## Comments` section of PROGRESS.md (via `rig scope slice progress --add`)
 *   - labels     -> `labels:` in SPEC.md frontmatter
 *   - in_progress -> `ensemble_status: in_progress` in SPEC.md frontmatter
 *   - title / description -> `intent:` frontmatter and the `## Intent` section of SPEC.md
 *
 * Environment (names only): ENSEMBLE_OPENRIG_BIN (the rig binary, default `rig`),
 * ENSEMBLE_OPENRIG_WORKSPACE (passed as `rig scope --workspace`), OPENRIG_WORK_ROOT (read by rig
 * itself), ENSEMBLE_OPENRIG_MISSION (the mission `create` writes into and the default listing scope).
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

class ScopeError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'ScopeError';
    this.code = code || 'SCOPE_FAILED';
  }
}

/** Build a `rig scope ... --json` caller. `exec` is injectable so tests need no rig binary. */
function makeRig(env = process.env, exec = execFileSync) {
  const bin = env.ENSEMBLE_OPENRIG_BIN || 'rig';
  return function rig(args) {
    const argv = ['scope'];
    if (env.ENSEMBLE_OPENRIG_WORKSPACE) argv.push('--workspace', env.ENSEMBLE_OPENRIG_WORKSPACE);
    argv.push(...args, '--json');
    let out;
    try {
      out = exec(bin, argv, { encoding: 'utf8', env, maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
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

/** `execution.depends_on` from slice.yaml text: inline `[a, "b"]` or a block list under the key. */
function parseDependsOn(yamlText) {
  const lines = String(yamlText || '').split(/\r?\n/);
  let inExecution = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^execution:\s*$/.test(line)) {
      inExecution = true;
      continue;
    }
    if (inExecution && /^\S/.test(line) && !/^\s*#/.test(line)) inExecution = false;
    if (!inExecution) continue;
    const inline = line.match(/^\s+depends_on:\s*\[(.*)\]\s*(?:#.*)?$/);
    if (inline) {
      return inline[1]
        .split(',')
        .map((s) => s.trim().replace(/^["']|["']$/g, ''))
        .filter(Boolean);
    }
    if (/^\s+depends_on:\s*$/.test(line)) {
      const ids = [];
      for (let j = i + 1; j < lines.length; j++) {
        const item = lines[j].match(/^\s+-\s*["']?([^"'\s#]+)["']?\s*(?:#.*)?$/);
        if (!item) break;
        ids.push(item[1]);
      }
      return ids;
    }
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
    if (/^## /.test(lines[i]) || /^---\s*$/.test(lines[i])) {
      end = i;
      break;
    }
  }
  return lines.slice(start + 1, end).join('\n').trim();
}

/**
 * `section()` ends a section at the first `## ` line or `---` line, so a description holding one would be cut short
 * on read. On write such a line gets a leading backslash (`\## Notes`, `\---`), which Markdown renders as the
 * literal text; on read one backslash is removed again. A line that already starts with backslashes before one of
 * those shapes gets one more, so the two directions are exact inverses.
 */
const BODY_SPECIAL = /^(\\*)(## |---\s*$)/;
function escapeBody(text) {
  return String(text).split('\n').map((l) => (BODY_SPECIAL.test(l) ? `\\${l}` : l)).join('\n');
}
function unescapeBody(text) {
  return String(text).split('\n').map((l) => (/^\\+(## |---\s*$)/.test(l) ? l.slice(1) : l)).join('\n');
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
  if (CLOSED_STATUS.has(status) || status.startsWith('closed-') || CLOSED_STAGES.has(stage) || inClosedDir) return 'closed';
  if (frontmatter.ensemble_status === 'in_progress') return 'in_progress';
  return 'open';
}

function toItem(slice, dependsOn, markdown) {
  const fm = slice.frontmatter || {};
  const item = {
    id: slice.id,
    title: String(fm.intent || slice.name || slice.id),
    type: typeof fm.ensemble_type === 'string' && fm.ensemble_type ? fm.ensemble_type : 'task',
    priority: fm.priority === undefined ? null : fm.priority,
    owner: fm.owner === undefined ? null : fm.owner,
    status: statusOf(fm, slice.path),
    labels: Array.isArray(fm.labels) ? fm.labels.map(String) : [],
    dependencies: dependsOn.map((id) => ({ id, type: 'blocks' })),
  };
  const description = section(markdown, 'Intent');
  if (description) item.description = unescapeBody(description);
  return item;
}

/** Replace or insert `key: value` inside the leading `---` frontmatter block. */
function setFrontmatterLine(text, key, rendered) {
  const crlf = /\r\n/.test(String(text));
  const lines = String(text).split(/\r?\n/);
  if (lines[0] !== '---') throw new ScopeError('SPEC.md has no frontmatter block', 'BAD_SPEC');
  const close = lines.indexOf('---', 1);
  if (close === -1) throw new ScopeError('SPEC.md frontmatter is not closed', 'BAD_SPEC');
  const keyRe = new RegExp(`^${key}:`);
  const at = lines.slice(1, close).findIndex((l) => keyRe.test(l)) + 1;
  // A key written as a block list (`labels:` then `  - a` lines) owns those lines too.
  let span = 1;
  if (at > 0) while (at + span < close && /^\s+-\s|^\s+-$/.test(lines[at + span])) span += 1;
  if (rendered === null) {
    if (at > 0) lines.splice(at, span);
  } else if (at > 0) {
    lines.splice(at, span, `${key}: ${rendered}`);
  } else {
    lines.splice(close, 0, `${key}: ${rendered}`);
  }
  return lines.join(crlf ? '\r\n' : '\n');
}

/** Replace the body of `## Intent`, keeping the heading and everything after it. */
function setIntentSection(text, description) {
  const lines = String(text).split('\n');
  const start = lines.findIndex((l) => l.trim() === '## Intent');
  if (start === -1) {
    // No Intent heading: add one rather than drop the description silently.
    return `${String(text).replace(/\s*$/, '')}\n\n## Intent\n\n${escapeBody(String(description).trim())}\n`;
  }
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^## /.test(lines[i]) || /^---\s*$/.test(lines[i])) {
      end = i;
      break;
    }
  }
  return [...lines.slice(0, start + 1), '', escapeBody(String(description).trim()), '', ...lines.slice(end)].join('\n');
}

// ---- the backend ------------------------------------------------------------------------------

function makeBackend(env = process.env, exec = execFileSync) {
  const rig = makeRig(env, exec);
  // The mission new tasks go in: ENSEMBLE_OPENRIG_MISSION, else the one the TRD's epic created (kept in the project so a
  // later session resumes into the same graph).
  const stateFile = () => env.ENSEMBLE_OPENRIG_STATE || path.join(process.cwd(), '.ensemble', 'openrig-mission');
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
    if (!id) throw new ScopeError('an id is required', 'INVALID_ARG');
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
  function readItem(entry, { strict = false } = {}) {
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
    const item = toItem(slice, parseDependsOn(yamlText), slice.readme);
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
    if (type === 'epic') ensureMission(title);
    const m = mission();
    if (!m) throw new ScopeError('ENSEMBLE_OPENRIG_MISSION must name the mission a new task is created in', 'INVALID_ARG');
    if (!title) throw new ScopeError('a title is required', 'INVALID_ARG');
    const doc = rig(['slice', 'create', m, slugify(title), '--title', title, '--intent', title]);
    const entry = { path: doc.slice.path, id: doc.slice.id };
    if (description) writeSpec(entry, (t) => setIntentSection(t, description));
    // The epic and the phase stories are slices too (so they can be shown and closed) and carry a kind: label. As in beads
    // they are blocked by their children, so they become ready only after every task under them is closed.
    if (type === 'epic' || type === 'feature' || type === 'story') labelOne(doc.slice.id, `kind:${type === 'epic' ? 'epic' : 'story'}`);
    // `rig scope` has no type; keep the requested one (bug, feature, ...) in the slice so show reports it back.
    if (type && type !== 'task') writeSpec(entry, (t) => setFrontmatterLine(t, 'ensemble_type', JSON.stringify(String(type))));
    return { id: doc.slice.id };
  }

  function writeSpec(entry, edit) {
    const file = path.join(entry.path, 'SPEC.md');
    fs.writeFileSync(file, edit(fs.readFileSync(file, 'utf8')));
  }

  function update(id, fields) {
    const entry = findSlice(id);
    let patch = { description: fields };
    try {
      const parsed = JSON.parse(fields);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) patch = parsed;
    } catch {
      // plain text: the new description
    }
    writeSpec(entry, (t) => {
      let out = t;
      if (patch.title) out = setFrontmatterLine(out, 'intent', JSON.stringify(String(patch.title)));
      if (patch.description) out = setIntentSection(out, patch.description);
      return out;
    });
    return { id };
  }

  function close(id, reason, commit) {
    const entry = findSlice(id);
    const note = [reason, commit ? `(commit ${commit})` : ''].filter(Boolean).join(' ');
    rig(['slice', 'close', entry.path, '--in-place', '--reason', 'delivered', ...(note ? ['--note', note] : [])]);
    return { id, status: 'closed' };
  }

  function comment(id, text) {
    if (!text) throw new ScopeError('comment text is required', 'INVALID_ARG');
    rig(['slice', 'progress', findSlice(id).path, '--add', text, '--section', 'Comments']);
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
    if (ids.length === 0) rig(['slice', 'set', entry.path, '--clear-execution-depends-on']);
    else rig(['slice', 'set', entry.path, '--execution-depends-on', ...ids]);
  }

  function depAdd(id, dependsOnId, type) {
    // `blocks` edges are execution dependencies. Any other type (a parent-child edge) is structure the mission already carries.
    if (type && type !== 'blocks') return { id };
    if (id === dependsOnId) throw new ScopeError(`'${id}' cannot depend on itself`, 'INVALID_ARG');
    const entry = findSlice(id);
    const target = findSlice(dependsOnId);
    if (entry.mission !== target.mission) {
      throw new ScopeError(
        `'${id}' (mission ${entry.mission}) cannot depend on '${dependsOnId}' (mission ${target.mission}): rig scope execution dependencies are sibling slices in one mission, and ready() reads one mission at a time`,
        'INVALID_ARG',
      );
    }
    const deps = readItem(entry, { strict: true }).item.dependencies.map((d) => d.id);
    if (!deps.includes(dependsOnId)) setDeps(entry, [...deps, dependsOnId]);
    return { id };
  }

  function depRemove(id, dependsOnId) {
    const entry = findSlice(id);
    const deps = readItem(entry, { strict: true }).item.dependencies.map((d) => d.id);
    if (deps.includes(dependsOnId)) setDeps(entry, deps.filter((d) => d !== dependsOnId));
    return { id };
  }

  function labelOne(id, label) {
    if (!label) throw new ScopeError('a label is required', 'INVALID_ARG');
    const entry = findSlice(id);
    const current = readItem(entry).item.labels;
    const next = current.includes(label) ? current : [...current, label];
    writeSpec(entry, (t) => setFrontmatterLine(t, 'labels', JSON.stringify(next)));
    return { id, label, labels: next };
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
      const current = readItem(entry).item.labels;
      const next = [...current, ...labelList.filter((l) => !current.includes(l))];
      if (next.length !== current.length) writeSpec(entry, (t) => setFrontmatterLine(t, 'labels', JSON.stringify(next)));
    }
    return { id: idList[0], label: labelList[0], ids: idList, labels: labelList };
  }

  function setStatus(id, status) {
    const entry = findSlice(id);
    if (status === 'closed') return { ...close(id), owner: undefined };
    const current = readItem(entry).item.status;
    if (current === 'closed') {
      throw new ScopeError(`'${id}' is closed and rig scope has no reopen verb`, 'INVALID_ARG');
    }
    if (status !== 'open' && status !== 'in_progress') throw new ScopeError(`unknown status '${status}'`, 'INVALID_ARG');
    writeSpec(entry, (t) => setFrontmatterLine(t, 'ensemble_status', status === 'in_progress' ? 'in_progress' : null));
    return { id, status };
  }

  /** Open items whose every dependency is closed, in slice order. */
  function ready(missionName) {
    const items = allItems(missionName || mission());
    const byId = new Map(items.map((i) => [i.id, i]));
    const open = items.filter((i) => i.status !== 'closed' && !i.unreadable);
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
    case 'list': return b.list(f.filter || 'all');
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
    process.exit(1);
  }
}

module.exports = {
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
  setFrontmatterLine,
  setIntentSection,
  escapeBody,
  unescapeBody,
};
