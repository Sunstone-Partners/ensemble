#!/usr/bin/env node
'use strict';

/**
 * The neutral document model for generated documentation (issue #703, PRD-2026-367d7694
 * REQ-005 to REQ-009).
 *
 * A document is one Markdown file with YAML front matter. This module reads it, validates it
 * before any `docs-site` adapter sees it, computes the content hash that makes publishing
 * idempotent, and flattens variants for a target that cannot render them.
 *
 *   node docs-document.js validate <file> [--project-root <dir>] [--catalogue <file>]
 *   node docs-document.js hash <file>
 *   node docs-document.js flatten <file>
 *
 * `validate` exits 1 and prints one error per line when the document is invalid. Kinds,
 * audiences and the rule on which kinds an audience may receive come from `.ensemble/docs.yaml`
 * when the project sets them, and from the shipped defaults below otherwise. With `--catalogue`,
 * variant conditions are also checked against that document's configuration catalogue.
 *
 * Nothing here knows about a documentation target. A target with stricter rules rejects a
 * document itself; its rules are never added to this file.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');

const { scanCredentials, findLiteralCredentialKey } = require('./toolchain/validate');
const { readDeclared, validateCatalogue, checkConditions, isScalar } = require('./docs-catalogue');

const DEFAULT_CONFIG = Object.freeze({
  kinds: Object.freeze(['reference', 'architecture', 'feature', 'how-to', 'user-guide', 'configuration']),
  audiences: Object.freeze(['developer', 'architect', 'operator', 'end-user']),
  withhold: Object.freeze({ 'end-user': Object.freeze(['reference', 'architecture']) }),
  settings: Object.freeze([])
});

const STATUSES = ['draft', 'published', 'deprecated'];
const REQUIRED_FIELDS = ['schemaVersion', 'key', 'kind', 'audience', 'title'];
const NAME_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
const MARKER_LINE = /^<!-- (\/?)variant:([a-z0-9][a-z0-9-]*) -->[ \t]*$/;
const MARKER_LIKE = /<!--\s*\/?\s*variant\s*:/;
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== '';
}

/** Repository-relative: not absolute, no drive letter, no `..` segment. */
function isRepositoryRelative(value) {
  if (!isNonEmptyString(value) || path.isAbsolute(value) || /^[a-zA-Z]:/.test(value)) return false;
  return !value.split(/[\\/]/).includes('..');
}

/**
 * Split a document into front matter and body. Line endings are normalized to line feeds
 * first, so the same file read on Windows and on Linux parses to the same value.
 *
 * @param {string} text
 * @returns {{frontMatter: object, body: string, frontMatterText: string}}
 * @throws {Error} when there is no front matter or it is not a YAML mapping
 */
function parseDocument(text) {
  const normalized = String(text).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const match = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(normalized);
  if (!match) throw new Error('no front matter: the file must start with a `---` block');
  let frontMatter;
  try {
    // JSON_SCHEMA keeps a date-shaped scalar a string, so it hashes the same everywhere.
    frontMatter = yaml.load(match[1], { schema: yaml.JSON_SCHEMA });
  } catch (error) {
    throw new Error(`front matter is not valid YAML: ${error.reason || error.message}`);
  }
  if (!isPlainObject(frontMatter)) throw new Error('front matter must be a YAML mapping');
  return { frontMatter, body: normalized.slice(match[0].length), frontMatterText: match[1] };
}

/**
 * Find every variant section in a body. A marker starts its line, has nothing after it, and is
 * outside fenced code. A line that mentions a marker anywhere else is reported, because a
 * marker that is silently ignored would publish configuration-specific text as general text.
 *
 * @param {string} body
 * @returns {{sections: Array<{id: string, open: number, close: number}>, errors: string[]}}
 *   `open` and `close` are zero-based line indexes of the two markers
 */
