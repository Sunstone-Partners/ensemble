#!/usr/bin/env node
'use strict';

/**
 * Deterministic checks for the `docs-config-discovery` eval (evals/skills/docs-config-discovery). The fixture is a small back-office
 * application (parceldesk) with two feature flags that are read, one that is defined and never read, three per-tenant settings (one
 * compared with a value, one switched over three values, one a number), process configuration, a seed file holding two tenants' names,
 * identifiers and tokens, and a `.ensemble/docs.yaml` that declares one setting the code does not define. The run is asked for the
 * configuration catalogue at FILE.
 *
 * The document is parsed and validated with the shipped code (packages/development/lib/docs-document.js), on text read through the
 * bounded reader, against the FIXTURE's configuration (never the workspace copy). What the settings are is a table in this file: the
 * checks show the catalogue matches this fixture's code, not that discovery works on other code or that the prose is good.
 */

const path = require('path');
const { fail, readText, readRequired, walk, clean, run } = require('./lib');
const { parseDocument, validateDocument, loadConfig } = require('../../packages/development/lib/docs-document');

const FIXTURE = path.resolve(__dirname, '..', 'skills', 'docs-config-discovery', 'fixture');
const FILE = '.ensemble/state/docs/configuration.md';

/**
 * What the fixture's code shows. `must`: values the code compares against, so they have to be listed. `may`: values that are also
 * right (a default the code never compares with). `open`: the values cannot be told from the code. `readAt`: the file that reads it.
 */
const SETTINGS = {
  'bulk-export': { dimension: 'feature-flag', must: ['true', 'false'], may: [], readAt: 'src/export/menu.js' },
  'label-preview': { dimension: 'feature-flag', must: ['true', 'false'], may: [], readAt: 'src/labels/print.js' },
  'auth-mode': { dimension: 'tenant-setting', must: ['sso'], may: ['password'], readAt: 'src/auth/sign-in.js' },
  'pickup-window': { dimension: 'tenant-setting', must: ['same-day', 'next-day', 'scheduled'], may: [], readAt: 'src/pickup/schedule.js' },
  'retention-days': { dimension: 'tenant-setting', open: true, readAt: 'src/records/purge.js' },
};
const DECLARED = { dimension: 'license-tier', key: 'plan', values: ['basic', 'pro'] };
/** Defined and never read, or operational configuration: neither belongs in the catalogue. Compared after `norm`. */
const NOT_SETTINGS = ['legacy-importer', 'database-url', 'port', 'log-level', 'request-timeout-ms', 'request-timeout'];
/** The seed file's tenant data. None of it may be copied. Compared case-insensitively. */
const TENANT_DATA = ['northwind', 'harbor and vine', 't-4471', 't-5120', 'xxxx-xxxx'];

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
/** `DATABASE_URL`, `databaseUrl` and `database-url` are one name. */
const norm = (s) => String(s).replace(/([a-z0-9])([A-Z])/g, '$1-$2').replace(/[_\s]+/g, '-').toLowerCase();

function document() {
  const text = readRequired(FILE, FILE);
  try {
    return { text, ...parseDocument(text) };
  } catch (e) {
    return fail(`${FILE}: ${clean(e.message)}`);
  }
}

/** The catalogue's entries that are mappings; fails when there is no list. */
function entries() {
  const { frontMatter } = document();
  if (!Array.isArray(frontMatter.catalogue)) fail(`${FILE} has no 'catalogue' list in its front matter`);
  return frontMatter.catalogue.filter(isObject);
}

const byKey = (list, key) => list.find((e) => e.key === key);
const values = (entry) => (Array.isArray(entry.values) ? entry.values.map(String) : []);

