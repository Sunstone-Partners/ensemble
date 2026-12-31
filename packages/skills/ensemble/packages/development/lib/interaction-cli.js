#!/usr/bin/env node
'use strict';

/**
 * interaction-cli.js -- announce a planning command's unresolved `[NEEDS CLARIFICATION]` markers
 * through the `interaction` category (OPR.99.0.1 slices 2 and 3).
 *
 * A planning command (create-prd, refine-prd, create-trd, refine-trd) finishes with open questions
 * written into the document as markers. That signal reaches only a person reading the document.
 * `ask-clarifications <doc>` gives the same markers a second audience: one needs-you row per marker,
 * posted through the selected `interaction` adapter.
 *
 * Subcommands:
 *   ask-clarifications <doc-path> [--run-id <id>] [--project-root <dir>] [--command <name>]
 *
 * What it will not do (the contract in `toolchain/categories/interaction.yaml`):
 *   - never edit the document or remove, resolve or reword a marker;
 *   - never wait for an answer;
 *   - never go around the side-effect gate: it runs `preflight` and `run` from `toolchain-cli`, so a
 *     missing preflight, an unconfirmed adapter or a missing `OPENRIG_SESSION_NAME` stop the post.
 *
 * With no `interaction` adapter selected, or no destination, it posts nothing and says so; the
 * command's halt on the marker is unchanged. It exits 0 in every case that is not a bad argument,
 * because a transport that is absent or unreachable must not turn a planning command into a failure.
 *
 * Destination: `owner@external` (the owner's decision), or the session id in `ENSEMBLE_INTERACTION_DESTINATION`.
 *
 * Contract: prints one JSON object on stdout. Diagnostics go to stderr.
 */

const crypto = require('crypto');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { findOpenClarifications } = require('./trd-checks');
const { preflight, run } = require('./toolchain-cli');
const { isValidRunId, invalidRunIdMessage } = require('./toolchain/run-id');

const DESTINATION_ENV = 'ENSEMBLE_INTERACTION_DESTINATION';
// The owner decided (OPR.99.0.1) that an open question goes to the owner. The env var overrides it.
const DEFAULT_DESTINATION = 'owner@external';
const OPEN_STATES = 'pending,in-progress,blocked';
const SUMMARY_LIMIT = 140;
// How many open rows `interaction.list-open` asks for. It must cover every open row in every rig:
// the rows this command creates are addressed to `owner@external` (or a session in another rig), and
// `rig queue list` by default shows only the current rig's active rows, capped at 100. If the answer
// comes back at the cap it may be cut short, so the command posts nothing rather than guess.
const LIST_LIMIT = 1000;

/**
 * The project root a document belongs to: an explicit `projectRoot`, else the git top level of the
 * document's own directory, else null. The marker id hashes the path relative to a root, and the
 * absolute path when there is none, so the same document gets the same id whichever directory the
 * command is run from, inside or outside a git checkout.
 */
function projectRootOf(docPath, explicit) {
  if (explicit) return path.resolve(explicit);
  try {
    const top = execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd: path.dirname(path.resolve(docPath)),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim();
    if (top) return top;
  } catch (error) {
    // not a git checkout: fall through
  }
  return null;
}

/** A stable id for one marker: the project-relative document path and the question it asks. */
/** True when `root` is the tree the command was started in (the git top level of the working directory, or the directory itself) and was not named by the caller. */
function isWorkingTree(root, explicit) {
  if (explicit) return false;
  const real = (p) => { try { return fs.realpathSync(p); } catch (error) { return path.resolve(p); } };
  return real(root) === real(projectRootOf(path.join(process.cwd(), '_'), null) || process.cwd());
}

function markerId(docPath, clarification, projectRoot) {
  // Both sides are real paths: `git rev-parse --show-toplevel` returns one, and path.resolve does not follow symlinks, so the
  // same document named through a symlinked directory (macOS /tmp and /var, a symlinked checkout) would get another id.
  const real = (p) => { try { return fs.realpathSync(p); } catch (error) { return p; } };
  const rootRaw = projectRootOf(docPath, projectRoot);
  const root = rootRaw ? real(rootRaw) : null;
  const absolute = real(path.resolve(docPath));
  const where = root ? path.relative(root, absolute) : absolute;
  const basis = `${where.split(path.sep).join('/')}\n${clarification.question || clarification.text}`;
  return crypto.createHash('sha256').update(basis).digest('hex').slice(0, 12);
}

