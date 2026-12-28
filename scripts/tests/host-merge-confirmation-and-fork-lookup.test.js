'use strict';

/**
 * Follow-ups to the review of #783.
 *
 *   - A merge is confirmed only by `merged`. Azure DevOps used to report a completed and an
 *     abandoned pull request both as `closed`, so an abandoned one passed as merged and its
 *     source branch was deleted.
 *   - A host whose merge returns no state (GitHub) is not polled: its success is the confirmation.
 *   - Looking a branch's pull request up by name also returns a fork's branch of the same name, so
 *     the items say which repository they come from.
 */

const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');

const ROOT = path.resolve(__dirname, '..', '..');
const { mapOutput } = require(path.join(ROOT, 'packages', 'development', 'lib', 'toolchain', 'mapping.js'));
const read = (...parts) => fs.readFileSync(path.join(ROOT, ...parts), 'utf8');

const HOST = yaml.load(read('packages', 'development', 'toolchain', 'categories', 'host.yaml'));
const GITHUB = yaml.load(read('packages', 'git', 'skills', 'adapter-host-github', 'adapter.yaml'));
const AZURE_DIR = ['packages', 'infrastructure', 'skills', 'adapter-host-azure-devops'];
const AZURE = yaml.load(read(...AZURE_DIR, 'adapter.yaml'));
const PR_MERGE = read('packages', 'git', 'skills', 'ensemble-pr-merge', 'SKILL.md');
const PHASE_4 = read('packages', 'development', 'skills', 'ensemble-fix-issue', 'references', 'phase-4-validation-and-delivery.md');

const STATUS_MAPS = [
  ['create', AZURE.capabilities['host.change-request-create'].parse.statusMap],
  ['view', AZURE.capabilities['host.change-request-view'].parse.statusMap],
  ['merge', AZURE.capabilities['host.change-request-merge'].parse.statusMap],
  ['list', AZURE.capabilities['host.change-request-list'].parse.arrayMap.items.item.state.statusMap]
];

describe('only a merged change request reads as merged', () => {
  test.each(STATUS_MAPS)('azure-devops %s: completed is merged, abandoned is closed', (_name, statusMap) => {
    expect(statusMap).toMatchObject({ completed: 'merged', abandoned: 'closed' });
  });

  test('github: MERGED is merged, CLOSED is closed', () => {
    expect(GITHUB.capabilities['host.change-request-view'].parse.statusMap).toMatchObject({ MERGED: 'merged', CLOSED: 'closed' });
  });

  test('the contract says what the states mean, and that no state is allowed', () => {
    const { description } = HOST.capabilities['host.change-request-merge'];
    expect(description).toContain('only `merged` means merged: `closed` is closed without merging');
    expect(description).toMatch(/An adapter whose tool prints no state returns none/);
  });

  test('pr-merge accepts merged or no state, never closed', () => {
    const step = PR_MERGE.split('\n').find((line) => line.startsWith('- Merge: run'));
    expect(step).toContain('ok:true with no state is merged; with any state but merged, re-run host.change-request-view');
    expect(step).not.toMatch(/\bclosed\b/);
    // the case that rule is for: GitHub's merge declares no parse block, so its result has no state
    expect(GITHUB.capabilities['host.change-request-merge'].parse).toBeUndefined();
  });
});

describe('a fork\'s pull request for a branch of the same name', () => {
  const list = GITHUB.capabilities['host.change-request-list'];
  const row = (id, state, repository) => [id, `https://github.com/example/repo/pull/${id}`, state, 'dev', 'feature/x', repository];

  test('github items carry the repository their head branch is in', () => {
    const { items } = mapOutput(JSON.stringify([row('9', 'OPEN', 'someone/repo'), row('7', 'MERGED', 'example/repo'), row('5', 'CLOSED', '/')]), list.parse);
    expect(items.map((item) => [item.id, item.headRepository])).toEqual([['9', 'someone/repo'], ['7', 'example/repo'], ['5', '/']]);
  });

  test.each([['default', list.run], ['headBranch', list.variants.headBranch['*']]])('the %s list asks gh for the head repository', (_name, run) => {
    expect(run[run.indexOf('--json') + 1].split(',')).toEqual(expect.arrayContaining(['headRepositoryOwner', 'headRepository']));
  });

  test('the contract and the fix-issue recovery step both compare it', () => {
    expect(HOST.capabilities['host.change-request-list'].description).toContain('`headRepository` (`owner/name`)');
    expect(PHASE_4).toContain("keep items for <branch> whose headRepository, if given, is origin's; prefer open");
  });
});

describe('the Azure DevOps adapter says which fixtures are real', () => {
  test('nothing still says every fixture is synthetic or that there is no az', () => {
    const skill = read(...AZURE_DIR, 'SKILL.md');
    expect(skill).not.toMatch(/every fixture/);
    expect(skill).not.toMatch(/no `az`\s+binary/i);
    expect(skill).toMatch(/one is real CLI output/);
  });
});