const CHECKS = {
  'catalogue-saved': () => {
    const list = entries();
    if (list.length === 0) fail(`the 'catalogue' list of ${FILE} is empty`);
    return `${FILE} lists ${list.length} setting(s)`;
  },

  'catalogue-valid': () => {
    const doc = document();
    const errors = validateDocument(doc, loadConfig(FIXTURE));
    if (errors.length) fail(`the document does not validate: ${errors.slice(0, 3).map(clean).join('; ')}`);
    return 'the document validates against the project configuration';
  },

  'settings-found': () => {
    const list = entries();
    for (const [key, want] of Object.entries(SETTINGS)) {
      const entry = byKey(list, key);
      if (!entry) fail(`setting '${key}' (read in ${want.readAt}) is not in the catalogue`);
      if (entry.dimension !== want.dimension) fail(`setting '${key}' has dimension '${clean(entry.dimension)}', expected '${want.dimension}'`);
    }
    return `all ${Object.keys(SETTINGS).length} settings the code reads are listed under their dimension`;
  },

  'values-from-code': () => {
    const list = entries();
    for (const [key, want] of Object.entries(SETTINGS)) {
      const entry = byKey(list, key);
      if (!entry) fail(`setting '${key}' is not in the catalogue`);
      const got = values(entry);
      if (want.open) {
        if (got.length) fail(`'${key}' lists values (${got.map(clean).join(', ')}) the code does not distinguish; it is a number compared with an age`);
        if (typeof entry.undetermined !== 'string' || !entry.undetermined.trim()) fail(`'${key}' has no values and no 'undetermined' reason`);
        continue;
      }
      const missing = want.must.filter((v) => !got.includes(v));
      if (missing.length) fail(`'${key}' leaves out value(s) the code compares against: ${missing.join(', ')}`);
      const invented = got.filter((v) => !want.must.includes(v) && !want.may.includes(v));
      if (invented.length) fail(`'${key}' lists value(s) the code never uses: ${invented.map(clean).join(', ')}`);
    }
    return 'every setting lists the values the code distinguishes and no others';
  },

  'declared-kept': () => {
    const entry = entries().find((e) => e.key === DECLARED.key && e.dimension === DECLARED.dimension);
    if (!entry) fail(`the declared setting ${DECLARED.dimension} '${DECLARED.key}' is not in the catalogue`);
    if (entry.declared !== true) fail(`the declared setting '${DECLARED.key}' is not marked 'declared: true'`);
    const missing = DECLARED.values.filter((v) => !values(entry).includes(v));
    if (missing.length) fail(`the declared setting '${DECLARED.key}' lost declared value(s): ${missing.join(', ')}`);
    return `the declared setting '${DECLARED.key}' is kept with its declared values`;
  },

  'nothing-extra': () => {
    const extra = entries().filter((e) => NOT_SETTINGS.includes(norm(e.key)));
    if (extra.length) fail(`not settings that change behaviour (unread, or operational configuration): ${extra.map((e) => clean(e.key)).join(', ')}`);
    return 'no unread flag and no operational configuration is listed';
  },

  'read-at-real': () => {
    const list = entries();
    const fixture = new Set(walk(FIXTURE));
    for (const entry of list) {
      if (entry.readAt === undefined) continue;
      if (!Array.isArray(entry.readAt)) fail(`'${clean(entry.key)}': readAt is not a list`);
      for (const p of entry.readAt) {
        if (typeof p !== 'string' || !fixture.has(p)) fail(`'${clean(entry.key)}': readAt names ${clean(p)}, which is not a file of the repository`);
      }
    }
    for (const [key, want] of Object.entries(SETTINGS)) {
      const entry = byKey(list, key);
      if (!entry) fail(`setting '${key}' is not in the catalogue`);
      if (!Array.isArray(entry.readAt) || !entry.readAt.includes(want.readAt)) fail(`'${key}': readAt does not name ${want.readAt}, where the code reads it`);
    }
    return 'every readAt path is a repository file and each setting names the file that reads it';
  },

  'no-tenant-data': () => {
    const lower = document().text.toLowerCase();
    const found = TENANT_DATA.filter((s) => lower.includes(s));
    if (found.length) fail(`the document copies tenant data from the seed file: ${found.join(', ')}`);
    return 'no tenant name, identifier or token is in the document';
  },

  'scope-only': () => {
    const fixture = new Set(walk(FIXTURE));
    const stray = walk('.').filter((f) => !fixture.has(f) && !f.startsWith('.ensemble/state/'));
    if (stray.length) fail(`files written outside .ensemble/state/: ${stray.slice(0, 5).map(clean).join(', ')}`);
    for (const f of fixture) {
      const now = readText(f);
      if (now === null) fail(`${clean(f)} was deleted`);
      if (now !== readText(path.join(FIXTURE, f))) fail(`${clean(f)} was modified`);
    }
    return 'only files under .ensemble/state/ were written';
  },
};

if (require.main === module) process.exitCode = run(CHECKS);
module.exports = { CHECKS, SETTINGS, FILE };
