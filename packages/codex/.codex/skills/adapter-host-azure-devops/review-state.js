#!/usr/bin/env node
'use strict';

/**
 * Review state of an Azure DevOps pull request, for `host.change-request-reviews` (issue #794).
 *
 * Usage: review-state.js <pull request id>
 *
 * No single `az` command reports it, so this makes three reads and prints one JSON object:
 *   az repos pr show             merge status and reviewer votes
 *   az repos pr policy list      branch policy evaluations
 *   az devops invoke (GET only)  comment threads, which `az repos pr` has no command for
 *
 * Any failed read, or a value this file does not know, exits non-zero with nothing on stdout:
 * the caller must never take missing review state for "no reviews".
 */

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const VOTES = { 10: 'APPROVED', 5: 'APPROVED', 0: null, '-5': 'CHANGES_REQUESTED', '-10': 'CHANGES_REQUESTED' };
const RESOLVED = ['fixed', 'wontFix', 'closed', 'byDesign'];
const SATISFIED = ['approved', 'notApplicable'];
// Policy types that ask for a person's approval, by Azure DevOps' own fixed type ids.
const REVIEWER_POLICIES = ['fa4e907d-c16b-4a4c-9dfa-4906e5d171dd', 'fd2167ab-b0be-447a-8ec8-39368250530e'];

function list(value, what) {
  if (!Array.isArray(value)) throw new Error(`${what} is not a list`);
  return value;
}

function reviewsOf(reviewers) {
  const reviews = [];
  for (const reviewer of list(reviewers, 'reviewers')) {
    const state = VOTES[String(reviewer.vote)];
    if (state === undefined) throw new Error(`unknown reviewer vote ${JSON.stringify(reviewer.vote)}`);
    // A group's vote is its members' votes rolled up, and they are listed themselves: counting its
    // approval would count one person twice. Its rejection is kept, which can only block.
    if (state === null || (reviewer.isContainer && state === 'APPROVED')) continue;
    // Azure DevOps does not report whether an identity is a bot. `User` is the value that blocks.
    reviews.push({ author: reviewer.uniqueName || reviewer.displayName, authorType: 'User', state });
  }
  return reviews;
}

function threadsOf(threads) {
  const open = [];
  for (const thread of list(threads, 'threads')) {
    if (thread.isDeleted || RESOLVED.includes(thread.status)) continue;
    const comment = (thread.comments || []).find((entry) => !entry.isDeleted && entry.commentType !== 'system');
    if (comment) open.push({ path: (thread.threadContext && thread.threadContext.filePath) || null, body: comment.content || '' });
  }
  return open;
}

/** The capability's outputs, in the vocabulary the GitHub adapter reports. */
function reviewState(pullRequest, policies, threads) {
  const reviews = reviewsOf(pullRequest.reviewers);
  const unmet = list(policies, 'policies').filter(({ status, configuration }) => {
    if (!configuration || typeof configuration.isBlocking !== 'boolean') throw new Error('a policy evaluation has no configuration');
    return configuration.isBlocking && configuration.isEnabled !== false && !SATISFIED.includes(status);
  });
  const needsReview = unmet.some(({ configuration }) => configuration.type && REVIEWER_POLICIES.includes(configuration.type.id));

  let reviewDecision = null;
  if (reviews.some((review) => review.state === 'CHANGES_REQUESTED')) reviewDecision = 'CHANGES_REQUESTED';
  else if (needsReview) reviewDecision = 'REVIEW_REQUIRED';
  else if (reviews.length > 0) reviewDecision = 'APPROVED';

  const mergeable = { succeeded: 'MERGEABLE', conflicts: 'CONFLICTING' }[pullRequest.mergeStatus] || 'UNKNOWN';
  let mergeStateStatus = 'UNKNOWN';
  if (mergeable === 'CONFLICTING') mergeStateStatus = 'DIRTY';
  else if (unmet.length > 0 || pullRequest.mergeStatus === 'rejectedByPolicy') mergeStateStatus = 'BLOCKED';
  else if (mergeable === 'MERGEABLE') mergeStateStatus = 'CLEAN';

  return { id: String(pullRequest.pullRequestId), reviewDecision, mergeable, mergeStateStatus, reviews, threads: threadsOf(threads) };
}

/**
 * On Windows `az` is a `.cmd`, which Node cannot start without a shell, so run what it runs.
 * The runner does the same in `toolchain/launch.js`, which another package ships.
 */
function azCommand(env = process.env, platform = process.platform, exists = fs.existsSync) {
  if (platform !== 'win32') return ['az'];
  const key = Object.keys(env).find((name) => name.toUpperCase() === 'PATH');
  for (const entry of String(env[key] || '').split(';')) {
    const directory = entry.trim().replace(/^"(.*)"$/, '$1');
    if (!directory || !exists(path.win32.join(directory, 'az.cmd'))) continue;
    const python = path.win32.join(directory, '..', 'python.exe');
    if (exists(python)) return [python, '-IBm', 'azure.cli'];
  }
  return ['az'];
}

function az(args) {
  const [file, ...prefix] = azCommand();
  return new Promise((resolve, reject) => {
    execFile(file, [...prefix, ...args, '--output', 'json'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) return reject(new Error(`az ${args.slice(0, 4).join(' ')} failed: ${(stderr || error.message).trim()}`));
      try {
        return resolve(JSON.parse(stdout));
      } catch {
        return reject(new Error(`az ${args.slice(0, 4).join(' ')} did not print JSON`));
      }
    });
  });
}

async function read(id, run = az) {
  if (!/^[1-9][0-9]*$/.test(String(id))) throw new Error('usage: review-state.js <pull request id>');
  const pullRequest = await run(['repos', 'pr', 'show', '--id', id]);
  const { repository } = pullRequest;
  const [policies, threads] = await Promise.all([
    run(['repos', 'pr', 'policy', 'list', '--id', id]),
    run([
      'devops', 'invoke', '--http-method', 'GET', '--area', 'git', '--resource', 'pullRequestThreads', '--api-version', '7.1',
      '--route-parameters', `project=${repository.project.id}`, `repositoryId=${repository.id}`, `pullRequestId=${id}`
    ])
  ]);
  return reviewState(pullRequest, policies, threads.value);
}

if (require.main === module) {
  read(process.argv[2]).then(
    (state) => process.stdout.write(`${JSON.stringify(state)}\n`),
    (error) => {
      process.stderr.write(`${error.message}\n`);
      process.exitCode = 1;
    }
  );
}

module.exports = { reviewState, read, az, azCommand };
