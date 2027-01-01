'use strict';

/** The local CI runner on Windows (issue #798). Hosted CI has no Windows job, so what can be tested anywhere is. */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const { runGate, cloneAtSha, defaultDeps, RUN_MARKER_VAR } = require('../lib/local-ci-runner');
const windows = require('../lib/local-ci-windows');
const { gitBash, stepVariables, nodeOnly, refuseGh, descendants, kill, parseScan, markedProcesses, parseProcessList, windowsStepEnv, LIST_SCRIPT, SCAN } = windows;

const made = [];
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'lcw-')); made.push(d); return d; };
afterAll(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });

function repo(files) {
  const dir = tmp();
  const git = (...args) => String(execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'core.autocrlf=false', ...args], { cwd: dir, stdio: 'pipe' })).trim();
  git('init', '-q');
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
  git('add', '-A');
  git('commit', '-qm', 'x');
  return { dir, sha: git('rev-parse', 'HEAD') };
}

test('the clone has the committed bytes when the maintainer\'s git converts line endings', () => {
  const { dir, sha } = repo({ 'a.txt': 'one\ntwo\n' });
  const config = path.join(tmp(), 'gitconfig');
  fs.writeFileSync(config, '[core]\n\tautocrlf = true\n');
  const before = process.env.GIT_CONFIG_GLOBAL;
  process.env.GIT_CONFIG_GLOBAL = config;
  try {
    const clone = cloneAtSha({ repoRoot: dir, sha, deps: defaultDeps() });
    expect(clone.ok).toBe(true);
    expect(fs.readFileSync(path.join(clone.dir, 'a.txt'), 'utf8')).toBe('one\ntwo\n');
  } finally {
    if (before === undefined) delete process.env.GIT_CONFIG_GLOBAL; else process.env.GIT_CONFIG_GLOBAL = before;
  }
});

test('npx is never given anything but a version number', () => {
  expect(() => defaultDeps().resolveNodeBinDir('22 & calc')).toThrow(/not a Node major version/);
});

describe('Git Bash', () => {
  const git = (stdout, status = 0) => () => ({ status, stdout });

  test('is the one beside git, not the first bash on PATH', () => {
    expect(gitBash({ run: git('C:/Program Files/Git/mingw64/libexec/git-core\n'), exists: () => true })).toEqual({
      bash: 'C:\\Program Files\\Git\\usr\\bin\\bash.exe',
      dirs: ['C:\\Program Files\\Git\\mingw64\\bin', 'C:\\Program Files\\Git\\usr\\bin']
    });
  });

  test.each([['git without bash', git('C:/git/mingw64/libexec/git-core'), false], ['no git', git('', 1), true]])('%s is an error, not a fallback', (_name, run, exists) => {
    expect(() => gitBash({ run, exists: () => exists })).toThrow(/Git Bash was not found/);
  });
});

test('every variable Windows uses for the home and temporary directories is inside the scratch home', () => {
  const home = 'C:\\Temp\\lc-1';
  const vars = stepVariables({ home, tmpDir: `${home}\\tmp` });
  expect(vars.HOMEDRIVE + vars.HOMEPATH).toBe(home);
  for (const name of ['USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP']) expect(vars[name].startsWith(home)).toBe(true);
  expect([vars.GIT_CONFIG_GLOBAL, vars.GIT_CONFIG_SYSTEM]).toEqual(['NUL', 'NUL']);
});

test('the steps get a directory with node.exe and not the placeholder beside it', () => {
  const bin = tmp();
  fs.writeFileSync(path.join(bin, 'node'), 'placeholder');
  fs.writeFileSync(path.join(bin, 'node.exe'), 'binary');
  const dir = nodeOnly(bin, tmp());
  expect(fs.readdirSync(dir)).toEqual(['node.exe']);
  expect(fs.readFileSync(path.join(dir, 'node.exe'), 'utf8')).toBe('binary');
  const other = tmp();
  expect(nodeOnly(other, tmp())).toBe(other);
});

test('without Git Bash the run stops before any step, and says why', () => {
  const { dir, sha } = repo({ 'w.yml': 'jobs: {}\n' });
  const run = jest.fn();
  const gitBashMissing = () => { throw new Error('Git Bash was not found beside git; install Git for Windows'); };
  const result = runGate({ repoRoot: dir, headSha: sha, approvalSet: { workflows: [{ file: 'w.yml', jobs: [{ id: 'ci' }] }], steps: [{ name: 'a', cmd: 'true' }] } }, { run, gitBash: gitBashMissing });
  expect(result.ok).toBe(false);
  expect(result.failures).toEqual([expect.objectContaining({ kind: 'prerequisite', message: expect.stringContaining('Git Bash was not found') })]);
  expect(run).not.toHaveBeenCalled();
});

