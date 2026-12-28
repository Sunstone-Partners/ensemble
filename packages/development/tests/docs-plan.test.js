'use strict';

/**
 * The publishing plan for generated documentation (issue #703, PRD-2026-367d7694 REQ-013 to
 * REQ-016, REQ-022). The last two groups run the plan against real adapters through
 * `toolchain-cli`: the shipped folder adapter, and the fixture for a minimal target.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const yaml = require('js-yaml');

const { buildPlan } = require('../lib/docs-plan');
const { parseDocument, contentHash } = require('../lib/docs-document');

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const PLAN_CLI = path.join(REPO_ROOT, 'packages', 'development', 'lib', 'docs-plan.js');
const CLI = path.join(REPO_ROOT, 'packages', 'development', 'lib', 'toolchain-cli.js');
const MINIMAL_TARGET = path.join(__dirname, 'fixtures', 'docs-site-minimal-target');
const WORK = path.join('.ensemble', 'state', 'docs');

const CATALOGUE = [{ dimension: 'tenant-setting', key: 'auth-mode', values: ['password', 'sso'] }];
const SSO_VARIANT = { id: 'sso-only', when: [{ dimension: 'tenant-setting', key: 'auth-mode', values: ['sso'] }] };
const SSO_BODY = '# Sign in\n\n<!-- variant:sso-only -->\nUse your company account.\n<!-- /variant:sso-only -->\n';

let project;
let userConfigHome;

function writeFile(relativePath, text) {
  const file = path.join(project, relativePath);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}

function writeDocument(key, frontMatter = {}, body = `# ${key}\n\nText.\n`) {
  const fields = { schemaVersion: '1.0', key, kind: 'how-to', audience: ['developer'], title: key, ...frontMatter };
  return writeFile(path.join(WORK, `${key}.md`), `---\n${yaml.dump(fields)}---\n${body}`);
}

function writeCatalogue() {
  return writeDocument('configuration', { kind: 'configuration', audience: ['operator'], catalogue: CATALOGUE });
}

function hashOf(key) {
  return contentHash(parseDocument(fs.readFileSync(path.join(project, WORK, `${key}.md`), 'utf8')));
}

function plan(published = [], describe) {
  return buildPlan({ dir: path.join(project, WORK), published, describe, projectRoot: project });
}

function actions(result) {
  return Object.fromEntries(result.documents.map((document) => [document.key, document.action]));
}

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

/** What the command does after the documents are written: list, plan, publish what changed. */
function publishRun() {
  const preflight = cli('preflight', '--require', 'docs-site.list', '--require', 'docs-site.upsert');
  const listed = node([CLI, 'run', 'docs-site.list', '--run-id', preflight.runId, '--arg', 'project=demo', '--json']);
  const listFile = writeFile(path.join(WORK, 'list.json'), listed.stdout);

  const planned = node([PLAN_CLI, '--dir', WORK, '--published', listFile]);
  const result = JSON.parse(planned.stdout);
  const failed = [];
  for (const document of result.documents.filter((entry) => entry.action !== 'unchanged')) {
    const published = cli(
      'run', 'docs-site.upsert', '--run-id', preflight.runId,
      '--arg', 'project=demo', '--arg', `file=${document.publishFile}`, '--arg', `key=${document.key}`,
      '--arg', `kind=${document.kind}`, '--arg', `contentHash=${document.contentHash}`
    );
    if (!published.ok) failed.push({ key: document.key, error: published.error });
  }
  return { plan: result, exit: planned.status, failed };
}

beforeEach(() => {
  project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'docs-plan-')));
  userConfigHome = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'docs-plan-user-')));
});

afterEach(() => {
  fs.rmSync(project, { recursive: true, force: true });
  fs.rmSync(userConfigHome, { recursive: true, force: true });
});

