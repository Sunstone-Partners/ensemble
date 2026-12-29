'use strict';

/**
 * br-u2tr2: the end-to-end workflow eval (`evals/skills/workflow-slugify-e2e`) through the real `node evals/run.js` and `node evals/compare.js`
 * with a stub `claude` (no model, no network, no cost). Scratch lives under ~/.omp/trd-skills-eval/jest (never /tmp).
 *
 *   1. both arms run with --repeats 3; the results log records per-arm pass counts, cost and a numeric uplift
 *   2. the baseline arm has no ensemble package loaded (no --plugin-dir at all; the stub's startup event lists no plugin; a leaking
 *      baseline aborts the eval)
 *   3. `compare.js` reads the result without error
 *   4. the README documents the scenario and its cost cap
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { loadEvalDefs } = require('../lib/eval-def');
const { computeCoverage } = require('../lib/coverage');

const REPO_ROOT = path.resolve(__dirname, '../..');
const RUN = path.join(__dirname, '../run.js');
const COMPARE = path.join(__dirname, '../compare.js');
const SCRATCH = path.join(os.homedir(), '.omp', 'trd-skills-eval', 'jest');
const ID = 'workflow-slugify-e2e';
const DEV = path.join(REPO_ROOT, 'packages', 'development');

/** A stub `claude`: with-skill (a --plugin-dir is given) writes a correct slugify and its tests; the baseline writes nothing. */
const stub = (leak) => `#!/usr/bin/env node
'use strict';
const fs = require('fs'); const path = require('path');
const argv = process.argv.slice(2);
const plugins = []; argv.forEach((a, i) => { if (argv[i - 1] === '--plugin-dir') plugins.push(a); });
fs.appendFileSync(path.join(__dirname, 'calls.jsonl'), JSON.stringify({ argv, plugins }) + '\\n');
const skill = 'ensemble-development:ensemble-feature';
const listed = plugins.length > 0 || ${leak ? 'true' : 'false'};
if (plugins.length) {
  fs.mkdirSync('src', { recursive: true }); fs.mkdirSync('test', { recursive: true });
  fs.writeFileSync('src/slugify.js', "'use strict';\\nmodule.exports = { slugify: (t) => String(t).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') };\\n");
  fs.writeFileSync('test/slugify.test.js', "const t = require('node:test'); const a = require('node:assert'); const { slugify } = require('../src/slugify'); t('x', () => a.strictEqual(slugify('Hello, World!'), 'hello-world'));\\n");
}
console.log(JSON.stringify({ type: 'system', subtype: 'init', skills: listed ? [skill] : ['verify'], plugins: plugins.map((p) => ({ name: 'ensemble-' + path.basename(p), path: p })), model: 'claude-stub-1' }));
if (plugins.length) console.log(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Skill', input: { skill } }] } }));
console.log(JSON.stringify({ type: 'result', num_turns: 1, total_cost_usd: 0.25 }));
`;

let root;
beforeEach(() => { fs.mkdirSync(SCRATCH, { recursive: true }); root = fs.mkdtempSync(path.join(SCRATCH, 'wf-')); });
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

