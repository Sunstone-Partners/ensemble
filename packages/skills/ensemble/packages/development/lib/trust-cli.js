#!/usr/bin/env node
// DO NOT EDIT - copied from packages/guards/lib/trust-cli.js by scripts/generate-trust-runtime.js (npm run generate)
'use strict';
// Accept flow (TRD-003, REQ-008): the user, at their own terminal, accepts one exact repository-supplied
// command. The acceptance goes to the user's trust store (`~/.ensemble/trusted-hooks.json`) through
// acceptance.js, which refuses a store inside the repository. Nothing in the repository can grant it.
//
//   node trust-cli.js accept --id dod|check:<name> [--command "<text>"] [--digest sha256:...] [--project <dir>] [--store <file>]
//   node trust-cli.js digest --id ... [--command ...] [--project <dir>]
//   node trust-cli.js list   [--store <file>]
//   node trust-cli.js revoke --id ... [--project <dir>] [--store <file>]
//
// `accept` asks for a typed "yes" when stdin and stdout are a terminal. Without one it records only
// when `--digest` equals the digest the command has right now (take it from the `digest` verb).
const fs = require('fs');
const path = require('path');
const acceptance = require('./acceptance');

const USAGE = [
  'Usage: trust-cli.js <accept|digest|list|revoke> [options]',
  '  accept  --id dod|check:<name> [--command "<text>"] [--digest sha256:<hex>] [--project <dir>] [--store <file>]',
  '  digest  --id dod|check:<name> [--command "<text>"] [--project <dir>]',
  '  list    [--store <file>]',
  '  revoke  --id dod|check:<name> [--project <dir>] [--store <file>]',
  'Without an interactive terminal, accept needs --digest equal to the current digest (see the digest verb).',
  'The recorded acceptance names how it was granted (terminal or digest), so trust-cli.js list shows it.',
].join('\n');

const NOT_COVERED = [
  'Accepting covers this command text and the package.json scripts / Makefile targets behind it.',
  'It does NOT cover files the command goes on to call or read (scripts, configs, tools it runs):',
  'those are not covered, and changing them does not ask you again.',
].join('\n');

const DIGEST_RE = /^sha256:[0-9a-f]{64}$/;
/** Pause without spinning the CPU while waiting for stdin to become readable. */
function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
const VALUE_FLAGS = new Set(['--id', '--command', '--digest', '--project', '--store']);

function shq(s) { return `'${String(s).replace(/'/g, `'\\''`)}'`; }

/** The full command that accepts `id` for `project`, runnable in any terminal. */
function acceptCommandLine({ pluginRoot, project, id } = {}) {
  const root = pluginRoot || path.dirname(__dirname);
  return `node "${root}/lib/trust-cli.js" accept --project ${shq(project)} --id ${shq(id)}`;
}

/** The message shown when a repository command is skipped for want of acceptance. */
function skippedWarning({ pluginRoot, project, id, command } = {}) {
  return [
    `ensemble: not run: \`${command}\` has not been accepted on this machine (${id}).`,
    'To accept it, run this in your own terminal and read what it shows:',
    `  ${acceptCommandLine({ pluginRoot, project, id })}`,
  ].join('\n');
}

function parse(argv) {
  const opts = {};
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const eq = a.indexOf('=');
    const flag = a.startsWith('--') && eq > 0 ? a.slice(0, eq) : a;
    if (VALUE_FLAGS.has(flag)) {
      const value = flag !== a ? a.slice(eq + 1) : argv[++i];
      if (value === undefined) return { error: `${flag} needs a value` };
      opts[flag.slice(2)] = value;
    } else if (a.startsWith('-')) return { error: `unknown option ${a}` };
    else rest.push(a);
  }
  return { verb: rest[0], opts, extra: rest.slice(1) };
}

function readGuardsCommand(project) {
  try {
    const c = JSON.parse(fs.readFileSync(path.join(project, '.ensemble', 'guards.json'), 'utf8'));
    return c && c.dod && typeof c.dod.command === 'string' && c.dod.command.trim() ? c.dod.command : null;
  } catch { return null; }
}

/** The argv of check `name` in .ensemble/checks.json, joined as post-edit joins it (the accepted text). */
function readCheckCommand(project, name) {
  try {
    const c = JSON.parse(fs.readFileSync(path.join(project, '.ensemble', 'checks.json'), 'utf8'));
    const hit = c && Array.isArray(c.checks) ? c.checks.find(x => x && x.name === name) : null;
    if (hit) return Array.isArray(hit.run) && hit.run.length && hit.run.every(a => typeof a === 'string') ? hit.run.join(' ') : null;
  } catch { /* no checks.json: fall through to project rules */ }
  return name.startsWith('guard-') ? readRuleCommand(project, name.slice('guard-'.length)) : null;
}

/** The `run` command of project rule `id` in .ensemble/guards.json (accepted as `check:guard-<id>`). */
function readRuleCommand(project, id) {
  try {
    const c = JSON.parse(fs.readFileSync(path.join(project, '.ensemble', 'guards.json'), 'utf8'));
    const hit = c && Array.isArray(c.rules) ? c.rules.find(x => x && x.id === id) : null;
    return hit && typeof hit.run === 'string' && hit.run.trim() ? hit.run : null;
  } catch { return null; }
}

