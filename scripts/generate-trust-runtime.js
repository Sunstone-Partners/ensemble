#!/usr/bin/env node
'use strict';

/**
 * Generate the trust runtime shared by `packages/guards` and `packages/development`.
 *
 * Both packages install on their own, so neither can reach into the other, into agent-core,
 * or into node_modules. Two kinds of generated copy keep one source of truth:
 *
 *  1. `lib/trust-runtime/trust-store-io.js` in BOTH packages, compiled to CommonJS from
 *     `packages/agent-core/src/lifecycle-hooks/trust-store-io.ts` (Node builtins only, so the
 *     compiled file needs nothing outside the package).
 *  2. The guards-authored modules in `SHARED_GUARDS_LIB` (shell splitter, acceptance, trust CLI, dedupe,
 *     self-accept rule), copied byte-for-byte under a DO NOT EDIT header from
 *     `packages/guards/lib` into `packages/development/lib`. `packages/full/lib` mirrors the
 *     guards files by symlink (see FULL_LIB_MIRROR_OWNERS in scripts/validate-all.js).
 *
 * A source in `SHARED_GUARDS_LIB` that does not exist yet is skipped, so the list can name the
 * modules later tasks add; `--check` starts guarding each one the moment it is authored.
 *
 * Usage: node scripts/generate-trust-runtime.js [--check]
 */

const fs = require('fs');
const path = require('path');
const { build } = require('./generate-run-index-lib');

const ROOT = path.join(__dirname, '..');
const PACKAGES = path.join(ROOT, 'packages');
const STORE_SRC_DIR = path.join(PACKAGES, 'agent-core', 'src', 'lifecycle-hooks');
const STORE_ENTRY = 'trust-store-io.ts';
const RUNTIME_TARGETS = ['guards', 'development'];
const SHARED_GUARDS_LIB = ['shell.js', 'acceptance.js', 'trust-cli.js', 'dedupe.js', 'self-accept.js'];
const GENERATOR = 'scripts/generate-trust-runtime.js';

const storeHeader = rel =>
  `// DO NOT EDIT - generated from packages/agent-core/src/lifecycle-hooks/${rel} by ${GENERATOR} (npm run generate)\n`;
const copyHeader = file =>
  `// DO NOT EDIT - copied from packages/guards/lib/${file} by ${GENERATOR} (npm run generate)\n`;

/** @returns {Map<string,string>} repo-relative output path -> expected text */
function expected({ root = ROOT } = {}) {
  const out = new Map();
  const files = build({ srcDir: path.join(root, 'packages', 'agent-core', 'src', 'lifecycle-hooks'), entrySources: [STORE_ENTRY], headerForSource: storeHeader });
  for (const pkg of RUNTIME_TARGETS) {
    for (const [rel, text] of files) out.set(`packages/${pkg}/lib/trust-runtime/${rel}`, text);
  }
  for (const file of SHARED_GUARDS_LIB) {
    const src = path.join(root, 'packages', 'guards', 'lib', file);
    if (!fs.existsSync(src)) continue;
    const body = fs.readFileSync(src, 'utf8');
    // A hashbang is only valid on line 1, so the header goes after it.
    const nl = body.indexOf('\n') + 1;
    out.set(`packages/development/lib/${file}`, body.startsWith('#!') ? body.slice(0, nl) + copyHeader(file) + body.slice(nl) : copyHeader(file) + body);
  }
  return out;
}

function listRuntimeFiles(root, pkg) {
  const dir = path.join(root, 'packages', pkg, 'lib', 'trust-runtime');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).map(f => `packages/${pkg}/lib/trust-runtime/${f}`);
}

/** @returns {string[]} one message per problem; empty means no drift */
function check({ root = ROOT } = {}) {
  const want = expected({ root });
  const problems = [];
  for (const [rel, text] of want) {
    const file = path.join(root, rel);
    if (!fs.existsSync(file)) problems.push(`${rel}: missing - run \`npm run generate\``);
    else if (fs.readFileSync(file, 'utf8') !== text) problems.push(`${rel}: differs from its source - run \`npm run generate\` (never edit it by hand)`);
  }
  for (const pkg of RUNTIME_TARGETS) {
    for (const rel of listRuntimeFiles(root, pkg)) if (!want.has(rel)) problems.push(`${rel}: not produced by the generator - run \`npm run generate\``);
  }
  return problems;
}

function generate({ root = ROOT } = {}) {
  const want = expected({ root });
  for (const [rel, text] of want) {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  for (const pkg of RUNTIME_TARGETS) {
    for (const rel of listRuntimeFiles(root, pkg)) if (!want.has(rel)) fs.rmSync(path.join(root, rel), { force: true });
  }
  return [...want.keys()].sort();
}

if (require.main === module) {
  if (process.argv.includes('--check')) {
    const problems = check();
    if (problems.length) {
      console.error(`Trust runtime drift:\n${problems.map(p => `  ${p}`).join('\n')}`);
      process.exitCode = 1;
    } else console.log('Trust runtime copies match their sources');
  } else {
    const files = generate();
    console.log(`Generated ${files.length} trust runtime file(s)`);
  }
}

module.exports = { check, generate, expected, SHARED_GUARDS_LIB, RUNTIME_TARGETS, STORE_SRC_DIR };
