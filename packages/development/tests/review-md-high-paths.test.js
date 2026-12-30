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

  test('every highPaths entry matches at least one tracked file (no dead entry, no typo)', () => {
    const dead = policy.highPaths.filter((entry) => highOf(tracked, [entry]).length === 0);
    expect(dead).toEqual([]);
  });

  test('the owner\'s narrowing stands: ordinary development lib code is not High', () => {
    expect(highOf(['packages/development/lib/trd-parser.js'])).toEqual([]);
  });
});
