'use strict';

/**
 * Three defects in `adapter-host-azure-devops` found by running it against a real Azure DevOps
 * repository:
 *
 *   #776  `method=squash` completed with a merge commit, because its argv had no `--squash`
 *   #778  a successful merge reported `state: open`, because completion is asynchronous
 *   #779  `url` was the REST address, not the pull request's page
 *
 * The `--query` expressions are evaluated here by a small stand-in for the two JMESPath forms
 * they use, so the test needs no `az`. The expressions themselves were also run through the
 * Azure CLI's own JMESPath library and, for `show` and `list`, against a live repository.
 */

const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');

const ROOT = path.resolve(__dirname, '..', '..');
const ADAPTER_DIR = path.join(ROOT, 'packages', 'infrastructure', 'skills', 'adapter-host-azure-devops');
const MANIFEST = yaml.load(fs.readFileSync(path.join(ADAPTER_DIR, 'adapter.yaml'), 'utf8'));
const SKILL = fs.readFileSync(path.join(ADAPTER_DIR, 'SKILL.md'), 'utf8');
const README = fs.readFileSync(path.join(ADAPTER_DIR, 'fixtures', 'README.md'), 'utf8');
const CAPTURED_HELP = fs.readFileSync(path.join(ADAPTER_DIR, 'fixtures', 'az-repos-pr-update-help.captured.txt'), 'utf8');
const SYNTHETIC_HELP = fs.readFileSync(path.join(ADAPTER_DIR, 'fixtures', 'az-repos-pr-help.txt'), 'utf8');
const SHOW_SAMPLE = JSON.parse(fs.readFileSync(path.join(ADAPTER_DIR, 'fixtures', 'az-repos-pr-show.sample.json'), 'utf8'));
const PR_MERGE_SKILL = fs.readFileSync(path.join(ROOT, 'packages', 'git', 'skills', 'ensemble-pr-merge', 'SKILL.md'), 'utf8');
const COPIES = [
  path.join(ROOT, 'packages', 'pi', 'skills', 'adapter-host-azure-devops', 'adapter.yaml'),
  path.join(ROOT, 'packages', 'codex', '.codex', 'skills', 'adapter-host-azure-devops', 'adapter.yaml')
];

const { mapOutput } = require(path.join(ROOT, 'packages', 'development', 'lib', 'toolchain', 'mapping.js'));

const URL_EXPRESSION = "(repository.webUrl && join('', [repository.webUrl, '/pullrequest/', to_string(pullRequestId)])) || url";
const capability = (id) => MANIFEST.capabilities[id];
const queryOf = (run) => run[run.indexOf('--query') + 1];

/** The url element of the query, as JMESPath evaluates it: `&&` and `||` treat null and '' as false. */
function urlElement(pullRequest) {
  const webUrl = pullRequest.repository && pullRequest.repository.webUrl;
  return (webUrl && `${webUrl}/pullrequest/${pullRequest.pullRequestId}`) || pullRequest.url;
}

describe('#779: url is the pull request\'s page', () => {
  test.each([
    ['host.change-request-create', ''],
    ['host.change-request-view', ''],
    ['host.change-request-list', '[].']
  ])('%s selects the guarded web address in the url position', (id, prefix) => {
    expect(queryOf(capability(id).run)).toBe(`${prefix}[to_string(pullRequestId), ${URL_EXPRESSION}, status, sourceRefName, targetRefName]`);
  });

  test('no capability joins on webUrl without the guard: a missing webUrl would be an error after the side effect', () => {
    for (const [id, cap] of Object.entries(MANIFEST.capabilities)) {
      const templates = [cap.run, ...Object.values((cap.variants && cap.variants.method) || {})];
      for (const run of templates) {
        const query = run.includes('--query') ? queryOf(run) : '';
        if (query.includes('join(')) expect(`${id}: ${query}`).toContain('repository.webUrl && join(');
        expect(query).not.toContain('{');
      }
    }
  });

  test('the sample pull request maps to its web page through the real view parse block', () => {
    const flattened = [String(SHOW_SAMPLE.pullRequestId), urlElement(SHOW_SAMPLE), SHOW_SAMPLE.status, SHOW_SAMPLE.sourceRefName, SHOW_SAMPLE.targetRefName];
    const mapped = mapOutput(JSON.stringify(flattened), capability('host.change-request-view').parse);
    expect(mapped.url).toBe('https://dev.azure.com/sunstone-partners/ensemble/_git/ensemble/pullrequest/42');
    expect(mapped.url).not.toContain('_apis');
  });

  test.each([
    ['no repository object', undefined],
    ['a repository without webUrl, as `pr list` returns', { name: 'ensemble' }],
    ['a null webUrl', { webUrl: null }],
    ['an empty webUrl', { webUrl: '' }]
  ])('with %s the REST address is kept, not an error', (_case, repository) => {
    expect(urlElement({ ...SHOW_SAMPLE, repository })).toBe(SHOW_SAMPLE.url);
  });

  test('SKILL.md says where the web page is available and where it is not', () => {
    expect(SKILL).toMatch(/`az repos pr list` does not\s+return it/);
    expect(SKILL).toMatch(/`az repos pr create` returns\s+`webUrl` too/);
  });
});