describe('classifying documents', () => {
  test('a key the target does not hold is created', () => {
    writeDocument('intro');
    expect(actions(plan())).toEqual({ intro: 'create' });
  });

  test('a key held with the same hash is unchanged', () => {
    writeDocument('intro');
    expect(actions(plan([{ key: 'intro', contentHash: hashOf('intro') }]))).toEqual({ intro: 'unchanged' });
  });

  test('a key held with a different hash is updated', () => {
    writeDocument('intro');
    expect(actions(plan([{ key: 'intro', contentHash: 'abc123' }]))).toEqual({ intro: 'update' });
  });

  test('a key held with no hash is updated, so a target that stores none is republished', () => {
    writeDocument('intro');
    expect(actions(plan([{ key: 'intro', contentHash: '' }]))).toEqual({ intro: 'update' });
  });

  test('each document carries the hash and the file to publish, with forward slashes', () => {
    writeDocument('intro');
    expect(plan().documents).toEqual([{
      key: 'intro', kind: 'how-to', action: 'create', contentHash: hashOf('intro'),
      file: '.ensemble/state/docs/intro.md', publishFile: '.ensemble/state/docs/intro.md', flattened: false
    }]);
  });

  test('the summary counts every class', () => {
    writeDocument('intro');
    writeDocument('setup');
    writeDocument('broken', { kind: 'no-such-kind' });
    const published = [
      { key: 'setup', contentHash: hashOf('setup') },
      { key: 'retired', contentHash: 'abc123' },
      { key: 'hand-written', contentHash: '' }
    ];
    expect(plan(published).summary).toEqual({ create: 1, update: 0, unchanged: 1, remove: 1, foreign: 1, omitted: 0, invalid: 1 });
  });
});

describe('documents the target holds and the run did not produce', () => {
  test('one published with a content hash is removed', () => {
    writeDocument('intro');
    expect(plan([{ key: 'retired', contentHash: 'abc123' }]).remove).toEqual([{ key: 'retired' }]);
  });

  test('one with no content hash was not published by this tool and is left alone', () => {
    writeDocument('intro');
    const result = plan([{ key: 'hand-written', contentHash: '' }, { key: 'older' }]);
    expect(result.remove).toEqual([]);
    expect(result.foreign).toEqual([{ key: 'hand-written' }, { key: 'older' }]);
  });

  test('one whose regeneration failed validation is not removed', () => {
    writeDocument('intro', { kind: 'no-such-kind' });
    const result = plan([{ key: 'intro', contentHash: 'abc123' }]);
    expect(result.remove).toEqual([]);
    expect(result.invalid).toHaveLength(1);
  });
});

describe('validation happens in the plan', () => {
  test('an invalid document is listed with its errors and is not planned', () => {
    writeDocument('intro');
    writeDocument('broken', { kind: 'no-such-kind' });
    const result = plan();
    expect(actions(result)).toEqual({ intro: 'create' });
    expect(result.invalid).toEqual([{ file: '.ensemble/state/docs/broken.md', key: 'broken', errors: [expect.stringContaining("'kind' is 'no-such-kind'")] }]);
  });

  test('a file that is not a document is invalid', () => {
    writeFile(path.join(WORK, 'notes.md'), 'No front matter here.\n');
    expect(plan().invalid).toEqual([{ file: '.ensemble/state/docs/notes.md', errors: [expect.any(String)] }]);
  });

  test('two files with the same key: one is published and the other is invalid', () => {
    writeDocument('intro');
    writeFile(path.join(WORK, 'intro-copy.md'), fs.readFileSync(path.join(project, WORK, 'intro.md'), 'utf8'));
    const result = plan();
    expect(result.documents).toHaveLength(1);
    expect(result.invalid[0].errors.join('\n')).toContain("key 'intro' is also used by");
  });

  test('the project\'s own kinds and audiences are the ones used', () => {
    writeFile('.ensemble/docs.yaml', 'kinds:\n  - runbook\naudiences:\n  - staff\n');
    writeDocument('restart', { kind: 'runbook', audience: ['staff'] });
    writeDocument('intro');
    const result = plan();
    expect(actions(result)).toEqual({ restart: 'create' });
    expect(result.invalid.map((entry) => entry.key)).toEqual(['intro']);
  });

  test('a kind withheld from an audience is rejected', () => {
    writeDocument('internals', { kind: 'architecture', audience: ['end-user'] });
    expect(plan().invalid[0].errors.join('\n')).toContain("withheld from audience 'end-user'");
  });

  test('a variant on a setting outside the catalogue is invalid', () => {
    writeCatalogue();
    const variant = { id: 'sso-only', when: [{ dimension: 'tenant-setting', key: 'login-style', values: ['sso'] }] };
    writeDocument('sign-in', { variants: [variant] }, SSO_BODY);
    const result = plan();
    expect(actions(result)).toEqual({ configuration: 'create' });
    expect(result.invalid[0].errors.join('\n')).toContain("tenant-setting 'login-style'");
  });

  test('a variant on a value outside the catalogue is planned with a warning', () => {
    writeCatalogue();
    const variant = { id: 'sso-only', when: [{ dimension: 'tenant-setting', key: 'auth-mode', values: ['saml'] }] };
    writeDocument('sign-in', { variants: [variant] }, SSO_BODY);
    const result = plan();
    expect(result.invalid).toEqual([]);
    expect(result.warnings).toEqual([expect.stringContaining("'saml'")]);
    expect(result.warnings[0]).toContain('.ensemble/state/docs/sign-in.md');
  });

  test('variants without any catalogue are invalid', () => {
    writeDocument('sign-in', { variants: [SSO_VARIANT] }, SSO_BODY);
    expect(plan().invalid[0].errors.join('\n')).toContain('no configuration catalogue');
  });

  test('two catalogues are both invalid', () => {
    writeCatalogue();
    writeDocument('settings', { kind: 'configuration', audience: ['operator'], catalogue: CATALOGUE });
    expect(plan().invalid.map((entry) => entry.key).sort()).toEqual(['configuration', 'settings']);
  });
});