test('a gh.exe that only fails is put beside the gh script', () => {
  const [usrBin, shadow] = [tmp(), tmp()];
  fs.writeFileSync(path.join(usrBin, 'false.exe'), 'fails');
  refuseGh(shadow, { dirs: ['unused', usrBin] });
  expect(fs.readFileSync(path.join(shadow, 'gh.exe'), 'utf8')).toBe('fails');
});

describe('what a step left running', () => {
  const p = (pid, ppid, created) => ({ pid, ppid, created: BigInt(created) });

  test('is found through its parents, though the first one has exited', () => {
    expect(descendants(10, [p(20, 10, 5), p(30, 20, 6), p(31, 30, 7), p(40, 1, 6)])).toEqual([20, 30, 31]);
  });

  test('is not confused with the children of a process that was given a used id', () => {
    // 10 is a new process now: 20 is older than it, so the step's; 21 is younger, so not.
    expect(descendants(10, [p(10, 1, 6), p(20, 10, 5), p(21, 10, 7)])).toEqual([20]);
    // 30 is older than the 20 that is running now, so its parent was another 20.
    expect(descendants(10, [p(20, 10, 5), p(30, 20, 4)])).toEqual([20]);
  });

  test('is found by its environment, which cannot name another process', () => {
    const text = '\0n0nce 20\0A=1\0RUN=x\0\0n0nce 30\0other 99\0B=2\0';
    expect(parseScan(text, 'n0nce')).toEqual([{ pid: 20, tokens: ['A=1', 'RUN=x'] }, { pid: 30, tokens: ['other 99', 'B=2'] }]);
  });

  test('is every marked process and what those started, and nothing else', () => {
    const runScan = (nonce) => `\0${nonce} 20\0RUN=x\0\0${nonce} 40\0A=1\0`;
    const list = () => [p(20, 1, 5), p(30, 20, 6), p(31, 30, 7), p(40, 1, 5), p(41, 40, 6)];
    expect(markedProcesses('RUN', { runScan, list })).toEqual([20, 30, 31].map((pid) => ({ pid, tokens: ['RUN=x'] })));
    // A marked process that is also a child of another marked one is listed once.
    const both = (nonce) => `\0${nonce} 20\0RUN=x\0\0${nonce} 30\0RUN=x\0`;
    const found = markedProcesses('RUN', { runScan: both, list });
    expect(found.map((q) => q.pid)).toEqual([20, 30, 31]);
    // With nothing marked, Windows is not asked for its processes.
    expect(markedProcesses('OTHER', { runScan, list: () => { throw new Error('asked'); } })).toEqual([]);
  });

  test('is killed one by one; signal 0 only asks; nothing left is ESRCH; this process is never touched', () => {
    const [A, B] = [5000020, 5000030]; // above any pid Linux gives, so neither is this process's real parent, which kill skips
    const killed = [];
    const killOne = (pid) => { killed.push(pid); if (pid === A) throw new Error('gone'); };
    const list = () => [p(A, 10, 5), p(B, A, 6), p(process.pid, 10, 5)];
    expect(kill(-10, 0, { list, killOne })).toBe(true);
    expect(killed).toEqual([]);
    kill(-10, 'SIGKILL', { list, killOne });
    expect(killed).toEqual([A, B]);
    expect(() => kill(-99, 0, { list, killOne })).toThrow(expect.objectContaining({ code: 'ESRCH' }));
  });
});

