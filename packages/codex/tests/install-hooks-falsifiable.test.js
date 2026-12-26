// TRD-006-TEST (br-lyf8v): prove the AC-005-1..5 scenarios can fail. Each mutant is a copy of the real
// installer with one defect injected; the scenario battery must pass on the real installer and go red
// on every mutant. Mutants are written to an OS temp dir (scratch, removed afterwards).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const REAL = path.resolve(__dirname, '..', 'bin', 'install.js');
const SRC = fs.readFileSync(REAL, 'utf8');
const ORCA = { hooks: [{ type: 'command', command: 'orca-hook' }] };
const ATUIN = { hooks: [{ type: 'command', command: 'atuin hook' }] };
const base = () => ({ hooks: { PermissionRequest: [ORCA], PreToolUse: [ATUIN], PostToolUse: [ORCA] } });

const MUTANTS = {
  // clobber: replace the event array instead of appending
  clobber: ['doc.hooks[HOOK_EVENT] = [...stripEnsemble(groups), ensembleEntry()];', 'doc.hooks[HOOK_EVENT] = [ensembleEntry()];'],
  // not idempotent: always append
  duplicate: ['if (ours.length && ours.every(', 'if (false && ours.every('],
  // uninstall removes every PreToolUse entry
  uninstallAll: ['const kept = stripEnsemble(groups);', 'const kept = [];'],
  // a moved package keeps its stale path
  staleKept: ['doc.hooks[HOOK_EVENT] = [...stripEnsemble(groups), ensembleEntry()];', 'doc.hooks[HOOK_EVENT] = [...groups, ensembleEntry()];'],
  // absent file treated as fatal
  absentAborts: ["if (err.code === 'ENOENT') return { doc: { hooks: {} }, existed: false };", ''],
  // malformed content treated as empty and overwritten
  malformedOverwritten: [
    "throw new HooksFileError(`${file} is not valid JSON: ${err.message}`);",
    'return { doc: { hooks: {} }, existed: true };',
  ],
};

function battery(installer) {
  const failures = [];
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ensemble-codex-mut-'));
  const file = path.join(home, 'hooks.json');
  const run = (flag) =>
    spawnSync(process.execPath, [installer, flag], { env: { ...process.env, CODEX_HOME: home }, encoding: 'utf8' });
  const read = () => JSON.parse(fs.readFileSync(file, 'utf8'));
  const count = (d) => (d.hooks.PreToolUse || []).filter((g) => g.hooks.some((h) => h.command.includes('ensemble-codex-guard'))).length;
  const check = (name, fn) => { try { if (fn() !== true) failures.push(name); } catch { failures.push(name); } };
  try {
    check('AC-005-4', () => { const r = run('--codex-hooks'); const d = read(); return r.status === 0 && Object.keys(d.hooks).join() === 'PreToolUse' && d.hooks.PreToolUse.length === 1; });
    fs.rmSync(file, { force: true });
    fs.writeFileSync(file, JSON.stringify(base()));
    check('AC-005-1', () => { run('--codex-hooks'); const d = read(); return JSON.stringify(d.hooks.PermissionRequest) === JSON.stringify([ORCA]) &&
      JSON.stringify(d.hooks.PostToolUse) === JSON.stringify([ORCA]) && JSON.stringify(d.hooks.PreToolUse[0]) === JSON.stringify(ATUIN) && count(d) === 1; });
    check('AC-005-2', () => { run('--codex-hooks'); return count(read()) === 1; });
    check('AC-005-3', () => { run('--uninstall-codex-hooks'); return JSON.stringify(read()) === JSON.stringify(base()); });
    const bad = '{not json';
    fs.writeFileSync(file, bad);
    check('AC-005-5', () => { const r = run('--codex-hooks'); return r.status !== 0 && fs.readFileSync(file, 'utf8') === bad; });
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
  return failures;
}

describe('TRD-006-TEST installer scenarios are falsifiable', () => {
  let dir;
  beforeAll(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ensemble-codex-mutants-')); });
  afterAll(() => { fs.rmSync(dir, { recursive: true, force: true }); });

  test('real installer passes every scenario', () => {
    expect(battery(REAL)).toEqual([]);
  });

  test.each(Object.entries(MUTANTS))('mutant %s goes red', (name, [from, to]) => {
    expect(SRC).toContain(from); // guards against the mutation silently not applying
    const file = path.join(dir, `${name}.js`);
    fs.writeFileSync(file, SRC.replace(from, to));
    expect(battery(file).length).toBeGreaterThan(0);
  });
});
