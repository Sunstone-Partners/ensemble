const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const INSTALL = path.resolve(__dirname, '..', 'bin', 'install.js');
const ORCA = { hooks: [{ type: 'command', command: 'orca-hook', timeout: 10 }] };
const ATUIN = { hooks: [{ type: 'command', command: 'atuin hook' }] };

let home;
const file = () => path.join(home, 'hooks.json');
const run = (flag) =>
  spawnSync(process.execPath, [INSTALL, flag], { env: { ...process.env, CODEX_HOME: home }, encoding: 'utf8' });
const read = () => JSON.parse(fs.readFileSync(file(), 'utf8'));
const seed = (doc) => fs.writeFileSync(file(), typeof doc === 'string' ? doc : JSON.stringify(doc, null, 2));
const ensembleCount = (doc) =>
  (doc.hooks.PreToolUse || []).filter((g) => g.hooks.some((h) => h.command.includes('ensemble-codex-guard'))).length;

beforeEach(() => { home = fs.mkdtempSync(path.join(os.tmpdir(), 'ensemble-codex-test-')); });
afterEach(() => { fs.rmSync(home, { recursive: true, force: true }); });

describe('codex hooks.json merge (TRD-006)', () => {
  const base = () => ({ hooks: { PermissionRequest: [ORCA], PreToolUse: [ATUIN], PostToolUse: [ORCA] }, other: 1 });

  test('AC-005-1 preserves existing entries and adds ensemble', () => {
    seed(base());
    expect(run('--codex-hooks').status).toBe(0);
    const doc = read();
    expect(doc.hooks.PermissionRequest).toEqual([ORCA]);
    expect(doc.hooks.PostToolUse).toEqual([ORCA]);
    expect(doc.hooks.PreToolUse[0]).toEqual(ATUIN);
    expect(doc.other).toBe(1);
    expect(ensembleCount(doc)).toBe(1);
  });

  test('AC-005-2 idempotent', () => {
    seed(base());
    run('--codex-hooks');
    const once = fs.readFileSync(file(), 'utf8');
    expect(run('--codex-hooks').status).toBe(0);
    expect(fs.readFileSync(file(), 'utf8')).toBe(once);
    expect(ensembleCount(read())).toBe(1);
  });

  test('AC-005-3 uninstall removes only ensemble', () => {
    seed(base());
    run('--codex-hooks');
    expect(run('--uninstall-codex-hooks').status).toBe(0);
    expect(read()).toEqual(base());
  });

  test('uninstall drops the empty event it created', () => {
    run('--codex-hooks');
    run('--uninstall-codex-hooks');
    expect(read()).toEqual({ hooks: {} });
  });

  test('AC-005-4 absent file is created with only the ensemble entry', () => {
    expect(run('--codex-hooks').status).toBe(0);
    const doc = read();
    expect(Object.keys(doc.hooks)).toEqual(['PreToolUse']);
    expect(doc.hooks.PreToolUse).toHaveLength(1);
    expect(ensembleCount(doc)).toBe(1);
  });

  test.each([
    ['invalid JSON', '{not json'],
    ['array', '[]'],
    ['no hooks object', '{"x":1}'],
    ['hooks not an object', '{"hooks":[]}'],
    ['PreToolUse not array', '{"hooks":{"PreToolUse":{}}}'],
  ])('AC-005-5 aborts byte-identical on %s', (_n, content) => {
    seed(content);
    for (const flag of ['--codex-hooks', '--uninstall-codex-hooks']) {
      const r = run(flag);
      expect(r.status).not.toBe(0);
      expect(r.stderr).toMatch(/hooks\.json/);
      expect(fs.readFileSync(file(), 'utf8')).toBe(content);
    }
  });

  test('AC-005-5 unreadable file (directory) aborts non-zero', () => {
    fs.mkdirSync(file());
    const r = run('--codex-hooks');
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/unreadable/);
  });
});

