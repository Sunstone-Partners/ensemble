#!/usr/bin/env node
'use strict';
/**
 * Push one of the seat's own fix branches, and nothing else.
 *
 *   node rigs/ensemble-issues/bin/push-fix-branch.js fix/<name>
 *
 * The seat's permissions deny every `git push`; this script is the only way it pushes. It takes exactly one
 * argument, requires it to match ^fix/[A-Za-z0-9._-]+$ (no space, colon, wildcard, leading dot or "..": nothing
 * that could name a second refspec or another branch), and has guard-checkout.js check, before anything is pushed,
 * that the guard code on disk is the code on the remote `dev` and that the branch changes no protected path. It then
 * pushes the commit id it checked (not the branch name, which could move between the check and the push) with one
 * `git push origin <sha>:refs/heads/<b>` through execFileSync, so no shell ever sees the name, and sets the branch's
 * upstream afterwards. Anything else exits 2 and runs nothing.
 */
const { execFileSync } = require('node:child_process');
const { assertPushable, gitEnv, ROOT } = require('./guard-checkout');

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

if (require.main === module) {
  const args = process.argv.slice(2);
  let argv;
  try {
    if (args.length !== 1) throw new Error('usage: push-fix-branch.js fix/<name> (exactly one argument)');
    if (!validBranch(args[0])) pushArgs(args[0], ''); // throws the "not a fix/<name> branch" message
    argv = pushArgs(args[0], assertPushable(args[0]));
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

module.exports = { validBranch, pushArgs };
