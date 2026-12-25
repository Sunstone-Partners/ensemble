// DO NOT EDIT - copied from packages/guards/lib/acceptance.js by scripts/generate-trust-runtime.js (npm run generate)
'use strict';
// Command acceptance (TRD-002, REQ-008): a repository-supplied command runs only after the user has
// accepted it. The acceptance is a record in the user's trust store (`~/.ensemble/trusted-hooks.json`,
// outside the repository) keyed `<project real path>::ensemble-command::<id>` and bound to a digest of
// the command text plus the repository files that define what it runs. Any change to either makes the
// stored digest stop matching, so acceptance is required again.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { splitCommands, stripPrefix } = require('./shell');
const store = require('./trust-runtime/trust-store-io');

const MAKEFILES = ['Makefile', 'makefile', 'GNUmakefile'];
const PMS = new Set(['npm', 'pnpm', 'yarn', 'bun']);
const RUN_WORDS = new Set(['run', 'run-script']);
const TEST_WORDS = new Set(['test', 't', 'tst']);
const LIFECYCLE_NAMES = new Set(['start', 'stop', 'restart']);
const MAKE_WORDS = new Set(['make', 'gmake']);
const MAX_DEPTH = 8;
// Flags that point a package manager or make at a definition file other than the root one.
const REDIRECT_FLAGS = /^(--prefix|--dir|--cwd|--workspace|--workspaces|--workspace-root|--filter|--directory|--file|--makefile|--include-dir|-C|-w|-ws|-F|-f|-r)(=|$)/;
const WALK_SKIP = new Set(['node_modules', '.git']);
const WALK_MAX_FILES = 2000;
const WALK_MAX_DEPTH = 8;

/** The id of an acceptance: `dod`, or `check:<name>`. */
function acceptanceId(kind, name) {
  if (kind === 'dod') return 'dod';
  if (kind === 'check' && typeof name === 'string' && name !== '') return `check:${name}`;
  throw new Error(`Not an acceptance id: ${kind}${name === undefined ? '' : `:${name}`}`);
}

function readText(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch { return null; }
}

function loadScripts(dir) {
  const text = readText(path.join(dir, 'package.json'));
  if (text === null) return { text: null, scripts: {} };
  try {
    const parsed = JSON.parse(text);
    const scripts = parsed && typeof parsed.scripts === 'object' && parsed.scripts ? parsed.scripts : {};
    return { text, scripts };
  } catch {
    return { text, scripts: {}, broken: true };
  }
}

// True when a quote or a trailing backslash is left open (splitCommands does not report these).
function hasOpenQuote(src) {
  let q = null;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (q === "'") { if (c === "'") q = null; continue; }
    if (c === '\\') { if (i === src.length - 1) return true; i++; continue; }
    if (q === '"') { if (c === '"') q = null; continue; }
    if (c === "'" || c === '"') q = c;
  }
  return q !== null;
}

/**
 * Collect the definition text behind `command` into `ctx.defs` (label -> text, null when absent).
 * Returns false when the command cannot be parsed, so the caller covers everything.
 */
function collect(command, ctx, depth) {
  if (depth > MAX_DEPTH) return false;
  if (hasOpenQuote(command)) return false;
  const cmds = splitCommands(command);
  if (cmds.unclosed) return false;
  for (const raw of cmds) {
    if (Array.isArray(raw.exp) && raw.exp.some(Boolean)) return false;
    const words = stripPrefix(raw);
    if (words.length === 0) continue;
    const bin = path.basename(words[0]);
    if (bin === 'cd' || bin === 'pushd') { ctx.wide = true; continue; }
    if (words.slice(1).some(w => REDIRECT_FLAGS.test(w))) ctx.wide = true;
    for (let k = 1; k < words.length; k++) {
      if ((words[k] === '-f' || words[k] === '--file' || words[k] === '--makefile') && words[k + 1]) ctx.extra.push(words[k + 1]);
      else if (/^--(file|makefile)=/.test(words[k])) ctx.extra.push(words[k].split('=').slice(1).join('='));
    }
    if (MAKE_WORDS.has(bin)) { ctx.makefiles = true; continue; }
    if (!PMS.has(bin)) continue;
    const args = words.slice(1).filter(w => !w.startsWith('-'));
    const sub = args[0];
    if (sub === undefined) { ctx.packageJson = true; continue; }
    let script;
    if (RUN_WORDS.has(sub)) script = args[1];
    else if (TEST_WORDS.has(sub)) script = 'test';
    else if (LIFECYCLE_NAMES.has(sub)) script = sub;
    else if (bin !== 'npm' && Object.prototype.hasOwnProperty.call(ctx.scripts, sub)) script = sub;
    if (script === undefined) { ctx.packageJson = true; continue; }
    for (const name of [`pre${script}`, script, `post${script}`]) {
      const label = `script:${name}`;
      if (ctx.defs.has(label)) continue;
      const body = Object.prototype.hasOwnProperty.call(ctx.scripts, name) && typeof ctx.scripts[name] === 'string' ? ctx.scripts[name] : null;
      ctx.defs.set(label, body);
      if (body !== null && !collect(body, ctx, depth + 1)) return false;
    }
  }
  return true;
}

