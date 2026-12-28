'use strict';

/**
 * Follow-ups to the review of #783.
 *
 *   - A merge is confirmed only by `merged`. Azure DevOps used to report a completed and an
 *     abandoned pull request both as `closed`, so an abandoned one passed as merged and its
 *     source branch was deleted.
 *   - A host whose merge returns no state (GitHub) may only have queued it, so the state is read back.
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
    expect(description).toMatch(/prints no state returns none: its\s+success says the merge was accepted/);
  });

  test('pr-merge reads the state back unless the merge itself reported merged', () => {
    const step = PR_MERGE.split('\n').find((line) => line.startsWith('- Merge: run'));
    expect(step).toContain('Unless the result\'s state is merged, run host.change-request-view until it is (5 tries, 3s apart); still unmerged: report it incomplete and HALT');
    expect(step).not.toMatch(/\bclosed\b/);
    // GitHub's merge declares no parse block, so its result never has a state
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
    expect(PHASE_4).toContain("keep items for <branch>; drop any whose headRepository is present but not origin's (`/` too); prefer open");
  });
});

describe('each adapter\'s own parse block, run on its output', () => {
  const row = (id, status) => [id, `https://dev.azure.com/org/project/_git/repo/pullrequest/${id}`, status, 'refs/heads/feature/x', 'refs/heads/main'];
  const parsed = (adapter, capability, value) => mapOutput(JSON.stringify(value), adapter.capabilities[capability].parse);

  test.each([['active', 'open'], ['completed', 'merged'], ['abandoned', 'closed']])('azure-devops %s reads as %s', (raw, state) => {
    expect(parsed(AZURE, 'host.change-request-view', row('7', raw)).state).toBe(state);
    expect(parsed(AZURE, 'host.change-request-list', [row('7', raw)]).items[0].state).toBe(state);
  });

  test('github: the recorded list output maps to items that name their repository', () => {
    const recorded = JSON.parse(read('packages', 'git', 'skills', 'adapter-host-github', 'fixtures', 'gh-pr-list.json'));
    const { items } = parsed(GITHUB, 'host.change-request-list', recorded);
    expect(items.length).toBeGreaterThan(0);
    for (const item of items) expect(item.headRepository).toMatch(/^[\w.-]*\/[\w.-]*$/);
  });

  test('azure-devops leaves a fork\'s pull request out of the lookup by branch', () => {
    const run = AZURE.capabilities['host.change-request-list'].variants.headBranch['*'];
    expect(run[run.indexOf('--query') + 1]).toMatch(/^\[\?forkSource == null\]\./);
  });
});

describe('the eval stand-ins for gh answer the list call the adapter makes', () => {
  const run = GITHUB.capabilities['host.change-request-list'].run;
  const jq = run[run.indexOf('--jq') + 1];
  const stubs = fs.readdirSync(path.join(ROOT, 'evals', 'skills'))
    .map((skill) => ['evals', 'skills', skill, 'fixture', 'bin', 'gh'])
    .filter((parts) => fs.existsSync(path.join(ROOT, ...parts)))
    .map((parts) => [parts[2], read(...parts)])
    .filter(([, text]) => text.includes('[.[] | [(.number'));

  test('the stand-ins were found', () => expect(stubs.length).toBeGreaterThan(0));
  test.each(stubs)('%s matches the current query', (_skill, text) => {
    expect(text.replace(/\\"/g, '"')).toContain(jq);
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
