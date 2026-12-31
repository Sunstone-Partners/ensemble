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
 * What this does NOT do: it narrows what the seat can ask jest to write. It does not contain the tests. A test file the
 * seat wrote runs as the seat, and can write any file the account can write, or run `git push`: see "What this rig
 * cannot enforce" in docs/rigs/ensemble-issues.md.
 */
const { spawnSync } = require('node:child_process');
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
  return typeof p === 'string' && p.length <= 200 && TEST_PATH.test(p) && !p.split('/').includes('..') && !p.includes('//');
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

if (require.main === module) {
  let argv;
  let bin;
  try {
    argv = jestArgv(process.argv.slice(2));
    bin = require.resolve('jest/bin/jest', { paths: [ROOT] });
  } catch (err) {
    process.stderr.write(`run-jest: ${String(err.message).split('\n')[0]}\n`);
    process.exit(2);
  }
  const env = { ...process.env };
  delete env.NODE_OPTIONS;
  const r = spawnSync(process.execPath, [bin, ...argv], { cwd: ROOT, stdio: 'inherit', env });
  process.exit(r.status === null ? 1 : r.status);
}

module.exports = { jestArgv, validPath, FLAGS, VALUES };