const DEFINITION_FILE = /^(package\.json|Makefile|makefile|GNUmakefile|.*\.mk)$/;

/** Every package.json, Makefile and *.mk under `dir`, as relative path -> text, bounded and sorted. */
function walkDefinitions(dir) {
  const found = {};
  let count = 0;
  const visit = (rel, depth) => {
    let entries;
    try { entries = fs.readdirSync(path.join(dir, rel), { withFileTypes: true }); } catch { return; }
    entries.sort((x, y) => (x.name < y.name ? -1 : 1));
    for (const e of entries) {
      if (count >= WALK_MAX_FILES) return;
      const next = path.join(rel, e.name);
      if (e.isDirectory()) { if (!WALK_SKIP.has(e.name) && depth < WALK_MAX_DEPTH) visit(next, depth + 1); }
      else if (DEFINITION_FILE.test(e.name)) { count++; found[next] = readText(path.join(dir, next)); }
    }
  };
  visit('', 0);
  if (count >= WALK_MAX_FILES) found['<truncated>'] = String(count);
  return found;
}

/** Digest of the command text and the repository definitions behind it. */
function computeDigest(command, projectDir) {
  if (typeof command !== 'string') throw new Error('command must be a string');
  const dir = path.resolve(projectDir);
  const { text: pkgText, scripts, broken } = loadScripts(dir);
  const ctx = { scripts, defs: new Map(), makefiles: false, packageJson: false, wide: false, extra: [] };
  const parsed = !broken && collect(command, ctx, 0);
  // An unparseable command, or one that can run a definition from another directory or file, covers
  // every definition file in the repository: the one that will actually run cannot be named.
  const wide = !parsed || ctx.wide;
  const files = wide ? walkDefinitions(dir) : {};
  for (const extra of ctx.extra) {
    const target = path.resolve(dir, extra);
    files[`extra:${extra}`] = target.startsWith(dir + path.sep) ? readText(target) : `outside:${target}`;
  }
  if (!parsed || ctx.packageJson) files['package.json'] = pkgText;
  if (!parsed || ctx.makefiles) for (const m of MAKEFILES) files[m] = readText(path.join(dir, m));
  const defs = parsed && !ctx.packageJson && !wide ? [...ctx.defs.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)) : [];
  const material = JSON.stringify({ v: 1, command, parsed, wide, defs: wide ? [] : defs, files });
  return `sha256:${crypto.createHash('sha256').update(material).digest('hex')}`;
}

function keyFor(projectDir, id) {
  return store.commandTrustKey(fs.realpathSync(path.resolve(projectDir)), id);
}

/** Record the user's acceptance. Call only after the user has confirmed. Throws on an unusable store location. */
function accept(projectDir, id, command, options = {}) {
  store.recordKeyedTrust(keyFor(projectDir, id), computeDigest(command, projectDir), options);
}

/** True only when the stored digest equals the current one. Never throws. */
function isAccepted(projectDir, id, command, options = {}) {
  try { return store.isKeyedTrusted(keyFor(projectDir, id), computeDigest(command, projectDir), options); } catch { return false; }
}

/** Every accepted command, lifecycle-hook records excluded. */
function list(options = {}) { return store.listKeyedTrust(options); }

/** Remove one acceptance; true when a record was removed. */
function revoke(projectDir, id, options = {}) {
  let project;
  try { project = fs.realpathSync(path.resolve(projectDir)); } catch { project = path.resolve(projectDir); }
  return store.revokeKeyedTrust(store.commandTrustKey(project, id), options);
}

module.exports = { acceptanceId, computeDigest, accept, isAccepted, list, revoke };