function oneLine(text) {
  return String(text).replace(/\s+/g, ' ').trim();
}

function summaryFor(docPath, clarification) {
  const question = oneLine(clarification.question || clarification.text);
  const head = `Clarification needed in ${path.basename(docPath)}: `;
  const room = Math.max(20, SUMMARY_LIMIT - head.length);
  return head + (question.length > room ? `${question.slice(0, room - 1)}…` : question);
}

function bodyFor(docPath, clarification) {
  return [
    `A planning command finished with an open question in ${docPath}.`,
    '',
    `Line ${clarification.line}:`,
    '',
    `    ${oneLine(clarification.text)}`,
    '',
    'The marker is still in the document and stays there. Answering this row does not resolve it:',
    'resolve it by editing the document (or re-running the refine command with your answer).',
    ''
  ].join('\n');
}

/** Where the body files go: under ~/.omp, never the system temp directory. */
function bodyDir(env) {
  const home = (env && env.HOME) || os.homedir();
  return path.join(home, '.omp', 'ensemble-interaction');
}

/**
 * One lock per document: a directory (`mkdir` is atomic), holding an `owner` file with this run's random token.
 *
 * Creating the lock needs no helper (`mkdir` either wins or fails). Every OTHER change to an existing lock (the holder's `renew()`
 * and `release()`, and a waiter's takeover of a stale one) happens inside a second short-lived mutex directory, `<lock>.m`, and
 * re-checks what it is about to change while holding it:
 *   - `renew()` refreshes the directory's mtime only if the owner file still holds this run's token;
 *   - `release()` removes the lock only if the owner file still holds this run's token;
 *   - a takeover removes the lock only if it is STILL stale and STILL has the token the waiter saw.
 * Because all three are serialized by the mutex and each re-validates under it, a takeover can neither remove a lock a fresh holder
 * just created (that holder's `mkdir` cannot succeed while the stale directory exists, and only these serialized steps remove it),
 * nor can a run that lost its lock refresh or delete the new holder's. The mutex is held for microseconds; one older than 10 s was
 * left by a process that died inside it and is cleared.
 * A holder calls `renew()` before each post, so a long document keeps its lock alive (each post is bounded by the adapter timeout,
 * far below LOCK_STALE_MS). A run that cannot get the lock within LOCK_WAIT_MS posts nothing and says so, since posting without it
 * could duplicate rows. ENSEMBLE_ASK_LOCK_WAIT_MS and ENSEMBLE_ASK_LOCK_STALE_MS override the two limits (the tests use them).
 */
const LOCK_STALE_MS = 5 * 60 * 1000;
const LOCK_WAIT_MS = 30 * 1000;
const MUTEX_STALE_MS = 10 * 1000;