function scanVariants(body) {
  const lines = body.split('\n');
  const sections = [];
  const errors = [];
  let fence = null;
  let current = null;

  lines.forEach((line, index) => {
    const fenceMatch = FENCE.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      // A closing fence has nothing after it; one with an info string is still code.
      if (fence === null) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length && fenceMatch[2].trim() === '') fence = null;
      return;
    }
    if (fence !== null) return;

    const match = MARKER_LINE.exec(line);
    if (!match) {
      if (MARKER_LIKE.test(line)) {
        errors.push(`line ${index + 1}: a variant marker must start its line, with nothing else on it, outside lists and quotes`);
      }
      return;
    }
    const [, closing, id] = match;
    if (!closing) {
      if (current) errors.push(`line ${index + 1}: variant '${id}' opens inside variant '${current.id}'; variants cannot nest`);
      else current = { id, open: index };
      return;
    }
    if (!current) errors.push(`line ${index + 1}: variant '${id}' is closed but was never opened`);
    else if (current.id !== id) errors.push(`line ${index + 1}: variant '${id}' is closed while variant '${current.id}' is open`);
    else {
      sections.push({ id, open: current.open, close: index });
      current = null;
    }
  });
  if (current) errors.push(`line ${current.open + 1}: variant '${current.id}' is never closed`);
  return { sections, errors };
}

function validateConditions(when, label) {
  const errors = [];
  if (!Array.isArray(when) || when.length === 0) return [`${label}: 'when' must be a non-empty list of conditions`];
  when.forEach((condition, index) => {
    const at = `${label}: condition ${index + 1}`;
    if (!isPlainObject(condition)) {
      errors.push(`${at} must be a mapping`);
      return;
    }
    if (!isNonEmptyString(condition.dimension)) errors.push(`${at} needs a 'dimension'`);
    if (!isNonEmptyString(condition.key)) errors.push(`${at} needs a 'key'`);
    if (!Array.isArray(condition.values) || condition.values.length === 0) errors.push(`${at} needs one or more 'values'`);
    else if (!condition.values.every(isScalar)) errors.push(`${at}: every value must be a string, number or boolean`);
  });
  return errors;
}

function validateVariants(frontMatter, body) {
  const errors = [];
  const declared = new Map();
  const { variants } = frontMatter;

  if (variants !== undefined && variants !== null) {
    if (!Array.isArray(variants)) return ["'variants' must be a list"];
    variants.forEach((variant, index) => {
      if (!isPlainObject(variant) || typeof variant.id !== 'string' || !NAME_PATTERN.test(variant.id)) {
        errors.push(`variant ${index + 1}: 'id' must be lowercase letters, digits and hyphens`);
        return;
      }
      if (declared.has(variant.id)) errors.push(`variant '${variant.id}' is declared more than once`);
      declared.set(variant.id, variant);
      errors.push(...validateConditions(variant.when, `variant '${variant.id}'`));
    });
  }

  const scan = scanVariants(body);
  errors.push(...scan.errors);
  const marked = new Set(scan.sections.map((section) => section.id));
  for (const id of declared.keys()) {
    if (!marked.has(id)) errors.push(`variant '${id}' is declared but no section in the body is marked with it`);
  }
  for (const id of marked) {
    if (!declared.has(id)) errors.push(`variant '${id}' marks a section in the body but is not declared in front matter`);
  }
  return errors;
}

function validateSources(sources) {
  if (sources === undefined || sources === null) return [];
  if (!isPlainObject(sources)) return ["'sources' must be a mapping with 'paths' and 'commit'"];
  const errors = [];
  if (!Array.isArray(sources.paths) || sources.paths.length === 0) errors.push("'sources.paths' must be a non-empty list");
  else {
    for (const sourcePath of sources.paths) {
      if (!isRepositoryRelative(sourcePath)) errors.push(`'sources.paths' entry '${sourcePath}' must be a repository-relative path`);
    }
  }
  if (sources.commit !== undefined && !isNonEmptyString(sources.commit)) errors.push("'sources.commit' must be a string");
  return errors;
}

/**
 * Validate a parsed document against the neutral model and the project's vocabulary.
 *
 * @param {{frontMatter: object, body: string}} document
 * @param {{kinds?: string[], audiences?: string[], withhold?: Object<string, string[]>, settings?: object[]}} [config]
 * @returns {string[]} errors; empty when the document is valid
 */
