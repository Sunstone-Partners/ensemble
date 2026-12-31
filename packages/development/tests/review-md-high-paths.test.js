'use strict';

/**
 * REVIEW.md's `highPaths` against the repository's own files (issue #830, review of PR #824).
 *
 * The policy narrows `highPaths` to the places where security or permission behaviour, the public surface and token
 * usage live. The guard code is generated into packages/development/lib from packages/guards/lib, and a copy headed
 * "DO NOT EDIT - copied from <source>" is only ever changed by changing its source, so the source has to be High
 * whenever its copy is. These tests grade the real file list with the real grader, as the review runner does.
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { loadPolicy } = require('../lib/pr-review-policy');
const { classifyPaths } = require('../lib/pr-review-paths');

const ROOT = path.join(__dirname, '..', '..', '..');
const BASE = 'a'.repeat(40);
const { policy } = loadPolicy({ text: fs.readFileSync(path.join(ROOT, 'REVIEW.md'), 'utf8'), baseSha: BASE, sourceSha: BASE });
const tracked = execFileSync('git', ['-C', ROOT, 'ls-files', '-z'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\0').filter(Boolean);

const highOf = (paths, high = policy.highPaths) => classifyPaths({
  changedPaths: paths, declaration: { sourceSha: BASE, sensitive: policy.sensitivePaths, high }, baseSha: BASE, codeowners: '',
}).high;

describe('REVIEW.md highPaths', () => {
  test('the policy is read from the file (not the defaults)', () => {
    expect(policy.highPaths.length).toBeGreaterThan(0);
  });

  test('every file of the guards package source is High, so a guard rule changed at the source needs a person', () => {
    const guards = tracked.filter((f) => f.startsWith('packages/guards/lib/'));
    expect(guards.length).toBeGreaterThan(5);
    expect(guards.filter((f) => !highOf([f]).includes(f))).toEqual([]);
  });

  test('every generated copy of guard code names a source that is High', () => {
    const pairs = [];
    for (const f of tracked.filter((x) => x.startsWith('packages/development/lib/') && x.endsWith('.js'))) {
      const head = fs.readFileSync(path.join(ROOT, f), 'utf8').split('\n', 3).join('\n');
      const m = /DO NOT EDIT - (?:copied|generated) from (packages\/guards\/\S+)/.exec(head);
      if (m) pairs.push([f, m[1]]);
    }
    expect(pairs.length).toBeGreaterThan(3);
    expect(pairs.filter(([, source]) => highOf([source]).length === 0)).toEqual([]);
  });

  // Derived from the policy's own categories (security or permission behaviour; public surface incl. hooks), not a
  // hand-kept path list. A new file that falls in a category fails here until it is High or is named, with a reason, below.
  const isRealFile = (f) => { try { return fs.lstatSync(path.join(ROOT, f)).isFile(); } catch { return false; } };
  const notTestOrDoc = (f) => !/(^|\/)(tests?|__tests__|docs?)\//.test(f) && !/\.(md|test\.js)$/.test(f);
  // Hook scripts that only record or restore state and decide nothing about permission.
  const NON_DECISION_HOOKS = new Set([
    'packages/telemetry/hooks/record.js',
    'packages/development/hooks/handoff-restore.js',
    'packages/development/hooks/handoff-write.js',
    'packages/development/hooks/post-edit.js',
  ]);

  test('every package directory that exists to enforce a permission is High, file by file', () => {
    const dirs = ['packages/guards/lib/', 'packages/guards/hooks/', 'packages/permitter/hooks/', 'packages/permitter/lib/'];
    const files = tracked.filter((f) => dirs.some((d) => f.startsWith(d)) && isRealFile(f));
    expect(files.length).toBeGreaterThan(10);
    expect(files.filter((f) => !highOf([f]).includes(f))).toEqual([]);
  });

  test('every hooks.json (which hooks are registered, on which events) is High', () => {
    const regs = tracked.filter((f) => /^packages\/[^/]+\/hooks\/hooks\.json$/.test(f));
    expect(regs.length).toBeGreaterThan(5);
    expect(regs.filter((f) => !highOf([f]).includes(f))).toEqual([]);
  });

  test('every other real hook script is High unless it is named as a state-only hook', () => {
    const hooks = tracked.filter((f) => /^packages\/[^/]+\/hooks\/[^/]+\.js$/.test(f) && isRealFile(f) && notTestOrDoc(f));
    expect(hooks.length).toBeGreaterThan(8);
    const gaps = hooks.filter((f) => !NON_DECISION_HOOKS.has(f) && !highOf([f]).includes(f));
    expect(gaps).toEqual([]);
  });

  test('every hand-written file that emits a permission decision or blocks is High, or is named for a person to decide', () => {
    // for a person (borderline, see the resolution on issue #830): lifecycle-claude decides whether project hooks run.
    const FOR_A_PERSON = new Set(['packages/lifecycle-claude/src/main.ts', 'packages/lifecycle-claude/bundle/lifecycle.cjs']);
    const EMITS = /permissionDecision|PermissionRequest|"decision"\s*:\s*"(?:block|deny|allow)"|decision:\s*['"](?:block|deny)['"]/;
    const generated = (f) => /^packages\/(pi\/vendor|codex\/vendor|skills\/ensemble)\//.test(f) || f.startsWith('.beads/') || f.startsWith('scripts/');
    const emitters = tracked.filter((f) => /\.(js|cjs|mjs|ts|json)$/.test(f) && notTestOrDoc(f) && !generated(f) && isRealFile(f)
      && !f.startsWith('evals/') && EMITS.test(fs.readFileSync(path.join(ROOT, f), 'utf8')));
    expect(emitters.length).toBeGreaterThan(5);
    expect(emitters.filter((f) => !FOR_A_PERSON.has(f) && !highOf([f]).includes(f))).toEqual([]);
  });

  test('the tracked Claude settings files, which hold hooks and permission lists, are High', () => {
    expect(highOf(['.claude/settings.json', '.claude/settings.local.json']).sort()).toEqual(['.claude/settings.json', '.claude/settings.local.json']);
  });

  test('scripts/prompt-budget-baseline.json grades High on any change, the grader sees paths and not values', () => {
    expect(highOf(['scripts/prompt-budget-baseline.json'])).toEqual(['scripts/prompt-budget-baseline.json']);
  });

  test('every highPaths entry matches at least one tracked file (no dead entry, no typo)', () => {
    const dead = policy.highPaths.filter((entry) => highOf(tracked, [entry]).length === 0);
    expect(dead).toEqual([]);
  });

  test('the owner\'s narrowing stands: ordinary development lib code is not High', () => {
    expect(highOf(['packages/development/lib/trd-parser.js'])).toEqual([]);
  });
});
