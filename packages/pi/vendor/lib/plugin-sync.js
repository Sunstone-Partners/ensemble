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
 * and does it. Every git call is an argument vector, never a shell string.
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const STATE_FILE = 'ensemble-plugin-sync.json';
const SHA = /^[0-9a-f]{40}$/;
const RELOAD_PLUGINS = '/reload-plugins';
const RELOAD_SKILLS = '/reload-skills';

/** Packages that are not Claude Code plugins even though they sit beside the ones that are. */
const NOT_A_CLAUDE_PLUGIN = new Set(['codex', 'opencode', 'pi', 'pi-extension', 'skills', 'agent-core']);
/** Plugin directories whose files the running session loads at start or on `/reload-plugins`. */
const RELOADED_DIRS = ['agents', 'commands', 'hooks', 'output-styles', '.claude-plugin'];

function git(root, args, { allowFailure = false } = {}) {
  try {
    return execFileSync('git', ['-C', root, ...args], {
      encoding: 'utf8',
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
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

function writeState(root, sha) {
  fs.writeFileSync(statePath(root), `${JSON.stringify({ sha, at: new Date().toISOString() })}\n`);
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

function skillName(root, rev, file) {
  const text = git(root, ['show', `${rev}:${file}`], { allowFailure: true });
  if (text === null) return null;
  const front = /^---\n([\s\S]*?)\n---/.exec(text);
  const name = front && /^name:\s*(.+)$/m.exec(front[1]);
  return name ? name[1].trim() : null;
}

function isClaudePlugin(root, pkg) {
  return !NOT_A_CLAUDE_PLUGIN.has(pkg) && fs.existsSync(path.join(root, 'packages', pkg, '.claude-plugin', 'plugin.json'));
}

/**
 * Sort changed paths into categories and the actions they call for.
 * @returns {{categories: Object<string, number>, actions: string[], restartClaude: boolean,
 *   restartCodex: boolean, installDependencies: boolean, reasons: string[]}}
 */
function classify(root, base, current, entries) {
  const categories = {};
  const actions = new Set();
  const reasons = [];
  let restartClaude = false;
  let restartCodex = false;
  let installDependencies = false;
  const count = (kind) => {
    categories[kind] = (categories[kind] || 0) + 1;
  };

  for (const e of entries) {
    const file = e.path;
    const m = /^packages\/([^/]+)\/(.+)$/.exec(file);
    if (/(^|\/)package(-lock)?\.json$/.test(file) && !/\/(skills|agents|commands|hooks)\//.test(file) && !file.includes('node_modules')) {
      installDependencies = true;
      count('dependencies');
    }
    if (!m) {
      count('other');
      continue;
    }
    const [, pkg, rest] = m;
    if (pkg === 'codex') {
      restartCodex = true;
      count('codex');
      continue;
    }
    if (!isClaudePlugin(root, pkg)) {
      count('other');
      continue;
    }
    const skill = /^skills\/([^/]+)\/SKILL\.md$/.exec(rest);
    if (skill) {
      count('skills');
      actions.add(RELOAD_PLUGINS);
      if (e.status === 'A' || e.status === 'D' || e.status === 'R') {
        actions.add(RELOAD_SKILLS);
        if (e.status === 'R') {
          restartClaude = true;
          reasons.push(`skill ${skill[1]} was renamed`);
        }
      } else if (e.status === 'M') {
        const before = skillName(root, base, file);
        const after = skillName(root, current, file);
        if (before && after && before !== after) {
          restartClaude = true;
          reasons.push(`skill ${skill[1]} changed its name from ${before} to ${after}`);
        }
      }
      continue;
    }
    const dir = RELOADED_DIRS.find((d) => rest === d || rest.startsWith(`${d}/`));
    if (dir) {
      count(dir === '.claude-plugin' ? 'manifest' : dir);
      actions.add(RELOAD_PLUGINS);
      continue;
    }
    // lib/, bin/, scripts/, tests/, skill reference files: read when used, nothing to reload.
    count('code');
  }
  return { categories, actions: [...actions], restartClaude, restartCodex, installDependencies, reasons };
}

/**
 * @param {object} options
 * @param {string} options.root the checkout
 * @param {string} [options.remote]
 * @param {string} [options.branch]
 * @param {boolean} [options.check] report only: fetch, never move the checkout, never record
 * @returns {object} the report (see the verb's output schema)
 */
function syncPlugin({ root, remote = 'origin', branch = 'dev', check = false }) {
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
  const head = git(root, ['rev-parse', 'HEAD']);
  report.current = head;
  report.previous = readState(root);

  try {
    git(root, ['fetch', '--quiet', remote, branch]);
  } catch (err) {
    return done('FETCH_FAILED', err.message);
  }
  const target = git(root, ['rev-parse', 'FETCH_HEAD']);
  report.target = target;

  if (head !== target) {
    if (check) {
      report.status = 'BEHIND';
      report.note = `The checkout is behind ${remote}/${branch}; nothing was moved (check mode).`;
      return report;
    }
    if (git(root, ['status', '--porcelain', '--untracked-files=no'])) {
      return done('DIRTY', 'The checkout has uncommitted tracked changes, so it was not moved.');
    }
    if (git(root, ['merge-base', '--is-ancestor', head, target], { allowFailure: true }) === null) {
      return done('DIVERGED', `HEAD is not an ancestor of ${remote}/${branch}; it was not moved.`);
    }
    try {
      git(root, ['merge', '--ff-only', '--quiet', target]);
    } catch (err) {
      return done('MERGE_FAILED', err.message);
    }
    report.current = git(root, ['rev-parse', 'HEAD']);
  }

  const base = report.previous && git(root, ['cat-file', '-e', `${report.previous}^{commit}`], { allowFailure: true }) !== null
    ? report.previous
    : null;
  if (!base) {
    if (!check) writeState(root, report.current);
    return done('BASELINE', 'No earlier sync is recorded for this checkout; recorded the current commit as the baseline.');
  }
  if (base === report.current) return done('UNCHANGED', 'Nothing changed since the last sync.');

  const entries = parseNameStatus(git(root, ['diff', '-z', '--name-status', '-M', base, report.current]));
  Object.assign(report, classify(root, base, report.current, entries));
  report.changed = true;
  report.files = entries.length;
  if (!check) writeState(root, report.current);
  return done('SYNCED', `Moved from ${base.slice(0, 8)} to ${report.current.slice(0, 8)}; ${entries.length} file(s) changed.`);
}

module.exports = { classify, parseNameStatus, syncPlugin, STATE_FILE };