describe('#776: method=squash squashes', () => {
  const merge = capability('host.change-request-merge');

  test('the squash variant is the base argv plus --squash true', () => {
    const squash = merge.variants.method.squash;
    expect(squash).not.toEqual(merge.run);
    expect(squash.filter((word) => !['--squash', 'true'].includes(word))).toEqual(merge.run);
    expect(squash.slice(squash.indexOf('--squash'), squash.indexOf('--squash') + 2)).toEqual(['--squash', 'true']);
    expect(squash.indexOf('--squash')).toBeLessThan(squash.indexOf('--query'));
  });

  test('an omitted method passes no strategy flag, and squash and merge are the only methods', () => {
    expect(merge.run).not.toContain('--squash');
    expect(Object.keys(merge.variants.method)).toEqual(['squash', 'merge']);
  });

  test('every flag the merge passes is in the help captured from the real CLI', () => {
    const flags = merge.variants.method.squash.filter((word) => word.startsWith('--'));
    expect(flags).toEqual(['--id', '--status', '--squash', '--query', '--output']);
    for (const flag of flags) expect(CAPTURED_HELP).toMatch(new RegExp(`^\\s+${flag}\\b`, 'm'));
    expect(CAPTURED_HELP).toMatch(/--squash\s+: Squash the commits[\s\S]*?Allowed values: false, true\./);
    expect(CAPTURED_HELP).toMatch(/--status\s+: [\s\S]*?Allowed values: abandoned, active,\s+completed\./);
  });

  test('the synthetic help no longer leaves --squash out, and the README says which fixture is real', () => {
    expect(SYNTHETIC_HELP).toMatch(/^\s+--squash\s+:/m);
    expect(README).toContain('az-repos-pr-update-help.captured.txt');
    expect(README).toMatch(/unedited output of `az repos pr update --help`/);
  });

  test('nothing still says the CLI has no squash flag', () => {
    const manifestText = fs.readFileSync(path.join(ADAPTER_DIR, 'adapter.yaml'), 'utf8');
    for (const text of [manifestText, SKILL]) {
      expect(text).not.toMatch(/no squash\/merge\/rebase flag/i);
      expect(text).not.toMatch(/NO squash/);
    }
    expect(SKILL).toMatch(/Confirmed live:\s+`squash` gives one single-parent commit/);
  });
});

describe('#778: a merge that is still completing is not reported as open', () => {
  const parse = capability('host.change-request-merge').parse;

  test('an accepted completion that still says active maps to merging', () => {
    expect(mapOutput(JSON.stringify(['42', 'active']), parse)).toEqual({ id: '42', state: 'merging' });
  });

  test('a completed pull request maps to merged, and an abandoned one to closed', () => {
    expect(mapOutput(JSON.stringify(['42', 'completed']), parse).state).toBe('merged');
    expect(mapOutput(JSON.stringify(['42', 'abandoned']), parse).state).toBe('closed');
  });

  test('an unknown status still fails closed', () => {
    expect(() => mapOutput(JSON.stringify(['42', 'queued']), parse)).toThrow(expect.objectContaining({ code: 'BAD_OUTPUT' }));
  });

  test('view, create and list still map active to open', () => {
    expect(capability('host.change-request-view').parse.statusMap.active).toBe('open');
    expect(capability('host.change-request-create').parse.statusMap.active).toBe('open');
    expect(capability('host.change-request-list').parse.arrayMap.items.item.state.statusMap.active).toBe('open');
  });

  test('pr-merge confirms a merge that returns any state but merged before it goes on', () => {
    const step = PR_MERGE_SKILL.split('\n').find((line) => line.startsWith('- Merge: run'));
    expect(step).toMatch(/Unless the result's state is merged, run host\.change-request-view until it is \(5 tries, 3s apart\); still unmerged: report it incomplete and HALT\./);
    const lines = PR_MERGE_SKILL.split('\n');
    expect(lines.indexOf(step)).toBeLessThan(lines.findIndex((line) => line.startsWith('- Run the sweep AFTER merging')));
  });

  test('SKILL.md documents the state and what is unobserved', () => {
    expect(SKILL).toContain('reports `state: merging`, not the final state');
    expect(SKILL).toMatch(/a zero exit does not mean merged/);
    expect(SKILL).toMatch(/An unmet policy has not been observed/);
  });
});

describe('generated copies', () => {
  test.each(COPIES)('%s matches the source manifest', (copy) => {
    expect(yaml.load(fs.readFileSync(copy, 'utf8'))).toEqual(MANIFEST);
  });
});
