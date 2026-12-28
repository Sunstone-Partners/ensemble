#!/usr/bin/env node
'use strict';

/**
 * The shipped default `docs-site` adapter: documents are Markdown files in a folder of the project.
 *
 *   node docs-folder.js list
 *   node docs-folder.js upsert --file <path> --key <key> --kind <kind> --hash <contentHash>
 *   node docs-folder.js remove --key <key>
 *
 * The project is the working directory. The folder is `docs/generated`, or the top-level `folder:` value of
 * `.ensemble/docs.yaml`. A document is written to `<folder>/<kind>/<key>.md`, and `<folder>/.docs-index.json`
 * records each key's kind, path, `contentHash` and the SHA-256 of the bytes written.
 *
 * The content hash is the caller's and is never computed here. `list` returns it as recorded, or empty when
 * the file no longer has the bytes that were written, so a document edited by hand is published again.
 *
 * Every command prints one JSON object. A refused argument exits 2 with the reason on stderr.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const DEFAULT_FOLDER = 'docs/generated';
const INDEX_NAME = '.docs-index.json';
const NAME_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
const HASH_PATTERN = /^[a-f0-9]{1,128}$/;

class Refusal extends Error {}

function toPosix(p) {
  return p.split(path.sep).join('/');
}

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

/** A path that stays inside the project: relative, with no `..` segment. */
function isContained(relative) {
  if (!relative || path.isAbsolute(relative) || /^[a-zA-Z]:/.test(relative)) return false;
  return !relative.split(/[\\/]/).includes('..');
}

/** The real path of `p`, or of its deepest existing ancestor with the missing remainder appended. */
function realOrAncestor(p) {
  let current = path.resolve(p);
  const rest = [];
  for (;;) {
    try {
      return path.join(fs.realpathSync(current), ...rest.reverse());
    } catch {
      const up = path.dirname(current);
      if (up === current) return path.resolve(p);
      rest.push(path.basename(current));
      current = up;
    }
  }
}

