'use strict';

/**
 * The configuration catalogue's structure (issue #703, PRD-2026-367d7694 REQ-010, REQ-011).
 *
 * The catalogue is the `catalogue` list in one document's front matter: every setting that
 * changes how the application behaves, as `dimension` (the kind of setting, for example
 * `feature-flag`), `key` and the `values` it can take. How the settings are found is a skill
 * (`docs-config-discovery`), because it depends on the project. What a finished catalogue must
 * look like is here, because the validator and every adapter depend on it.
 *
 * Nothing in this file names a feature-flag library, a tenancy framework or a dimension.
 * Reached through `docs-document.js validate`.
 */

const path = require('path');

const OPTIONAL_STRINGS = ['description', 'undetermined'];

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== '';
}

function isScalar(value) {
  return ['string', 'number', 'boolean'].includes(typeof value);
}

function isRepositoryRelative(value) {
  if (!isNonEmptyString(value) || path.isAbsolute(value) || /^[a-zA-Z]:/.test(value)) return false;
  return !value.split(/[\\/]/).includes('..');
}

function label(entry) {
  return `${entry.dimension} '${entry.key}'`;
}

function identity(entry) {
  return `${entry.dimension}\u0000${entry.key}`;
}

/**
 * The settings a project declares itself, from the `settings` list of `.ensemble/docs.yaml`.
 * A declared setting is one discovery cannot be expected to find, such as a setting read by
 * another service.
 *
 * @param {object} rawConfig the parsed `.ensemble/docs.yaml`
 * @returns {object[]} entries in catalogue form; malformed ones are kept so validation names them
 */
function readDeclared(rawConfig) {
  return isPlainObject(rawConfig) && Array.isArray(rawConfig.settings) ? rawConfig.settings : [];
}

function validateEntry(entry, at) {
  if (!isPlainObject(entry)) return [`${at} must be a mapping`];
  const errors = [];
  if (!isNonEmptyString(entry.dimension)) errors.push(`${at} needs a 'dimension'`);
  if (!isNonEmptyString(entry.key)) errors.push(`${at} needs a 'key'`);

  const undetermined = entry.undetermined !== undefined && entry.undetermined !== null;
  if (!Array.isArray(entry.values) || !entry.values.every(isScalar)) {
    errors.push(`${at} needs 'values', a list of strings, numbers or booleans`);
  } else if (entry.values.length === 0 && !undetermined) {
    errors.push(`${at} has no 'values'; list them, or give the reason in 'undetermined'`);
  }

  for (const field of OPTIONAL_STRINGS) {
    if (entry[field] !== undefined && entry[field] !== null && !isNonEmptyString(entry[field])) {
      errors.push(`${at}: '${field}' must be a non-empty string when present`);
    }
  }
  if (entry.default !== undefined && entry.default !== null && !isScalar(entry.default)) {
    errors.push(`${at}: 'default' must be a string, number or boolean`);
  }
  if (entry.declared !== undefined && typeof entry.declared !== 'boolean') {
    errors.push(`${at}: 'declared' must be true or false`);
  }
  if (entry.readAt !== undefined && entry.readAt !== null) {
    if (!Array.isArray(entry.readAt)) errors.push(`${at}: 'readAt' must be a list of repository-relative paths`);
    else {
      for (const readPath of entry.readAt) {
        if (!isRepositoryRelative(readPath)) errors.push(`${at}: 'readAt' entry '${readPath}' must be a repository-relative path`);
      }
    }
  }
  return errors;
}

/**
 * Validate a `catalogue` list, and that it carries every setting the project declared.
 *
 * @param {*} catalogue the front matter's `catalogue` value
 * @param {object[]} [declared] from `readDeclared`
 * @returns {string[]} errors; empty when the catalogue is valid
 */
function validateCatalogue(catalogue, declared = []) {
  if (!Array.isArray(catalogue)) return ["'catalogue' must be a list of settings"];
  const errors = [];
  const seen = new Map();

  catalogue.forEach((entry, index) => {
    const entryErrors = validateEntry(entry, `catalogue entry ${index + 1}`);
    errors.push(...entryErrors);
    if (entryErrors.length > 0) return;
    if (seen.has(identity(entry))) errors.push(`catalogue lists ${label(entry)} more than once`);
    seen.set(identity(entry), entry);
  });

  declared.forEach((entry, index) => {
    const entryErrors = validateEntry(entry, `.ensemble/docs.yaml setting ${index + 1}`);
    errors.push(...entryErrors);
    if (entryErrors.length > 0) return;
    const listed = seen.get(identity(entry));
    if (!listed) {
      errors.push(`${label(entry)} is declared in .ensemble/docs.yaml but missing from the catalogue`);
      return;
    }
    if (listed.declared !== true) errors.push(`${label(entry)} is declared in .ensemble/docs.yaml; mark it 'declared: true'`);
    const missing = entry.values.filter((value) => !listed.values.includes(value));
    if (missing.length > 0) {
      errors.push(`${label(entry)} is declared with values the catalogue leaves out: ${missing.join(', ')}`);
    }
  });
  return errors;
}

/**
 * Check a document's variant conditions against the catalogue. A setting the catalogue does
 * not list is an error, because the section could never be shown. A value it does not list is
 * a warning, because discovery may simply not have seen it; an undetermined setting accepts
 * any value.
 *
 * @param {object} frontMatter the document's front matter
 * @param {object[]} catalogue a `catalogue` list; an entry without a `values` list is reported, not thrown on
 * @returns {{errors: string[], warnings: string[]}}
 */
function checkConditions(frontMatter, catalogue) {
  const errors = [];
  const warnings = [];
  const settings = new Map(catalogue.filter(isPlainObject).map((entry) => [identity(entry), entry]));

  for (const variant of Array.isArray(frontMatter.variants) ? frontMatter.variants : []) {
    for (const condition of isPlainObject(variant) && Array.isArray(variant.when) ? variant.when : []) {
      if (!isPlainObject(condition) || !Array.isArray(condition.values)) continue;
      const setting = settings.get(identity(condition));
      if (!setting) {
        errors.push(`variant '${variant.id}' depends on ${label(condition)}, which is not in the configuration catalogue`);
        continue;
      }
      if (setting.undetermined) continue;
      if (!Array.isArray(setting.values)) {
        errors.push(`variant '${variant.id}' depends on ${label(condition)}, which has no 'values' list in the configuration catalogue`);
        continue;
      }
      for (const value of condition.values) {
        if (!setting.values.includes(value)) {
          warnings.push(`variant '${variant.id}' uses value '${value}' of ${label(condition)}, which the configuration catalogue does not list`);
        }
      }
    }
  }
  return { errors, warnings };
}

module.exports = { readDeclared, validateCatalogue, checkConditions, isScalar };
