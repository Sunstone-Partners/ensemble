#!/usr/bin/env node
'use strict';
/**
 * Run the repository's jest on test paths, with an allowlist of options. The only way the permission rules let the seat pass arguments to jest (`npm test` also runs jest, with none of the seat's arguments).
 *
 *   node rigs/ensemble-issues/bin/run-jest.js <path> [<path>...] [--runInBand|-i] [--silent] [--verbose] [--bail] [--ci]
 *       [--passWithNoTests] [--listTests] [--detectOpenHandles] [--forceExit] [--colors|--no-colors]
 *       [-t|--testNamePattern <pattern>] [--testPathPatterns <pattern>] [--maxWorkers <n>]
 *
 * Why this exists (review of PR #800, round 5, finding 2): the permission format matches command text, and `*` matches
 * spaces, so `npx jest packages/*` accepted every option after the path, and a list of denied options can only name the
 * spellings someone thought of. `--json --outputFile=<path>`, `--coverageDirectory` and `--cacheDirectory` write a file
 * without loading code, and were not on it. The fragment now denies `npx jest` outright and allows this script, which
 * accepts exactly the options above and nothing else (an unknown option, an abbreviation, `--opt=value` for an option
 * that takes none, a path outside packages/, scripts/ and evals/, a `..` segment and a path that starts with a dash all
 * exit 2 before jest starts). It starts jest with no shell, and never passes a pattern as a separate argument, so a
 * pattern cannot be read as an option.
 *
 * Which jest config (review of PR #800, round 7, finding 1): a path under a package that keeps its own `jest.config.js`
 * runs under THAT config, started the way the package's own `npm test` starts it (cwd and `--rootDir` the package, `--config`
 * its file). Started from the repository root with no `--config`, jest takes the root `jest.config.js`, which sets no
 * `testTimeout`, so a suite that spawns a real CLI and passes in `packages/development` (60000 ms, issue #528) fails at jest's
 * 5000 ms default. Paths that would need two configs (`packages/development/...` with `packages/pi/...` or `scripts/...`) exit 2:
 * run them separately. The config is only ever `jest.config.js` directly inside `packages/<name>/`, never a file the seat names.
 *
 * What this does NOT do: it narrows what the seat can ask jest to write. It does not contain the tests. A test file the
 * seat wrote runs as the seat, and can write any file the account can write, or run `git push`: see "What this rig
 * cannot enforce" in docs/rigs/ensemble-issues.md.
 */
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..', '..');

/** Options that take no value. Everything is spelled exactly as jest spells it. */
const FLAGS = new Set(['--runInBand', '-i', '--silent', '--verbose', '--bail', '--ci', '--passWithNoTests', '--listTests', '--detectOpenHandles', '--forceExit', '--colors', '--no-colors']);
/** Options that take one value, and what the value must look like (checked on the whole value). */
const VALUES = {
  '-t': { emit: '--testNamePattern', ok: (v) => v.length > 0 && v.length <= 200 && !v.includes('\0') },
  '--testNamePattern': { emit: '--testNamePattern', ok: (v) => v.length > 0 && v.length <= 200 && !v.includes('\0') },
  '--testPathPatterns': { emit: '--testPathPatterns', ok: (v) => v.length > 0 && v.length <= 200 && !v.includes('\0') },
  '--maxWorkers': { emit: '--maxWorkers', ok: (v) => /^[1-9][0-9]{0,2}$/.test(v) },
};
const TEST_PATH = /^(?:packages|scripts|evals)\/[A-Za-z0-9._@+/-]*$/;

function validPath(p) {
  // round 9: a path is accepted only when it equals its own normal form, so `.`, `..`, `//` and a trailing `/.` are all refused the same way
  // (a `.` segment made `packages/./development/...` look for the config of `packages/.` and run under the root config)
  return typeof p === 'string' && p.length <= 200 && TEST_PATH.test(p) && path.posix.normalize(p) === p && !p.split('/').includes('..');
}