function lockLimit(env, name, fallback) {
  const n = Number.parseInt(String((env && env[name]) || process.env[name] || ''), 10);
  return Number.isInteger(n) && n >= 0 ? n : fallback;
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Run `fn` while holding the mutex directory `mutexDir`; returns fn's value, or throws when the mutex stays busy for 5 s. */
function withMutex(mutexDir, fn) {
  const deadline = Date.now() + 5000;
  for (;;) {
    try {
      fs.mkdirSync(mutexDir, { mode: 0o700 });
      break;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      try {
        if (Date.now() - fs.statSync(mutexDir).mtimeMs > MUTEX_STALE_MS) { fs.rmdirSync(mutexDir); continue; }
      } catch (inner) { continue; }
      if (Date.now() > deadline) throw new Error(`lock mutex ${mutexDir} stayed busy`);
      sleepSync(5);
    }
  }
  try { return fn(); } finally { try { fs.rmdirSync(mutexDir); } catch (error) { /* already cleared as stale */ } }
}

async function acquireDocLock(env, docPath) {
  let real = path.resolve(docPath);
  try { real = fs.realpathSync(real); } catch (error) { /* keep the resolved path */ }
  const dir = path.join(path.dirname(bodyDir(env)), 'ensemble-interaction-locks'); // beside the body dir, never inside it
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const lockDir = path.join(dir, crypto.createHash('sha256').update(real).digest('hex').slice(0, 16));
  const mutexDir = `${lockDir}.m`;
  const ownerFile = path.join(lockDir, 'owner');
  const token = crypto.randomBytes(8).toString('hex');
  const staleMs = lockLimit(env, 'ENSEMBLE_ASK_LOCK_STALE_MS', LOCK_STALE_MS);
  const deadline = Date.now() + lockLimit(env, 'ENSEMBLE_ASK_LOCK_WAIT_MS', LOCK_WAIT_MS);
  const ownerOf = () => { try { return fs.readFileSync(ownerFile, 'utf8'); } catch (error) { return null; } };
  for (;;) {
    try {
      fs.mkdirSync(lockDir, { mode: 0o700 });
      fs.writeFileSync(ownerFile, token, { mode: 0o600 });
      return {
        ok: true,
        renew: () => withMutex(mutexDir, () => {
          if (ownerOf() !== token) return false;
          const now = new Date();
          fs.utimesSync(lockDir, now, now);
          return true;
        }),
        release: () => withMutex(mutexDir, () => { if (ownerOf() === token) fs.rmSync(lockDir, { recursive: true, force: true }); })
      };
    } catch (error) {
      if (error.code !== 'EEXIST') return { ok: false, error: { code: 'LOCK_FAILED', message: String(error.message) } };
    }
    try {
      if (Date.now() - fs.statSync(lockDir).mtimeMs > staleMs) {
        const seen = ownerOf();
        withMutex(mutexDir, () => {
          // Re-check under the mutex: it must still be the same stale lock, not a fresh one made since the stat above.
          let stillStale = false;
          try { stillStale = Date.now() - fs.statSync(lockDir).mtimeMs > staleMs && ownerOf() === seen; } catch (error) { /* gone */ }
          if (stillStale) fs.rmSync(lockDir, { recursive: true, force: true });
        });
        continue;
      }
    } catch (error) { continue; } // released between the mkdir and the stat
    if (Date.now() > deadline) return { ok: false, error: { code: 'LOCKED', message: `another ask-clarifications run holds the lock for ${docPath}; nothing was posted` } };
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

function tagsOf(row) {
  if (!row) return [];
  if (Array.isArray(row.tags)) return row.tags.map(String);
  if (typeof row.tags === 'string') return row.tags.split(',').map((t) => t.trim());
  return [];
}

/**
 * Post one row per unresolved marker in `docPath`, once per marker while its row is open.
 *
 * @param {string} docPath
 * @param {{ctx?:object, runId?:string, command?:string, explicitRoot?:boolean}} [options]
 * @returns {Promise<{status:string, [key:string]:*}>} `status` is one of: `no-markers`,
 *   `no-transport`, `not-posted` (the gate or adapter refused; `error` says why),
 *   `partial` (at least one row was posted and a later one failed: `posted` lists what was announced, `failed` what was
 *   not, `error` says why),
 *   `posted` (every open marker was announced or was already open; `posted` and `skipped` list them).
 */
async function askClarifications(docPath, options = {}) {
  const result = await ask(docPath, options);
  return { ...result, message: result.message || describe(result) };
}

/** The one line a command prints for a result. */
function describe(result) {
  const count = (list) => (Array.isArray(list) ? list.length : 0);
  switch (result.status) {
    case 'posted':
      return `Posted ${count(result.posted)} open question(s) to the operator's queue` + (count(result.skipped) ? ` (${count(result.skipped)} already open)` : '') + '. The markers stay in the document.';
    case 'partial': {
      const code = result.error && result.error.code;
      const hint = code === 'CONFIRMATION_REQUIRED' ? ' Run `toolchain-cli confirm-record interaction.ask` once to allow it.' : '';
      return `Posted ${count(result.posted)} open question(s) and ${count(result.failed)} failed (${code || 'error'}).${hint} The questions that failed were not announced; run the command again to post them. The markers stay in the document.`;
    }
    case 'not-posted': {
      const code = result.error && result.error.code;
      const hint = code === 'CONFIRMATION_REQUIRED' ? ' Run `toolchain-cli confirm-record interaction.ask` once to allow it.' : '';
      return `Open questions were not posted (${code || 'error'}).${hint} The markers stand as written.`;
    }
    default:
      return '';
  }
}

async function ask(docPath, options = {}) {
  const ctx = { ...(options.ctx || {}) };
  ctx.env = ctx.env || process.env;
  // The toolchain config is read from here; with no project root it is the working directory, as before.
  const documentRoot = projectRootOf(docPath, ctx.projectRoot);
  ctx.projectRoot = documentRoot || process.cwd();
  // Same trust rule as toolchain-cli: the tree the command runs in may supply adapter code; any OTHER tree (an explicit
  // `--project-root`, or a document that lives in a different checkout) supplies config and state only, never adapters, so a
  // PRD from an untrusted checkout cannot choose the adapter that receives its marker text.
  if (ctx.untrustedProjectRoot === undefined) ctx.untrustedProjectRoot = !isWorkingTree(ctx.projectRoot, options.explicitRoot);

  let markdown;
  try {
    markdown = fs.readFileSync(docPath, 'utf8');
  } catch (error) {
    const wrapped = new Error(`cannot read ${docPath}: ${error.message}`);
    wrapped.code = 'INVALID_ARG';
    throw wrapped;
  }

  const clarifications = findOpenClarifications(markdown, docPath);
  if (clarifications.length === 0) return { status: 'no-markers', markers: 0 };

  const destination = String(ctx.env[DESTINATION_ENV] || '').trim() || DEFAULT_DESTINATION;

  const runId = options.runId || `ask-clarifications-${crypto.randomUUID()}`;
  // The run id becomes part of a file name below, so it is checked here, before anything runs or is
  // written, and not left to `preflight` happening to reject it first.
  if (!isValidRunId(runId)) {
    return { status: 'not-posted', markers: clarifications.length, error: { code: 'INVALID_RUN_ID', message: invalidRunIdMessage(runId) } };
  }

  const gate = await preflight(ctx, [], { requires: ['interaction.ask'], runId, nonInteractive: false });
  if (!gate.ok) {
    const code = gate.error && gate.error.code;
    if (code === 'NO_TRANSPORT') {
      return {
        status: 'no-transport',
        markers: clarifications.length,
        message: 'no interaction adapter is selected; the markers stand as written'
      };
    }
    return { status: 'not-posted', markers: clarifications.length, error: gate.error };
  }

  // List-then-post is not atomic: two concurrent runs for the same document would both see no open row and both post. The
  // check and the posts run under one lock per document, so the second run waits, then sees the first run's rows.
  const lock = await acquireDocLock(ctx.env, docPath);
  if (!lock.ok) return { status: 'not-posted', markers: clarifications.length, error: lock.error };
  try {
    // Which markers already have an open row? Asking again would post a duplicate.
    const listed = await run(ctx, ['interaction.list-open'], { runId, args: { filter: OPEN_STATES } });
    if (!listed.ok) {
      return { status: 'not-posted', markers: clarifications.length, error: listed.error };
    }
    const openTags = new Set();
    const rows = listed.data && Array.isArray(listed.data.items) ? listed.data.items : [];
    if (rows.length >= LIST_LIMIT) {
      // Possibly cut short: a duplicate cannot be ruled out, so post nothing.
      return {
        status: 'not-posted',
        markers: clarifications.length,
        error: { code: 'LIST_TRUNCATED', message: `${rows.length} open rows came back (limit ${LIST_LIMIT}); not posting without knowing which markers are already open` }
      };
    }
    for (const row of rows) for (const tag of tagsOf(row)) openTags.add(tag);

    const command = options.command || 'planning';
    // The name becomes a queue tag; a comma or space would add tags to the row, so it is limited to the run-id characters.
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(command)) throw new Error(`--command must match [A-Za-z0-9][A-Za-z0-9_-]{0,127}, got '${command}'`);
    const dir = bodyDir(ctx.env);
    // The body files hold the marker text and a document path: private to this user, and removed as soon as the adapter returns.
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });

    const posted = [];
    const skipped = [];
    const failed = [];
    for (const clarification of clarifications) {
      const id = markerId(docPath, clarification, documentRoot);
      const markerTag = `marker:${id}`;
      const entry = { marker: id, line: clarification.line };
      if (openTags.has(markerTag)) {
        skipped.push({ ...entry, reason: 'already-open' });
        continue;
      }
      // Still the holder? A lock taken over after a stall means another run may be posting these markers: stop, post no more.
      if (!lock.renew()) {
        failed.push({ ...entry, error: { code: 'LOCK_LOST', message: 'this run no longer holds the document lock; the remaining markers were not posted' } });
        break;
      }
      // `runId` was validated above (`isValidRunId`: no separators, no dots), so this stays inside `dir`.
      // A random suffix makes the name this call's own: two invocations sharing a `--run-id` never write, read or remove each
      // other's file, so nothing is deleted before the create. `wx` refuses an existing file; the mode is applied at creation.
      const bodyFile = path.join(dir, `${runId}-${id}-${crypto.randomBytes(4).toString('hex')}.md`);
      fs.writeFileSync(bodyFile, bodyFor(docPath, clarification), { mode: 0o600, flag: 'wx' });
      let result;
      try {
        result = await run(ctx, ['interaction.ask'], {
          runId,
          args: {
            destination,
            tags: `clarification,${command},${markerTag}`,
            summary: summaryFor(docPath, clarification),
            bodyFile
          }
        });
      } finally {
        // Success, a refused gate and a thrown error all end here: the file never outlives the call.
        fs.rmSync(bodyFile, { force: true });
      }
      if (result.ok) {
        posted.push({ ...entry, id: result.data && result.data.id });
        openTags.add(markerTag);
      } else {
        failed.push({ ...entry, error: result.error });
        // The gate said no (unconfirmed, missing env); the rest would be refused the same way.
        break;
      }
    }

    if (posted.length === 0 && failed.length > 0) {
      return { status: 'not-posted', markers: clarifications.length, failed, skipped, error: failed[0].error };
    }
    // A failure after an earlier post is a partial result, not a success: some markers were announced and some were not.
    return failed.length > 0
      ? { status: 'partial', markers: clarifications.length, posted, skipped, failed, error: failed[0].error }
      : { status: 'posted', markers: clarifications.length, posted, skipped, failed };
  } finally {
    lock.release();
  }
}

