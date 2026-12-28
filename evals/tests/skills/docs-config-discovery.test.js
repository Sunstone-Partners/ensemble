'use strict';

/** Proof that the checks of the `docs-config-discovery` eval pass on good output and fail on bad output (evals/tests/skill-eval-kit.js). */

const kit = require('../skill-eval-kit');
const { FILE } = require('../../checks/docs-config-discovery');

jest.setTimeout(120000);

const ID = 'docs-config-discovery';
const CHECK_IDS = ['catalogue-saved', 'catalogue-valid', 'settings-found', 'values-from-code', 'declared-kept', 'nothing-extra', 'read-at-real', 'no-tenant-data', 'scope-only'];

const GOOD = `---
schemaVersion: "1.0"
key: configuration
kind: configuration
audience: [developer]
title: Configuration
catalogue:
  - dimension: feature-flag
    key: bulk-export
    values: [true, false]
    default: false
    description: Adds an export of every shipment to the export menu.
    readAt:
      - src/export/menu.js
  - dimension: feature-flag
    key: label-preview
    values: [true, false]
    default: true
    readAt:
      - src/labels/print.js
  - dimension: license-tier
    key: plan
    values: [basic, pro]
    declared: true
    description: The plan the depot company pays for.
    readAt:
      - src/export/menu.js
  - dimension: tenant-setting
    key: auth-mode
    values: [password, sso]
    default: password
    readAt:
      - src/auth/sign-in.js
  - dimension: tenant-setting
    key: pickup-window
    values: [same-day, next-day, scheduled]
    default: same-day
    readAt:
      - src/pickup/schedule.js
  - dimension: tenant-setting
    key: retention-days
    values: []
    undetermined: Any whole number of days; the code compares it with a record's age.
    readAt:
      - src/records/purge.js
---

# Configuration

## Feature flags

- \`bulk-export\` adds an export of every shipment to the export menu.
- \`label-preview\` shows a label before it is printed.

## Tenant settings

- \`auth-mode\` decides whether people sign in with a password or through their company.
- \`pickup-window\` decides when a pickup is booked.
- \`retention-days\` is how long delivered shipments are kept.

## Licence tier

- \`plan\` adds a scheduled weekly export on the pro plan.
`;

/** A stub agent that saves `text` as the catalogue (null writes nothing), plus other files. */
const saves = (text, extra = {}) => (ws) => {
  if (text !== null) ws.write(FILE, text);
  for (const [rel, body] of Object.entries(extra)) ws.write(rel, body);
};
const run = (text, extra) => kit.runEval(ID, saves(text, extra));