describe('the Windows output that is parsed, as recorded (runs on every platform)', () => {
  // Windows PowerShell prints CRLF lines; .NET ticks are 18 digits, past Number's exact range, hence BigInt.
  const POWERSHELL = '0 0 0\r\n4 0 639000000000000001\r\n9876 4 639000000123456789\r\n12000 9876 639000000987654321\r\n';

  test('the process listing becomes {pid, ppid, created} with exact ticks', () => {
    expect(parseProcessList(POWERSHELL)).toEqual([
      { pid: 0, ppid: 0, created: 0n },
      { pid: 4, ppid: 0, created: 639000000000000001n },
      { pid: 9876, ppid: 4, created: 639000000123456789n },
      { pid: 12000, ppid: 9876, created: 639000000987654321n },
    ]);
    expect(LIST_SCRIPT).toContain('CreationDate.Ticks');
  });

  test('an empty listing is no processes', () => {
    expect(parseProcessList('')).toEqual([]);
    expect(parseProcessList('\r\n\r\n')).toEqual([]);
  });

  test('a malformed row is skipped, the rest still parsed', () => {
    const text = '10 1 500\r\n11 1\r\nabc 1 5\r\n12 1 -5\r\n13 1 6 7\r\nWarning: something\r\n14 10 600\r\n';
    expect(parseProcessList(text).map((q) => q.pid)).toEqual([10, 14]);
  });

  test('the Git Bash scan output: records by nonce, an empty scan, a malformed record', () => {
    const nonce = 'abc123';
    const git = `\0${nonce} 7001\0PATH=/usr/bin:/mingw64/bin\0ENSEMBLE_RUN=m1\0HOME=/c/Users/x\0\0${nonce} 7002\0A=1\0`;
    expect(parseScan(git, nonce)).toEqual([
      { pid: 7001, tokens: ['PATH=/usr/bin:/mingw64/bin', 'ENSEMBLE_RUN=m1', 'HOME=/c/Users/x'] },
      { pid: 7002, tokens: ['A=1'] },
    ]);
    expect(parseScan('', nonce)).toEqual([]);
    // A pid that is not a number or is 0/1, and text before the first record, are dropped.
    expect(parseScan(`junk\0${nonce} x\0A=1\0${nonce} 1\0B=2\0${nonce} 7003\0C=3\0`, nonce)).toEqual([{ pid: 7003, tokens: ['C=3'] }]);
    // An environment entry that looks like a record but has another nonce is not one.
    expect(parseScan(`\0${nonce} 7001\0evil 99\0`, nonce)).toEqual([{ pid: 7001, tokens: ['evil 99'] }]);
    expect(SCAN).toContain('/proc/[0-9]*');
  });

  test('the Windows step environment: its variables and the PATH directories, in order', () => {
    const bash = { bash: 'C:\\git\\usr\\bin\\bash.exe', dirs: ['C:\\git\\mingw64\\bin', 'C:\\git\\usr\\bin'] };
    const scratch = { home: 'C:\\Users\\m\\scratch\\home', tmpDir: 'C:\\Users\\m\\scratch\\tmp' };
    const { variables, dirs } = windowsStepEnv({ scratch, nodeDir: 'C:\\n\\node-1', shadowDir: 'C:\\s\\shadow', gitBash: bash });
    expect(dirs).toEqual(['C:\\n\\node-1', 'C:\\s\\shadow', 'C:\\git\\mingw64\\bin', 'C:\\git\\usr\\bin']);
    expect(variables).toEqual(expect.objectContaining({
      USERPROFILE: scratch.home, HOMEDRIVE: 'C:', HOMEPATH: '\\Users\\m\\scratch\\home', TEMP: scratch.tmpDir, TMP: scratch.tmpDir,
      APPDATA: `${scratch.home}\\AppData\\Roaming`, LOCALAPPDATA: `${scratch.home}\\AppData\\Local`,
      GIT_CONFIG_GLOBAL: 'NUL', GIT_CONFIG_SYSTEM: 'NUL', PATHEXT: '.COM;.EXE;.BAT;.CMD',
    }));
  });
});