describe('what the target says about itself', () => {
  beforeEach(() => {
    writeCatalogue();
    writeDocument('sign-in', { kind: 'user-guide', audience: ['end-user'], variants: [SSO_VARIANT] }, SSO_BODY);
  });

  test('with no describe, everything is accepted and variants are flattened', () => {
    const signIn = plan().documents.find((document) => document.key === 'sign-in');
    expect(signIn).toMatchObject({ action: 'create', flattened: true, publishFile: '.ensemble/state/docs/.flattened/sign-in.md' });

    const flattened = fs.readFileSync(path.join(project, signIn.publishFile), 'utf8');
    expect(flattened).toContain('> **Applies when** tenant setting `auth-mode` is `sso`.');
    expect(flattened).toContain('<!-- variant:sso-only -->');
  });

  test('the hash is of the document as written, not of the flattened copy', () => {
    const signIn = plan().documents.find((document) => document.key === 'sign-in');
    expect(signIn.contentHash).toBe(hashOf('sign-in'));
  });

  test('a target that renders variants gets the document as written', () => {
    const signIn = plan([], { variants: true }).documents.find((document) => document.key === 'sign-in');
    expect(signIn).toMatchObject({ flattened: false, publishFile: '.ensemble/state/docs/sign-in.md' });
    expect(fs.existsSync(path.join(project, WORK, '.flattened'))).toBe(false);
  });

  test('an unchanged document is not flattened again', () => {
    const signIn = plan([{ key: 'sign-in', contentHash: hashOf('sign-in') }]).documents.find((document) => document.key === 'sign-in');
    expect(signIn).toMatchObject({ action: 'unchanged', flattened: false });
  });

  test('a document for an audience the target does not accept is omitted and reported', () => {
    const result = plan([], { audiences: ['operator'] });
    expect(actions(result)).toEqual({ configuration: 'create' });
    expect(result.omitted).toEqual([{ key: 'sign-in', file: '.ensemble/state/docs/sign-in.md', reason: "the target does not accept audience 'end-user'" }]);
  });

  test('a document for a kind the target does not accept is omitted and reported', () => {
    const result = plan([], { kinds: ['user-guide'] });
    expect(result.omitted).toEqual([expect.objectContaining({ key: 'configuration', reason: "the target does not accept kind 'configuration'" })]);
  });

  test('an omitted document that is already published is not removed', () => {
    const result = plan([{ key: 'sign-in', contentHash: 'abc123' }], { audiences: ['operator'] });
    expect(result.remove).toEqual([]);
  });
});

