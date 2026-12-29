'use strict';

/**
 * `host.change-request-reviews` on Azure DevOps (issue #794): what review-state.js makes of the
 * three `az` reads, and that a read it cannot trust is an error, never "no reviews".
 */

const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');

const ROOT = path.resolve(__dirname, '..', '..');
const ADAPTER_DIR = path.join(ROOT, 'packages', 'infrastructure', 'skills', 'adapter-host-azure-devops');
const { reviewState, read, azCommand } = require(path.join(ADAPTER_DIR, 'review-state.js'));
const { mapOutput } = require(path.join(ROOT, 'packages', 'development', 'lib', 'toolchain', 'mapping.js'));
const MANIFEST = yaml.load(fs.readFileSync(path.join(ADAPTER_DIR, 'adapter.yaml'), 'utf8'));
const HOST = yaml.load(fs.readFileSync(path.join(ROOT, 'packages', 'development', 'toolchain', 'categories', 'host.yaml'), 'utf8'));

const MINIMUM_REVIEWERS = 'fa4e907d-c16b-4a4c-9dfa-4906e5d171dd';
const BUILD = '0609b952-1397-4640-95ec-e00a01b2c241';
const pullRequest = (over = {}) => ({
  pullRequestId: 7, mergeStatus: 'succeeded', reviewers: [], repository: { id: 'repo-id', project: { id: 'project-id' } }, ...over
});
const reviewer = (vote, over = {}) => ({ uniqueName: `r${vote}@example.com`, displayName: 'R', vote, isContainer: false, ...over });
const policy = (status, over = {}) => ({ status, configuration: { isBlocking: true, isEnabled: true, type: { id: BUILD }, ...over } });
const thread = (status, over = {}) => ({
  status, isDeleted: false, threadContext: { filePath: '/src/a.js' }, comments: [{ commentType: 'text', content: 'please fix' }], ...over
});

describe('reviewer votes', () => {
  test.each([[10, 'APPROVED'], [5, 'APPROVED'], [-5, 'CHANGES_REQUESTED'], [-10, 'CHANGES_REQUESTED']])('a vote of %s is %s', (vote, state) => {
    const result = reviewState(pullRequest({ reviewers: [reviewer(vote)] }), [], []);
    expect(result.reviews).toEqual([{ author: `r${vote}@example.com`, authorType: 'User', state }]);
    expect(result.reviewDecision).toBe(state);
  });

  test('no vote is not a review', () => {
    expect(reviewState(pullRequest({ reviewers: [reviewer(0)] }), [], [])).toMatchObject({ reviews: [], reviewDecision: null });
  });

  test('one rejection outweighs approvals', () => {
    expect(reviewState(pullRequest({ reviewers: [reviewer(10), reviewer(-10)] }), [], []).reviewDecision).toBe('CHANGES_REQUESTED');
  });

  test('a group\'s approval is not counted beside its member\'s, its rejection is', () => {
    const group = { isContainer: true };
    expect(reviewState(pullRequest({ reviewers: [reviewer(10), reviewer(10, group)] }), [], []).reviews).toHaveLength(1);
    expect(reviewState(pullRequest({ reviewers: [reviewer(-10, group)] }), [], []).reviewDecision).toBe('CHANGES_REQUESTED');
  });

  test('an unknown vote is an error', () => {
    expect(() => reviewState(pullRequest({ reviewers: [reviewer(7)] }), [], [])).toThrow(/unknown reviewer vote 7/);
  });
});

