'use strict';

/** The Azure DevOps side of the local CI gate (issue #794, part 2): commit-status.js and its manifest entries. */

const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');

const ROOT = path.resolve(__dirname, '..', '..');
const ADAPTER_DIR = path.join(ROOT, 'packages', 'infrastructure', 'skills', 'adapter-host-azure-devops');
const { main, parseRepository } = require(path.join(ADAPTER_DIR, 'commit-status.js'));
const { mapOutput } = require(path.join(ROOT, 'packages', 'development', 'lib', 'toolchain', 'mapping.js'));
const MANIFEST = yaml.load(fs.readFileSync(path.join(ADAPTER_DIR, 'adapter.yaml'), 'utf8'));
const HOST = yaml.load(fs.readFileSync(path.join(ROOT, 'packages', 'development', 'toolchain', 'categories', 'host.yaml'), 'utf8'));

const URL_ = 'https://dev.azure.com/org/My%20Project/_git/repo';
const SHA = 'a'.repeat(40);
const pullRequest = (over = {}) => ({
  pullRequestId: 7, status: 'active', targetRefName: 'refs/heads/release/1', lastMergeSourceCommit: { commitId: SHA },
  repository: { name: 'repo', webUrl: 'https://dev.azure.com/org/My%20Project/_git/repo', project: { name: 'My Project' } }, ...over
});
const mapped = (id, value) => mapOutput(JSON.stringify(value), MANIFEST.capabilities[id].parse);

describe('the repository comes from the origin URL', () => {
  const expected = { organization: 'https://dev.azure.com/org', project: 'My Project', name: 'repo' };
  test.each([
    [URL_, expected],
    ['https://user@dev.azure.com/org/My%20Project/_git/repo', expected],
    ['git@ssh.dev.azure.com:v3/org/My%20Project/repo', expected],
    ['org@vs-ssh.visualstudio.com:v3/org/My%20Project/repo', expected],
    ['https://dev.azure.com/org/_git/repo', { ...expected, project: 'repo' }],
    ['https://org.visualstudio.com/DefaultCollection/My%20Project/_git/repo', { ...expected, organization: 'https://org.visualstudio.com' }]
  ])('%s', (url, repository) => expect(parseRepository(url)).toEqual(repository));

  test.each(['https://github.com/o/r', 'https://dev.azure.com.evil.example/org/p/_git/r', '', undefined])('%p is refused', (url) => {
    expect(() => parseRepository(url)).toThrow(/not one Azure DevOps uses/);
  });
});

describe('head', () => {
  test('gives the gate what it checks, in every output the contract names', async () => {
    const calls = [];
    const result = await main(['head', URL_, '7'], async (args) => { calls.push(args); return pullRequest(); });
    expect(calls).toEqual([['repos', 'pr', 'show', '--id', '7', '--organization', 'https://dev.azure.com/org']]);
    expect(result).toEqual({ id: '7', repository: 'My Project/repo', url: `${URL_}/pullrequest/7`, state: 'open', baseBranch: 'release/1', headSha: SHA });
    expect(mapped('host.change-request-head', result)).toEqual(result);
    expect(Object.keys(result).sort()).toEqual([...HOST.capabilities['host.change-request-head'].outputs].sort());
  });

  test.each([
    ['another repository', { repository: { name: 'other', project: { name: 'My Project' } } }, /belongs to My Project\/other/],
    ['another project', { repository: { name: 'repo', project: { name: 'Other' } } }, /belongs to Other\/repo/],
    ['no head commit', { lastMergeSourceCommit: null }, /no head commit/],
    ['an unknown status', { status: 'new' }, /unknown pull request status/]
  ])('refuses a pull request with %s', async (_name, over, message) => {
    await expect(main(['head', URL_, '7'], async () => pullRequest(over))).rejects.toThrow(message);
  });
});

describe('commit statuses', () => {
  test('are listed newest first, with a context that reads back as written', async () => {
    const value = [
      { id: 1, state: 'pending', description: 'a', context: { genre: 'ensemble-status', name: 'ensemble/local-ci' } },
      { id: 3, state: 'failed', description: 'c', context: { genre: 'ensemble-status', name: 'ensemble/local-ci' } },
      { id: 2, state: 'succeeded', context: { genre: 'build', name: 'ci' } }
    ];
    const result = await main(['list', URL_, SHA], async () => ({ value }));
    expect(result.items).toEqual([
      { id: 3, context: 'ensemble/local-ci', state: 'failure', description: 'c' },
      { id: 2, context: 'build/ci', state: 'success', description: '' },
      { id: 1, context: 'ensemble/local-ci', state: 'pending', description: 'a' }
    ]);
    expect(mapped('host.commit-status-list', result)).toEqual(result);
  });

  test('a state the gate does not know is never a success, and a missing list is an error', async () => {
    const odd = { id: 1, state: 'notApplicable', context: { genre: 'g', name: 'n' } };
    expect((await main(['list', URL_, SHA], async () => ({ value: [odd] }))).items[0].state).toBe('notApplicable');
    await expect(main(['list', URL_, SHA], async () => ({}))).rejects.toThrow(/not a list/);
  });

  test.each([['success', 'succeeded'], ['failure', 'failed'], ['pending', 'pending'], ['error', 'error']])('%s is posted as %s and the request file is removed', async (state, azure) => {
    let file;
    let body;
    const result = await main(['create', URL_, SHA, state, 'ensemble/local-ci', 'text', 'https://example.com/7'], async (args) => {
      expect(args).toEqual(expect.arrayContaining(['project=My Project', 'repositoryId=repo', `commitId=${SHA}`, 'POST']));
      file = args[args.indexOf('--in-file') + 1];
      body = JSON.parse(fs.readFileSync(file, 'utf8'));
      return { id: 9, ...body };
    });
    expect(body).toMatchObject({ state: azure, description: 'text', targetUrl: 'https://example.com/7' });
    expect(result).toEqual({ id: 9, context: 'ensemble/local-ci', state, description: 'text' });
    expect(mapped('host.commit-status-create', result)).toEqual(result);
    expect(fs.existsSync(file)).toBe(false);
  });

  test.each([[['create', URL_, 'abc', 'success', 'c', 'd']], [['create', URL_, SHA, 'constructor', 'c', 'd']], [['list', URL_, 'main']], [['delete', URL_, SHA]]])('%j is refused before az runs', async (args) => {
    const run = jest.fn();
    await expect(main(args, run)).rejects.toThrow();
    expect(run).not.toHaveBeenCalled();
  });
});
