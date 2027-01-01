'use strict';

/**
 * `ensemble plugin sync`: keep a checkout that a Claude Code local marketplace (or a linked Codex
 * install) reads in place on the latest upstream branch, and say what the running sessions must do
 * about what changed.
 *
 * The checkout is the project root. The command fetches `<remote> <branch>`, fast-forwards the
 * checkout when it can, diffs the commit it recorded last time against the new HEAD, and sorts the
 * changed paths into the actions a session needs. It never sends anything to a session: a person
 * types the slash command, and an orchestrator (the OpenRig operator, a cron job) reads `actions`
 * and does it. Every git call is an argument vector, never a shell string, and the remote and
 * branch are validated before they reach git.
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const STATE_FILE = 'ensemble-plugin-sync.json';
const SHA = /^[0-9a-f]{40}$/;
const RELOAD_PLUGINS = '/reload-plugins';
const RELOAD_SKILLS = '/reload-skills';

/** Statuses a caller must treat as a failure (the verb turns them into REFUSED or UNAVAILABLE). */
const REFUSED_STATUSES = ['DIRTY', 'DIVERGED', 'INVALID_REF', 'INVALID_USAGE', 'MERGE_FAILED', 'NOT_A_CHECKOUT'];
const UNAVAILABLE_STATUSES = ['FETCH_FAILED'];

/** Packages that are not Claude Code plugins even though they sit beside the ones that are. */
const NOT_A_CLAUDE_PLUGIN = new Set(['codex', 'opencode', 'pi', 'pi-extension', 'skills', 'agent-core']);
/** Plugin directories whose files the running session loads at start or on `/reload-plugins`. */
const RELOADED_DIRS = ['agents', 'commands', 'hooks', 'output-styles', '.claude-plugin'];
/** Plugin-root files that do the same. */
const RELOADED_FILES = new Set(['.mcp.json', '.lsp.json']);
const DEPENDENCY_FIELDS = ['dependencies', 'peerDependencies', 'optionalDependencies'];

/** The caller's environment minus the variables that would retarget git at another repository (a hook sets them). */
function gitEnv() {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY']) delete env[key];
  return env;
}

/** A stalled remote must end as FETCH_FAILED, not hang the caller. */
const GIT_TIMEOUT_MS = 120000;

