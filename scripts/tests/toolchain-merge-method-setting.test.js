'use strict';

/**
 * `adapters.<id>.mergeMethod` in `.ensemble/toolchain.yaml` (issue #787): an explicit `method`
 * wins, then the setting, then the adapter's own default, and a method the adapter does not
 * declare is refused before anything is spawned.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const yaml = require('js-yaml');

const ROOT = path.resolve(__dirname, '..', '..');
const LIB = path.join(ROOT, 'packages', 'development', 'lib', 'toolchain');
const { runCapability, runCapabilitySync } = require(path.join(LIB, 'runner.js'));
const { applyMergeMethod } = require(path.join(LIB, 'merge-method.js'));
const { resolveAdapterOverrides, parseToolchainConfigText } = require(path.join(LIB, 'config.js'));

const load = (...parts) => yaml.load(fs.readFileSync(path.join(ROOT, 'packages', ...parts, 'adapter.yaml'), 'utf8'));
const GITHUB = load('git', 'skills', 'adapter-host-github');
const AZURE = load('infrastructure', 'skills', 'adapter-host-azure-devops');
// The Azure DevOps manifest names a script by `${ADAPTER_DIR}`; the GitHub one ignores this.
const AZURE_DIR = path.join(ROOT, 'packages', 'infrastructure', 'skills', 'adapter-host-azure-devops');
const MERGE = 'host.change-request-merge';

const dirs = [];
afterAll(() => dirs.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));

/** A stub tool that prints its argv in the shape both merges accept, and the options to run it. */
function stub(bin, projectConfig) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'merge-method-setting-'));
  dirs.push(dir);
  const log = path.join(dir, 'argv.json');
  fs.writeFileSync(
    path.join(dir, bin),
    `#!/usr/bin/env node\nrequire('fs').writeFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)));\nprocess.stdout.write('["42","completed"]');\n`,
    { mode: 0o755 }
  );
  return {
    argv: () => (fs.existsSync(log) ? JSON.parse(fs.readFileSync(log, 'utf8')) : null),
    opts: { projectConfig, adapterDir: AZURE_DIR, parentEnv: { ...process.env, PATH: [dir, process.env.PATH].join(path.delimiter) } }
  };
}

const setting = (id, mergeMethod) => ({ adapters: { [id]: { mergeMethod } } });

describe('the setting', () => {
  test.each(['squash', 'merge', 'rebase'])('%s is accepted and returned for its own adapter only', (method) => {
    const projectConfig = parseToolchainConfigText(`adapters:\n  azure-devops:\n    mergeMethod: ${method}\n`, 'test');
    expect(resolveAdapterOverrides('azure-devops', { projectConfig }).mergeMethod).toBe(method);
    expect(resolveAdapterOverrides('github', { projectConfig })).toEqual({ statusMap: {}, statusNames: {} });
  });

  test('an unknown method is a configuration error', () => {
    expect(() => parseToolchainConfigText('adapters:\n  github:\n    mergeMethod: fast-forward\n', 'test')).toThrow(/mergeMethod/);
  });
});

describe('applyMergeMethod', () => {
  const apply = (over) => applyMergeMethod({ adapterId: 'azure-devops', capability: MERGE, cap: AZURE.capabilities[MERGE], args: { id: '42' }, ...over });

  test('fills in a missing method', () => {
    expect(apply({ mergeMethod: 'merge' })).toEqual({ args: { id: '42', method: 'merge' } });
  });

  test('an explicit method wins, even over a setting the adapter does not support', () => {
    const args = { id: '42', method: 'squash' };
    expect(apply({ mergeMethod: 'rebase', args })).toEqual({ args });
  });

  test('no setting, or another capability, changes nothing', () => {
    expect(apply({})).toEqual({ args: { id: '42' } });
    expect(apply({ mergeMethod: 'merge', capability: 'host.change-request-view' })).toEqual({ args: { id: '42' } });
  });

  test('an adapter with no method variants refuses instead of ignoring the setting', () => {
    const { envelope } = apply({ mergeMethod: 'merge', cap: { run: ['tool', 'merge'] } });
    expect(envelope.error).toMatchObject({ code: 'NOT_ALLOWED', message: expect.stringContaining('supported: none') });
  });
});

describe('through the runner', () => {
  test.each([['async', runCapability], ['sync', runCapabilitySync]])('%s: an unsupported setting is refused by name and nothing is spawned', async (_name, run) => {
    const az = stub('az', setting('azure-devops', 'rebase'));
    const result = await run(AZURE, MERGE, { id: '42' }, az.opts);
    expect(result.error.code).toBe('NOT_ALLOWED');
    expect(result.error.message).toContain("adapters.azure-devops.mergeMethod in .ensemble/toolchain.yaml is 'rebase'");
    expect(az.argv()).toBeNull();
  });

  // The stub is a shebang script, which Windows cannot start.
  const posix = process.platform === 'win32' ? test.skip : test;

  posix.each([
    ['azure-devops', AZURE, 'az', 'merge', {}, ['--squash', 'false']],
    ['azure-devops', AZURE, 'az', 'squash', {}, ['--squash', 'true']],
    ['azure-devops', AZURE, 'az', 'merge', { method: 'squash' }, ['--squash', 'true']],
    ['github', GITHUB, 'gh', 'merge', {}, ['--merge']],
    ['github', GITHUB, 'gh', 'rebase', {}, ['--rebase']],
    ['github', GITHUB, 'gh', 'merge', { method: 'squash' }, ['--squash']]
  ])('%s: with the setting, the tool gets the right flag (%#)', async (id, manifest, bin, method, args, flags) => {
    for (const run of [runCapability, runCapabilitySync]) {
      const tool = stub(bin, setting(id, method));
      expect((await run(manifest, MERGE, { id: '42', ...args }, tool.opts)).ok).toBe(true);
      expect(tool.argv().join(' ')).toContain(flags.join(' '));
    }
  });

  posix.each([['azure-devops', AZURE, 'az'], ['github', GITHUB, 'gh']])('%s: without the setting the command is the default one', async (_id, manifest, bin) => {
    const tool = stub(bin, null);
    expect((await runCapability(manifest, MERGE, { id: '42' }, tool.opts)).ok).toBe(true);
    expect(tool.argv()).toEqual(manifest.capabilities[MERGE].run.slice(1).map((word) => word.replace('${id}', '42')));
  });
});
