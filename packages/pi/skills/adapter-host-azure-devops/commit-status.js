#!/usr/bin/env node
'use strict';

/**
 * What the local CI gate needs from Azure DevOps (issue #794, part 2).
 *
 * Usage: commit-status.js head   <repository url> <pull request id>
 *        commit-status.js list   <repository url> <commit>
 *        commit-status.js create <repository url> <commit> <state> <context> <description> <target url>
 *
 * `<repository url>` is the checkout's `origin`. It names the organization, project and repository,
 * so nothing depends on the `az devops` defaults. A pull request id is unique across a whole
 * organization: `head` refuses one that belongs to another repository.
 *
 * Any failure exits non-zero with nothing on stdout.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { az } = require('./review-state.js');

const COMMIT = /^[0-9a-f]{40}$/i;
const TO_AZURE = { success: 'succeeded', failure: 'failed', error: 'error', pending: 'pending' };
const FROM_AZURE = { succeeded: 'success', failed: 'failure', error: 'error', pending: 'pending' };
const PULL_REQUEST_STATE = { active: 'open', completed: 'merged', abandoned: 'closed' };
// Azure DevOps requires a genre on every status. Ours holds the whole context as its name, so a
// context reads back exactly as it was written.
const GENRE = 'ensemble-status';

/** `{organization, project, name}` from an Azure DevOps remote URL, HTTPS or SSH, current or legacy host. */
function parseRepository(url) {
  const patterns = [
    [/^https:\/\/(?:[^/@]+@)?dev\.azure\.com\/([^/]+)\/(?:([^/]+)\/)?_git\/([^/]+)\/?$/i, (org) => `https://dev.azure.com/${org}`],
    [/^https:\/\/(?:[^/@]+@)?([^./@]+)\.visualstudio\.com\/(?:DefaultCollection\/)?(?:([^/]+)\/)?_git\/([^/]+)\/?$/i, (org) => `https://${org}.visualstudio.com`],
    [/^(?:ssh:\/\/)?[^/@]+@(?:ssh\.dev\.azure\.com|vs-ssh\.visualstudio\.com)(?::22)?[:/]v3\/([^/]+)\/([^/]+)\/([^/]+)\/?$/i, (org) => `https://dev.azure.com/${org}`]
  ];
  for (const [pattern, organization] of patterns) {
    const match = pattern.exec(String(url));
    if (!match) continue;
    const name = decodeURIComponent(match[3]);
    // A repository named like its project can leave the project out of the URL.
    return { organization: organization(match[1]), project: match[2] ? decodeURIComponent(match[2]) : name, name };
  }
  throw new Error('the repository URL is not one Azure DevOps uses');
}

const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

async function head(repository, id, run) {
  if (!/^[1-9][0-9]*$/.test(String(id))) throw new Error('the pull request id must be a number');
  const pullRequest = await run(['repos', 'pr', 'show', '--id', id, '--organization', repository.organization]);
  const { project, name, webUrl } = pullRequest.repository;
  if (!same(name, repository.name) || !same(project.name, repository.project)) {
    throw new Error(`pull request ${id} belongs to ${project.name}/${name}, not to this repository`);
  }
  const state = PULL_REQUEST_STATE[pullRequest.status];
  if (!state) throw new Error(`unknown pull request status ${JSON.stringify(pullRequest.status)}`);
  const headSha = pullRequest.lastMergeSourceCommit && pullRequest.lastMergeSourceCommit.commitId;
  if (!COMMIT.test(String(headSha))) throw new Error(`pull request ${id} reports no head commit`);
  return {
    id: String(pullRequest.pullRequestId),
    repository: `${project.name}/${name}`,
    url: `${webUrl}/pullrequest/${pullRequest.pullRequestId}`,
    state,
    baseBranch: String(pullRequest.targetRefName).replace(/^refs\/heads\//, ''),
    headSha
  };
}

function invoke(repository, commit, extra) {
  if (!COMMIT.test(String(commit))) throw new Error('the commit must be a full SHA');
  return [
    'devops', 'invoke', '--organization', repository.organization, '--area', 'git', '--resource', 'statuses', '--api-version', '7.1',
    '--route-parameters', `project=${repository.project}`, `repositoryId=${repository.name}`, `commitId=${commit}`, ...extra
  ];
}

function normalize(status) {
  const { genre, name } = status.context || {};
  if (!Number.isInteger(status.id) || typeof name !== 'string') throw new Error('a commit status has no id or context');
  return {
    id: status.id,
    context: genre && genre !== GENRE ? `${genre}/${name}` : name,
    // `notSet` and `notApplicable` have no equivalent; the raw word can never read as a success.
    state: FROM_AZURE[status.state] || String(status.state),
    description: status.description || ''
  };
}

/** The commit's statuses, newest first. */
async function list(repository, commit, run) {
  const { value } = await run(invoke(repository, commit, ['--http-method', 'GET']));
  if (!Array.isArray(value)) throw new Error('the commit statuses are not a list');
  return { items: value.map(normalize).sort((a, b) => b.id - a.id) };
}

async function create(repository, commit, [state, context, description, targetUrl], run) {
  if (!Object.prototype.hasOwnProperty.call(TO_AZURE, state)) throw new Error(`unknown state ${JSON.stringify(state)}`);
  if (!context) throw new Error('a status needs a context');
  // `az devops invoke` takes a request body only from a file.
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ensemble-status-'));
  try {
    const file = path.join(directory, 'status.json');
    fs.writeFileSync(file, JSON.stringify({ state: TO_AZURE[state], description, targetUrl, context: { genre: GENRE, name: context } }));
    return normalize(await run(invoke(repository, commit, ['--http-method', 'POST', '--in-file', file])));
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

async function main([action, url, target, ...rest], run = az) {
  const repository = parseRepository(url);
  if (action === 'head') return head(repository, target, run);
  if (action === 'list') return list(repository, target, run);
  if (action === 'create') return create(repository, target, rest, run);
  throw new Error('usage: commit-status.js head|list|create <repository url> ...');
}

if (require.main === module) {
  main(process.argv.slice(2)).then(
    (result) => process.stdout.write(`${JSON.stringify(result)}\n`),
    (error) => {
      process.stderr.write(`${error.message}\n`);
      process.exitCode = 1;
    }
  );
}

module.exports = { main, parseRepository };
