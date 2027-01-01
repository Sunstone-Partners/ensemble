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
 * The anchor is only an anchor if `origin` is the real repository. Review of PR #800 head 411555b9 (round 6, finding 5): a
 * checkout whose `origin` is a fork, or a local bare repository, supplies its own `dev` with a matching, altered
 * rigs/ensemble-issues tree, and every check here then accepts it. So before anything is fetched, assertExpectedRemote()
 * requires that every URL `origin` fetches from and pushes to is exactly Sunstone-Partners/ensemble on github.com (https,
 * or ssh as git@github.com), read with `git config` and `git remote get-url --all` so an `insteadOf` rewrite is seen. The
 * expected repository is a constant in this file: not an argument, not an environment variable, not configuration.
 *
 * A fix branch may be older than `dev`. assertPushable() therefore compares the guard code on disk with the code at the
 * commit the branch was cut from (its merge base with the trusted `dev`, which is reviewed code on `dev`'s own history), not with
 * the tip of `dev`: a later change to the guards on `dev` no longer makes every push from an older branch fail (round 6, finding 2).
 * A branch that changes a guard file is still refused, because its changes since that base must touch no protected path.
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
// The one repository `origin` may be. A constant on purpose: nothing the seat can set (argv, environment, git config) changes it.
const EXPECTED_REPO = 'Sunstone-Partners/ensemble';
// Tests copy this file into a scratch repository whose `origin` is a local path and set this to false in the COPY. The
// copy is then compared with that scratch repository's own `dev`, so nothing here lets the real file skip the check.
const CHECK_REMOTE_URL = true;

/**
 * Paths a fix branch must never change, because a change there changes what runs with the repository's credentials or
 * what keeps the seat inside its rules. `dirs` match the directory and everything under it, `files` the exact path,
 * both case-insensitively (a case-folding file system maps `.GitHub/` onto `.github/`). The permissions fragment denies
 * Edit and Write on the same list, and a test keeps the two in step. `package.json`, `jest.config.js`, `scripts/` and the
 * tests are NOT here: a fix needs them (every changed package needs a version bump), and CI runs them on the branch.
 */
const PROTECTED = {
  dirs: ['rigs/ensemble-issues', '.github', '.claude', '.husky', '.githooks', '.ensemble'],
  files: ['.mcp.json', '.npmrc', '.gitmodules', '.gitattributes', '.gitleaks.toml', '.reviewdog.yml'],
};

/**
 * Spellings a case-folding file system maps onto a protected path that no rule of the generic shapes below produces:
 * `.GitHub` is how GitHub itself spells the directory. A finite list can never be complete (`.gItHuB` is the same
 * directory), which is why the Edit/Write case rules are a mitigation and not a closed hole (docs/rigs/ensemble-issues.md,
 * "Path case").
 */
const EXTRA_SPELLINGS = { '.github': ['.GitHub'] };

/**
 * Every spelling of a protected deny path (`rigs/ensemble-issues/**`, `.mcp.json`) that the permissions fragment denies,
 * the path itself included: all lower case, ALL UPPER CASE, the first letter capitalised (`.Github/**`), the first letter of
 * every path segment capitalised (`Rigs/Ensemble-issues/**`), the first letter of every word capitalised
 * (`Rigs/Ensemble-Issues/**`) and the EXTRA_SPELLINGS. The fragment's Edit and Write rules and the test that checks them
 * both come from this one function and PROTECTED, so they cannot drift (review of PR #800, round 7, finding 3).
 */
function caseVariants(spec) {
  const glob = spec.endsWith('/**') ? '/**' : '';
  const base = glob ? spec.slice(0, -3) : spec;
  const up1 = (t) => t.replace(/[a-z]/, (c) => c.toUpperCase());
  const out = new Set([
    base.toLowerCase(),
    base.toUpperCase(),
    up1(base),
    base.split('/').map(up1).join('/'),
    base.replace(/[a-z]+/g, (w) => w[0].toUpperCase() + w.slice(1)),
    ...(EXTRA_SPELLINGS[base.toLowerCase()] || []),
    base,
  ]);
  return [...out].map((v) => v + glob);
}

/** Every Edit and Write deny path the fragment carries for the protected list (`.git`, which a tree cannot hold, included), in every case spelling. */
function protectedDenyPaths() {
  const specs = [...PROTECTED.dirs.map((d) => `${d}/**`), ...PROTECTED.files, '.git/**'];
  return [...new Set(specs.flatMap(caseVariants))].sort();
}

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

/** The https and ssh spellings of EXPECTED_REPO; nothing else (no user or token in the URL, no other host, no path, no other name). */
function urlIsExpected(url) {
  const repo = EXPECTED_REPO.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^(?:https://github\\.com/${repo}|git@github\\.com:${repo}|ssh://git@github\\.com/${repo})(?:\\.git)?/?$`).test(String(url));
}

/**
 * Throws unless `origin` fetches from, and pushes to, exactly one URL each, and every one of them is EXPECTED_REPO. Four
 * lists are read: the URLs as configured (`remote.origin.url`, `remote.origin.pushurl`) and the URLs git will use after
 * `url.<base>.insteadOf` and `pushInsteadOf` rewrites (`git remote get-url --all`, with and without `--push`). The
 * configured and the resolved URLs must each be the expected repository, so a rewrite can neither lead away from it nor
 * be what makes a wrong URL look right. (A rewrite from the https spelling to the ssh spelling is the same repository and passes.)
 */
function assertExpectedRemote(root = ROOT) {
  if (!CHECK_REMOTE_URL) return;
  const lines = (args, allowEmpty = false) => {
    let out;
    try {
      out = execFileSync('git', ['--no-replace-objects', '-C', root, ...args], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], env: gitEnv() });
    } catch (err) {
      if (allowEmpty && err.status === 1) return []; // `git config --get-all` exits 1 for "no such key"
      throw new Error(`cannot read the URLs of ${REMOTE}: ${String(err.message).split('\n')[0]}`, { cause: err });
    }
    return out.split('\n').filter(Boolean);
  };
  const configured = lines(['config', '--get-all', `remote.${REMOTE}.url`], true);
  const configuredPush = lines(['config', '--get-all', `remote.${REMOTE}.pushurl`], true);
  const fetchUrls = lines(['remote', 'get-url', '--all', REMOTE]);
  const pushUrls = lines(['remote', 'get-url', '--push', '--all', REMOTE]);
  const all = [...configured, ...configuredPush, ...fetchUrls, ...pushUrls];
  const bad = all.filter((u) => !urlIsExpected(u));
  if (configured.length !== 1 || fetchUrls.length !== 1 || pushUrls.length !== 1 || configuredPush.length > 1 || bad.length) {
    const shown = (bad.length ? bad : all).slice(0, 3).map((u) => JSON.stringify(u.replace(/\/\/[^/@]*@/, '//***@').slice(0, 120))).join(', ');
    throw new Error(`${REMOTE} is not exactly ${EXPECTED_REPO} on github.com (${shown || 'no URL'}); the guard scripts trust the \`dev\` they fetch from it, so they do not run against any other remote: report it instead of working around it`);
  }
}

