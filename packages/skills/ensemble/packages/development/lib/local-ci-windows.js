'use strict';

/**
 * What the local CI runner (local-ci-runner.js) has to do differently on Windows (issue #798). Used only there: on Linux and
 * macOS nothing in this file runs, except the pure functions in tests.
 */

const fs = require('fs');
const crypto = require('crypto');
const path = require('path');
const { spawnSync } = require('child_process');

/**
 * Git for Windows' bash and tool directories, found from the `git` on PATH. A plain `bash` is not used: started from PowerShell
 * or cmd it is System32\bash.exe, the WSL launcher, which would run the steps in another system.
 * @returns {{bash: string, dirs: string[]}} throws when this git has no bash beside it
 */
function gitBash({ run = spawnSync, exists = fs.existsSync } = {}) {
  const r = run('git', ['--exec-path'], { encoding: 'utf8', windowsHide: true });
  const execPath = r.status === 0 ? r.stdout.trim() : '';
  // <root>\mingw64\libexec\git-core (clangarm64 on ARM)
  const mingw = path.win32.resolve(execPath || '.', '..', '..');
  const usrBin = path.win32.join(path.win32.dirname(mingw), 'usr', 'bin');
  const bash = path.win32.join(usrBin, 'bash.exe');
  if (!execPath || !exists(bash)) throw new Error('Git Bash was not found beside git; install Git for Windows');
  return { bash, dirs: [path.win32.join(mingw, 'bin'), usrBin] };
}

/**
 * The variables Windows programs use where others use HOME and TMPDIR, pointed at the scratch home. They must be SET: Node adds
 * USERPROFILE, HOMEDRIVE, HOMEPATH and TEMP back with the maintainer's values when a child's environment lacks them.
 * `NUL`, not os.devNull: git cannot open `\\.\nul`. Without PATHEXT, PowerShell takes the `gh` script for a document, and Windows
 * asks the maintainer which app should open it.
 */
function stepVariables({ home, tmpDir }) {
  const appData = path.win32.join(home, 'AppData');
  const root = path.win32.parse(home).root;
  return {
    USERPROFILE: home,
    HOMEDRIVE: root.replace(/\\$/, ''),
    HOMEPATH: `\\${home.slice(root.length)}`,
    APPDATA: path.win32.join(appData, 'Roaming'),
    LOCALAPPDATA: path.win32.join(appData, 'Local'),
    TEMP: tmpDir,
    TMP: tmpDir,
    GIT_CONFIG_GLOBAL: 'NUL',
    GIT_CONFIG_SYSTEM: 'NUL',
    PATHEXT: '.COM;.EXE;.BAT;.CMD',
  };
}

/**
 * A directory under `home` with only `binDir`'s node.exe in it. The `node` npm package also has a placeholder file named
 * `node` there; Git Bash finds that first, cannot run it, and goes on to the maintainer's Node.
 * Without a node.exe, `binDir` is returned as it is: the runner checks the version that runs before it counts anything.
 */
function nodeOnly(binDir, home) {
  const from = path.join(binDir, 'node.exe');
  if (!fs.existsSync(from)) return binDir;
  const dir = fs.mkdtempSync(path.join(home, 'node-'));
  const to = path.join(dir, 'node.exe');
  try {
    fs.linkSync(from, to);
  } catch {
    fs.copyFileSync(from, to); // another drive
  }
  return dir;
}

/**
 * Make `gh` refuse for Windows programs too. Only Git Bash runs the `gh` script in `shadowDir`; everything else looks for gh.exe and
 * would find the maintainer's. Git's false.exe does nothing but fail. Git Bash still prefers the script, which says why.
 */
function refuseGh(shadowDir, { dirs }) {
  fs.copyFileSync(path.join(dirs[1], 'false.exe'), path.join(shadowDir, 'gh.exe'));
}

/** What PowerShell is asked to print: one `<pid> <ppid> <ticks>` line per process. */
const LIST_SCRIPT = 'Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.CreationDate.Ticks)" }';

/** Parse what LIST_SCRIPT prints into {pid, ppid, created} (`created` a BigInt). A row of any other shape is skipped, as is an empty listing. */
function parseProcessList(text) {
  return [...String(text).matchAll(/^(\d+) (\d+) (\d+)\s*$/gm)].map((m) => ({ pid: Number(m[1]), ppid: Number(m[2]), created: BigInt(m[3]) }));
}

/** Every process as {pid, ppid, created}, `created` in .NET ticks (a BigInt). Throws when Windows cannot list them. */
function listProcesses() {
  const powershell = path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const r = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', LIST_SCRIPT], { encoding: 'utf8', timeout: 30 * 1000, windowsHide: true });
  if (r.error || r.status !== 0) throw new Error(`cannot list the processes (${r.error ? r.error.message : `exit ${r.status}`})`);
  return parseProcessList(r.stdout);
}

