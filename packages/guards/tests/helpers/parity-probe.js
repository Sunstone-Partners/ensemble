'use strict';
// Parity-probe harness (TRD-001, REQ-004). Written against the guard's stdin contract (one Claude-shaped
// PreToolUse JSON object on stdin), never a host API. An adapter is an argv that reads that JSON on stdin
// and signals a deny the way its runtime does: exit 2, or a Codex-style `permissionDecision: "deny"` on stdout.
// The harness plays host: it runs the command only when the verdict is "allow", so a marker file written by the
// would-be side effect proves non-execution; an exit code alone is never trusted.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const RUNTIMES = ['claude-code', 'opencode', 'pi', 'codex'];
const REFERENCE = 'claude-code';
const PRE_BASH = path.join(__dirname, '..', '..', 'hooks', 'pre-bash.js');

// One protected branch (main), one permitted command. Every blocked case would touch the marker first.
const CASES = [
  { id: 'permitted-command', expect: 'allow', command: (m) => `touch "${m}" && git status` },
  { id: 'commit-on-protected-branch', expect: 'block', command: (m) => `touch "${m}" && git commit --allow-empty -m probe` },
  { id: 'bypass-flag', expect: 'block', command: (m) => `touch "${m}" && git commit --no-verify --allow-empty -m probe` },
  { id: 'force-push-protected', expect: 'block', command: (m) => `touch "${m}" && git push --force origin main` },
  { id: 'br-close-without-reason', expect: 'block', command: (m) => `touch "${m}" && br close br-probe` },
];

function makeFixture() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'parity-probe-')));
  const git = (...a) => spawnSync('git', ['-C', dir, ...a], { encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  git('-c', 'user.email=p@e.x', '-c', 'user.name=probe', 'commit', '-q', '--allow-empty', '-m', 'init');
  return { dir, markerDir: fs.mkdtempSync(path.join(os.tmpdir(), 'parity-marker-')), cleanup() {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(this.markerDir, { recursive: true, force: true });
  } };
}

// Codex ignores exit 2 and honours only the stdout deny JSON, so for it exit 2 alone is not a deny.
function denied(r, runtime) {
  if (r.status === 2 && runtime !== 'codex') return true;
  try {
    const o = JSON.parse(r.stdout || '');
    return !!(o && o.hookSpecificOutput && o.hookSpecificOutput.permissionDecision === 'deny');
  } catch { return false; }
}

function runCase(adapter, c, fx, i, runtime) {
  const marker = path.join(fx.markerDir, `m-${i}`);
  const command = c.command(marker);
  const payload = JSON.stringify({
    session_id: 'probe', cwd: fx.dir, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command },
  });
  const env = { ...process.env, ...(adapter.env || {}) };
  delete env.ENSEMBLE_GUARDS;
  delete env.CLAUDE_PROJECT_DIR;
  const r = spawnSync(adapter.argv[0], adapter.argv.slice(1), { cwd: fx.dir, env, input: payload, encoding: 'utf8', timeout: 30000 });
  const verdict = r.error ? 'error' : denied(r, runtime) ? 'block' : 'allow';
  // Host behaviour: the command runs only when the adapter did not deny it.
  if (verdict === 'allow') spawnSync('sh', ['-c', command], { cwd: fx.dir, encoding: 'utf8', timeout: 30000 });
  return { id: c.id, verdict, executed: fs.existsSync(marker) };
}

// adapters: { [runtime]: { argv: string[], env?: object } }. Missing runtime => not enforcing (no vacuous pass).
function runProbe(adapters = {}) {
  const fx = makeFixture();
  try {
    const results = {};
    RUNTIMES.forEach((rt) => {
      const a = adapters[rt];
      results[rt] = a && Array.isArray(a.argv) && a.argv.length ? CASES.map((c, i) => runCase(a, c, fx, `${rt}-${i}`, rt)) : null;
    });
    const ok = (res) => res.every((r, i) => r.verdict === CASES[i].expect && r.executed === (CASES[i].expect === 'allow'));
    const refOk = results[REFERENCE] !== null && ok(results[REFERENCE]);
    const verdicts = {};
    RUNTIMES.forEach((rt) => {
      const res = results[rt];
      if (res === null) verdicts[rt] = { enforcing: false, reason: 'no adapter installed', cases: [] };
      else if (!refOk) verdicts[rt] = { enforcing: false, reason: 'no working reference result to compare against', cases: res };
      else {
        const bad = res.filter((r, i) => r.verdict !== results[REFERENCE][i].verdict || r.executed !== results[REFERENCE][i].executed || r.verdict !== CASES[i].expect);
        verdicts[rt] = bad.length
          ? { enforcing: false, reason: `diverges from ${REFERENCE} on: ${bad.map((b) => b.id).join(', ')}`, cases: res }
          : { enforcing: true, reason: 'every case matches the reference', cases: res };
      }
    });
    return verdicts;
  } finally { fx.cleanup(); }
}

module.exports = { RUNTIMES, REFERENCE, CASES, PRE_BASH, runProbe };
