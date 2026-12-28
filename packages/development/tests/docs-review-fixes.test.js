'use strict';

/**
 * Regression tests for the review findings on the generated-documentation work (issue #703,
 * reviews of #710 to #714): the publishing plan must never list a document for removal that
 * the run did not have the standing to judge, and the document model must refuse what it
 * used to let through.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const yaml = require('js-yaml');

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const PLAN_CLI = path.join(REPO_ROOT, 'packages', 'development', 'lib', 'docs-plan.js');
const DOCUMENT_CLI = path.join(REPO_ROOT, 'packages', 'development', 'lib', 'docs-document.js');
const SKILL = path.join(REPO_ROOT, 'packages', 'development', 'skills', 'ensemble-generate-docs', 'SKILL.md');
const COMMAND = path.join(REPO_ROOT, 'packages', 'development', 'commands', 'generate-docs.yaml');
const WORK = path.join('.ensemble', 'state', 'docs');

const { buildPlan } = require('../lib/docs-plan');
const { parseDocument, scanVariants, validateDocument, validateDocumentFile, contentHash, loadConfig, DEFAULT_CONFIG } = require('../lib/docs-document');
const { checkConditions } = require('../lib/docs-catalogue');

const SSO_WHEN = [{ dimension: 'tenant-setting', key: 'auth-mode', values: ['sso'] }];
const SSO_BODY = '# Sign in\n\n<!-- variant:sso-only -->\nUse your company account.\n<!-- /variant:sso-only -->\n';

let project;

function writeFile(relativePath, text) {
  const file = path.join(project, relativePath);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}

function documentText(key, frontMatter = {}, body = `# ${key}\n\nText.\n`) {
  const fields = { schemaVersion: '1.0', key, kind: 'how-to', audience: ['developer'], title: key, ...frontMatter };
  return `---\n${yaml.dump(fields)}---\n${body}`;
}

function writeDocument(key, frontMatter, body) {
  return writeFile(path.join(WORK, `${key}.md`), documentText(key, frontMatter, body));
}

function plan(published = [], options = {}) {
  return buildPlan({ dir: path.join(project, WORK), published, projectRoot: project, ...options });
}

function node(args) {
  return spawnSync(process.execPath, args, { cwd: project, encoding: 'utf8' });
}

beforeEach(() => {
  project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'docs-review-fixes-')));
});

afterEach(() => {
  fs.rmSync(project, { recursive: true, force: true });
});

describe('a regenerated document that cannot be parsed', () => {
  const PUBLISHED = [{ key: 'intro', contentHash: 'abc123' }, { key: 'retired', contentHash: 'def456' }];

  test.each([
    ['has no front matter', '# Intro\n\nNo front matter at all.\n'],
    ['has front matter that is not YAML', '---\nkey: [unclosed\n---\n# Intro\n'],
    ['has front matter that is a list', '---\n- one\n- two\n---\n# Intro\n'],
    ['is empty', '']
  ])('keeps its published copy when the file %s', (_case, text) => {
    writeFile(path.join(WORK, 'intro.md'), text);
    const result = plan(PUBLISHED);
    expect(result.invalid).toEqual([{ file: '.ensemble/state/docs/intro.md', errors: [expect.any(String)] }]);
    expect(result.remove).toEqual([{ key: 'retired' }]);
  });

  test('a document that parses but is invalid still keeps its published copy', () => {
    writeDocument('intro', { kind: 'no-such-kind' });
    expect(plan(PUBLISHED).remove).toEqual([{ key: 'retired' }]);
  });

  test('the command line reports it and lists no removal for it', () => {
    writeFile(path.join(WORK, 'intro.md'), '# Intro\n');
    const listFile = writeFile('list.json', JSON.stringify({ documents: [{ key: 'intro', contentHash: 'abc123' }] }));
    const result = node([PLAN_CLI, '--dir', WORK, '--published', listFile]);
    expect(result.status).toBe(1);
    expect(JSON.parse(result.stdout).remove).toEqual([]);
  });
});

describe('a scoped run', () => {
  const PUBLISHED = [
    { key: 'intro', contentHash: 'abc123' },
    { key: 'user-guide', contentHash: 'def456' },
    { key: 'hand-written', contentHash: '' }
  ];

  test('removes nothing: keys it did not produce are out of scope', () => {
    writeDocument('intro');
    const result = plan(PUBLISHED, { scoped: true });
    expect(result.remove).toEqual([]);
    expect(result.outOfScope).toEqual([{ key: 'user-guide' }]);
    expect(result.foreign).toEqual([{ key: 'hand-written' }]);
    expect(result.summary.remove).toBe(0);
  });

  test('a full run over the same files still removes the stale document', () => {
    writeDocument('intro');
    const result = plan(PUBLISHED);
    expect(result.remove).toEqual([{ key: 'user-guide' }]);
    expect(result).not.toHaveProperty('outOfScope');
  });

  test('--scoped on the command line does the same', () => {
    writeDocument('intro');
    const listFile = writeFile('list.json', JSON.stringify({ ok: true, data: { documents: PUBLISHED } }));
    const scoped = JSON.parse(node([PLAN_CLI, '--dir', WORK, '--published', listFile, '--scoped']).stdout);
    expect(scoped.remove).toEqual([]);
    expect(scoped.outOfScope).toEqual([{ key: 'user-guide' }]);
    const full = JSON.parse(node([PLAN_CLI, '--dir', WORK, '--published', listFile]).stdout);
    expect(full.remove).toEqual([{ key: 'user-guide' }]);
  });

  test('the skill counts --audience as scoped, plans with --scoped, and removes only what the plan lists', () => {
    const skill = fs.readFileSync(SKILL, 'utf8');
    const step = (heading) => skill.slice(skill.indexOf(heading)).split('\n####')[0];
    expect(step('#### Step 1.2')).toMatch(/--audience <name>[^\n]*Either makes this a scoped run[^\n]*never removes a published document/);
    expect(step('#### Step 3.1')).toContain('[--scoped on a scoped run]');
    expect(step('#### Step 4.3')).toContain('never remove a key the plan does not list');
    expect(step('#### Step 3.2')).toContain('`outOfScope`');
  });

  test('the argument hint says a narrowed run removes nothing', () => {
    const { metadata } = yaml.load(fs.readFileSync(COMMAND, 'utf8'));
    expect(metadata.argument_hint).toContain('--audience <name>');
    expect(metadata.argument_hint).toContain('removes nothing');
  });
});

describe('credentials in front matter', () => {
  test.each(['password', 'api_key', 'token', 'client_secret'])('a literal %s is refused, and its value is not echoed', (name) => {
    const file = writeDocument('intro', { [name]: 'hunter2literal' });
    const result = validateDocumentFile(file, { projectRoot: project });
    expect(result.ok).toBe(false);
    expect(result.errors.join('\n')).toContain(`front matter sets '${name}' to a literal value`);
    expect(result.errors.join('\n')).not.toContain('hunter2literal');
  });

  test('a nested literal is refused too', () => {
    const file = writeDocument('intro', { extra: { connection: { password: 'hunter2literal' } } });
    expect(validateDocumentFile(file, { projectRoot: project }).ok).toBe(false);
  });

  test('the command line exits 1', () => {
    const file = writeDocument('intro', { password: 'hunter2literal' });
    const result = node([DOCUMENT_CLI, 'validate', file]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("front matter sets 'password' to a literal value");
  });

  test('an environment variable name, and ordinary fields, are accepted', () => {
    const catalogue = [{ dimension: 'tenant-setting', key: 'token-lifetime', values: ['short', 'long'], description: 'How long a token lasts' }];
    const file = writeDocument('configuration', { kind: 'configuration', audience: ['operator'], catalogue, token: 'DOCS_API_TOKEN' });
    expect(validateDocumentFile(file, { projectRoot: project })).toMatchObject({ ok: true, errors: [] });
  });
});

describe('the withhold rule', () => {
  const END_USER_REFERENCE = { frontMatter: { schemaVersion: '1.0', key: 'api', kind: 'reference', audience: ['end-user'], title: 'API' }, body: '# API\n' };

  test.each([
    ['a kind instead of a list', 'withhold:\n  end-user: reference\n', "'withhold' for audience 'end-user' must be a list of kinds"],
    ['a mapping instead of a list', 'withhold:\n  end-user:\n    reference: true\n', "'withhold' for audience 'end-user' must be a list of kinds"],
    ['a list of non-strings', 'withhold:\n  end-user: [1, 2]\n', "'withhold' for audience 'end-user' must be a list of kinds"],
    ['a list at the top', 'withhold:\n  - end-user\n', "'withhold' must map each audience to a list of kinds"],
    ['a string at the top', 'withhold: end-user\n', "'withhold' must map each audience to a list of kinds"]
  ])('%s is refused loudly', (_case, text, message) => {
    writeFile('.ensemble/docs.yaml', text);
    expect(() => loadConfig(project)).toThrow(message);
    const result = node([DOCUMENT_CLI, 'validate', writeDocument('intro')]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(message);
  });

  test('a well-formed rule is applied', () => {
    writeFile('.ensemble/docs.yaml', 'withhold:\n  developer: [how-to]\n');
    expect(validateDocumentFile(writeDocument('intro'), { projectRoot: project }).errors.join('\n')).toContain("kind 'how-to' is withheld from audience 'developer'");
  });

  test('a configuration without the key keeps the default rule', () => {
    writeFile('.ensemble/docs.yaml', 'project: demo\n');
    expect(loadConfig(project).withhold).toEqual(DEFAULT_CONFIG.withhold);
    expect(validateDocument(END_USER_REFERENCE, loadConfig(project)).join('\n')).toContain("kind 'reference' is withheld from audience 'end-user'");
  });

  test('a config object without the key gets the default rule too', () => {
    expect(validateDocument(END_USER_REFERENCE, { kinds: DEFAULT_CONFIG.kinds, audiences: DEFAULT_CONFIG.audiences }).join('\n'))
      .toContain("kind 'reference' is withheld from audience 'end-user'");
  });

  test('an empty rule withholds nothing', () => {
    writeFile('.ensemble/docs.yaml', 'withhold: {}\n');
    expect(validateDocument(END_USER_REFERENCE, loadConfig(project))).toEqual([]);
  });
});

describe('a catalogue entry with no values list', () => {
  const frontMatter = { variants: [{ id: 'sso-only', when: SSO_WHEN }] };

  test('checkConditions reports it instead of throwing', () => {
    const result = checkConditions(frontMatter, [{ dimension: 'tenant-setting', key: 'auth-mode' }]);
    expect(result.errors).toEqual([expect.stringContaining("tenant-setting 'auth-mode', which has no 'values' list")]);
  });

  test('validating a document against that catalogue names the catalogue as invalid', () => {
    const catalogue = writeFile('catalogue.md', documentText('configuration', { kind: 'configuration', catalogue: [{ dimension: 'tenant-setting', key: 'auth-mode' }] }));
    const file = writeDocument('sign-in', { variants: [{ id: 'sso-only', when: SSO_WHEN }] }, SSO_BODY);
    const result = validateDocumentFile(file, { projectRoot: project, catalogueFile: catalogue });
    expect(result.ok).toBe(false);
    expect(result.errors.join('\n')).toMatch(/configuration catalogue .* is not valid: catalogue entry 1 needs 'values'/);
    const viaCli = node([DOCUMENT_CLI, 'validate', file, '--catalogue', catalogue]);
    expect(viaCli.status).toBe(1);
    expect(viaCli.stderr).not.toContain('Cannot read properties');
  });

  test('the plan lists both documents as invalid instead of failing', () => {
    writeDocument('configuration', { kind: 'configuration', catalogue: [{ dimension: 'tenant-setting', key: 'auth-mode' }] });
    writeDocument('sign-in', { variants: [{ id: 'sso-only', when: SSO_WHEN }] }, SSO_BODY);
    expect(plan().invalid.map((entry) => entry.key).sort()).toEqual(['configuration', 'sign-in']);
  });
});

describe('variant condition values', () => {
  test.each([
    ['a mapping', [{ bad: true }]],
    ['a list', [['sso']]],
    ['null', [null]]
  ])('%s is refused', (_case, values) => {
    const document = parseDocument(documentText('sign-in', { variants: [{ id: 'sso-only', when: [{ dimension: 'tenant-setting', key: 'auth-mode', values }] }] }, SSO_BODY));
    expect(validateDocument(document).join('\n')).toContain("variant 'sso-only': condition 1: every value must be a string, number or boolean");
  });

  test('strings, numbers and booleans are accepted', () => {
    const document = parseDocument(documentText('sign-in', { variants: [{ id: 'sso-only', when: [{ dimension: 'tenant-setting', key: 'auth-mode', values: ['sso', 2, true] }] }] }, SSO_BODY));
    expect(validateDocument(document)).toEqual([]);
  });
});

describe('fenced code and variant markers', () => {
  test('a fence line with an info string does not close an open fence', () => {
    const body = '```text\n```js\n<!-- variant:inside -->\n```\n\n<!-- variant:real -->\nText.\n<!-- /variant:real -->\n';
    const { sections, errors } = scanVariants(body);
    expect(errors).toEqual([]);
    expect(sections.map((section) => section.id)).toEqual(['real']);
  });

  test('a bare fence of the same kind and length still closes it', () => {
    const { sections } = scanVariants('~~~\ncode\n~~~   \n<!-- variant:real -->\nText.\n<!-- /variant:real -->\n');
    expect(sections.map((section) => section.id)).toEqual(['real']);
  });
});

describe('the content hash', () => {
  test('is the same whether front matter keys are composed or decomposed', () => {
    const base = { schemaVersion: '1.0', key: 'intro', kind: 'how-to', audience: ['developer'], title: 'Intro' };
    const composed = { frontMatter: { ...base, '\u00e9tat': 'a', f: 'b' }, body: '# Intro\n' };
    const decomposed = { frontMatter: { ...base, 'e\u0301tat': 'a', f: 'b' }, body: '# Intro\n' };
    expect(contentHash(decomposed)).toBe(contentHash(composed));
  });
});