describe('codex hook installer warns when the guard engine cannot be found', () => {
  test('a checkout that has packages/guards installs without a warning', () => {
    const r = run('--codex-hooks');
    expect(r.status).toBe(0);
    expect(r.stderr).not.toMatch(/warning/);
  });

  test('the codex package on its own (no guards beside it) installs, exits 0 and says what is not enforced', () => {
    const pkg = fs.mkdtempSync(path.join(os.tmpdir(), 'ensemble-codex-alone-'));
    try {
      fs.mkdirSync(path.join(pkg, 'bin'));
      for (const f of ['install.js', 'ensemble-codex-guard.js']) fs.copyFileSync(path.join(__dirname, '..', 'bin', f), path.join(pkg, 'bin', f));
      const r = spawnSync(process.execPath, [path.join(pkg, 'bin', 'install.js'), '--codex-hooks'], { env: { ...process.env, CODEX_HOME: home }, encoding: 'utf8' });
      expect(r.status).toBe(0);
      expect(r.stderr).toMatch(/guard engine was not found/);
      expect(r.stderr).toMatch(/git push/);
      expect(ensembleCount(read())).toBe(1);
      // Uninstalling needs no engine and does not warn.
      const u = spawnSync(process.execPath, [path.join(pkg, 'bin', 'install.js'), '--uninstall-codex-hooks'], { env: { ...process.env, CODEX_HOME: home }, encoding: 'utf8' });
      expect(u.stderr).not.toMatch(/warning/);
    } finally { fs.rmSync(pkg, { recursive: true, force: true }); }
  });
});

describe('codex package layouts and the installed hook command', () => {
  const BIN = path.join(__dirname, '..', 'bin');
  const copyBin = (dir) => {
    fs.mkdirSync(dir, { recursive: true });
    for (const f of ['install.js', 'ensemble-codex-guard.js']) fs.copyFileSync(path.join(BIN, f), path.join(dir, f));
    return dir;
  };

  test('finds the guard engine installed beside the codex package, as npm lays two packages out', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ensemble-codex-npm-'));
    try {
      const scope = path.join(root, 'node_modules', '@sunstone-partners');
      copyBin(path.join(scope, 'ensemble-codex', 'bin'));
      const lib = path.join(scope, 'ensemble-guards', 'lib');
      fs.mkdirSync(lib, { recursive: true });
      fs.writeFileSync(path.join(lib, 'guards.js'), 'module.exports = {};\n');
      fs.writeFileSync(path.join(lib, 'adapter-contract.js'), 'module.exports = {};\n');
      const r = spawnSync(process.execPath, ['-e', `process.stdout.write(String(require(${JSON.stringify(path.join(scope, 'ensemble-codex', 'bin', 'ensemble-codex-guard.js'))}).guardsAvailable()))`], { encoding: 'utf8' });
      expect(r.stdout).toBe('true');
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  test('without an engine a git push is blocked, and ENSEMBLE_GUARDS=0 still turns that off', () => {
    const pkg = fs.mkdtempSync(path.join(os.tmpdir(), 'ensemble-codex-noengine-'));
    try {
      const guard = path.join(copyBin(path.join(pkg, 'bin')), 'ensemble-codex-guard.js');
      const event = JSON.stringify({ session_id: 's', cwd: pkg, tool_name: 'Bash', tool_input: { command: 'git push origin main' } });
      const run1 = (env) => spawnSync(process.execPath, [guard], { input: event, encoding: 'utf8', env: { ...process.env, ...env } });
      const on = run1({ ENSEMBLE_GUARDS: '' });
      expect(JSON.parse(on.stdout).hookSpecificOutput.permissionDecision).toBe('deny');
      expect(run1({ ENSEMBLE_GUARDS: '0' }).stdout).toBe('');
    } finally { fs.rmSync(pkg, { recursive: true, force: true }); }
  });

  test('the installed hook command is shell-quoted: a path with $, a backtick or a quote is not expanded', () => {
    if (process.platform === 'win32') return;
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ensemble-codex-quote-'));
    try {
      const pkg = path.join(root, "we ird $HOME `x` it's");
      copyBin(path.join(pkg, 'bin'));
      const r = spawnSync(process.execPath, [path.join(pkg, 'bin', 'install.js'), '--codex-hooks'], { env: { ...process.env, CODEX_HOME: home }, encoding: 'utf8' });
      expect(r.status).toBe(0);
      const command = read().hooks.PreToolUse.flatMap((g) => g.hooks).find((h) => h.command.includes('ensemble-codex-guard')).command;
      // The shell must reach the real file: an empty event is read and the hook exits 0 without output.
      const ran = spawnSync('sh', ['-c', command], { input: '', encoding: 'utf8' });
      expect(ran.status).toBe(0);
      expect(ran.stderr).not.toMatch(/Cannot find module/);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
});

describe('codex hook installer: moved package and shared groups', () => {
  const entries = () => (read().hooks.PreToolUse || []).flatMap((g) => g.hooks).filter((h) => h.command.includes('ensemble-codex-guard'));

  test('a hook recorded at another package path is replaced, not kept', () => {
    const stale = { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: "node '/old/place/bin/ensemble-codex-guard.js'" }] }] } };
    seed(stale);
    const r = run('--codex-hooks');
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/updated/);
    expect(entries()).toHaveLength(1);
    expect(entries()[0].command).not.toMatch(/\/old\/place/);
    expect(run('--codex-hooks').stdout).toMatch(/unchanged/);
  });

  test('uninstall removes only our hook from a group that holds another command', () => {
    seed({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [ATUIN.hooks[0], { type: 'command', command: "node '/x/ensemble-codex-guard.js'" }] }] } });
    expect(run('--uninstall-codex-hooks').status).toBe(0);
    const left = read().hooks.PreToolUse;
    expect(left).toHaveLength(1);
    expect(left[0].hooks).toEqual([ATUIN.hooks[0]]);
  });
});

