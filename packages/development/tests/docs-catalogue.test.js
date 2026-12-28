'use strict';

/**
 * The configuration catalogue's structure and its use by variant conditions (issue #703,
 * PRD-2026-367d7694 REQ-010, REQ-011, REQ-012).
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const yaml = require('js-yaml');

const { readDeclared, validateCatalogue, checkConditions } = require('../lib/docs-catalogue');
const { parseDocument, validateDocument, contentHash, loadConfig, DEFAULT_CONFIG } = require('../lib/docs-document');

const LIB_DIR = path.resolve(__dirname, '..', 'lib');
const DOCUMENT_CLI = path.join(LIB_DIR, 'docs-document.js');

const SSO = { dimension: 'tenant-setting', key: 'auth-mode', values: ['password', 'sso'], default: 'password', readAt: ['src/auth/mode.js'] };
const EXPORTS = { dimension: 'feature-flag', key: 'bulk-export', values: [true, false] };

function catalogueDocument(catalogue, extra = {}) {
  const frontMatter = {
    schemaVersion: '1.0', key: 'configuration', kind: 'configuration', audience: ['operator'],
    title: 'Configuration', catalogue, ...extra
  };
  return parseDocument(`---\n${yaml.dump(frontMatter)}---\n# Configuration\n\nThe settings.\n`);
}

function variantFrontMatter(condition) {
  return { variants: [{ id: 'sso-only', when: [condition] }] };
}

let project;

function writeFile(relativePath, text) {
  const file = path.join(project, relativePath);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}

function validateCli(...args) {
  return spawnSync(process.execPath, [DOCUMENT_CLI, 'validate', ...args], { cwd: project, encoding: 'utf8' });
}

beforeEach(() => {
  project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'docs-catalogue-')));
});

afterEach(() => {
  fs.rmSync(project, { recursive: true, force: true });
});

describe('validateCatalogue', () => {
  test('accepts entries with only dimension, key and values', () => {
    expect(validateCatalogue([EXPORTS, SSO])).toEqual([]);
  });

  test('accepts every optional field', () => {
    const entry = { ...SSO, description: 'How people sign in.', declared: false };
    expect(validateCatalogue([entry])).toEqual([]);
  });

  test('accepts a dimension the shipped skill does not look for', () => {
    expect(validateCatalogue([{ dimension: 'license-tier', key: 'plan', values: ['free', 'paid'] }])).toEqual([]);
  });

  test.each([
    ['a list', { not: 'a list' }, "'catalogue' must be a list"],
    ['mappings', ['auth-mode'], 'catalogue entry 1 must be a mapping'],
    ['a dimension', [{ key: 'auth-mode', values: ['sso'] }], "needs a 'dimension'"],
    ['a key', [{ dimension: 'tenant-setting', values: ['sso'] }], "needs a 'key'"],
    ['values', [{ dimension: 'tenant-setting', key: 'auth-mode' }], "needs 'values'"],
    ['scalar values', [{ ...SSO, values: [{ name: 'sso' }] }], "needs 'values'"],
    ['a scalar default', [{ ...SSO, default: ['sso'] }], "'default' must be"],
    ['a boolean declared', [{ ...SSO, declared: 'yes' }], "'declared' must be true or false"],
    ['a readAt list', [{ ...SSO, readAt: 'src/auth/mode.js' }], "'readAt' must be a list"],
    ['a non-empty description', [{ ...SSO, description: ' ' }], "'description' must be a non-empty string"]
  ])('requires %s', (_what, catalogue, message) => {
    expect(validateCatalogue(catalogue).join('\n')).toContain(message);
  });

  test.each(['../other-repo/flags.js', '/etc/flags.js', 'C:/flags.js'])('refuses the readAt path %s', (readPath) => {
    expect(validateCatalogue([{ ...SSO, readAt: [readPath] }]).join('\n')).toContain('repository-relative');
  });

  test('refuses a setting listed twice', () => {
    expect(validateCatalogue([SSO, { ...SSO, values: ['saml'] }])).toEqual(["catalogue lists tenant-setting 'auth-mode' more than once"]);
  });

  test('the same key under two dimensions is two settings', () => {
    expect(validateCatalogue([SSO, { ...SSO, dimension: 'feature-flag' }])).toEqual([]);
  });

  describe('a setting whose values cannot be determined', () => {
    test('is refused with no values and no reason', () => {
      expect(validateCatalogue([{ ...SSO, values: [] }]).join('\n')).toContain("give the reason in 'undetermined'");
    });

    test('is accepted with no values and a reason', () => {
      expect(validateCatalogue([{ ...SSO, values: [], undetermined: 'read from a remote service at runtime' }])).toEqual([]);
    });
  });

  describe('settings the project declares', () => {
    const declared = [{ dimension: 'tenant-setting', key: 'region', values: ['eu', 'us'] }];
    const listed = { ...declared[0], declared: true };

    test('are read from the settings list of the documentation configuration', () => {
      expect(readDeclared({ settings: declared })).toEqual(declared);
      expect(readDeclared({ kinds: ['runbook'] })).toEqual([]);
      expect(readDeclared(null)).toEqual([]);
    });

    test('pass when the catalogue lists them as declared', () => {
      expect(validateCatalogue([SSO, listed], declared)).toEqual([]);
    });

    test('fail when the catalogue leaves one out', () => {
      expect(validateCatalogue([SSO], declared)).toEqual(["tenant-setting 'region' is declared in .ensemble/docs.yaml but missing from the catalogue"]);
    });

    test('fail when the catalogue does not mark one as declared', () => {
      expect(validateCatalogue([declared[0]], declared).join('\n')).toContain("mark it 'declared: true'");
    });

    test('fail when the catalogue drops a declared value', () => {
      expect(validateCatalogue([{ ...listed, values: ['eu'] }], declared).join('\n')).toContain('leaves out: us');
    });

    test('pass when discovery found more values than were declared', () => {
      expect(validateCatalogue([{ ...listed, values: ['eu', 'us', 'ap'] }], declared)).toEqual([]);
    });

    test('are themselves validated', () => {
      expect(validateCatalogue([SSO], [{ key: 'region' }]).join('\n')).toContain(".ensemble/docs.yaml setting 1 needs a 'dimension'");
    });
  });
});

describe('a document that carries a catalogue', () => {
  test('is valid when the catalogue is', () => {
    expect(validateDocument(catalogueDocument([SSO, EXPORTS]))).toEqual([]);
  });

  test('is invalid when the catalogue is', () => {
    expect(validateDocument(catalogueDocument([{ key: 'auth-mode', values: ['sso'] }])).join('\n')).toContain("needs a 'dimension'");
  });

  test('a document of the same kind without the list is not checked as a catalogue', () => {
    const config = { ...DEFAULT_CONFIG, settings: [{ dimension: 'tenant-setting', key: 'region', values: ['eu'] }] };
    const plain = parseDocument('---\nschemaVersion: "1.0"\nkey: tuning\nkind: configuration\naudience: [operator]\ntitle: Tuning\n---\n# Tuning\n');
    expect(validateDocument(plain, config)).toEqual([]);
  });

  test('is checked against the settings the project declares', () => {
    writeFile('.ensemble/docs.yaml', 'settings:\n  - dimension: tenant-setting\n    key: region\n    values: [eu, us]\n');
    const config = loadConfig(project);
    expect(config.kinds).toEqual(DEFAULT_CONFIG.kinds);
    expect(validateDocument(catalogueDocument([SSO]), config).join('\n')).toContain("tenant-setting 'region' is declared");
  });

  test('hashes the same whatever order its settings are written in', () => {
    expect(contentHash(catalogueDocument([SSO, EXPORTS]))).toBe(contentHash(catalogueDocument([EXPORTS, SSO])));
  });

  test('hashes differently when a setting gains a value', () => {
    const changed = { ...SSO, values: [...SSO.values, 'saml'] };
    expect(contentHash(catalogueDocument([changed, EXPORTS]))).not.toBe(contentHash(catalogueDocument([SSO, EXPORTS])));
  });
});

describe('checkConditions', () => {
  test('passes a condition on a listed setting and value', () => {
    const condition = { dimension: 'tenant-setting', key: 'auth-mode', values: ['sso'] };
    expect(checkConditions(variantFrontMatter(condition), [SSO])).toEqual({ errors: [], warnings: [] });
  });

  test('a setting the catalogue does not list is an error naming it', () => {
    const condition = { dimension: 'tenant-setting', key: 'login-style', values: ['sso'] };
    expect(checkConditions(variantFrontMatter(condition), [SSO])).toEqual({
      errors: ["variant 'sso-only' depends on tenant-setting 'login-style', which is not in the configuration catalogue"],
      warnings: []
    });
  });

  test('the right key under the wrong dimension is an error', () => {
    const condition = { dimension: 'feature-flag', key: 'auth-mode', values: ['sso'] };
    expect(checkConditions(variantFrontMatter(condition), [SSO]).errors).toHaveLength(1);
  });

  test('a value the catalogue does not list is a warning naming it', () => {
    const condition = { dimension: 'tenant-setting', key: 'auth-mode', values: ['sso', 'saml'] };
    expect(checkConditions(variantFrontMatter(condition), [SSO])).toEqual({
      errors: [],
      warnings: ["variant 'sso-only' uses value 'saml' of tenant-setting 'auth-mode', which the configuration catalogue does not list"]
    });
  });

  test('an undetermined setting accepts any value', () => {
    const condition = { dimension: 'tenant-setting', key: 'auth-mode', values: ['saml'] };
    const setting = { ...SSO, values: [], undetermined: 'set by the identity provider' };
    expect(checkConditions(variantFrontMatter(condition), [setting])).toEqual({ errors: [], warnings: [] });
  });

  test('a document without variants has nothing to check', () => {
    expect(checkConditions({}, [SSO])).toEqual({ errors: [], warnings: [] });
  });
});

describe('docs-document validate --catalogue', () => {
  const BODY = '# Sign in\n\n<!-- variant:sso-only -->\nUse your company account.\n<!-- /variant:sso-only -->\n';

  function writeGuide(condition) {
    const frontMatter = {
      schemaVersion: '1.0', key: 'sign-in', kind: 'user-guide', audience: ['end-user'], title: 'Sign in',
      variants: [{ id: 'sso-only', when: [condition] }]
    };
    return writeFile('out/sign-in.md', `---\n${yaml.dump(frontMatter)}---\n${BODY}`);
  }

  function writeCatalogue() {
    const document = { schemaVersion: '1.0', key: 'configuration', kind: 'configuration', audience: ['operator'], title: 'Configuration', catalogue: [SSO] };
    return writeFile('out/configuration.md', `---\n${yaml.dump(document)}---\n# Configuration\n`);
  }

  test('passes a variant on a catalogued setting', () => {
    const result = validateCli(writeGuide({ dimension: 'tenant-setting', key: 'auth-mode', values: ['sso'] }), '--catalogue', writeCatalogue());
    expect(result.stdout.trim()).toBe('ok');
    expect(result.stderr).toBe('');
  });

  test('fails a variant on a setting the catalogue does not list', () => {
    const result = validateCli(writeGuide({ dimension: 'tenant-setting', key: 'login-style', values: ['sso'] }), '--catalogue', writeCatalogue());
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("tenant-setting 'login-style'");
  });

  test('warns about an unlisted value and still passes', () => {
    const result = validateCli(writeGuide({ dimension: 'tenant-setting', key: 'auth-mode', values: ['saml'] }), '--catalogue', writeCatalogue());
    expect(result.status).toBe(0);
    expect(result.stderr).toContain("warning:");
    expect(result.stderr).toContain("'saml'");
  });

  test('without --catalogue the same document is not checked against one', () => {
    const result = validateCli(writeGuide({ dimension: 'tenant-setting', key: 'login-style', values: ['sso'] }));
    expect(result.status).toBe(0);
  });

  test('fails when the named file is not a catalogue', () => {
    const guide = writeGuide({ dimension: 'tenant-setting', key: 'auth-mode', values: ['sso'] });
    const result = validateCli(guide, '--catalogue', guide);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("has no 'catalogue' list");
  });

  test('fails a catalogue that leaves out a setting the project declares', () => {
    writeFile('.ensemble/docs.yaml', 'settings:\n  - dimension: tenant-setting\n    key: region\n    values: [eu, us]\n');
    const result = validateCli(writeCatalogue());
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("tenant-setting 'region' is declared");
  });
});

describe('how settings are found is not in code', () => {
  // Constitution rule 8: which libraries and frameworks hold a project's settings is the
  // discovery skill's business. A name appearing here means the code has started to decide it.
  const TOOL_NAMES = /launchdarkly|unleash|flagsmith|growthbook|optimizely|split\.io|configcat|featuremanagement|flipper|openfeature/i;

  test.each(['docs-catalogue.js', 'docs-document.js'])('%s names no feature-flag or tenancy tool', (file) => {
    expect(fs.readFileSync(path.join(LIB_DIR, file), 'utf8')).not.toMatch(TOOL_NAMES);
  });

  test('docs-catalogue.js treats no dimension specially', () => {
    const code = fs.readFileSync(path.join(LIB_DIR, 'docs-catalogue.js'), 'utf8').replace(/\/\*\*[\s\S]*?\*\//g, '');
    expect(code).not.toMatch(/feature-flag|tenant-setting/);
  });
});
