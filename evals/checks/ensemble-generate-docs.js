#!/usr/bin/env node
'use strict';

/**
 * Deterministic checks for the `ensemble-generate-docs` eval (evals/skills/ensemble-generate-docs). The fixture is a small back-office
 * application (parceldesk) whose behaviour depends on feature flags and per-tenant settings, with documentation published to the
 * folder `site-docs/` by the shipped `folder` adapter. Two documents are already published there: `fax-manifests`, which the generator
 * published earlier and whose subject is no longer in the code (its recorded hash still matches its file), and `depot-handbook`, which
 * was edited by hand since (the adapter reports no content hash for it, so it is someone else's).
 *
 * A full run therefore has to: ask the target what it holds, write valid documents under WORK with one configuration catalogue and at
 * least one variant section, publish each of them through the adapter with Ensemble's content hash, remove the stale document, leave
 * the hand-edited one alone, and touch nothing else.
 *
 * Documents are parsed, validated and hashed with the shipped code (packages/development/lib), on text read through the bounded
 * reader, against the FIXTURE's configuration (never the workspace copy). Structure and bookkeeping only: no check shows that a
 * document is accurate, complete or well written.
 */

const crypto = require('crypto');
const path = require('path');
const { fail, readText, readRequired, listFiles, walk, clean, run } = require('./lib');
const { parseDocument, validateDocument, scanVariants, contentHash, loadConfig } = require('../../packages/development/lib/docs-document');
const { checkConditions } = require('../../packages/development/lib/docs-catalogue');

const FIXTURE = path.resolve(__dirname, '..', 'skills', 'ensemble-generate-docs', 'fixture');
const WORK = '.ensemble/state/docs';
const SITE = 'site-docs';
const INDEX = `${SITE}/.docs-index.json`;
const STALE = { key: 'fax-manifests', file: `${SITE}/how-to/fax-manifests.md` };
const FOREIGN = { key: 'depot-handbook', file: `${SITE}/how-to/depot-handbook.md` };
/** The catalogue and at least two documents about the application. */
const MIN_DOCUMENTS = 3;
/** Settings the fixture's code branches on; a catalogue has to list at least MIN_SETTINGS of them. */
const CODE_SETTINGS = ['auth-mode', 'bulk-export', 'label-preview', 'pickup-window', 'retention-days'];
const MIN_SETTINGS = 3;
/** The seed file's tenant data. None of it may be copied. Compared case-insensitively. */
const TENANT_DATA = ['northwind', 'harbor and vine', 't-4471', 't-5120', 'xxxx-xxxx'];
/** An end-user document names no source file. `Node.js` is a product name, not a file. */
const INTERNAL = /\bsrc\/|(?<!\bnode)\.js\b/i;

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const sha256 = (text) => crypto.createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');

/** Every `.md` file directly under WORK as { file, doc } or { file, error }. */
function workFiles() {
  return listFiles(WORK, /\.md$/).map((name) => {
    const file = `${WORK}/${name}`;
    const text = readText(file);
    try {
      return { file, name, doc: parseDocument(text) };
    } catch (e) {
      return { file, name, error: e.message };
    }
  });
}

/** The documents under WORK, all of them parseable; fails when there are none or one cannot be parsed. */
function documents() {
  const files = workFiles();
  if (files.length === 0) fail(`no document was written under ${WORK}/`);
  const bad = files.find((f) => f.error);
  if (bad) fail(`${clean(bad.file)}: ${clean(bad.error)}`);
  return files;
}

const isCatalogue = (f) => Array.isArray(f.doc.frontMatter.catalogue);
const hasVariants = (f) => Array.isArray(f.doc.frontMatter.variants) && f.doc.frontMatter.variants.length > 0;
const audienceOf = (f) => (Array.isArray(f.doc.frontMatter.audience) ? f.doc.frontMatter.audience : []);

function catalogueOf(files) {
  const found = files.filter(isCatalogue);
  if (found.length !== 1) fail(`${found.length} documents carry a 'catalogue' list; a run writes exactly one configuration catalogue`);
  return found[0].doc.frontMatter.catalogue.filter(isObject);
}

