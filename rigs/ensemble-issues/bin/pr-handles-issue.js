#!/usr/bin/env node
'use strict';
/**
 * Does a pull request already handle this issue?
 *
 *   node rigs/ensemble-issues/bin/pr-handles-issue.js <issue-number>
 *
 * Prints one JSON line and has THREE outcomes, because "no PR" and "could not find out" are different facts and the
 * caller must act differently on each (review of PR #800, round 6, finding 1):
 *
 *   exit 0  handled      {issue, handled: true,  pr: <number>}
 *   exit 1  not handled  {issue, handled: false, pr: null}        every PR was read and none counts
 *   exit 3  could not tell {issue, handled: null, pr: null, error: "<fixed text>"}   rate limit, network, a 5xx, an
 *           answer of the wrong shape, a refused guard check or a bad argument. The caller STOPS this cycle and tries
 *           again next cycle; it never opens a run on exit 3. (An earlier version printed handled:false for an error, so a
 *           GitHub outage looked like "nobody has a PR" and a second fix run was opened for an issue that had one.)
 *
 * A PR counts only if all of these hold: it is open or merged; it is not from a fork (the head repository is this
 * repository); its base is `dev`; its author has admin, maintain or write permission, or is the account `gh` runs as; and
 * its body has a closing reference to this exact issue (a GitHub closing keyword such as Fixes, Closes or Resolves, then
 * #N). The closing-reference match runs here, in code. PR titles and bodies are written by anyone, so they are never
 * printed, and neither is any text GitHub sends back: the seat sees only the numbers and the fixed sentences in this file.
 * Every pull request that targets `dev` is read, page by page, so an old handling PR is found however many newer ones exist.
 */
const { execFileSync } = require('node:child_process');
const { assertGuardCheckout } = require('./guard-checkout');

const TRUSTED = new Set(['admin', 'maintain', 'write']);
const BASE = 'dev';
const REPO = 'Sunstone-Partners/ensemble'; // fixed: an argument could point the check at a repository the caller controls

// GitHub's closing keywords, with an optional colon: close(s|d), fix(es|ed), resolve(s|d) followed by #N.
// A linear scan, not one regex (review of PR #800, round 8, finding 2): `\s*:?\s+` after the keyword backtracks quadratically
// on a keyword followed by a long run of spaces, and this runs on the body of EVERY pull request that targets dev, whoever
// wrote it (see check()). The keyword regex below has no nested or overlapping quantifier, and the whitespace after each
// keyword is skipped by a loop that never moves back, so the work is proportional to the length of the body.
const KEYWORD = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)(?=[\s:])/gi;
const SPACE = /\s/;
const skipSpace = (text, from) => {
  let i = from;
  while (i < text.length && SPACE.test(text[i])) i += 1;
  return i;
};
// round 9: how GitHub parses `#9a1` or `#09` was not settled, so neither counts (see the test): any word character after the number refuses it
const IS_WORD = /\w/;

const closes = (body, n) => {
  const text = String(body || '');
  const ref = `#${n}`;
  KEYWORD.lastIndex = 0;
  for (let m = KEYWORD.exec(text); m !== null; m = KEYWORD.exec(text)) {
    const start = m.index + m[0].length;
    let at = skipSpace(text, start);
    if (text[at] === ':') {
      const afterColon = skipSpace(text, at + 1);
      if (afterColon === at + 1) continue; // "Fixes:#5" has no space after the colon: not a closing reference
      at = afterColon;
    } else if (at === start) {
      continue; // no space at all between the keyword and the reference
    }
    if (text.startsWith(ref, at) && !IS_WORD.test(text[at + ref.length] || '')) return true;
  }
  return false;
};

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

/** The one error this script raises for "I could not find out"; its message is fixed text, never GitHub's. */
class CouldNotTell extends Error {}

