#!/usr/bin/env node
'use strict';
/**
 * Push one of the seat's own fix branches, and nothing else.
 *
 *   node rigs/ensemble-issues/bin/push-fix-branch.js fix/<name>
 *
 * The seat's permissions deny every `git push`; this script is the only way it pushes. It takes exactly one
 * argument, requires it to match ^fix/[A-Za-z0-9._-]+$ (no space, colon, wildcard, leading dot or "..": nothing
 * that could name a second refspec or another branch), and runs `git push -u origin refs/heads/<b>:refs/heads/<b>`
 * through execFileSync, so no shell ever sees the name. Anything else exits 2 and runs nothing.
 */
const { execFileSync } = require('node:child_process');
const { assertGuardCheckout } = require('./guard-checkout');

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

/** The exact git argv for a branch; throws on an invalid one. */
function pushArgs(name) {
  if (!validBranch(name)) throw new Error(`not a fix/<name> branch: ${JSON.stringify(String(name)).slice(0, 80)}`);
  return ['push', '-u', 'origin', `refs/heads/${name}:refs/heads/${name}`];
}

if (require.main === module) {
  const args = process.argv.slice(2);
  try {
    if (args.length !== 1) throw new Error('usage: push-fix-branch.js fix/<name> (exactly one argument)');
    const argv = pushArgs(args[0]);
    assertGuardCheckout();
    execFileSync('git', argv, { stdio: 'inherit' });
  } catch (err) {
    if (err.status) process.exit(err.status);
    process.stderr.write(`push-fix-branch: ${String(err.message).split('\n')[0]}\n`);
    process.exit(2);
  }
}

module.exports = { validBranch, pushArgs };
