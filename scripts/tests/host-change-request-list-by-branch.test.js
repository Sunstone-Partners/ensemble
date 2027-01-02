'use strict';

/**
 * Finding the change request for a branch (issue #777).
 *
 * `ensemble-fix-issue` looked a pull request up with `host.change-request-view --arg id=<branch>`.
 * That works on GitHub, where `gh pr view` takes a branch, and fails on Azure DevOps, where
 * `az repos pr show --id` takes a number. The lookup is now `host.change-request-list` with the
 * optional `headBranch` input, which both shipped adapters implement as a catch-all variant.
 *
 * The argv is built by the real `buildArgv` from each real manifest. The commands themselves
 * were run against live repositories: the GitHub one for an open, a merged and an unknown
 * branch, the Azure DevOps one for a completed pull request and an unknown branch.
 */

const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');

const ROOT = path.resolve(__dirname, '..', '..');
const { buildArgv } = require(path.join(ROOT, 'packages', 'development', 'lib', 'toolchain', 'runner.js'));
const { mapOutput } = require(path.join(ROOT, 'packages', 'development', 'lib', 'toolchain', 'mapping.js'));

const read = (...parts) => fs.readFileSync(path.join(ROOT, ...parts), 'utf8');
const HOST = yaml.load(read('packages', 'development', 'toolchain', 'categories', 'host.yaml'));
const GITHUB = yaml.load(read('packages', 'git', 'skills', 'adapter-host-github', 'adapter.yaml'));
const AZURE = yaml.load(read('packages', 'infrastructure', 'skills', 'adapter-host-azure-devops', 'adapter.yaml'));
const PHASE_4 = read('packages', 'development', 'skills', 'ensemble-fix-issue', 'references', 'phase-4-validation-and-delivery.md');

/** The manifest's `${name}` placeholders in the form `buildArgv` takes. */
const translate = (template) => template.map((word) => word.replace(/\$\{([A-Za-z0-9_.-]+)\}/g, '{$1}'));

function argvFor(manifest, args) {
  const cap = manifest.capabilities['host.change-request-list'];
  const variants = Object.fromEntries(
    Object.entries(cap.variants || {}).map(([selector, map]) => [selector, Object.fromEntries(Object.entries(map).map(([key, run]) => [key, translate(run)]))])
  );
  return buildArgv(translate(cap.run), args, { inputs: {}, variants });
}

describe('the host contract', () => {
  const list = HOST.capabilities['host.change-request-list'];

  test('headBranch is an input of the existing list capability, which stays required and read-only', () => {
    expect(list.inputs).toEqual(['filter', 'headBranch']);
    expect(list).toMatchObject({ required: true, sideEffect: false, outputs: ['items'] });
    expect(list.description).toMatch(/ANY state whose head is that branch/);
  });

  test('the contract version is unchanged and the capability set is the known one', () => {
    expect(HOST.version).toBe('1.0');
    expect(Object.keys(HOST.capabilities)).toHaveLength(12);
  });
});