describe('mergeability and branch policies', () => {
  test.each([
    ['succeeded', 'MERGEABLE', 'CLEAN'], ['conflicts', 'CONFLICTING', 'DIRTY'], ['queued', 'UNKNOWN', 'UNKNOWN'],
    [null, 'UNKNOWN', 'UNKNOWN'], ['rejectedByPolicy', 'UNKNOWN', 'BLOCKED'], ['failure', 'UNKNOWN', 'UNKNOWN']
  ])('mergeStatus %s is %s, %s', (mergeStatus, mergeable, mergeStateStatus) => {
    expect(reviewState(pullRequest({ mergeStatus }), [], [])).toMatchObject({ mergeable, mergeStateStatus });
  });

  test.each(['queued', 'running', 'rejected', 'broken'])('a blocking policy that is %s blocks', (status) => {
    expect(reviewState(pullRequest(), [policy(status)], []).mergeStateStatus).toBe('BLOCKED');
  });

  test('a met, not applicable, optional or disabled policy does not block', () => {
    const policies = [policy('approved'), policy('notApplicable'), policy('rejected', { isBlocking: false }), policy('rejected', { isEnabled: false })];
    expect(reviewState(pullRequest(), policies, []).mergeStateStatus).toBe('CLEAN');
  });

  test('an unmet reviewer policy means a review is still required, whoever approved', () => {
    const unmet = policy('running', { type: { id: MINIMUM_REVIEWERS } });
    expect(reviewState(pullRequest({ reviewers: [reviewer(10)] }), [unmet], []).reviewDecision).toBe('REVIEW_REQUIRED');
  });
});

describe('threads', () => {
  test('open threads are listed with their file; resolved, deleted and system ones are not', () => {
    const threads = [
      thread('active'), thread('pending', { threadContext: null }),
      ...['fixed', 'wontFix', 'closed', 'byDesign'].map((status) => thread(status)),
      thread('active', { isDeleted: true }), thread(undefined, { comments: [{ commentType: 'system', content: 'voted' }] })
    ];
    expect(reviewState(pullRequest(), [], threads).threads).toEqual([{ path: '/src/a.js', body: 'please fix' }, { path: null, body: 'please fix' }]);
  });
});

describe('the reads', () => {
  const answers = (over = {}) => async (args) => {
    const key = args[0] === 'devops' ? 'threads' : args[2];
    const value = { show: pullRequest(), policy: [], threads: { value: [] }, ...over }[key];
    if (value instanceof Error) throw value;
    return value;
  };

  test('are three, and the only general-purpose one is a fixed GET', async () => {
    const calls = [];
    await read('7', (args) => { calls.push(args); return answers()(args); });
    expect(calls.map((args) => args.slice(0, 4).join(' '))).toEqual(['repos pr show --id', 'repos pr policy list', 'devops invoke --http-method GET']);
    expect(calls[2]).toEqual(expect.arrayContaining(['project=project-id', 'repositoryId=repo-id', 'pullRequestId=7']));
  });

  test.each([['show', 'show'], ['policy', 'policy'], ['threads', 'threads']])('a failed %s read fails the whole answer', async (_name, key) => {
    await expect(read('7', answers({ [key]: new Error('no access') }))).rejects.toThrow('no access');
  });

  test('a response without its list is an error, not an empty one', async () => {
    await expect(read('7', answers({ threads: {} }))).rejects.toThrow(/threads is not a list/);
    await expect(read('7', answers({ show: pullRequest({ reviewers: undefined }) }))).rejects.toThrow(/reviewers is not a list/);
  });

  test.each(['', '0', '7 --org x', '--help', undefined])('id %p is refused before anything runs', async (id) => {
    const run = jest.fn();
    await expect(read(id, run)).rejects.toThrow(/usage/);
    expect(run).not.toHaveBeenCalled();
  });

  test('on Windows az.cmd is replaced by the Python it starts', () => {
    const dir = 'C:\\Program Files\\Azure CLI\\wbin';
    const files = [`${dir}\\az.cmd`, 'C:\\Program Files\\Azure CLI\\python.exe'];
    expect(azCommand({ Path: `C:\\other;"${dir}"` }, 'win32', (file) => files.includes(file))).toEqual([files[1], '-IBm', 'azure.cli']);
    expect(azCommand({}, 'linux')).toEqual(['az']);
  });
});

test('the manifest maps every output the contract names', () => {
  const state = reviewState(pullRequest({ reviewers: [reviewer(10)] }), [], [thread('active')]);
  const mapped = mapOutput(JSON.stringify(state), MANIFEST.capabilities['host.change-request-reviews'].parse);
  expect(mapped).toEqual(state);
  expect(Object.keys(mapped).sort()).toEqual([...HOST.capabilities['host.change-request-reviews'].outputs].sort());
});
