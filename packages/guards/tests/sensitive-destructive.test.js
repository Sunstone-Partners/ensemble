'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { checkSensitivePath } = require('../lib/sensitive-paths');
const { checkBash } = require('../lib/guards');

const PRE = path.join(__dirname, '..', 'hooks', 'pre-bash.js');
let proj;
beforeEach(() => { proj = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sensdes-'))); });
afterEach(() => { fs.rmSync(proj, { recursive: true, force: true }); });

const run = (input, env = {}) => {
  const e = { ...process.env, ...env };
  delete e.CLAUDE_PROJECT_DIR;
  if (!('ENSEMBLE_GUARDS' in env)) delete e.ENSEMBLE_GUARDS;
  return spawnSync(process.execPath, [PRE], { cwd: proj, env: e, input: JSON.stringify({ cwd: proj, hook_event_name: 'PreToolUse', ...input }), encoding: 'utf8' });
};
const write = (file) => ({ tool_name: 'Write', tool_input: { file_path: path.join(proj, file), content: 'x' } });
const bash = (command) => ({ tool_name: 'Bash', tool_input: { command } });
const cfgFile = (c) => { fs.mkdirSync(path.join(proj, '.ensemble'), { recursive: true }); fs.writeFileSync(path.join(proj, '.ensemble', 'guards.json'), JSON.stringify(c)); };

describe('sensitive-paths', () => {
  const hit = (f, cfg = {}) => checkSensitivePath({ file_path: path.join(proj, f) }, cfg, proj, proj);
  test.each([
    ['.env', 'deny'], ['app/.env.production', 'deny'], ['certs/server.pem', 'deny'], ['k/private.key', 'deny'],
    ['id_rsa', 'deny'], ['config/credentials.json', 'deny'], ['aws/credentials', 'deny'],
    ['.github/workflows/ci.yml', 'ask'], ['db/migrations/001_init.sql', 'ask'], ['migrations/002.sql', 'ask'],
  ])('%s -> %s', (f, level) => { expect(hit(f).level).toBe(level); });
  test.each(['.env.example', '.env.sample', 'id_rsa.pub', 'src/app.ts', 'src/credentials.ts', 'src/auth/credentials-service.js', 'README.md', '.github/CODEOWNERS', 'src/migrations.md'])('allows %s', (f) => { expect(hit(f)).toBeNull(); });
  test('custom lists replace the defaults', () => {
    expect(hit('.env', { sensitivePaths: { deny: ['secrets/**'] } })).toBeNull();
    expect(hit('secrets/a.txt', { sensitivePaths: { deny: ['secrets/**'] } }).level).toBe('deny');
    expect(hit('x/y.txt', { sensitivePaths: ['x/*.txt'] }).level).toBe('deny');
  });
  test('malformed input fails open', () => {
    expect(checkSensitivePath(null, {}, proj, proj)).toBeNull();
    expect(checkSensitivePath({ file_path: 5 }, {}, proj, proj)).toBeNull();
    expect(checkSensitivePath({ file_path: '.env' }, { sensitivePaths: 7 }, undefined, undefined)).toBeTruthy();
  });

  test('hook: deny blocks with exit 2 and names rule and off switch', () => {
    const r = run(write('.env'));
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/\[sensitive-paths\]/);
    expect(r.stderr).toContain('{"disable": ["sensitive-paths"]}');
    expect(r.stderr).toContain('ENSEMBLE_GUARDS=0');
  });
  test('hook: ask exits 0 with a permissionDecision ask', () => {
    const r = run({ tool_name: 'Edit', tool_input: { file_path: path.join(proj, '.github/workflows/ci.yml'), old_string: 'a', new_string: 'b' } });
    expect(r.status).toBe(0);
    const out = JSON.parse(r.stdout);
    expect(out.hookSpecificOutput.permissionDecision).toBe('ask');
    expect(out.hookSpecificOutput.permissionDecisionReason).toContain('sensitive-paths');
    expect(out.hookSpecificOutput.permissionDecisionReason).toContain('{"disable": ["sensitive-paths"]}');
  });
  test('hook: disable list, ENSEMBLE_GUARDS=0 and unrelated disable', () => {
    cfgFile({ disable: ['sensitive-paths'] });
    expect(run(write('.env')).status).toBe(0);
    cfgFile({ disable: ['bypass-flags'] });
    expect(run(write('.env')).status).toBe(2);
    expect(run(write('.env'), { ENSEMBLE_GUARDS: '0' }).status).toBe(0);
  });
  test('hook: ordinary files pass; garbage guards.json fails open', () => {
    expect(run(write('src/a.js')).status).toBe(0);
    fs.mkdirSync(path.join(proj, '.ensemble'));
    fs.writeFileSync(path.join(proj, '.ensemble', 'guards.json'), '{nope');
    expect(run(write('src/a.js')).status).toBe(0);
  });
});

describe('destructive-commands', () => {
  const b = (cmd, cfg = {}) => checkBash(cmd, cfg, proj, proj);
  test.each([
    'rm -rf /etc/foo', 'rm -r ~/projects', 'rm -fr $HOME/x', 'rm -rf /', 'rm -rf /*', 'cd /usr && rm -rf lib',
    'rm --recursive --force /var/lib/x', 'ls && rm -rf /opt/x',
    'git reset --hard', 'git reset --hard HEAD~3', 'git -C . reset --hard origin/dev',
    'git clean -fdx', 'git clean -fd', 'git clean --force -d',
    'git checkout -- .', 'git checkout .', 'git checkout HEAD -- .', 'git restore .',
    // review of PR #740 (#748): whole-tree discards that name a revision, and forced switches
    'git checkout HEAD .', 'git checkout HEAD~2 .', 'git restore -s HEAD .', 'git restore -s HEAD~1 .', 'git restore --source HEAD .',
    'git restore --source=HEAD~1 .', 'git restore -W -s HEAD .', 'git checkout -f', 'git checkout --force', 'git checkout -f main', 'git checkout -f -- .',
    'git switch -f main', 'git switch --force main', 'git switch --discard-changes main',
    // the temp roots themselves (#748)
    'rm -rf /tmp', 'rm -rf /tmp/', 'rm -rf /tmp/*', 'rm -rf /private/tmp', 'rm -rf /private/tmp/*', 'rm -rf /var/folders', 'rm -rf /private/var/folders',
    'psql -c "DROP TABLE users"', 'mysql -e "drop database app"', 'sqlite3 a.db "TRUNCATE TABLE t"', 'echo "DROP SCHEMA x;" | psql',
    'docker exec db psql -U u -c "DROP TABLE t"', 'bash -c "git reset --hard"', 'cd /x && echo "TRUNCATE TABLE t" | psql', 'psql <<EOF\nDROP TABLE t;\nEOF',
  ])('blocks %s', (cmd) => {
    const r = b(cmd);
    expect(r && r.rule).toBe('destructive-commands');
    expect(r.message).toContain('{"disable": ["destructive-commands"]}');
    expect(r.message).toContain('ENSEMBLE_GUARDS=0');
  });
  test.each([
    'rm -rf node_modules', 'rm -rf ./dist build', 'rm -r sub/dir', 'rm file.txt', 'rm -f /etc/x', 'rm -rf /tmp/scratch', `rm -rf ${'$'}TMPDIR/x`,
    'rm -rf "$UNKNOWN"/x', 'git reset', 'git reset --soft HEAD~1', 'git reset HEAD file', 'git clean -n', 'git clean -nfd', 'git clean --dry-run -fd',
    'git checkout main', 'git checkout -b feat/x', 'git checkout -- src/a.js', 'git restore src/a.js', 'git restore --staged .', 'git restore -S .',
    'git restore -s HEAD src/a.js', 'git restore --source=HEAD~1 src/a.js', 'git checkout HEAD -- src/a.js', 'git checkout -f -- src/a.js', 'git checkout -b x main',
    'git switch main', 'git switch -c feat/y', 'rm -rf /tmp/scratch/x', 'rm -rf /private/tmp/a',
    'psql -c "SELECT 1"', 'grep psql x; echo \'drop table y\'', "psql -c 'select 1' && git commit -m 'drop table notes'", 'echo "drop table y" && psql -c "select 1"', 'echo "drop table" > notes.txt', 'git commit -m "drop table users"', 'grep -r "DROP TABLE" docs/',
  ])('allows %s', (cmd) => { expect(b(cmd)).toBeNull(); });
  // The default test project lives under os.tmpdir(), which rmOutside allows anyway, so it cannot show that the worktree-root
  // comparison works. These cases use a project under the home directory (outside every temp root) and a sibling that must be blocked.
  describe('rm against a project outside any temp directory (#748)', () => {
    let home;
    let sibling;
    beforeEach(() => {
      const base = path.join(os.homedir(), '.omp');
      fs.mkdirSync(base, { recursive: true });
      home = fs.realpathSync(fs.mkdtempSync(path.join(base, 'guards-proj-')));
      sibling = fs.realpathSync(fs.mkdtempSync(path.join(base, 'guards-sibling-')));
    });
    afterEach(() => { fs.rmSync(home, { recursive: true, force: true }); fs.rmSync(sibling, { recursive: true, force: true }); });
    const h = (cmd) => checkBash(cmd, {}, home, home);
    test('the project is not under a temp root, so the allowed cases depend on the worktree comparison', () => {
      for (const t of ['/tmp', '/private/tmp', '/var/folders', '/private/var/folders', os.tmpdir()]) {
        // A root that does not exist on this platform (macOS-only paths on Linux) has no realpath to compare.
        if (!fs.existsSync(t)) continue;
        expect(path.relative(fs.realpathSync(t), home).startsWith('..')).toBe(true);
      }
    });
    test.each(['rm -rf build', 'rm -rf ./dist', 'rm -r sub/dir', 'rm -rf node_modules/x'])('allows %s inside the project', (cmd) => { expect(h(cmd)).toBeNull(); });
    test('allows an absolute path inside the project', () => { expect(h(`rm -rf ${path.join(home, 'build')}`)).toBeNull(); });
    test('blocks a sibling directory, the parent and a path that only shares the prefix', () => {
      expect(h(`rm -rf ${sibling}`)).toBeTruthy();
      expect(h(`rm -rf ${path.dirname(home)}`)).toBeTruthy();
      expect(h(`rm -rf ${home}-other`)).toBeTruthy();
      expect(h(`rm -rf ../${path.basename(sibling)}`)).toBeTruthy();
    });
  });
  test('rm target inside the worktree via absolute path is allowed', () => {
    expect(b(`rm -rf ${path.join(proj, 'build')}`)).toBeNull();
    expect(b(`rm -rf ${path.relative(proj, '/etc/zzz')}`)).toBeTruthy();
  });
  test('disable switch', () => {
    expect(b('git reset --hard', { disable: ['destructive-commands'] })).toBeNull();
    expect(b('git reset --hard', { disable: ['bypass-flags'] })).toBeTruthy();
  });
  test('hook: exit 2, ENSEMBLE_GUARDS=0 and disable', () => {
    const r = run(bash('git clean -fdx'));
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/\[destructive-commands\]/);
    expect(run(bash('git clean -fdx'), { ENSEMBLE_GUARDS: '0' }).status).toBe(0);
    cfgFile({ disable: ['destructive-commands'] });
    expect(run(bash('git clean -fdx')).status).toBe(0);
  });
  test('hook: relative rm resolves against the project root', () => {
    expect(run(bash('rm -rf build')).status).toBe(0);
    expect(run(bash(`rm -rf ${path.relative(proj, '/etc/zzz')}`)).status).toBe(2);
  });
  test('fails open on garbage input', () => {
    expect(spawnSync(process.execPath, [PRE], { cwd: proj, input: 'not json', encoding: 'utf8' }).status).toBe(0);
    expect(b('')).toBeNull();
  });
});
