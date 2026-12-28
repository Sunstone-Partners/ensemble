'use strict';

/**
 * What to hand `execFile` for an adapter's argv (issue #775).
 *
 * On every platform but Windows this is the argv itself. On Windows, `execFile` without a shell
 * starts `.exe` and `.com` files only, and Node refuses to start a `.cmd` or `.bat` file without
 * one. A tool that installs there as a `.cmd` wrapper therefore fails with `spawn <tool> ENOENT`
 * although it runs in every terminal. Turning the shell on is not an option: capability
 * arguments such as a pull request title are untrusted text (PRD REQ-023).
 *
 * So a wrapper listed in `WINDOWS_WRAPPERS` is replaced by what it runs: the interpreter that
 * ships beside it and the wrapper's own fixed arguments, followed by the caller's arguments
 * unchanged. Nothing is read from the wrapper file. A tool that is not listed, or one with a
 * real executable earlier on `PATH`, is left exactly as it was.
 *
 * `runner.js` calls this after the allowlist check, which is made on the adapter's own argv, so
 * the allowlist still names the tool (`az`), never the interpreter.
 */

const fs = require('fs');
const nodePath = require('path');

const EXECUTABLE_EXTENSIONS = ['.com', '.exe'];
const WRAPPER_EXTENSIONS = ['.cmd', '.bat'];

/**
 * Wrappers this module knows how to replace, by tool name in lower case.
 *
 * - `interpreter`: path segments from the wrapper's own directory to the executable it runs
 * - `args`: the fixed arguments the wrapper passes before the caller's
 * - `env`: variables the wrapper sets; fixed, non-secret values only
 *
 * `az`: the Azure CLI's `wbin\az.cmd` runs `"%~dp0\..\python.exe" -IBm azure.cli %*` after
 * `SET AZ_INSTALLER=MSI`.
 */
const WINDOWS_WRAPPERS = Object.freeze({
  az: Object.freeze({
    interpreter: Object.freeze(['..', 'python.exe']),
    args: Object.freeze(['-IBm', 'azure.cli']),
    env: Object.freeze({ AZ_INSTALLER: 'MSI' })
  })
});

/** The directories on `PATH`, whatever the variable's casing; quotes around an entry are dropped. */
function pathDirectories(env) {
  const key = Object.keys(env || {}).find((name) => name.toUpperCase() === 'PATH');
  if (!key || typeof env[key] !== 'string') return [];
  return env[key]
    .split(';')
    .map((entry) => entry.trim().replace(/^"(.*)"$/, '$1'))
    .filter((entry) => entry !== '');
}

/**
 * @param {string[]} argv the adapter's argv, tool name first
 * @param {NodeJS.ProcessEnv} env the environment the child will get
 * @param {{platform?: string, exists?: (file: string) => boolean}} [options] for tests
 * @returns {{file: string, args: string[], env: NodeJS.ProcessEnv}} what to pass to `execFile`
 */
function resolveLaunch(argv, env, options = {}) {
  const platform = options.platform || process.platform;
  const exists = options.exists || fs.existsSync;
  const unchanged = { file: argv[0], args: argv.slice(1), env };

  if (platform !== 'win32' || typeof argv[0] !== 'string') return unchanged;
  const name = argv[0];
  // A path or a name with an extension was chosen deliberately; only a bare tool name is looked up.
  if (/[\\/]/.test(name) || nodePath.win32.extname(name) !== '') return unchanged;
  const wrapper = Object.prototype.hasOwnProperty.call(WINDOWS_WRAPPERS, name.toLowerCase())
    ? WINDOWS_WRAPPERS[name.toLowerCase()]
    : null;
  if (!wrapper) return unchanged;

  for (const directory of pathDirectories(env)) {
    // The first directory that holds the tool decides, as it does in a terminal.
    if (EXECUTABLE_EXTENSIONS.some((extension) => exists(nodePath.win32.join(directory, name + extension)))) return unchanged;
    if (!WRAPPER_EXTENSIONS.some((extension) => exists(nodePath.win32.join(directory, name + extension)))) continue;
    const interpreter = nodePath.win32.join(directory, ...wrapper.interpreter);
    if (!exists(interpreter)) return unchanged;
    return { file: interpreter, args: [...wrapper.args, ...argv.slice(1)], env: { ...env, ...wrapper.env } };
  }
  return unchanged;
}

module.exports = { resolveLaunch, WINDOWS_WRAPPERS };