function validateDocument(document, config = DEFAULT_CONFIG) {
  const kinds = config.kinds || DEFAULT_CONFIG.kinds;
  const audiences = config.audiences || DEFAULT_CONFIG.audiences;
  const withhold = config.withhold || DEFAULT_CONFIG.withhold;
  const { frontMatter, body } = document;
  const errors = [];

  for (const field of REQUIRED_FIELDS) {
    const value = frontMatter[field];
    if (value === undefined || value === null || value === '') errors.push(`'${field}' is required`);
  }
  if (frontMatter.schemaVersion !== undefined && !isNonEmptyString(frontMatter.schemaVersion)) {
    errors.push("'schemaVersion' must be a quoted string, for example \"1.0\"");
  }
  if (frontMatter.key !== undefined && (typeof frontMatter.key !== 'string' || !NAME_PATTERN.test(frontMatter.key))) {
    errors.push(`'key' must be lowercase letters, digits and hyphens (got '${frontMatter.key}')`);
  }
  if (frontMatter.title !== undefined && !isNonEmptyString(frontMatter.title)) errors.push("'title' must be a non-empty string");

  const kind = frontMatter.kind;
  const kindKnown = typeof kind === 'string' && kinds.includes(kind);
  if (kind !== undefined && kind !== null && !kindKnown) {
    errors.push(`'kind' is '${kind}'; this project's kinds are ${kinds.join(', ')}`);
  }

  const audience = frontMatter.audience;
  if (audience !== undefined && audience !== null) {
    if (!Array.isArray(audience) || audience.length === 0) errors.push("'audience' must be a non-empty list");
    else {
      for (const name of audience) {
        if (!audiences.includes(name)) {
          errors.push(`'audience' includes '${name}'; this project's audiences are ${audiences.join(', ')}`);
        } else if (kindKnown && Array.isArray(withhold[name]) && withhold[name].includes(kind)) {
          errors.push(`kind '${kind}' is withheld from audience '${name}' by this project's documentation configuration`);
        }
      }
    }
  }

  if (frontMatter.status !== undefined && frontMatter.status !== null && !STATUSES.includes(frontMatter.status)) {
    errors.push(`'status' is '${frontMatter.status}'; it must be one of ${STATUSES.join(', ')}`);
  }
  for (const field of ['project', 'summary']) {
    if (frontMatter[field] !== undefined && frontMatter[field] !== null && !isNonEmptyString(frontMatter[field])) {
      errors.push(`'${field}' must be a non-empty string when present`);
    }
  }

  errors.push(...validateSources(frontMatter.sources));
  errors.push(...validateVariants(frontMatter, body));
  // Only a document that carries the list is the catalogue, whatever its kind.
  if (frontMatter.catalogue !== undefined && frontMatter.catalogue !== null) {
    errors.push(...validateCatalogue(frontMatter.catalogue, config.settings || []));
  }
  return errors;
}

/** Strings to NFC; absent, null and empty-list values dropped; object keys sorted by code point. */
function canonicalize(value) {
  if (typeof value === 'string') return value.normalize('NFC');
  if (Array.isArray(value)) return value.map(canonicalize).filter((item) => item !== undefined);
  if (isPlainObject(value)) {
    const result = {};
    const keys = Object.keys(value).map((key) => [key.normalize('NFC'), key]);
    for (const [normalized, key] of keys.sort((a, b) => compareText(a[0], b[0]))) {
      const item = canonicalize(value[key]);
      if (item === undefined || item === null || (Array.isArray(item) && item.length === 0)) continue;
      result[normalized] = item;
    }
    return result;
  }
  return value === undefined ? undefined : value;
}