/** Add to `found` every process started by one in it, directly or not. A child is younger than its parent; if not, the id was reused. */
function addChildren(found, processes) {
  for (const parent of found) { // grows while it is walked
    found.push(...processes.filter((p) => p.ppid === parent.pid && p.created >= parent.created && !found.includes(p)));
  }
  return found;
}

/**
 * The live processes a step's bash (`root`, which has exited) started, directly or not. Windows keeps a parent's id after the
 * parent is gone and may give that id to a new process, so a child counts only if it is older than a live process that now has
 * its parent's id. A process whose own parent exited, other than `root`, cannot be traced here; markedProcesses finds most of those.
 */
function descendants(root, processes) {
  const reused = processes.find((p) => p.pid === root);
  const found = processes.filter((p) => p.ppid === root && p.pid !== root && (!reused || p.created < reused.created));
  return addChildren(found, processes).map((p) => p.pid);
}

/**
 * `process.kill`, with a negative pid meaning what a step left running, as a process group does elsewhere: signal 0 asks whether
 * there is any, and ESRCH is thrown when there is none.
 */
function kill(pid, signal, { list = listProcesses, killOne = process.kill.bind(process) } = {}) {
  if (pid >= 0) return killOne(pid, signal);
  const pids = descendants(-pid, list()).filter((p) => p !== process.pid && p !== process.ppid);
  if (pids.length === 0) throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' });
  if (signal === 0) return true;
  for (const p of pids) {
    try {
      killOne(p, signal);
    } catch {
      /* gone already */
    }
  }
  return true;
}

/** Parse what SCAN prints: `<nonce> <Windows pid>` before each process's environment, all NUL separated. */
function parseScan(text, nonce) {
  const out = [];
  for (const token of String(text).split('\0').filter(Boolean)) {
    const [first, pid] = token.split(' ');
    if (first === nonce) out.push({ pid: Number(pid), tokens: [] });
    else if (out.length > 0) out[out.length - 1].tokens.push(token);
  }
  return out.filter((p) => Number.isInteger(p.pid) && p.pid > 1);
}

/** Git Bash's own /proc has the environment and the Windows pid of each process started from a Git Bash. */
const SCAN = 'for d in /proc/[0-9]*; do read -r w < "$d/winpid" && printf "\\0%s %s\\0" "$1" "$w" && cat "$d/environ"; done 2>/dev/null; exit 0';

/** What SCAN prints for `nonce`. Throws when Git Bash cannot run it. */
function scan(nonce) {
  const { bash, dirs } = gitBash();
  const r = spawnSync(bash, ['--noprofile', '--norc', '-c', SCAN, 'scan', nonce], { env: { PATH: dirs.join(path.delimiter) }, encoding: 'latin1', maxBuffer: 64 * 1024 * 1024, timeout: 30 * 1000, windowsHide: true });
  if (r.error || r.status !== 0) throw new Error('cannot list the Git Bash processes');
  return r.stdout;
}

/**
 * The processes whose environment has the variable `name`, as [{pid, tokens}], with the processes those started (which Git Bash
 * does not list when a Windows program started them). The nonce keeps an environment entry from passing as another process.
 */
function markedProcesses(name, { list = listProcesses, runScan = scan } = {}) {
  const nonce = crypto.randomBytes(16).toString('hex');
  const marked = parseScan(runScan(nonce), nonce).filter((p) => p.tokens.some((t) => t.startsWith(`${name}=`)));
  if (marked.length === 0) return [];
  const all = list();
  const children = marked.flatMap(({ pid, tokens }) => addChildren(all.filter((p) => p.pid === pid), all).slice(1).map((p) => ({ pid: p.pid, tokens })));
  const seen = new Set();
  return [...marked, ...children].filter((p) => !seen.has(p.pid) && seen.add(p.pid));
}

/**
 * What the Windows branch of the runner's buildStepEnv adds: the variables of stepVariables, and the PATH directories that go
 * before the maintainer's (the pinned Node's dir, the refusing `gh`'s dir, then Git Bash's tool dirs, which win over Windows
 * tools of the same name: find, sort, timeout).
 */
function windowsStepEnv({ scratch, nodeDir, shadowDir, gitBash: bash }) {
  return { variables: stepVariables(scratch), dirs: [nodeDir, shadowDir, ...bash.dirs] };
}

module.exports = { windowsStepEnv, parseProcessList, SCAN, LIST_SCRIPT, markedProcesses, parseScan, gitBash, stepVariables, nodeOnly, refuseGh, descendants, kill };
