#!/usr/bin/env node
'use strict';

/**
 * pr:overlap - show which open pull requests into `dev` change the same files as the
 * current branch, so a likely version or bundle collision is visible before merge.
 *
 * Informational only: exits 0 whatever the result, including when `gh` is missing or
 * unauthenticated, so it never blocks a contributor. Reads open PRs with
 * `gh pr list --json number,title,files,headRefName`; file paths come from that output and git,
 * never from free text. Note: gh caps the files it returns per PR, so very large PRs may be truncated.
 */

const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const BASE = 'dev';

/** Next step per overlap class. */
const NEXT_STEP = {
  version:
    'Do not bump this file in your PR; versions are computed once at release time (npm run release:prep). Drop your edit, or rebase after the other PR merges.',
  marketplace:
    'Do not bump marketplace versions in your PR; release:prep owns them. Drop your edit, or rebase after the other PR merges.',
  bundle:
    'Do not rebuild the bundle in two PRs. Let one PR merge first, then rebase and rebuild (build agent-core first, then npm run build in packages/lifecycle-claude). Under the default bundle policy a PR into dev still commits the rebuilt bundle; release:prep rebuilds it once at release time.',
  mirror:
    'Generated output: resolve by rebasing and re-running the generator (npm run generate:pi / generate:codex / generate:opencode), never by hand-merging.',
  content:
    'Both PRs edit this file: coordinate with the other author, merge one first, then rebase.',
};
const CLASS_ORDER = ['version', 'marketplace', 'bundle', 'mirror', 'content'];

function classify(file) {
  if (/(^|\/)marketplace\.json$/.test(file)) return 'marketplace';
  if (file === 'package.json' || file === 'package-lock.json' || /^packages\/[^/]+\/(package\.json|\.claude-plugin\/plugin\.json)$/.test(file)) return 'version';
  if (/^packages\/lifecycle-claude\/bundle\//.test(file)) return 'bundle';
  if (/^packages\/(pi|codex|opencode)\//.test(file)) return 'mirror';
  return 'content';
}

const pathOf = (f) => (typeof f === 'string' ? f : f && f.path);

/** Open PRs (other than the current branch's own) sharing files with `mine`. */
function findOverlaps(mine, prs, currentBranch) {
  const set = new Set(mine);
  const out = [];
  for (const p of prs) {
    if (currentBranch && p.headRefName === currentBranch) continue;
    const files = (p.files || [])
      .map(pathOf)
      .filter((f) => f && set.has(f))
      .sort()
      .map((f) => ({ path: f, class: classify(f) }));
    if (files.length) out.push({ number: p.number, title: p.title, files });
  }
  return out;
}

function formatReport(overlaps, branch) {
  if (!overlaps.length) return `No overlap: no open PR into ${BASE} changes the same files as ${branch || 'this branch'}.`;
  const lines = [`Overlap: ${overlaps.length} open PR(s) into ${BASE} change the same files as ${branch || 'this branch'}.`];
  const classes = new Set();
  for (const o of overlaps) {
    lines.push('', `PR #${o.number}: ${o.title}`);
    for (const f of o.files) {
      lines.push(`  - ${f.path} [${f.class}]`);
      classes.add(f.class);
    }
  }
  lines.push('');
  for (const c of CLASS_ORDER.filter((k) => classes.has(k))) lines.push(`Next step (${c}): ${NEXT_STEP[c]}`);
  return lines.join('\n');
}

// maxBuffer: a listing of 200 PRs with their file lists can pass Node's 1 MiB default, which would surface as a
// misleading "gh failed" message and skip the check.
const defaultExec = (cmd, args) =>
  execFileSync(cmd, args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 });

/** Returns the exit code, always 0. */
function run({ exec = defaultExec, log = console.log } = {}) {
  let prs;
  try {
    prs = JSON.parse(
      exec('gh', ['pr', 'list', '--base', BASE, '--state', 'open', '--limit', '200', '--json', 'number,title,files,headRefName']),
    );
  } catch (err) {
    const why = err && err.code === 'ENOENT' ? 'gh is not installed' : 'gh failed (is it authenticated? try: gh auth login)';
    log(`Cannot check for overlapping PRs: ${why}. Nothing was checked; this does not block your PR.`);
    return 0;
  }

  let branch;
  let mine;
  try {
    branch = exec('git', ['rev-parse', '--abbrev-ref', 'HEAD']).trim();
    mine = exec('git', ['-c', 'core.quotePath=false', 'diff', '--name-only', '--no-renames', `origin/${BASE}...HEAD`]).split('\n').filter(Boolean);
  } catch {
    log(`Cannot check for overlapping PRs: git could not diff against origin/${BASE} (try: git fetch origin ${BASE}). This does not block your PR.`);
    return 0;
  }
  log(formatReport(findOverlaps(mine, prs, branch), branch));
  return 0;
}

if (require.main === module) {
  try {
    process.exitCode = run();
  } catch (err) {
    console.log(`Cannot check for overlapping PRs: ${err.message}. This does not block your PR.`);
    process.exitCode = 0;
  }
}

module.exports = { classify, findOverlaps, formatReport, run, NEXT_STEP };
