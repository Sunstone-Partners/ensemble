#!/usr/bin/env node
'use strict';

/**
 * The binary behind the `docs-http` example adapter. The toolchain runner executes argv
 * templates and cannot make an HTTP request, so an adapter for a site with an HTTP API ships
 * a small script like this one and names it in its allowlist.
 *
 *   docs-api.js ping
 *   docs-api.js list <project>
 *   docs-api.js upsert <project> <key> <kind> <contentHash> <file>
 *
 * It prints one JSON object on stdout for `parse.map` to read. A failure is a message on
 * stderr and a non-zero exit; the runner reports it as the adapter's error.
 *
 * The API here is an assumed one: `GET {base}/projects/{project}/pages` returns
 * `[{slug, hash}]`, and `PUT {base}/projects/{project}/pages/{slug}` takes
 * `{kind, hash, markdown}` and answers 201 for a new page or 200 for a replaced one, with
 * `{url}`. Change the paths and field names to your site's; nothing else needs to change.
 */

const fs = require('fs');

const base = (process.env.DOCS_API_URL || '').replace(/\/+$/, '');
const token = process.env.DOCS_API_TOKEN || '';

async function call(method, path, body) {
  if (!base) throw new Error('DOCS_API_URL is not set');
  const response = await fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  if (!response.ok) {
    // Pass the site's own message on: a rule the site enforces is reported, not re-implemented.
    throw new Error(`${method} ${path} answered ${response.status}: ${(await response.text()).slice(0, 500)}`);
  }
  return { status: response.status, json: await response.json() };
}

async function main([command, project, key, kind, contentHash, file]) {
  const pages = `/projects/${encodeURIComponent(project || '')}/pages`;

  if (command === 'ping') {
    await call('GET', '/health');
    return { status: 'ok' };
  }
  if (command === 'list' && project) {
    const { json } = await call('GET', pages);
    // The hash is returned exactly as it was stored. A site that cannot store one returns
    // an empty string, and every document is then published again on each run.
    return { documents: json.map((page) => ({ key: page.slug, contentHash: page.hash || '' })) };
  }
  if (command === 'upsert' && file) {
    const markdown = fs.readFileSync(file, 'utf8');
    const { status, json } = await call('PUT', `${pages}/${encodeURIComponent(key)}`, { kind, hash: contentHash, markdown });
    return { status: 'ok', key, action: status === 201 ? 'created' : 'updated', url: json.url || '' };
  }
  throw new Error('usage: docs-api.js ping | list <project> | upsert <project> <key> <kind> <contentHash> <file>');
}

main(process.argv.slice(2)).then(
  (result) => process.stdout.write(JSON.stringify(result)),
  (error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
);
