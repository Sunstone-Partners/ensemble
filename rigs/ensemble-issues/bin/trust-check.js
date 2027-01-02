#!/usr/bin/env node
'use strict';
/**
 * Is this issue trusted enough for the ensemble-issues poller to act on?
 *
 *   node rigs/ensemble-issues/bin/trust-check.js <issue-number>
 *
 * Prints one JSON line {trusted, reason, issue} and exits 0 when trusted, 1 when not or on
 * any error (fail closed). The seat's permissions deny `gh api` outright; this script runs
 * `gh` itself, so the checks live in reviewable code instead of in a command the model builds.
 *
 * Trusted means: the issue is open; the last `darkship` label event was applied by someone
 * with admin, maintain or write permission and no `unlabeled` event followed it; and nothing
 * the seat reads has changed since that label except by such a person: a rename, a body
 * edit (all pages, a deleted editor counts as untrusted), or a comment created or edited.
 */
const { execFileSync } = require('node:child_process');
const { assertGuardCheckout } = require('./guard-checkout');

const TRUSTED = new Set(['admin', 'maintain', 'write']);
const LABEL = 'darkship';
const REPO = 'Sunstone-Partners/ensemble'; // fixed: an argument could point the check at a repository the caller controls

/** Pure decision over fetched data; `permissions` maps a login to its permission string. */
function evaluate({ issue, events, comments, edits, permissions }) {
  const can = (login) => Boolean(login) && TRUSTED.has(permissions[login]);
  if (!issue || issue.state !== 'open') return { trusted: false, reason: 'issue is not open' };
  // GET /repos/{owner}/{repo}/issues/{n} also answers for a pull request number, and then carries a `pull_request` object (url, html_url,
  // diff_url, patch_url, merged_at); an issue has no such key (read from the live API for #800 and #806, round 8). A labelled pull request
  // is not work the poller was approved to build, so it is refused here, before any label or comment is read.
  if (Object.prototype.hasOwnProperty.call(issue, 'pull_request') && issue.pull_request !== null && issue.pull_request !== undefined) {
    return { trusted: false, reason: 'this number is a pull request, not an issue' };
  }

  const labelEvents = events.filter((e) => e.label && e.label.name === LABEL && (e.event === 'labeled' || e.event === 'unlabeled'));
  const last = labelEvents[labelEvents.length - 1];
  if (!last) return { trusted: false, reason: `no ${LABEL} label event` };
  if (last.event === 'unlabeled') return { trusted: false, reason: `${LABEL} was removed` };
  const actor = last.actor && last.actor.login;
  if (!can(actor)) return { trusted: false, reason: `label applied by ${actor || 'an unknown actor'}, who lacks write access` };
  const at = Date.parse(last.created_at);
  // A timestamp that cannot be read cannot be ordered against the label: `NaN >= at` is false, which would ignore the change.
  if (!Number.isFinite(at)) return { trusted: false, reason: `${LABEL} label event has no readable timestamp` };
  // `>=`: timestamps have one-second resolution, so a change in the same second as the label cannot be ordered
  // before it, and the check fails closed (a later-than-label rule with `>` would trust it).
  const after = (iso) => Date.parse(iso) >= at;

  const unreadable = (iso) => !Number.isFinite(Date.parse(iso));
  for (const e of events) {
    if (e.event !== 'renamed') continue;
    if (unreadable(e.created_at)) return { trusted: false, reason: 'a rename event has no readable timestamp' };
    if (after(e.created_at) && !can(e.actor && e.actor.login)) {
      return { trusted: false, reason: `title renamed after the label by ${(e.actor && e.actor.login) || 'an unknown actor'}` };
    }
  }
  for (const n of edits) {
    if (unreadable(n.createdAt)) return { trusted: false, reason: 'a body edit has no readable timestamp' };
    if (after(n.createdAt) && !can(n.editor && n.editor.login)) {
      return { trusted: false, reason: `body edited after the label by ${(n.editor && n.editor.login) || 'an unknown editor'}` };
    }
  }
  for (const c of comments) {
    const who = c.user && c.user.login;
    if (unreadable(c.created_at) || unreadable(c.updated_at)) return { trusted: false, reason: 'a comment has no readable timestamp' };
    if ((after(c.created_at) || after(c.updated_at)) && !can(who)) {
      return { trusted: false, reason: `comment by ${who || 'an unknown user'} created or edited after the label` };
    }
  }
  return { trusted: true, reason: `labelled ${LABEL} by ${actor}, no later change by anyone without write access` };
}

const gh = (args) => execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const defaultGhJson = (args) => JSON.parse(gh(args));
/** `gh api --paginate --slurp` returns an array of pages; flatten it. */
const pages = (path, ghJson = defaultGhJson) => ghJson(['api', '--paginate', '--slurp', path]).flat();

/** Every body edit of the issue: follows the GraphQL cursor until `hasNextPage` is false. */
function fetchEdits(owner, name, number, ghJson = defaultGhJson) {
  const query = 'query($o:String!,$r:String!,$n:Int!,$c:String){repository(owner:$o,name:$r){issue(number:$n){userContentEdits(first:50,after:$c){pageInfo{hasNextPage endCursor} nodes{createdAt editor{login}}}}}}';
  const nodes = [];
  let cursor = null;
  for (;;) {
    const args = ['api', 'graphql', '-f', `query=${query}`, '-f', `o=${owner}`, '-f', `r=${name}`, '-F', `n=${number}`];
    if (cursor) args.push('-f', `c=${cursor}`);
    const edits = ghJson(args).data.repository.issue.userContentEdits;
    nodes.push(...edits.nodes);
    if (!edits.pageInfo.hasNextPage) return nodes;
    cursor = edits.pageInfo.endCursor;
  }
}

function permissionOf(repo, login) {
  try {
    return gh(['api', `repos/${repo}/collaborators/${login}/permission`, '--jq', '.permission']).trim();
  } catch {
    return 'none';
  }
}

function check(number, repo, { ghJson = defaultGhJson, permission = (login) => permissionOf(repo, login) } = {}) {
  const [owner, name] = repo.split('/');
  const issue = ghJson(['api', `repos/${repo}/issues/${number}`]);
  const events = pages(`repos/${repo}/issues/${number}/events`, ghJson);
  const comments = pages(`repos/${repo}/issues/${number}/comments`, ghJson);
  const edits = fetchEdits(owner, name, number, ghJson);
  const logins = new Set();
  for (const e of events) if (e.actor) logins.add(e.actor.login);
  for (const c of comments) if (c.user) logins.add(c.user.login);
  for (const n of edits) if (n.editor) logins.add(n.editor.login);
  const permissions = {};
  for (const login of logins) permissions[login] = permission(login);
  return evaluate({ issue, events, comments, edits, permissions });
}

if (require.main === module) {
  const number = Number(process.argv[2]);
  const repo = REPO;
  let result;
  try {
    if (!Number.isInteger(number) || number < 1 || !/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error('usage: trust-check.js <issue-number>');
    assertGuardCheckout({ requireDev: true });
    result = check(number, repo);
  } catch (err) {
    result = { trusted: false, reason: `check failed: ${String(err.message).split('\n')[0]}` };
  }
  console.log(JSON.stringify({ issue: number, ...result }));
  process.exit(result.trusted ? 0 : 1);
}

module.exports = { evaluate, check, fetchEdits, pages, TRUSTED, REPO };
