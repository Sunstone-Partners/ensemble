#!/usr/bin/env node
'use strict';

/**
 * Run one CI test group: `npm run test --workspace=<w> ...` for the workspaces of the group in scripts/test-groups.json.
 * Same npm invocation as the root `npm test`, narrowed to the group, so a group failure names the group and the
 * workspace (npm prints the failing workspace).
 *
 * Usage: node scripts/run-test-group.js <group> [--list] [--shard=k/n]
 *
 * `--shard=k/n` runs shard k of n of a group that declares `"shards": n` in scripts/test-groups.json. It forwards jest's
 * own `--shard` to the group's single workspace, which partitions the suite by test file (verified: the n shards union
 * to exactly the full file list). Sharding exists because `development` is ~93% of the suite's serial time; splitting it
 * across n concurrent CI jobs is what turns 20 minutes of wall clock into minutes. See docs/ci-test-tiers.md.
 * A group that declares more than one shard refuses the bare form, so a workflow job that lost its flag fails instead of silently running the whole group.
 */

const { spawnSync } = require('child_process');
const { ROOT, loadGroups, loadGroupSpecs, groupProblems, testWorkspaces, shardSpec, groupCommand } = require('./lib/test-groups');

const args = process.argv.slice(2);
const name = args.find((a) => !a.startsWith('--'));
const shardArg = args.find((a) => a.startsWith('--shard='));
const specs = loadGroupSpecs();
const { groups } = loadGroups();

if (!name || !groups[name]) {
  console.error(`usage: run-test-group.js <${Object.keys(groups).join('|')}> [--list] [--shard=k/n]`);
  process.exit(2);
}

const problems = groupProblems(groups, testWorkspaces());
if (problems.length > 0) {
  console.error(`test group assignment is unsound:\n  ${problems.join('\n  ')}`);
  process.exit(2);
}

if (args.includes('--list')) {
  console.log(groups[name].join('\n'));
  process.exit(0);
}

const declared = specs[name].shards || 1;
let shard = null;
try {
  shard = shardSpec(shardArg ? shardArg.slice('--shard='.length) : null);
  // A shard index outside the group's declared count would run a subset of the suite and report success.
  if (shard && shard.count !== declared) {
    throw new Error(`::error::group "${name}" declares ${declared} shard(s); --shard=${shard.index}/${shard.count} does not match`);
  }
  // The bare form of a sharded group would run the whole suite in one job and still pass, so a workflow job that
  // lost its --shard flag would hide a whole-shard-count regression instead of failing. Refuse it.
  if (declared > 1 && shard === null) {
    throw new Error(`::error::group "${name}" declares ${declared} shard(s); pass --shard=<k>/${declared} (the bare form would run the whole group in one job)`);
  }
} catch (e) {
  console.error(e.message);
  process.exit(2);
}

const suffix = shard && shard.count > 1 ? ` shard ${shard.index}/${shard.count}` : '';
console.log(`test group "${name}"${suffix}: ${groups[name].join(', ')}`);

let plan;
try {
  plan = groupCommand(name, groups[name], shard);
} catch (e) {
  console.error(e.message);
  process.exit(2);
}

const r = spawnSync(plan.command, plan.args, { cwd: ROOT, stdio: 'inherit' });
if (r.status !== 0) console.error(`::error::test group "${name}"${suffix} failed`);
process.exit(r.status === null ? 1 : r.status);
