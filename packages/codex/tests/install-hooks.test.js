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
