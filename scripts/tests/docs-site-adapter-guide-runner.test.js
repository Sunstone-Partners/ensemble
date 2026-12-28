'use strict';

/**
 * The worked `docs-site` example of the adapter authoring guide, run the way a project runs it
 * (issue #703, review of #714): installed as a project-local adapter and driven through
 * `toolchain-cli`, so the manifest's argument templates, allowlist, environment pass-through
 * and output mapping are exercised against what the script really prints.
 */

const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const EXAMPLE = path.join(ROOT, 'docs', 'guides', 'examples', 'adapter-docs-site-http');
const CLI = path.join(ROOT, 'packages', 'development', 'lib', 'toolchain-cli.js');
const DOCUMENT = '---\nkey: intro\n---\n# Intro\n';

jest.setTimeout(120000);

let project;
let userConfigHome;
let server;
let pages;
let requests;
let env;

/** Run `toolchain-cli` without blocking the event loop the test server runs on. */
function cli(...args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args, '--json'], {
      cwd: project,
      env: { ...process.env, XDG_CONFIG_HOME: userConfigHome, ENSEMBLE_NON_INTERACTIVE: '1', ...env }
    });
    let stdout = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.on('close', () => resolve(JSON.parse(stdout)));
  });
}

function upsert(runId, key, hash) {
  return cli(
    'run', 'docs-site.upsert', '--run-id', runId,
    '--arg', 'project=demo', '--arg', 'file=intro.md', '--arg', `key=${key}`, '--arg', 'kind=how-to', '--arg', `contentHash=${hash}`
  );
}

beforeEach(async () => {
  project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'docs-http-runner-')));
  userConfigHome = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'docs-http-runner-user-')));
  fs.cpSync(EXAMPLE, path.join(project, '.ensemble', 'adapters', 'docs-http'), { recursive: true });
  fs.writeFileSync(path.join(project, '.ensemble', 'toolchain.yaml'), 'docs-site: docs-http\n');
  fs.writeFileSync(path.join(project, 'intro.md'), DOCUMENT);
  fs.mkdirSync(path.join(userConfigHome, 'ensemble'));
  fs.writeFileSync(path.join(userConfigHome, 'ensemble', 'toolchain.yaml'), 'trustedRepoAdapters:\n  - docs-http\n');

  pages = new Map();
  requests = [];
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
  fs.rmSync(project, { recursive: true, force: true });
  fs.rmSync(userConfigHome, { recursive: true, force: true });
});

describe('the worked example adapter, through toolchain-cli', () => {
  test('the project resolves docs-site to it', async () => {
    expect((await cli('resolve')).data['docs-site']).toEqual({ adapter: 'docs-http', source: 'project' });
  });

  test('preflight runs its health checks against the site', async () => {
    const preflight = await cli('preflight', '--require', 'docs-site.list', '--require', 'docs-site.upsert');
    expect(preflight.ok).toBe(true);
    expect(requests.map((request) => request.url)).toContain('/health');
  });

  test('upsert then list: every argument reaches the site and every mapped field comes back', async () => {
    const { runId } = await cli('preflight', '--require', 'docs-site.list', '--require', 'docs-site.upsert');

    const created = await upsert(runId, 'intro', 'abc123');
    expect(created).toMatchObject({
      ok: true,
      adapter: 'docs-http',
      data: { status: 'ok', key: 'intro', action: 'created', url: 'https://docs.example/demo/intro' }
    });
    expect(pages.get('intro')).toEqual({ kind: 'how-to', hash: 'abc123', markdown: DOCUMENT });
    expect(requests.find((request) => request.method === 'PUT').authorization).toBe('Bearer example-token');

    expect((await upsert(runId, 'intro', 'def456')).data.action).toBe('updated');

    const listed = await cli('run', 'docs-site.list', '--run-id', runId, '--arg', 'project=demo');
    expect(listed).toMatchObject({ ok: true, data: { documents: [{ key: 'intro', contentHash: 'def456' }] } });
  });

  test('preflight fails, and nothing is published, when the site does not answer', async () => {
    await new Promise((resolve) => server.close(resolve));
    const preflight = await cli('preflight', '--require', 'docs-site.upsert');
    expect(preflight.ok).toBe(false);
    expect(JSON.stringify(preflight)).toContain('site-reachable');
    server = http.createServer().listen(0);
    expect(pages.size).toBe(0);
  });
});