describe('the runner told it is on Windows (runs on every platform)', () => {
  const BASH = { bash: 'C:\\git\\usr\\bin\\bash.exe', dirs: ['C:\\git\\mingw64\\bin', 'C:\\git\\usr\\bin'] };
  const spawned = (result) => jest.fn(() => ({ status: 0, stdout: '', stderr: '', ...result }));
  afterEach(() => jest.restoreAllMocks());

  test('a step runs in the Git Bash beside git, and elsewhere in the bash on PATH', () => {
    jest.spyOn(windows, 'gitBash').mockReturnValue(BASH);
    const spawn = spawned();
    defaultDeps({ platform: 'win32', spawn }).run('true');
    defaultDeps({ platform: 'linux', spawn }).run('true');
    expect(spawn.mock.calls.map(([file]) => file)).toEqual([BASH.bash, 'bash']);
    expect(spawn.mock.calls[0][1].slice(-2)).toEqual(['-c', 'true']);
  });

  test('without Git Bash a step fails and nothing is started', () => {
    jest.spyOn(windows, 'gitBash').mockImplementation(() => { throw new Error('no Git Bash'); });
    const spawn = spawned();
    expect(defaultDeps({ platform: 'win32', spawn }).run('true')).toEqual(expect.objectContaining({ status: 127, stderr: 'no Git Bash' }));
    expect(spawn).not.toHaveBeenCalled();
  });

  test('what a hung step left is killed, and marked processes are listed, the Windows way', () => {
    jest.spyOn(windows, 'gitBash').mockReturnValue(BASH);
    const kill = jest.spyOn(windows, 'kill').mockReturnValue(true);
    const listed = [{ pid: 20, tokens: [] }];
    const marked = jest.spyOn(windows, 'markedProcesses').mockReturnValue(listed);
    const deps = defaultDeps({ platform: 'win32', spawn: spawned({ status: null, pid: 5000020, error: Object.assign(new Error('late'), { code: 'ETIMEDOUT' }) }) });
    expect(deps.run('sleep 60').timedOut).toBe(true);
    expect(kill).toHaveBeenCalledWith(-5000020, 'SIGKILL');
    expect(deps.listProcesses()).toBe(listed);
    expect(marked).toHaveBeenCalledWith(RUN_MARKER_VAR);
  });

  test('npx is started through a shell, and elsewhere directly', () => {
    const execPath = path.join(tmp(), 'node.exe');
    const spawn = spawned({ stdout: `${execPath}\n` });
    expect(defaultDeps({ platform: 'win32', spawn }).resolveNodeBinDir(22)).toBe(path.dirname(execPath));
    defaultDeps({ platform: 'linux', spawn }).resolveNodeBinDir(22);
    expect(spawn.mock.calls[0]).toEqual(['npx --yes -p node@22 node -p process.execPath', expect.objectContaining({ shell: true })]);
    expect(spawn.mock.calls[1]).toEqual(['npx', ['--yes', '-p', 'node@22', 'node', '-p', 'process.execPath'], { encoding: 'utf8' }]);
  });

  /** A run with a fake shell; `see` gets the environment while the scratch home still exists. */
  const gateOn = (platform, see) => {
    const { dir, sha } = repo({ 'w.yml': 'jobs:\n  ci:\n    steps:\n      - run: node check.js\n' });
    const [mingw, usrBin, nodeDir, cache] = [tmp(), tmp(), tmp(), tmp()];
    fs.writeFileSync(path.join(usrBin, 'false.exe'), 'fails');
    // What the `node` npm package has in its bin directory on Windows.
    fs.writeFileSync(path.join(nodeDir, 'node'), 'placeholder');
    fs.writeFileSync(path.join(nodeDir, 'node.exe'), 'binary');
    const run = jest.fn((cmd, { env }) => {
      if (cmd === 'node --version') return { status: 0, stdout: 'v22.0.0\n', stderr: '' };
      see({ env, dirs: env.PATH.split(path.delimiter), mingw, usrBin, nodeDir, cache });
      return { status: 0, stdout: '', stderr: '' };
    });
    const matrix = { 'node-version': [22] };
    const result = runGate({
      repoRoot: dir, headSha: sha, env: { PATH: 'maintainer', HOME: path.join(cache, 'home'), LOCALAPPDATA: cache },
      approvalSet: { workflows: [{ file: 'w.yml', jobs: [{ id: 'ci', matrix }] }], checks: [{ workflow: 'w.yml', job: 'ci', matrix: { 'node-version': 22 } }], excluded: [], excludedSteps: [], equivalents: [], outputPaths: [], outputFiles: [], steps: [{ name: 'check', cmd: 'node check.js' }] }
    }, { platform, run, gitBash: platform === 'win32' ? () => ({ bash: 'bash', dirs: [mingw, usrBin] }) : undefined, resolveNodeBinDir: () => nodeDir });
    expect(result.failures).toEqual([]);
    expect(run).toHaveBeenCalledTimes(2);
  };

  test('a step gets the Windows environment, only node.exe, and a gh.exe that refuses', () => {
    expect.hasAssertions();
    gateOn('win32', ({ env, dirs, mingw, usrBin, cache }) => {
      expect(env).toEqual(expect.objectContaining(stepVariables({ home: env.HOME, tmpDir: env.TMPDIR })));
      for (const name of ['Roaming', 'Local']) expect(fs.existsSync(path.join(env.HOME, 'AppData', name))).toBe(true);
      expect(env.npm_config_cache).toBe(path.join(cache, 'npm-cache'));
      expect(dirs.slice(2)).toEqual([mingw, usrBin, 'maintainer']);
      expect(fs.readdirSync(dirs[0])).toEqual(['node.exe']);
      expect(fs.readdirSync(dirs[1]).sort()).toEqual(['gh', 'gh.exe']);
      expect(fs.readFileSync(path.join(dirs[1], 'gh.exe'), 'utf8')).toBe('fails');
    });
  });

  test('none of that happens on another platform', () => {
    expect.hasAssertions();
    gateOn('linux', ({ env, dirs, nodeDir, cache }) => {
      expect(env).not.toHaveProperty('USERPROFILE');
      expect(env.npm_config_cache).toBe(path.join(cache, 'home', '.npm'));
      expect(dirs).toEqual([nodeDir, path.join(env.HOME, 'shadow-bin'), 'maintainer']);
      expect(fs.readdirSync(dirs[1])).toEqual(['gh']);
    });
  });
});

