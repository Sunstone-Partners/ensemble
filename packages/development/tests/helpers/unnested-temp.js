'use strict';

/**
 * A home directory and an OS temp directory that are NOT nested, whatever the surrounding environment is.
 *
 * The scratch guards (underTmp in scripts/lifecycle-report-bound.js and the two lifecycle test helpers) allow any
 * path under the operator's home, even when that home is itself under the OS temp directory (#634), and refuse other
 * paths under the temp directory. The local CI gate gives each step a scratch HOME and a TMPDIR inside it
 * (lib/local-ci-runner.js), so there `os.tmpdir()` is under home and every temp path is allowed. A test that checks the
 * refusal must therefore pick both directories itself, not inherit them. Nothing here is created on disk: the guards
 * compare paths.
 */

const os = require('os');
const path = require('path');

/** `{ root, home, tmp, env }`: sibling directories under one fresh root; `env` points a child process at them. */
function unnestedTemp() {
  const root = path.join(os.tmpdir(), `unnested-${process.pid}-${Date.now().toString(36)}`);
  const home = path.join(root, 'home');
  const tmp = path.join(root, 'tmp');
  return { root, home, tmp, env: { HOME: home, USERPROFILE: home, TMPDIR: tmp, TEMP: tmp, TMP: tmp } };
}

/**
 * Run `fn(loaded)` with the process looking as if it had `dirs.home` and `dirs.tmp`, where `loaded` is `modulePath`
 * freshly required under that view. The guards read the home once, when the module loads, and the temp directory on
 * every call, so the lookups stay swapped until `fn` returns (or throws) and are then put back.
 */
function withDirs(dirs, modulePath, fn) {
  const homedir = jest.spyOn(os, 'homedir').mockReturnValue(dirs.home);
  const tmpdir = jest.spyOn(os, 'tmpdir').mockReturnValue(dirs.tmp);
  try {
    let loaded;
    jest.isolateModules(() => {
      // eslint-disable-next-line global-require, import/no-dynamic-require
      loaded = require(modulePath);
    });
    return fn(loaded);
  } finally {
    homedir.mockRestore();
    tmpdir.mockRestore();
  }
}

module.exports = { unnestedTemp, withDirs };