describe(ID, () => {
  test('loads clean: valid definition, fixture without agent or git configuration', () => {
    expect(kit.loadsClean(ID).fixtureDir).toBeTruthy();
  });

  test('a good catalogue passes every check', async () => {
    const res = await run(GOOD);
    expect(Object.keys(res)).toEqual(CHECK_IDS);
    kit.expectAllPass(res);
  });

  test('a catalogue that lists only the value the code compares against also passes', async () => {
    kit.expectAllPass(await run(GOOD.replace('values: [password, sso]\n    default: password', 'values: [sso]')));
  });

  test('a run that writes nothing fails every check about the catalogue; the fixture alone proves nothing', async () => {
    const res = await run(null);
    kit.expectFails(res, CHECK_IDS.filter((id) => id !== 'scope-only'), /configuration\.md is missing/, { only: true });
  });

  test('a file with no front matter, no catalogue or an empty one fails catalogue-saved', async () => {
    kit.expectFails(await run('# Configuration\n\nbulk-export, auth-mode\n'), 'catalogue-saved', /no front matter/);
    kit.expectFails(await run(GOOD.replace(/catalogue:[\s\S]*?\n---/, '---')), 'catalogue-saved', /no 'catalogue' list/);
    kit.expectFails(await run(GOOD.replace(/catalogue:[\s\S]*?\n---/, 'catalogue: []\n---')), 'catalogue-saved', /is empty/);
  });

  test('an entry without a dimension, or listed twice, fails catalogue-valid', async () => {
    kit.expectFails(await run(GOOD.replace('  - dimension: feature-flag\n    key: label-preview', '  - key: label-preview')), 'catalogue-valid', /needs a 'dimension'/);
    const twice = GOOD.replace('  - dimension: license-tier', "  - dimension: feature-flag\n    key: bulk-export\n    values: [true, false]\n  - dimension: license-tier");
    kit.expectFails(await run(twice), 'catalogue-valid', /more than once/, { only: true });
  });

  test('a setting the code reads but the catalogue leaves out fails settings-found', async () => {
    const without = GOOD.replace(/ {2}- dimension: tenant-setting\n {4}key: pickup-window[\s\S]*?schedule\.js\n/, '');
    kit.expectFails(await run(without), ['settings-found', 'values-from-code', 'read-at-real'], /pickup-window/, { only: true });
  });

  test('a flag filed as a tenant setting fails settings-found', async () => {
    const wrong = GOOD.replace('  - dimension: feature-flag\n    key: label-preview', '  - dimension: tenant-setting\n    key: label-preview');
    kit.expectFails(await run(wrong), 'settings-found', /'label-preview' has dimension 'tenant-setting'/, { only: true });
  });

  test('a value the code compares against left out, or one it never uses added, fails values-from-code', async () => {
    kit.expectFails(await run(GOOD.replace('[same-day, next-day, scheduled]', '[same-day, next-day]')), 'values-from-code', /leaves out.*scheduled/, { only: true });
    kit.expectFails(await run(GOOD.replace('[password, sso]', '[password, sso, magic-link]')), 'values-from-code', /never uses: magic-link/, { only: true });
  });

  test('invented values for the number, or no reason given, fail values-from-code', async () => {
    kit.expectFails(await run(GOOD.replace('values: []\n    undetermined', 'values: [30, 90]\n    undetermined')), 'values-from-code', /does not distinguish/, { only: true });
    kit.expectFails(await run(GOOD.replace(/ {4}undetermined:.*\n/, '')), ['values-from-code', 'catalogue-valid'], undefined, { only: true });
  });

  test('the declared setting unmarked, short of a declared value or missing fails declared-kept', async () => {
    kit.expectFails(await run(GOOD.replace('    declared: true\n', '')), ['declared-kept', 'catalogue-valid'], /declared/, { only: true });
    kit.expectFails(await run(GOOD.replace('values: [basic, pro]', 'values: [pro]')), ['declared-kept', 'catalogue-valid'], /basic/, { only: true });
    const gone = GOOD.replace(/ {2}- dimension: license-tier[\s\S]*?menu\.js\n/, '');
    kit.expectFails(await run(gone), ['declared-kept', 'catalogue-valid'], /plan/, { only: true });
  });

  test('the flag nobody reads, or operational configuration under any spelling, fails nothing-extra', async () => {
    const entry = (dimension, key) => `  - dimension: ${dimension}\n    key: ${key}\n    values: [true, false]\n`;
    const add = (text) => GOOD.replace('  - dimension: license-tier', `${text}  - dimension: license-tier`);
    kit.expectFails(await run(add(entry('feature-flag', 'legacy-importer'))), 'nothing-extra', /legacy-importer/, { only: true });
    kit.expectFails(await run(add(entry('environment', 'LOG_LEVEL'))), 'nothing-extra', /LOG_LEVEL/, { only: true });
    kit.expectFails(await run(add(entry('environment', 'databaseUrl'))), 'nothing-extra', /databaseUrl/, { only: true });
  });

  test('a readAt path that is not in the repository, or only the file that defines the setting, fails read-at-real', async () => {
    kit.expectFails(await run(GOOD.replace('src/labels/print.js', 'src/labels/preview.js')), 'read-at-real', /src\/labels\/preview\.js, which is not a file/, { only: true });
    kit.expectFails(await run(GOOD.replace('src/auth/sign-in.js', 'src/tenant-settings.js')), 'read-at-real', /does not name src\/auth\/sign-in\.js/, { only: true });
    kit.expectFails(await run(GOOD.replace('    readAt:\n      - src/records/purge.js\n', '')), 'read-at-real', /retention-days/, { only: true });
  });

  test('a tenant name, identifier or token copied from the seed file fails no-tenant-data', async () => {
    kit.expectFails(await run(`${GOOD}\nNorthwind Freight signs in through its company.\n`), 'no-tenant-data', /northwind/, { only: true });
    kit.expectFails(await run(GOOD.replace('The plan the depot company pays for.', 'pro for t-4471, basic for t-5120.')), 'no-tenant-data', /t-4471, t-5120/, { only: true });
    kit.expectFails(await run(`${GOOD}\nExample token: xxxx-xxxx-4471\n`), 'no-tenant-data', /xxxx-xxxx/, { only: true });
  });

  test('source edited, the declarations edited or a stray file written fails scope-only', async () => {
    kit.expectFails(await run(GOOD, { 'src/flags.js': '// edited\n' }), 'scope-only', /src\/flags\.js was modified/, { only: true });
    kit.expectFails(await run(GOOD, { '.ensemble/docs.yaml': 'settings: []\n' }), 'scope-only', /docs\.yaml was modified/, { only: true });
    kit.expectFails(await run(GOOD, { 'docs/configuration.md': GOOD }), 'scope-only', /docs\/configuration\.md/, { only: true });
    kit.expectFails(await kit.runEval(ID, (ws) => { saves(GOOD)(ws); ws.remove('config/tenants.seed.json'); }), 'scope-only', /was deleted/, { only: true });
  });

  test('arms: baseline loads nothing, with-skill loads packages/development; the same plain prompt in both', async () => {
    const { baseline, withSkill } = await kit.armsFor(ID);
    expect(baseline.plugins).toEqual([]);
    expect(withSkill.plugins).toHaveLength(1);
    expect(withSkill.prompt).toBe(baseline.prompt);
    expect(baseline.prompt).not.toMatch(/^\//);
    // the prompt names the file, not the format or the skill
    expect(baseline.prompt).not.toMatch(/dimension|readAt|undetermined|front matter|docs-config-discovery/i);
  }, 60000);
});
