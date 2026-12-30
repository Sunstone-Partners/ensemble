'use strict';
/**
 * The three guard scripts (trust-check, pr-handles-issue, push-fix-branch) run from the seat's working tree. They are
 * only worth trusting while they are the committed ones, so each refuses to run when the checkout they live in has
 * uncommitted changes under rigs/ensemble-issues, and the two polling checks also refuse to run from any branch but
 * `dev`. Review of PR #800 head fdae98ac: `ensemble-fix-issue` cuts its fix branch in the seat's own checkout and the
 * role never switched back, so the guards would run from a fix branch.
 *
 * This is a guard against mistakes and stale state, not against a hostile seat: a branch that changes these files and
 * commits them also changes this check. The permissions fragment denies Edit and Write under /rigs/ensemble-issues, and
 * `git status` shows a file replaced by `git checkout <ref> -- <file>`, so the check catches that route too.
 *
 * The repository checked is the one this file is in, never the working directory's.
 */
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const DIR = 'rigs/ensemble-issues';

const git = (args) => execFileSync('git', ['-C', ROOT, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/**
 * Throws, with an instruction the seat can follow, unless the guard code is the committed code (and, with
 * `requireDev`, the checkout is on `dev`). Any git failure throws too: it fails closed.
 */
function assertGuardCheckout({ requireDev = false } = {}) {
  const dirty = git(['status', '--porcelain', '--untracked-files=all', '--', DIR]);
  if (dirty) throw new Error(`uncommitted changes under ${DIR}; do not run the guard scripts from a modified checkout`);
  if (requireDev) {
    const branch = git(['rev-parse', '--abbrev-ref', 'HEAD']);
    if (branch !== 'dev') throw new Error(`the checkout is on ${branch}, not dev; run \`git checkout dev\` and poll from there`);
  }
}

module.exports = { assertGuardCheckout, ROOT, DIR };
