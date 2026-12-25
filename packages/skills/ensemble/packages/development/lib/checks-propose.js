'use strict';

/**
 * Propose edit checks from the detected stack (TRD-012, AC-005-2).
 *
 * Pure and read-only: `detectStack` only reads files under the project root and
 * `proposeChecks` returns entries shaped for `.ensemble/checks.json`. Nothing here
 * ever writes; saving a proposal is the user's explicit act after approval.
 */

const fs = require('fs');
const path = require('path');
const { validateChecks } = require('./checks');

function exists(root, rel) {
  return fs.existsSync(path.join(root, rel));
}

function readJson(root, rel) {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8'));
  } catch {
    return null;
  }
}

/** Detect stacks from marker files. Returns a sorted list of stack ids. */
function detectStack(root) {
  const stacks = [];
  const pkg = readJson(root, 'package.json');
  if (pkg) {
    const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
    stacks.push('node');
    if (exists(root, 'tsconfig.json') || deps.typescript) stacks.push('typescript');
    if (deps.eslint || ['eslint.config.js', 'eslint.config.mjs', '.eslintrc.json', '.eslintrc.js'].some((f) => exists(root, f))) stacks.push('eslint');
    if (deps.prettier || exists(root, '.prettierrc') || exists(root, '.prettierrc.json')) stacks.push('prettier');
  }
  if (exists(root, 'pyproject.toml') || exists(root, 'setup.py') || exists(root, 'requirements.txt')) {
    stacks.push('python');
    let text = '';
    try { text = fs.readFileSync(path.join(root, 'pyproject.toml'), 'utf8'); } catch { /* none */ }
    if (/\[tool\.ruff/.test(text) || exists(root, 'ruff.toml')) stacks.push('ruff');
  }
  if (exists(root, 'go.mod')) stacks.push('go');
  if (exists(root, 'Cargo.toml')) stacks.push('rust');
  return [...new Set(stacks)].sort();
}

const PROPOSALS = {
  eslint: { name: 'eslint', match: ['**/*.{js,jsx,mjs,cjs,ts,tsx}'], run: ['npx', 'eslint'], mode: 'check', timeoutSec: 60 },
  prettier: { name: 'prettier', match: ['**/*.{js,jsx,mjs,cjs,ts,tsx,json,css,md}'], run: ['npx', 'prettier', '--write'], mode: 'format', timeoutSec: 30 },
  ruff: { name: 'ruff', match: ['**/*.py'], run: ['ruff', 'check'], mode: 'check', timeoutSec: 30 },
  'ruff-format': { name: 'ruff-format', match: ['**/*.py'], run: ['ruff', 'format'], mode: 'format', timeoutSec: 30 },
  gofmt: { name: 'gofmt', match: ['**/*.go'], run: ['gofmt', '-w'], mode: 'format', timeoutSec: 30 },
  rustfmt: { name: 'rustfmt', match: ['**/*.rs'], run: ['rustfmt'], mode: 'format', timeoutSec: 30 },
};

/** Entries to propose for a list of stack ids. Every entry validates against the schema. */
function proposeChecks(stacks) {
  const set = new Set(stacks);
  const picked = [];
  if (set.has('eslint')) picked.push(PROPOSALS.eslint);
  if (set.has('prettier')) picked.push(PROPOSALS.prettier);
  if (set.has('ruff')) picked.push(PROPOSALS.ruff, PROPOSALS['ruff-format']);
  if (set.has('go')) picked.push(PROPOSALS.gofmt);
  if (set.has('rust')) picked.push(PROPOSALS.rustfmt);
  const entries = picked.map((e) => JSON.parse(JSON.stringify(e)));
  const v = validateChecks({ checks: entries });
  if (!v.ok) throw new Error(`internal: invalid proposal: ${v.errors.join('; ')}`);
  return entries;
}

module.exports = { detectStack, proposeChecks };
