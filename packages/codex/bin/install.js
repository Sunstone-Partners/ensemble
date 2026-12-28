#!/usr/bin/env node
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const PACKAGE_ROOT = path.resolve(__dirname, '..');
const SOURCE_AGENTS = path.join(PACKAGE_ROOT, 'AGENTS.md');
const SOURCE_CODEX_DIR = path.join(PACKAGE_ROOT, '.codex');

function usage() {
  console.log('Usage: ensemble-codex-install <target-dir> [--link] [--force]\n       ensemble-codex-install --codex-hooks | --uninstall-codex-hooks   (merge into $CODEX_HOME/hooks.json)');
}

function rmIfExists(targetPath) {
  fs.rmSync(targetPath, { recursive: true, force: true });
}

function copyRecursive(source, target) {
  const stat = fs.statSync(source);
  if (stat.isDirectory()) {
    fs.mkdirSync(target, { recursive: true });
    for (const entry of fs.readdirSync(source)) {
      copyRecursive(path.join(source, entry), path.join(target, entry));
    }
    return;
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(source, target);
}

function symlinkPath(source, target) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.symlinkSync(source, target);
}

// ---- Codex hooks.json merge (TRD-006, REQ-005) -------------------------------------------------
// Codex reads only $CODEX_HOME/hooks.json. The ensemble PreToolUse entry is merged in without touching
// any other entry, is idempotent, and is removable. Absent file => created; unreadable / not an object
// with a `hooks` object => abort with the file untouched.
const HOOK_EVENT = 'PreToolUse';
const HOOK_MARKER = 'ensemble-codex-guard';
const HOOK_TARGET = path.join(PACKAGE_ROOT, 'bin', `${HOOK_MARKER}.js`);

// The hook command is run by a shell. JSON quoting is not shell quoting: inside double quotes a shell still expands
// $, a backtick and a backslash. On POSIX the path is single-quoted (a single quote inside is closed, escaped and
// reopened); on Windows the path keeps double quotes, which cmd does not expand.
function shellQuote(p) {
  return process.platform === 'win32' ? JSON.stringify(p) : `'${String(p).replace(/'/g, "'\\''")}'`;
}

class HooksFileError extends Error {}

function codexHooksPath(env = process.env) {
  const home = env.CODEX_HOME || path.join(require('os').homedir(), '.codex');
  return path.join(home, 'hooks.json');
}

function ensembleEntry() {
  return {
    matcher: 'Bash',
    hooks: [{
      type: 'command',
      command: `node ${shellQuote(HOOK_TARGET)}`,
      timeout: 30,
      statusMessage: 'Ensemble guards',
    }],
  };
}

// Exact: `node <path>/ensemble-codex-guard.js` (the path may be quoted). A command that merely mentions the name, such as
// `echo ensemble-codex-guard` or another tool's `ensemble-codex-guard-wrapper`, is not ours and is never rewritten or removed.
const MARKED_COMMAND = new RegExp(`^node\\s+['"]?(?:.*[\\\\/])?${HOOK_MARKER}\\.js['"]?$`);
const isMarked = (h) => !!h && typeof h.command === 'string' && MARKED_COMMAND.test(h.command.trim());

function isEnsembleEntry(group) {
  return !!group && Array.isArray(group.hooks) && group.hooks.some(isMarked);
}

// Removes only Ensemble's own hook entries. A group that also holds someone else's command keeps that command; a
// group left empty by the removal goes.
function stripEnsemble(groups) {
  const out = [];
  for (const g of groups) {
    if (!isEnsembleEntry(g)) { out.push(g); continue; }
    const rest = g.hooks.filter((h) => !isMarked(h));
    if (rest.length) out.push({ ...g, hooks: rest });
  }
  return out;
}

// Returns { doc, existed }. Throws HooksFileError (nothing written) for unreadable / malformed content.
function readHooksFile(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return { doc: { hooks: {} }, existed: false };
    throw new HooksFileError(`${file} is unreadable: ${err.message}`);
  }
  let doc;
  try {
    doc = JSON.parse(raw);
  } catch (err) {
    throw new HooksFileError(`${file} is not valid JSON: ${err.message}`);
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc) ||
      !doc.hooks || typeof doc.hooks !== 'object' || Array.isArray(doc.hooks)) {
    throw new HooksFileError(`${file} is not a JSON object containing a "hooks" object`);
  }
  if (doc.hooks[HOOK_EVENT] !== undefined && !Array.isArray(doc.hooks[HOOK_EVENT])) {
    throw new HooksFileError(`${file} has a non-array hooks.${HOOK_EVENT}`);
  }
  return { doc, existed: true };
}

