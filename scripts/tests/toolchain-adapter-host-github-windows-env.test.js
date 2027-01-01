'use strict';

/**
 * `gh` keeps its login under `%APPDATA%\GitHub CLI` on Windows. The runner passes a tool only the
 * base variables and the names its adapter declares, so without `APPDATA` in the GitHub adapter's
 * `env` a logged-in user was reported as not logged in (issue #789).
 */

const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');

const ROOT = path.resolve(__dirname, '..', '..');
const { buildChildEnv } = require(path.join(ROOT, 'packages', 'development', 'lib', 'toolchain', 'runner.js'));
const { env: NAMES } = yaml.load(fs.readFileSync(path.join(ROOT, 'packages', 'git', 'skills', 'adapter-host-github', 'adapter.yaml'), 'utf8'));

const PARENT = { Path: 'C:\\bin', AppData: 'C:\\Users\\a\\AppData\\Roaming', LOCALAPPDATA: 'C:\\Users\\a\\AppData\\Local', AWS_SECRET_ACCESS_KEY: 'x' };

test('on Windows gh receives APPDATA, whatever its casing, and still nothing it did not ask for', () => {
  expect(buildChildEnv(NAMES, PARENT, undefined, 'win32')).toEqual({ Path: PARENT.Path, AppData: PARENT.AppData });
});

test('where APPDATA is not set, nothing is added', () => {
  expect(buildChildEnv(NAMES, { PATH: '/bin', HOME: '/home/a' }, undefined, 'linux')).toEqual({ PATH: '/bin', HOME: '/home/a' });
});
