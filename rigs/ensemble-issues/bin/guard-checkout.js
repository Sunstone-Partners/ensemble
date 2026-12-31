'use strict';
/**
 * The guard scripts (trust-check, pr-handles-issue, push-fix-branch) run from the seat's own working tree, so they are
 * only worth trusting while they are the reviewed code. This file decides that, against ONE anchor the seat cannot move:
 * the tip of `dev` on the remote, which the check fetches itself into a private ref (`refs/ensemble-issues/trusted-dev`)
 * every time it runs. It never reads `origin/dev` or any other name in the seat's repository. Review of PR #800 head
 * 7500ab79 (round 4) showed why: the permissions allowed `git fetch`, `git checkout` and `git branch`, with which a seat
 * can rewrite `refs/remotes/origin/dev`, create a local branch called `origin/dev` that `git rev-parse origin/dev`
 * prefers, or make a branch called `dev` out of any commit, and `git status` says nothing about a committed change.
 *
 * What it checks:
 *   - assertGuardCheckout(): every file under rigs/ensemble-issues on DISK is byte-identical to the one in the trusted
 *     tree (same set of paths, same blob ids, no symlink, no extra, untracked or ignored file). Content, not git state:
 *     a committed change, an uncommitted one and a staged one all differ the same way. With `requireDev`, HEAD is also
 *     the branch `refs/heads/dev`.
 *   - assertPushable(branch): the disk check above, and the branch's own changes (its tip against the merge base with the
 *     trusted `dev`) touch none of PROTECTED: the guards and the seat's own rules, CI workflows, hooks, MCP and package
 *     manager configuration. It returns the commit id that was checked, and the push uses that id.
 *
 * What it cannot do: the code that checks is itself on disk, and the seat runs code it wrote. The fragment allows
 * `run-jest.js scripts/*`, `npm test` and `npm run generate*`, and Edit and Write are open outside the protected paths, so a
 * seat can write a test file that rewrites this file (or runs `git push` as a child process, around push-fix-branch.js and
 * every Bash rule), run it, and then pass every check here: reproduced in a scratch clone (PR #800, round 4). No comparison
 * inside a file the seat can overwrite stops that. What this check does stop is a mistake, stale state, a seat that moves a
 * ref or a branch, a change to a protected path that reaches the pushed branch, and the git forms the fragment still allows.
 * What bounds the rest is outside this repository and is the operator's decision: see "What this rig cannot enforce" in
 * docs/rigs/ensemble-issues.md.
 *
 * The repository checked is the one this file is in, never the working directory's: git runs with `-C <repository>`, with
 * `--no-replace-objects`, and without any GIT_* variable that names a repository, an index, a work tree or configuration
 * (GIT_DIR, GIT_CONFIG_COUNT and the like would point every call below at another repository, whose `dev` could be made
 * to match an altered checkout). Any git or filesystem failure throws: it fails closed.
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const DIR = 'rigs/ensemble-issues';
const REMOTE = 'origin';
const TRUSTED_BRANCH = 'dev';
const TRUSTED_REF = 'refs/ensemble-issues/trusted-dev';

/**
 * Paths a fix branch must never change, because a change there changes what runs with the repository's credentials or
 * what keeps the seat inside its rules. `dirs` match the directory and everything under it, `files` the exact path,
 * both case-insensitively (a case-folding file system maps `.GitHub/` onto `.github/`). The permissions fragment denies
 * Edit and Write on the same list, and a test keeps the two in step. `package.json`, `jest.config.js`, `scripts/` and the
 * tests are NOT here: a fix needs them (every changed package needs a version bump), and CI runs them on the branch.
 */
const PROTECTED = {
  dirs: ['rigs/ensemble-issues', '.github', '.claude', '.husky', '.githooks'],
  files: ['.mcp.json', '.npmrc', '.gitmodules', '.gitattributes', '.gitleaks.toml', '.reviewdog.yml', '.ensemble/local-ci.yaml'],
};

/** True when `file` (a repository-relative path as git prints it) is, or is under, a protected path. */
function isProtected(file) {
  const p = String(file).replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '').toLowerCase();
  return PROTECTED.dirs.some((d) => p === d || p.startsWith(`${d}/`)) || PROTECTED.files.includes(p);
}

// the GIT_* variables that only say how to reach a remote are kept; every other one is dropped
const KEEP = new Set(['GIT_ASKPASS', 'GIT_SSH', 'GIT_SSH_COMMAND', 'GIT_TERMINAL_PROMPT']);
const gitEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_') || KEEP.has(k)));

const git = (args, input) => execFileSync('git', ['--no-replace-objects', '-C', ROOT, ...args], {
  encoding: 'utf8', input, maxBuffer: 64 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'], env: gitEnv(),
});