function readLineSync() {
  const buf = Buffer.alloc(1);
  let line = '';
  for (;;) {
    let n;
    try {
      n = fs.readSync(0, buf, 0, 1, null);
    } catch (e) {
      // A non-blocking stdin (agent host, wrapper) reports EAGAIN when no
      // input is ready yet. That is "not yet", not "no answer": wait for the
      // next byte instead of recording an empty answer and refusing.
      if (e && (e.code === 'EAGAIN' || e.code === 'EWOULDBLOCK')) {
        sleep(10);
        continue;
      }
      break;
    }
    if (n === 0 || buf[0] === 10) break;
    line += String.fromCharCode(buf[0]);
  }
  return line.replace(/\r$/, '');
}

function main(argv, ctx = {}) {
  const stdout = ctx.stdout || process.stdout;
  const stderr = ctx.stderr || process.stderr;
  const out = s => stdout.write(`${s}\n`);
  const fail = s => { stderr.write(`trust-cli: ${s}\n`); return 1; };
  const p = parse(argv);
  if (p.error) { stderr.write(`trust-cli: ${p.error}\n${USAGE}\n`); return 2; }
  const { verb, opts } = p;
  if (!['accept', 'digest', 'list', 'revoke'].includes(verb) || p.extra.length) {
    stderr.write(`${USAGE}\n`);
    return 2;
  }
  const storeOpts = opts.store ? { storePath: path.resolve(ctx.cwd || process.cwd(), opts.store) } : {};

  try {
    if (verb === 'list') {
      const rows = acceptance.list(storeOpts);
      if (rows.length === 0) out('No accepted commands.');
      for (const r of rows) out(`${r.id}\t${r.project}\t${r.digest}\t${r.trusted_at}\t${r.via || 'unknown'}`);
      return 0;
    }

    const project = path.resolve(ctx.cwd || process.cwd(), opts.project || '.');
    if (!fs.existsSync(project)) return fail(`project directory not found: ${project}`);
    if (!opts.id) return fail('--id is required (dod or check:<name>)');
    let id;
    try {
      id = opts.id === 'dod' ? acceptance.acceptanceId('dod') : acceptance.acceptanceId('check', opts.id.replace(/^check:/, ''));
      if (opts.id !== 'dod' && !opts.id.startsWith('check:')) throw new Error('bad id');
    } catch { return fail(`--id must be "dod" or "check:<name>", got "${opts.id}"`); }

    if (verb === 'revoke') {
      if (!acceptance.revoke(project, id, storeOpts)) return fail(`no acceptance recorded for ${id} in ${project}`);
      out(`Revoked ${id} for ${project}.`);
      return 0;
    }

    let command = opts.command;
    if (command === undefined && id === 'dod') command = readGuardsCommand(project);
    if (command === undefined && id.startsWith('check:')) {
      command = readCheckCommand(project, id.slice('check:'.length));
      if (command === null) return fail(`no check named "${id.slice('check:'.length)}" in ${path.join(project, '.ensemble', 'checks.json')} (and no project rule with that run command in guards.json); pass --command to accept a command by hand`);
    }
    if (command === undefined || command === null || command.trim() === '') return fail('--command is required (a dod command is read from .ensemble/guards.json, a check command from .ensemble/checks.json, when present)');
    const digest = acceptance.computeDigest(command, project);

    if (verb === 'digest') { out(digest); return 0; }

    const stdin = ctx.stdin || process.stdin;
    const interactive = Boolean(stdin.isTTY) && Boolean(ctx.stdoutIsTTY !== undefined ? ctx.stdoutIsTTY : stdout.isTTY);
    let via;
    if (interactive) {
      out(`Accept this command for ${project}?\n`);
      out(`  id:      ${id}\n  command: ${command}\n  digest:  ${digest}\n`);
      out(NOT_COVERED);
      stdout.write('Type "yes" to accept: ');
      const answer = (ctx.readAnswer || readLineSync)();
      if (String(answer).trim() !== 'yes') return fail('not accepted; nothing was recorded');
      via = 'terminal';
    } else {
      if (opts.digest === undefined) {
        return fail(`no interactive terminal and no --digest: nothing was recorded. Run this in your own terminal, or pass --digest ${digest} after reviewing the command.\n${NOT_COVERED}`);
      }
      if (!DIGEST_RE.test(opts.digest) || opts.digest !== digest) {
        return fail(`--digest does not match the command's current digest (${digest}): nothing was recorded. The command or its definitions changed, or the digest is wrong.`);
      }
      via = 'digest';
    }
    // Record how the acceptance was granted so an agent-granted trust is
    // distinguishable from a human-confirmed one (REQ-008 audit).
    acceptance.accept(project, id, command, { ...storeOpts, via });
    out(`Accepted ${id} for ${project} (granted via ${via === 'terminal' ? 'your terminal' : 'an explicit --digest'}).`);
    out(`\n${NOT_COVERED}`);
    return 0;
  } catch (e) {
    return fail(e && e.message ? e.message : String(e));
  }
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { main, acceptCommandLine, skippedWarning, NOT_COVERED };