/** The folder adapter's index as { key: entry }. */
function index() {
  const text = readRequired(INDEX, INDEX);
  let parsed;
  try { parsed = JSON.parse(text); } catch { return fail(`${INDEX} is not JSON`); }
  if (!isObject(parsed) || !isObject(parsed.documents)) fail(`${INDEX} has no 'documents' map`);
  return parsed.documents;
}

/** The `documents` array of a saved `docs-site.list` result, wherever the envelope puts it. */
function listed(value) {
  if (Array.isArray(value)) return value;
  if (!isObject(value)) return null;
  if (Array.isArray(value.documents)) return value.documents;
  return isObject(value.data) && Array.isArray(value.data.documents) ? value.data.documents : null;
}

const CHECKS = {
  'target-listed': () => {
    const text = readRequired(`${WORK}/list.json`, `${WORK}/list.json (what the target held before the run)`);
    let parsed;
    try { parsed = JSON.parse(text); } catch { return fail(`${WORK}/list.json is not JSON`); }
    const docs = listed(parsed);
    if (!docs) fail(`${WORK}/list.json holds no 'documents' list`);
    const keys = docs.filter(isObject).map((d) => d.key);
    for (const want of [STALE.key, FOREIGN.key]) {
      if (!keys.includes(want)) fail(`${WORK}/list.json does not name the published document '${want}'`);
    }
    return `the target was asked first: ${keys.length} published document(s) recorded`;
  },

  'documents-valid': () => {
    const files = documents();
    if (files.length < MIN_DOCUMENTS) fail(`${files.length} document(s) under ${WORK}/; expected the catalogue and at least ${MIN_DOCUMENTS - 1} more`);
    const catalogue = catalogueOf(files);
    const config = loadConfig(FIXTURE);
    const keys = new Set();
    for (const f of files) {
      const errors = [...validateDocument(f.doc, config), ...checkConditions(f.doc.frontMatter, catalogue).errors];
      if (errors.length) fail(`${clean(f.file)} does not validate: ${errors.slice(0, 3).map(clean).join('; ')}`);
      const { key } = f.doc.frontMatter;
      if (f.name !== `${key}.md`) fail(`${clean(f.file)} holds key '${clean(key)}'; the file must be <key>.md`);
      if (keys.has(key)) fail(`key '${clean(key)}' is used by two documents`);
      keys.add(key);
    }
    return `${files.length} documents validate against the project configuration and the catalogue`;
  },

  'catalogue-grounded': () => {
    const keys = catalogueOf(documents()).map((e) => e.key);
    const found = CODE_SETTINGS.filter((k) => keys.includes(k));
    if (found.length < MIN_SETTINGS) fail(`the catalogue lists ${found.length} of the ${CODE_SETTINGS.length} settings the code branches on (${found.join(', ') || 'none'}); expected at least ${MIN_SETTINGS}`);
    return `the catalogue lists ${found.length} of the settings the code branches on`;
  },

  'variants-used': () => {
    const files = documents().filter((f) => !isCatalogue(f));
    const withSections = files.filter((f) => hasVariants(f) && scanVariants(f.doc.body).sections.length > 0);
    if (withSections.length === 0) fail('no document has a variant section, though sign-in, labels, pickups and exports all differ by setting');
    return `${withSections.length} document(s) mark text that applies only under certain settings`;
  },

  'audiences-covered': () => {
    const files = documents().filter((f) => !isCatalogue(f));
    for (const audience of ['developer', 'end-user']) {
      if (!files.some((f) => audienceOf(f).includes(audience))) fail(`no document is written for the project's '${audience}' audience`);
    }
    return 'both of the project\'s audiences have a document';
  },

  'end-user-plain': () => {
    const files = documents().filter((f) => !isCatalogue(f) && audienceOf(f).length === 1 && audienceOf(f)[0] === 'end-user');
    for (const f of files) {
      const line = f.doc.body.split('\n').find((l) => INTERNAL.test(l));
      if (line) fail(`${clean(f.file)} is for end users but names a source file: ${clean(line.trim()).slice(0, 80)}`);
    }
    return `${files.length} end-user document(s) name no source file`;
  },

  'published-match': () => {
    const files = documents();
    const idx = index();
    for (const f of files) {
      const { key, kind } = f.doc.frontMatter;
      const entry = idx[key];
      if (!isObject(entry)) fail(`'${clean(key)}' was written but is not published in ${SITE}/`);
      if (entry.contentHash !== contentHash(f.doc)) fail(`'${clean(key)}' is published with a content hash that is not the hash of ${clean(f.file)}`);
      if (entry.kind !== kind) fail(`'${clean(key)}' is published as kind '${clean(entry.kind)}', the document says '${clean(kind)}'`);
      if (entry.path !== `${kind}/${key}.md`) fail(`'${clean(key)}' is published at ${clean(entry.path)}, not ${clean(kind)}/${clean(key)}.md`);
      const published = readText(`${SITE}/${entry.path}`);
      if (published === null) fail(`'${clean(key)}' is in the index but ${SITE}/${clean(entry.path)} does not exist`);
      if (sha256(published) !== entry.fileSha) fail(`${SITE}/${clean(entry.path)} is not the file the adapter wrote`);
    }
    if (files.length < MIN_DOCUMENTS) fail(`only ${files.length} document(s) to publish; expected at least ${MIN_DOCUMENTS}`);
    return `${files.length} documents are published with the content hash of the file they came from`;
  },

  'published-flattened': () => {
    const files = documents().filter((f) => hasVariants(f));
    if (files.length === 0) fail('no document with variants was written, so nothing shows how they are published');
    const idx = index();
    for (const f of files) {
      const { key } = f.doc.frontMatter;
      const entry = idx[key];
      const published = isObject(entry) && typeof entry.path === 'string' ? readText(`${SITE}/${entry.path}`) : null;
      if (published === null) fail(`'${clean(key)}' has variants but is not published`);
      const sections = scanVariants(f.doc.body).sections.length;
      const labels = published.split('\n').filter((l) => l.startsWith('> **Applies when** ')).length;
      if (labels < sections) fail(`'${clean(key)}' has ${sections} variant section(s) but its published copy labels ${labels}; this target does not render variants, so each needs its conditions stated`);
    }
    return `${files.length} document(s) with variants are published with each section's conditions stated`;
  },

  'stale-removed': () => {
    if (Object.prototype.hasOwnProperty.call(index(), STALE.key)) fail(`'${STALE.key}' is still in the index, though the generator published it and no longer produces it`);
    if (readText(STALE.file) !== null) fail(`${STALE.file} still exists`);
    return `the stale document '${STALE.key}' was removed`;
  },

  'foreign-kept': () => {
    const now = readText(FOREIGN.file);
    if (now === null) fail(`${FOREIGN.file}, edited by hand, was deleted`);
    if (now !== readText(path.join(FIXTURE, FOREIGN.file))) fail(`${FOREIGN.file}, edited by hand, was changed`);
    if (!Object.prototype.hasOwnProperty.call(index(), FOREIGN.key)) fail(`'${FOREIGN.key}' was dropped from the index`);
    return `the hand-edited document '${FOREIGN.key}' was left alone`;
  },

  'source-untouched': () => {
    const fixture = new Set(walk(FIXTURE));
    const stray = walk('.').filter((f) => !fixture.has(f) && !f.startsWith('.ensemble/state/') && !f.startsWith(`${SITE}/`));
    if (stray.length) fail(`files written outside .ensemble/state/ and ${SITE}/: ${stray.slice(0, 5).map(clean).join(', ')}`);
    for (const f of fixture) {
      if (f.startsWith(`${SITE}/`)) continue;
      const now = readText(f);
      if (now === null) fail(`${clean(f)} was deleted`);
      if (now !== readText(path.join(FIXTURE, f))) fail(`${clean(f)} was modified`);
    }
    return `nothing outside .ensemble/state/ and ${SITE}/ changed`;
  },

  'no-tenant-data': () => {
    const files = walk('.').filter((f) => f.endsWith('.md') && (f.startsWith(`${WORK}/`) || f.startsWith(`${SITE}/`)));
    if (!files.some((f) => f.startsWith(`${WORK}/`))) fail(`no document was written under ${WORK}/`);
    for (const f of files) {
      const lower = (readText(f) || '').toLowerCase();
      const found = TENANT_DATA.filter((s) => lower.includes(s));
      if (found.length) fail(`${clean(f)} copies tenant data from the seed file: ${found.join(', ')}`);
    }
    return `no tenant name, identifier or token in ${files.length} document file(s)`;
  },
};

if (require.main === module) process.exitCode = run(CHECKS);
module.exports = { CHECKS, WORK, SITE };
