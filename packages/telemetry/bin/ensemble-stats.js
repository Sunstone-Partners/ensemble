#!/usr/bin/env node
'use strict';

/**
 * ensemble-stats: summarise local usage telemetry.
 *
 * Usage: ensemble-stats [--dir <project>] [--inventory [--repo <root>]] [--json]
 *                      [--health [--unused-days N]]
 */

const fs = require('fs');
const path = require('path');

const KINDS = ['command', 'skill', 'agent'];

function parseArgs(argv) {
  const opts = { dir: process.cwd(), inventory: false, json: false, repo: null, health: false, unusedDays: 90 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') opts.json = true;
    else if (a === '--inventory') opts.inventory = true;
    else if (a === '--health') opts.health = true;
    else if (a === '--unused-days') {
      const v = argv[++i];
      if (!/^\d+$/.test(v || '')) throw new Error('--unused-days needs a non-negative whole number');
      opts.unusedDays = Number(v);
    } else if (a === '--dir') opts.dir = argv[++i];
    else if (a === '--repo') opts.repo = argv[++i];
    else if (a === '-h' || a === '--help') opts.help = true;
    else throw new Error(`Unknown argument: ${a}`);
  }
  return opts;
}

// "ensemble:foo" and "ensemble-development:foo" both count as "foo".
function normalize(name) {
  const i = name.lastIndexOf(':');
  return i === -1 ? name : name.slice(i + 1);
}

function readUsage(dir, health) {
  const file = path.join(dir, '.ensemble', 'telemetry', 'usage.jsonl');
  const counts = { command: new Map(), skill: new Map(), agent: new Map() };
  if (!fs.existsSync(file)) return counts;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    if (!rec || !counts[rec.kind] || typeof rec.name !== 'string') continue;
    const n = normalize(rec.name);
    counts[rec.kind].set(n, (counts[rec.kind].get(n) || 0) + 1);
    if (health && (rec.kind === 'skill' || rec.kind === 'agent')) {
      // Rows written before the outcome field existed count as ok.
      const h = health[rec.kind].get(n) || { uses: 0, errors: 0, last: null };
      h.uses += 1;
      if (rec.outcome === 'error') h.errors += 1;
      const t = typeof rec.ts === 'string' ? Date.parse(rec.ts) : NaN;
      if (!Number.isNaN(t) && (h.last === null || t > h.last)) h.last = t;
      health[rec.kind].set(n, h);
      if (!Number.isNaN(t) && (health.since === null || t < health.since)) health.since = t;
    }
  }
  return counts;
}

function ranking(map) {
  return [...map.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

function yamlName(file) {
  const m = /^\s*name:\s*["']?([^"'\n]+?)["']?\s*$/m.exec(fs.readFileSync(file, 'utf8'));
  return m ? m[1].trim() : null;
}

function skillName(file) {
  const text = fs.readFileSync(file, 'utf8');
  const fm = /^---\n([\s\S]*?)\n---/.exec(text);
  const m = fm && /^name:\s*["']?([^"'\n]+?)["']?\s*$/m.exec(fm[1]);
  return m ? m[1].trim() : path.basename(path.dirname(file));
}

function walkSkills(dir, out) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walkSkills(p, out);
    else if (e.name === 'SKILL.md') out.push(p);
  }
}

// Generated/mirror packages duplicate source components.
const SKIP_PACKAGES = new Set(['full', 'pi', 'codex', 'opencode']);

function readInventory(repo) {
  const inv = { command: new Set(), skill: new Set(), agent: new Set() };
  const pkgRoot = path.join(repo, 'packages');
  if (!fs.existsSync(pkgRoot)) throw new Error(`No packages/ directory under ${repo}`);
  for (const pkg of fs.readdirSync(pkgRoot)) {
    if (SKIP_PACKAGES.has(pkg)) continue;
    const base = path.join(pkgRoot, pkg);
    for (const [kind, sub] of [['command', 'commands'], ['agent', 'agents']]) {
      const d = path.join(base, sub);
      if (!fs.existsSync(d)) continue;
      for (const f of fs.readdirSync(d)) {
        if (!f.endsWith('.yaml')) continue;
        const n = yamlName(path.join(d, f)) || path.basename(f, '.yaml');
        inv[kind].add(normalize(n));
      }
    }
    const skills = [];
    walkSkills(path.join(base, 'skills'), skills);
    for (const f of skills) inv.skill.add(normalize(skillName(f)));
  }
  return inv;
}

