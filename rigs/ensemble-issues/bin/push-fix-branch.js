#!/usr/bin/env node
'use strict';
/**
 * Push one of the seat's own fix branches, and nothing else.
 *
 *   node rigs/ensemble-issues/bin/push-fix-branch.js fix/<name> <issue-number>
 *
 * The seat's permissions deny every `git push`; this script is the only push those rules allow. It is not the only push the seat's account can make: code the seat writes and runs can call `git push` itself (see docs/rigs/ensemble-issues.md, "What this rig cannot enforce"). It takes exactly two
 * arguments: the branch, which must match ^fix/[A-Za-z0-9._-]+$ (no space, colon, wildcard, leading dot or "..": nothing
 * that could name a second refspec or another branch), and the number of the issue the branch fixes. It has
 * guard-checkout.js check, before anything is pushed, that the guard code on disk is the code on the remote `dev` and
 * that the branch changes no protected path, and then runs trust-check.js's check on the issue AGAIN: a run reads the
 * issue for as long as it lasts, so a stranger's edit or comment made after the first check must stop the push, not
 * wait for the next poll (review of PR #800, round 5, finding 5). An issue that is no longer trusted, or a check that
 * fails, exits 2 and pushes nothing. It then pushes the commit id it checked (not the branch name, which could move
 * between the check and the push) with one `git push origin <sha>:refs/heads/<b>` through execFileSync, so no shell
 * ever sees the name, and sets the branch's upstream afterwards. Anything else exits 2 and runs nothing.
 */
const { execFileSync } = require('node:child_process');
const { assertPushable, gitEnv, ROOT } = require('./guard-checkout');
const trust = require('./trust-check');

const BRANCH = /^fix\/[A-Za-z0-9._-]+$/;

/** True only for a plain `fix/<name>` branch that git itself would accept as one ref component. */
function validBranch(name) {
  return typeof name === 'string'
    && name.length <= 100
    && BRANCH.test(name)
    && !name.includes('..')
    && !name.includes('/.')
    && !name.endsWith('.')
    && !name.endsWith('.lock');
}

/** The exact git argv for a branch at a commit; throws on an invalid name or a commit id that is not 40 hex digits. */
function pushArgs(name, sha) {
  if (!validBranch(name)) throw new Error(`not a fix/<name> branch: ${JSON.stringify(String(name)).slice(0, 80)}`);
  if (!/^[0-9a-f]{40}$/.test(String(sha))) throw new Error('not a commit id');
  return ['push', 'origin', `${sha}:refs/heads/${name}`];
}

/**
 * Every check that must pass before a push, in order; returns the git argv. `deps` is for tests: the guard check and the
 * trust check are the real ones by default. The trust check runs last, after the branch is known to be pushable, so the
 * time between it and the push is one `git push`.
 */
function prepare(args, deps = {}) {
  const pushable = deps.assertPushable || assertPushable;
  const check = deps.check || ((n) => trust.check(n, trust.REPO));
  if (args.length !== 2) throw new Error('usage: push-fix-branch.js fix/<name> <issue-number> (exactly two arguments)');
  if (!validBranch(args[0])) pushArgs(args[0], ''); // throws the "not a fix/<name> branch" message
  if (!/^[1-9][0-9]{0,8}$/.test(args[1])) throw new Error('the second argument must be the issue number');
  const argv = pushArgs(args[0], pushable(args[0]));
  let verdict;
  try {
    verdict = check(Number(args[1]));
  } catch (err) {
    throw new Error(`issue #${args[1]} could not be re-checked: ${String(err.message).split('\n')[0]}`, { cause: err });
  }
  if (!verdict || verdict.trusted !== true) {
    throw new Error(`issue #${args[1]} is no longer trusted: ${String((verdict && verdict.reason) || 'no reason given').split('\n')[0]}`);
  }
  return argv;
}

if (require.main === module) {
  const args = process.argv.slice(2);
  let argv;
  try {
    argv = prepare(args);
  } catch (err) {
    process.stderr.write(`push-fix-branch: ${String(err.message).split('\n')[0]}\n`);
    process.exit(2);
  }
  try {
    execFileSync('git', ['-C', ROOT, ...argv], { stdio: 'inherit', env: gitEnv() });
  } catch (err) {
    process.exit(err.status || 1);
  }
  // best effort: the push has happened, and the upstream only saves a later `git status` from saying "no upstream"
  try {
    execFileSync('git', ['-C', ROOT, 'branch', `--set-upstream-to=origin/${args[0]}`, args[0]], { stdio: 'ignore', env: gitEnv() });
  } catch { /* not worth failing for */ }
}

module.exports = { validBranch, pushArgs, prepare };