function git(root, args, { allowFailure = false } = {}) {
  try {
    return execFileSync('git', ['-C', root, ...args], {
      timeout: GIT_TIMEOUT_MS,
      encoding: 'utf8',
      env: gitEnv(),
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch (err) {
    if (allowFailure) return null;
    const detail = (err.stderr || err.message || '').toString().trim().split('\n')[0];
    const e = new Error(`git ${args[0]} failed: ${detail}`);
    e.git = true;
    throw e;
  }
}

function statePath(root) {
  return path.join(git(root, ['rev-parse', '--absolute-git-dir']), STATE_FILE);
}

function readState(root) {
  try {
    const parsed = JSON.parse(fs.readFileSync(statePath(root), 'utf8'));
    return parsed && SHA.test(parsed.sha || '') ? parsed.sha : null;
  } catch (_) {
    return null;
  }
}

/** Written to a temp file and renamed, so a crash or a second run never leaves a truncated record. */
function writeState(root, sha) {
  const file = statePath(root);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify({ sha, at: new Date().toISOString() })}\n`);
  fs.renameSync(tmp, file);
}

/**
 * A remote must be one the checkout already names, and a branch must be a valid branch name that
 * does not start with `-`, so neither can reach git as an option (`--upload-pack=...`).
 * @returns {string|null} the reason a value is refused, or null when both are fine
 */
function refRefusal(root, remote, branch) {
  if (typeof remote !== 'string' || !/^[A-Za-z0-9._][A-Za-z0-9._-]*$/.test(remote)) {
    return `The remote '${remote}' is not a plain remote name.`;
  }
  const known = (git(root, ['remote'], { allowFailure: true }) || '').split('\n').filter(Boolean);
  if (!known.includes(remote)) return `The checkout has no remote named '${remote}'.`;
  if (typeof branch !== 'string' || branch.startsWith('-') || branch.length === 0) {
    return `The branch '${branch}' is not a valid branch name.`;
  }
  // `check-ref-format --branch` expands `@{-1}` to the previous branch; a branch name here is literal.
  if (branch.includes('@{') || git(root, ['check-ref-format', '--branch', branch], { allowFailure: true }) === null) {
    return `The branch '${branch}' is not a valid branch name.`;
  }
  return null;
}

/** Parse `git diff -z --name-status` output into `{status, path, from}` entries. */
function parseNameStatus(raw) {
  const tokens = raw.split('\0');
  const entries = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const status = tokens[i];
    if (!status) continue;
    const kind = status[0];
    if (kind === 'R' || kind === 'C') {
      entries.push({ status: kind, from: tokens[i + 1], path: tokens[i + 2] });
      i += 2;
    } else {
      entries.push({ status: kind, from: null, path: tokens[i + 1] });
      i += 1;
    }
  }
  return entries;
}

/** The `name:` of a skill at a revision; tolerates CRLF line endings and a quoted value. */
function skillName(root, rev, file) {
  const text = git(root, ['show', `${rev}:${file}`], { allowFailure: true });
  if (text === null) return null;
  // Read line by line: the text comes from the remote and a regex over a long run of blanks backtracks quadratically.
  const lines = text.split('\n').map((line) => line.replace(/\r$/, ''));
  if (lines[0] !== '---') return null;
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i].startsWith('---')) return null;
    if (lines[i].startsWith('name:')) {
      const value = lines[i].slice('name:'.length).trim().replace(/^(["'])(.*)\1$/, '$2').trim();
      return value || null;
    }
  }
  return null;
}

function dependenciesAt(root, rev, file) {
  const text = git(root, ['show', `${rev}:${file}`], { allowFailure: true });
  if (text === null) return null;
  try {
    const pkg = JSON.parse(text);
    return JSON.stringify(DEPENDENCY_FIELDS.map((f) => pkg[f] || null));
  } catch (_) {
    return text; // unreadable: compare the raw text, so any edit counts
  }
}

/**
 * A package is a Claude Code plugin when its manifest exists in the checkout, existed at the commit
 * the sync started from (a package the sync has just deleted) or exists at the commit the diff ends
 * at (a package a check-mode run has not yet moved the checkout to).
 */
function makePluginTest(top, base, end) {
  const cache = new Map();
  return (pkg) => {
    if (NOT_A_CLAUDE_PLUGIN.has(pkg)) return false;
    if (!cache.has(pkg)) {
      const rel = `packages/${pkg}/.claude-plugin/plugin.json`;
      cache.set(pkg, fs.existsSync(path.join(top, rel))
        || [base, end].some((rev) => git(top, ['cat-file', '-e', `${rev}:${rel}`], { allowFailure: true }) !== null));
    }
    return cache.get(pkg);
  };
}

/**
 * Sort changed paths into categories and the actions they call for.
 * @returns {{categories: Object<string, number>, actions: string[], restartClaude: boolean,
 *   restartCodex: boolean, installDependencies: boolean, reasons: string[]}}
 */
function classify(top, base, current, entries) {
  const categories = {};
  const actions = new Set();
  const reasons = [];
  let restartClaude = false;
  let restartCodex = false;
  let installDependencies = false;
  const isPlugin = makePluginTest(top, base, current);
  // The old side of a rename is visited for its actions only: one entry is one file in the totals.
  let counting = true;
  const count = (kind) => {
    if (counting) categories[kind] = (categories[kind] || 0) + 1;
  };
  const skillsRemoved = new Set();
  const skillsAdded = new Set();

  /** One path on one side of a change. `status` is the change as seen from that path. */
  const visit = (file, status) => {
    // package.json / lockfiles: only a dependency edit or a lockfile change needs an install.
    // Codex reads everything under packages/codex at session start, its manifest included.
    if (/^packages\/codex\//.test(file)) {
      restartCodex = true;
      count('codex');
      return;
    }
    const manifest = /^(?:packages\/[^/]+\/)?(package\.json|package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml)$/.exec(file);
    if (manifest) {
      count('dependencies');
      if (manifest[1] !== 'package.json' || status === 'A' || status === 'D') installDependencies = true;
      else if (dependenciesAt(top, base, file) !== dependenciesAt(top, current, file)) installDependencies = true;
      return;
    }
    if (/^\.claude-plugin\//.test(file)) {
      count('manifest');
      actions.add(RELOAD_PLUGINS);
      return;
    }
    const m = /^packages\/([^/]+)\/(.+)$/.exec(file);
    if (!m) {
      count('other');
      return;
    }
    const [, pkg, rest] = m;
    if (!isPlugin(pkg)) {
      count('other');
      return;
    }
    const skill = /^skills\/([^/]+)\/SKILL\.md$/.exec(rest);
    if (skill) {
      count('skills');
      actions.add(RELOAD_PLUGINS);
      if (status === 'A' || status === 'D' || status === 'R') actions.add(RELOAD_SKILLS);
      if (counting && status === 'A') skillsAdded.add(pkg);
      if (counting && status === 'D') skillsRemoved.add(pkg);
      if (status === 'R') {
        restartClaude = true;
        reasons.push(`skill ${skill[1]} was renamed`);
      } else if (status === 'M') {
        const before = skillName(top, base, file);
        const after = skillName(top, current, file);
        if (before && after && before !== after) {
          restartClaude = true;
          reasons.push(`skill ${skill[1]} changed its name from ${before} to ${after}`);
        }
      }
      return;
    }
    const dir = RELOADED_DIRS.find((d) => rest === d || rest.startsWith(`${d}/`));
    if (dir || RELOADED_FILES.has(rest)) {
      count(dir === '.claude-plugin' ? 'manifest' : dir || 'mcp');
      actions.add(RELOAD_PLUGINS);
      return;
    }
    // lib/, bin/, scripts/, tests/, skill reference files: read when used, nothing to reload.
    count('code');
  };

  for (const e of entries) {
    visit(e.path, e.status);
    // A rename also removes the old path, which can sit in another package or category.
    if (e.status === 'R' && e.from && e.from !== e.path) {
      counting = false;
      visit(e.from, 'D');
      counting = true;
    }
  }
  // git reports a moved skill whose SKILL.md was also rewritten as a delete plus an add, not a rename;
  // a package that lost one skill and gained another may have renamed it, so be safe and restart.
  for (const pkg of skillsRemoved) {
    if (skillsAdded.has(pkg)) {
      restartClaude = true;
      reasons.push(`a skill in ${pkg} was removed and another added, which may be a rename`);
    }
  }
  return { categories, actions: [...actions], restartClaude, restartCodex, installDependencies, reasons };
}

/**
 * @param {object} options
 * @param {string} options.root the checkout (any directory inside it)
 * @param {string} [options.remote]
 * @param {string} [options.branch]
 * @param {boolean} [options.check] report only: fetch, never move the checkout, never record
 * @param {boolean} [options.hold] move and report, but do not record the new commit; the caller
 *   records it with `ack` once it has acted on the report, so a crash in between loses nothing
 * @param {boolean} [options.ack] record the checkout's current commit as synced; fetches and moves nothing
 * @returns {object} the report (see the verb's output schema)
 */
function syncPlugin({ root, remote = 'origin', branch = 'dev', check = false, hold = false, ack = false }) {
  const report = {
    status: 'UNCHANGED',
    previous: null,
    current: null,
    target: null,
    changed: false,
    files: 0,
    categories: {},
    actions: [],
    restartClaude: false,
    restartCodex: false,
    installDependencies: false,
    reasons: [],
    note: '',
  };
  const done = (status, note) => Object.assign(report, { status, note });

  if (git(root, ['rev-parse', '--is-inside-work-tree'], { allowFailure: true }) !== 'true') {
    return done('NOT_A_CHECKOUT', `${root} is not a git work tree.`);
  }
  if (ack) {
    if (check || hold) return done('INVALID_USAGE', '--ack cannot be combined with --check or --hold.');
    const at = git(root, ['rev-parse', 'HEAD']);
    report.previous = readState(root);
    report.current = at;
    writeState(root, at);
    return done('ACKED', `Recorded ${at.slice(0, 8)} as synced.`);
  }
  const refusal = refRefusal(root, remote, branch);
  if (refusal) return done('INVALID_REF', refusal);

  const top = git(root, ['rev-parse', '--show-toplevel']);
  const head = git(root, ['rev-parse', 'HEAD']);
  const recorded = readState(root);
  report.current = head;
  report.previous = recorded;

  try {
    git(root, ['fetch', '--quiet', '--', remote, branch]);
  } catch (err) {
    return done('FETCH_FAILED', err.message);
  }
  const target = git(root, ['rev-parse', 'FETCH_HEAD']);
  report.target = target;

  // What a real sync would do with HEAD: nothing, move forward, or refuse.
  let move = 'none';
  if (head !== target) {
    if (git(root, ['merge-base', '--is-ancestor', head, target], { allowFailure: true }) !== null) move = 'forward';
    else if (git(root, ['merge-base', '--is-ancestor', target, head], { allowFailure: true }) !== null) move = 'ahead';
    else return done('DIVERGED', `HEAD and ${remote}/${branch} have both moved on; the checkout was not moved.`);
  }
  if (move === 'forward' && git(root, ['status', '--porcelain', '--untracked-files=no'])) {
    return done('DIRTY', 'The checkout has uncommitted tracked changes, so it was not moved.');
  }
  const recordedUsable = Boolean(recorded) && git(top, ['cat-file', '-e', `${recorded}^{commit}`], { allowFailure: true }) !== null;
  // Holding the first move of a checkout with no usable record: keep the commit it started at as the
  // base, so every run until the ack reports the same change instead of calling it a baseline.
  if (move === 'forward' && !check && hold && !recordedUsable) writeState(root, head);
  if (move === 'forward' && !check) {
    try {
      git(root, ['merge', '--ff-only', '--quiet', target]);
    } catch (err) {
      return done('MERGE_FAILED', err.message);
    }
    report.current = git(root, ['rev-parse', 'HEAD']);
  }

  // The commit the diff ends at: the target in check mode (the move has not happened), HEAD otherwise.
  const pending = check && move === 'forward';
  const end = pending ? target : report.current;
  // With nothing recorded, the commit the sync started from is the base, so a first move is reported too.
  const base = recordedUsable ? recorded : head !== end ? head : null;

  if (!base) {
    if (!check && !hold) writeState(root, end);
    if (check || hold) {
      return done('BASELINE', `No earlier sync is recorded for this checkout; nothing was recorded (${check ? 'check mode' : '--hold'}).`);
    }
    return done('BASELINE', 'No earlier sync is recorded for this checkout; recorded the current commit as the baseline.');
  }
  if (base === end) {
    return done('UNCHANGED', 'Nothing changed since the last sync.');
  }

  const entries = parseNameStatus(git(top, ['diff', '-z', '--name-status', '-M', base, end]));
  Object.assign(report, classify(top, base, end, entries));
  report.changed = true;
  report.files = entries.length;
  if (!check && !hold) writeState(root, end);
  if (pending) {
    return done('BEHIND', `${remote}/${branch} is ahead of the checkout; nothing was moved or recorded (check mode). The actions are what a sync would ask for.`);
  }
  if (check) {
    return done('PENDING', `The checkout is at ${end.slice(0, 8)} but the last recorded sync is ${base.slice(0, 8)}; nothing was recorded (check mode).`);
  }
  const how = move === 'forward' ? 'Moved' : 'Reported';
  return done('SYNCED', `${how} ${base.slice(0, 8)} to ${end.slice(0, 8)}; ${entries.length} file(s) changed.`);
}

module.exports = { REFUSED_STATUSES, UNAVAILABLE_STATUSES, classify, parseNameStatus, syncPlugin, STATE_FILE };
