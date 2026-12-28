'use strict';

/**
 * The `docs-site` contract is neutral toward targets (issue #703, PRD-2026-367d7694 REQ-022).
 *
 * A project installs the fixture adapter for a minimal target (pages by key, nothing else)
 * as a project-local adapter and configures its own kinds and audiences. Documents are
 * validated by the document model and published through `toolchain-cli`, the real entry point.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const yaml = require('js-yaml');

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const FIXTURE = path.join(__dirname, 'fixtures', 'docs-site-minimal-target');
const CLI = path.join(REPO_ROOT, 'packages', 'development', 'lib', 'toolchain-cli.js');
const DOCUMENT_CLI = path.join(REPO_ROOT, 'packages', 'development', 'lib', 'docs-document.js');
const CONTRACT = path.join(REPO_ROOT, 'packages', 'development', 'toolchain', 'categories', 'docs-site.yaml');
const { DEFAULT_CONFIG } = require('../lib/docs-document');

let project;
let userConfigHome;

function node(args) {
  return spawnSync(process.execPath, args, {
    cwd: project,
    encoding: 'utf8',
    env: { ...process.env, XDG_CONFIG_HOME: userConfigHome, ENSEMBLE_NON_INTERACTIVE: '1' }
  });
}

function cli(...args) {
  return JSON.parse(node([CLI, ...args, '--json']).stdout);
}

function writeFile(relativePath, text) {
  const file = path.join(project, relativePath);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}

function writeDocument(key, frontMatter = {}) {
  const fields = { schemaVersion: '1.0', key, kind: 'runbook', audience: ['staff'], title: 'Restart the queue', ...frontMatter };
  return writeFile(`out/${key}.md`, `---\n${yaml.dump(fields)}---\n# Restart the queue\n\nStop it, then start it.\n`);
}

function upsert(runId, file, key) {
  return cli(
    'run', 'docs-site.upsert', '--run-id', runId,
    '--arg', 'project=unused', '--arg', `file=${file}`, '--arg', `key=${key}`, '--arg', 'kind=runbook',
    '--arg', 'contentHash=0f'
  );
}

function preflight() {
  return cli('preflight', '--require', 'docs-site.upsert', '--require', 'docs-site.list');
}

beforeEach(() => {
  project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'docs-site-minimal-')));
  userConfigHome = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'docs-site-minimal-user-')));

  fs.cpSync(FIXTURE, path.join(project, '.ensemble', 'adapters', 'minimal-target'), { recursive: true });
  writeFile('.ensemble/toolchain.yaml', 'docs-site: minimal-target\n');
  writeFile('.ensemble/docs.yaml', 'kinds:\n  - runbook\naudiences:\n  - staff\n');
  // A project-local adapter runs unattended only when the user's own configuration trusts it.
  fs.mkdirSync(path.join(userConfigHome, 'ensemble'));
  fs.writeFileSync(path.join(userConfigHome, 'ensemble', 'toolchain.yaml'), 'trustedRepoAdapters:\n  - minimal-target\n');
});

afterEach(() => {
  fs.rmSync(project, { recursive: true, force: true });
  fs.rmSync(userConfigHome, { recursive: true, force: true });
});

describe('the minimal target adapter', () => {
  const manifest = yaml.load(fs.readFileSync(path.join(FIXTURE, 'adapter.yaml'), 'utf8'));
  const contract = yaml.load(fs.readFileSync(CONTRACT, 'utf8'));

  test('implements exactly the capabilities the contract requires', () => {
    const required = Object.keys(contract.capabilities).filter((id) => contract.capabilities[id].required);
    expect(Object.keys(manifest.capabilities).sort()).toEqual(required.sort());
  });

  test('passes no project, kind or content hash to the target', () => {
    const argv = JSON.stringify(manifest.capabilities);
    for (const input of ['project', 'kind', 'contentHash']) {
      expect(argv).not.toContain(`\${${input}}`);
    }
  });

  test('is a valid adapter', () => {
    const result = node([CLI, 'validate', FIXTURE]);
    expect(result.stdout.trim()).toBe('ok');
    expect(result.status).toBe(0);
  });

  test('is the adapter the project resolves to', () => {
    expect(cli('resolve').data['docs-site']).toEqual({ adapter: 'minimal-target', source: 'project' });
  });
});

describe('publishing to a minimal target', () => {
  test('a document in the project\'s own vocabulary is valid and is published', () => {
    const file = writeDocument('restart-queue');
    expect(node([DOCUMENT_CLI, 'validate', file]).stdout.trim()).toBe('ok');

    const { ok, runId } = preflight();
    expect(ok).toBe(true);
    expect(upsert(runId, file, 'restart-queue')).toMatchObject({
      ok: true, adapter: 'minimal-target', data: { status: 'ok', key: 'restart-queue' }
    });

    const pages = JSON.parse(fs.readFileSync(path.join(project, 'minimal-site', 'pages.json'), 'utf8'));
    expect(pages['restart-queue']).toBe(fs.readFileSync(file, 'utf8'));
  });

  test('list reports each key with an empty content hash and nothing else', () => {
    const { runId } = preflight();
    upsert(runId, writeDocument('restart-queue'), 'restart-queue');
    upsert(runId, writeDocument('drain-queue'), 'drain-queue');

    expect(cli('run', 'docs-site.list', '--run-id', runId).data.documents).toEqual([
      { key: 'drain-queue', contentHash: '' },
      { key: 'restart-queue', contentHash: '' }
    ]);
  });

  test('publishing a key again replaces its page', () => {
    const { runId } = preflight();
    upsert(runId, writeDocument('restart-queue'), 'restart-queue');
    const revised = writeDocument('restart-queue', { title: 'Restart the queue safely' });
    upsert(runId, revised, 'restart-queue');

    const pages = JSON.parse(fs.readFileSync(path.join(project, 'minimal-site', 'pages.json'), 'utf8'));
    expect(Object.keys(pages)).toEqual(['restart-queue']);
    expect(pages['restart-queue']).toContain('Restart the queue safely');
  });
});

describe('the project\'s vocabulary replaces the shipped one', () => {
  test('no shipped kind or audience name is in the project\'s configuration', () => {
    expect(DEFAULT_CONFIG.kinds).not.toContain('runbook');
    expect(DEFAULT_CONFIG.audiences).not.toContain('staff');
  });

  test.each([
    ['kind', { kind: 'how-to' }, 'how-to'],
    ['audience', { audience: ['developer'] }, 'developer']
  ])('a shipped %s the project did not configure is rejected', (_field, frontMatter, name) => {
    const result = node([DOCUMENT_CLI, 'validate', writeDocument('restart-queue', frontMatter)]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(name);
  });
});

describe('a rule that belongs to the target stays with the target', () => {
  const longKey = 'restart-the-queue-after-a-failed-deploy';

  test('the document model accepts a key the target will refuse', () => {
    expect(node([DOCUMENT_CLI, 'validate', writeDocument(longKey)]).status).toBe(0);
  });

  test('the target refuses it and the refusal is reported', () => {
    const { runId } = preflight();
    const result = upsert(runId, writeDocument(longKey), longKey);

    expect(result.ok).toBe(false);
    expect(JSON.stringify(result.error)).toContain('does not accept a key longer than 24 characters');
    expect(fs.existsSync(path.join(project, 'minimal-site'))).toBe(false);
  });
});
