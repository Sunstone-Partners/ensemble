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

test('a stale skills mirror fails the check and the committed mirror passes it', () => {
  expect(generate({ check: true }).changed).toBe(0);
  const base = path.join(os.homedir(), '.omp');
  fs.mkdirSync(base, { recursive: true });
  const out = fs.mkdtempSync(path.join(base, 'skills-drift-'));
  try {
    generate({ output: out });
    const manifest = path.join(out, 'manifest.json');
    fs.appendFileSync(manifest, ' ');
    expect(() => generate({ output: out, check: true })).toThrow(/Skills bundle is stale/);
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});
