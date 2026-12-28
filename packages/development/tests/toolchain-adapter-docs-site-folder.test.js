'use strict';

/**
 * The `docs-site` category and its shipped default adapter, `folder` (issue #703).
 *
 * The script is driven as a child process, the way the runner drives it, and the category is
 * reached through `toolchain-cli` so the adapter is proven reachable from the real entry point.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const yaml = require('js-yaml');

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const ADAPTER_DIR = path.join(REPO_ROOT, 'packages', 'development', 'skills', 'adapter-docs-site-folder');
const SCRIPT = path.join(ADAPTER_DIR, 'docs-folder.js');
const CLI = path.join(REPO_ROOT, 'packages', 'development', 'lib', 'toolchain-cli.js');
const CONTRACT = path.join(REPO_ROOT, 'packages', 'development', 'toolchain', 'categories', 'docs-site.yaml');

let project;

function node(args, extraEnv = {}) {
  const result = spawnSync(process.execPath, args, {
    cwd: project,
    encoding: 'utf8',
    env: { ...process.env, ...extraEnv }
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function script(...args) {
  const result = node([SCRIPT, ...args]);
  return { ...result, json: result.status === 0 ? JSON.parse(result.stdout) : null };
}

function cli(...args) {
  const result = node([CLI, ...args, '--json'], { ENSEMBLE_NON_INTERACTIVE: '1' });
  return JSON.parse(result.stdout);
}

function writeDocument(name, body) {
  const file = path.join(project, name);
  fs.writeFileSync(file, body);
  return file;
}

beforeEach(() => {
  project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'docs-site-folder-')));
});

afterEach(() => {
  fs.rmSync(project, { recursive: true, force: true });
});

describe('docs-site contract', () => {
  const contract = yaml.load(fs.readFileSync(CONTRACT, 'utf8'));

  test('list and upsert are the only required capabilities', () => {
    const required = Object.entries(contract.capabilities)
      .filter(([, capability]) => capability.required)
      .map(([id]) => id)
      .sort();
    expect(required).toEqual(['docs-site.list', 'docs-site.upsert']);
  });

  test('list reads and upsert writes', () => {
    expect(contract.capabilities['docs-site.list'].sideEffect).toBe(false);
    expect(contract.capabilities['docs-site.upsert'].sideEffect).toBe(true);
  });

  test('upsert takes the caller-computed content hash', () => {
    expect(contract.capabilities['docs-site.upsert'].inputs).toContain('contentHash');
  });
});

describe('folder adapter manifest', () => {
  test('passes toolchain-cli validate', () => {
    expect(cli('validate', ADAPTER_DIR)).toEqual({ ok: true, errors: [] });
  });

  test('an adapter that omits a required capability is rejected by name', () => {
    const copy = path.join(project, 'adapter-docs-site-partial');
    fs.cpSync(ADAPTER_DIR, copy, { recursive: true });
    const manifestPath = path.join(copy, 'adapter.yaml');
    const manifest = yaml.load(fs.readFileSync(manifestPath, 'utf8'));
    delete manifest.capabilities['docs-site.upsert'];
    fs.writeFileSync(manifestPath, yaml.dump(manifest));

    const result = cli('validate', copy);
    expect(result.ok).toBe(false);
    expect(result.errors.join('\n')).toContain('docs-site.upsert');
  });
});

describe('docs-folder.js', () => {
  test('an empty project lists nothing', () => {
    expect(script('list').json).toEqual({ documents: [] });
  });

  test('upsert writes the file by kind and key, then reports it unchanged', () => {
    const file = writeDocument('in.md', '# Intro\n');

    const first = script('upsert', '--file', file, '--key', 'intro', '--kind', 'how-to', '--hash', 'abc123').json;
    expect(first).toEqual({ status: 'ok', key: 'intro', action: 'created', path: 'docs/generated/how-to/intro.md' });
    expect(fs.readFileSync(path.join(project, 'docs', 'generated', 'how-to', 'intro.md'), 'utf8')).toBe('# Intro\n');

    const second = script('upsert', '--file', file, '--key', 'intro', '--kind', 'how-to', '--hash', 'abc123').json;
    expect(second.action).toBe('unchanged');
  });

  test('list returns the content hash exactly as it was given', () => {
    const file = writeDocument('in.md', '# Intro\n');
    script('upsert', '--file', file, '--key', 'intro', '--kind', 'how-to', '--hash', 'abc123');

    const [entry] = script('list').json.documents;
    expect(entry).toMatchObject({
      key: 'intro',
      kind: 'how-to',
      contentHash: 'abc123',
      path: 'docs/generated/how-to/intro.md'
    });
  });

  test('a new hash or new content is an update', () => {
    const file = writeDocument('in.md', '# Intro\n');
    script('upsert', '--file', file, '--key', 'intro', '--kind', 'how-to', '--hash', 'abc123');

    expect(script('upsert', '--file', file, '--key', 'intro', '--kind', 'how-to', '--hash', 'def456').json.action).toBe('updated');
    expect(script('list').json.documents[0].contentHash).toBe('def456');

    fs.writeFileSync(file, '# Intro, revised\n');
    expect(script('upsert', '--file', file, '--key', 'intro', '--kind', 'how-to', '--hash', 'def456').json.action).toBe('updated');
  });

  test('a document edited by hand loses its hash, so it is published again', () => {
    const file = writeDocument('in.md', '# Intro\n');
    script('upsert', '--file', file, '--key', 'intro', '--kind', 'how-to', '--hash', 'abc123');
    fs.appendFileSync(path.join(project, 'docs', 'generated', 'how-to', 'intro.md'), 'edited\n');

    expect(script('list').json.documents[0].contentHash).toBe('');
    expect(script('upsert', '--file', file, '--key', 'intro', '--kind', 'how-to', '--hash', 'abc123').json.action).toBe('updated');
    expect(script('list').json.documents[0].contentHash).toBe('abc123');
  });

  test('a document whose file was deleted is not listed', () => {
    const file = writeDocument('in.md', '# Intro\n');
    script('upsert', '--file', file, '--key', 'intro', '--kind', 'how-to', '--hash', 'abc123');
    fs.rmSync(path.join(project, 'docs', 'generated', 'how-to', 'intro.md'));

    expect(script('list').json.documents).toEqual([]);
  });

  test('changing a document\'s kind moves its file', () => {
    const file = writeDocument('in.md', '# Intro\n');
    script('upsert', '--file', file, '--key', 'intro', '--kind', 'how-to', '--hash', 'abc123');
    script('upsert', '--file', file, '--key', 'intro', '--kind', 'feature', '--hash', 'abc123');

    expect(fs.existsSync(path.join(project, 'docs', 'generated', 'how-to', 'intro.md'))).toBe(false);
    expect(script('list').json.documents.map((doc) => doc.path)).toEqual(['docs/generated/feature/intro.md']);
  });

  test('remove deletes the file and the entry, and is harmless when repeated', () => {
    const file = writeDocument('in.md', '# Intro\n');
    script('upsert', '--file', file, '--key', 'intro', '--kind', 'how-to', '--hash', 'abc123');

    expect(script('remove', '--key', 'intro').json).toEqual({ status: 'removed', key: 'intro' });
    expect(script('list').json.documents).toEqual([]);
    expect(script('remove', '--key', 'intro').json).toEqual({ status: 'absent', key: 'intro' });
  });

  test.each([
    ['a parent segment', '../escape'],
    ['a forward slash', 'a/b'],
    ['a backslash', 'a\\b'],
    ['an absolute path', path.join(os.tmpdir(), 'escape')],
    ['an uppercase letter', 'Intro']
  ])('a key with %s is refused and nothing is written', (_label, key) => {
    const file = writeDocument('in.md', '# Intro\n');
    const result = script('upsert', '--file', file, '--key', key, '--kind', 'how-to', '--hash', 'abc123');

    expect(result.status).toBe(2);
    expect(result.stderr).toContain('key');
    expect(fs.existsSync(path.join(project, 'docs'))).toBe(false);
  });

  test('a kind with a path separator is refused', () => {
    const file = writeDocument('in.md', '# Intro\n');
    const result = script('upsert', '--file', file, '--key', 'intro', '--kind', '../how-to', '--hash', 'abc123');

    expect(result.status).toBe(2);
    expect(fs.existsSync(path.join(project, 'docs'))).toBe(false);
  });

  test('a hash that is not lowercase hexadecimal is refused', () => {
    const file = writeDocument('in.md', '# Intro\n');
    expect(script('upsert', '--file', file, '--key', 'intro', '--kind', 'how-to', '--hash', 'not-hex').status).toBe(2);
  });

  test('the folder comes from .ensemble/docs.yaml', () => {
    fs.mkdirSync(path.join(project, '.ensemble'));
    fs.writeFileSync(path.join(project, '.ensemble', 'docs.yaml'), 'folder: "site/content"\n');
    const file = writeDocument('in.md', '# Intro\n');

    const result = script('upsert', '--file', file, '--key', 'intro', '--kind', 'how-to', '--hash', 'abc123').json;
    expect(result.path).toBe('site/content/how-to/intro.md');
    expect(fs.existsSync(path.join(project, 'site', 'content', 'how-to', 'intro.md'))).toBe(true);
  });

  test.each(['../outside', '/abs', 'C:\\abs'])('a configured folder of %s is refused', (folder) => {
    fs.mkdirSync(path.join(project, '.ensemble'));
    fs.writeFileSync(path.join(project, '.ensemble', 'docs.yaml'), `folder: ${folder}\n`);

    const result = script('list');
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('folder');
  });

  test('an index entry pointing outside the folder is ignored', () => {
    const outside = writeDocument('secret.txt', 'secret\n');
    fs.mkdirSync(path.join(project, 'docs', 'generated'), { recursive: true });
    fs.writeFileSync(
      path.join(project, 'docs', 'generated', '.docs-index.json'),
      JSON.stringify({ version: 1, documents: { intro: { kind: 'how-to', path: '../../secret.txt', contentHash: 'abc', fileSha: 'x' } } })
    );

    expect(script('list').json.documents).toEqual([]);
    script('remove', '--key', 'intro');
    expect(fs.existsSync(outside)).toBe(true);
  });
});

describe('docs-folder.js: index keys, symbolic links and unsafe folders (br-8oh7b)', () => {
  const upsertArgs = (key, extra = []) => {
    const file = writeDocument('doc.md', '# a\n');
    return ['upsert', '--file', file, '--key', key, '--kind', 'guide', '--hash', 'aa', ...extra];
  };

  test.each(['constructor'])('the key %s is an ordinary key: absent, then created, then removed', (key) => {
    expect(script('remove', '--key', key).json).toEqual({ status: 'absent', key });
    expect(script(...upsertArgs(key)).json.action).toBe('created');
    expect(script(...upsertArgs(key)).json.action).toBe('unchanged');
    expect(script('remove', '--key', key).json).toEqual({ status: 'removed', key });
  });

  test('a symlinked folder that leaves the project is refused, and nothing is written outside', () => {
    const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'docs-site-outside-')));
    try {
      fs.mkdirSync(path.join(project, 'docs'), { recursive: true });
      fs.symlinkSync(outside, path.join(project, 'docs', 'generated'));
      const r = script(...upsertArgs('alpha'));
      expect(r.status).toBe(2);
      expect(r.stderr).toMatch(/resolves outside/);
      expect(fs.readdirSync(outside)).toEqual([]);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  test('a symlinked kind directory is refused for upsert and for remove, and the file outside survives', () => {
    const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'docs-site-outside-')));
    try {
      expect(script(...upsertArgs('alpha')).status).toBe(0);
      fs.writeFileSync(path.join(outside, 'alpha.md'), 'precious');
      fs.rmSync(path.join(project, 'docs', 'generated', 'guide'), { recursive: true });
      fs.symlinkSync(outside, path.join(project, 'docs', 'generated', 'guide'));
      const up = script(...upsertArgs('beta'));
      expect(up.status).toBe(2);
      expect(up.stderr).toMatch(/resolves outside/);
      expect(fs.existsSync(path.join(outside, 'beta.md'))).toBe(false);
      const rm = script('remove', '--key', 'alpha');
      expect(rm.status).toBe(2);
      expect(fs.readFileSync(path.join(outside, 'alpha.md'), 'utf8')).toBe('precious');
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  test('a document that is a dangling symlink is not written through', () => {
    const outsideFile = path.join(fs.realpathSync(os.tmpdir()), `docs-site-dangling-${process.pid}.md`);
    fs.mkdirSync(path.join(project, 'docs', 'generated', 'guide'), { recursive: true });
    fs.symlinkSync(outsideFile, path.join(project, 'docs', 'generated', 'guide', 'alpha.md'));
    try {
      expect(script(...upsertArgs('alpha')).status).toBe(2);
      expect(fs.existsSync(outsideFile)).toBe(false);
    } finally {
      fs.rmSync(outsideFile, { force: true });
    }
  });

  describe('list refuses a symbolic link instead of skipping it', () => {
    let outside;
    beforeEach(() => { outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'docs-site-outside-'))); });
    afterEach(() => { fs.rmSync(outside, { recursive: true, force: true }); });
    const kindDir = () => path.join(project, 'docs', 'generated', 'guide');

    test('a symlinked document (to a file outside the folder) is refused, not silently left out', () => {
      expect(script(...upsertArgs('alpha')).status).toBe(0);
      expect(script('list').json.documents.map((d) => d.key)).toEqual(['alpha']);
      fs.writeFileSync(path.join(outside, 'secret.md'), 'outside');
      fs.rmSync(path.join(kindDir(), 'alpha.md'));
      fs.symlinkSync(path.join(outside, 'secret.md'), path.join(kindDir(), 'alpha.md'));
      const r = script('list');
      expect(r.status).toBe(2);
      expect(r.stderr).toMatch(/document 'guide\/alpha\.md' resolves outside/);
    });

    test('a symlinked document that points at another file inside the folder is refused too', () => {
      expect(script(...upsertArgs('alpha')).status).toBe(0);
      expect(script(...upsertArgs('beta')).status).toBe(0);
      fs.rmSync(path.join(kindDir(), 'alpha.md'));
      fs.symlinkSync(path.join(kindDir(), 'beta.md'), path.join(kindDir(), 'alpha.md'));
      expect(script('list').status).toBe(2);
    });

    describe('a kind directory that links to a sibling inside the folder', () => {
      // assertInside passes (the target is inside the folder and the final path is a regular file); only a check on each
      // directory on the way refuses it.
      const linkKindToSibling = () => {
        expect(script(...upsertArgs('alpha')).status).toBe(0);
        const sibling = path.join(project, 'docs', 'generated', 'sibling');
        fs.renameSync(kindDir(), sibling);
        fs.symlinkSync(sibling, kindDir());
        return sibling;
      };

      test('list refuses it', () => {
        linkKindToSibling();
        const r = script('list');
        expect(r.status).toBe(2);
        expect(r.stderr).toMatch(/reached through a symbolic link \('guide'\)/);
      });

      test('remove refuses it and the document survives', () => {
        const sibling = linkKindToSibling();
        const r = script('remove', '--key', 'alpha');
        expect(r.status).toBe(2);
        expect(r.stderr).toMatch(/reached through a symbolic link/);
        expect(fs.existsSync(path.join(sibling, 'alpha.md'))).toBe(true);
      });

      test('upsert refuses it and writes nothing through it', () => {
        const sibling = linkKindToSibling();
        const r = script(...upsertArgs('beta'));
        expect(r.status).toBe(2);
        expect(r.stderr).toMatch(/resolves outside the project through a link/); // the kind folder is itself a link, which assertInside already names
        expect(fs.existsSync(path.join(sibling, 'beta.md'))).toBe(false);
      });
    });

    test('a symlinked kind directory is refused', () => {
      expect(script(...upsertArgs('alpha')).status).toBe(0);
      fs.writeFileSync(path.join(outside, 'alpha.md'), 'outside');
      fs.rmSync(kindDir(), { recursive: true });
      fs.symlinkSync(outside, kindDir());
      const r = script('list');
      expect(r.status).toBe(2);
      expect(r.stderr).toMatch(/resolves outside/);
    });

    test('a symlink at the index path is refused for list, upsert and remove, and nothing is written through it', () => {
      expect(script(...upsertArgs('alpha')).status).toBe(0);
      const index = path.join(project, 'docs', 'generated', '.docs-index.json');
      const real = fs.readFileSync(index, 'utf8');
      const target = path.join(outside, 'index.json');
      fs.writeFileSync(target, real);
      fs.rmSync(index);
      fs.symlinkSync(target, index);
      for (const args of [['list'], upsertArgs('beta'), ['remove', '--key', 'alpha']]) {
        const r = script(...args);
        expect(r.status).toBe(2);
        expect(r.stderr).toMatch(/\.docs-index\.json resolves outside/);
      }
      expect(fs.readFileSync(target, 'utf8')).toBe(real);
    });

    test('a document that is simply missing is still left out of the listing', () => {
      expect(script(...upsertArgs('alpha')).status).toBe(0);
      fs.rmSync(path.join(kindDir(), 'alpha.md'));
      expect(script('list').json.documents).toEqual([]);
    });
  });

  test.each(['.', './', '.git', '.git/docs', '.GIT', './.git/x'])('the configured folder %s is refused', (folder) => {
    fs.mkdirSync(path.join(project, '.ensemble'), { recursive: true });
    fs.writeFileSync(path.join(project, '.ensemble', 'docs.yaml'), `folder: ${folder}\n`);
    const r = script('list');
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/must be a folder of its own/);
  });

  test('a folder that merely starts with a dot or contains git is still allowed', () => {
    fs.mkdirSync(path.join(project, '.ensemble'), { recursive: true });
    fs.writeFileSync(path.join(project, '.ensemble', 'docs.yaml'), 'folder: .docs/gitbook\n');
    expect(script(...upsertArgs('alpha')).json.path).toBe('.docs/gitbook/guide/alpha.md');
  });
});

describe('generated copies of the adapter', () => {
  // The Pi and Codex packages ship generated copies of docs-folder.js; a copy that was not regenerated keeps old defects
  // (the symlink escape, the constructor key) for the users of that runtime, and the tests above only run the source.
  const source = fs.readFileSync(SCRIPT, 'utf8');
  test.each([
    ['pi', path.join('packages', 'pi', 'skills', 'adapter-docs-site-folder', 'docs-folder.js')],
    ['codex', path.join('packages', 'codex', '.codex', 'skills', 'adapter-docs-site-folder', 'docs-folder.js')]
  ])('the %s copy is byte-identical to the source (regenerate the generated copies)', (_runtime, relative) => {
    expect(fs.readFileSync(path.join(REPO_ROOT, relative), 'utf8')).toBe(source);
  });
});

describe('through toolchain-cli', () => {
  test('docs-site resolves to the shipped default', () => {
    expect(cli('resolve').data['docs-site']).toEqual({ adapter: 'folder', source: 'default' });
  });

  test('a document published with upsert is returned by list', () => {
    const file = writeDocument('in.md', '# Intro\n');
    const preflight = cli('preflight', '--require', 'docs-site.upsert', '--require', 'docs-site.list');
    expect(preflight.ok).toBe(true);

    const published = cli(
      'run', 'docs-site.upsert', '--run-id', preflight.runId,
      '--arg', 'project=any', '--arg', `file=${file}`, '--arg', 'key=intro', '--arg', 'kind=how-to',
      '--arg', 'contentHash=abc123'
    );
    expect(published).toMatchObject({ ok: true, adapter: 'folder', data: { status: 'ok', key: 'intro', action: 'created' } });

    const listed = cli('run', 'docs-site.list', '--run-id', preflight.runId);
    expect(listed.data.documents).toEqual([
      expect.objectContaining({ key: 'intro', kind: 'how-to', contentHash: 'abc123' })
    ]);
  });

  test('upsert is refused without a preflight', () => {
    const file = writeDocument('in.md', '# Intro\n');
    const result = cli(
      'run', 'docs-site.upsert',
      '--arg', 'project=any', '--arg', `file=${file}`, '--arg', 'key=intro', '--arg', 'kind=how-to',
      '--arg', 'contentHash=abc123'
    );
    expect(result).toMatchObject({ ok: false, error: { code: 'PREFLIGHT_REQUIRED' } });
    expect(fs.existsSync(path.join(project, 'docs'))).toBe(false);
  });
});
