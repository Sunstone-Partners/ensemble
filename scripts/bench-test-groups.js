#!/usr/bin/env node
'use strict';

/**
 * Reproducible local benchmark for the CI test groups (br-259kp.2).
 *
 *   node scripts/bench-test-groups.js [--out <file.json>] [--only <workspace,...>] [--suggest <n>]
 *
 * Times `npm run test --workspace=<w>` once per workspace (serially, so workspaces do not disturb each other), then reports:
 *   - serial total  = the sum of every workspace: what the single `npm test` job costs today (test step only);
 *   - per group     = the sum of its workspaces in scripts/test-groups.json;
 *   - critical path = the slowest concurrent job: a group's work divided by its shard count, an even-split approximation of the wall-clock of the parallel jobs (test step only).
 *   - shards      = how many concurrent CI jobs each group is split into (a sharded group's jobs each run a slice of its workspace's jest run).
 * `--suggest <n>` prints a balanced n-way split (longest-processing-time greedy) of the measured durations.
 *
 * What it is NOT: a hosted-CI measurement. It excludes checkout, `npm ci` (paid once per group job in parallel mode),
 * runner speed and queueing, and it adds workspace times as if groups did not contend for CPU. Machine load changes the
 * numbers; the script prints the load average before and after. Compare with the real run of the PR for the truth.
 * A failing workspace is timed and reported (`ok:false`) but does not stop the benchmark.
 */

const fs = require('fs');
const os = require('os');
const { spawnSync } = require('child_process');
const { ROOT, loadGroups, loadGroupSpecs, groupShards, testWorkspaces } = require('./lib/test-groups');

const arg = (n) => { const i = process.argv.indexOf(n); return i > -1 ? process.argv[i + 1] : undefined; };
const only = arg('--only') ? arg('--only').split(',') : null;
const out = arg('--out');
const suggest = Number(arg('--suggest') || 0);

const workspaces = testWorkspaces().filter((w) => !only || only.includes(w));
const load0 = os.loadavg()[0].toFixed(1);
const results = {};
for (const w of workspaces) {
  const t0 = process.hrtime.bigint();
  const r = spawnSync('npm', ['run', 'test', `--workspace=${w}`, '--if-present'], { cwd: ROOT, stdio: 'ignore', env: { ...process.env, ENSEMBLE_CI_TIERING: '1' } });
  const sec = Number(process.hrtime.bigint() - t0) / 1e9;
  results[w] = { seconds: Math.round(sec * 10) / 10, ok: r.status === 0 };
  console.error(`${w.padEnd(32)} ${sec.toFixed(1).padStart(7)}s ${r.status === 0 ? 'ok' : 'FAILED'}`);
}
const load1 = os.loadavg()[0].toFixed(1);

const sum = (list) => list.reduce((a, w) => a + ((results[w] || {}).seconds || 0), 0);
const { groups } = loadGroups();
const specs = loadGroupSpecs();
const perGroup = Object.fromEntries(Object.entries(groups).map(([g, list]) => [g, Math.round(sum(list.filter((w) => results[w])) * 10) / 10]));
const serial = Math.round(sum(workspaces) * 10) / 10;
// A group that runs as several concurrent CI jobs has its own work divided across them, so its contribution to the
// wall clock is its total divided by its shard count. This is an even-split approximation: jest shards by a hash of
// the test path, so real shards are not exactly equal (a heavy file can land in one shard and dominate it). The
// per-shard wall clock is also floored by the longest single file in the shard, which no shard count can beat.
const perJob = Object.fromEntries(
  Object.entries(perGroup).map(([g, sec]) => [g, Math.round((sec / (groupShards(specs[g]) || 1)) * 10) / 10]),
);
const critical = Math.max(...Object.values(perJob));
const summary = {
  node: process.version, cpus: os.cpus().length, loadavgBefore: load0, loadavgAfter: load1, tiering: 'ENSEMBLE_CI_TIERING=1 (event unset => full)',
  workspaces: results, groups: perGroup, serialSeconds: serial, criticalPathSeconds: critical,
  shards: Object.fromEntries(Object.entries(specs).map(([g, spec]) => [g, groupShards(spec)])),
  perJobSeconds: perJob,
  criticalGroup: Object.keys(perJob).find((g) => perJob[g] === critical),
  idealSpeedup: Math.round((serial / critical) * 100) / 100,
};
if (suggest > 0) {
  const bins = Array.from({ length: suggest }, () => ({ s: 0, w: [] }));
  for (const w of [...workspaces].sort((a, b) => results[b].seconds - results[a].seconds)) {
    const b = bins.reduce((m, x) => (x.s < m.s ? x : m));
    b.w.push(w); b.s += results[w].seconds;
  }
  summary.suggested = bins.map((b) => ({ seconds: Math.round(b.s * 10) / 10, workspaces: b.w.sort() }));
}
console.log(JSON.stringify(summary, null, 2));
if (out) fs.writeFileSync(out, JSON.stringify(summary, null, 2));
