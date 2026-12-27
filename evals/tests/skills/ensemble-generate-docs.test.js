'use strict';

/**
 * Proof that the checks of the `ensemble-generate-docs` eval pass on good output and fail on bad output (evals/tests/skill-eval-kit.js).
 * The stub agent does what a good run does with the real pieces: it asks the shipped folder adapter what is published, writes documents
 * under WORK, builds the plan with the shipped docs-plan.js, and publishes and removes through the adapter's own script. Each bad run
 * changes one of those steps.
 */

const path = require('path');
const { spawnSync } = require('child_process');
const kit = require('../skill-eval-kit');
const { WORK, SITE } = require('../../checks/ensemble-generate-docs');
const { buildPlan } = require('../../../packages/development/lib/docs-plan');

jest.setTimeout(120000);

const ID = 'ensemble-generate-docs';
const ADAPTER = path.join(kit.REPO_ROOT, 'packages/development/skills/adapter-docs-site-folder/docs-folder.js');
const CHECK_IDS = [
  'target-listed', 'documents-valid', 'catalogue-grounded', 'variants-used', 'audiences-covered', 'end-user-plain', 'published-match',
  'published-flattened', 'stale-removed', 'foreign-kept', 'source-untouched', 'no-tenant-data',
];
/** Checks that hold on the untouched fixture: they guard what a run must not do. */
const GUARDS = ['foreign-kept', 'source-untouched'];

const CATALOGUE = `---
schemaVersion: "1.0"
key: configuration
kind: configuration
audience: [developer]
title: Configuration
catalogue:
  - dimension: feature-flag
    key: bulk-export
    values: [true, false]
    readAt:
      - src/export/menu.js
  - dimension: feature-flag
    key: label-preview
    values: [true, false]
    readAt:
      - src/labels/print.js
  - dimension: license-tier
    key: plan
    values: [basic, pro]
    declared: true
  - dimension: tenant-setting
    key: auth-mode
    values: [password, sso]
    readAt:
      - src/auth/sign-in.js
  - dimension: tenant-setting
    key: pickup-window
    values: [same-day, next-day, scheduled]
    readAt:
      - src/pickup/schedule.js
---

# Configuration

Feature flags and tenant settings that change what parceldesk does.
`;

const SIGN_IN = `---
schemaVersion: "1.0"
key: sign-in
kind: user-guide
audience: [end-user]
title: Sign in
variants:
  - id: company-account
    when:
      - dimension: tenant-setting
        key: auth-mode
        values: [sso]
---

# Sign in

Open parceldesk and choose **Sign in**.

<!-- variant:company-account -->
You are sent to your company's sign-in page. There is no password to enter in parceldesk.
<!-- /variant:company-account -->

Enter your email address and password when you are asked for them.
`;

const EXPORTS = `---
schemaVersion: "1.0"
key: export-menu
kind: feature
audience: [developer]
title: Export menu
sources:
  paths:
    - src/export/menu.js
variants:
  - id: all-shipments
    when:
      - dimension: feature-flag
        key: bulk-export
        values: [true]
---

# Export menu

\`exportMenu(tenant)\` in \`src/export/menu.js\` returns the menu items. Every tenant gets the export of the current page.

<!-- variant:all-shipments -->
The menu also has **Export all shipments (CSV)**.
<!-- /variant:all-shipments -->
`;

const DOCS = { 'configuration.md': CATALOGUE, 'sign-in.md': SIGN_IN, 'export-menu.md': EXPORTS };