const HEALTH_KINDS = ['skill', 'agent'];
const DAY_MS = 86400000;

function buildHealth(raw, opts, usage) {
  const now = Date.now();
  const health = { unusedDays: opts.unusedDays, since: raw.since === null ? null : new Date(raw.since).toISOString(), unused: {}, neverUsed: null };
  for (const k of HEALTH_KINDS) {
    const entries = [...raw[k].entries()].map(([name, h]) => ({
      name, uses: h.uses, errors: h.errors, ok: h.uses - h.errors, failureRate: h.errors / h.uses, last: h.last,
    }));
    health[k] = entries
      .map(({ last, ...r }) => r)
      .sort((a, b) => b.failureRate - a.failureRate || b.errors - a.errors || b.uses - a.uses || a.name.localeCompare(b.name));
    health.unused[k] = entries
      .filter((e) => e.last !== null && now - e.last > opts.unusedDays * DAY_MS)
      .map((e) => ({ name: e.name, lastUsed: new Date(e.last).toISOString(), daysSince: Math.floor((now - e.last) / DAY_MS) }))
      .sort((a, b) => b.daysSince - a.daysSince || a.name.localeCompare(b.name));
  }
  if (opts.inventory) {
    const inv = readInventory(opts.repo || opts.dir);
    health.neverUsed = {};
    for (const k of HEALTH_KINDS) health.neverUsed[k] = [...inv[k]].filter((n) => !usage[k].has(n)).sort();
  }
  return health;
}

function build(opts) {
  const raw = opts.health ? { skill: new Map(), agent: new Map(), since: null } : null;
  const usage = readUsage(opts.dir, raw);
  const result = { usage: {}, zeroUse: null };
  for (const k of KINDS) result.usage[k] = ranking(usage[k]);
  if (opts.inventory) {
    const inv = readInventory(opts.repo || opts.dir);
    result.zeroUse = {};
    for (const k of KINDS) result.zeroUse[k] = [...inv[k]].filter((n) => !usage[k].has(n)).sort();
  }
  if (opts.health) result.health = buildHealth(raw, opts, usage);
  return result;
}

function renderHealth(h) {
  const lines = ['health (failure rate per skill/agent; rows without outcome count as ok):'];
  if (h.since) lines.push(`  telemetry since ${h.since.slice(0, 10)}`);
  for (const k of HEALTH_KINDS) {
    lines.push(`${k}s:`);
    if (!h[k].length) lines.push('  (none)');
    for (const r of h[k]) lines.push(`  ${String(Math.round(r.failureRate * 100)).padStart(4)}%  ${`${r.errors}/${r.uses}`.padStart(7)}  ${r.name}`);
  }
  for (const k of HEALTH_KINDS) {
    lines.push(`unused ${k}s (last use more than ${h.unusedDays} days ago) (${h.unused[k].length}):`);
    for (const u of h.unused[k]) lines.push(`  ${String(u.daysSince).padStart(5)}d  ${u.name}`);
  }
  if (h.neverUsed) {
    for (const k of HEALTH_KINDS) {
      lines.push(`never-used ${k}s in inventory (${h.neverUsed[k].length}):`);
      for (const n of h.neverUsed[k]) lines.push(`  ${n}`);
    }
  }
  return lines.join('\n') + '\n';
}

function render(result) {
  const lines = [];
  for (const k of KINDS) {
    lines.push(`${k}s (by use):`);
    if (!result.usage[k].length) lines.push('  (none)');
    for (const { name, count } of result.usage[k]) lines.push(`  ${String(count).padStart(5)}  ${name}`);
  }
  if (result.zeroUse) {
    for (const k of KINDS) {
      lines.push(`zero-use ${k}s (${result.zeroUse[k].length}):`);
      for (const n of result.zeroUse[k]) lines.push(`  ${n}`);
    }
  }
  if (result.health) return lines.join('\n') + '\n' + renderHealth(result.health);
  return lines.join('\n') + '\n';
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    process.stdout.write('Usage: ensemble-stats [--dir <project>] [--inventory [--repo <root>]] [--health [--unused-days N]] [--json]\n');
    return;
  }
  const result = build(opts);
  process.stdout.write(opts.json ? JSON.stringify(result, null, 2) + '\n' : render(result));
}

if (require.main === module) {
  try {
    main();
  } catch (err) {
    process.stderr.write(`ensemble-stats: ${err.message}\n`);
    process.exit(1);
  }
}

module.exports = { build, readUsage, readInventory, normalize };
