'use strict';

/**
 * The neutral document model (issue #703, PRD-2026-367d7694 REQ-005 to REQ-009): reading a
 * document file, validating it, the content hash and variant flattening.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const {
  DEFAULT_CONFIG,
  parseDocument,
  validateDocument,
  validateDocumentFile,
  contentHash,
  flattenVariants,
  loadConfig
} = require('../lib/docs-document');

const CLI = path.join(__dirname, '..', 'lib', 'docs-document.js');

const FRONT_MATTER = [
  'schemaVersion: "1.0"',
  'key: sign-in',
  'kind: how-to',
  'audience: [end-user, operator]',
  'title: Signing in'
];

const VARIANT_DECLARATION = [
  'variants:',
  '  - id: sso',
  '    when:',
  '      - dimension: tenant-setting',
  '        key: auth-mode',
  '        values: [sso, saml]'
];

const VARIANT_BODY = ['# Signing in', '', 'Open the app.', '', '<!-- variant:sso -->', 'Choose your identity provider.', '<!-- /variant:sso -->', ''];

function build(frontMatterLines, bodyLines = ['# Signing in', '', 'Open the app.', '']) {
  return ['---', ...frontMatterLines, '---', ...bodyLines].join('\n');
}

function errorsFor(frontMatterLines, bodyLines, config) {
  return validateDocument(parseDocument(build(frontMatterLines, bodyLines)), config);
}

function without(field) {
  return FRONT_MATTER.filter((line) => !line.startsWith(`${field}:`));
}

function replacing(field, line) {
  return FRONT_MATTER.map((existing) => (existing.startsWith(`${field}:`) ? line : existing));
}

let tmp;
beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'docs-document-')));
});
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

function writeFile(name, text) {
  const file = path.join(tmp, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}

describe('parseDocument', () => {
  test('splits front matter from body', () => {
    const document = parseDocument(build(FRONT_MATTER));
    expect(document.frontMatter).toMatchObject({ key: 'sign-in', kind: 'how-to', audience: ['end-user', 'operator'] });
    expect(document.body).toBe('# Signing in\n\nOpen the app.\n');
  });

  test('a date-shaped value stays a string', () => {
    const document = parseDocument(build([...FRONT_MATTER, 'reviewed: 2026-12-26']));
    expect(document.frontMatter.reviewed).toBe('2026-12-26');
  });

  test.each([
    ['no front matter', '# Just a heading\n'],
    ['front matter that is a list', '---\n- a\n- b\n---\nbody\n'],
    ['front matter that is not YAML', '---\nkey: [unclosed\n---\nbody\n']
  ])('rejects %s', (_label, text) => {
    expect(() => parseDocument(text)).toThrow();
  });
});

describe('validateDocument', () => {
  test('a minimal document is valid, with project, summary and status all absent', () => {
    expect(errorsFor(FRONT_MATTER)).toEqual([]);
  });

  test.each(['schemaVersion', 'key', 'kind', 'audience', 'title'])('%s is required', (field) => {
    expect(errorsFor(without(field)).join('\n')).toContain(`'${field}' is required`);
  });

  test.each(['Sign-In', 'sign in', '../sign-in', 'a/b'])('key %s is rejected', (key) => {
    expect(errorsFor(replacing('key', `key: "${key}"`)).join('\n')).toContain("'key' must be");
  });

  test('a kind outside the project vocabulary is rejected, naming the vocabulary', () => {
    const errors = errorsFor(replacing('kind', 'kind: runbook')).join('\n');
    expect(errors).toContain("'kind' is 'runbook'");
    expect(errors).toContain('how-to');
  });

  test('an audience outside the project vocabulary is rejected', () => {
    expect(errorsFor(replacing('audience', 'audience: [customer]')).join('\n')).toContain("'audience' includes 'customer'");
  });

  test('an empty audience is rejected', () => {
    expect(errorsFor(replacing('audience', 'audience: []')).join('\n')).toContain("'audience' must be a non-empty list");
  });

  test('status is optional but must be a known value when present', () => {
    expect(errorsFor([...FRONT_MATTER, 'status: published'])).toEqual([]);
    expect(errorsFor([...FRONT_MATTER, 'status: live']).join('\n')).toContain("'status' is 'live'");
  });

  test('the shipped default withholds reference and architecture from end users', () => {
    const errors = errorsFor(replacing('kind', 'kind: architecture')).join('\n');
    expect(errors).toContain("kind 'architecture' is withheld from audience 'end-user'");
  });

  test('a project can replace the kinds, the audiences and the withholding rule', () => {
    const config = { kinds: ['runbook'], audiences: ['customer'], withhold: {} };
    const frontMatter = replacing('kind', 'kind: runbook').map((line) => (line.startsWith('audience:') ? 'audience: [customer]' : line));
    expect(errorsFor(frontMatter, undefined, config)).toEqual([]);
    // No shipped default name is required to be present.
    expect(errorsFor(FRONT_MATTER, undefined, config).join('\n')).toContain("'kind' is 'how-to'");
  });

  test('a project that removes the rule may send architecture to end users', () => {
    const config = { ...DEFAULT_CONFIG, withhold: {} };
    expect(errorsFor(replacing('kind', 'kind: architecture'), undefined, config)).toEqual([]);
  });

  test('sources must be repository-relative', () => {
    const good = [...FRONT_MATTER, 'sources:', '  paths: [src/auth/login.ts]', '  commit: abc1234'];
    expect(errorsFor(good)).toEqual([]);
    for (const bad of ['../outside.ts', '/etc/passwd', 'C:\\\\src\\\\a.ts']) {
      const errors = errorsFor([...FRONT_MATTER, 'sources:', `  paths: ["${bad}"]`]).join('\n');
      expect(errors).toContain('repository-relative');
    }
  });
});

describe('variants', () => {
  test('a declared and marked variant is valid', () => {
    expect(errorsFor([...FRONT_MATTER, ...VARIANT_DECLARATION], VARIANT_BODY)).toEqual([]);
  });

  test('one id may mark more than one section', () => {
    const body = [...VARIANT_BODY, 'More.', '', '<!-- variant:sso -->', 'Again.', '<!-- /variant:sso -->', ''];
    expect(errorsFor([...FRONT_MATTER, ...VARIANT_DECLARATION], body)).toEqual([]);
  });

  test('a declared variant with no marker is rejected by id', () => {
    expect(errorsFor([...FRONT_MATTER, ...VARIANT_DECLARATION]).join('\n')).toContain("variant 'sso' is declared but no section");
  });

  test('a marker with no declaration is rejected by id', () => {
    expect(errorsFor(FRONT_MATTER, VARIANT_BODY).join('\n')).toContain("variant 'sso' marks a section in the body but is not declared");
  });

  test('nested variants are rejected', () => {
    const declaration = [...VARIANT_DECLARATION, '  - id: mfa', '    when:', '      - dimension: feature-flag', '        key: mfa', '        values: [on]'];
    const body = ['<!-- variant:sso -->', '<!-- variant:mfa -->', 'x', '<!-- /variant:mfa -->', '<!-- /variant:sso -->', ''];
    expect(errorsFor([...FRONT_MATTER, ...declaration], body).join('\n')).toContain('variants cannot nest');
  });

  test.each([
    ['never closed', ['<!-- variant:sso -->', 'x', ''], 'is never closed'],
    ['closed but never opened', ['x', '<!-- /variant:sso -->', ''], 'was never opened'],
    ['indented', ['  <!-- variant:sso -->', 'x', '  <!-- /variant:sso -->', ''], 'must start its line'],
    ['inside a list item', ['- <!-- variant:sso -->', 'x', ''], 'must start its line'],
    ['inside a quote', ['> <!-- variant:sso -->', 'x', ''], 'must start its line'],
    ['followed by text', ['<!-- variant:sso --> trailing', 'x', ''], 'must start its line'],
    ['given an uppercase id', ['<!-- variant:SSO -->', 'x', ''], 'must start its line']
  ])('a marker that is %s is reported, not ignored', (_label, body, expected) => {
    expect(errorsFor([...FRONT_MATTER, ...VARIANT_DECLARATION], body).join('\n')).toContain(expected);
  });

  test('a marker inside fenced code is code', () => {
    const body = [...VARIANT_BODY, '```md', '<!-- variant:example -->', '  <!-- variant:sso -->', '```', ''];
    expect(errorsFor([...FRONT_MATTER, ...VARIANT_DECLARATION], body)).toEqual([]);
  });

  test.each([
    ['no dimension', ['      - key: auth-mode', '        values: [sso]'], "needs a 'dimension'"],
    ['no key', ['      - dimension: tenant-setting', '        values: [sso]'], "needs a 'key'"],
    ['no values', ['      - dimension: tenant-setting', '        key: auth-mode', '        values: []'], "needs one or more 'values'"]
  ])('a condition with %s is rejected', (_label, conditionLines, expected) => {
    const declaration = ['variants:', '  - id: sso', '    when:', ...conditionLines];
    expect(errorsFor([...FRONT_MATTER, ...declaration], VARIANT_BODY).join('\n')).toContain(expected);
  });

  test('a dimension is any name, not a fixed set', () => {
    const declaration = VARIANT_DECLARATION.map((line) => line.replace('tenant-setting', 'deployment-region'));
    expect(errorsFor([...FRONT_MATTER, ...declaration], VARIANT_BODY)).toEqual([]);
  });
});

describe('contentHash', () => {
  const hashOf = (frontMatterLines, bodyLines) => contentHash(parseDocument(build(frontMatterLines, bodyLines)));
  const base = hashOf(FRONT_MATTER);

  test('is pinned for a fixed document', () => {
    // Recompute only for a deliberate change to the hash rule: every published document's
    // hash changes with it, so every target republishes once.
    expect(base).toBe('a5435aa3d88663717150f967e9d2996a0b200a20e9c29799ff198476e2857d6d');
  });

  test('is the same for CRLF and LF line endings', () => {
    expect(contentHash(parseDocument(build(FRONT_MATTER).replace(/\n/g, '\r\n')))).toBe(base);
  });

  test('ignores trailing whitespace at the end of the file', () => {
    expect(hashOf(FRONT_MATTER, ['# Signing in', '', 'Open the app.', '', '', '  ', ''])).toBe(base);
  });

  test('ignores the order of front matter keys and of audience', () => {
    const reordered = [...FRONT_MATTER].reverse().map((line) => (line.startsWith('audience:') ? 'audience: [operator, end-user]' : line));
    expect(hashOf(reordered)).toBe(base);
  });

  test('ignores sources, null fields and empty lists', () => {
    const extra = [...FRONT_MATTER, 'sources:', '  paths: [src/a.ts]', '  commit: abc1234', 'summary: null', 'tags: []'];
    expect(hashOf(extra)).toBe(base);
  });

  test('treats composed and decomposed Unicode as equal', () => {
    const composed = hashOf(replacing('title', 'title: "Caf\u00e9"'), ['Caf\u00e9', '']);
    const decomposed = hashOf(replacing('title', 'title: "Cafe\u0301"'), ['Cafe\u0301', '']);
    expect(decomposed).toBe(composed);
  });

  test('changes when the body, a field or the order of another list changes', () => {
    expect(hashOf(FRONT_MATTER, ['# Signing in', '', 'Open the app!', ''])).not.toBe(base);
    expect(hashOf(replacing('title', 'title: Sign in'))).not.toBe(base);
    expect(hashOf([...FRONT_MATTER, 'steps: [a, b]'])).not.toBe(hashOf([...FRONT_MATTER, 'steps: [b, a]']));
  });

  test('orders a catalogue by dimension then key, so reordering it is not a change', () => {
    const entry = (dimension, key) => [`  - dimension: ${dimension}`, `    key: ${key}`, '    values: [on, off]'];
    const one = hashOf([...FRONT_MATTER, 'catalogue:', ...entry('feature-flag', 'b'), ...entry('feature-flag', 'a')]);
    const two = hashOf([...FRONT_MATTER, 'catalogue:', ...entry('feature-flag', 'a'), ...entry('feature-flag', 'b')]);
    expect(one).toBe(two);
    expect(one).not.toBe(base);
  });
});

describe('flattenVariants', () => {
  const document = parseDocument(build([...FRONT_MATTER, ...VARIANT_DECLARATION], VARIANT_BODY));

  test('labels each section with its conditions in words and keeps the markers', () => {
    expect(flattenVariants(document)).toBe(
      [
        '# Signing in',
        '',
        'Open the app.',
        '',
        '<!-- variant:sso -->',
        '',
        '> **Applies when** tenant setting `auth-mode` is `sso` or `saml`.',
        '',
        'Choose your identity provider.',
        '<!-- /variant:sso -->',
        ''
      ].join('\n')
    );
  });

  test('gives the same output for the same input', () => {
    expect(flattenVariants(document)).toBe(flattenVariants(document));
  });

  test('joins several conditions with "and"', () => {
    const declaration = [...VARIANT_DECLARATION, '      - dimension: feature-flag', '        key: new-login', '        values: [on]'];
    const flattened = flattenVariants(parseDocument(build([...FRONT_MATTER, ...declaration], VARIANT_BODY)));
    expect(flattened).toContain('tenant setting `auth-mode` is `sso` or `saml`, and feature flag `new-login` is `on`.');
  });

  test('a flattened document is still valid, and hashes differently from its source', () => {
    // So the hash a target stores must be taken from the source, before flattening.
    const flattened = { ...document, body: flattenVariants(document) };
    expect(validateDocument(flattened)).toEqual([]);
    expect(contentHash(flattened)).not.toBe(contentHash(document));
  });

  test('a document with no variants is returned unchanged', () => {
    const plain = parseDocument(build(FRONT_MATTER));
    expect(flattenVariants(plain)).toBe(plain.body);
  });
});

describe('validateDocumentFile and the project configuration', () => {
  test('every error names the file', () => {
    const file = writeFile('doc.md', build(without('title')));
    const result = validateDocumentFile(file, { projectRoot: tmp });
    expect(result.ok).toBe(false);
    expect(result.errors.every((error) => error.startsWith(file))).toBe(true);
  });

  test('a secret-shaped literal fails validation without being echoed', () => {
    const secret = `ghp_${'a1B2c3D4e5'.repeat(4)}`;
    const file = writeFile('doc.md', build(FRONT_MATTER, ['Use this token:', '', secret, '']));
    const result = validateDocumentFile(file, { projectRoot: tmp });
    expect(result.ok).toBe(false);
    expect(result.errors.join('\n')).toContain('credential');
    expect(result.errors.join('\n')).not.toContain(secret);
  });

  test('.ensemble/docs.yaml supplies the vocabulary, field by field', () => {
    writeFile('.ensemble/docs.yaml', 'kinds: [runbook]\n');
    const config = loadConfig(tmp);
    expect(config.kinds).toEqual(['runbook']);
    expect(config.audiences).toEqual(DEFAULT_CONFIG.audiences);

    const file = writeFile('doc.md', build(FRONT_MATTER));
    expect(validateDocumentFile(file, { projectRoot: tmp }).errors.join('\n')).toContain("'kind' is 'how-to'");
  });

  test('a project with no configuration uses the shipped defaults', () => {
    expect(loadConfig(tmp)).toBe(DEFAULT_CONFIG);
  });
});

describe('command line', () => {
  const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: tmp, encoding: 'utf8' });

  test('validate prints ok and exits 0 for a valid document', () => {
    const result = run('validate', writeFile('doc.md', build(FRONT_MATTER)));
    expect(result.status).toBe(0);
    expect(result.stdout).toBe('ok\n');
  });

  test('validate exits 1 and names the field for an invalid document', () => {
    const result = run('validate', writeFile('doc.md', build(without('kind'))));
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("'kind' is required");
  });

  test('hash prints the content hash', () => {
    const file = writeFile('doc.md', build(FRONT_MATTER));
    expect(run('hash', file).stdout.trim()).toBe(contentHash(parseDocument(build(FRONT_MATTER))));
  });

  test('flatten prints a whole document that validates', () => {
    const file = writeFile('doc.md', build([...FRONT_MATTER, ...VARIANT_DECLARATION], VARIANT_BODY));
    const flattened = run('flatten', file).stdout;
    expect(flattened).toContain('> **Applies when**');
    expect(validateDocument(parseDocument(flattened))).toEqual([]);
  });

  test('an unknown command exits 2', () => {
    expect(run('publish', 'doc.md').status).toBe(2);
  });
});
