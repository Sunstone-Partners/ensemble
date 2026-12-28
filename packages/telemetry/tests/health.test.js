'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const STATS = path.join(__dirname, '..', 'bin', 'ensemble-stats.js');
const DAY = 86400000;
let root;
const ago = (d) => new Date(Date.now() - d * DAY).toISOString();
const row = (kind, name, daysAgo, outcome) => {
  const r = { ts: ago(daysAgo), session_id: 's', kind, name };
  if (outcome) r.outcome = outcome;
  return JSON.stringify(r);
};
const write = (rel, text) => {
  const f = path.join(root, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
};
const stats = (...args) => spawnSync('node', [STATS, '--dir', root, ...args], { encoding: 'utf8' });
const usageFile = '.ensemble/telemetry/usage.jsonl';

beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'health-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

test('old rows without outcome parse and count as ok', () => {
  write(usageFile, [row('skill', 'old', 1), row('skill', 'old', 1), row('skill', 'old', 1, 'error')].join('\n') + '\n');
  const out = JSON.parse(stats('--health', '--json').stdout);
  expect(out.health.skill).toEqual([{ name: 'old', uses: 3, errors: 1, ok: 2, failureRate: 1 / 3 }]);
  expect(out.usage.skill).toEqual([{ name: 'old', count: 3 }]);
});

test('failure rate per skill and agent, worst first, namespaces merged', () => {
  write(usageFile, [
    row('skill', 'a', 1, 'ok'), row('skill', 'x:a', 1, 'error'),
    row('skill', 'b', 1, 'ok'), row('skill', 'b', 1, 'ok'),
    row('agent', 'ag', 1, 'error'),
    row('command', 'cmd', 1, 'ok'),
  ].join('\n') + '\n');
  const out = JSON.parse(stats('--health', '--json').stdout);
  expect(out.health.skill.map((r) => [r.name, r.uses, r.errors, r.failureRate])).toEqual([['a', 2, 1, 0.5], ['b', 2, 0, 0]]);
  expect(out.health.agent.map((r) => [r.name, r.failureRate])).toEqual([['ag', 1]]);
  expect(out.health.command).toBeUndefined();
});

test('unused-days flag: default 90, custom N, last-use based', () => {
  write(usageFile, [row('skill', 'fresh', 2, 'ok'), row('skill', 'stale', 40, 'ok'), row('skill', 'ancient', 200, 'ok'), row('agent', 'oldag', 100, 'ok')].join('\n') + '\n');
  const names = (o, k) => o.health.unused[k].map((r) => r.name);
  const def = JSON.parse(stats('--health', '--json').stdout);
  expect(def.health.unusedDays).toBe(90);
  expect(names(def, 'skill')).toEqual(['ancient']);
  expect(names(def, 'agent')).toEqual(['oldag']);
  const custom = JSON.parse(stats('--health', '--unused-days', '30', '--json').stdout);
  expect(custom.health.unusedDays).toBe(30);
  expect(names(custom, 'skill')).toEqual(['ancient', 'stale']);
  expect(custom.health.unused.skill[0].daysSince).toBeGreaterThanOrEqual(199);
  expect(stats('--health', '--unused-days', 'abc').status).toBe(1);
});

test('--inventory with --health lists never-seen skills and agents', () => {
  write(usageFile, row('skill', 'seen', 1, 'ok') + '\n');
  write('packages/a/skills/seen/SKILL.md', '---\nname: seen\n---\n');
  write('packages/a/skills/never/SKILL.md', '---\nname: never\n---\n');
  write('packages/a/agents/ghost.yaml', 'metadata:\n  name: ghost\n');
  const out = JSON.parse(stats('--health', '--inventory', '--json').stdout);
  expect(out.health.neverUsed).toEqual({ skill: ['never'], agent: ['ghost'] });
});

test('human --health output; no --health leaves report unchanged', () => {
  write(usageFile, [row('skill', 'a', 1, 'ok'), row('skill', 'a', 1, 'error'), row('skill', 'gone', 120, 'ok')].join('\n') + '\n');
  const r = stats('--health');
  expect(r.status).toBe(0);
  expect(r.stdout).toMatch(/health/i);
  expect(r.stdout).toMatch(/50%\s+1\/2\s+a/);
  expect(r.stdout).toMatch(/unused.*90 days[\s\S]*gone/);
  const plain = stats();
  expect(plain.stdout).not.toMatch(/health/i);
  expect(JSON.parse(stats('--json').stdout).health).toBeUndefined();
});