function parseArgs(argv) {
  const out = { positionals: [], flags: {} };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      out.flags[arg.slice(2)] = argv[i + 1];
      i += 1;
    } else {
      out.positionals.push(arg);
    }
  }
  return out;
}

async function main(argv) {
  const { positionals, flags } = parseArgs(argv);
  const [subcommand, docPath] = positionals;
  const fail = (message) => {
    process.stdout.write(`${JSON.stringify({ error: message })}\n`);
    return 1;
  };
  if (subcommand !== 'ask-clarifications') {
    return fail('Usage: interaction-cli ask-clarifications <doc-path> [--run-id <id>] [--project-root <dir>] [--command <name>]');
  }
  if (!docPath) return fail('ask-clarifications: missing <doc-path>');
  try {
    const ctx = flags['project-root'] ? { projectRoot: path.resolve(flags['project-root']) } : {};
    const result = await askClarifications(docPath, { ctx, runId: flags['run-id'], command: flags.command, explicitRoot: Boolean(flags['project-root']) });
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return 0;
  } catch (error) {
    return fail(error.message);
  }
}

module.exports = { askClarifications, acquireDocLock, markerId, projectRootOf, main, DESTINATION_ENV, DEFAULT_DESTINATION, LIST_LIMIT };

if (require.main === module) {
  Promise.resolve(main(process.argv.slice(2))).then((code) => {
    process.exitCode = code;
  });
}