/** `gh` failed. Only a 404 from the permission lookup is an answer (see permissionOf); everything else is "could not tell". */
const gh = (args) => {
  try {
    return execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (err) {
    const notFound = /HTTP 404/.test(String(err && err.stderr));
    throw Object.assign(new CouldNotTell('GitHub could not be reached or refused the request (rate limit, network or server error); try again next cycle'), { notFound });
  }
};

const parse = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    throw new CouldNotTell('GitHub sent an answer this check cannot read; try again next cycle');
  }
};

/** The permission of `login`. A 404 means the account has no standing (a deleted user, no access): that is "none". Any other failure is not an answer. */
function permissionOf(repo, login) {
  try {
    return gh(['api', `repos/${repo}/collaborators/${encodeURIComponent(login)}/permission`, '--jq', '.permission']).trim();
  } catch (err) {
    if (err.notFound) return 'none';
    throw err;
  }
}

/** A REST pull request as handledBy reads it; throws CouldNotTell for anything that is not one. */
function shape(p, repo) {
  if (!p || typeof p !== 'object' || !Number.isInteger(p.number) || typeof p.state !== 'string' || !p.base || typeof p.base.ref !== 'string') {
    throw new CouldNotTell('GitHub sent a pull request list of an unexpected shape; try again next cycle');
  }
  const head = p.head && p.head.repo && typeof p.head.repo.full_name === 'string' ? p.head.repo.full_name : null;
  return {
    number: p.number,
    state: p.merged_at ? 'MERGED' : p.state.toUpperCase(),
    isCrossRepository: head === null || head.toLowerCase() !== repo.toLowerCase(), // a deleted fork has no head repository: not this repository
    baseRefName: p.base.ref,
    author: p.user && typeof p.user.login === 'string' ? { login: p.user.login } : null,
    body: typeof p.body === 'string' ? p.body : '',
  };
}

/** Every pull request that targets BASE, all pages (no cap on the count: a cap hides the oldest PR, which is the one most likely to be the handling one). */
function listPulls(repo) {
  const pages = parse(gh(['api', '--paginate', '--slurp', `repos/${repo}/pulls?state=all&base=${BASE}&per_page=100`]));
  if (!Array.isArray(pages)) throw new CouldNotTell('GitHub sent a pull request list of an unexpected shape; try again next cycle');
  return pages.flat().map((p) => shape(p, repo));
}

/** The PR number that handles the issue, or null when every PR was read and none does. Throws CouldNotTell when it could not read them. */
function check(number, repo) {
  const prs = listPulls(repo);
  const self = gh(['api', 'user', '--jq', '.login']).trim();
  const permissions = {};
  // Only look up authors of PRs that could count, so a stranger's PRs cost no API call.
  for (const p of prs) {
    const login = p.author && p.author.login;
    if (login && closes(p.body, number) && !(login in permissions)) permissions[login] = permissionOf(repo, login);
  }
  return handledBy({ prs, number, permissions, self });
}

const EXIT = { handled: 0, notHandled: 1, couldNotTell: 3 };

if (require.main === module) {
  const number = Number(process.argv[2]);
  const repo = REPO;
  const say = (obj, code) => {
    console.log(JSON.stringify({ issue: number, ...obj }));
    process.exit(code);
  };
  try {
    if (!Number.isInteger(number) || number < 1) throw new CouldNotTell('usage: pr-handles-issue.js <issue-number>');
    try {
      assertGuardCheckout({ requireDev: true });
    } catch (err) {
      // the guard's own sentence (this repository's text, never GitHub's); the seat reports it instead of working around it
      throw new CouldNotTell(String(err.message).split('\n')[0]);
    }
    const pr = check(number, repo);
    if (pr === null) say({ handled: false, pr: null }, EXIT.notHandled);
    say({ handled: true, pr }, EXIT.handled);
  } catch (err) {
    say({ handled: null, pr: null, error: err instanceof CouldNotTell ? err.message : 'the check failed; try again next cycle' }, EXIT.couldNotTell);
  }
}

module.exports = { handledBy, closes, shape, check, CouldNotTell, EXIT };