/** Fetches the remote `dev` into the private ref and returns its commit id. */
function trustedCommit() {
  assertExpectedRemote();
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
function assertSameAsTrusted(commit, what = `the code on ${REMOTE}/${TRUSTED_BRANCH}`, advice = 'the guard scripts do not run from a modified or out-of-date checkout, so report it instead of working around it') {
  const trusted = trustedFiles(commit);
  const onDisk = diskFiles();
  const oids = onDisk.length ? git(['hash-object', '--no-filters', '--stdin-paths'], `${onDisk.map((f) => path.join(ROOT, f)).join('\n')}\n`).trim().split('\n') : [];
  const actual = new Map(onDisk.map((f, i) => [f, oids[i]]));
  const differs = [];
  for (const [f, oid] of trusted) if (actual.get(f) !== oid) differs.push(f);
  for (const f of actual.keys()) if (!trusted.has(f)) differs.push(f);
  if (differs.length) {
    const shown = differs.slice(0, 5).join(', ') + (differs.length > 5 ? `, and ${differs.length - 5} more` : '');
    throw new Error(`${DIR} is not ${what} (${shown}); ${advice}`);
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
 * For push-fix-branch.js. Throws unless the guard code on disk is the code this branch was cut from and the branch changes
 * no protected path; returns the commit id of the branch that was checked, which is the one to push.
 *
 * "Cut from" is the merge base of the branch tip and the trusted `dev`: a commit on `dev`'s own history, so the code in it
 * was reviewed and merged. If `dev` has not touched the guards since, that code is the same as the tip of `dev`'s, which is
 * what an up-to-date branch compared with before. If `dev` HAS changed them since, the branch is stale, not tampered with,
 * and it is allowed. A branch that edits a guard file fails the protected-path test below whatever its base is, and so does a
 * disk copy that was edited (it no longer equals the base's copy), so a stale base cannot launder a modified guard.
 */
function assertPushable(branch) {
  const trusted = trustedCommit();
  const tip = git(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`]).trim();
  let base;
  try {
    base = git(['merge-base', trusted, tip]).trim();
  } catch {
    throw new Error(`${branch} shares no history with ${REMOTE}/${TRUSTED_BRANCH}`);
  }
  assertSameAsTrusted(base, `the code ${branch} was cut from (${base.slice(0, 12)}, on ${REMOTE}/${TRUSTED_BRANCH})`,
    'the guard scripts do not run from a modified checkout; restart this fix from a fresh branch cut from the current dev (git checkout -B dev origin/dev, then start the fix again), or report it');
  const names = git(['diff-tree', '-r', '--name-only', '-z', '--no-renames', '--no-ext-diff', base, tip]).split('\0').filter(Boolean);
  const touched = names.filter(isProtected);
  if (touched.length) {
    const shown = touched.slice(0, 5).join(', ') + (touched.length > 5 ? `, and ${touched.length - 5} more` : '');
    throw new Error(`${branch} changes a protected path (${shown}); a fix never changes these, so unstage and drop the change before the push`);
  }
  return tip;
}

module.exports = { caseVariants, protectedDenyPaths, EXTRA_SPELLINGS, assertGuardCheckout, assertPushable, assertExpectedRemote, urlIsExpected, isProtected, gitEnv, PROTECTED, ROOT, DIR, TRUSTED_REF, EXPECTED_REPO };
