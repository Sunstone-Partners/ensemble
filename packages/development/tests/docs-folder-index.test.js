'use strict';

/**
 * The folder adapter's index file, its `--file` argument and its folder setting (issue #703,
 * reviews of #711, #712 and #713): nothing is read or written outside the project through
 * them, and a key that names an inherited object member is an ordinary absent key.
 *
 * File links need a privilege Windows does not grant by default, so those tests are skipped
 * where a file link cannot be made; directory links are junctions and run everywhere.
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
const INDEX = 'docs/generated/.docs-index.json';

const canLinkFiles = (() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-folder-link-probe-'));
  try {
    fs.writeFileSync(path.join(dir, 'target'), '');
    fs.symlinkSync(path.join(dir, 'target'), path.join(dir, 'link'), 'file');
    return true;
  } catch {
    return false;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
})();
const linkTest = canLinkFiles ? test : test.skip;

let project;
let outside;

function script(...args) {
  const result = spawnSync(process.execPath, [SOURCE, ...args], { cwd: project, encoding: 'utf8' });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, json: result.status === 0 ? JSON.parse(result.stdout) : null };
}

function write(relative, body) {
  const file = path.join(project, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
  return file;
}

function upsert(key, file = write(`${key}.src.md`, `# ${key}\n`)) {
  return script('upsert', '--file', file, '--key', key, '--kind', 'guide', '--hash', HASH);
}

function outsideFiles() {
  return fs.readdirSync(outside, { recursive: true }).map(String).sort();
}

beforeEach(() => {
  project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'docs-folder-index-')));
  outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'docs-folder-index-outside-')));
});

afterEach(() => {
  fs.rmSync(project, { recursive: true, force: true });
  fs.rmSync(outside, { recursive: true, force: true });
});

describe('a key that names an inherited object member', () => {
  const NAMES = ['constructor', 'valueof', 'tostring', 'hasownproperty'];

  test.each(NAMES)('remove of %s in an empty project reports absent and creates nothing', (key) => {
    const result = script('remove', '--key', key);
    expect(result.status).toBe(0);
    expect(result.json).toEqual({ status: 'absent', key });
    expect(fs.existsSync(path.join(project, 'docs'))).toBe(false);
  });

  test('remove of constructor beside real documents reports absent and leaves the index alone', () => {
    expect(upsert('intro').status).toBe(0);
    const before = fs.readFileSync(path.join(project, INDEX), 'utf8');
    expect(script('remove', '--key', 'constructor').json).toEqual({ status: 'absent', key: 'constructor' });
    expect(fs.readFileSync(path.join(project, INDEX), 'utf8')).toBe(before);
  });

  test('upsert of constructor is created, listed, unchanged on a repeat, and removed', () => {
    expect(upsert('constructor').json).toMatchObject({ action: 'created', path: 'docs/generated/guide/constructor.md' });
    expect(upsert('constructor').json.action).toBe('unchanged');
    expect(script('list').json.documents.map((d) => d.key)).toEqual(['constructor']);
    expect(script('remove', '--key', 'constructor').json).toEqual({ status: 'removed', key: 'constructor' });
    expect(script('list').json).toEqual({ documents: [] });
  });

  test('an index that stores __proto__ does not disturb the other documents', () => {
    expect(upsert('intro').status).toBe(0);
    const raw = fs.readFileSync(path.join(project, INDEX), 'utf8').replace('"documents": {', '"documents": {\n    "__proto__": { "kind": "guide", "path": "guide/x.md" },');
    fs.writeFileSync(path.join(project, INDEX), raw);
    expect(script('list').json.documents.map((d) => d.key)).toEqual(['intro']);
    expect(upsert('second').status).toBe(0);
    expect(script('list').json.documents.map((d) => d.key)).toEqual(['intro', 'second']);
  });
});

describe('the index file', () => {
  linkTest('an index that links to a file outside the project is refused, and its content is not echoed', () => {
    fs.writeFileSync(path.join(outside, 'private.txt'), 'top secret words, not JSON\n');
    fs.mkdirSync(path.join(project, 'docs', 'generated'), { recursive: true });
    fs.symlinkSync(path.join(outside, 'private.txt'), path.join(project, INDEX), 'file');
    for (const result of [script('list'), upsert('intro'), script('remove', '--key', 'intro')]) {
      expect(result.status).toBe(2);
      expect(result.stderr).toContain('.docs-index.json resolves outside the project through a link');
      expect(result.stderr + result.stdout).not.toContain('top secret');
    }
    expect(fs.readFileSync(path.join(outside, 'private.txt'), 'utf8')).toBe('top secret words, not JSON\n');
  });

  linkTest('an index that links to a file inside the project is read, then replaced by a regular file', () => {
    write('elsewhere/index.json', JSON.stringify({ version: 1, documents: {} }));
    fs.mkdirSync(path.join(project, 'docs', 'generated'), { recursive: true });
    fs.symlinkSync(path.join(project, 'elsewhere', 'index.json'), path.join(project, INDEX), 'file');
    expect(upsert('intro').status).toBe(0);
    expect(fs.lstatSync(path.join(project, INDEX)).isSymbolicLink()).toBe(false);
    expect(JSON.parse(fs.readFileSync(path.join(project, 'elsewhere', 'index.json'), 'utf8')).documents).toEqual({});
  });

  test('an index that is not JSON is refused without quoting it', () => {
    write(INDEX, 'top secret words, not JSON\n');
    const result = script('list');
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('.docs-index.json is not valid JSON');
    expect(result.stderr).not.toContain('top secret');
  });

  test('the temporary file has no predictable name and none is left behind', () => {
    // The name the adapter used to write: the index path, the process id and `.tmp`.
    const source = fs.readFileSync(SOURCE, 'utf8');
    expect(source).not.toMatch(/process\.pid/);
    expect(source).toMatch(/flag: 'wx'/);
    expect(upsert('intro').status).toBe(0);
    expect(fs.readdirSync(path.join(project, 'docs', 'generated')).sort()).toEqual(['.docs-index.json', 'guide']);
  });
});

describe('the --file argument', () => {
  test('a file outside the project is refused and nothing is published', () => {
    const secret = path.join(outside, 'secret.md');
    fs.writeFileSync(secret, 'private\n');
    const result = upsert('intro', secret);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('file must be inside the project');
    expect(fs.existsSync(path.join(project, 'docs'))).toBe(false);
  });

  test('a relative path that climbs out of the project is refused', () => {
    fs.writeFileSync(path.join(outside, 'secret.md'), 'private\n');
    const result = upsert('intro', path.relative(project, path.join(outside, 'secret.md')));
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('file must be inside the project');
  });

  test('a file reached through a directory link to outside is refused', () => {
    fs.writeFileSync(path.join(outside, 'secret.md'), 'private\n');
    fs.symlinkSync(outside, path.join(project, 'drafts'), 'junction');
    const result = upsert('intro', 'drafts/secret.md');
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('file must be inside the project');
  });

  test('relative and absolute paths inside the project are published', () => {
    write('.ensemble/state/docs/intro.md', '# Intro\n');
    expect(upsert('intro', '.ensemble/state/docs/intro.md').json.action).toBe('created');
    expect(upsert('second', write('out/second.md', '# Second\n')).json.action).toBe('created');
    expect(outsideFiles()).toEqual([]);
  });
});

describe('the folder setting', () => {
  test.each(['.', './', '"."', '.git', '.git/docs', './.git', '.GIT/hooks'])('folder: %s is refused', (folder) => {
    write('.ensemble/docs.yaml', `folder: ${folder}\n`);
    const result = upsert('intro');
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('must be a folder of its own, not the project root or .git');
    expect(fs.existsSync(path.join(project, 'guide'))).toBe(false);
    expect(fs.existsSync(path.join(project, '.git'))).toBe(false);
  });

  test.each(['docs', './site/content', '.github-pages', 'git'])('folder: %s is accepted', (folder) => {
    write('.ensemble/docs.yaml', `folder: ${folder}\n`);
    expect(upsert('intro').status).toBe(0);
    expect(fs.existsSync(path.join(project, folder, 'guide', 'intro.md'))).toBe(true);
  });
});

describe('generated copies', () => {
  test.each(COPIES)('%s matches the source', (copy) => {
    expect(fs.readFileSync(copy, 'utf8')).toBe(fs.readFileSync(SOURCE, 'utf8'));
  });
});