describe.each([
  ['github', GITHUB, ['gh', 'pr', 'list', '--head', 'feature/x', '--state', 'all']],
  ['azure-devops', AZURE, ['az', 'repos', 'pr', 'list', '--source-branch', 'feature/x', '--status', 'all']]
])('%s: host.change-request-list', (_name, manifest, expectedStart) => {
  const cap = manifest.capabilities['host.change-request-list'];

  test('with headBranch, lists that branch in every state', () => {
    const argv = argvFor(manifest, { headBranch: 'feature/x' });
    expect(argv.slice(0, expectedStart.length)).toEqual(expectedStart);
  });

  test('the branch is one argv element, whatever is in it', () => {
    const branch = 'fix/a b;$(x)&|"q"';
    expect(argvFor(manifest, { headBranch: branch }).filter((word) => word.includes('a b'))).toEqual([branch]);
  });

  test('without headBranch the argv is the default list, unchanged', () => {
    expect(argvFor(manifest, {})).toEqual(cap.run);
    expect(cap.run.join(' ')).not.toMatch(/--head\b|--source-branch|all/);
  });

  test('a branch that looks like a flag is refused', () => {
    expect(() => argvFor(manifest, { headBranch: '--state' })).toThrow(expect.objectContaining({ code: 'INVALID_ARG' }));
  });

  test('the variant selects the same fields as the default list, so one parse block serves both', () => {
    // Azure DevOps leaves pull requests from forks out of the lookup by branch; the fields are the same.
    const tail = (run) => run.slice(run.findIndex((word) => word === '--json' || word === '--query')).map((word) => word.replace('[?forkSource == null].', '[].'));
    expect(tail(cap.variants.headBranch['*'])).toEqual(tail(cap.run));
  });

  test('the subcommand is one the allowlist already has', () => {
    const allowed = manifest.allowlist.find((entry) => entry.bin === cap.run[0]).sub;
    expect(allowed).toContain(manifest === GITHUB ? 'pr list' : 'repos pr list');
  });
});

describe('what the lookup returns', () => {
  test('github: an open and a merged pull request for a branch, as the live command printed them', () => {
    const stdout = JSON.stringify([
      ['783', 'https://github.com/example/repo/pull/783', 'OPEN', 'dev', 'feature/x', 'example/repo'],
      ['705', 'https://github.com/example/repo/pull/705', 'MERGED', 'dev', 'feature/x', 'example/repo']
    ]);
    const { items } = mapOutput(stdout, GITHUB.capabilities['host.change-request-list'].parse);
    expect(items.map((item) => [item.id, item.state, item.headBranch])).toEqual([['783', 'open', 'feature/x'], ['705', 'merged', 'feature/x']]);
  });

  test('azure-devops: a completed pull request is returned as merged', () => {
    const stdout = JSON.stringify([['42', 'https://dev.azure.com/o/p/_apis/git/repositories/r/pullRequests/42', 'completed', 'refs/heads/feature/x', 'refs/heads/main']]);
    const { items } = mapOutput(stdout, AZURE.capabilities['host.change-request-list'].parse);
    expect(items).toEqual([expect.objectContaining({ id: '42', state: 'merged', headBranch: 'refs/heads/feature/x' })]);
  });

  test.each([['github', GITHUB], ['azure-devops', AZURE]])('%s: an unknown branch is an empty list, not an error', (_name, manifest) => {
    expect(mapOutput('[]', manifest.capabilities['host.change-request-list'].parse)).toEqual({ items: [] });
  });
});

describe('ensemble-fix-issue phase 4', () => {
  const PATTERN = new RegExp(PHASE_4.match(/only a value matching (\S+) counts/)[1]);

  test('no step looks a pull request up by passing a branch as an id', () => {
    expect(PHASE_4).not.toMatch(/change-request-view --arg id=<branch>/);
    expect(PHASE_4.match(/host\.change-request-list --arg headBranch=<branch>/g)).toHaveLength(2);
  });

  test.each([
    'https://github.com/example/repo/pull/783',
    'https://dev.azure.com/org/project/_git/repo/pullrequest/42',
    'https://org.visualstudio.com/project/_git/repo/pullrequest/42',
    'https://dev.azure.com/org/guid/_apis/git/repositories/guid/pullRequests/42'
  ])('%s counts as a pull request URL', (url) => {
    expect(PATTERN.test(url)).toBe(true);
  });

  test.each([
    'undefined',
    'pr:undefined',
    'https://github.com/example/repo/issues/783',
    'https://github.com/example/repo/pull/',
    'https://github.com/example/repo/pull/783/files',
    'https://dev.azure.com/org/project/_git/repo',
    'github.com/example/repo/pull/783'
  ])('%s does not', (value) => {
    expect(PATTERN.test(value)).toBe(false);
  });
});
