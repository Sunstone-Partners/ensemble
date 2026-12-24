'use strict';

/**
 * Lifecycle bundle check (#637, TRD-007; extended by TRD-008).
 *
 * Reads a generated runtime bundle, finds the files that carry lifecycle report instructions
 * (a Step 5b report call or a lifecycle mark command) and checks that the tooling those
 * instructions name is shipped in the same bundle.
 */

const fs = require('fs');
const path = require('path');

const INSTRUCTION_RE = /lifecycle-report-cli\.js|\$LIFECYCLE_CLI|LIFECYCLE_CLI\b|Step 5b|LIFECYCLE MARK FAILED|lifecycle report/;
const TEXT_EXT = new Set(['.md', '.json', '.yaml', '.yml', '.txt']);
const REQUIRED_TOOLING = ['lib/lifecycle-report-cli.js', 'lib/lifecycle-report.js', 'lib/lifecycle-usage-sources.js', 'lib/lifecycle-session-locations.js', 'config/lifecycle-report.json'];

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'node_modules') walk(full, out); }
    else out.push(full);
  }
  return out;
}

/** Bundle files (relative paths) whose text carries lifecycle report or mark instructions. */
function findLifecycleInstructions(bundleRoot) {
  return walk(bundleRoot)
    .filter(f => TEXT_EXT.has(path.extname(f)) && !f.split(path.sep).includes('vendor'))
    .filter(f => INSTRUCTION_RE.test(fs.readFileSync(f, 'utf8')))
    .map(f => path.relative(bundleRoot, f));
}

/** Relative paths of the lifecycle tooling files found under any `vendor` directory of the bundle. */
function findShippedTooling(bundleRoot) {
  const shipped = new Set();
  for (const f of walk(bundleRoot)) {
    const rel = path.relative(bundleRoot, f).split(path.sep).join('/');
    for (const req of REQUIRED_TOOLING) if (rel.endsWith(`vendor/${req}`)) shipped.add(req);
  }
  return [...shipped];
}

/**
 * @returns {{name: string, instructions: string[], missing: string[], ok: boolean}}
 * ok is true when there are no lifecycle instructions or every tool they need is shipped.
 */
function checkBundle(name, bundleRoot) {
  const instructions = findLifecycleInstructions(bundleRoot);
  const shipped = new Set(findShippedTooling(bundleRoot));
  const missing = instructions.length ? REQUIRED_TOOLING.filter(r => !shipped.has(r)) : [];
  return { name, instructions, missing, ok: missing.length === 0 };
}

module.exports = { checkBundle, findLifecycleInstructions, findShippedTooling, REQUIRED_TOOLING };