/**
 * The config a test path runs under: `{ dir: null }` for the root config, or `{ dir: 'packages/<name>' }` when that package
 * keeps its own `jest.config.js`. `packages/<name>/...` is the only place a package config is looked for (jest itself walks up
 * and would find the root config for a package with none, which is what `dir: null` means). `exists` is for tests.
 */
function configFor(p, root = ROOT, exists = (f) => fs.existsSync(f)) {
  const parts = p.split('/').filter(Boolean);
  if (parts[0] !== 'packages') return { dir: null };
  if (parts.length < 2) throw new Error(`name a package under packages/, not packages/ itself: ${JSON.stringify(p)}`);
  const dir = `packages/${parts[1]}`;
  return { dir: exists(path.join(root, dir, 'jest.config.js')) ? dir : null };
}

/** One config for every path, or a thrown error naming the two that differ. */
function singleConfig(paths, root = ROOT, exists) {
  const seen = new Map();
  for (const p of paths) {
    const { dir } = configFor(p, root, exists);
    if (!seen.has(dir)) seen.set(dir, p);
  }
  if (seen.size > 1) {
    const [a, b] = [...seen.entries()].map(([d, p]) => `${d || 'the root jest.config.js'} (${p})`);
    throw new Error(`these paths need two jest configs, run them in two commands: ${a} and ${b}`);
  }
  return [...seen.keys()][0];
}

/** The jest argv for the seat's arguments; throws on anything outside the allowlist. */
function jestArgv(args) {
  if (!Array.isArray(args) || args.length === 0) throw new Error('usage: run-jest.js <path> [<path>...] [options]');
  const out = [];
  const paths = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (typeof a !== 'string') throw new Error('arguments must be text');
    if (FLAGS.has(a)) {
      out.push(a);
    } else if (Object.prototype.hasOwnProperty.call(VALUES, a)) {
      const v = args[++i];
      if (typeof v !== 'string' || !VALUES[a].ok(v)) throw new Error(`${a} needs a plain value`);
      out.push(`${VALUES[a].emit}=${v}`);
    } else if (a.startsWith('-')) {
      throw new Error(`option not allowed: ${JSON.stringify(a.slice(0, 40))}`);
    } else if (validPath(a)) {
      paths.push(a);
    } else {
      throw new Error(`not a test path under packages/, scripts/ or evals/: ${JSON.stringify(a.slice(0, 80))}`);
    }
  }
  if (paths.length === 0) throw new Error('name at least one test path under packages/, scripts/ or evals/');
  // paths first: an option that takes an optional value (`--bail`) would otherwise read the path after it as that value
  return [...paths, ...out];
}

/**
 * Where to start jest and with what: the root config from the root (no `--config`, as before), or a package's own config
 * from the package directory with `--config` and `--rootDir` set, as `npm test` in that package does.
 */
function plan(args, root = ROOT, exists) {
  const argv = jestArgv(args);
  const dir = singleConfig(argv.filter((a) => !a.startsWith('-')), root, exists);
  if (dir === null) return { cwd: root, argv };
  const pkg = path.join(root, dir);
  return { cwd: pkg, argv: [...argv, `--config=${path.join(pkg, 'jest.config.js')}`, `--rootDir=${pkg}`] };
}

if (require.main === module) {
  let argv;
  let cwd;
  let bin;
  try {
    ({ argv, cwd } = plan(process.argv.slice(2)));
    bin = require.resolve('jest/bin/jest', { paths: [ROOT] });
  } catch (err) {
    process.stderr.write(`run-jest: ${String(err.message).split('\n')[0]}\n`);
    process.exit(2);
  }
  const env = { ...process.env };
  delete env.NODE_OPTIONS;
  const r = spawnSync(process.execPath, [bin, ...argv], { cwd, stdio: 'inherit', env });
  process.exit(r.status === null ? 1 : r.status);
}

module.exports = { jestArgv, plan, configFor, singleConfig, validPath, FLAGS, VALUES };
