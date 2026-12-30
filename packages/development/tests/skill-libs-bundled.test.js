'use strict';

/**
 * Bundle-presence tests (issue #822 f2). A skill that tells the agent to run a lib "beside $TRD_CLI" is only usable on a
 * runtime whose bundle ships that lib next to trd-cli.js. The Pi vendor bundle is generated from ENTRY_FILES in
 * packages/pi/src/transformers/lib-bundler.ts and once lacked ac-unmet.js, which made every Pi completion-verification run
 * with Must REQ criteria report INCOMPLETE. Codex and OpenCode ship no lib copy: their skills resolve $TRD_CLI through the
 * checkout / plugin-root chain, so ac-unmet.js resolves wherever trd-cli.js does (same directory, same chain).
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..', '..');
const FX = path.join(__dirname, 'fixtures', 'ac-unmet');

// Every directory a built runtime reads trd-cli.js from.
const LIB_DIRS = {
  'development (checkout and Claude plugin root)': 'packages/development/lib',
  'full (Claude plugin root, symlinks)': 'packages/full/lib',
  'pi (vendor bundle)': 'packages/pi/vendor/lib',
  'skills bundle': 'packages/skills/ensemble/packages/development/lib',
};

const planOf = (dir) => {
  const r = spawnSync('node', [path.join(ROOT, dir, 'ac-unmet.js'), 'plan', path.join(FX, 'prd.md'), path.join(FX, 'trd.md')], { encoding: 'utf8' });
  return { status: r.status, out: r.stdout, err: r.stderr };
};

describe('ac-unmet.js sits beside trd-cli.js in every bundle and runs from there', () => {
  const expected = planOf('packages/development/lib');

  test('the source plan is usable', () => {
    expect(expected.status).toBe(0);
    expect(JSON.parse(expected.out).reqs.map((r) => r.req)).toEqual(['REQ-001']);
  });

  test.each(Object.entries(LIB_DIRS))('%s', (_name, dir) => {
    for (const f of ['trd-cli.js', 'ac-unmet.js', 'prd-parser.js', 'trd-parser.js']) {
      expect(fs.existsSync(path.join(ROOT, dir, f))).toBe(true);
    }
    expect(planOf(dir)).toEqual(expected);
  });
});

describe('a lib a Pi skill names is in the Pi vendor bundle', () => {
  // Pre-existing gaps, not examined here: each is named by a Pi skill but not bundled. A new entry in this list needs a reason;
  // a listed file that gets bundled must come off it (the second test fails until it does).
  const KNOWN_UNBUNDLED = ['doc-maintenance.js', 'docs-document.js', 'docs-plan.js', 'estimate-actual.js', 'local-ci-baseline.js'];
  const NOT_A_LIB_REFERENCE = ['index.js'];

  const files = (dir, ext) => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name), ext) : e.name.endsWith(ext) ? [path.join(dir, e.name)] : []));
  const lib = new Set(fs.readdirSync(path.join(ROOT, 'packages/development/lib')).filter((f) => f.endsWith('.js')));
  const vendored = new Set(fs.readdirSync(path.join(ROOT, 'packages/pi/vendor/lib')).filter((f) => f.endsWith('.js')));
  const named = new Set();
  for (const f of [...files('packages/pi/skills', '.md'), ...files('packages/pi/prompts', '.md')]) {
    for (const m of fs.readFileSync(path.join(ROOT, f), 'utf8').matchAll(/\b([a-z][a-z0-9-]*\.js)\b/g)) {
      if (lib.has(m[1]) && !NOT_A_LIB_REFERENCE.includes(m[1])) named.add(m[1]);
    }
  }

  test('no skill names a lib the bundle lacks, beyond the known list', () => {
    const missing = [...named].filter((n) => !vendored.has(n) && !KNOWN_UNBUNDLED.includes(n));
    expect(missing).toEqual([]);
  });

  test('the known-unbundled list holds only libs that are still missing', () => {
    expect(KNOWN_UNBUNDLED.filter((n) => vendored.has(n) || !named.has(n))).toEqual([]);
  });
});
