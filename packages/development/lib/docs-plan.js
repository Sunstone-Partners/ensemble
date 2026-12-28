#!/usr/bin/env node
'use strict';

/**
 * The publishing plan for generated documentation (issue #703, PRD-2026-367d7694 REQ-013,
 * REQ-014, REQ-015, REQ-016).
 *
 *   node docs-plan.js --dir <folder> --published <list.json> [--describe <describe.json>]
 *                     [--scoped] [--project-root <dir>]
 *
 * `--dir` holds the document files a run produced. `--published` is the saved output of
 * `docs-site.list`, and `--describe` of `docs-site.describe` when the adapter has it; each may
 * be the `toolchain-cli --json` envelope or its `data`. Prints the plan as JSON and exits 1
 * when any document is invalid, 2 when the plan cannot be built.
 *
 * Every document is validated here, so a writer's own statement that a document is valid is
 * never what lets it through. A document is then classified by comparing its content hash
 * with the one the target returned:
 *
 *   create     the target does not hold the key
 *   update     the target holds the key with a different hash, or with none
 *   unchanged  the target holds the key with the same hash
 *
 * A key the target holds and this run did not produce is `remove` only when the target
 * returned a content hash for it: only a `docs-site.upsert` records one, so it marks a
 * document this tool published. Without one the document is `foreign` and is left alone.
 * A document whose regeneration failed is never removed, whether it failed validation or could
 * not be parsed at all: a file that cannot be parsed stands for the key in its name, `<key>.md`.
 *
 * With `--scoped` the run covered only part of the project (a path, a subject or one audience),
 * so a key it did not produce says nothing about that document. Those keys are listed under
 * `outOfScope` and `remove` is empty.
 */

const fs = require('fs');
const path = require('path');

const { parseDocument, validateDocumentFile, contentHash, flattenVariants, loadConfig } = require('./docs-document');

const FLATTENED_DIR = '.flattened';

function toPosix(filePath) {
  return filePath.split(path.sep).join('/');
}

/** Accept a `toolchain-cli --json` envelope, its `data`, or (for a list) the bare array. */
function unwrap(value, listField) {
  let inner = value;
  if (inner && typeof inner === 'object' && !Array.isArray(inner) && inner.data !== undefined) inner = inner.data;
  if (listField && inner && !Array.isArray(inner)) inner = inner[listField];
  return inner;
}

function readDocuments(dir) {
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
    .map((entry) => entry.name)
    .sort()
    .map((name) => {
      const file = path.join(dir, name);
      try {
        return { file, document: parseDocument(fs.readFileSync(file, 'utf8')) };
      } catch (error) {
        return { file, error: error.message };
      }
    });
}

/** Why the target will not take this document, or null. Absent lists mean "accepts everything". */
function refusalReason(frontMatter, describe) {
  if (Array.isArray(describe.kinds) && !describe.kinds.includes(frontMatter.kind)) {
    return `the target does not accept kind '${frontMatter.kind}'`;
  }
  if (Array.isArray(describe.audiences) && !frontMatter.audience.some((name) => describe.audiences.includes(name))) {
    return `the target does not accept audience ${frontMatter.audience.map((name) => `'${name}'`).join(', ')}`;
  }
  return null;
}

/**
 * Build the plan.
 *
 * @param {object} options
 * @param {string} options.dir folder of produced document files
 * @param {object[]} options.published `documents` from `docs-site.list`
 * @param {object} [options.describe] output of `docs-site.describe`; absent when unsupported
 * @param {boolean} [options.scoped] the run covered only part of the project; nothing is removed
 * @param {string} [options.projectRoot]
 * @returns {object} the plan; see the module comment
 */
