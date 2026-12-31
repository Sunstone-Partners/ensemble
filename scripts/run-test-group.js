#!/usr/bin/env node
'use strict';

/**
 * Run one CI test group: `npm run test --workspace=<w> ...` for the workspaces of the group in scripts/test-groups.json.
 * Same npm invocation as the root `npm test`, narrowed to the group, so a group failure names the group and the
 * workspace (npm prints the failing workspace). Usage: node scripts/run-test-group.js <group> [--list]
 */

const { spawnSync } = require('child_process');
const { ROOT, loadGroups, testWorkspaces, groupProblems } = require('./lib/test-groups');

const name = process.argv[2];
const { groups } = loadGroups();
if (!name || !groups[name]) {
  console.error(`usage: run-test-group.js <${Object.keys(groups).join('|')}> [--list]`);
  process.exit(2);
}
const problems = groupProblems(groups, testWorkspaces());
if (problems.length > 0) {
  console.error(`test group assignment is unsound:\n  ${problems.join('\n  ')}`);
  process.exit(2);
}
if (process.argv.includes('--list')) {
  console.log(groups[name].join('\n'));
  process.exit(0);
}
console.log(`test group "${name}": ${groups[name].join(', ')}`);
const args = ['run', 'test', ...groups[name].map((w) => `--workspace=${w}`), '--if-present'];
const r = spawnSync('npm', args, { cwd: ROOT, stdio: 'inherit' });
if (r.status !== 0) console.error(`::error::test group "${name}" failed`);
process.exit(r.status === null ? 1 : r.status);
