'use strict';

/**
 * PR #814 review: `ask-clarifications` must hand the toolchain the same trust flag toolchain-cli does. A tree other than the one
 * the command runs in (an explicit --project-root, or a document living in another checkout) supplies config and state, never
 * adapter code, so a PRD from an untrusted checkout cannot pick the adapter that receives its marker text.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const seen = [];
jest.mock('../lib/toolchain-cli', () => ({
  // `ok:false` stops the run right after the first gate call, which is where the ctx is observable
  preflight: jest.fn(async (ctx) => { seen.push({ ...ctx }); return { ok: false, error: { code: 'STOP', message: 'observed' } }; }),
  run: jest.fn(async () => ({ ok: false }))
}));

const { askClarifications } = require('../lib/interaction-cli');

const MD = '# PRD\n\n[NEEDS CLARIFICATION: which database?]\n';
let root;

function checkout(name) {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: dir });
  const doc = path.join(dir, 'PRD.md');
  fs.writeFileSync(doc, MD);
  return { dir: fs.realpathSync(dir), doc };
}

beforeEach(() => {
  seen.length = 0;
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ask-untrusted-'));
  process.env.HOME = path.join(root, 'home');
});
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

test('a document in the checkout the command runs in is a trusted root', async () => {
  const { dir, doc } = checkout('here');
  const cwd = process.cwd();
  process.chdir(dir);
  try { await askClarifications(doc, { ctx: { env: { ...process.env, OPENRIG_SESSION_NAME: 'a@b' } } }); } finally { process.chdir(cwd); }
  expect(seen).toHaveLength(1);
  expect(seen[0].untrustedProjectRoot).toBe(false);
});

test('a document in ANOTHER checkout is an untrusted root: no project-relative adapters', async () => {
  const here = checkout('here');
  const other = checkout('other');
  const cwd = process.cwd();
  process.chdir(here.dir);
  try { await askClarifications(other.doc, { ctx: { env: { ...process.env, OPENRIG_SESSION_NAME: 'a@b' } } }); } finally { process.chdir(cwd); }
  expect(seen).toHaveLength(1);
  expect(fs.realpathSync(seen[0].projectRoot)).toBe(other.dir);
  expect(seen[0].untrustedProjectRoot).toBe(true);
});

test('an explicit --project-root is untrusted even when it is the working tree, as in toolchain-cli', async () => {
  const here = checkout('here');
  const cwd = process.cwd();
  process.chdir(here.dir);
  try { await askClarifications(here.doc, { ctx: { projectRoot: here.dir, env: { ...process.env, OPENRIG_SESSION_NAME: 'a@b' } }, explicitRoot: true }); } finally { process.chdir(cwd); }
  expect(seen[0].untrustedProjectRoot).toBe(true);
});
