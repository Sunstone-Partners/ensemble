'use strict';

/**
 * Isolated local-CI gate runner.
 *
 * Runs the maintainer's TRUSTED command list itself (`bash -c`, stdio piped) in a
 * clean clone of the PR head commit (`.ensemble/local-ci-runs/<sha>`), once per
 * required Node version, and returns a result. PASS/FAIL is derived ONLY from the
 * exit status the runner observes; it never loads, executes or parses a file from
 * the head as a step list or verdict. It NEVER publishes anything: the caller
 * decides what to do with the result. FAIL CLOSED: every unknown, missing or
 * unprovable thing (unfetchable commit, unavailable Node version, workflow step
 * that is not mirrored, executed set != trusted list, step that exits non-zero, unreadable config) yields
 * `ok:false` with the reason named; a pass only comes from every required step
 * passing on every required Node version.
 *
 * Process and git access is injected (`deps`) so failure cases can be driven
 * without downloading Node or running a real `npm ci`.
 *
 * runGate(options, deps?) -> {
 *   ok, sha, error?, failures:[{kind, step, node, sha, message}],
 *   unmirrored:[{workflow, job, step}], nodes:[{node, ok, steps:[{name,status}]}],
 *   staleRemoved:[dirName], clonePath, leftoverProcessesKilled? (only when > 0; informative, never a failure)
 * }
 *
 * The steps are the PR head's code and run as the maintainer's OS user. They are kept away from the maintainer's GitHub
 * credential as far as an environment can (ENV_ALLOWLIST, prepareScratch, reapLeftovers); that is not a sandbox.
 */

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const yaml = require('js-yaml');
const windows = require('./local-ci-windows');

const RUNS_DIR = path.join('.ensemble', 'local-ci-runs');
const DEFAULT_STEP_TIMEOUT_MS = 10 * 60 * 1000;
const SHA_RE = /^[0-9a-f]{40}$/;
const DEFAULT_STALE_MS = 60 * 60 * 1000;
const DEFAULT_SECRETS_FILE = path.join('.ensemble', 'local-ci.secrets.env');
// Steps the runner itself provides: the clean clone and the explicit Node version.
const DEFAULT_IGNORED_ACTIONS = ['actions/checkout', 'actions/setup-node'];
const REDACTED = '[REDACTED]';
const OUTPUT_TAIL = 4000;

function isObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function normalizeCmd(cmd) {
  return String(cmd).replace(/\s+/g, ' ').trim();
}

