#!/usr/bin/env node
'use strict';

/**
 * Stand-in for a minimal documentation target: one JSON file of pages, addressed by key.
 *
 *   minimal-target.js list                  -> {"documents":[{"key":"…","contentHash":""}]}
 *   minimal-target.js upsert <key> <file>   -> {"status":"ok","key":"…"}
 *
 * It keeps no hash, kind, project or audience. It has one rule of its own, which the document
 * model does not have: a key is at most 24 characters. Exit 2 is a refusal.
 */

const fs = require('fs');
const path = require('path');

const STORE = path.join(process.cwd(), 'minimal-site', 'pages.json');
const MAX_KEY_LENGTH = 24;

function readPages() {
  return fs.existsSync(STORE) ? JSON.parse(fs.readFileSync(STORE, 'utf8')) : {};
}

function refuse(message) {
  process.stderr.write(`${message}\n`);
  process.exit(2);
}

const [command, key, file] = process.argv.slice(2);

if (command === 'list') {
  const documents = Object.keys(readPages()).sort().map(k => ({ key: k, contentHash: '' }));
  process.stdout.write(JSON.stringify({ documents }));
} else if (command === 'upsert') {
  if (!key || !file) {
    refuse('usage: minimal-target.js upsert <key> <file>');
  }
  if (key.length > MAX_KEY_LENGTH) {
    refuse(`this site does not accept a key longer than ${MAX_KEY_LENGTH} characters: ${key}`);
  }
  const pages = readPages();
  pages[key] = fs.readFileSync(file, 'utf8');
  fs.mkdirSync(path.dirname(STORE), { recursive: true });
  fs.writeFileSync(STORE, JSON.stringify(pages, null, 2));
  process.stdout.write(JSON.stringify({ status: 'ok', key }));
} else {
  refuse('usage: minimal-target.js list | upsert <key> <file>');
}
