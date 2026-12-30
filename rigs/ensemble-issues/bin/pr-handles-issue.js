#!/usr/bin/env node
'use strict';
/**
 * Does a pull request already handle this issue?
 *
 *   node rigs/ensemble-issues/bin/pr-handles-issue.js <issue-number>
 *
 * Prints one JSON line {issue, handled, pr} and exits 0 when handled, 1 when not or on any error (fail closed: an
 * error means "not handled", so the issue is retried rather than skipped). A PR counts only if all of these hold:
 * it is open or merged; it is not from a fork (isCrossRepository false); its base is `dev`; its author has admin,
 * maintain or write permission, or is the account `gh` runs as; and its body has a closing reference to this exact
 * issue (a GitHub closing keyword such as Fixes, Closes or Resolves, then #N). The closing-reference match runs here, in code. PR titles and bodies are
 * written by anyone, so they are never printed: the seat sees only the numbers this script chooses to print.
 */
const { execFileSync } = require('node:child_process');
const { assertGuardCheckout } = require('./guard-checkout');

const TRUSTED = new Set(['admin', 'maintain', 'write']);
const BASE = 'dev';
const REPO = 'Sunstone-Partners/ensemble'; // fixed: an argument could point the check at a repository the caller controls

// GitHub's closing keywords, with an optional colon: close(s|d), fix(es|ed), resolve(s|d) followed by #N.
const closes = (body, n) => new RegExp(`\\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\\s*:?\\s+#${n}(?!\\d)`, 'i').test(String(body || ''));

/** Pure decision; `permissions` maps a login to its permission string, `self` is the login gh runs as. */
function handledBy({ prs, number, permissions, self }) {
  const trustedAuthor = (login) => Boolean(login) && (login === self || TRUSTED.has(permissions[login]));
  const hit = prs.find((p) => (p.state === 'OPEN' || p.state === 'MERGED')
    && p.isCrossRepository === false
    && p.baseRefName === BASE
    && trustedAuthor(p.author && p.author.login)
    && closes(p.body, number));
  return hit ? hit.number : null;
}

const gh = (args) => execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

function permissionOf(repo, login) {
  try {
    return gh(['api', `repos/${repo}/collaborators/${login}/permission`, '--jq', '.permission']).trim();
  } catch {
    return 'none';
  }
}

function check(number, repo) {
  const prs = JSON.parse(gh(['pr', 'list', '--repo', repo, '--state', 'all', '--base', BASE, '--limit', '1000',
    '--json', 'number,state,isCrossRepository,baseRefName,author,body']));
  const self = gh(['api', 'user', '--jq', '.login']).trim();
  const permissions = {};
  // Only look up authors of PRs that could count, so a stranger's PRs cost no API call.
  for (const p of prs) {
    const login = p.author && p.author.login;
    if (login && closes(p.body, number) && !(login in permissions)) permissions[login] = permissionOf(repo, login);
  }
  return handledBy({ prs, number, permissions, self });
}

if (require.main === module) {
  const number = Number(process.argv[2]);
  const repo = REPO;
  let pr;
  let guard = null; // only this script's own fixed text is ever printed, never text from GitHub
  try {
    if (!Number.isInteger(number) || number < 1 || !/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error('usage: pr-handles-issue.js <issue-number>');
    try {
      assertGuardCheckout({ requireDev: true });
    } catch (err) {
      guard = String(err.message).split('\n')[0];
      throw err;
    }
    pr = check(number, repo);
  } catch {
    pr = null;
  }
  console.log(JSON.stringify({ issue: number, handled: pr !== null, pr, ...(guard ? { error: guard } : {}) }));
  process.exit(pr !== null ? 0 : 1);
}

module.exports = { handledBy, closes };