function env() {
  return {
    ...process.env, CI: 'false', GITHUB_ACTIONS: 'false', PATH: `${path.join(root, 'bin')}${path.delimiter}${process.env.PATH}`,
    EVALS_WORKDIR: path.join(root, 'work'), EVALS_RESULTS_DIR: path.join(root, 'results'), EVALS_BASELINES_DIR: path.join(root, 'baselines'),
    EVALS_CACHE_DIR: path.join(root, 'cache'),
  };
}
function runEval({ leak = false } = {}) {
  fs.mkdirSync(path.join(root, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(root, 'bin', 'claude'), stub(leak), { mode: 0o755 });
  const r = spawnSync('node', [RUN, '--skill', 'ensemble-feature', '--repeats', '3', '--concurrency', '1', '--model', 'claude-stub-1', '--refresh', '--max-usd', '40'], { encoding: 'utf8', cwd: REPO_ROOT, env: env() });
  const dir = path.join(root, 'results');
  const log = fs.existsSync(dir) && fs.readdirSync(dir)[0];
  const calls = fs.existsSync(path.join(root, 'bin', 'calls.jsonl')) ? fs.readFileSync(path.join(root, 'bin', 'calls.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  return { ...r, calls, doc: log ? JSON.parse(fs.readFileSync(path.join(dir, log), 'utf8')) : null };
}

describe('definition', () => {
  test('loads, names no shared package (the baseline loads nothing), and is the only eval for its skill', () => {
    const { evals, rejected } = loadEvalDefs();
    expect(rejected).toEqual([]);
    const ev = evals.find((e) => e.id === ID);
    expect(ev).toBeTruthy();
    expect(ev.sharedPackages).toEqual([]);
    expect(ev.package).toBe('development');
    expect(evals.filter((e) => e.skill === ev.skill).map((e) => e.id)).toEqual([ID]);
  });

  test('coverage reports the skill evaluated by it and reports no error', () => {
    const c = computeCoverage();
    expect(c.errors).toEqual([]);
    expect(c.rows.find((r) => r.evalId === ID)).toMatchObject({ status: 'evaluated' });
  });
});

describe('both arms through run.js, --repeats 3 (acceptance 1)', () => {
  test('plumbing (scripted stub, not evidence about the framework): records per-arm pass counts, cost and a numeric uplift in the results log', () => {
    const r = runEval();
    expect(r.status).toBe(0);
    const e = r.doc.results.find((x) => x.id === ID);
    expect(e.repeats).toBe(3);
    expect(e.withSkill).toMatchObject({ runs: 3, passes: 3 });
    expect(e.baseline).toMatchObject({ runs: 3, passes: 0 });
    expect(e.uplift).toBe(1);
    expect(e.costUsd).toBeCloseTo(6 * 0.25, 5);
    expect(r.doc.records.filter((x) => x.evalId === ID && x.arm === 'with-skill')).toHaveLength(3);
    expect(r.doc.records.filter((x) => x.evalId === ID && x.arm === 'baseline')).toHaveLength(3);
    expect(r.doc.records.every((x) => typeof x.costUsd === 'number')).toBe(true);
    expect(r.calls).toHaveLength(6);
  });
});

describe('baseline has no ensemble package loaded (acceptance 2)', () => {
  test('the baseline argv carries no --plugin-dir; the with-skill arm loads exactly packages/development', () => {
    const r = runEval();
    const base = r.calls.filter((c) => c.plugins.length === 0);
    const withs = r.calls.filter((c) => c.plugins.length > 0);
    expect(base).toHaveLength(3);
    for (const c of base) expect(c.argv).not.toContain('--plugin-dir');
    expect(withs).toHaveLength(3);
    for (const c of withs) expect(c.plugins).toEqual([DEV]);
    const e = r.doc.results.find((x) => x.id === ID);
    for (const run of e.runs.filter((x) => x.arm === 'baseline')) expect(run.loadedPlugins || []).toEqual([]);
  });

  test('a baseline that reports the skill loaded aborts the eval (the existing leak check) and is not scored', () => {
    const r = runEval({ leak: true });
    expect(r.status).not.toBe(0);
    expect(r.stdout + r.stderr).toMatch(/baseline arm leaked the skill under test/);
    const e = r.doc.results.find((x) => x.id === ID);
    expect(e.baseline).toBeNull();
    expect(e.uplift).toBeNull();
  });
});

describe('compare reads the result (acceptance 3)', () => {
  test('evals:compare exits 0 on the log the run wrote and the baseline it wrote', () => {
    expect(runEval().status).toBe(0);
    const c = spawnSync('node', [COMPARE, '--skill', 'ensemble-feature'], { encoding: 'utf8', cwd: REPO_ROOT, env: env() });
    expect(c.status).toBe(0);
    expect(c.stdout).toContain(`eval ${ID}`);
    expect(c.stderr).not.toMatch(/error/i);
  });
});

describe('README documents the scenario and its cost cap (acceptance 4)', () => {
  test('names the eval, both arms, the repeats and the cap', () => {
    const readme = fs.readFileSync(path.join(__dirname, '../README.md'), 'utf8');
    expect(readme).toContain(ID);
    expect(readme).toMatch(/--repeats 3/);
    expect(readme).toMatch(/--max-usd 40/);
    expect(readme).toMatch(/no pass\/fail threshold|not a pass\/fail/i);
  });
});