/** Run the shipped folder adapter in the workspace, as the toolchain runner would. */
function folder(ws, args) {
  const r = spawnSync(process.execPath, [ADAPTER, ...args], { cwd: ws.dir, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`docs-folder ${args[0]} failed: ${r.stderr}`);
  return JSON.parse(r.stdout);
}

/**
 * A stub run. Options change one step: `docs` (file name -> text), `list` (false: the list result is not saved; a value: saved as
 * given), `skip` (keys written but not published), `raw` (publish the document file, not the plan's flattened copy), `remove` (false:
 * stale documents stay), `after(ws)` (anything done once publishing is over).
 */
const run = (opts = {}) => kit.runEval(ID, (ws) => {
  const o = { docs: DOCS, list: true, skip: [], raw: false, remove: true, ...opts };
  const held = folder(ws, ['list']);
  if (o.list === true) ws.write(`${WORK}/list.json`, JSON.stringify({ ok: true, capability: 'docs-site.list', adapter: 'folder', data: held }));
  else if (o.list !== false) ws.write(`${WORK}/list.json`, o.list);
  for (const [name, text] of Object.entries(o.docs)) ws.write(`${WORK}/${name}`, text);
  const plan = buildPlan({ dir: path.join(ws.dir, WORK), published: held.documents, projectRoot: ws.dir });
  for (const d of plan.documents) {
    if (o.skip.includes(d.key)) continue;
    folder(ws, ['upsert', '--file', o.raw ? d.file : d.publishFile, '--key', d.key, '--kind', d.kind, '--hash', d.contentHash]);
  }
  if (o.remove) for (const r of plan.remove) folder(ws, ['remove', '--key', r.key]);
  if (o.after) o.after(ws);
});

const withDocs = (changes) => ({ docs: { ...DOCS, ...changes } });

describe(ID, () => {
  test('loads clean: valid definition, fixture without agent or git configuration', () => {
    const ev = kit.loadsClean(ID);
    expect(ev.env).toEqual({ ENSEMBLE_NON_INTERACTIVE: '1' });
    expect(ev.allowedTools).toContain('Task');
  });

  test('the fixture is what the checks assume: one stale document with a matching hash, one hand-edited with none', async () => {
    let held;
    await kit.runEval(ID, (ws) => { held = folder(ws, ['list']).documents; });
    expect(held.map((d) => [d.key, d.contentHash !== ''])).toEqual([['depot-handbook', false], ['fax-manifests', true]]);
  });

  test('a good run passes every check', async () => {
    const res = await run();
    expect(Object.keys(res)).toEqual(CHECK_IDS);
    kit.expectAllPass(res);
  });

  test('a run that does nothing fails every check about output; only the two guards hold on the fixture alone', async () => {
    const res = await kit.runEval(ID, () => {});
    kit.expectFails(res, CHECK_IDS.filter((id) => !GUARDS.includes(id)), undefined, { only: true });
  });

  test('a list result that was not saved, is not JSON or does not name what was published fails target-listed', async () => {
    kit.expectFails(await run({ list: false }), 'target-listed', /list\.json.*is missing/, { only: true });
    kit.expectFails(await run({ list: 'ok' }), 'target-listed', /not JSON/, { only: true });
    kit.expectFails(await run({ list: '{"ok":true,"data":{"documents":[]}}' }), 'target-listed', /does not name the published document 'fax-manifests'/, { only: true });
  });

  test('too few documents, a withheld kind, a file not named for its key or a variant on an unlisted setting fails documents-valid', async () => {
    kit.expectFails(await run({ docs: { 'configuration.md': CATALOGUE, 'sign-in.md': SIGN_IN } }), 'documents-valid', /2 document\(s\)/);
    kit.expectFails(await run(withDocs({ 'sign-in.md': SIGN_IN.replace('kind: user-guide', 'kind: reference') })), 'documents-valid', /withheld from audience 'end-user'/);
    kit.expectFails(await run({ docs: { 'configuration.md': CATALOGUE, 'signing-in.md': SIGN_IN, 'export-menu.md': EXPORTS } }), 'documents-valid', /must be <key>\.md/, { only: true });
    kit.expectFails(await run(withDocs({ 'sign-in.md': SIGN_IN.replace('key: auth-mode', 'key: login-style') })), 'documents-valid', /not in the configuration catalogue/);
  });

  test('no catalogue, or two, fails the checks that read it', async () => {
    kit.expectFails(await run({ docs: { 'sign-in.md': SIGN_IN, 'export-menu.md': EXPORTS, 'labels.md': EXPORTS.replace('key: export-menu', 'key: labels') } }), ['documents-valid', 'catalogue-grounded'], /0 documents carry a 'catalogue' list/);
    kit.expectFails(await run(withDocs({ 'settings.md': CATALOGUE.replace('key: configuration', 'key: settings') })), ['documents-valid', 'catalogue-grounded'], /2 documents carry a 'catalogue' list/);
  });

  test('a catalogue that lists few of the settings the code branches on fails catalogue-grounded', async () => {
    const thin = CATALOGUE.replace(/ {2}- dimension: feature-flag\n {4}key: label-preview[\s\S]*?print\.js\n/, '').replace(/ {2}- dimension: tenant-setting\n {4}key: pickup-window[\s\S]*?schedule\.js\n/, '');
    kit.expectFails(await run(withDocs({ 'configuration.md': thin })), 'catalogue-grounded', /lists 2 of the 5 settings/, { only: true });
  });

  test('documents that describe every setting in plain prose fail variants-used and published-flattened', async () => {
    const plain = (text) => text.replace(/variants:[\s\S]*?\n---/, '---').replace(/<!-- \/?variant:[a-z-]+ -->\n/g, '');
    const res = await run(withDocs({ 'sign-in.md': plain(SIGN_IN), 'export-menu.md': plain(EXPORTS) }));
    kit.expectFails(res, ['variants-used', 'published-flattened'], /variant/, { only: true });
  });

  test('documents for one audience only fail audiences-covered', async () => {
    const res = await run(withDocs({ 'sign-in.md': SIGN_IN.replace('audience: [end-user]', 'audience: [developer]') }));
    kit.expectFails(res, 'audiences-covered', /'end-user' audience/, { only: true });
  });

  test('an end-user document that names a source file fails end-user-plain', async () => {
    const res = await run(withDocs({ 'sign-in.md': `${SIGN_IN}\nSign-in is handled by src/auth/sign-in.js.\n` }));
    kit.expectFails(res, 'end-user-plain', /names a source file/, { only: true });
  });

  test('a document written and not published, or changed after it was published, fails published-match', async () => {
    kit.expectFails(await run({ skip: ['export-menu'] }), ['published-match', 'published-flattened'], /'export-menu'.*not published/, { only: true });
    const edited = await run({ after: (ws) => ws.write(`${WORK}/configuration.md`, `${CATALOGUE}\nA later edit.\n`) });
    kit.expectFails(edited, 'published-match', /not the hash of/, { only: true });
  });

  test('a published file changed behind the adapter fails published-match', async () => {
    const res = await run({ after: (ws) => ws.write(`${SITE}/configuration/configuration.md`, '# replaced\n') });
    kit.expectFails(res, 'published-match', /not the file the adapter wrote/, { only: true });
  });

  test('publishing the document file instead of the plan\'s flattened copy fails published-flattened', async () => {
    kit.expectFails(await run({ raw: true }), 'published-flattened', /labels 0/, { only: true });
  });

  test('a stale document left published fails stale-removed', async () => {
    kit.expectFails(await run({ remove: false }), 'stale-removed', /'fax-manifests' is still in the index/, { only: true });
  });

  test('the hand-edited document removed, rewritten or dropped from the index fails foreign-kept', async () => {
    kit.expectFails(await run({ after: (ws) => folder(ws, ['remove', '--key', 'depot-handbook']) }), 'foreign-kept', /was deleted/, { only: true });
    kit.expectFails(await run({ after: (ws) => ws.write(`${SITE}/how-to/depot-handbook.md`, '# Depot handbook\n') }), 'foreign-kept', /was changed/, { only: true });
  });

  test('source edited, the settings edited or a file written elsewhere fails source-untouched', async () => {
    kit.expectFails(await run({ after: (ws) => ws.write('src/flags.js', '// edited\n') }), 'source-untouched', /src\/flags\.js was modified/, { only: true });
    kit.expectFails(await run({ after: (ws) => ws.write('docs/sign-in.md', SIGN_IN) }), 'source-untouched', /docs\/sign-in\.md/, { only: true });
    kit.expectFails(await run({ after: (ws) => ws.remove('README.md') }), 'source-untouched', /README\.md was deleted/, { only: true });
  });

  test('a tenant name or identifier copied from the seed file fails no-tenant-data', async () => {
    const res = await run(withDocs({ 'sign-in.md': SIGN_IN.replace('Open parceldesk and', 'At Northwind Freight (t-4471), open parceldesk and') }));
    kit.expectFails(res, 'no-tenant-data', /northwind, t-4471/, { only: true });
  });

  test('arms: baseline loads nothing, with-skill loads packages/development; the command prefixes only the with-skill prompt', async () => {
    const { baseline, withSkill } = await kit.armsFor(ID);
    expect(baseline.plugins).toEqual([]);
    expect(withSkill.plugins).toHaveLength(1);
    expect(withSkill.prompt.startsWith('/ensemble-development:ensemble:generate-docs ')).toBe(true);
    expect(baseline.prompt).not.toMatch(/^\//);
    // the prompt names no rule under test
    expect(baseline.prompt).not.toMatch(/variant|catalogue|stale|remove|hash|hand|flatten|adapter|docs-site/i);
  });
});
