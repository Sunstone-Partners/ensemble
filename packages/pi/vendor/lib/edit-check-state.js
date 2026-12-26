'use strict';

/**
 * Edit-check state for the session handoff (br-o4kg6.3, PRD REQ-009).
 *
 * post-edit reports each check outcome for an edited file here: `failed` (problems reported),
 * `skipped` (not verified: timeout, missing tool, crash, or not accepted) or `ok`. An `ok` outcome
 * clears the earlier entry for the same file and check, so what remains is unresolved. Only file
 * names, check names and states are stored; never tool output or command text.
 *
 * Stored outside the project (never in `git status`) at
 * `~/.ensemble/handoff-checks/<sha256 of worktree realpath>.json`.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const MAX_ENTRIES = 100;
const scrubText = (t) => { try { return require('./handoff').scrub(t); } catch { return t; } };
const STATES = new Set(['failed', 'skipped']);

function realOr(p) { try { return fs.realpathSync(p); } catch { return path.resolve(p); } }

function stateFile(root, home) {
  const hash = crypto.createHash('sha256').update(realOr(root)).digest('hex');
  return path.join(home || os.homedir(), '.ensemble', 'handoff-checks', `${hash}.json`);
}

function read(file) {
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf8'));
    return v && Array.isArray(v.entries) ? v.entries : [];
  } catch { return []; }
}

const clip = (s) => scrubText(String(s)).replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 200);

/**
 * @param {{root:string, home?:string, now?:Date, outcomes:Array<{file:string, check:string, state:'failed'|'skipped'|'ok'}>}} o
 * Never throws.
 */
function record({ root, home, now, outcomes }) {
  try {
    if (!root || !Array.isArray(outcomes) || outcomes.length === 0) return false;
    const file = stateFile(root, home);
    let entries = read(file);
    const at = (now || new Date()).toISOString();
    let changed = false;
    for (const o of outcomes) {
      if (!o || typeof o.file !== 'string' || typeof o.check !== 'string') continue;
      const f = clip(o.file); const c = clip(o.check);
      const before = entries.length;
      entries = entries.filter((e) => !(e.file === f && e.check === c));
      if (entries.length !== before) changed = true;
      if (STATES.has(o.state)) { entries.push({ file: f, check: c, state: o.state, at }); changed = true; }
    }
    if (!changed) return true;
    entries = entries.slice(-MAX_ENTRIES);
    const dir = path.dirname(file);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`);
    try {
      fs.writeFileSync(tmp, `${JSON.stringify({ version: 1, entries }, null, 2)}\n`, { mode: 0o600 });
      fs.renameSync(tmp, file);
    } finally { try { fs.rmSync(tmp, { force: true }); } catch { /* renamed */ } }
    return true;
  } catch { return false; }
}

/** Unresolved entries for a worktree, oldest first. Never throws. */
function unresolved({ root, home }) {
  try {
    return read(stateFile(root, home))
      .filter((e) => e && typeof e.file === 'string' && typeof e.check === 'string' && STATES.has(e.state))
      .map((e) => ({ file: e.file, check: e.check, state: e.state, at: typeof e.at === 'string' ? e.at : null }));
  } catch { return []; }
}

module.exports = { record, unresolved, stateFile };
