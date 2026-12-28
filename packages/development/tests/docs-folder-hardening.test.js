'use strict';

/**
 * Hardening of the shipped `docs-site` folder adapter (issue #703, review of #705): a malformed index
 * entry, a comment on the `folder:` line, and links that lead out of the project.
 *
 * Directory links are made as junctions, which Windows allows without elevation and other platforms
 * treat as ordinary symbolic links.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const SOURCE = path.join(REPO_ROOT, 'packages', 'development', 'skills', 'adapter-docs-site-folder', 'docs-folder.js');
const COPIES = [
  path.join(REPO_ROOT, 'packages', 'pi', 'skills', 'adapter-docs-site-folder', 'docs-folder.js'),
  path.join(REPO_ROOT, 'packages', 'codex', '.codex', 'skills', 'adapter-docs-site-folder', 'docs-folder.js')
];
const HASH = 'abc123';

let project;
let outside;

function script(...args) {
  const result = spawnSync(process.execPath, [SOURCE, ...args], { cwd: project, encoding: 'utf8' });
  return { status: result.status, stderr: result.stderr, json: result.status === 0 ? JSON.parse(result.stdout) : null };
}

function write(relative, body) {
  const file = path.join(project, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
  return file;
}

function upsert(key, kind = 'guide') {
  return script('upsert', '--file', write(`${key}.src.md`, `# ${key}\n`), '--key', key, '--kind', kind, '--hash', HASH);
}

function readIndex(folder) {
  return JSON.parse(fs.readFileSync(path.join(project, folder, '.docs-index.json'), 'utf8'));
}

function writeIndex(folder, documents) {
  write(path.join(folder, '.docs-index.json'), JSON.stringify({ version: 1, documents }));
}

function link(target, relative) {
  const at = path.join(project, relative);
  fs.mkdirSync(path.dirname(at), { recursive: true });
  fs.symlinkSync(target, at, 'junction');
}

function outsideFiles() {
  return fs.readdirSync(outside, { recursive: true }).map(String).sort();
}

beforeEach(() => {
  project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'docs-folder-hardening-')));
  outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'docs-folder-outside-')));
});

afterEach(() => {
  fs.rmSync(project, { recursive: true, force: true });
  fs.rmSync(outside, { recursive: true, force: true });
});

describe('an index entry whose path is not a string', () => {
  const BROKEN = [42, null, ['guide/a.md'], { to: 'guide/a.md' }, true];

  function breakEntry(pathValue) {
    expect(upsert('good').status).toBe(0);
    const index = readIndex('docs/generated');
    index.documents.broken = { kind: 'guide', path: pathValue, contentHash: HASH, fileSha: 'x', updatedAt: 'x' };
    writeIndex('docs/generated', index.documents);
  }

  test.each(BROKEN)('list skips it and still returns the others (%p)', (pathValue) => {
    breakEntry(pathValue);
    const listed = script('list');
    expect(listed.status).toBe(0);
    expect(listed.json.documents.map((d) => d.key)).toEqual(['good']);
  });

  test.each(BROKEN)('upsert replaces it (%p)', (pathValue) => {
    breakEntry(pathValue);
    const result = upsert('broken');
    expect(result.status).toBe(0);
    expect(result.json).toMatchObject({ action: 'updated', path: 'docs/generated/guide/broken.md' });
    expect(script('list').json.documents.map((d) => d.key)).toEqual(['broken', 'good']);
  });

  test.each(BROKEN)('remove drops it and leaves the others alone (%p)', (pathValue) => {
    breakEntry(pathValue);
    expect(script('remove', '--key', 'broken').json).toEqual({ status: 'removed', key: 'broken' });
    expect(Object.keys(readIndex('docs/generated').documents)).toEqual(['good']);
    expect(fs.existsSync(path.join(project, 'docs/generated/guide/good.md'))).toBe(true);
  });
});

describe('the folder line of .ensemble/docs.yaml', () => {
  test.each([
    ['folder: site-docs # where the site reads from', 'site-docs'],
    ['folder: site-docs\t# tab before the comment', 'site-docs'],
    ['folder: "site-docs" # quoted', 'site-docs'],
    ["folder: 'site-docs'   # single quoted", 'site-docs'],
    ['folder: "site #1" # a hash inside quotes is kept', 'site #1'],
    ['folder: site#1', 'site#1'],
    ['folder: site-docs', 'site-docs'],
    ['folder: # nothing set yet', 'docs/generated'],
    ['folder: ""', 'docs/generated']
  ])('%s', (line, folder) => {
    write('.ensemble/docs.yaml', `project: demo\n${line}\naudiences: [developer]\n`);
    const result = upsert('intro');
    expect(result.status).toBe(0);
    expect(result.json.path).toBe(`${folder}/guide/intro.md`);
    expect(fs.existsSync(path.join(project, folder, 'guide', 'intro.md'))).toBe(true);
  });

  test('a folder outside the project is still refused when a comment follows it', () => {
    write('.ensemble/docs.yaml', 'folder: ../elsewhere # nope\n');
    const result = script('list');
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("folder '../elsewhere' must be a relative path inside the project");
  });
});

describe('links that lead out of the project', () => {
  test('a folder that is a link to outside is refused by every command, and nothing is written there', () => {
    link(outside, 'docs/generated');
    for (const result of [script('list'), upsert('intro'), script('remove', '--key', 'intro')]) {
      expect(result.status).toBe(2);
      expect(result.stderr).toContain('resolves outside the project through a link');
    }
    expect(outsideFiles()).toEqual([]);
  });

  test('a parent of the folder that is a link to outside is refused', () => {
    link(outside, 'docs');
    expect(upsert('intro').status).toBe(2);
    expect(outsideFiles()).toEqual([]);
  });

  test('a kind folder that is a link to outside is refused, and other kinds still publish', () => {
    link(outside, 'docs/generated/guide');
    const refused = upsert('intro', 'guide');
    expect(refused.status).toBe(2);
    expect(refused.stderr).toContain("'guide/intro.md' resolves outside the project through a link");
    expect(outsideFiles()).toEqual([]);
    expect(upsert('intro', 'reference').status).toBe(0);
  });

  test('an indexed document reached through a link to outside is not listed and not deleted', () => {
    fs.writeFileSync(path.join(outside, 'secret.md'), 'keep me\n');
    link(outside, 'docs/generated/guide');
    writeIndex('docs/generated', {
      secret: { kind: 'guide', path: 'guide/secret.md', contentHash: HASH, fileSha: 'x', updatedAt: 'x' }
    });
    expect(script('list').json).toEqual({ documents: [] });
    expect(script('remove', '--key', 'secret').json).toEqual({ status: 'removed', key: 'secret' });
    expect(fs.readFileSync(path.join(outside, 'secret.md'), 'utf8')).toBe('keep me\n');
    expect(readIndex('docs/generated').documents).toEqual({});
  });

  test('moving a document to a new kind does not delete its old file through a link to outside', () => {
    fs.writeFileSync(path.join(outside, 'intro.md'), 'keep me\n');
    link(outside, 'docs/generated/guide');
    writeIndex('docs/generated', {
      intro: { kind: 'guide', path: 'guide/intro.md', contentHash: HASH, fileSha: 'x', updatedAt: 'x' }
    });
    expect(upsert('intro', 'reference').json).toMatchObject({ action: 'updated', path: 'docs/generated/reference/intro.md' });
    expect(fs.readFileSync(path.join(outside, 'intro.md'), 'utf8')).toBe('keep me\n');
  });

  test('a folder that is a link to somewhere else inside the project works', () => {
    fs.mkdirSync(path.join(project, 'site', 'content'), { recursive: true });
    link(path.join(project, 'site', 'content'), 'docs/generated');
    expect(upsert('intro').status).toBe(0);
    expect(fs.existsSync(path.join(project, 'site', 'content', 'guide', 'intro.md'))).toBe(true);
    expect(script('list').json.documents.map((d) => d.key)).toEqual(['intro']);
  });
});

describe('generated copies', () => {
  test.each(COPIES)('%s matches the source', (copy) => {
    expect(fs.readFileSync(copy, 'utf8')).toBe(fs.readFileSync(SOURCE, 'utf8'));
  });
});