/** `platform` and `spawn` are given only by tests, so that what happens on Windows is tested on every platform. */
function defaultDeps({ platform = process.platform, spawn = spawnSync } = {}) {
  const isWindows = platform === 'win32';
  const kill = isWindows ? windows.kill : (pid, signal) => process.kill(pid, signal);
  return {
    platform,
    git(args, { cwd, input } = {}) {
      const r = spawnSync('git', args, { cwd, input, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
      return { status: r.error ? 127 : r.status, stdout: r.stdout || '', stderr: r.stderr || (r.error ? String(r.error.message) : '') };
    },
    run(cmd, { cwd, env, timeoutMs = DEFAULT_STEP_TIMEOUT_MS } = {}) {
      // Same fail-fast shell GitHub Actions uses for `shell: bash` steps (-e -o pipefail). Plain `bash -c` returns only the LAST
      // command's status, so a failure in the middle of a multi-command step (a loop, a script block) would be graded as a pass
      // here while hosted CI fails it. --noprofile --norc keeps the maintainer's shell startup files out of the step.
      // A hung step must fail, not block the gate forever: `timeout` SIGKILLs bash, and `detached` makes bash a process-group
      // leader so the whole group (its children) is SIGKILLed too. A descendant that calls setsid() escapes the group; runGate
      // therefore also sweeps, when the run ends, the processes that carry the run's marker (reapLeftovers). `pid` is the group's.
      let bash = 'bash';
      try {
        if (isWindows) bash = windows.gitBash().bash;
      } catch (err) {
        return { status: 127, stdout: '', stderr: err.message, timedOut: false };
      }
      const r = spawn(bash, ['--noprofile', '--norc', '-e', '-o', 'pipefail', '-c', cmd], {
        cwd, env, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, timeout: timeoutMs, killSignal: 'SIGKILL', detached: true, windowsHide: true,
      });
      const timedOut = !!(r.error && r.error.code === 'ETIMEDOUT');
      if (timedOut && r.pid) {
        try { kill(-r.pid, 'SIGKILL'); } catch { /* group already gone */ }
      }
      return { status: r.error ? 127 : r.status, stdout: r.stdout || '', stderr: r.stderr || (r.error ? String(r.error.message) : ''), timedOut, pid: r.pid };
    },
    /** Windows only: the Git Bash the steps run in, as {bash, dirs}; throws when there is none. */
    gitBash: isWindows ? windows.gitBash : undefined,
    resolveNodeBinDir(major) {
      if (!Number.isInteger(major)) throw new Error(`${JSON.stringify(major)} is not a Node major version`);
      const args = ['--yes', '-p', `node@${major}`, 'node', '-p', 'process.execPath'];
      // On Windows npx is npx.cmd, which only starts through a shell. Nothing here needs quoting.
      const r = isWindows
        ? spawn(['npx', ...args].join(' '), { encoding: 'utf8', shell: true, windowsHide: true })
        : spawn('npx', args, { encoding: 'utf8' });
      if (r.error || r.status !== 0) {
        throw new Error(`could not obtain Node ${major} via npx: ${(r.stderr || (r.error && r.error.message) || '').trim()}`);
      }
      return path.dirname(r.stdout.trim().split('\n').pop());
    },
    /** The environment of the current user's processes as [{pid, tokens}], or null where this platform cannot list them. */
    listProcesses() {
      return isWindows ? windows.markedProcesses(RUN_MARKER_VAR) : listProcessEnvironments();
    },
    /** Signal a process (pid > 0) or a process group (pid < 0); throws as process.kill does. */
    kill,
  };
}

/* ------------------------------------------------------------------ secrets */

function parseSecretsFile(text) {
  const out = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let v = m[2].trim();
    if (v.length >= 2 && (v[0] === '"' || v[0] === "'") && v[v.length - 1] === v[0]) v = v.slice(1, -1);
    out[m[1]] = v;
  }
  return out;
}

/**
 * Load the named secrets from a gitignored local file or the environment.
 * Throws if the file exists but is tracked or not ignored (a tracked file must
 * never be a secret source). Environment values win over the file.
 */
function loadSecrets({ repoRoot, names, secretsFile, env, deps }) {
  const values = {};
  if (!names || names.length === 0) return values;
  const rel = secretsFile || DEFAULT_SECRETS_FILE;
  const abs = path.resolve(repoRoot, rel);
  if (fs.existsSync(abs)) {
    const tracked = deps.git(['ls-files', '--error-unmatch', '--', rel], { cwd: repoRoot });
    if (tracked.status === 0) throw new Error(`secrets file ${rel} is tracked by git; refusing to read secrets from a tracked file`);
    const ignored = deps.git(['check-ignore', '-q', '--', rel], { cwd: repoRoot });
    if (ignored.status !== 0) throw new Error(`secrets file ${rel} is not gitignored; refusing to read it (add it to .gitignore)`);
    const parsed = parseSecretsFile(fs.readFileSync(abs, 'utf8'));
    for (const n of names) if (typeof parsed[n] === 'string') values[n] = parsed[n];
  }
  for (const n of names) if (typeof env[n] === 'string' && env[n] !== '') values[n] = env[n];
  return values;
}

/** Replace every secret value in `text`. Longest values first. */
function redact(text, secretValues) {
  if (typeof text !== 'string') return text;
  let out = text;
  const vals = secretValues.filter((v) => typeof v === 'string' && v !== '').sort((a, b) => b.length - a.length);
  for (const v of vals) out = out.split(v).join(REDACTED);
  return out;
}

function redactDeep(value, secretValues) {
  if (typeof value === 'string') return redact(value, secretValues);
  if (Array.isArray(value)) return value.map((v) => redactDeep(v, secretValues));
  if (isObject(value)) {
    const o = {};
    for (const k of Object.keys(value)) o[k] = redactDeep(value[k], secretValues);
    return o;
  }
  return value;
}

/* ------------------------------------------------------------ tree removal */

/**
 * Make every directory under `p` readable and writable by the owner so a removal can succeed. A step of the head can leave
 * `chmod 000` directories behind. Symlinks are SKIPPED (lstat, never stat): a link to anything outside the clone must
 * never be chmod-ed, entered or followed. Errors are ignored: this is best effort, the retry decides.
 */
function repairPermissions(p) {
  let st;
  try {
    st = fs.lstatSync(p);
  } catch {
    return;
  }
  if (st.isSymbolicLink() || !st.isDirectory()) return;
  try {
    fs.chmodSync(p, 0o700);
  } catch {
    /* the retry reports it */
  }
  let names;
  try {
    names = fs.readdirSync(p);
  } catch {
    return;
  }
  for (const name of names) repairPermissions(path.join(p, name));
}

/**
 * Remove the tree at `p` and NEVER throw: a head's step controls what is in there, and an exception from a cleanup must
 * not replace the result of the run (round 4, R1). Removes, and on an error repairs the permissions and retries once.
 * Returns null on success, else the error message.
 */
function removeTree(p) {
  const remove = () => fs.rmSync(p, { recursive: true, force: true, maxRetries: 2 });
  try {
    remove();
    return null;
  } catch {
    repairPermissions(p);
  }
  try {
    remove();
    return null;
  } catch (err) {
    return err && err.message ? String(err.message) : String(err);
  }
}

/* ------------------------------------------------------------- stale sweep */

/**
 * Remove clones under <repoRoot>/.ensemble/local-ci-runs/ that are older than
 * `maxAgeMs`. Touches ONLY real directories whose name is a 40-hex commit sha;
 * every other entry (and everything outside the prefix) is left alone.
 * Returns the names removed.
 */
function sweepStaleClones({ repoRoot, maxAgeMs = DEFAULT_STALE_MS, now = Date.now() }) {
  const root = path.join(repoRoot, RUNS_DIR);
  let entries;
  try {
    entries = fs.readdirSync(root);
  } catch {
    return [];
  }
  const removed = [];
  for (const name of entries) {
    if (!SHA_RE.test(name)) continue;
    const p = path.join(root, name);
    let st;
    try {
      st = fs.lstatSync(p);
    } catch {
      continue;
    }
    if (!st.isDirectory() || st.isSymbolicLink()) continue;
    if (now - st.mtimeMs <= maxAgeMs) continue;
    const problem = removeTree(p);
    if (problem !== null) throw new Error(`could not remove stale clone ${p}: ${problem}`);
    removed.push(name);
  }
  return removed;
}

/* ------------------------------------------------------------------- clone */

/**
 * Create a clean clone of repoRoot at exactly `sha` in <repoRoot>/.ensemble/local-ci-runs/<sha>.
 * Returns {ok:true, dir} or {ok:false, error}. On failure nothing is left behind.
 */
function cloneAtSha({ repoRoot, sha, remote = 'origin', deps }) {
  const unfetchable = (why) => ({ ok: false, error: `cannot obtain head commit ${sha}: ${why}` });
  if (typeof sha !== 'string' || !SHA_RE.test(sha)) {
    return { ok: false, error: `head commit ${JSON.stringify(sha)} is not a full 40-hex commit sha` };
  }
  const have = (cwd) => deps.git(['cat-file', '-e', `${sha}^{commit}`], { cwd }).status === 0;
  if (!have(repoRoot)) {
    const f = deps.git(['fetch', '--quiet', remote, sha], { cwd: repoRoot });
    if (f.status !== 0 || !have(repoRoot)) return unfetchable((f.stderr || 'not present locally and fetch failed').trim());
  }
  const root = path.join(repoRoot, RUNS_DIR);
  const dir = path.join(root, sha);
  if (fs.existsSync(dir)) {
    return { ok: false, error: `clone directory ${dir} already exists (another run for ${sha} may be in progress); remove it if it is stale` };
  }
  fs.mkdirSync(root, { recursive: true });
  const discard = () => fs.rmSync(dir, { recursive: true, force: true });
  // The committed bytes, whatever the maintainer's git does with line endings: trackedIntegrity compares them.
  const c = deps.git(['clone', '-c', 'core.autocrlf=false', '--quiet', '--no-checkout', '--local', '--no-hardlinks', repoRoot, dir], {});
  if (c.status !== 0) {
    discard();
    return unfetchable(`git clone failed: ${c.stderr.trim()}`);
  }
  if (!have(dir)) {
    // Commit exists in the source repo but is not reachable from a ref: fetch it by sha.
    const f = deps.git(['-c', 'uploadpack.allowAnySHA1InWant=true', 'fetch', '--quiet', repoRoot, sha], { cwd: dir });
    if (f.status !== 0 || !have(dir)) {
      discard();
      return unfetchable((f.stderr || 'commit missing from clone').trim());
    }
  }
  const co = deps.git(['-c', 'advice.detachedHead=false', 'checkout', '--quiet', '--detach', sha], { cwd: dir });
  if (co.status !== 0) {
    discard();
    return unfetchable(`git checkout failed: ${co.stderr.trim()}`);
  }
  const head = deps.git(['rev-parse', 'HEAD'], { cwd: dir });
  if (head.status !== 0 || head.stdout.trim() !== sha) {
    discard();
    return unfetchable(`clone HEAD is ${head.stdout.trim() || 'unknown'}, not the requested commit`);
  }
  return { ok: true, dir };
}

/**
 * Did the steps change what they claim to have tested? Compares the clone with the tree of `sha` by CONTENT, not by
 * git's opinion of it: `git diff` / `git status` are blind to `update-index --assume-unchanged` and `--skip-worktree`,
 * which a hostile step can set to hide a modified tracked file, so each tracked path is hashed from disk and compared
 * with the blob id in the tree. Untracked files are ignored on purpose: honest steps write them (node_modules, coverage/).
 * Returns a list of problems; [] means the tracked content is exactly the tree of `sha`.
 */
function trackedIntegrity({ dir, sha, deps }) {
  const problems = [];
  const tree = deps.git(['rev-parse', `${sha}^{tree}`], { cwd: dir });
  const idx = deps.git(['write-tree'], { cwd: dir });
  if (tree.status !== 0 || idx.status !== 0 || idx.stdout.trim() !== tree.stdout.trim()) {
    problems.push(`the index no longer matches the tree of ${sha.slice(0, 8)}`);
  }
  const ls = deps.git(['ls-tree', '-r', '-z', '--full-tree', sha], { cwd: dir });
  if (ls.status !== 0) return [...problems, `cannot list the tracked files of ${sha.slice(0, 8)}`];
  for (const rec of String(ls.stdout).split('\0').filter(Boolean)) {
    const tab = rec.indexOf('\t');
    const [mode, type, blob] = rec.slice(0, tab).split(' ');
    const rel = rec.slice(tab + 1);
    if (type !== 'blob') continue; // a submodule entry is not tracked file content
    const abs = path.join(dir, rel);
    let st;
    try {
      st = fs.lstatSync(abs);
    } catch (_e) {
      problems.push(`tracked file removed: ${rel}`);
      continue;
    }
    if (mode === '120000') {
      const want = st.isSymbolicLink() ? fs.readlinkSync(abs) : null;
      const h = want === null ? null : deps.git(['hash-object', '--stdin'], { cwd: dir, input: want }).stdout.trim();
      if (h !== blob) {
        problems.push(`tracked symlink changed: ${rel}`);
      } else if (!symlinkStaysInside(dir, abs)) {
        // The link text is what the tree records, but the steps read whatever it points at. A link that leaves the
        // clone makes them read the maintainer's disk, not the commit being graded.
        problems.push(`tracked symlink resolves outside the clone: ${rel}`);
      }
      continue;
    }
    const h = deps.git(['hash-object', '--no-filters', '--', rel], { cwd: dir });
    if (h.status !== 0 || h.stdout.trim() !== blob) problems.push(`tracked file modified: ${rel}`);
  }
  return problems;
}

/** True when `abs` (a symlink inside `dir`) resolves to a real path inside the real path of `dir`. Dangling counts as outside. */
function symlinkStaysInside(dir, abs) {
  try {
    const realDir = fs.realpathSync(dir);
    const real = fs.realpathSync(abs);
    return real === realDir || real.startsWith(realDir + path.sep);
  } catch (_e) {
    return false;
  }
}

/**
 * Every file in the clone that is not tracked, whatever the head's .gitignore says (`ls-files --others` without
 * `--exclude-standard` lists them all; `git status` honours the head's own ignore rules, so a head could hide a planted
 * file from it). Returns an array of repo-relative paths, or null when git could not answer or skipped an unreadable directory (callers fail closed).
 */
function untrackedFiles({ dir, deps }) {
  const r = deps.git(['ls-files', '-z', '--others'], { cwd: dir });
  if (r.status !== 0) return null;
  // git exits 0 and skips a directory it cannot open, printing only this warning: a step could hide files in one
  // (`chmod 000`). Fail closed: we cannot see inside, so the clone cannot be inspected (also for the baseline: null stays null).
  if (/could not open directory/i.test(String(r.stderr || ''))) return null;
  return String(r.stdout).split('\0').filter(Boolean);
}

/** Does `p` (a literal file entry, or a file pattern with one `*` in its last segment) allow `rel`? */
function matchesOutputFile(rel, p) {
  if (!p.includes('*')) return rel === p;
  const slash = p.lastIndexOf('/');
  const dir = slash < 0 ? '' : p.slice(0, slash + 1);
  const [head, tail] = p.slice(slash + 1).split('*');
  if (!rel.startsWith(dir)) return false;
  const name = rel.slice(dir.length);
  return name.length >= head.length + tail.length && name.startsWith(head) && name.endsWith(tail) && !name.includes('/');
}

/**
 * Is `rel` equal to, or inside, one of the allowed output paths? A plain `outputPaths` entry is a directory prefix: it
 * matches `rel` or anything under it (the validator refuses a pattern there). An entry in `outputFiles` matches `rel` by
 * exact name or by one `*` in its last segment, never as a directory prefix, so a planted file under a named runtime file
 * (`.beads/beads.db-wal/redirect`) is unexpected output.
 */
function isAllowedOutput(rel, outputPaths, outputFiles) {
  if (Array.isArray(outputFiles) && outputFiles.some((p) => matchesOutputFile(rel, p))) return true;
  return outputPaths.some((p) => rel === p || rel.startsWith(`${p}/`));
}

/**
 * An untracked file is the one thing a step can plant that a later command, or the head's own test, reads as permission
 * to pass: tracked content is verified byte for byte, but a file that was never in the commit has nothing to compare
 * with. So after the steps, every untracked file that was not there before must sit under a path the BASE-ref config
 * lists as build output (`output_paths`). Returns the offending paths, or null when the clone could not be inspected.
 */
function unexpectedOutput({ dir, deps, before, outputPaths, outputFiles }) {
  const after = untrackedFiles({ dir, deps });
  if (after === null || before === null) return null;
  const known = new Set(before);
  return after.filter((rel) => !known.has(rel) && !isAllowedOutput(rel, outputPaths, outputFiles));
}

/** The clone's own git configuration, so a step that sets core.fsmonitor, hooksPath, sshCommand etc. is detected. */
function cloneGitConfig({ dir, deps }) {
  const r = deps.git(['config', '--local', '--list', '-z'], { cwd: dir });
  return r.status === 0 ? String(r.stdout) : null;
}

/* --------------------------------------------------------- step mirroring */

/** Label of a workflow step: its name, else its first run line, else its action. */
function stepLabel(step) {
  if (typeof step.name === 'string' && step.name.trim()) return step.name.trim();
  if (typeof step.run === 'string') return step.run.trim().split('\n')[0];
  if (typeof step.uses === 'string') return step.uses;
  return '(unnamed step)';
}

function actionName(uses) {
  return String(uses).split('@')[0].toLowerCase();
}

/**
 * An `equivalents` entry says a configured command covers a workflow step. That is only true when the configured command
 * is at least as strict, and "laxer" cannot be listed flag by flag (`--legacy-peer-deps=true`, `-f`, `--omit peer`, an
 * `npm_config_*=` prefix are all spellings of the same thing), so the rule is default-deny: the workflow step's package-manager
 * commands (npm, npx, node, yarn, pnpm, bun) are compared token by token with the configured command's, and anything the
 * comparison does not positively recognise as no weaker is a problem.
 *
 * For each package-manager command of the workflow step, the configured command must contain one command with the same
 * executable and subcommand whose
 *   - positional arguments are identical;
 *   - flags are the workflow's, each with the same value or a stricter one (STRICTER_FLAGS), and no others, except the
 *     NEUTRAL_FLAGS (output and telemetry options that change what is printed, never what runs or what fails);
 *   - environment assignments (`VAR=x cmd`, `env VAR=x cmd`) are the workflow step's own (prefix, `env:` of the step, job or
 *     workflow), and every assignment the step makes itself is kept (a dropped strict value is a weaker command).
 * It must also be free of constructs that can hide a failure (`||`, a pipe, `&`, a `;` outside an if/for/while block) and
 * of `$`/backtick expansion in the compared command. Commands the workflow step runs that are not package-manager
 * commands (git, echo, a shell test) are not compared; the config author declares those equivalent.
 */
const PM_EXECUTABLES = new Set(['npm', 'npx', 'node', 'yarn', 'pnpm', 'bun']);

/**
 * Flags a configured command may add. Each changes only what is printed or reported, never which checks run or whether they
 * pass: `--no-audit` and `--no-fund` skip the install-time advisory and funding notices (the repo's install steps use
 * neither today); `--no-update-notifier`, `--progress`/`--no-progress` and `--color`/`--no-color` are display only;
 * `--loglevel` sets how much npm logs. `--quiet` and `--silent` are deliberately NOT here: on `eslint` `--quiet` stops warn-level
 * rules from running at all (quietRuleFilter in eslint's lib/shared/translate-cli-options.js), so `eslint . --quiet
 * --max-warnings=0` exits 0 where `eslint . --max-warnings=0` exits 1 (checked on eslint 10.11.0, issue #828), and nothing
 * the repo configures needs either flag.
 */
const NEUTRAL_FLAGS = new Set(['--no-audit', '--no-fund', '--no-update-notifier', '--progress', '--no-progress', '--color', '--no-color', '--loglevel']);

/** Flags where a different value can be stricter, not just different. */
const STRICTER_FLAGS = {
  '--engine-strict': 'true',
  '--strict-peer-deps': 'true',
  '--strict-ssl': 'true',
  '--max-warnings': 'lower',
};

const ASSIGNMENT_RE = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s;
const SHELL_OPENERS = new Set(['if', 'for', 'while', 'until', 'case']);
const SHELL_CLOSERS = new Set(['fi', 'done', 'esac']);
const SHELL_LEADERS = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', '{', 'time']);
/**
 * Words the shell treats specially in command position. In `parseShellCommand(cmd, { strict: true })` (the configured
 * command) any of them there is a problem: the shell would negate, condition, loop, group or time the command that follows
 * rather than just run it, so nothing is skipped or stripped.
 */
const RESERVED_WORDS = new Set([
  '!', '{', '}', '[[', 'if', 'then', 'elif', 'else', 'fi', 'for', 'while', 'until', 'do', 'done', 'case', 'esac', 'select',
  'function', 'time', 'coproc', 'in'
]);

/**
 * Shell-style tokenisation: quotes, backslashes, `$(...)` and backticks kept inside a token, operators split into commands.
 * `strict` is for the configured command, which must be ONE simple command: every control operator (`&&`, `||`, `;`, `&`,
 * `|`, parentheses, a second line) and every reserved word in command position is reported in `unsafe` rather than
 * understood. Without it (the workflow step's text, which only says which commands are required) it splits on them.
 */
function parseShellCommand(cmd, { strict = false } = {}) {
  const text = String(cmd);
  const segments = [];
  const unsafe = [];
  let tokens = [];
  let cur = null;
  let depth = 0;
  const pending = []; // here-documents opened on the current line, whose bodies start after its newline
  const heredocs = []; // { owner: index of the segment that reads it, body }
  const comments = []; // text the shell never runs: `# ...` to the end of the line
  const pushToken = () => { if (cur !== null) { tokens.push(cur); cur = null; } };
  const endSegment = (semicolon) => {
    pushToken();
    if (tokens.length > 0) {
      segments.push(tokens);
      if (SHELL_OPENERS.has(tokens[0])) depth += 1;
      if (SHELL_CLOSERS.has(tokens[0])) depth -= 1;
      if (semicolon && depth <= 0 && !strict) unsafe.push('a `;` outside an if/for/while block');
      if (strict) {
        let k = 0;
        while (k < tokens.length && ASSIGNMENT_RE.test(tokens[k])) k += 1;
        if (k < tokens.length && RESERVED_WORDS.has(tokens[k])) unsafe.push(`the shell word \`${tokens[k]}\` in command position`);
      }
    }
    tokens = [];
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "'") {
      const j = text.indexOf("'", i + 1);
      if (j < 0) return { error: 'an unterminated quote' };
      cur = (cur || '') + text.slice(i + 1, j);
      i = j;
    } else if (c === '"') {
      let s = '';
      let j = i + 1;
      for (; j < text.length && text[j] !== '"'; j++) {
        if (text[j] === '\\' && j + 1 < text.length) j += 1;
        s += text[j];
      }
      if (j >= text.length) return { error: 'an unterminated quote' };
      cur = (cur || '') + s;
      i = j;
    } else if (c === '\\') {
      if (i + 1 >= text.length) return { error: 'a trailing backslash' };
      if (text[i + 1] !== '\n') cur = (cur || '') + text[i + 1];
      i += 1;
    } else if (c === '#' && cur === null) {
      const from = i;
      while (i < text.length && text[i] !== '\n') i += 1;
      comments.push(text.slice(from, i));
      i -= 1;
    } else if (c === '$' && text[i + 1] === '(') {
      let level = 0;
      let j = i + 1;
      for (; j < text.length; j++) {
        if (text[j] === '(') level += 1;
        if (text[j] === ')') { level -= 1; if (level === 0) break; }
      }
      // Without a closing parenthesis the rest of the text would be swallowed into this one token, hiding every command in it.
      if (j >= text.length) return { error: 'an unterminated $(' };
      cur = (cur || '') + text.slice(i, j + 1);
      i = j;
    } else if (c === '$' && text[i + 1] === '{') {
      // `${{ expr }}` (a GitHub expression) and `${VAR}` both close with a brace; none at all means a parameter expansion that never ends.
      if (text.indexOf('}', i + 2) < 0) return { error: 'an unterminated ${' };
      cur = (cur || '') + c;
    } else if (c === '`') {
      const j = text.indexOf('`', i + 1);
      if (j < 0) return { error: 'an unterminated backtick' };
      cur = (cur || '') + text.slice(i, j + 1);
      i = j;
    } else if (c === '<' && text[i + 1] === '<' && text[i + 2] !== '<') {
      // A here-document body is data (or a script for a shell): it is not tokenised, so an apostrophe in it is not a quote.
      const m = /^<<(-?)[ \t]*(?:'([^'\n]*)'|"([^"\n]*)"|([^\s;&|<>()'"]+))/.exec(text.slice(i));
      if (!m) return { error: 'a here-document with no delimiter' };
      pending.push({ word: m[2] ?? m[3] ?? m[4], strip: m[1] === '-', owner: segments.length });
      cur = (cur || '') + m[0];
      i += m[0].length - 1;
    } else if (c === '\n') {
      endSegment(false);
      for (const h of pending.splice(0)) {
        const body = [];
        let found = false;
        for (let start = i + 1; start <= text.length; ) {
          let end = text.indexOf('\n', start);
          if (end < 0) end = text.length;
          const line = text.slice(start, end);
          if ((h.strip ? line.replace(/^\t+/, '') : line) === h.word) { found = true; i = end; break; }
          body.push(line);
          if (end >= text.length) break;
          start = end + 1;
        }
        if (!found) return { error: 'an unterminated here-document' };
        heredocs.push({ owner: h.owner, body: body.join('\n') });
      }
    } else if (/\s/.test(c)) {
      pushToken();
    } else if (c === ';') {
      if (strict) unsafe.push('a `;`');
      endSegment(true);
    } else if (strict && (c === '(' || c === ')')) {
      unsafe.push('a parenthesis (subshell, grouping or process substitution)');
      endSegment(false);
    } else if (c === '&' && text[i + 1] === '&') {
      if (strict) unsafe.push('a `&&`');
      endSegment(false);
      i += 1;
    } else if (c === '&' && (text[i - 1] === '>' || text[i - 1] === '<')) {
      cur = (cur || '') + c;
    } else if (c === '&') {
      unsafe.push('a background `&`');
      endSegment(false);
    } else if (c === '|') {
      unsafe.push(text[i + 1] === '|' ? 'a `||` fallback' : 'a pipe');
      if (text[i + 1] === '|') i += 1;
      endSegment(false);
    } else {
      cur = (cur || '') + c;
    }
  }
  if (pending.length > 0) return { error: 'an unterminated here-document' };
  endSegment(false);
  if (strict && segments.length > 1) unsafe.push('more than one command');
  return { segments, unsafe: [...new Set(unsafe)], heredocs, comments };
}