describe('docs-plan command line', () => {
  test('accepts the toolchain-cli envelope and exits 0 for a valid run', () => {
    writeDocument('intro');
    const listFile = writeFile('list.json', JSON.stringify({ ok: true, data: { documents: [] } }));
    const result = node([PLAN_CLI, '--dir', WORK, '--published', listFile]);
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout).summary.create).toBe(1);
  });

  test('prints the plan and exits 1 when a document is invalid', () => {
    writeDocument('broken', { kind: 'no-such-kind' });
    const listFile = writeFile('list.json', '[]');
    const result = node([PLAN_CLI, '--dir', WORK, '--published', listFile]);
    expect(result.status).toBe(1);
    expect(JSON.parse(result.stdout).summary.invalid).toBe(1);
  });

  test('reads describe from a file', () => {
    writeDocument('intro');
    const listFile = writeFile('list.json', '{"documents":[]}');
    const describeFile = writeFile('describe.json', JSON.stringify({ ok: true, data: { audiences: ['end-user'] } }));
    const result = node([PLAN_CLI, '--dir', WORK, '--published', listFile, '--describe', describeFile]);
    expect(JSON.parse(result.stdout).summary).toMatchObject({ create: 0, omitted: 1 });
  });

  test('exits 2 when the published list is not a list', () => {
    const listFile = writeFile('list.json', '{"ok":false,"error":{"code":"X"}}');
    fs.mkdirSync(path.join(project, WORK), { recursive: true });
    const result = node([PLAN_CLI, '--dir', WORK, '--published', listFile]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('docs-site.list');
  });

  test('exits 2 with usage when an argument is missing', () => {
    expect(node([PLAN_CLI, '--dir', WORK]).status).toBe(2);
  });
});

describe('a run against the shipped folder adapter', () => {
  beforeEach(() => {
    writeCatalogue();
    writeDocument('sign-in', { kind: 'user-guide', audience: ['end-user'], variants: [SSO_VARIANT] }, SSO_BODY);
    writeDocument('intro');
  });

  test('publishes every document, and a second run finds nothing to do', () => {
    const first = publishRun();
    expect(first.failed).toEqual([]);
    expect(first.plan.summary).toMatchObject({ create: 3, update: 0, unchanged: 0 });
    expect(fs.readFileSync(path.join(project, 'docs', 'generated', 'user-guide', 'sign-in.md'), 'utf8')).toContain('**Applies when**');

    expect(publishRun().plan.summary).toMatchObject({ create: 0, update: 0, unchanged: 3, remove: 0 });
  });

  test('after one document changes, only that one is published again', () => {
    publishRun();
    writeDocument('intro', {}, '# intro\n\nRewritten.\n');
    const second = publishRun();
    expect(actions(second.plan)).toEqual({ configuration: 'unchanged', intro: 'update', 'sign-in': 'unchanged' });
  });

  test('a document the run no longer produces is planned for removal', () => {
    publishRun();
    fs.rmSync(path.join(project, WORK, 'intro.md'));
    expect(publishRun().plan.remove).toEqual([{ key: 'intro' }]);
  });
});

describe('a run against a minimal target', () => {
  beforeEach(() => {
    fs.cpSync(MINIMAL_TARGET, path.join(project, '.ensemble', 'adapters', 'minimal-target'), { recursive: true });
    writeFile('.ensemble/toolchain.yaml', 'docs-site: minimal-target\n');
    fs.mkdirSync(path.join(userConfigHome, 'ensemble'));
    fs.writeFileSync(path.join(userConfigHome, 'ensemble', 'toolchain.yaml'), 'trustedRepoAdapters:\n  - minimal-target\n');

    writeCatalogue();
    writeDocument('sign-in', { kind: 'user-guide', audience: ['end-user'], variants: [SSO_VARIANT] }, SSO_BODY);
    writeDocument('intro');
  });

  function pages() {
    return JSON.parse(fs.readFileSync(path.join(project, 'minimal-site', 'pages.json'), 'utf8'));
  }

  test('publishes every document', () => {
    const run = publishRun();
    expect(run.failed).toEqual([]);
    expect(Object.keys(pages()).sort()).toEqual(['configuration', 'intro', 'sign-in']);
    expect(pages()['sign-in']).toContain('**Applies when**');
  });

  test('publishes every document again on the next run, because the target keeps no hash', () => {
    publishRun();
    expect(publishRun().plan.summary).toMatchObject({ create: 0, update: 3, unchanged: 0 });
  });

  test('never plans to remove from a target that keeps no hash', () => {
    publishRun();
    fs.rmSync(path.join(project, WORK, 'intro.md'));
    const second = publishRun();
    expect(second.plan.remove).toEqual([]);
    expect(second.plan.foreign).toEqual([{ key: 'intro' }]);
    expect(pages().intro).toBeDefined();
  });

  test('one refused document does not stop the others, and only it is reported', () => {
    writeDocument('a-key-far-longer-than-this-site-allows');
    const run = publishRun();
    expect(run.failed.map((failure) => failure.key)).toEqual(['a-key-far-longer-than-this-site-allows']);
    expect(Object.keys(pages()).sort()).toEqual(['configuration', 'intro', 'sign-in']);
  });
});