function isWithin(root, target) {
  const relative = path.relative(root, target);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

/**
 * Refuses a path that leaves `root` once symbolic links are followed, or that is itself a symbolic link
 * (a dangling one would be written through). The lexical check in isContained cannot see either.
 */
function assertInside(root, target, what) {
  let link = false;
  try {
    link = fs.lstatSync(target).isSymbolicLink();
  } catch { /* absent: the real-path check below covers its ancestors */ }
  if (link || !isWithin(realOrAncestor(root), realOrAncestor(target))) {
    throw new Refusal(`${what} '${toPosix(path.relative(root, target) || '.')}' resolves outside ${toPosix(path.basename(root))} (a symbolic link?)`);
  }
}

/**
 * Refuses a document reached through a symbolic link anywhere below the folder: assertInside sees only the final path
 * (and real-path containment), so a kind directory that links to a sibling inside the folder would be followed.
 */
function assertNoLinkBelow(root, target, what) {
  const parts = path.relative(root, target).split(path.sep).filter(Boolean);
  let current = root;
  for (const part of parts) {
    current = path.join(current, part);
    let link = false;
    try {
      link = fs.lstatSync(current).isSymbolicLink();
    } catch { /* absent: nothing below it can be a link */ break; }
    if (link) {
      throw new Refusal(`${what} '${toPosix(path.relative(root, target))}' is reached through a symbolic link ('${toPosix(path.relative(root, current))}')`);
    }
  }
}

/** The document a path names must stay inside the folder and cross no symbolic link on the way. */
function assertDocument(folderDir, target) {
  assertInside(folderDir, target, 'document');
  assertNoLinkBelow(folderDir, target, 'document');
}

/** The top-level `folder:` scalar of `.ensemble/docs.yaml`, read without a YAML parser. */
function configuredFolder(projectRoot) {
  let text;
  try {
    text = fs.readFileSync(path.join(projectRoot, '.ensemble', 'docs.yaml'), 'utf8');
  } catch {
    return DEFAULT_FOLDER;
  }
  const match = /^folder:[ \t]*(.+?)[ \t]*$/m.exec(text);
  if (!match) return DEFAULT_FOLDER;
  const value = match[1].replace(/^(['"])(.*)\1$/, '$2');
  if (!isContained(value)) {
    throw new Refusal(`.ensemble/docs.yaml: folder '${value}' must be a relative path inside the project`);
  }
  const first = path.posix.normalize(toPosix(value)).split('/')[0];
  if (first === '.' || first.toLowerCase() === '.git') {
    throw new Refusal(`.ensemble/docs.yaml: folder '${value}' must be a folder of its own, not the project root or .git`);
  }
  return value;
}

function readIndex(folderDir) {
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(path.join(folderDir, INDEX_NAME), 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return Object.create(null);
    throw new Refusal(`${INDEX_NAME} is unreadable: ${err.message}`);
  }
  const documents = parsed && parsed.documents;
  // No prototype: a key such as `constructor` must not find Object.prototype's member, only an entry of the index.
  const index = Object.create(null);
  if (documents && typeof documents === 'object' && !Array.isArray(documents)) {
    for (const key of Object.keys(documents)) index[key] = documents[key];
  }
  return index;
}

function writeIndex(folderDir, documents) {
  const sorted = Object.create(null);
  for (const key of Object.keys(documents).sort()) sorted[key] = documents[key];
  const target = path.join(folderDir, INDEX_NAME);
  const temporary = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify({ version: 1, documents: sorted }, null, 2)}\n`);
  fs.renameSync(temporary, target);
}

function requireName(label, value) {
  if (typeof value !== 'string' || !NAME_PATTERN.test(value)) {
    throw new Refusal(`${label} '${value}' must be lowercase letters, digits and hyphens`);
  }
  return value;
}

function list(folderDir) {
  const index = readIndex(folderDir);
  const documents = [];
  for (const key of Object.keys(index).sort()) {
    const entry = index[key];
    if (!entry || !isContained(entry.path)) continue;
    let bytes;
    try {
      assertDocument(folderDir, path.join(folderDir, entry.path));
      bytes = fs.readFileSync(path.join(folderDir, entry.path));
    } catch (err) {
      // A document that is a symbolic link, or sits behind one that leaves the folder, is refused (exit 2), as for upsert
      // and remove; only a document that cannot be read (deleted, unreadable) is left out of the listing.
      if (err instanceof Refusal) throw err;
      continue;
    }
    documents.push({
      key,
      kind: entry.kind,
      contentHash: sha256(bytes) === entry.fileSha ? entry.contentHash : '',
      updatedAt: entry.updatedAt,
      path: entry.path
    });
  }
  return { documents };
}

function upsert(folderDir, args) {
  const key = requireName('key', args.key);
  const kind = requireName('kind', args.kind);
  if (typeof args.hash !== 'string' || !HASH_PATTERN.test(args.hash)) {
    throw new Refusal('hash must be 1 to 128 lowercase hexadecimal characters');
  }
  if (typeof args.file !== 'string' || args.file === '') throw new Refusal('file is required');
  let bytes;
  try {
    bytes = fs.readFileSync(args.file);
  } catch (err) {
    throw new Refusal(`file cannot be read: ${err.message}`);
  }

  const index = readIndex(folderDir);
  const previous = index[key];
  const relative = `${kind}/${key}.md`;
  const fileSha = sha256(bytes);
  const target = path.join(folderDir, kind, `${key}.md`);
  assertInside(folderDir, path.dirname(target), 'kind folder');
  assertNoLinkBelow(folderDir, path.dirname(target), 'kind folder');
  assertDocument(folderDir, target);

  let action = previous ? 'updated' : 'created';
  if (previous && previous.path === relative && previous.fileSha === fileSha && previous.contentHash === args.hash) {
    let onDisk;
    try {
      onDisk = sha256(fs.readFileSync(target));
    } catch {
      onDisk = null;
    }
    if (onDisk === fileSha) action = 'unchanged';
  }

  if (action !== 'unchanged') {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, bytes);
    if (previous && previous.path !== relative && isContained(previous.path)) {
      assertDocument(folderDir, path.join(folderDir, previous.path));
      fs.rmSync(path.join(folderDir, previous.path), { force: true });
    }
    index[key] = { kind, path: relative, contentHash: args.hash, fileSha, updatedAt: new Date().toISOString() };
    writeIndex(folderDir, index);
  }
  return { status: 'ok', key, action, path: relative };
}

function remove(folderDir, args) {
  const key = requireName('key', args.key);
  const index = readIndex(folderDir);
  const entry = index[key];
  if (!entry) return { status: 'absent', key };
  if (isContained(entry.path)) {
    assertDocument(folderDir, path.join(folderDir, entry.path));
    fs.rmSync(path.join(folderDir, entry.path), { force: true });
  }
  delete index[key];
  writeIndex(folderDir, index);
  return { status: 'removed', key };
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i];
    if (!/^--[a-z]+$/.test(flag) || i + 1 >= argv.length) throw new Refusal(`unexpected argument '${flag}'`);
    args[flag.slice(2)] = argv[i + 1];
  }
  return args;
}

function run(argv, projectRoot) {
  const [command, ...rest] = argv;
  const commands = { list, upsert, remove };
  if (!Object.prototype.hasOwnProperty.call(commands, command)) {
    throw new Refusal(`unknown command '${command}' (expected list, upsert or remove)`);
  }
  const folder = configuredFolder(projectRoot);
  const folderDir = path.join(projectRoot, folder);
  assertInside(projectRoot, folderDir, 'folder');
  assertInside(folderDir, path.join(folderDir, INDEX_NAME), 'index');
  const result = commands[command](folderDir, parseArgs(rest));
  if (result.path) result.path = toPosix(path.join(folder, result.path));
  if (result.documents) {
    for (const doc of result.documents) doc.path = toPosix(path.join(folder, doc.path));
  }
  return result;
}

function main() {
  try {
    process.stdout.write(`${JSON.stringify(run(process.argv.slice(2), process.cwd()))}\n`);
  } catch (err) {
    if (!(err instanceof Refusal)) throw err;
    process.stderr.write(`docs-site folder adapter: ${err.message}\n`);
    process.exitCode = 2;
  }
}

module.exports = { run, Refusal, DEFAULT_FOLDER, INDEX_NAME };

if (require.main === module) main();