function buildPlan({ dir, published, describe, scoped = false, projectRoot = process.cwd() }) {
  if (!Array.isArray(published)) throw new Error("the published list must be the 'documents' array returned by docs-site.list");
  const target = describe && typeof describe === 'object' ? describe : {};
  const relative = (file) => toPosix(path.relative(projectRoot, file));
  const config = loadConfig(projectRoot);
  const read = readDocuments(dir);

  const catalogues = read.filter((item) => item.document && Array.isArray(item.document.frontMatter.catalogue));
  const catalogueFile = catalogues.length === 1 ? catalogues[0].file : undefined;

  const publishedByKey = new Map(published.filter((entry) => entry && typeof entry.key === 'string').map((entry) => [entry.key, entry]));
  const plan = { documents: [], remove: [], outOfScope: [], foreign: [], omitted: [], invalid: [], warnings: [] };
  const produced = new Set();
  const seen = new Map();

  for (const item of read) {
    const file = relative(item.file);
    // Before anything can fail: the file's name is its key, so a broken regeneration still
    // counts as produced and the published copy is kept.
    produced.add(path.basename(item.file, '.md'));
    if (item.error) {
      plan.invalid.push({ file, errors: [item.error] });
      continue;
    }
    const { frontMatter } = item.document;
    if (typeof frontMatter.key === 'string') produced.add(frontMatter.key);

    const checked = validateDocumentFile(item.file, { projectRoot, config, catalogueFile });
    const errors = checked.errors.map((message) => message.replace(`${item.file}: `, ''));
    if (catalogues.length > 1 && catalogues.includes(item)) errors.push('more than one document carries a catalogue list; a project has one configuration catalogue');
    if (catalogues.length === 0 && Array.isArray(frontMatter.variants) && frontMatter.variants.length > 0) {
      errors.push('the document has variants but this run produced no configuration catalogue to check them against');
    }
    if (seen.has(frontMatter.key)) errors.push(`key '${frontMatter.key}' is also used by ${seen.get(frontMatter.key)}`);
    if (errors.length > 0) {
      plan.invalid.push({ file, key: frontMatter.key, errors });
      continue;
    }
    seen.set(frontMatter.key, file);
    plan.warnings.push(...checked.warnings.map((message) => message.replace(item.file, file)));

    const refused = refusalReason(frontMatter, target);
    if (refused) {
      plan.omitted.push({ key: frontMatter.key, file, reason: refused });
      continue;
    }

    const hash = contentHash(item.document);
    const held = publishedByKey.get(frontMatter.key);
    const action = !held ? 'create' : held.contentHash && held.contentHash === hash ? 'unchanged' : 'update';
    const flatten = Array.isArray(frontMatter.variants) && frontMatter.variants.length > 0 && target.variants !== true;

    let publishFile = file;
    if (flatten && action !== 'unchanged') {
      const flattened = path.join(dir, FLATTENED_DIR, `${frontMatter.key}.md`);
      fs.mkdirSync(path.dirname(flattened), { recursive: true });
      fs.writeFileSync(flattened, `---\n${item.document.frontMatterText}\n---\n${flattenVariants(item.document)}`);
      publishFile = relative(flattened);
    }
    plan.documents.push({ key: frontMatter.key, kind: frontMatter.kind, action, contentHash: hash, file, publishFile, flattened: publishFile !== file });
  }

  for (const [key, entry] of publishedByKey) {
    if (produced.has(key)) continue;
    if (!entry.contentHash) plan.foreign.push({ key });
    else if (scoped) plan.outOfScope.push({ key });
    else plan.remove.push({ key });
  }
  if (!scoped) delete plan.outOfScope;

  const count = (action) => plan.documents.filter((document) => document.action === action).length;
  plan.summary = {
    create: count('create'),
    update: count('update'),
    unchanged: count('unchanged'),
    remove: plan.remove.length,
    foreign: plan.foreign.length,
    omitted: plan.omitted.length,
    invalid: plan.invalid.length
  };
  return plan;
}

function main(argv) {
  const flag = (name) => {
    const at = argv.indexOf(name);
    return at >= 0 && argv[at + 1] ? argv[at + 1] : undefined;
  };
  const dir = flag('--dir');
  const publishedFile = flag('--published');
  if (!dir || !publishedFile) {
    process.stderr.write('Usage: docs-plan --dir <folder> --published <list.json> [--describe <describe.json>] [--scoped] [--project-root <dir>]\n');
    return 2;
  }
  const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
  const describeFile = flag('--describe');
  const plan = buildPlan({
    dir: path.resolve(dir),
    published: unwrap(readJson(publishedFile), 'documents'),
    describe: describeFile ? unwrap(readJson(describeFile)) : undefined,
    scoped: argv.includes('--scoped'),
    projectRoot: path.resolve(flag('--project-root') || process.cwd())
  });
  process.stdout.write(`${JSON.stringify(plan, null, 2)}\n`);
  return plan.invalid.length > 0 ? 1 : 0;
}

module.exports = { buildPlan };

if (require.main === module) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`docs-plan: ${error.message}\n`);
    process.exitCode = 2;
  }
}