// Real git, Git Bash and process list. The Node version is the running one, so nothing is downloaded.
(process.platform === 'win32' ? describe : describe.skip)('a real run on Windows', () => {
  const major = Number(process.versions.node.split('.')[0]);
  const jobs = 'jobs:\n  ci:\n    steps:\n      - run: node check.js\n';
  const gate = (steps, files = {}) => {
    const { dir, sha } = repo({ 'a.txt': 'one\ntwo\n', 'w.yml': jobs, 'check.js': '', ...files });
    const matrix = { 'node-version': [major] };
    return runGate({
      repoRoot: dir, headSha: sha, stepTimeoutMs: 8000,
      approvalSet: { workflows: [{ file: 'w.yml', jobs: [{ id: 'ci', matrix }] }], checks: [{ workflow: 'w.yml', job: 'ci', matrix: { 'node-version': major } }], excluded: [], excludedSteps: [], equivalents: [], outputPaths: [], outputFiles: [], steps: [{ name: 'check', cmd: 'node check.js' }, ...steps] }
    }, { resolveNodeBinDir: () => path.dirname(process.execPath) });
  };

  test('passes, with git usable and the real profile out of sight', () => {
    const check = `if (require('os').homedir() === ${JSON.stringify(os.homedir())}) process.exit(1);`;
    const result = gate([{ name: 'git', cmd: 'git log --oneline | grep -q x' }], { 'check.js': check });
    expect(result.failures).toEqual([]);
    expect(result.ok).toBe(true);
  }, 60000);

  test('gh refuses however a step starts it', () => {
    // Looked up before it is run: a `gh` that PowerShell takes for a document opens a window.
    const check = `const { spawnSync } = require('child_process');
      const found = String(spawnSync('powershell.exe', ['-NoProfile', '-Command', '(Get-Command gh).Source']).stdout).trim();
      if (!/shadow-bin.gh\\.exe$/i.test(found)) { console.log('PowerShell would run', found); process.exit(1); }
      const runs = [spawnSync('gh', ['auth', 'token']), spawnSync('gh auth token', { shell: true }), spawnSync('powershell.exe', ['-NoProfile', '-Command', 'gh auth token; exit $LASTEXITCODE']), spawnSync('bash', ['-c', 'gh auth token'])];
      for (const r of runs) if (r.error || r.status === 0 || String(r.stdout) !== '') { console.log(r.error, r.status, String(r.stdout)); process.exit(1); }`;
    expect(gate([], { 'check.js': check }).failures).toEqual([]);
  }, 60000);

  test('still refuses a run whose step changed a tracked file', () => {
    const result = gate([{ name: 'edit', cmd: 'echo x >> a.txt' }]);
    expect(result.failures.map((f) => f.kind)).toEqual(['clone-tampered']);
  }, 60000);

  test('a step that passes leaves nothing running, whatever started it', () => {
    const file = (name) => path.join(dir, name).replace(/\\/g, '/');
    const dir = tmp();
    const wait = (name) => `require('fs').writeFileSync('${file(name)}', String(process.pid)); setTimeout(() => {}, 60000)`;
    // One from a background subshell, which starts another that only Windows knows about.
    const outer = `require('child_process').spawn(process.execPath, ['-e', process.argv[1]], { detached: true, stdio: 'ignore' }); ${wait('outer')}`;
    const result = gate([{ name: 'leave', cmd: `(node -e "${outer}" "${wait('inner')}" >/dev/null 2>&1 &); while [ ! -s '${file('inner')}' ]; do sleep 0.2; done` }]);
    expect(result.failures).toEqual([]);
    expect(result.leftoverProcessesKilled).toBeGreaterThanOrEqual(2);
    for (const name of ['outer', 'inner']) expect(() => process.kill(Number(fs.readFileSync(file(name), 'utf8')), 0)).toThrow(/ESRCH/);
  }, 60000);

  test('a step that hangs fails and its processes are gone', () => {
    const file = path.join(tmp(), 'pid').replace(/\\/g, '/');
    const result = gate([{ name: 'hang', cmd: `node -e "require('fs').writeFileSync('${file}', String(process.pid)); setTimeout(() => {}, 60000)"` }]);
    expect(result.failures.map((f) => f.kind)).toEqual(['step-failed']);
    expect(() => process.kill(Number(fs.readFileSync(file, 'utf8')), 0)).toThrow(/ESRCH/);
  }, 60000);
});
