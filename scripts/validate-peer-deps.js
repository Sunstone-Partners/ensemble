#!/usr/bin/env node
/**
 * Every intra-workspace peerDependencies range must be satisfied by the sibling
 * workspace package's current version, so a major bump that forgets a peer range
 * fails `npm run validate` instead of shipping. Fails on an empty scan.
 * Usage: node scripts/validate-peer-deps.js [repoRoot]   Exit 0 ok, 1 stale/empty.
 */
const fs = require('fs');
const path = require('path');
const semver = require('semver');

function workspaceDirs(root, patterns) {
  const include = new Set();
  for (const p of patterns.filter((x) => !x.startsWith('!'))) {
    const base = p.replace(/\/\*$/, '');
    for (const d of fs.readdirSync(path.join(root, base), { withFileTypes: true })) {
      if (d.isDirectory()) include.add(`${base}/${d.name}`);
    }
  }
  for (const p of patterns.filter((x) => x.startsWith('!'))) include.delete(p.slice(1));
  return [...include].filter((d) => fs.existsSync(path.join(root, d, 'package.json')));
}

function check(root) {
  const rootPkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const pkgs = workspaceDirs(root, rootPkg.workspaces || []).map((d) =>
    JSON.parse(fs.readFileSync(path.join(root, d, 'package.json'), 'utf8')));
  const versions = new Map(pkgs.map((p) => [p.name, p.version]));
  const problems = [];
  let scanned = 0;
  for (const p of pkgs) {
    for (const [dep, range] of Object.entries(p.peerDependencies || {})) {
      if (!versions.has(dep)) continue;
      scanned++;
      if (!semver.satisfies(versions.get(dep), range)) {
        problems.push(`${p.name} peer ${dep}@"${range}" does not satisfy workspace version ${versions.get(dep)}`);
      }
    }
  }
  if (scanned === 0) problems.push('no intra-workspace peer ranges found (empty scan)');
  return { scanned, problems };
}

if (require.main === module) {
  const { scanned, problems } = check(path.resolve(process.argv[2] || path.join(__dirname, '..')));
  if (problems.length) {
    console.error(problems.map((p) => `FAIL: ${p}`).join('\n'));
    process.exit(1);
  }
  console.log(`OK: ${scanned} intra-workspace peer ranges satisfied`);
}
module.exports = { check };
