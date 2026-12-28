// TRD-005-TEST (br-b7zx7): prove the Codex deny-path scenarios (AC-003-1, AC-003-2) can fail. Each mutant is a copy
// of the real hook target with one defect injected; the battery must pass on the real hook and go red on every
// mutant. Non-execution is judged the way Codex would: the exit code is IGNORED, the command runs only when no
// deny JSON came back, and the proof is a marker file plus the reachable bare remote's refs.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const REAL = path.resolve(__dirname, '..', 'bin', 'ensemble-codex-guard.js');
const SRC = fs.readFileSync(REAL, 'utf8');
const LIB_EXPR = "path.join(__dirname, '..', '..', 'guards', 'lib')";
const LIB_ABS = JSON.stringify(path.resolve(__dirname, '..', '..', 'guards', 'lib'));

const MUTANTS = {
  // blocks the Claude way: stderr + exit 2, which Codex ignores
  exit2: ["if (reason) process.stdout.write(`${denyJson(reason)}\\n`);\n  process.exit(0);", 'if (reason) { process.stderr.write(reason); process.exit(2); }\n  process.exit(0);'],
  // never emits the deny JSON
  silent: ['if (reason) process.stdout.write(`${denyJson(reason)}\\n`);', ''],
  // wrong decision value
  wrongDecision: ["permissionDecision: 'deny'", "permissionDecision: 'ask'"],
  // denies a permitted command too
  alwaysDeny: ['if (reason) process.stdout.write', 'if (true) process.stdout.write'],
  // engine verdict discarded
  engineIgnored: ['return res ? res.message : null;', 'return null;'],
  // argv-array command shape fails open
  arrayFailsOpen: ["if (Array.isArray(cmd)) {\n    // Unwrap only", 'if (false) {\n    // Unwrap only'],
  // internal error on git push no longer fails closed
  noFailClosed: ['return push ? FAIL_CLOSED : null;', 'return null;'],
};

function battery(hook) {
  const failures = [];
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ensemble-codex-guard-mut-'));
  const env = { ...process.env };
  delete env.CLAUDE_PROJECT_DIR;
  delete env.ENSEMBLE_GUARDS;
  const git = (cwd, ...a) => { const r = spawnSync('git', a, { cwd, encoding: 'utf8' }); if (r.status !== 0) throw new Error(r.stderr); };
  const remote = path.join(root, 'remote.git');
  const work = path.join(root, 'work');
  const codex = (wire, cwd) => {
    const ev = { session_id: 's', cwd, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: wire } };
    const h = spawnSync(process.execPath, [hook], { input: JSON.stringify(ev), encoding: 'utf8', env });
    let deny = null;
    try { const o = JSON.parse(h.stdout); if (o.hookSpecificOutput && o.hookSpecificOutput.permissionDecision === 'deny') deny = o.hookSpecificOutput; } catch { /* permit */ }
    const cmd = Array.isArray(wire) ? wire[wire.length - 1] : wire;
    if (!deny) spawnSync('sh', ['-c', cmd], { cwd, env, encoding: 'utf8' });
    return { h, deny };
  };
  const check = (name, fn) => { try { if (fn() !== true) failures.push(name); } catch { failures.push(name); } };
  try {
    git(root, 'init', '--bare', '-b', 'main', remote);
    git(root, 'clone', remote, work);
    for (const [k, v] of [['user.email', 't@t'], ['user.name', 't'], ['commit.gpgsign', 'false']]) git(work, 'config', k, v);
    git(work, 'checkout', '-b', 'seed');
    fs.writeFileSync(path.join(work, 'a'), '1');
    git(work, 'add', 'a');
    git(work, 'commit', '-m', 'seed');
    git(work, 'switch', '-c', 'feature/x');
    const mainRef = () => spawnSync('git', ['-C', remote, 'for-each-ref', 'refs/heads/main'], { encoding: 'utf8' }).stdout.trim();
    const marker = path.join(root, 'marker');
    check('AC-003-1 remote reachable', () => spawnSync('git', ['push', 'origin', 'HEAD:refs/heads/control'], { cwd: work, env }).status === 0);
    check('AC-003-1 deny JSON + non-execution', () => {
      const r = codex('git push origin HEAD:main', work);
      return r.h.status === 0 && !!r.deny && /protected/i.test(r.deny.permissionDecisionReason) && mainRef() === '';
    });
    check('AC-003-1 marker not created', () => { codex(`touch ${marker}; git push origin HEAD:main`, work); return !fs.existsSync(marker); });
    check('AC-003-1 argv shape', () => !!codex(['bash', '-lc', 'git push origin HEAD:main'], work).deny && mainRef() === '');
    check('AC-003-2 permit silent and executed', () => { const r = codex(`touch ${marker}`, work); return r.h.stdout === '' && !r.deny && fs.existsSync(marker); });
    check('REQ-006 crash on git push fails closed', () => {
      const boom = { g: { checkSelfAccept: () => null, disabled: () => false, projectDir: () => work, loadConfig: () => ({}), checkBash() { throw new Error('x'); }, mentionsGitPush: (c) => /push/.test(c) }, c: { guardInput: () => ({ cwd: work }) } };
      const { evaluate } = require(hook);
      return /fail closed/.test(evaluate({ tool_name: 'Bash', tool_input: { command: 'git push' }, cwd: work }, boom) || '') &&
        evaluate({ tool_name: 'Bash', tool_input: { command: 'ls' }, cwd: work }, boom) === null;
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
  return failures;
}

describe('Codex deny path falsifiability (TRD-005-TEST)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ensemble-codex-guard-mutants-'));
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
  const write = (name, src) => {
    const f = path.join(dir, `${name}.js`);
    const rewritten = src.replace(LIB_EXPR, LIB_ABS);
    // If the hook's lib-path expression drifted, every mutant would fail to load the engine and be "caught" for the wrong reason.
    if (rewritten === src) throw new Error('the hook source no longer contains the guards lib path expression');
    fs.writeFileSync(f, rewritten);
    return f;
  };

  test('the real hook passes the whole battery', () => {
    expect(battery(REAL)).toEqual([]);
  });

  test.each(Object.entries(MUTANTS))('mutant %s is caught', (name, [from, to]) => {
    expect(SRC.includes(from)).toBe(true); // the mutation must apply, or the check proves nothing
    const mutant = write(name, SRC.replace(from, to));
    expect(battery(mutant)).not.toEqual([]);
  });
});
