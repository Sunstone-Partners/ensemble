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
 * Nothing is read, written or deleted outside the project: a folder, kind folder, document, index file or
 * `--file` that leads out of it, directly or through a link, is refused, and an index entry that leads out
 * of it is ignored. The project root itself and `.git` are not accepted as the folder.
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
  if (typeof relative !== 'string' || relative === '') return false;
  if (path.isAbsolute(relative) || /^[a-zA-Z]:/.test(relative)) return false;
  return !relative.split(/[\\/]/).includes('..');
}

/**
 * Whether `target` is still inside `root` once links are followed. A path that does not exist yet is judged
 * by its nearest existing parent, and a link whose destination is missing is outside.
 */
function resolvesInside(root, target) {
  let probe = target;
  let real;
  for (;;) {
    try {
      real = fs.realpathSync(probe);
      break;
    } catch (err) {
      if (err.code !== 'ENOENT' || fs.lstatSync(probe, { throwIfNoEntry: false })) return false;
      const parent = path.dirname(probe);
      if (parent === probe) return false;
      probe = parent;
    }
  }
  const relative = path.relative(fs.realpathSync(root), real);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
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
    throw new Refusal(`${what} '${toPosix(path.relative(root, target) || '.')}' resolves outside the project through a link`);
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

/** The value of a one-line YAML scalar: quotes removed, and a trailing `# comment` dropped. */
function scalarValue(raw) {
  const quoted = /^(['"])(.*?)\1[ \t]*(?:#.*)?$/.exec(raw);
  if (quoted) return quoted[2];
  return raw.replace(/(?:^|[ \t]+)#.*$/, '').trim();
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
  const value = scalarValue(match[1]);
  if (value === '') return DEFAULT_FOLDER;
  if (!isContained(value)) {
    throw new Refusal(`.ensemble/docs.yaml: folder '${value}' must be a relative path inside the project`);
  }
  const segments = path.normalize(value).split(path.sep).filter((segment) => segment !== '' && segment !== '.');
  if (segments.length === 0 || segments[0].toLowerCase() === '.git') {
    throw new Refusal(`.ensemble/docs.yaml: folder '${value}' must be a folder of its own, not the project root or .git`);
  }
  return value;
}

/**
 * The index, keyed by document key. It has no prototype, so a key such as `constructor` is absent
 * unless it was stored.
 */
function readIndex(folderDir, projectRoot) {
  const file = path.join(folderDir, INDEX_NAME);
  const index = Object.create(null);
  if (!fs.lstatSync(file, { throwIfNoEntry: false })) return index;
  if (!resolvesInside(projectRoot, file)) {
    throw new Refusal(`${INDEX_NAME} resolves outside the project through a link`);
  }
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    throw new Refusal(`${INDEX_NAME} is unreadable (${err.code || 'read error'})`);
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    // The parser's message quotes the content, so it is not passed on.
    throw new Refusal(`${INDEX_NAME} is not valid JSON`);
  }
  const documents = parsed && parsed.documents;
  if (documents && typeof documents === 'object' && !Array.isArray(documents)) {
    for (const key of Object.keys(documents)) index[key] = documents[key];
  }
  return index;
}

function writeIndex(folderDir, documents) {
  const sorted = Object.create(null);
  for (const key of Object.keys(documents).sort()) sorted[key] = documents[key];
  const target = path.join(folderDir, INDEX_NAME);
  // An unpredictable name, created exclusively: an existing file or link at it is never written through.
  const temporary = `${target}.${crypto.randomBytes(8).toString('hex')}.tmp`;
  fs.mkdirSync(folderDir, { recursive: true });
  fs.writeFileSync(temporary, `${JSON.stringify({ version: 1, documents: sorted }, null, 2)}\n`, { flag: 'wx' });
  // The rename replaces a link at the index path; it does not follow it.
  fs.renameSync(temporary, target);
}

function requireName(label, value) {
  if (typeof value !== 'string' || !NAME_PATTERN.test(value)) {
    throw new Refusal(`${label} '${value}' must be lowercase letters, digits and hyphens`);
  }
  return value;
}

function list(folderDir, _args, projectRoot) {
  const index = readIndex(folderDir, projectRoot);
  const documents = [];
  for (const key of Object.keys(index).sort()) {
    const entry = index[key];
    if (!entry || !isContained(entry.path)) continue;
    // A document reached through a symbolic link is refused, not skipped: the link is refused first, so a
    // kind directory that links outside the project is reported rather than silently left out.
    assertDocument(folderDir, path.join(folderDir, entry.path));
    if (!resolvesInside(projectRoot, path.join(folderDir, entry.path))) continue;
    let bytes;
    try {
      bytes = fs.readFileSync(path.join(folderDir, entry.path));
    } catch {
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

function upsert(folderDir, args, projectRoot) {
  const key = requireName('key', args.key);
  const kind = requireName('kind', args.kind);
  if (typeof args.hash !== 'string' || !HASH_PATTERN.test(args.hash)) {
    throw new Refusal('hash must be 1 to 128 lowercase hexadecimal characters');
  }
  if (typeof args.file !== 'string' || args.file === '') throw new Refusal('file is required');
  const source = path.resolve(projectRoot, args.file);
  if (!resolvesInside(projectRoot, source)) throw new Refusal('file must be inside the project');
  let bytes;
  try {
    bytes = fs.readFileSync(source);
  } catch (err) {
    throw new Refusal(`file cannot be read: ${err.message}`);
  }

  const index = readIndex(folderDir, projectRoot);
  const previous = index[key];
  const relative = `${kind}/${key}.md`;
  const fileSha = sha256(bytes);
  const target = path.join(folderDir, kind, `${key}.md`);
  assertInside(folderDir, path.dirname(target), 'kind folder');
  assertNoLinkBelow(folderDir, path.dirname(target), 'kind folder');
  assertDocument(folderDir, target);
  if (!resolvesInside(projectRoot, target)) {
    throw new Refusal(`'${relative}' resolves outside the project through a link`);
  }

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
    if (previous && previous.path !== relative) removeFile(folderDir, previous.path, projectRoot);
    index[key] = { kind, path: relative, contentHash: args.hash, fileSha, updatedAt: new Date().toISOString() };
    writeIndex(folderDir, index);
  }
  return { status: 'ok', key, action, path: relative };
}

/** Delete a recorded file, unless its path leaves the folder or resolves outside the project. */
function removeFile(folderDir, relative, projectRoot) {
  if (!isContained(relative)) return;
  const target = path.join(folderDir, relative);
  assertDocument(folderDir, target);
  if (!resolvesInside(projectRoot, target)) return;
  fs.rmSync(target, { force: true });
}

function remove(folderDir, args, projectRoot) {
  const key = requireName('key', args.key);
  const index = readIndex(folderDir, projectRoot);
  const entry = index[key];
  if (!entry) return { status: 'absent', key };
  removeFile(folderDir, entry.path, projectRoot);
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
  if (!resolvesInside(projectRoot, folderDir)) {
    throw new Refusal(`folder '${folder}' resolves outside the project through a link`);
  }
  const result = commands[command](folderDir, parseArgs(rest), projectRoot);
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
