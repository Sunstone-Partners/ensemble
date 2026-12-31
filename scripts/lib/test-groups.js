'use strict';

/**
 * CI test groups (br-259kp.2).
 *
 * The hosted `test` workflow runs the root `npm test` (`npm run test --workspaces --if-present`) as several concurrent
 * group jobs instead of one serial job. `scripts/test-groups.json` assigns every workspace that has a `test` script to
 * exactly one group; `scripts/tests/test-groups.test.js` fails when a workspace is in no group, in two groups, or listed
 * but no longer a test workspace, so coverage cannot silently drop.
 *
 * A group is a list of workspaces, and `development` additionally declares `shards: n`: its jest run is split across n
 * concurrent CI jobs with jest's own `--shard=k/n`, which hashes test paths so the n shards partition the suite exactly.
 * Sharding is per workspace, not per group: it only makes sense for a group whose workspaces list has one entry, because
 * `npm run test --workspace=<w>` cannot select test files inside the others.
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

/** @returns {{groups: Record<string, string[]>}} the workspace list of every group, shards normalised away */
function loadGroups(root = ROOT) {
  const raw = JSON.parse(fs.readFileSync(path.join(root, 'scripts', 'test-groups.json'), 'utf8'));
  return { groups: Object.fromEntries(Object.entries(raw.groups).map(([name, spec]) => [name, groupWorkspaces(spec)])) };
}

/** The workspace list of one group entry: a bare array, or `{workspaces}` for a sharded group. */
function groupWorkspaces(spec) {
  if (Array.isArray(spec)) return spec;
  return (spec && spec.workspaces) || [];
}

/** The shard count of one group entry: 1 when the group does not declare one. */
function groupShards(spec) {
  if (Array.isArray(spec)) return 1;
  return (spec && spec.shards) || 1;
}

/** Whether one group entry also runs the deterministic engine entry evals. */
function groupEvals(spec) {
  return Boolean(spec && !Array.isArray(spec) && spec.evals);
}

/** The raw group entries, for the shard/evals metadata that `loadGroups` normalises away. */
function loadGroupSpecs(root = ROOT) {
  return JSON.parse(fs.readFileSync(path.join(root, 'scripts', 'test-groups.json'), 'utf8')).groups;
}

/** The CI job ids of one group on one Node version: `test-<node>-<group>` unsharded, `test-<node>-<group>-<k>` sharded. */
function groupJobIds(group, node, spec) {
  const shards = groupShards(spec);
  return Array.from({ length: shards }, (_, i) => (shards === 1 ? `test-${node}-${group}` : `test-${node}-${group}-${i + 1}`));
}

/** Problems with a group assignment against a workspace set: missing, duplicated, unknown, empty group, unusable shard count. Empty list = sound. */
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

/**
 * Parse a `k/n` shard spec. `null` (no `--shard`) means the whole group; `n === 1` means the whole group in one job.
 * Anything else throws, so a typo in a workflow cannot quietly run a subset of the suite and report success.
 */
function shardSpec(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  const parts = String(raw).split('/');
  if (parts.length !== 2) throw new Error(`::error::shard spec must be of the form "k/n", got "${raw}"`);
  const k = Number(parts[0]);
  const n = Number(parts[1]);
  if (!Number.isInteger(k) || !Number.isInteger(n)) throw new Error(`::error::shard spec must contain integers, got "${raw}"`);
  if (n < 1) throw new Error(`::error::shard count must be >= 1, got "${raw}"`);
  if (k < 1 || k > n) throw new Error(`::error::shard index must satisfy 1 <= k <= n, got "${raw}"`);
  return { index: k, count: n };
}

/**
 * The npm argv that runs one group, optionally one shard of it. Pure, so a test can pin the exact command the workflow runs.
 * A shard is only expressible for a single-workspace group: `npm run test --workspace=<w> -- --shard=k/n` forwards the
 * flag to that workspace's jest, and a group with several workspaces would run all but one of them whole (twice over).
 */
function groupCommand(group, workspaces, shard) {
  const args = ['run', 'test', ...workspaces.map((w) => `--workspace=${w}`), '--if-present'];
  if (!shard || shard.count <= 1) return { command: 'npm', args };
  if (workspaces.length !== 1) {
    throw new Error(`::error::group "${group}" has ${workspaces.length} workspaces and cannot be sharded; a shard splits one workspace's jest run`);
  }
  args.push('--', `--shard=${shard.index}/${shard.count}`);
  return { command: 'npm', args };
}

module.exports = { ROOT, testWorkspaces, loadGroups, loadGroupSpecs, groupWorkspaces, groupShards, groupEvals, groupJobIds, groupProblems, shardSpec, groupCommand };
