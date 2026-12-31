'use strict';

/**
 * CI test groups (br-259kp.2).
 *
 * The hosted `test` workflow runs the root `npm test` (`npm run test --workspaces --if-present`) as several concurrent
 * group jobs instead of one serial job. `scripts/test-groups.json` assigns every workspace that has a `test` script to
 * exactly one group; `scripts/tests/test-groups.test.js` fails when a workspace is in no group, in two groups, or listed
 * but no longer a test workspace, so coverage cannot silently drop.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');

/** Expand one workspace glob: a literal path, or `dir/*` (the only form the root package.json uses). */
function expand(root, pattern) {
  if (!pattern.endsWith('/*')) return fs.existsSync(path.join(root, pattern, 'package.json')) ? [pattern] : [];
  const dir = pattern.slice(0, -2);
  const base = path.join(root, dir);
  if (!fs.existsSync(base)) return [];
  return fs.readdirSync(base, { withFileTypes: true })
    .filter((d) => d.isDirectory() && fs.existsSync(path.join(base, d.name, 'package.json')))
    .map((d) => `${dir}/${d.name}`);
}

/** Workspaces that `npm run test --workspaces --if-present` runs: the root workspace globs, minus `!` exclusions, with a `test` script. */
function testWorkspaces(root = ROOT) {
  const globs = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).workspaces || [];
  const excluded = new Set(globs.filter((g) => g.startsWith('!')).flatMap((g) => expand(root, g.slice(1))));
  const all = globs.filter((g) => !g.startsWith('!')).flatMap((g) => expand(root, g));
  return [...new Set(all)]
    .filter((w) => !excluded.has(w))
    .filter((w) => {
      const pkg = JSON.parse(fs.readFileSync(path.join(root, w, 'package.json'), 'utf8'));
      return Boolean(pkg.scripts && pkg.scripts.test);
    })
    .sort();
}

/** @returns {{groups: Record<string,string[]>}} */
function loadGroups(root = ROOT) {
  return JSON.parse(fs.readFileSync(path.join(root, 'scripts', 'test-groups.json'), 'utf8'));
}

/** Problems with a group assignment against a workspace set: missing, duplicated, unknown, empty group. Empty list = sound. */
function groupProblems(groups, workspaces) {
  const problems = [];
  const seen = new Map();
  for (const [name, list] of Object.entries(groups)) {
    if (!Array.isArray(list) || list.length === 0) problems.push(`group "${name}" is empty`);
    for (const w of list || []) {
      if (seen.has(w)) problems.push(`${w} is in two groups: "${seen.get(w)}" and "${name}"`);
      else seen.set(w, name);
      if (!workspaces.includes(w)) problems.push(`${w} (group "${name}") is not a workspace that \`npm test\` runs`);
    }
  }
  for (const w of workspaces) if (!seen.has(w)) problems.push(`${w} has a test script but is in no group; add it to scripts/test-groups.json`);
  return problems;
}

module.exports = { ROOT, testWorkspaces, loadGroups, groupProblems };
