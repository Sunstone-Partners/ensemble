'use strict';

/**
 * The `docs-site` section of the adapter authoring guide and its worked example (issue #703,
 * PRD-2026-367d7694 REQ-021). The example is validated and then run against a local HTTP
 * server, so the guide cannot point at an adapter that does not work.
 */

const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const yaml = require('js-yaml');

const ROOT = path.resolve(__dirname, '..', '..');
const GUIDE = path.join(ROOT, 'docs', 'guides', 'adapter-authoring.md');
const EXAMPLE = path.join(ROOT, 'docs', 'guides', 'examples', 'adapter-docs-site-http');
const SCRIPT = path.join(EXAMPLE, 'docs-api.js');
const CLI = path.join(ROOT, 'packages', 'development', 'lib', 'toolchain-cli.js');

function section() {
  const guide = fs.readFileSync(GUIDE, 'utf8');
  const start = guide.indexOf('\n## Documentation targets (`docs-site`)');
  expect(start).toBeGreaterThan(-1);
  const next = guide.indexOf('\n## ', start + 1);
  return guide.slice(start, next === -1 ? undefined : next);
}

/** Run the example script without blocking the event loop the test server runs on. */
function run(args, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], { env: { PATH: process.env.PATH, ...env } });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

describe('adapter authoring guide: docs-site', () => {
  test.each([
    ['the document file', '### The document file'],
    ['the content hash', '### The content hash'],
    ['variant support', '### Variants'],
    ['wrapping an HTTP API', '### Wrapping an HTTP API']
  ])('covers %s', (_topic, heading) => {
    expect(section()).toContain(heading);
  });

  test('every relative link in the section resolves', () => {
    const links = [...section().matchAll(/\]\(([^)#]+)(?:#[^)]*)?\)/g)].map((match) => match[1]).filter((link) => !/^https?:/.test(link));
    expect(links.length).toBeGreaterThan(0);
    for (const link of links) {
      expect(fs.existsSync(path.join(path.dirname(GUIDE), link))).toBe(true);
    }
  });

  test('the manifest excerpt in the guide matches the example', () => {
    const manifest = yaml.load(fs.readFileSync(path.join(EXAMPLE, 'adapter.yaml'), 'utf8'));
    const excerpt = yaml.load(section().match(/```yaml\n([\s\S]*?)```/)[1]);
    expect(excerpt.allowlist).toEqual(manifest.allowlist);
    expect(excerpt.env).toEqual(manifest.env);
    expect(excerpt.capabilities['docs-site.upsert']).toEqual(manifest.capabilities['docs-site.upsert']);
  });
});

describe('the worked example adapter', () => {
  test('passes toolchain-cli validate', () => {
    const result = spawnSync(process.execPath, [CLI, 'validate', EXAMPLE], { encoding: 'utf8' });
    expect(result.stdout.trim()).toBe('ok');
    expect(result.status).toBe(0);
  });

  describe('against a site', () => {
    let server;
    let env;
    let pages;
    let requests;
    let workDir;

    beforeEach(async () => {
      pages = new Map();
      requests = [];
      workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-http-example-'));
      server = http.createServer((request, response) => {
        let body = '';
        request.on('data', (chunk) => { body += chunk; });
        request.on('end', () => {
          requests.push({ method: request.method, url: request.url, authorization: request.headers.authorization });
          const reply = (status, value) => {
            response.writeHead(status, { 'content-type': 'application/json' });
            response.end(JSON.stringify(value));
          };
          const page = request.url.match(/^\/projects\/demo\/pages\/(.+)$/);
          if (request.method === 'GET' && request.url === '/health') return reply(200, {});
          if (request.method === 'GET' && request.url === '/projects/demo/pages') {
            return reply(200, [...pages].map(([slug, stored]) => ({ slug, hash: stored.hash })));
          }
          if (request.method === 'PUT' && page) {
            const slug = decodeURIComponent(page[1]);
            if (slug.length > 24) return reply(422, { message: 'slug is too long' });
            const existed = pages.has(slug);
            pages.set(slug, JSON.parse(body));
            return reply(existed ? 200 : 201, { url: `https://docs.example/demo/${slug}` });
          }
          return reply(404, {});
        });
      });
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      env = { DOCS_API_URL: `http://127.0.0.1:${server.address().port}/`, DOCS_API_TOKEN: 'example-token' };
    });

    afterEach(async () => {
      await new Promise((resolve) => server.close(resolve));
      fs.rmSync(workDir, { recursive: true, force: true });
    });

    function documentFile(text = '---\nkey: intro\n---\n# Intro\n') {
      const file = path.join(workDir, 'intro.md');
      fs.writeFileSync(file, text);
      return file;
    }

    test('ping succeeds when the site answers', async () => {
      const result = await run(['ping'], env);
      expect(result.status).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({ status: 'ok' });
    });

    test('upsert creates a page, sends the token, and the hash comes back from list unchanged', async () => {
      const created = await run(['upsert', 'demo', 'intro', 'how-to', 'abc123', documentFile()], env);
      expect(JSON.parse(created.stdout)).toEqual({ status: 'ok', key: 'intro', action: 'created', url: 'https://docs.example/demo/intro' });
      expect(pages.get('intro')).toEqual({ kind: 'how-to', hash: 'abc123', markdown: '---\nkey: intro\n---\n# Intro\n' });
      expect(requests[0].authorization).toBe('Bearer example-token');

      const listed = await run(['list', 'demo'], env);
      expect(JSON.parse(listed.stdout)).toEqual({ documents: [{ key: 'intro', contentHash: 'abc123' }] });
    });

    test('upsert of an existing key reports updated', async () => {
      await run(['upsert', 'demo', 'intro', 'how-to', 'abc123', documentFile()], env);
      const updated = await run(['upsert', 'demo', 'intro', 'how-to', 'def456', documentFile('# Intro, revised\n')], env);
      expect(JSON.parse(updated.stdout).action).toBe('updated');
      expect(pages.get('intro').hash).toBe('def456');
    });

    test('a page stored without a hash is listed with an empty one', async () => {
      pages.set('hand-written', { markdown: '# By hand\n' });
      const listed = await run(['list', 'demo'], env);
      expect(JSON.parse(listed.stdout)).toEqual({ documents: [{ key: 'hand-written', contentHash: '' }] });
    });

    test('the site\'s own refusal is passed on and the exit is non-zero', async () => {
      const result = await run(['upsert', 'demo', 'a-slug-much-longer-than-the-site-allows', 'how-to', 'abc123', documentFile()], env);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('422');
      expect(result.stderr).toContain('slug is too long');
      expect(result.stdout).toBe('');
    });

    test('fails clearly when the address is not set', async () => {
      const result = await run(['list', 'demo'], {});
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('DOCS_API_URL is not set');
    });
  });
});