/** `./node_modules/.bin/npm`, `/usr/bin/npm` and `npm.cmd` are npm: compare and require them under that name. */
const EXEC_SUFFIX = /\.(cmd|exe|ps1|bat)$/i;
const execName = (token) => (token.includes('/') || EXEC_SUFFIX.test(token) ? token.replace(/^.*\//, '').replace(EXEC_SUFFIX, '') : token);

/** One command's executable, environment assignments, positional arguments and flags; null for one that cannot be read. */
function analyzeCommand(tokens, { skipLeaders = false } = {}) {
  let i = 0;
  if (skipLeaders) while (i < tokens.length && SHELL_LEADERS.has(tokens[i])) i += 1;
  const env = {};
  const takeAssignments = () => {
    for (let m; i < tokens.length && (m = ASSIGNMENT_RE.exec(tokens[i])); i += 1) env[m[1]] = m[2];
  };
  takeAssignments();
  if (tokens[i] === 'env') {
    i += 1;
    takeAssignments();
    if (tokens[i] !== undefined && tokens[i].startsWith('-')) return null;
  }
  if (i >= tokens.length) return null;
  const raw = tokens[i];
  const exec = execName(raw);
  const positionals = [];
  const flags = new Map();
  let terminated = false;
  for (const token of tokens.slice(i + 1)) {
    if (terminated || !token.startsWith('-') || token === '-') {
      positionals.push(token);
    } else if (token === '--') {
      terminated = true;
      positionals.push(token);
    } else {
      const eq = token.indexOf('=');
      const name = (eq < 0 ? token : token.slice(0, eq)).toLowerCase();
      const value = eq < 0 ? 'true' : token.slice(eq + 1).toLowerCase();
      flags.set(name, [...(flags.get(name) || []), value]);
    }
  }
  return { exec, raw, env, positionals, flags };
}

/** `--max-warnings` takes a count; a negative one means no limit in eslint (the loosest value), so only non-negative integers compare. */
const isCount = (value) => /^\d+$/.test(value);
const isExpanded = (token) => token.includes('$') || token.includes('`');

/** Why `local` is not at least as strict as `workflow` (both from analyzeCommand); [] when it is. */
function commandProblems(workflow, local, workflowEnv) {
  const problems = [];
  if (JSON.stringify(workflow.positionals) !== JSON.stringify(local.positionals)) {
    problems.push(`its arguments (${local.positionals.join(' ') || 'none'}) differ from the workflow's (${workflow.positionals.join(' ') || 'none'})`);
  }
  for (const [name, values] of local.flags) {
    const had = workflow.flags.get(name);
    if (had === undefined) {
      const strict = STRICTER_FLAGS[name];
      const stricterAdd = strict === 'true' ? values.every((v) => v === 'true') : false;
      if (!NEUTRAL_FLAGS.has(name) && !stricterAdd) problems.push(`it adds ${name}${values[0] === 'true' ? '' : `=${values.join(',')}`}, which the workflow step does not have`);
    } else if (JSON.stringify(had) !== JSON.stringify(values) && !NEUTRAL_FLAGS.has(name)) {
      const strict = STRICTER_FLAGS[name];
      const ok = strict === 'true' ? values.length === 1 && values[0] === 'true'
        : strict === 'lower' ? values.length === 1 && had.length === 1 && isCount(values[0]) && isCount(had[0]) && Number(values[0]) <= Number(had[0])
          : false;
      if (!ok) problems.push(`it sets ${name} to ${values.join(',')} where the workflow step has ${had.join(',')}`);
    }
  }
  for (const [name] of workflow.flags) {
    if (!local.flags.has(name) && !NEUTRAL_FLAGS.has(name)) problems.push(`it drops ${name}, which the workflow step has`);
  }
  for (const [name, value] of Object.entries(local.env)) {
    if (workflowEnv.all[name] !== value) problems.push(`it sets ${name}=${value}, which the workflow step does not`);
  }
  for (const [name, value] of Object.entries(workflowEnv.step)) {
    if (local.env[name] !== value) problems.push(`it drops ${name}=${value}, which the workflow step sets`);
  }
  for (const [name, value] of Object.entries(workflowEnv.all)) {
    if (/^npm_config_/i.test(name) && local.env[name] !== value && workflowEnv.step[name] === undefined) problems.push(`it drops ${name}=${value}, which the workflow sets`);
  }
  return problems;
}

/**
 * Commands that run another command: a package manager after one of these is invoked, but `analyzeCommand` sees only the
 * wrapper. (A shell reads its `-c` text as one token, so it is searched too.)
 */
const WRAPPER_EXECS = new Set([
  'sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'eval', 'xargs', 'sudo', 'doas', 'nohup', 'command', 'exec', 'builtin', 'env',
  'time', 'nice', 'ionice', 'timeout', 'stdbuf', 'corepack', 'script', 'setsid', 'chroot', 'su', 'runuser'
]);
/**
 * Commands whose arguments are data, so a package manager's name among them is not a package manager running. This is a
 * PROOF list, not a list of "commands that usually do not run things" (issue #828 round 5: it held `git`, and
 * `git rebase -x "npm test"`, `git bisect run`, `git submodule foreach`, `git -c alias.x='!npm test' x` run their argument
 * text). An entry stays only if it cannot execute text taken from its arguments under ANY option, on any common
 * implementation, and cannot store the text where a later line would run it. Everything else, named or not, "may execute its
 * arguments": a package-manager name inside it is a problem unless the configured command accounts for it.
 *
 * Removed in round 5, with the reason (the audit table is in the PR and in packages/development/tests/local-ci-data-commands.test.js):
 *   git (rebase -x, bisect run, submodule foreach, filter-branch, -c alias.x='!cmd', -c core.sshCommand, hooks), sort
 *   (--compress-program runs a program), grep (ugrep's --filter and --pre run commands, and `grep` is ugrep on some systems),
 *   tee (writes its input to a file a later line can run), export, set, unset and read (carry a name in a variable or in
 *   `set -- npm ci; "$@"` to a later line), and cp, mv, rm, chmod, touch, diff, date (data, but nothing here needs them to be
 *   data and each is one more claim to defend).
 */
const DATA_COMMANDS = new Set([
  'echo', 'printf', 'cat', 'which', 'type', 'ls', 'cd', 'mkdir', 'test', '[', 'true', 'false', ':', 'exit', 'sleep', 'head', 'tail', 'wc', 'pwd'
]);
/**
 * A package manager's name anywhere in a piece of text: whole word only (`npm-run-all`, `setup-node`, `node_modules`, `npmrc`
 * are not it), any case, whatever precedes it that is not a word character (a path separator, `=`, `$`, a quote, a paren). A
 * superset of what `analyzeCommand` calls a package-manager command, on purpose: this is the conservative test the workflow
 * step is judged by, so nothing the lenient parser failed to understand can fall out of the comparison unseen.
 */
const PM_MENTION = new RegExp(`(?<![A-Za-z0-9_-])(?:${[...PM_EXECUTABLES].join('|')})(?![A-Za-z0-9_-])`, 'i');
const PM_MENTION_ALL = new RegExp(PM_MENTION.source, 'gi');
const mentionsPm = (text) => PM_MENTION.test(text);
const countMentions = (text) => (text.match(PM_MENTION_ALL) || []).length;
/** Quotes and backslashes only join or split words, so the raw step is searched with them removed AND as written. */
const unquoted = (text) => text.replace(/['"\\]/g, '');
/** Commands that run text they are given: a name printed by `echo` and piped to one of these is a command, not a word. */
const SINK_EXECS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'eval', 'source', '.', 'xargs', 'parallel']);
/** What a token runs when the shell expands it: the text inside `$(...)` and backticks (not `${{ expr }}`, not words around them). */
const substitutions = (token) => [...token.matchAll(/\$\(([\s\S]*)\)/g), ...token.matchAll(/`([^`]*)`/g)].map((m) => m[1]);

/**
 * Whether a command redirects its output into a file other than the runner's own (`/dev/*`, `$GITHUB_*`, `&1`): text written
 * to a file can be run by a later line, so what `echo` or `cat <<EOF` writes there is not just a printed word.
 */
function writesFile(tokens) {
  return tokens.some((t, i) => {
    const m = /^\d*>>?(.*)$/.exec(t);
    if (!m) return false;
    const target = m[1] || tokens[i + 1] || '';
    return !/^(&|\/dev\/|\$\{?GITHUB_)/.test(target);
  });
}

/**
 * Reads the WORKFLOW step the way the configured command is read: every package-manager name in its raw text must be
 * accounted for, or it is a problem. There is no "the parser did not understand it, so skip it" here, because four rounds of
 * #828 were that one defect (a quote, a wrapper, a `$(`, a subshell). A name is accounted for in exactly three ways:
 *
 *   1. it is the executable of a command `analyzeCommand` read in full (`npm ci`, `time npm ci`, `{ npm ci; }`, `A=b npm ci`,
 *      `./node_modules/.bin/npm ci`): returned in `commands` to be compared with the configured step;
 *   2. it is DATA: an argument of a command that only prints, tests or moves it (`echo`, `git commit -m`, `cd`, `cat <<EOF`) or
 *      text after a `#`, and nothing in the step can run text (no pipe, no shell, eval, source or xargs, no output written to a
 *      file): `echo "npm ci" | sh` is a command, `echo npm` is a word;
 *   3. it was reported.
 *
 * Anything else that names a package manager (a subshell `(npm ci)`, `$(npm ci)`, backticks, `bash -c '...'`, `xargs npm ci`,
 * `sudo`, an operand, a here-document a shell reads, a name the parser dropped) is a problem. Last, the names counted in the
 * raw text must equal the names found in the commands, here-documents and comments read from it: a name that fell out of the
 * tokenisation, wherever it went, is reported. What no text check can see (a name built in a variable, an alias, a script that
 * runs one) stays the config author's declaration and is not claimed.
 */
function readWorkflowStep(wf, raw) {
  const problems = [];
  const commands = [];
  const sink = wf.unsafe.includes('a pipe') || wf.segments.some((t) => {
    const c = analyzeCommand(t, { skipLeaders: true });
    return c !== null && SINK_EXECS.has(c.exec);
  });
  wf.segments.forEach((tokens, index) => {
    const command = analyzeCommand(tokens, { skipLeaders: true });
    const owned = wf.heredocs.filter((h) => h.owner === index);
    // a name inside `$(...)`, backticks or a process substitution `<(...)` / `>(...)` is run, wherever the token sits
    const expands = tokens.some((t) => substitutions(t).some(mentionsPm) || (/[<>]\(/.test(t) && mentionsPm(t)));
    const fed = owned.some((h) => mentionsPm(h.body)); // a name in the here-document this command reads
    if (command && PM_EXECUTABLES.has(command.exec) && !expands && !fed) { commands.push(command); return; } // read in full
    if (!expands && !fed && !tokens.some(mentionsPm)) return; // this command names no package manager
    const isData = command !== null && DATA_COMMANDS.has(command.exec) && !WRAPPER_EXECS.has(command.exec);
    if (isData && !expands && !sink && !writesFile(tokens)) return; // printed, tested or moved (or read as a here-document by `cat`), and nothing here executes text
    const shown = command ? command.exec : tokens.join(' ');
    const why = isData && sink ? ' (the step also pipes to or runs a shell, so printed text may be executed)' : isData && writesFile(tokens) ? ' (it writes the text to a file, which a later line may run)' : '';
    problems.push(`the workflow step runs \`${shown}\`, which hides a package-manager command this check cannot read${why}`);
  });
  if (wf.heredocs.some((h) => h.owner >= wf.segments.length && mentionsPm(h.body))) {
    problems.push('the workflow step has a here-document naming a package manager that no command reads');
  }
  const seen = countMentions(wf.segments.map((t) => t.join(' ')).join('\n'))
    + wf.heredocs.reduce((n, h) => n + countMentions(h.body), 0)
    + wf.comments.reduce((n, c) => n + countMentions(c), 0);
  const written = Math.max(countMentions(raw), countMentions(unquoted(raw)));
  if (written > seen) problems.push(`the workflow step names a package manager ${written - seen} more time(s) than any command read from it, so one was lost in reading it`);
  return { commands, problems: [...new Set(problems)] };
}

/**
 * Why `localCmd` is not an acceptable equivalent of the workflow step's `run`; [] when it is. `env` is the step's, job's and
 * workflow's `env:` mappings.
 *
 * The answer is a problem unless the two were compared and match, or the step is PROVEN irrelevant. The one early return that
 * says "no problems" is the second, and it proves exactly this: `readWorkflowStep` accounted for every package-manager name in
 * the step's raw text (none at all, or only as data: a printed word, a comment) and found no command to compare. A step that
 * cannot be tokenised, or that names a package manager anywhere this check could not read as a command, is a problem, because
 * a stricter command can sit behind exactly that text.
 */
function equivalenceProblems(workflowRun, localCmd, env = {}) {
  const wf = parseShellCommand(workflowRun);
  if (wf.error) return [`the workflow step cannot be read (${wf.error}), so nothing can be compared with it`];
  const local = parseShellCommand(localCmd, { strict: true });
  const { commands: wfCommands, problems: hidden } = readWorkflowStep(wf, String(workflowRun));
  // PROVEN IRRELEVANT: every package-manager name in the step is accounted for as data or absent, and no command is left to compare.
  if (wfCommands.length === 0 && hidden.length === 0) return [];
  // A name that could not be read as a command: reported, and there is no command to hold the configured one to.
  if (wfCommands.length === 0) return hidden;
  if (local.error) return [...hidden, `the command cannot be read (${local.error})`];
  const problems = [...hidden, ...local.unsafe.map((u) => `it contains ${u}, which can hide a failure`)];
  const localCommands = local.segments
    .map((tokens) => { const c = analyzeCommand(tokens); return c && PM_EXECUTABLES.has(c.exec) ? { ...c, expanded: tokens.some(isExpanded) } : null; })
    .filter(Boolean);
  const asEnv = (obj) => Object.fromEntries(Object.entries(obj || {}).filter(([, v]) => ['string', 'number', 'boolean'].includes(typeof v)).map(([k, v]) => [k, String(v)]));
  const inherited = { ...asEnv(env.workflow), ...asEnv(env.job), ...asEnv(env.step) };
  for (const w of wfCommands) {
    const sameExec = localCommands.filter((l) => l.exec === w.exec && l.positionals[0] === w.positionals[0]);
    const exact = sameExec.filter((l) => JSON.stringify(l.positionals) === JSON.stringify(w.positionals));
    const candidates = exact.length > 0 ? exact : sameExec;
    const shown = `${w.exec} ${w.positionals.join(' ')}`.trim();
    if (candidates.length === 0) { problems.push(`it runs no \`${shown}\``); continue; }
    const workflowEnv = { all: { ...inherited, ...w.env }, step: { ...asEnv(env.step), ...w.env } };
    const tries = candidates.map((l) => (l.expanded ? ['it uses $ or backtick expansion'] : commandProblems(w, l, workflowEnv)));
    if (tries.some((p) => p.length === 0)) continue;
    for (const p of tries[0]) problems.push(`\`${shown}\`: ${p}`);
  }
  return problems;
}

/**
 * Pure: compare the REQUIRED steps of the approval-set workflow jobs with the
 * steps the runner actually runs.
 *
 *   workflows:  [{file, doc}]  parsed workflow files (doc = parsed YAML)
 *   approvalSet.workflows: [{file, jobs:[{id}]}]
 *   runnable:   [{name, cmd}]  ci:local steps + configured extra steps
 *   equivalents:[{workflowStep, runs}]  workflowStep (label or run text) is
 *               covered by the runnable step named `runs`
 *   ignoredActions: actions the runner supplies itself (checkout, setup-node)
 *   excludedSteps: [{workflow, job, step, reason}] steps that cannot run locally
 *               and are recorded as deliberately excluded (AC-009-3). Matched by
 *               workflow file + job id + step label, so a same-named step in
 *               another job is NOT excluded.
 *
 * A workflow step is mirrored if its `run` text equals a runnable command, or an
 * equivalents entry maps it to an existing runnable step. Any other step (an
 * unsupported action, a run command nobody runs) is unmirrored.
 * Returns [{workflow, job, step, reason}].
 */
function findUnmirroredSteps({ workflows, approvalSet, runnable, equivalents = [], ignoredActions = DEFAULT_IGNORED_ACTIONS, excludedSteps = [] }) {
  const ignored = new Set(ignoredActions.map((a) => a.toLowerCase()));
  const byCmd = new Set(runnable.map((r) => normalizeCmd(r.cmd)));
  const byName = new Set(runnable.map((r) => r.name));
  const cmdOf = new Map(runnable.map((r) => [r.name, r.cmd]));
  const unmirrored = [];
  const parsed = new Map(workflows.map((w) => [w.file, w.doc]));

  for (const wf of approvalSet.workflows || []) {
    const doc = parsed.get(wf.file);
    for (const job of wf.jobs || []) {
      const jobDef = isObject(doc) && isObject(doc.jobs) ? doc.jobs[job.id] : undefined;
      if (!isObject(jobDef) || !Array.isArray(jobDef.steps)) {
        unmirrored.push({ workflow: wf.file, job: job.id, step: '(job not found or has no steps)', reason: 'workflow job cannot be read' });
        continue;
      }
      for (const step of jobDef.steps) {
        if (!isObject(step)) {
          unmirrored.push({ workflow: wf.file, job: job.id, step: '(malformed step)', reason: 'step is not a mapping' });
          continue;
        }
        const label = stepLabel(step);
        if (excludedSteps.some((x) => isObject(x) && x.workflow === wf.file && x.job === job.id && x.step === label)) continue;
        if (typeof step.uses === 'string' && ignored.has(actionName(step.uses))) continue;
        if (typeof step.run === 'string' && byCmd.has(normalizeCmd(step.run))) continue;
        const eq = equivalents.find(
          (e) => isObject(e) && (e.workflowStep === label || (typeof step.run === 'string' && normalizeCmd(e.workflowStep) === normalizeCmd(step.run)))
        );
        const weaker = eq && byName.has(eq.runs) && typeof step.run === 'string'
          ? equivalenceProblems(step.run, cmdOf.get(eq.runs), { workflow: isObject(doc) ? doc.env : undefined, job: jobDef.env, step: step.env })
          : [];
        if (eq && byName.has(eq.runs) && weaker.length === 0) continue;
        unmirrored.push({
          workflow: wf.file,
          job: job.id,
          step: label,
          reason: !eq
            ? 'no configured step mirrors it'
            : weaker.length > 0
              ? `equivalent step "${eq.runs}" is not at least as strict as the workflow step: ${weaker.join('; ')}`
              : `equivalent step "${eq.runs}" is not in the configured step list`,
        });
      }
    }
  }
  return unmirrored;
}

/** Required Node majors: union of numeric `node-version` matrix values in the approval set. */
function requiredNodeVersions(approvalSet) {
  const set = new Set();
  for (const c of approvalSet.checks || []) {
    const v = isObject(c.matrix) ? c.matrix['node-version'] : undefined;
    const n = Number(v);
    if (v !== undefined && Number.isInteger(n) && n > 0) set.add(n);
  }
  return [...set].sort((a, b) => a - b);
}

/**
 * The longest one run can take inside its own limits: every required Node version runs `node --version`, then every
 * trusted step, and each command is cut off after DEFAULT_STEP_TIMEOUT_MS (a step after `stepTimeoutMs` when given).
 * There is no run-level deadline, and the clone and the Node download have no timeout, so this is what the step limits
 * allow, not a cap on the whole run. Whoever waits for a run (the gate lock) sizes its patience from it.
 */
function worstCaseMs(approvalSet, options) {
  const perStep = options && Number.isFinite(options.stepTimeoutMs) && options.stepTimeoutMs > 0 ? options.stepTimeoutMs : DEFAULT_STEP_TIMEOUT_MS;
  const steps = approvalSet && Array.isArray(approvalSet.steps) ? approvalSet.steps.length : 0;
  const one = requiredNodeVersions(approvalSet || {}).length * (DEFAULT_STEP_TIMEOUT_MS + steps * perStep);
  // The baseline comparison runs the same steps once more at the base commit, still under the same lock.
  return approvalSet && approvalSet.tolerateBaselineFailures === true ? 2 * one : one;
}

/* --------------------------------------------------------------- reporting */

function tail(text, secretValues) {
  // Redact BEFORE cutting: a secret that straddles the cut point would otherwise leave a prefix or suffix of itself.
  const t = redact(String(text || ''), secretValues || []).trim();
  return t.length > OUTPUT_TAIL ? `...${t.slice(-OUTPUT_TAIL)}` : t;
}

/**
 * Failing-test evidence for the head of a step-failure report. The tail alone can be all noise (hundreds of warnings
 * from passing tests), so for jest output lead with the distinct `FAIL <path>` lines (at most EVIDENCE_MAX_FAILS shown,
 * each cut for display at EVIDENCE_LINE_MAX chars, then `... and N more`) and the first `●` failure block (at most
 * EVIDENCE_BLOCK_MAX chars; jest's `● Console` headers, printed by passing suites that log, are not failure blocks and
 * are skipped). Other tools: ''. Dedupe is on the full line with a Set and only the shown lines are kept, so cost is
 * linear in the output. The input must already be redacted (see failureReport). Best-effort: it never throws and never
 * touches a verdict. Size is bounded by construction: 10 x 201 + one "more" line + 400 + headers, plus the tail.
 */
const EVIDENCE_MAX_FAILS = 10;
const EVIDENCE_LINE_MAX = 200;
const EVIDENCE_BLOCK_MAX = 400;

function failureEvidence(text) {
  try {
    const src = String(text || '').replace(/\u001b\[[0-9;]*m/g, '');
    const seen = new Set();
    const shown = [];
    for (const m of src.matchAll(/^[ \t]*FAIL[ \t]+(\S.*)$/gm)) {
      const full = m[1].trim();
      if (seen.has(full)) continue;
      seen.add(full);
      if (shown.length < EVIDENCE_MAX_FAILS) shown.push(`FAIL ${full}`.slice(0, EVIDENCE_LINE_MAX));
    }
    const bullet = /^[ \t]*●(?! Console\b).*$/m.exec(src);
    if (seen.size === 0 && !bullet) return '';
    const parts = [];
    if (seen.size) {
      if (seen.size > shown.length) shown.push(`... and ${seen.size - shown.length} more FAIL line(s)`);
      parts.push(shown.join('\n'));
    }
    if (bullet) parts.push(src.slice(bullet.index).trim().slice(0, EVIDENCE_BLOCK_MAX));
    return `failing tests (extracted):\n${parts.join('\n\n')}\n--- output tail ---\n`;
  } catch {
    return '';
  }
}

/**
 * The identities of the failing tests in a jest step's output, for the baseline comparison, or null when they cannot be
 * told apart (no `FAIL <file>` line, a suite that failed to run, a failing file with no `●` block, no blocks at all, or
 * failure blocks that do not account for jest's own failed-test count). An id is `<file> :: <test title>` taken from jest's
 * `●` blocks under the `FAIL <file>` header they follow; the summary jest repeats at the end yields the same ids and the
 * Set drops them. The slow-suite suffix jest appends to a FAIL line (` (5.2 s)`) is not part of the file name, so the same
 * red test has the same id on every run. The ids must add up: the `Tests: N failed` lines (one per jest run, so one per
 * workspace of an `npm test` that spans several) must total exactly the number of distinct ids. A test title that two
 * workspaces share, a block that was cut off, or a jest run that printed no summary therefore make the output unclassifiable.
 * The input must already be redacted. Never throws. Fail closed: null means "cannot classify", and the caller then treats
 * the failure as the head's own.
 */
function failingTestIds(text) {
  try {
    const src = String(text || '').replace(/\u001b\[[0-9;]*m/g, '');
    const ids = new Set();
    const filesWithBlocks = new Set();
    const failFiles = new Set();
    let current = null;
    let reportedFailed = 0;
    for (const line of src.split('\n')) {
      const f = /^[ \t]*FAIL[ \t]+(\S.*?)(?:[ \t]+\(\d+(?:\.\d+)?[ \t]*m?s\))?[ \t]*$/.exec(line);
      if (f) {
        current = f[1];
        failFiles.add(current);
        continue;
      }
      const t = /^[ \t]*Tests:[ \t].*?\b(\d+) failed\b/.exec(line);
      if (t) {
        reportedFailed += Number(t[1]);
        continue;
      }
      const b = /^[ \t]*●[ \t]+(\S.*?)[ \t]*$/.exec(line);
      if (!b || /^Console\b/.test(b[1])) continue;
      if (/^Test suite failed to run\b/.test(b[1]) || current === null) return null;
      ids.add(`${current} :: ${b[1]}`);
      filesWithBlocks.add(current);
    }
    if (ids.size === 0 || failFiles.size === 0) return null;
    for (const file of failFiles) if (!filesWithBlocks.has(file)) return null;
    if (reportedFailed !== ids.size) return null;
    return [...ids].sort();
  } catch {
    return null;
  }
}

/**
 * Jest's own report, and the npm wrapper around it, as lines. Matched case-sensitively and exactly, because a tool that
 * merely prints a line that starts with `fail`, `Pass` or `FAIL:` must not be taken for jest:
 *   - a header: `PASS|FAIL|RUNS <path>` (optionally a project name first, optionally jest's ` (5.2 s)` suffix), where the
 *     path token has a `/` or a `.`, so `FAIL: schema drift` and `FAIL schema drift in api.json` are not headers;
 *   - the end summary (`Test Suites:`, `Tests:`, `Snapshots:`, `Time:`, `Ran all test suites`, `Summary of all failing tests`);
 *   - npm's `> pkg@1 test` echo and its `npm warn` / `npm notice` lines.
 * Indented lines are jest's only INSIDE a block (see residualSignals), never on their own.
 */
const JEST_HEADER = /^(?:PASS|FAIL|RUNS)[ \t]+(?:\S+[ \t]+)?\S*[/.]\S*(?:[ \t]+\(\d+(?:\.\d+)?[ \t]*m?s\))?[ \t]*$/;
const ACCOUNTED_LINE = /^(?:(?:Test Suites|Tests|Snapshots|Time):|Ran all test suites|Summary of all failing tests|> |npm (?:warn|notice)\b)/;
const STRONG_SIGNAL = /^(?:npm (?:ERR!|error)\b|Jest:|✖)/;

/**
 * The lines of a failed step's output that the jest failure blocks do NOT account for, for the baseline comparison: the
 * caller requires every one at the head to be present at the base too, so a failure the parser does not recognise (a workspace
 * whose command died, a linter, a coverage threshold, any other line shape, indented or not) is the head's own. Fail closed by
 * construction: it does not look for known-bad shapes, it takes every line that is not known jest report.
 *
 * What is accounted for: blank lines; the lines ACCOUNTED_LINE and JEST_HEADER name; and an indented line that sits INSIDE a
 * jest block, meaning it follows a jest header, a `●` failure header or the summary with no unindented non-jest line in between
 * (a failure block's code frame, a stack trace, a `console.log` block). An unindented line that jest does not print ends the
 * block, so an indented error after it is compared like any other line.
 *
 * Two kinds of residue, both normalised so that two runs of the same failure compare equal: a clone path (the commit SHA), a run
 * timestamp (npm names its debug log by one) and whitespace in both; and, for the lines that are not an `npm error`, `Jest:` or
 * `✖` line, digit runs too (a count, a duration, a port). The strong lines keep their digits, because "2 problems" and
 * "5 problems" are different failures. Input must already be redacted; never throws.
 */
function residualSignals(text) {
  try {
    const src = String(text || '').replace(/\u001b\[[0-9;]*m/g, '');
    const out = new Set();
    let inBlock = false;
    for (const raw of src.split('\n')) {
      if (raw.trim() === '') continue;
      const indented = /^\s/.test(raw);
      const strong = STRONG_SIGNAL.test(raw.trim());
      if (!strong) {
        if (!indented && (JEST_HEADER.test(raw) || ACCOUNTED_LINE.test(raw))) {
          inBlock = !/^> |^npm /.test(raw);
          continue;
        }
        if (indented && /^\s*●\s/.test(raw)) {
          inBlock = true;
          continue;
        }
        if (indented && inBlock) continue;
      }
      inBlock = false;
      let line = raw
        .trim()
        .replace(/[0-9a-f]{40}/gi, '<sha>')
        .replace(/\d{4}-\d{2}-\d{2}[T_ ][0-9_:.\-]*Z?/g, '<time>')
        .replace(/\s+/g, ' ');
      if (!strong) line = line.replace(/\d+/g, '#');
      if (line !== '') out.add(line);
    }
    return [...out].sort();
  } catch {
    return ['<unreadable>'];
  }
}

/** The report text for a failed step: redact once, then the extracted evidence, then the tail. */
function failureReport(stdout, stderr, secretValues) {
  const clean = redact(`${stdout}\n${stderr}`, secretValues);
  return `${failureEvidence(clean)}${tail(clean)}`;
}

/** A failing step's retained output is capped: a runaway test must not fill the disk. */
const FAILURE_LOG_MAX = 2 * 1024 * 1024;

/**
 * Keep the FULL output of a failing step so the cause can be read later; the report itself leads with the extracted failing tests and then
 * a short tail, which for a long test run is just the last passing lines. The file name is built from the commit SHA, an integer Node major and
 * the step name reduced to [A-Za-z0-9._-], never from anything else the head controls. The text is run through the same
 * redaction as the report (with the secret values known NOW), capped, and written owner-only. Writing a log must never
 * change a verdict, so any problem returns null instead of throwing.
 */
function writeFailureLog({ dir, sha, major, stepName, cmd, status, stdout, stderr, secretValues }) {
  try {
    if (typeof dir !== 'string' || dir === '') return null;
    const safeStep = String(stepName || 'step').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 60) || 'step';
    const safeSha = /^[0-9a-fA-F]{7,64}$/.test(String(sha)) ? String(sha) : 'unknown';
    const node = Number.isInteger(major) ? major : 0;
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = path.join(dir, `${safeSha.slice(0, 12)}-node${node}-${safeStep}.log`);
    let body = `step: ${stepName}\nnode: ${node}\ncommit: ${sha}\nexit: ${status}\ncommand:\n${cmd}\n\n----- stdout -----\n${stdout || ''}\n\n----- stderr -----\n${stderr || ''}\n`;
    body = redact(body, secretValues);
    if (body.length > FAILURE_LOG_MAX) body = `${body.slice(0, FAILURE_LOG_MAX)}\n[truncated at ${FAILURE_LOG_MAX} characters]\n`;
    fs.writeFileSync(file, body, { mode: 0o600 });
    return file;
  } catch (_e) {
    return null;
  }
}

/**
 * Inherited variables whose NAME looks like a credential. Their VALUES (length
 * >= MIN_SECRET_LENGTH) are redacted from everything the runner returns.
 */
const SECRET_NAME_RE = /TOKEN|SECRET|KEY|PASSWORD|CREDENTIAL|AUTH/i;
const MIN_SECRET_LENGTH = 6;

/**
 * The only inherited variables a step sees. The rest of the maintainer's environment stays behind: GH_TOKEN, GITHUB_TOKEN,
 * GH_ENTERPRISE_TOKEN, GITHUB_ENTERPRISE_TOKEN, GITLAB_TOKEN, NPM_TOKEN, NODE_AUTH_TOKEN, SSH_AUTH_SOCK, GIT_ASKPASS,
 * SSH_ASKPASS, GH_HOST, GH_CONFIG_DIR, XDG_*, AWS_* and every other variable are NOT passed on. TMPDIR is on the list (the
 * list is pinned equal to the baseline run's in lib/review-prepare-runtime.js) but is always overridden by the scratch dir's own
 * tmp dir (buildStepEnv), so the maintainer's value never reaches a step. The configured secrets are the one deliberate
 * exception: the maintainer names them.
 *
 * A step is the PR head's code and runs as the maintainer's OS user, so this isolates what a step INHERITS; it is not a
 * sandbox. It closes: a credential handed down through the environment, gh's, git's and the XDG tools' config, cache and
 * data directories (all scratch, see prepareScratch), a bare `gh` (it resolves to a stub that refuses), and processes a
 * step leaves running when the run ends (reapLeftovers). It does NOT close: head code that learns the real home
 * (os.userInfo().homedir, getent) or names a credential file by absolute path, the macOS keychain (`security`,
 * git-credential-osxkeychain), a child that scrubs its environment AND leaves the process group, or any other credential
 * store the maintainer's user can read. HOME redirection is not a boundary. A sandbox (sandbox-exec, bwrap/unshare), another
 * OS user or a container for the steps, or a status-posting identity the steps cannot reach would be one; none is done here.
 * Each run gets a fresh scratch HOME, so a step cannot rewrite ~/.gitconfig, ~/.npmrc or shell profiles (which outlive the
 * run); the npm cache is pointed back at the maintainer's real cache so installs stay warm (npm verifies cache entries by
 * integrity hash).
 */
const ENV_ALLOWLIST = ['USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'TERM', 'TMPDIR', 'NODE_OPTIONS'];

/** In every step's environment; the value is a fresh random id per run. reapLeftovers finds the run's processes by it. */
const RUN_MARKER_VAR = 'ENSEMBLE_LOCAL_CI_RUN';

/**
 * Name prefix of the per-run scratch HOME. Keep it short: a step's TMPDIR is `<scratch HOME>/tmp`, and tools that bind a Unix
 * socket under TMPDIR (kata's server: `$TMPDIR/kata-<uid>/<12 hex>/<name>.sock`) fail with "bind: invalid argument" on macOS,
 * where a socket path may be at most 103 characters and `os.tmpdir()` is already 49 (`/var/folders/xx/<28>/T`).
 */
const SCRATCH_HOME_PREFIX = 'lc-';

/** What a bare `gh` resolves to inside a step (see prepareScratch): it never runs the maintainer's gh. */
const GH_STUB = `#!/bin/sh
echo "gh: refused. The local CI gate does not give the PR head's code its GitHub credential, so a gate step cannot run the maintainer's gh." >&2
exit 127
`;

/** Create `p` owner-only. The mode is set again after the mkdir so the umask cannot widen or narrow it. */
function ownerDir(p) {
  fs.mkdirSync(p, { mode: 0o700 });
  fs.chmodSync(p, 0o700);
  return p;
}

/**
 * Lay out the per-run scratch dir `home` (made by mkdtemp) that the steps get as HOME. Everything a tool looks up under a
 * home directory lives INSIDE it, each directory owner-only: gh's config dir, the XDG dirs and a tmp dir. The shadow dir
 * holds ONE executable, a `gh` that refuses; buildStepEnv puts it on PATH ahead of the maintainer's PATH.
 */
function prepareScratch(home) {
  const xdgConfigHome = ownerDir(path.join(home, '.config'));
  const ghConfigDir = ownerDir(path.join(xdgConfigHome, 'gh'));
  const xdgCacheHome = ownerDir(path.join(home, '.cache'));
  const local = ownerDir(path.join(home, '.local'));
  const xdgDataHome = ownerDir(path.join(local, 'share'));
  const xdgStateHome = ownerDir(path.join(local, 'state'));
  const tmpDir = ownerDir(path.join(home, 'tmp'));
  const shadowDir = ownerDir(path.join(home, 'shadow-bin'));
  const stub = path.join(shadowDir, 'gh');
  fs.writeFileSync(stub, GH_STUB);
  fs.chmodSync(stub, 0o755);
  return { home, xdgConfigHome, ghConfigDir, xdgCacheHome, xdgDataHome, xdgStateHome, tmpDir, shadowDir };
}

function inheritedSecretValues(env) {
  const out = [];
  for (const [name, value] of Object.entries(env || {})) {
    if (SECRET_NAME_RE.test(name) && typeof value === 'string' && value.length >= MIN_SECRET_LENGTH) out.push(value);
  }
  return out;
}

function buildStepEnv({ env, secrets, binDir, scratch, marker, gitBash, isWindows }) {
  const stepEnv = {};
  for (const name of ENV_ALLOWLIST) if (typeof env[name] === 'string') stepEnv[name] = env[name];
  const realCache = typeof env.npm_config_cache === 'string' && env.npm_config_cache
    ? env.npm_config_cache
    : isWindows && env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, 'npm-cache')
      : typeof env.HOME === 'string' && env.HOME ? path.join(env.HOME, '.npm') : null;
  if (realCache) stepEnv.npm_config_cache = realCache;
  // The configured secrets are the maintainer's explicit choice. They come BEFORE what follows, so a secret can never
  // undo the scratch HOME, the empty git configuration or the marker.
  Object.assign(stepEnv, secrets);
  stepEnv.HOME = scratch.home;
  stepEnv.GH_CONFIG_DIR = scratch.ghConfigDir;
  stepEnv.XDG_CONFIG_HOME = scratch.xdgConfigHome;
  stepEnv.XDG_CACHE_HOME = scratch.xdgCacheHome;
  stepEnv.XDG_DATA_HOME = scratch.xdgDataHome;
  stepEnv.XDG_STATE_HOME = scratch.xdgStateHome;
  stepEnv.TMPDIR = scratch.tmpDir;
  stepEnv.GIT_CONFIG_GLOBAL = os.devNull;
  stepEnv.GIT_CONFIG_SYSTEM = os.devNull;
  stepEnv.GIT_CONFIG_NOSYSTEM = '1';
  stepEnv.GIT_TERMINAL_PROMPT = '0';
  stepEnv.GH_PROMPT_DISABLED = '1';
  stepEnv.GH_NO_UPDATE_NOTIFIER = '1';
  stepEnv[RUN_MARKER_VAR] = marker;
  stepEnv.CI = 'true';
  // binDir (the pinned Node) first, then the dir whose only content is the refusing `gh`, then the maintainer's PATH
  // UNCHANGED: the steps need the maintainer's toolchain, and dropping entries would add no security (an absolute path still works).
  let dirs = [binDir, scratch.shadowDir];
  if (isWindows) {
    const { variables, dirs: winDirs } = windows.windowsStepEnv({ scratch, nodeDir: windows.nodeOnly(binDir, scratch.home), shadowDir: scratch.shadowDir, gitBash });
    for (const name of ['Roaming', 'Local']) fs.mkdirSync(path.join(scratch.home, 'AppData', name), { recursive: true });
    Object.assign(stepEnv, variables);
    dirs = winDirs;
  }
  stepEnv.PATH = [...dirs, env.PATH || env.Path || ''].join(path.delimiter);
  return stepEnv;
}

/* ------------------------------------------------------- leftover processes */

/**
 * Is any process still in the group `pid` leads? Signal 0 only probes; EPERM means a member exists that we may not signal.
 * Asked when a step ends: a group is signalled at the end of the run ONLY if it was seen alive here, so a pid that was
 * recycled for an unrelated process in the meantime is never signalled blindly.
 */
function groupHasMembers(kill, pid) {
  try {
    kill(-pid, 0);
    return true;
  } catch (err) {
    return !!err && err.code === 'EPERM';
  }
}

/** Linux: the environment of every process whose /proc entry we may read, as [{pid, tokens}] (NUL separated, so exact). */
function readProcEnvirons(procDir = '/proc') {
  const out = [];
  for (const name of fs.readdirSync(procDir)) {
    if (!/^[0-9]+$/.test(name)) continue;
    let raw;
    try {
      raw = fs.readFileSync(path.join(procDir, name, 'environ'), 'latin1');
    } catch {
      continue; // another user's process, or one that exited meanwhile
    }
    out.push({ pid: Number(name), tokens: raw.split('\0').filter(Boolean) });
  }
  return out;
}

/** macOS: parse `ps -axww -E -o pid=,command=`, one process per line: the pid, then the command line, then the environment. */
function parsePsEnvironments(text) {
  const out = [];
  for (const line of String(text).split('\n')) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (m) out.push({ pid: Number(m[1]), tokens: m[2].split(/\s+/).filter(Boolean) });
  }
  return out;
}

/**
 * The environment of the current user's processes as [{pid, tokens}] (each token one whitespace/NUL separated word, so an
 * entry is matched whole); null where this platform has no way to list them (the sweep then does nothing).
 *   linux:  /proc/<pid>/environ.
 *   darwin: `ps -axww -E -o pid=,command=`. MEASURED on macOS 27.2: it prints the environment of processes that are not
 *           Apple platform binaries (Homebrew bash, node, ...) and NOTHING for Apple's own (/bin/sh, /bin/sleep,
 *           /usr/bin/perl, system python). The sweep cannot see those; the group kill still reaches them while they stay in
 *           the step's process group. Newlines in a value are printed as \012, so a process cannot forge another line.
 */
function listProcessEnvironments(platform = process.platform) {
  if (platform === 'linux') return readProcEnvirons('/proc');
  if (platform === 'darwin') {
    const r = spawnSync('/bin/ps', ['-axww', '-E', '-o', 'pid=,command='], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, timeout: 30 * 1000, killSignal: 'SIGKILL' });
    if (r.error || r.status !== 0) throw new Error(`ps could not list the processes (${r.error ? r.error.message : `exit ${r.status}`})`);
    return parsePsEnvironments(r.stdout);
  }
  return null;
}

/**
 * SIGKILL every process whose environment carries the whole token `ENSEMBLE_LOCAL_CI_RUN=<marker>`. A child that called
 * setsid() and was re-parented left the step's process group but kept the environment it inherited. NEVER throws (a
 * listing error or a kill error is swallowed: this is a courtesy, never a verdict), never signals pid <= 1 (kill(0) would hit
 * a whole group), the runner itself or its parent (`protect`), and matches the token WHOLE, not as a substring of another
 * entry or of another run's id. Returns how many processes it signalled.
 */
function sweepMarkedProcesses({ marker, list, kill, protect = [process.pid, process.ppid] }) {
  if (typeof marker !== 'string' || marker === '') return 0;
  const token = `${RUN_MARKER_VAR}=${marker}`;
  let processes;
  try {
    processes = list();
  } catch {
    return 0;
  }
  if (!Array.isArray(processes)) return 0;
  let killed = 0;
  for (const p of processes) {
    if (!isObject(p) || !Number.isInteger(p.pid) || p.pid <= 1 || protect.includes(p.pid)) continue;
    if (!Array.isArray(p.tokens) || !p.tokens.includes(token)) continue;
    try {
      kill(p.pid, 'SIGKILL');
      killed += 1;
    } catch {
      /* gone already, or not ours */
    }
  }
  return killed;
}

/**
 * The end of a run that started step processes: (a) SIGKILL the process group of every step process that still had a member
 * when its step ended, then (b) sweep the processes carrying the run's marker (the ones that left their group). A step that
 * exits normally keeps the background processes it started until HERE, so one that a step starts still serves the next. Both are a courtesy
 * against a detached child that would post a commit status after the gate's final one; a head that scrubs its child's
 * environment AND leaves the process group survives them. Never throws. Returns how many it killed (a group counts once,
 * however many processes it held).
 */
function reapLeftovers({ kill, listProcesses, marker, groups }) {
  let killed = 0;
  for (const pid of groups) {
    try {
      kill(-pid, 'SIGKILL');
      killed += 1;
    } catch {
      /* the group emptied since the step ended, or it is not ours */
    }
  }
  return killed + sweepMarkedProcesses({ marker, list: listProcesses, kill });
}

/** The trusted list must be a non-empty list of {name, cmd} with unique names. */
function validateSteps(steps) {
  if (!Array.isArray(steps) || steps.length === 0) return 'the trusted step list is missing or empty';
  const seen = new Set();
  for (const s of steps) {
    if (!isObject(s) || typeof s.name !== 'string' || s.name.trim() === '' || typeof s.cmd !== 'string' || s.cmd.trim() === '') {
      return 'every trusted step needs a non-empty name and cmd';
    }
    if (seen.has(s.name)) return `duplicate trusted step name "${s.name}"`;
    seen.add(s.name);
  }
  return null;
}

/* --------------------------------------------------------------------- run */

/**
 * Run the local CI gate for `headSha`.
 *
 * options:
 *   repoRoot       (required) the maintainer's repository
 *   headSha        (required) full 40-hex PR head commit
 *   approvalSet    (required) approvalSet from local-ci-config.validateConfig of the
 *                  MAINTAINER's config; approvalSet.steps is the trusted command list
 *                  [{name, cmd}] the runner executes itself, in order
 *   equivalents    [{workflowStep, runs}] workflow step -> trusted step name covering it
 *   ignoredActions actions the runner supplies (default checkout, setup-node)
 *   excludedSteps  [{workflow, job, step, reason}] steps recorded as not runnable locally
 *   secretNames    names of secrets steps need; values from secretsFile or env
 *   secretsFile    repo-relative gitignored file (default .ensemble/local-ci.secrets.env)
 *   env            the maintainer environment (default process.env); only ENV_ALLOWLIST, the configured secrets and what
 *                  buildStepEnv sets (scratch HOME, gh and XDG dirs, TMPDIR, an empty git config, CI, the run marker, PATH) reach a step
 *   remote         git remote to fetch a missing head from (default origin)
 *   staleMs, now   stale-clone threshold and clock
 *   keep           keep the clone (debugging only)
 *   failureLogDir  directory to keep the FULL output of each failing step (redacted with the report's secret
 *                  values, capped at 2 MB, owner-only); the report names the file. Off when omitted.
 *
 * Required Node versions come ONLY from the approval set matrices. Nothing from the
 * PR head is loaded or executed by the runner itself: head files are read as data
 * (workflow YAML) to detect drift, never as a step list or a verdict.
 */
const stepKey = (major, name) => `${major}:${name}`;
const FULL_SHA_RE = /^[0-9a-f]{40}$/i;

/**
 * Baseline-aware verdict. Called after the head's run when it failed and the base-ref config opted in
 * (`tolerate_baseline_failures`). Runs the same trusted steps at the BASE commit (a second clean clone, same gate lock) and
 * compares the failing tests of each failed step: a failure is `baseline` only when the step also failed at the base with the
 * same exit status and EVERY failing test id at the head is also failing there. Anything else is `introduced` and blocks.
 * It is skipped, and the run stays red, unless every failure of the run is a plain failed step with identifiable failing
 * tests (a tampered clone, an unmirrored step, a timeout or output nobody can parse is never tolerated), the base commit is
 * a full SHA different from the head, and the base run itself reached its steps (no clone, node or tamper failure).
 * Mutates `result` (moves tolerated failures to `result.baselineFailures`, recomputes `ok`) and returns true when it did.
 */
function classifyBaseline({ result, steps, opts, sha, stepInfo, injected, stepKey: keyOf }) {
  const baseSha = opts.baseSha;
  if (typeof baseSha !== 'string' || !FULL_SHA_RE.test(baseSha) || baseSha.toLowerCase() === String(sha).toLowerCase()) return false;
  if (result.failures.some((f) => f.kind !== 'step-failed')) return false;
  const headInfo = (f) => stepInfo.get(keyOf(f.node, f.step));
  if (result.failures.some((f) => { const i = headInfo(f); return !i || i.ids === null || !Number.isInteger(i.exit); })) return false;

  const baseInfo = new Map();
  const baseRun = runGate(
    { ...opts, headSha: baseSha, baseSha: undefined, baselineRun: true, stepInfoSink: baseInfo, failureLogDir: opts.baselineLogDir || opts.failureLogDir },
    injected
  );
  if (!baseRun || (baseRun.failures || []).some((f) => f.kind !== 'step-failed') || !Array.isArray(baseRun.nodes) || baseRun.nodes.length === 0) {
    result.baseline = { baseSha, tolerated: false, error: 'the base commit could not be run, so its failures are unknown' };
    return true;
  }

  const baselineFailures = [];
  const remaining = [];
  const report = [];
  for (const f of result.failures) {
    const h = headInfo(f);
    const b = baseInfo.get(keyOf(f.node, f.step));
    const baseIds = new Set(b && b.ids ? b.ids : []);
    const baseResidual = new Set(b && b.residual ? b.residual : []);
    const newResidual = (h.residual || []).filter((l) => !baseResidual.has(l));
    // A failing test the base does not share, and any output line the jest failure blocks do not account for (a lint error, a
    // coverage threshold, a workspace whose script died, any other line shape) that the base does not show, is the head's own.
    const introduced = b && b.ids && b.exit === h.exit ? [...h.ids.filter((id) => !baseIds.has(id)), ...newResidual.map((l) => `(not part of a jest failure) ${l}`)] : h.ids;
    report.push({ step: f.step, node: f.node, failing: h.ids.length, introduced: introduced.slice(0, 20), baselineLog: b ? b.log : null });
    if (introduced.length === 0) baselineFailures.push({ ...f, kind: 'baseline-failure', failing: h.ids, baselineLog: b.log, log: h.log });
    else remaining.push(f);
  }
  result.baseline = { baseSha, tolerated: remaining.length === 0, steps: report };
  if (baselineFailures.length === 0) return true;
  result.baselineFailures = baselineFailures;
  result.failures = remaining;
  for (const n of result.nodes) {
    for (const st of n.steps) {
      if (st.status === 'FAIL' && baselineFailures.some((f) => f.node === n.node && f.step === st.name)) st.baseline = true;
    }
    n.ok = executedMatches(n.steps, steps) && n.steps.every((x) => x.status === 'PASS' || x.baseline === true);
  }
  const versions = requiredNodeVersions(opts.approvalSet);
  result.ok = result.failures.length === 0 && result.nodes.length === versions.length && result.nodes.every((n) => n.ok);
  return true;
}

function runGate(options, injected) {
  const deps = { ...defaultDeps({ platform: injected && injected.platform }), ...(injected || {}) };
  const isWindows = deps.platform === 'win32';
  const opts = options || {};
  const sha = opts.headSha;
  const env = opts.env || process.env;
  const result = { ok: false, sha, failures: [], unmirrored: [], nodes: [], staleRemoved: [], clonePath: null };
  let secretValues = inheritedSecretValues(env);

  const fail = (kind, step, node, message) => {
    result.failures.push({ kind, step: step || null, node: node === undefined ? null : node, sha, message });
    result.ok = false;
  };
  const finish = () => redactDeep(result, secretValues);

  if (!opts.repoRoot || !isObject(opts.approvalSet) || !Array.isArray(opts.approvalSet.workflows)) {
    result.error = 'runGate requires repoRoot and a validated approvalSet';
    fail('invalid-input', null, undefined, result.error);
    return finish();
  }
  const repoRoot = path.resolve(opts.repoRoot);

  const steps = opts.approvalSet.steps;
  const stepsProblem = validateSteps(steps);
  if (stepsProblem) {
    result.error = `prerequisite missing: ${stepsProblem}`;
    fail('prerequisite', 'steps', undefined, result.error);
    return finish();
  }

  // Prerequisite: git.
  const gv = deps.git(['--version'], { cwd: repoRoot });
  if (gv.status !== 0) {
    result.error = `prerequisite missing: git is unavailable (${tail(gv.stderr, secretValues)})`;
    fail('prerequisite', 'git', undefined, result.error);
    return finish();
  }

  // Prerequisite on Windows: the shell the steps run in.
  let gitBash;
  try {
    if (deps.gitBash) gitBash = deps.gitBash();
  } catch (err) {
    result.error = `prerequisite missing: ${err.message}`;
    fail('prerequisite', 'bash', undefined, result.error);
    return finish();
  }

  // Secrets never come from a tracked file.
  let secrets;
  try {
    secrets = loadSecrets({ repoRoot, names: opts.secretNames || [], secretsFile: opts.secretsFile, env, deps });
  } catch (err) {
    result.error = err.message;
    fail('secrets', null, undefined, err.message);
    return finish();
  }
  secretValues = [...secretValues, ...Object.values(secrets)];

  // Clones left by a crashed earlier run (only sha-named dirs under the prefix).
  try {
    result.staleRemoved = sweepStaleClones({ repoRoot, maxAgeMs: opts.staleMs, now: opts.now });
  } catch (err) {
    result.error = `could not clean stale clones: ${err.message}`;
    fail('cleanup', null, undefined, result.error);
    return finish();
  }

  const clone = cloneAtSha({ repoRoot, sha, remote: opts.remote, deps });
  if (!clone.ok) {
    result.error = clone.error;
    fail('unfetchable-head', null, undefined, clone.error);
    return finish();
  }
  const dir = clone.dir;
  result.clonePath = dir;
  // Baseline of the clone's own git config, taken before any step runs; compared after (a step that sets core.fsmonitor,
  // core.hooksPath, core.sshCommand ... would otherwise change what later git calls in the clone execute).
  const configBefore = cloneGitConfig({ dir, deps });
  // Untracked files present before any step runs (a fresh clone has none). Output paths come from the base-ref config;
  // a caller that supplies none gets the defaults, never "everything is allowed".
  const untrackedBefore = untrackedFiles({ dir, deps });
  const outputPaths = Array.isArray(opts.approvalSet.outputPaths) ? opts.approvalSet.outputPaths : ['node_modules', 'coverage', '.cache', 'dist'];
  const outputFiles = Array.isArray(opts.approvalSet.outputFiles) ? opts.approvalSet.outputFiles : [];
  // A throwaway HOME outside the clone for the steps (see ENV_ALLOWLIST); removed after the run whatever happens.
  const scratchHome = fs.mkdtempSync(path.join(os.tmpdir(), SCRATCH_HOME_PREFIX));

  // The processes this run starts for its steps. `marker` is in every step's environment (see reapLeftovers). `stepGroups`
  // holds the process group of each step process that still had a member when its step ended. Only a process the runner's
  // own process runner started (it reports a pid) can carry the marker, so a fake runner that reports none starts none.
  const marker = crypto.randomBytes(16).toString('hex');
  // Failing steps' exit status, log file and failing-test ids by node and step: input to the baseline comparison. A nested
  // baseline run reports its own into `opts.stepInfoSink`.
  const stepInfo = opts.stepInfoSink instanceof Map ? opts.stepInfoSink : new Map();
  const stepGroups = new Set();
  let startedProcess = false;
  const runCmd = (cmd, runOpts) => {
    const r = deps.run(cmd, runOpts);
    const pid = r && r.pid;
    if (Number.isInteger(pid) && pid > 1 && pid !== process.pid && pid !== process.ppid) {
      startedProcess = true;
      if (groupHasMembers(deps.kill, pid)) stepGroups.add(pid);
    }
    return r;
  };

  // The evaluation never throws and always yields a snapshot of `result`. Cleanup runs AFTER it (below) and a cleanup
  // problem is merged into that result: a `finally` that removes a head-controlled tree can throw and would REPLACE the
  // result (round 4, R1: the failure was lost and nothing was published).
  const evaluate = () => {
    try {
      // Read the REQUIRED workflows at the PR head as DATA and compare with the
      // trusted list. The head can only make this stricter.
      const workflows = [];
      const realDir = fs.realpathSync(dir);
      for (const wf of opts.approvalSet.workflows) {
        let doc;
        try {
          // The head controls what this path resolves to (a committed symlink, or a symlinked parent directory).
          // Resolve it and refuse anything that leaves the clone, so a head cannot make the gate read, and treat
          // as its own workflow, a file from the maintainer's disk.
          const real = fs.realpathSync(path.join(dir, wf.file));
          if (real !== realDir && !real.startsWith(realDir + path.sep)) {
            fail('unreadable-workflow', wf.file, undefined, `workflow ${wf.file} resolves outside the clone (symlink); refusing to read it`);
            doc = undefined;
          } else if (!fs.statSync(real).isFile()) {
            fail('unreadable-workflow', wf.file, undefined, `workflow ${wf.file} is not a regular file at the PR head`);
            doc = undefined;
          } else {
            doc = yaml.load(fs.readFileSync(real, 'utf8'));
          }
        } catch (err) {
          doc = undefined;
        }
        workflows.push({ file: wf.file, doc });
      }
      // A baseline run (the base commit, run only to compare failing tests) is not attested: the base's workflows are not the
      // head's, and the head's own run already compared them.
      result.unmirrored = opts.baselineRun === true ? [] : findUnmirroredSteps({
        workflows,
        approvalSet: opts.approvalSet,
        runnable: steps,
        equivalents: opts.equivalents,
        ignoredActions: opts.ignoredActions,
        excludedSteps: opts.excludedSteps,
      });
      for (const u of result.unmirrored) {
        fail('unmirrored-step', u.step, undefined, `required workflow step "${u.step}" (${u.workflow} job ${u.job}) is not mirrored: ${u.reason}`);
      }
      if (result.unmirrored.length > 0) return finish();

      const versions = requiredNodeVersions(opts.approvalSet);
      if (versions.length === 0) {
        fail('node-version', null, undefined, 'no required Node versions are configured; refusing to run on the machine default');
        return finish();
      }

      // The steps' scratch HOME, gh and XDG directories and the refusing `gh`; a failure here is a runner-error (catch below).
      const scratch = prepareScratch(scratchHome);
      if (isWindows) windows.refuseGh(scratch.shadowDir, gitBash);

      for (const major of versions) {
        const node = { node: major, ok: false, steps: [] };
        result.nodes.push(node);

        let binDir;
        try {
          binDir = deps.resolveNodeBinDir(major);
        } catch (err) {
          fail('node-version', null, major, `required Node ${major} cannot be provided: ${err.message}`);
          continue;
        }
        const stepEnv = buildStepEnv({ env, secrets, binDir, scratch, marker, gitBash, isWindows });

        const ver = runCmd('node --version', { cwd: dir, env: stepEnv });
        const reported = ver.status === 0 ? /^v(\d+)\./.exec(ver.stdout.trim()) : null;
        if (!reported || Number(reported[1]) !== major) {
          fail('node-version', null, major, `required Node ${major} is not what ran (got ${tail(ver.stdout, secretValues) || 'no version'}); not counting it`);
          continue;
        }

        // Every trusted command is run by the runner; the verdict is its exit status.
        for (const s of steps) {
          const r = runCmd(s.cmd, { cwd: dir, env: stepEnv, timeoutMs: opts.stepTimeoutMs });
          if (r.status === 0 && !r.timedOut) {
            node.steps.push({ name: s.name, status: 'PASS' });
          } else {
            node.steps.push({ name: s.name, status: 'FAIL' });
            const logFile = opts.failureLogDir
              ? writeFailureLog({ dir: opts.failureLogDir, sha, major, stepName: s.name, cmd: s.cmd, status: r.status, stdout: r.stdout, stderr: r.stderr, secretValues })
              : null;
            const why = r.timedOut
              ? `step ${s.name} timed out after ${Math.round((opts.stepTimeoutMs || DEFAULT_STEP_TIMEOUT_MS) / 1000)}s (hung?)`
              : `step "${s.name}" failed on Node ${major} at ${sha} (exit ${r.status})`;
            fail('step-failed', s.name, major, `${why}${logFile ? `; full output: ${logFile}` : ''}: ${failureReport(r.stdout, r.stderr, secretValues)}`);
            // Kept for the baseline comparison only (never part of the result): a timed-out step has no usable output.
            // Only when the comparison can happen (opted in, or this IS the base run): parsing a large output costs time a
            // plain gate run never needs to spend.
            if (opts.baselineRun === true || opts.approvalSet.tolerateBaselineFailures === true) {
              const clean = redact(`${r.stdout}\n${r.stderr}`, secretValues);
              stepInfo.set(stepKey(major, s.name), { exit: r.status, log: logFile, ids: r.timedOut ? null : failingTestIds(clean), residual: residualSignals(clean) });
            }
          }
          // After EVERY step, whether it passed or not: a step may only leave untracked files under the base config's
          // output_paths. Anything else is a file the next command (or this step's own test) could read as permission.
          const stray = unexpectedOutput({ dir, deps, before: untrackedBefore, outputPaths, outputFiles });
          if (stray === null) {
            fail('clone-tampered', s.name, major, `could not inspect the clone for files left by step "${s.name}"; not counting the run`);
          } else if (stray.length > 0) {
            fail('unexpected-output', s.name, major, `step "${s.name}" left untracked files outside output_paths (${outputPaths.join(', ')}) and output_files (${outputFiles.join(', ')}): ${stray.slice(0, 5).join(', ')}${stray.length > 5 ? `, and ${stray.length - 5} more` : ''}; not counting the run`);
          }
        }
        node.ok = executedMatches(node.steps, steps) && node.steps.every((x) => x.status === 'PASS');
      }

      // The attestation is bound to `sha`: a step that moved the clone's HEAD voids the run.
      const head = deps.git(['rev-parse', 'HEAD'], { cwd: dir });
      if (head.status !== 0 || head.stdout.trim() !== sha) {
        fail('clone-moved', null, undefined, `the clean clone no longer sits at ${sha} after the steps ran (got ${tail(head.stdout, secretValues) || 'no HEAD'}); not counting the run`);
      }

      // The steps must not have rewritten what they claim to have tested: tracked content is compared by hash against the
      // tree of `sha` (see trackedIntegrity), and the clone's own git config must be unchanged. Untracked files are held
      // to the same standard after every step (see unexpectedOutput), so a step cannot plant one for a later step to read.
      const tampered = trackedIntegrity({ dir, sha, deps });
      if (tampered.length > 0) {
        fail('clone-tampered', null, undefined, `a step changed tracked content of the clean clone at ${sha}; not counting the run: ${tampered.slice(0, 5).join('; ')}${tampered.length > 5 ? `; and ${tampered.length - 5} more` : ''}`);
      }
      const configAfter = cloneGitConfig({ dir, deps });
      if (configBefore === null || configAfter === null || configAfter !== configBefore) {
        fail('clone-config-changed', null, undefined, `the clone's git configuration changed (or could not be read) while the steps ran; not counting the run`);
      }

      result.ok = result.failures.length === 0 && result.nodes.length === versions.length && result.nodes.every((n) => n.ok);
      return finish();
    } catch (err) {
      result.error = `local CI runner error: ${err.message}`;
      fail('runner-error', null, undefined, result.error);
      return finish();
    }
  };

  let out = evaluate();

  // Baseline classification (opt-in from the base-ref config): see classifyBaseline. It only ever moves a failed STEP whose
  // failing tests are all red at the base commit too; every other failure of the run is untouched and still blocks.
  if (opts.baselineRun !== true && opts.approvalSet.tolerateBaselineFailures === true && result.failures.length > 0) {
    try {
      const baseline = classifyBaseline({ result, steps, opts, sha, stepInfo, injected, stepKey });
      if (baseline) out = finish();
    } catch (err) {
      // Never change a verdict on a problem here: the run stays exactly as it was (red).
      result.baseline = { baseSha: opts.baseSha || null, tolerated: false, error: `baseline comparison failed: ${err.message}` };
      out = finish();
    }
  }

  // The end of the run, on EVERY path that returned a result after a step process was started (pass, step failure, timeout,
  // tamper refusal, runner-error): kill what the steps left running BEFORE the clone and the scratch home are removed and
  // before this returns (the caller publishes its final status after that). Reported, not judged: no verdict changes here.
  if (startedProcess) {
    const killed = reapLeftovers({ kill: deps.kill, listProcesses: deps.listProcesses, marker, groups: stepGroups });
    if (killed > 0) {
      result.leftoverProcessesKilled = killed;
      out = finish();
    }
  }

  // Cleanup, after the result exists. `removeTree` never throws; a tree it cannot remove (even after repairing the
  // permissions a step left) is a head-bound `runner-error` MERGED into the result, which keeps every earlier failure.
  // A passing run whose clone cannot be removed is therefore not a pass: a leftover clone also makes the next run of
  // this sha refuse to start, so it must be loud, and a refusal here is published as a failure like any other.
  const problems = [];
  const homeProblem = removeTree(scratchHome);
  if (homeProblem !== null) problems.push(`could not remove the scratch home ${scratchHome}: ${homeProblem}`);
  if (!opts.keep) {
    const cloneProblem = removeTree(dir);
    if (cloneProblem !== null) problems.push(`could not remove the clean clone ${dir}: ${cloneProblem}; remove it by hand before re-running`);
  }
  if (problems.length > 0) {
    for (const message of problems) fail('runner-error', null, undefined, message);
    if (!result.error) result.error = problems[0];
    out = finish();
  }
  return out;
}

/** Fail closed: the executed names must be exactly the trusted list, in order. */
function executedMatches(executed, steps) {
  return executed.length === steps.length && steps.every((s, i) => executed[i].name === s.name);
}

module.exports = {
  failingTestIds,
  residualSignals,
  defaultDeps,
  runGate,
  cloneAtSha,
  sweepStaleClones,
  findUnmirroredSteps,
  requiredNodeVersions,
  worstCaseMs,
  loadSecrets,
  parseSecretsFile,
  redact,
  isAllowedOutput,
  RUNS_DIR,
  DEFAULT_STALE_MS,
  DEFAULT_IGNORED_ACTIONS,
  sweepMarkedProcesses,
  readProcEnvirons,
  parsePsEnvironments,
  listProcessEnvironments,
  RUN_MARKER_VAR,
  SCRATCH_HOME_PREFIX,
};
