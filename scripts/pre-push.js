#!/usr/bin/env node
'use strict';

/**
 * Focused pre-push validation profile for ordinary dev PRs.
 *
 * Runs only what a change needs to catch local errors before it is pushed:
 *   1. `npm run validate` (schemas, version sync, model ids, skills, contract docs)
 *   2. eslint on the changed JS files
 *   3. jest --findRelatedTests for the changed files, per package (the changed-area regression tests)
 *   4. the exact review-control policy tests, only when a review-control path changed
 *
 * This is NOT a replacement for hosted CI. The required checks (`validate`, `test (22)`, `test (24)`) stay the
 * authoritative merge gate; a green pre-push run only means the obvious local failures are gone. For clean-clone
 * parity run `npm run ci:local`.
 *
 * Usage: node scripts/pre-push.js [--base <ref>] [--files a,b] [--list] [--fail-fast]
 */

const { spawnSync } = require('child_process');
const path = require('path');

const ROOT = path.join(__dirname, '..');

// A change under one of these paths alters how a PR is reviewed or gated.
const REVIEW_CONTROL = [
  /^REVIEW\.md$/,
  /^packages\/development\/lib\/(pr-review|review|local-ci)[^/]*\.js$/,
  /^packages\/development\/skills\/pr-review[^/]*\//,
];

// The policy tests that pin review-control behavior (cwd packages/development).
const POLICY_TESTS = [
  'packages/development/tests/pr-review-policy.test.js',
  'packages/development/tests/pr-review-policy-scenarios.test.js',
  'packages/development/tests/pr-review-medium-policy.test.js',
  'packages/development/tests/pr-review-approvals.test.js',
  'packages/development/tests/pr-review-approvals-scenarios.test.js',
  'packages/development/tests/pr-review-tier.test.js',
  'packages/development/tests/pr-review-gate.test.js',
];

const isReviewControl = (f) => REVIEW_CONTROL.some((re) => re.test(f));
const isLintable = (f) => /\.(js|cjs|mjs)$/.test(f);

/** Group changed files by workspace package (`packages/<name>`); everything else is the root. */
function groupByPackage(files) {
  const groups = new Map();
  for (const f of files) {
    const m = f.match(/^(packages\/[^/]+)\/(.+)$/);
    const key = m ? m[1] : '.';
    const rel = m ? m[2] : f;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(rel);
  }
  return groups;
}

/**
 * Pure planner: changed files in, ordered steps out. Each step is { name, cmd, args, cwd }.
 * A docs-only change still gets `validate`; it gets no related tests and no lint.
 */
function buildPlan(files) {
  const steps = [{ name: 'validate', cmd: 'npm', args: ['run', 'validate'], cwd: '.' }];
  const lintable = files.filter(isLintable);
  if (lintable.length) steps.push({ name: 'lint', cmd: 'npx', args: ['eslint', '--no-warn-ignored', ...lintable], cwd: '.' });

  for (const [pkg, rels] of groupByPackage(files.filter(isLintable))) {
    const jsFiles = rels.filter((r) => !/^(bundle|node_modules)\//.test(r));
    if (!jsFiles.length) continue;
    steps.push({
      name: `tests:${pkg}`,
      cmd: 'npx',
      args: ['jest', '--passWithNoTests', '--findRelatedTests', ...jsFiles],
      cwd: pkg,
    });
  }

  if (files.some(isReviewControl)) {
    steps.push({ name: 'policy-tests', cmd: 'npx', args: ['jest', ...POLICY_TESTS.map((t) => path.basename(t))], cwd: 'packages/development' });
  }
  return steps;
}

function parseArgs(argv) {
  const o = { base: 'origin/dev', files: null, list: false, failFast: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--base') o.base = argv[++i];
    else if (a === '--files') o.files = argv[++i].split(',').filter(Boolean);
    else if (a === '--list') o.list = true;
    else if (a === '--fail-fast') o.failFast = true;
    else throw new Error(`Unknown argument: ${a}`);
  }
  return o;
}

/** Paths from `git status --porcelain`: deleted files are dropped (nothing to lint or test), renames keep the new path. */
function parsePorcelain(text) {
  return text
    .split('\n')
    .filter(Boolean)
    .filter((l) => !l.slice(0, 2).includes('D'))
    .map((l) => l.slice(3).split(' -> ').pop());
}

function changedFiles(base, cwd = ROOT) {
  const run = (args) => spawnSync('git', args, { cwd, encoding: 'utf8' });
  const diff = run(['diff', '--name-only', '--diff-filter=d', `${base}...HEAD`]);
  if (diff.status !== 0) throw new Error(`git diff against ${base} failed: ${(diff.stderr || '').trim()}`);
  const dirty = parsePorcelain(run(['status', '--porcelain', '--untracked-files=all']).stdout);
  return [...new Set([...diff.stdout.split('\n').filter(Boolean), ...dirty])].filter((f) => !f.startsWith('.beads/')).sort();
}

/** Runs the steps, prints a summary, returns the exit code (0 only when every step passed). */
function runPlan(steps, { failFast = false, cwd = ROOT, stdio = 'inherit', log = console.log } = {}) {
  const results = [];
  for (const s of steps) {
    log(`\n== pre-push: ${s.name} ==`);
    const r = spawnSync(s.cmd, s.args, { cwd: path.join(cwd, s.cwd), stdio });
    results.push({ name: s.name, ok: r.status === 0 });
    if (r.status !== 0 && failFast) break;
  }
  log('\npre-push summary:');
  for (const r of results) log(`  ${r.ok ? 'PASS' : 'FAIL'}  ${r.name}`);
  log('Hosted CI (validate, test (22), test (24)) remains the required check; this profile does not replace it.');
  return results.every((r) => r.ok) ? 0 : 1;
}

function main(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);
  const files = opts.files || changedFiles(opts.base);
  const steps = buildPlan(files);
  if (opts.list) {
    steps.forEach((s) => console.log(`${s.name}\t(${s.cwd}) ${s.cmd} ${s.args.join(' ')}`));
    return 0;
  }
  return runPlan(steps, { failFast: opts.failFast });
}

module.exports = { buildPlan, groupByPackage, isReviewControl, parseArgs, runPlan, changedFiles, parsePorcelain, POLICY_TESTS, REVIEW_CONTROL };

if (require.main === module) {
  try {
    process.exit(main());
  } catch (e) {
    console.error(`pre-push: ${e.message}`);
    process.exit(2);
  }
}