describe('an installed entry that no longer matches what the installer writes is repaired', () => {
  const base = () => ({ hooks: { PreToolUse: [ATUIN] } });
  test('a hand-edited matcher is restored, and the report is "updated"', () => {
    seed(base());
    run('--codex-hooks');
    const doc = read();
    doc.hooks.PreToolUse.find((g) => g.hooks.some((h) => h.command.includes('ensemble-codex-guard'))).matcher = 'Read';
    seed(doc);
    const r = run('--codex-hooks');
    expect(r.stdout).toMatch(/hook install: updated/);
    expect(read().hooks.PreToolUse.find((g) => g.hooks.some((h) => h.command.includes('ensemble-codex-guard'))).matcher).toBe('Bash');
  });
  test('a duplicated entry is reduced to one', () => {
    seed(base());
    run('--codex-hooks');
    const doc = read();
    doc.hooks.PreToolUse.push(JSON.parse(JSON.stringify(doc.hooks.PreToolUse[doc.hooks.PreToolUse.length - 1])));
    seed(doc);
    run('--codex-hooks');
    expect(ensembleCount(read())).toBe(1);
  });
});

describe('codex hooks.json write and marker (review nits)', () => {
  test('a symlinked hooks.json stays a link, its target is updated and its mode kept; no temp file is left', () => {
    const real = path.join(home, 'dotfiles-hooks.json');
    fs.writeFileSync(real, JSON.stringify({ hooks: { PreToolUse: [ATUIN] } }));
    fs.chmodSync(real, 0o600);
    fs.symlinkSync(real, file());
    expect(run('--codex-hooks').status).toBe(0);
    expect(fs.lstatSync(file()).isSymbolicLink()).toBe(true);
    expect(ensembleCount(JSON.parse(fs.readFileSync(real, 'utf8')))).toBe(1);
    expect(fs.statSync(real).mode & 0o777).toBe(0o600);
    expect(fs.readdirSync(home).filter((n) => n.endsWith('.tmp'))).toEqual([]);
  });

  test('a planted file at the old predictable temp name is not written through', () => {
    const victim = path.join(home, 'victim.txt');
    fs.writeFileSync(victim, 'keep');
    seed({ hooks: {} });
    fs.symlinkSync(victim, `${file()}.ensemble-tmp-1`);
    expect(run('--codex-hooks').status).toBe(0);
    expect(fs.readFileSync(victim, 'utf8')).toBe('keep');
  });

  test('a command that only mentions the guard name is not ours: kept on install and on uninstall', () => {
    const lookalike = { hooks: [{ type: 'command', command: 'echo ensemble-codex-guard' }] };
    const wrapper = { hooks: [{ type: 'command', command: 'node /opt/ensemble-codex-guard-wrapper.js' }] };
    seed({ hooks: { PreToolUse: [lookalike, wrapper] } });
    expect(run('--codex-hooks').status).toBe(0);
    expect(read().hooks.PreToolUse.slice(0, 2)).toEqual([lookalike, wrapper]);
    expect(read().hooks.PreToolUse).toHaveLength(3); // the two look-alikes and ours
    expect(run('--uninstall-codex-hooks').status).toBe(0);
    expect(read().hooks.PreToolUse).toEqual([lookalike, wrapper]);
  });
});
