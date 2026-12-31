'use strict';

/**
 * br-ma469: the drift job ran generate, generate:pi, generate:codex and generate:opencode but not generate:skills, so
 * the packages/skills mirror went stale on dev. Every place that runs the generate chain must include the skills
 * mirror, and a stale mirror must fail the check.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const yaml = require('js-yaml');
const { generate } = require('../generate-skills');

const ROOT = path.resolve(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('the drift workflow runs generate:skills before it checks for drift', () => {
  const doc = yaml.load(read('.github/workflows/generated-drift.yml'), { schema: yaml.CORE_SCHEMA });
  const steps = doc.jobs.drift.steps;
  const chain = steps.findIndex((s) => /npm run generate\b/.test(s.run || ''));
  const gate = steps.findIndex((s) => /git status --porcelain/.test(s.run || ''));
  expect(chain).toBeGreaterThanOrEqual(0);
  expect(steps[chain].run).toMatch(/npm run generate:skills\b/);
  expect(gate).toBeGreaterThan(chain);
});

test('the local CI drift step runs generate:skills', () => {
  const doc = yaml.load(read('.ensemble/local-ci.yaml'), { schema: yaml.CORE_SCHEMA });
  const step = doc.steps.find((s) => s.name === 'generated-drift');
  expect(step.cmd).toMatch(/npm run generate:skills\b/);
});

test('generate:validate checks the skills mirror', () => {
  const pkg = JSON.parse(read('package.json'));
  expect(pkg.scripts['generate:validate']).toMatch(/generate-skills\/index\.js --check/);
});

// The bundle carries a vendored copy of the runtime dependencies under
// ensemble/node_modules/, which .gitignore excludes: a fresh checkout has none, so
// generate({ check: true }) reads every vendored file as missing. That tree is
// reproduced on demand by vendor-bundle-deps, not committed, so the check must not
// depend on it. Assert against a freshly generated mirror instead, and check the
// committed mirror's own non-vendored files separately.
test('a stale skills mirror fails the check and a fresh mirror passes it', () => {
  // Resolve HOME first: the local CI gate gives each step a scratch HOME under /tmp, a symlink on macOS, and the bundle
  // writer refuses any symlink in its output path.
  const base = path.join(fs.realpathSync(os.homedir()), '.omp');
  fs.mkdirSync(base, { recursive: true });
  const out = fs.mkdtempSync(path.join(base, 'skills-drift-'));
  try {
    generate({ output: out });
    expect(generate({ output: out, check: true }).changed).toBe(0);
    const manifest = path.join(out, 'manifest.json');
    fs.appendFileSync(manifest, ' ');
    expect(() => generate({ output: out, check: true })).toThrow(/Skills bundle is stale/);
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test('the committed mirror matches its sources outside the vendored tree', () => {
  const committed = path.join(ROOT, 'packages', 'skills');
  const { plan } = require('../generate-skills');
  const changed = [...plan()].filter(([rel, bytes]) => {
    if (rel === 'package.json' || rel === 'manifest.json') return false;
    if (rel.startsWith('ensemble/node_modules/')) return false;
    const dest = path.join(committed, rel);
    return !fs.existsSync(dest) || !fs.readFileSync(dest).equals(bytes);
  });
  expect(changed.map(([rel]) => rel)).toEqual([]);
});
