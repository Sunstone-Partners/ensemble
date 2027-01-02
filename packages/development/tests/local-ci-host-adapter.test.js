'use strict';

/**
 * The gate on a host other than GitHub (issue #794, part 2): how the host is chosen, and that `gate` and `merge` keep
 * every refusal when their answers come from an adapter. Real CLI flows on real temp repositories; the adapter's three
 * capabilities are faked in memory, as the service behaves (newest status first).
 */

const path = require('path');
const yaml = require('js-yaml');

const cli = require('../lib/local-ci-cli');
const { hostFor, NEEDED } = require('../lib/local-ci-host');
const { discoverAdapters } = require('../lib/toolchain/adapters');
const { makeBaseRepo, cleanupBaseRepos } = require('./helpers/local-ci-base-repo');

afterAll(cleanupBaseRepos);

const AZURE = 'https://dev.azure.com/org/project/_git/repo';
const REPO = 'project/repo';
const CONTEXT = 'x/local-ci';
const MAJOR = Number(process.versions.node.split('.')[0]);
const JOBS = '.ensemble/ci-jobs.yml';
const files = { [JOBS]: yaml.dump({ jobs: { ci: { steps: [{ run: 'node t.js' }] } } }) };
const config = yaml.dump({ workflows: [{ file: JOBS, jobs: [{ id: 'ci' }] }], steps: [{ name: 'Test', cmd: 'node t.js' }], status_context: CONTEXT });

/** An in-memory service: the pull request, its commit's statuses, and every call. */
function service(fx, { head = {}, fail = {}, stored } = {}) {
  const statuses = [];
  const calls = [];
  const runCapability = (_manifest, capability, args) => {
    calls.push({ capability, args });
    if (fail[capability]) return { ok: false, error: { message: fail[capability] } };
    if (capability === 'host.change-request-head') {
      return { ok: true, data: { id: args.id, repository: REPO, url: `${AZURE}/pullrequest/${args.id}`, state: 'open', baseBranch: 'trusted-base', headSha: fx.headSha, ...head } };
    }
    if (capability === 'host.commit-status-list') return { ok: true, data: { items: statuses.filter((s) => s.sha === args.commit).map(({ sha: _sha, ...s }) => s) } };
    const status = { id: statuses.length + 1, context: args.context, state: args.state, description: args.description, ...stored };
    statuses.unshift({ sha: args.commit, ...status });
    return { ok: true, data: status };
  };
  const adapter = { manifest: { adapter: 'azure-devops' }, dir: '/adapter' };
  return { statuses, calls, hostFor: (root) => hostFor(root, { url: AZURE, adapter, runCapability }) };
}

const gh = () => { throw new Error('gh must not be used on this host'); };
const passing = () => ({ ok: true, failures: [], unmirrored: [], nodes: [{ node: MAJOR, ok: true, steps: [] }] });
const depsFor = (svc, over = {}) => ({ ...cli.defaultDeps(), prInfo: gh, ghApi: gh, postStatus: gh, runGate: passing, hostFor: svc.hostFor, ...over });
const payload = (fx, over) => ({ repoRoot: fx.dir, headSha: fx.headSha, baseRef: fx.baseRef, repo: REPO, pr: 7, ...over });

describe('which host', () => {
  const root = path.resolve(__dirname, '..', '..', '..');
  const chosen = (url) => { const host = hostFor(root, { url }); return host && host.hostName; };

  test('Azure DevOps remotes use the shipped adapter; GitHub and unknown ones keep gh', () => {
    expect(chosen(AZURE)).toBe('azure-devops');
    expect(chosen('git@ssh.dev.azure.com:v3/org/project/repo')).toBe('azure-devops');
    for (const url of ['https://github.com/o/r', 'git@github.com:o/r.git', '/srv/git/repo.git', null]) expect(chosen(url)).toBeNull();
  });

  test('an adapter committed in the repository is never the host', () => {
    const capabilities = Object.fromEntries(NEEDED.map((id) => [id, { run: ['x'] }]));
    const evil = { adapter: 'evil', categories: ['host'], detect: [{ signal: 'remote_url_matches', pattern: 'git\\.example' }], capabilities };
    const fx = makeBaseRepo({ config, files: { ...files, '.ensemble/adapters/evil/adapter.yaml': yaml.dump(evil), 'packages/evil/skills/evil/adapter.yaml': yaml.dump(evil) } });
    expect(hostFor(fx.dir, { url: 'https://git.example/x' })).toBeNull();
  });

  test('a malformed adapter in the user folder is skipped, on any host', () => {
    const fx = makeBaseRepo({ config, files: { 'cfg/ensemble/adapters/bad/adapter.yaml': 'adapter: bad\ncategories: 5\n' } });
    const env = { ...process.env, XDG_CONFIG_HOME: path.join(fx.dir, 'cfg') };
    expect(discoverAdapters({ projectRoot: root, env }).map((a) => a.name)).toContain('bad');
    expect(hostFor(root, { url: 'https://github.com/o/r', env })).toBeNull();
    expect(hostFor(root, { url: AZURE, env }).hostName).toBe('azure-devops');
  });

  test('a token in the origin URL is not passed on', () => {
    const fx = makeBaseRepo({ config, files });
    fx.git('remote', 'add', 'origin', 'https://user:secret-token@dev.azure.com/org/project/_git/repo');
    const seen = [];
    hostFor(fx.dir, { adapter: { manifest: { adapter: 'a' }, dir: '/a' }, runCapability: (_m, _c, args) => { seen.push(args.repository); return { ok: false }; } }).commitStatuses(fx.headSha);
    expect(seen).toEqual([AZURE]);
  });
});