/** Fetches the remote `dev` into the private ref and returns its commit id. */
function trustedCommit() {
  git(['fetch', '--quiet', '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head', REMOTE, `+refs/heads/${TRUSTED_BRANCH}:${TRUSTED_REF}`]);
  return git(['rev-parse', '--verify', '--quiet', `${TRUSTED_REF}^{commit}`]).trim();
}

/** Map of path (relative to the repository) to blob id for DIR in a commit. */
function trustedFiles(commit) {
  const out = git(['ls-tree', '-r', '-z', '--full-tree', commit, '--', DIR]);
  const files = new Map();
  for (const entry of out.split('\0').filter(Boolean)) {
    const tab = entry.indexOf('\t');
    const [mode, type, oid] = entry.slice(0, tab).split(' ');
    if (type !== 'blob' || mode === '120000') throw new Error(`${entry.slice(tab + 1)} is not a plain file in the trusted tree`);
    files.set(entry.slice(tab + 1), oid);
  }
  if (files.size === 0) throw new Error(`the trusted tree has no ${DIR}`);
  return files;
}

/** Every file under DIR on disk, ignored and untracked ones included; a symlink or anything not a plain file throws. */
function diskFiles() {
  const found = [];
  const walk = (rel) => {
    for (const entry of fs.readdirSync(path.join(ROOT, rel), { withFileTypes: true })) {
      const child = `${rel}/${entry.name}`;
      if (/[\n\0]/.test(entry.name)) throw new Error(`${child} has a line break in its name`);
      if (entry.isDirectory()) walk(child);
      else if (entry.isFile()) found.push(child);
      else throw new Error(`${child} is not a plain file (a symlink or a special file)`);
    }
  };
  walk(DIR);
  return found.sort();
}

/** Throws unless the code under DIR on disk is exactly the code in the trusted tree. */
function assertSameAsTrusted(commit) {
  const trusted = trustedFiles(commit);
  const onDisk = diskFiles();
  const oids = onDisk.length ? git(['hash-object', '--no-filters', '--stdin-paths'], `${onDisk.map((f) => path.join(ROOT, f)).join('\n')}\n`).trim().split('\n') : [];
  const actual = new Map(onDisk.map((f, i) => [f, oids[i]]));
  const differs = [];
  for (const [f, oid] of trusted) if (actual.get(f) !== oid) differs.push(f);
  for (const f of actual.keys()) if (!trusted.has(f)) differs.push(f);
  if (differs.length) {
    const shown = differs.slice(0, 5).join(', ') + (differs.length > 5 ? `, and ${differs.length - 5} more` : '');
    throw new Error(`${DIR} is not the code on ${REMOTE}/${TRUSTED_BRANCH} (${shown}); the guard scripts do not run from a modified or out-of-date checkout, so report it instead of working around it`);
  }
}

/**
 * Throws, with an instruction the seat can follow, unless the guard code on disk is the code on the remote `dev` (and,
 * with `requireDev`, the checkout is on the branch `dev`). Returns the trusted commit id.
 */
function assertGuardCheckout({ requireDev = false } = {}) {
  const commit = trustedCommit();
  assertSameAsTrusted(commit);
  if (requireDev) {
    let head;
    try {
      head = git(['symbolic-ref', '--quiet', 'HEAD']).trim();
    } catch {
      head = 'a detached HEAD';
    }
    if (head !== `refs/heads/${TRUSTED_BRANCH}`) {
      throw new Error(`the checkout is on ${head.replace(/^refs\/heads\//, '')}, not ${TRUSTED_BRANCH}; run \`git checkout ${TRUSTED_BRANCH}\` and poll from there`);
    }
  }
  return commit;
}

/**
 * For push-fix-branch.js. Throws unless the guard code is the trusted code and the branch changes no protected path;
 * returns the commit id of the branch that was checked, which is the one to push.
 */
function assertPushable(branch) {
  const trusted = assertGuardCheckout();
  const tip = git(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`]).trim();
  let base;
  try {
    base = git(['merge-base', trusted, tip]).trim();
  } catch {
    throw new Error(`${branch} shares no history with ${REMOTE}/${TRUSTED_BRANCH}`);
  }
  const names = git(['diff-tree', '-r', '--name-only', '-z', '--no-renames', '--no-ext-diff', base, tip]).split('\0').filter(Boolean);
  const touched = names.filter(isProtected);
  if (touched.length) {
    const shown = touched.slice(0, 5).join(', ') + (touched.length > 5 ? `, and ${touched.length - 5} more` : '');
    throw new Error(`${branch} changes a protected path (${shown}); a fix never changes these, so unstage and drop the change before the push`);
  }
  return tip;
}

module.exports = { assertGuardCheckout, assertPushable, isProtected, gitEnv, PROTECTED, ROOT, DIR, TRUSTED_REF };