function writeHooksFile(file, doc) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // hooks.json may be a symlink (a dotfiles repository): write through it, so the link survives and the target is updated,
  // and keep the file's mode. The temp name is random and created exclusively, so a planted file or link at a guessable
  // name cannot redirect the write.
  let target = file;
  let mode = 0o644;
  try {
    target = fs.realpathSync(file);
    mode = fs.statSync(target).mode & 0o7777;
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  const tmp = path.join(path.dirname(target), `.${path.basename(target)}.ensemble-${crypto.randomBytes(8).toString('hex')}.tmp`);
  try {
    fs.writeFileSync(tmp, `${JSON.stringify(doc, null, 2)}\n`, { flag: 'wx', mode });
    fs.chmodSync(tmp, mode);
    fs.renameSync(tmp, target);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch (_e) { /* already gone */ }
    throw err;
  }
}

function installCodexHook(file) {
  const { doc } = readHooksFile(file);
  const groups = doc.hooks[HOOK_EVENT] || [];
  const want = ensembleEntry().hooks[0].command;
  const ours = groups.filter(isEnsembleEntry);
  // Already installed at this package's current path: nothing to do.
  const wantMatcher = ensembleEntry().matcher;
  if (ours.length === 1 && ours[0].matcher === wantMatcher && ours[0].hooks.every((h) => !isMarked(h) || h.command === want)) return 'unchanged';
  // Absent, or recorded at another path (the package moved or was upgraded): drop our hooks and write the current one.
  doc.hooks[HOOK_EVENT] = [...stripEnsemble(groups), ensembleEntry()];
  writeHooksFile(file, doc);
  return ours.length ? 'updated' : 'installed';
}

function uninstallCodexHook(file) {
  if (!fs.existsSync(file)) return 'absent';
  const { doc } = readHooksFile(file);
  const groups = doc.hooks[HOOK_EVENT];
  if (!groups || !groups.some(isEnsembleEntry)) return 'unchanged';
  const kept = stripEnsemble(groups);
  if (kept.length) doc.hooks[HOOK_EVENT] = kept;
  else delete doc.hooks[HOOK_EVENT];
  writeHooksFile(file, doc);
  return 'removed';
}

function runHooks(action, env = process.env) {
  const file = codexHooksPath(env);
  try {
    const result = action === 'uninstall' ? uninstallCodexHook(file) : installCodexHook(file);
    console.log(`ensemble-codex hook ${action}: ${result} (${file})`);
    if (action !== 'uninstall' && !require('./ensemble-codex-guard').guardsAvailable()) {
      console.error('warning: the guard engine was not found (packages/guards in a checkout of this repository, or an installed @sunstone-partners/ensemble-guards). Until it is, the hook blocks only a command that mentions `git push`; every other command is permitted.');
    }
    return 0;
  } catch (err) {
    if (!(err instanceof HooksFileError)) throw err;
    console.error(`ensemble-codex hook ${action} aborted, file left untouched: ${err.message}`);
    return 1;
  }
}

function main(argv) {
  const args = argv.slice(2);
  if (args.includes('--codex-hooks') || args.includes('--uninstall-codex-hooks')) {
    process.exit(runHooks(args.includes('--uninstall-codex-hooks') ? 'uninstall' : 'install'));
  }
  if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
    usage();
    process.exit(args.length === 0 ? 1 : 0);
  }

  const targetDir = path.resolve(args[0]);
  const link = args.includes('--link');
  const force = args.includes('--force');
  const targetAgents = path.join(targetDir, 'AGENTS.md');
  const targetCodex = path.join(targetDir, '.codex');

  if (!fs.existsSync(SOURCE_AGENTS) || !fs.existsSync(SOURCE_CODEX_DIR)) {
    console.error('ensemble-codex artifacts not found next to installer.');
    process.exit(1);
  }

  if (fs.existsSync(targetAgents) || fs.existsSync(targetCodex)) {
    if (!force) {
      console.error('Target already contains AGENTS.md or .codex. Re-run with --force to replace.');
      process.exit(1);
    }
    rmIfExists(targetAgents);
    rmIfExists(targetCodex);
  }

  fs.mkdirSync(targetDir, { recursive: true });

  if (link) {
    symlinkPath(SOURCE_AGENTS, targetAgents);
    symlinkPath(SOURCE_CODEX_DIR, targetCodex);
    console.log(`Symlinked ensemble-codex into ${targetDir}`);
  } else {
    copyRecursive(SOURCE_AGENTS, targetAgents);
    copyRecursive(SOURCE_CODEX_DIR, targetCodex);
    console.log(`Installed ensemble-codex into ${targetDir}`);
  }
}

if (require.main === module) {
  main(process.argv);
}

module.exports = { installCodexHook, uninstallCodexHook, codexHooksPath, runHooks, HOOK_MARKER };