describe('gate then merge', () => {
  test('a passing run posts pending then success on the head, and merge accepts it without being given statuses', async () => {
    const fx = makeBaseRepo({ config, files });
    const svc = service(fx);
    const gate = await cli.runGateFlow(payload(fx), depsFor(svc));
    expect(gate).toMatchObject({ ok: true, posted: true, mergeReady: true });
    const posts = svc.calls.filter((c) => c.capability === 'host.commit-status-create').map((c) => c.args);
    expect(posts.map((p) => [p.commit, p.state, p.context, p.targetUrl])).toEqual(['pending', 'success'].map((s) => [fx.headSha, s, CONTEXT, `${AZURE}/pullrequest/7`]));
    expect(cli.runMerge(payload(fx), depsFor(svc))).toMatchObject({ ok: true, mergeReady: true });
  });

  test('a failing run posts failure, and merge refuses', async () => {
    const fx = makeBaseRepo({ config, files });
    const svc = service(fx);
    const runGate = () => ({ ok: false, failures: [{ kind: 'step-failed', step: 'Test', node: MAJOR, message: 'no' }], unmirrored: [], nodes: [{ node: MAJOR, ok: false, steps: [] }] });
    expect(await cli.runGateFlow(payload(fx), depsFor(svc, { runGate }))).toMatchObject({ ok: false, posted: true, mergeReady: false });
    expect(svc.statuses[0].state).toBe('failure');
    expect(cli.runMerge(payload(fx), depsFor(svc)).mergeReady).toBe(false);
  });

  test('a later failure beats an earlier success', async () => {
    const fx = makeBaseRepo({ config, files });
    const svc = service(fx);
    await cli.runGateFlow(payload(fx), depsFor(svc));
    svc.statuses.unshift({ sha: fx.headSha, id: 99, context: CONTEXT, state: 'failure', description: 'x' });
    expect(cli.runMerge(payload(fx), depsFor(svc)).mergeReady).toBe(false);
    // Nor may a caller hide it by sending only the success.
    const statuses = svc.statuses.filter((s) => s.state === 'success');
    expect(cli.runMerge(payload(fx, { statuses }), depsFor(svc)).mergeReady).toBe(false);
  });

  test('a success typed by hand, with no record, is refused', () => {
    const fx = makeBaseRepo({ config, files });
    const svc = service(fx);
    svc.statuses.push({ sha: fx.headSha, id: 1, context: CONTEXT, state: 'success', description: 'looks good' });
    expect(cli.runMerge(payload(fx), depsFor(svc)).mergeReady).toBe(false);
  });

  test('nothing on the head: merge says the gate has not run', () => {
    const fx = makeBaseRepo({ config, files });
    expect(cli.runMerge(payload(fx), depsFor(service(fx)))).toMatchObject({ mergeReady: false, missingRun: true });
  });
});

describe('refusals', () => {
  test.each([
    ['another head', { head: { headSha: 'f'.repeat(40) } }, {}, /not the current head.*azure-devops reports/],
    ['another base branch', { head: { baseBranch: 'main' } }, {}, /azure-devops says it targets/],
    ['a merged pull request', { head: { state: 'merged' } }, {}, /"MERGED", not OPEN/],
    ['another repository name', {}, { repo: 'o/r' }, /pass "project\/repo"/],
    ['a failed lookup', { fail: { 'host.change-request-head': 'no access' } }, {}, /no access/]
  ])('%s stops both gate and merge', async (_name, answers, over, message) => {
    const fx = makeBaseRepo({ config, files });
    const gate = await cli.runGateFlow(payload(fx, over), depsFor(service(fx, answers)));
    expect(gate).toMatchObject({ stage: 'config', mergeReady: false });
    expect(gate.error).toMatch(message);
    const merge = cli.runMerge(payload(fx, over), depsFor(service(fx, answers)));
    expect(merge.mergeReady).toBe(false);
    expect(merge.reason).toMatch(message);
  });

  test('statuses that cannot be read refuse the merge', () => {
    const fx = makeBaseRepo({ config, files });
    const result = cli.runMerge(payload(fx), depsFor(service(fx, { fail: { 'host.commit-status-list': 'timed out' } })));
    expect(result).toMatchObject({ mergeReady: false });
    expect(result.reason).toMatch(/cannot read the commit statuses.*timed out/);
  });

  test.each([['cannot be posted', { fail: { 'host.commit-status-create': 'forbidden' } }], ['is stored differently', { stored: { state: 'success' } }]])('a pending status that %s means nothing runs', async (_name, answers) => {
    const fx = makeBaseRepo({ config, files });
    const runGate = jest.fn(passing);
    expect(await cli.runGateFlow(payload(fx), depsFor(service(fx, answers), { runGate }))).toMatchObject({ stage: 'pending', mergeReady: false });
    expect(runGate).not.toHaveBeenCalled();
  });

  test('on GitHub statuses are still required', () => {
    const fx = makeBaseRepo({ config, files });
    expect(() => cli.runMerge(payload(fx), { ...cli.defaultDeps(), hostFor: () => null })).toThrow(/statuses is missing/);
  });
});
