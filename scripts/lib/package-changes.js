'use strict';

/**
 * Which packages under packages/* have CONTENT changes against a base ref?
 *
 * Packages are discovered from the directory layout, never from a list, so a new
 * packages/<name>/ directory is covered with no edit here. Edits to a package's
 * version files (package.json, .claude-plugin/plugin.json) are not content: a
 * version bump must not count as the change that demands a version bump.
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

function git(root, args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' });
}

/** Directory names under <root>/packages, sorted. */
function listPackages(root) {
  const dir = path.join(root, 'packages');
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();
}

/**
 * Files changed between baseRef and HEAD (merge-base diff). Throws if git cannot diff. --no-renames lists both the old
 * and the new path of a moved file, so the package a file moved out of is seen as touched. core.quotePath=false keeps
 * non-ASCII paths unquoted so they still match the packages/ prefix.
 */
function changedFiles(root, baseRef) {
  return git(root, ['-c', 'core.quotePath=false', 'diff', '--name-only', '--no-renames', `${baseRef}...HEAD`]).split('\n').filter(Boolean);
}

// A package's own version files only: nested files such as packages/<name>/tests/fixtures/package.json or
// packages/<name>/my-package.json are content, so changing them still demands a version bump.
const VERSION_FILE = /^packages\/[^/]+\/(?:package\.json|\.claude-plugin\/plugin\.json)$/;

function isVersionFile(file) {
  return VERSION_FILE.test(file);
}

/** Map of package dir name -> { content: boolean } for every package any file touches. */
function touchedPackages(files) {
  const touched = new Map();
  for (const file of files) {
    const m = file.match(/^packages\/([^/]+)\//);
    if (!m) continue;
    const pkg = m[1];
    if (!touched.has(pkg)) touched.set(pkg, { content: false });
    if (!isVersionFile(file)) touched.get(pkg).content = true;
  }
  return touched;
}

/**
 * Names of packages with content changes. Pass `files` to inject a file list;
 * otherwise it is read from git (`root`, `baseRef`).
 */
function contentChangedPackages({ root, baseRef, files } = {}) {
  const list = files || changedFiles(root, baseRef);
  return [...touchedPackages(list).entries()].filter(([, v]) => v.content).map(([k]) => k);
}

module.exports = { listPackages, changedFiles, isVersionFile, touchedPackages, contentChangedPackages };