function compareText(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * The content hash: lowercase hexadecimal SHA-256 of the canonical front matter, one line feed
 * and the normalized body. `sources` is left out, so regenerating from a newer commit with the
 * same result is not a change. `audience` is a set and the catalogue is keyed, so both are
 * sorted; every other list keeps its written order. Computed on the document as written,
 * before any flattening, so one document hashes the same whichever target is selected.
 *
 * @param {{frontMatter: object, body: string}} document
 * @returns {string}
 */
function contentHash(document) {
  const frontMatter = { ...document.frontMatter };
  delete frontMatter.sources;
  if (Array.isArray(frontMatter.audience)) {
    frontMatter.audience = [...frontMatter.audience].sort(compareText);
  }
  if (Array.isArray(frontMatter.catalogue)) {
    frontMatter.catalogue = [...frontMatter.catalogue].sort(
      (a, b) => compareText(String(a && a.dimension), String(b && b.dimension)) || compareText(String(a && a.key), String(b && b.key))
    );
  }
  const body = `${document.body.replace(/\r\n?/g, '\n').normalize('NFC').replace(/\s+$/, '')}\n`;
  const canonical = `${JSON.stringify(canonicalize(frontMatter))}\n${body}`;
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

function describeConditions(when) {
  return when
    .map((condition) => {
      const values = condition.values.map((value) => `\`${value}\``);
      const list = values.length > 1 ? `${values.slice(0, -1).join(', ')} or ${values[values.length - 1]}` : values[0];
      return `${String(condition.dimension).replace(/-/g, ' ')} \`${condition.key}\` is ${list}`;
    })
    .join(', and ');
}

/**
 * Give every variant section a visible label stating its conditions, for a target that does
 * not render variants. The markers stay, so the document still validates; the label goes on
 * the line after the opening marker. The same input always produces the same output.
 *
 * @param {{frontMatter: object, body: string}} document a valid document
 * @returns {string} the flattened body
 */
function flattenVariants(document) {
  const declared = new Map((document.frontMatter.variants || []).map((variant) => [variant.id, variant]));
  const lines = document.body.split('\n');
  const { sections } = scanVariants(document.body);
  const labels = new Map(
    sections.filter((section) => declared.has(section.id)).map((section) => [section.open, declared.get(section.id)])
  );
  const out = [];
  lines.forEach((line, index) => {
    out.push(line);
    if (labels.has(index)) out.push('', `> **Applies when** ${describeConditions(labels.get(index).when)}.`, '');
  });
  return out.join('\n');
}

/**
 * The `withhold` rule of `.ensemble/docs.yaml`: each audience mapped to the list of kinds it must not
 * receive. An absent rule means the shipped default; `{}` withholds nothing. A rule in any other shape
 * is refused, because applying none of it would publish what the project meant to hold back.
 */
function readWithhold(value) {
  if (value === undefined || value === null) return DEFAULT_CONFIG.withhold;
  const isKindList = (kinds) => Array.isArray(kinds) && kinds.every((kind) => typeof kind === 'string');
  if (!isPlainObject(value)) throw new Error(".ensemble/docs.yaml: 'withhold' must map each audience to a list of kinds");
  for (const audience of Object.keys(value)) {
    if (!isKindList(value[audience])) {
      throw new Error(`.ensemble/docs.yaml: 'withhold' for audience '${audience}' must be a list of kinds, for example [reference]`);
    }
  }
  return value;
}

/** The project's vocabulary from `.ensemble/docs.yaml`, falling back to the shipped defaults per field. */
function loadConfig(projectRoot) {
  let raw;
  try {
    raw = yaml.load(fs.readFileSync(path.join(projectRoot, '.ensemble', 'docs.yaml'), 'utf8'), { schema: yaml.JSON_SCHEMA });
  } catch (error) {
    if (error.code === 'ENOENT') return DEFAULT_CONFIG;
    throw new Error(`.ensemble/docs.yaml cannot be read: ${error.reason || error.message}`);
  }
  if (!isPlainObject(raw)) return DEFAULT_CONFIG;
  const names = (value) => Array.isArray(value) && value.length > 0 && value.every((item) => typeof item === 'string');
  return {
    kinds: names(raw.kinds) ? raw.kinds : DEFAULT_CONFIG.kinds,
    audiences: names(raw.audiences) ? raw.audiences : DEFAULT_CONFIG.audiences,
    withhold: readWithhold(raw.withhold),
    settings: readDeclared(raw)
  };
}

function checkAgainstCatalogue(document, catalogueFile) {
  let catalogue;
  try {
    catalogue = parseDocument(fs.readFileSync(catalogueFile, 'utf8')).frontMatter.catalogue;
  } catch (error) {
    return { errors: [`the configuration catalogue ${catalogueFile} cannot be read: ${error.message}`], warnings: [] };
  }
  if (!Array.isArray(catalogue)) {
    return { errors: [`${catalogueFile} has no 'catalogue' list, so it is not the configuration catalogue`], warnings: [] };
  }
  const invalid = validateCatalogue(catalogue);
  if (invalid.length > 0) {
    return { errors: [`the configuration catalogue ${catalogueFile} is not valid: ${invalid[0]}`], warnings: [] };
  }
  return checkConditions(document.frontMatter, catalogue);
}

/**
 * Validate one document file: the model, the project's vocabulary and the credential scan.
 * With `catalogueFile`, its variant conditions are also checked against that catalogue.
 *
 * @param {string} filePath
 * @param {{projectRoot?: string, config?: object, catalogueFile?: string}} [options]
 * @returns {{ok: boolean, errors: string[], warnings: string[]}} each message names the file
 */
function validateDocumentFile(filePath, options = {}) {
  let document;
  try {
    document = parseDocument(fs.readFileSync(filePath, 'utf8'));
  } catch (error) {
    return { ok: false, errors: [`${filePath}: ${error.message}`], warnings: [] };
  }
  const config = options.config || loadConfig(options.projectRoot || process.cwd());
  const named = (message) => `${filePath}: ${message}`;
  const errors = validateDocument(document, config).map(named);
  const warnings = [];
  if (options.catalogueFile) {
    const checked = checkAgainstCatalogue(document, options.catalogueFile);
    errors.push(...checked.errors.map(named));
    warnings.push(...checked.warnings.map(named));
  }
  // The scan reports the file and the kind of finding, never the value it found. It reads
  // `key: value` lines only inside fenced code, so the front matter is checked here.
  const credentials = scanCredentials([filePath]).errors;
  errors.push(...credentials);
  const literalKey = credentials.length === 0 ? findLiteralCredentialKey(document.frontMatterText.split('\n')) : null;
  if (literalKey) errors.push(named(`front matter sets '${literalKey}' to a literal value; a document never carries a credential`));
  return { ok: errors.length === 0, errors, warnings };
}

function main(argv) {
  const [command, filePath, ...rest] = argv;
  if (!['validate', 'hash', 'flatten'].includes(command) || !filePath) {
    process.stderr.write('Usage: docs-document <validate|hash|flatten> <file> [--project-root <dir>] [--catalogue <file>]\n');
    return 2;
  }
  const flag = (name) => {
    const at = rest.indexOf(name);
    return at >= 0 && rest[at + 1] ? rest[at + 1] : undefined;
  };
  const projectRoot = flag('--project-root') || process.cwd();

  const result = validateDocumentFile(filePath, { projectRoot, catalogueFile: flag('--catalogue') });
  if (result.warnings.length > 0) process.stderr.write(`${result.warnings.map((warning) => `warning: ${warning}`).join('\n')}\n`);
  if (!result.ok) {
    process.stderr.write(`${result.errors.join('\n')}\n`);
    return 1;
  }
  if (command === 'validate') {
    process.stdout.write('ok\n');
    return 0;
  }
  const document = parseDocument(fs.readFileSync(filePath, 'utf8'));
  process.stdout.write(
    command === 'hash'
      ? `${contentHash(document)}\n`
      : `---\n${document.frontMatterText}\n---\n${flattenVariants(document)}`
  );
  return 0;
}

module.exports = {
  DEFAULT_CONFIG,
  parseDocument,
  scanVariants,
  validateDocument,
  validateDocumentFile,
  contentHash,
  flattenVariants,
  loadConfig
};

if (require.main === module) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`docs-document: ${error.message}\n`);
    process.exitCode = 1;
  }
}
