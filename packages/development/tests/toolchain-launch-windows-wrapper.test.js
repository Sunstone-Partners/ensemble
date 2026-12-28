'use strict';

/**
 * Starting a tool that installs on Windows as a `.cmd` wrapper (issue #775).
 *
 * `resolveLaunch` is pure, so the Windows cases run on every platform with the platform and the
 * file system injected. The last group runs only on Windows: it drives the real Azure DevOps
 * adapter through `toolchain-cli` against a stand-in installation, with no Azure CLI needed.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const { resolveLaunch, WINDOWS_WRAPPERS } = require('../lib/toolchain/launch');

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const CLI = path.join(REPO_ROOT, 'packages', 'development', 'lib', 'toolchain-cli.js');
const RUNNER = path.join(REPO_ROOT, 'packages', 'development', 'lib', 'toolchain', 'runner.js');

const WBIN = 'C:\\Program Files\\Azure\\CLI2\\wbin';
const PYTHON = 'C:\\Program Files\\Azure\\CLI2\\python.exe';
const ARGV = ['az', 'repos', 'pr', 'create', '--title', 'fix: a & b | "c" %PATH% ^', '--description', '$(x); rm -rf /'];

const win = (files, env = { PATH: `C:\\Windows;${WBIN}` }) =>
  resolveLaunch(ARGV, env, { platform: 'win32', exists: (file) => files.includes(file) });

describe('resolveLaunch off Windows', () => {
  test.each(['linux', 'darwin'])('%s: the argv is passed through, whatever is on disk', (platform) => {
    const env = { PATH: '/usr/bin' };
    expect(resolveLaunch(ARGV, env, { platform, exists: () => true })).toEqual({ file: 'az', args: ARGV.slice(1), env });
  });
});

describe('resolveLaunch on Windows', () => {
  test('az installed as az.cmd is replaced by the interpreter beside it, with the wrapper\'s own arguments first', () => {
    const launch = win([`${WBIN}\\az.cmd`, PYTHON]);
    expect(launch.file).toBe(PYTHON);
    expect(launch.args).toEqual(['-IBm', 'azure.cli', ...ARGV.slice(1)]);
  });

  test('every caller argument arrives as its own element, unchanged', () => {
    const launch = win([`${WBIN}\\az.cmd`, PYTHON]);
    expect(launch.args.slice(2)).toEqual(ARGV.slice(1));
    expect(launch.args).toContain('fix: a & b | "c" %PATH% ^');
    expect(launch.args).toContain('$(x); rm -rf /');
  });

  test('the variable the wrapper sets is added, and the rest of the environment is kept', () => {
    const env = { Path: `${WBIN}`, AZURE_DEVOPS_EXT_PAT: 'value' };
    const launch = win([`${WBIN}\\az.cmd`, PYTHON], env);
    expect(launch.env).toEqual({ ...env, AZ_INSTALLER: 'MSI' });
    expect(env).not.toHaveProperty('AZ_INSTALLER');
  });

  test.each(['PATH', 'Path', 'path'])('the search path is found when the variable is spelled %s', (key) => {
    expect(win([`${WBIN}\\az.cmd`, PYTHON], { [key]: `"${WBIN}"` }).file).toBe(PYTHON);
  });

  test('a real az.exe earlier on the path is left to the system', () => {
    const launch = win(['C:\\Windows\\az.exe', `${WBIN}\\az.cmd`, PYTHON]);
    expect(launch).toMatchObject({ file: 'az', args: ARGV.slice(1) });
  });

  test('an az.exe in the same directory as the wrapper wins', () => {
    expect(win([`${WBIN}\\az.exe`, `${WBIN}\\az.cmd`, PYTHON]).file).toBe('az');
  });

  test('a wrapper with no interpreter beside it is left alone', () => {
    expect(win([`${WBIN}\\az.cmd`])).toMatchObject({ file: 'az', args: ARGV.slice(1) });
  });

  test('az that is not installed is left alone, so the missing binary is still reported', () => {
    expect(win([])).toMatchObject({ file: 'az', args: ARGV.slice(1) });
    expect(win([`${WBIN}\\az.cmd`, PYTHON], {})).toMatchObject({ file: 'az' });
  });

  test.each([
    ['a tool that is not a known wrapper', ['gh', 'pr', 'list'], ['C:\\tools\\gh.cmd']],
    ['a name with an extension', ['az.cmd', '--version'], [`${WBIN}\\az.cmd`, PYTHON]],
    ['a path', [`${WBIN}\\az`, '--version'], [`${WBIN}\\az.cmd`, PYTHON]],
    ['an inherited object member', ['constructor', 'x'], ['C:\\tools\\constructor.cmd']]
  ])('%s is passed through', (_case, argv, files) => {
    const env = { PATH: `C:\\tools;${WBIN}` };
    expect(resolveLaunch(argv, env, { platform: 'win32', exists: (file) => files.includes(file) }))
      .toEqual({ file: argv[0], args: argv.slice(1), env });
  });

  test('the name is matched without regard to case', () => {
    const launch = resolveLaunch(['AZ', '--version'], { PATH: WBIN }, { platform: 'win32', exists: (file) => [`${WBIN}\\AZ.cmd`, PYTHON].includes(file) });
    expect(launch.file).toBe(PYTHON);
  });
});

describe('the wrapper table', () => {
  test('sets only fixed, non-secret values', () => {
    for (const wrapper of Object.values(WINDOWS_WRAPPERS)) {
      expect(Object.keys(wrapper.env).join(' ')).not.toMatch(/token|secret|password|key|pat\b/i);
    }
  });

  test('matches what the Azure CLI wrapper runs', () => {
    expect(WINDOWS_WRAPPERS.az).toEqual({ interpreter: ['..', 'python.exe'], args: ['-IBm', 'azure.cli'], env: { AZ_INSTALLER: 'MSI' } });
  });
});

describe('the runner', () => {
  test('resolves the launch at both of its launch sites and never turns the shell on', () => {
    const source = fs.readFileSync(RUNNER, 'utf8');
    expect(source.match(/const launch = resolveLaunch\(argv, childEnv\);/g)).toHaveLength(2);
    expect(source).toMatch(/execFile\(\s*launch\.file,\s*launch\.args,/);
    expect(source).toMatch(/execFileSync\(launch\.file, launch\.args,/);
    expect(source).not.toMatch(/shell:\s*true/);
  });
});

const onWindows = process.platform === 'win32' ? describe : describe.skip;

onWindows('the Azure DevOps adapter on Windows, against a stand-in installation', () => {
  let project;
  let install;

  /** `python.exe` here is a copy of node, which rejects `-IBm`: enough to see what was started. */
  beforeEach(() => {
    project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'launch-az-project-')));
    install = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'launch-az-install-')));
    fs.mkdirSync(path.join(project, '.ensemble'));
    fs.writeFileSync(path.join(project, '.ensemble', 'toolchain.yaml'), 'host: azure-devops\n');
    fs.mkdirSync(path.join(install, 'wbin'));
    fs.writeFileSync(path.join(install, 'wbin', 'az.cmd'), '@"%~dp0\\..\\python.exe" -IBm azure.cli %*\r\n');
  });

  afterEach(() => {
    fs.rmSync(project, { recursive: true, force: true });
    fs.rmSync(install, { recursive: true, force: true });
  });

  function authStatus() {
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== 'PATH'));
    env.PATH = path.join(install, 'wbin');
    const result = spawnSync(process.execPath, [CLI, 'run', 'host.auth-status', '--json'], { cwd: project, encoding: 'utf8', env });
    return JSON.parse(result.stdout);
  }

  test('the wrapper alone cannot be started: the binary is reported missing', () => {
    const result = authStatus();
    expect(result.ok).toBe(false);
    expect(result.error.missingBinary).toBe('az');
  });

  test('with the interpreter beside it, the interpreter is started with the wrapper\'s arguments', () => {
    fs.copyFileSync(process.execPath, path.join(install, 'python.exe'));
    const result = authStatus();
    expect(result.ok).toBe(false);
    expect(result.error.message).not.toContain('ENOENT');
    expect(result.error).not.toHaveProperty('missingBinary');
    expect(result.error.message).toContain('-IBm');
  });
});
