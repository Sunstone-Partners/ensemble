'use strict';

/**
 * Lifecycle report session locations (TRD-003).
 *
 * resolveSessionLocations returns the Claude Code project directories that can hold a project's usage:
 * the project root's own directory plus one per git worktree of the same repository. Only exact encoded
 * names are returned, so a similarly named directory of another project is never a candidate.
 * Pure and injectable: `exec` runs git (fixed argument vector, never a shell), `home` is a parameter.
 * Worktree paths are only turned into directory names; they are never executed or read as paths.
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const MAX_WORKTREES = 20;
const GIT_TIMEOUT_MS = 3000;

/** Claude Code names a project's directory by replacing every non-alphanumeric character with '-'. */
function encodeProjectDir(p) {
  return path.resolve(p).replace(/[^A-Za-z0-9]/g, '-');
}

function defaultExec(cmd, args) {
  return execFileSync(cmd, args, { encoding: 'utf8', timeout: GIT_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 4 * 1024 * 1024 });
}

function parseWorktrees(out) {
  const paths = [];
  for (const line of String(out).split('\n')) {
    if (line.startsWith('worktree ')) {
      const p = line.slice('worktree '.length).replace(/\r$/, '');
      if (p) paths.push(p);
    }
  }
  return paths;
}

function resolveSessionLocations(opts) {
  const o = opts || {};
  const root = path.resolve(o.root || process.cwd());
  const home = o.home || require('os').homedir();
  const exec = o.exec || defaultExec;
  const projectsDir = path.join(home, '.claude', 'projects');
  const locations = [{ dir: path.join(projectsDir, encodeProjectDir(root)), reason: 'project root' }];
  const notes = [];
  const seen = new Set([encodeProjectDir(root)]);

  let worktrees;
  try {
    worktrees = parseWorktrees(exec('git', ['-C', root, 'worktree', 'list', '--porcelain']));
  } catch (e) {
    notes.push('git worktree list failed; only the project root location was checked');
    return { locations, notes };
  }
  let skipped = 0;
  let added = 0;
  for (const wt of worktrees) {
    const name = encodeProjectDir(wt);
    if (seen.has(name)) continue;
    if (added >= MAX_WORKTREES) { skipped += 1; continue; }
    seen.add(name);
    added += 1;
    locations.push({ dir: path.join(projectsDir, name), reason: 'git worktree' });
  }
  if (skipped > 0) notes.push(`${skipped} more worktrees were not checked (limit ${MAX_WORKTREES})`);
  return { locations, notes };
}

/** The candidates whose directory exists. */
function existingLocations(locations) {
  return locations.filter(l => {
    try { return fs.statSync(l.dir).isDirectory(); } catch (e) { return false; }
  });
}

function noRecordsReason(n) {
  return `no session records found in ${n} locations`;
}

/**
 * Read every candidate that exists through the injected `readUsage(dir)` (returning {ok, records}) and merge
 * the records. Candidates that do not exist are never opened. When none exist, or none yield records,
 * the result is {ok:false, reason: 'no session records found in N locations'} with N the candidate count.
 */
function readLocations(locations, readUsage) {
  const records = [];
  const failures = [];
  for (const l of existingLocations(locations)) {
    const r = readUsage(l.dir);
    if (r && r.ok && Array.isArray(r.records)) records.push(...r.records);
    else if (r && r.reason) failures.push(r.reason);
  }
  if (records.length === 0) {
    return { ok: false, reason: failures[0] || noRecordsReason(locations.length) };
  }
  return { ok: true, records };
}

module.exports = { readLocations, resolveSessionLocations, existingLocations, noRecordsReason, encodeProjectDir, MAX_WORKTREES };
