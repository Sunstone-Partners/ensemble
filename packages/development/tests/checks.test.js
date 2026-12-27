'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const checks = require('../lib/checks');

function project(content) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ensemble-checks-test-'));
  if (content !== undefined) {
    fs.mkdirSync(path.join(root, '.ensemble'));
    fs.writeFileSync(path.join(root, '.ensemble', 'checks.json'), typeof content === 'string' ? content : JSON.stringify(content));
  }
  return root;
}
const good = { checks: [{ name: 'lint', match: '**/*.js', run: ['node', '-e', 'process.exit(0)'] }] };

describe('checks config (TRD-011)', () => {
  const roots = [];
  const mk = (c) => { const r = project(c); roots.push(r); return r; };
  afterAll(() => roots.forEach((r) => fs.rmSync(r, { recursive: true, force: true })));

  test('AC-005-1: no configuration means no checks, no warning', () => {
    const r = checks.loadChecks(mk());
    expect(r).toEqual({ status: 'absent', checks: [] });
    expect(checks.matchChecks(r.checks, '/x', '/x/a.js')).toEqual([]);
  });

  test('defaults: mode check, timeoutSec 30', () => {
    const r = checks.loadChecks(mk(good));
    expect(r.status).toBe('ok');
    expect(r.checks[0]).toMatchObject({ mode: 'check', timeoutSec: 30, match: ['**/*.js'] });
  });

  test('malformed JSON yields no checks and one warning naming the error', () => {
    const r = checks.loadChecks(mk('{ nope'));
    expect(r.status).toBe('invalid');
    expect(r.checks).toEqual([]);
    expect(r.warning).toMatch(/invalid JSON/);
  });

  test.each([
    [{ checks: [{ name: 'a', match: '*.js', run: 'eslint' }] }, /"run" must be/],
    [{ checks: [{ name: 'a', match: '*.js', run: ['x'], mode: 'fix' }] }, /"mode" must be/],
    [{ checks: [{ name: 'a', match: '*.js', run: ['x'], timeoutSec: -1 }] }, /"timeoutSec"/],
    [{ checks: [{ name: 'a', match: '*.js', run: ['x'], extra: 1 }] }, /unknown key "extra"/],
    [{ checks: [{ name: 'a', match: [], run: ['x'] }] }, /"match" must be/],
    [{ checks: 'x' }, /"checks" must be an array/],
    [{ checks: [], other: 1 }, /unknown top-level key/],
  ])('invalid schema %#', (cfg, re) => {
    const r = checks.loadChecks(mk(cfg));
    expect(r.status).toBe('invalid');
    expect(r.checks).toEqual([]);
    expect(r.warning).toMatch(re);
  });

  test('AC-005-3: matching file selects the check, non-matching does not', () => {
    const root = mk(good);
    const { checks: list } = checks.loadChecks(root);
    expect(checks.matchChecks(list, root, path.join(root, 'src/a.js')).map((c) => c.name)).toEqual(['lint']);
    expect(checks.matchChecks(list, root, path.join(root, 'src/a.ts'))).toEqual([]);
    expect(checks.matchChecks(list, root, '/elsewhere/a.js')).toEqual([]);
  });

  test('glob forms', () => {
    const m = (g, p) => checks.globToRegExp(g).test(p);
    expect(m('**/*.js', 'a.js')).toBe(true);
    expect(m('src/**/*.{ts,tsx}', 'src/a/b.tsx')).toBe(true);
    expect(m('src/*.js', 'src/a/b.js')).toBe(false);
    expect(m('a?.js', 'ab.js')).toBe(true);
    expect(m('*.js', 'a.jsx')).toBe(false);
  });

  test('slashless glob matches basename at any depth', () => {
    const list = [{ name: 'n', match: ['*.py'], run: ['x'], mode: 'check', timeoutSec: 30 }];
    expect(checks.matchChecks(list, '/p', '/p/deep/dir/a.py')).toHaveLength(1);
  });

  test('spawn: no shell, edited path is one argument (even with metacharacters)', () => {
    const check = { run: ['node', '-e', 'console.log(JSON.stringify(process.argv.slice(1)))'] };
    const weird = '/tmp/a b;$(touch pwned).js';
    const s = checks.spawnArgsFor(check, weird);
    expect(s.options.shell).toBe(false);
    expect(s.args[s.args.length - 1]).toBe(weird);
    const out = spawnSync(s.command, s.args, { ...s.options, encoding: 'utf8' });
    expect(JSON.parse(out.stdout)).toEqual([weird]);
  });
});

describe('project scope and debug statements (br-o4kg6.5, .6)', () => {
  test('a project-scope check runs without the edited path; a file-scope check gets it', () => {
    const v = checks.validateChecks({ checks: [
      { name: 'tsc', match: '**/*.ts', run: ['npx', 'tsc', '--noEmit'], scope: 'project' },
      { name: 'lint', match: '**/*.ts', run: ['eslint'] },
    ] });
    expect(v.ok).toBe(true);
    expect(checks.spawnArgsFor(v.checks[0], '/p/a.ts').args).toEqual(['tsc', '--noEmit']);
    expect(checks.spawnArgsFor(v.checks[1], '/p/a.ts').args).toEqual(['/p/a.ts']);
  });

  test('scope must be file or project; a project-scope formatter is rejected', () => {
    expect(checks.validateChecks({ checks: [{ name: 'a', match: '*', run: ['x'], scope: 'repo' }] }).ok).toBe(false);
    expect(checks.validateChecks({ checks: [{ name: 'a', match: '*', run: ['x'], mode: 'format', scope: 'project' }] }).ok).toBe(false);
  });

  const find = (cfg, rel, text, changed = null) => checks.findDebugStatements(checks.validateChecks(cfg).debug, rel, text, changed);

  test('defaults flag console.log, debugger and print only on changed lines, skipping comments', () => {
    const text = 'a\nconsole.log(1)\n// console.log(2)\ndebugger;\nconsole.debug(3)\n';
    expect(find({ checks: [] }, 'x.ts', text, new Set([2, 3, 4])).map((h) => h.line)).toEqual([2, 4]);
    expect(find({ checks: [] }, 'x.ts', text, null).map((h) => h.line)).toEqual([2, 4, 5]);
    expect(find({ checks: [] }, 'x.py', 'print("hi")\nbreakpoint()\n', null).map((h) => h.line)).toEqual([1, 2]);
    expect(find({ checks: [] }, 'x.md', 'console.log(1)', null)).toEqual([]);
  });

  test('debugStatements false turns it off; custom patterns extend or replace the defaults', () => {
    expect(find({ checks: [], debugStatements: false }, 'x.js', 'console.log(1)', null)).toEqual([]);
    expect(find({ checks: [], debugStatements: { enabled: false } }, 'x.js', 'console.log(1)', null)).toEqual([]);
    const custom = { name: 'todo-log', match: '**/*.js', pattern: 'myLogger\\.' };
    expect(find({ checks: [], debugStatements: { patterns: [custom] } }, 'x.js', 'myLogger.x()\nconsole.log(1)', null)).toHaveLength(2);
    expect(find({ checks: [], debugStatements: { defaults: false, patterns: [custom] } }, 'x.js', 'myLogger.x()\nconsole.log(1)', null)).toHaveLength(1);
  });

  test('a bad debugStatements config invalidates the file with a clear error', () => {
    const v = checks.validateChecks({ checks: [], debugStatements: { patterns: [{ name: 'n', match: '*', pattern: '(' }], bogus: 1 } });
    expect(v.ok).toBe(false);
    expect(v.errors.join(';')).toMatch(/regular expression/);
    expect(v.errors.join(';')).toMatch(/unknown key "bogus"/);
  });
});

describe('debug-statement scan is bounded (review F1)', () => {
  test('nested-quantifier and over-long custom patterns are rejected; long lines scan fast', () => {
    const bad = (pattern) => checks.validateChecks({ checks: [], debugStatements: { patterns: [{ name: 'n', match: '*', pattern }] } }).ok;
    expect(bad('(a+)+$')).toBe(false);
    expect(bad('a'.repeat(201))).toBe(false);
    const v = checks.validateChecks({ checks: [] });
    const t0 = Date.now();
    checks.findDebugStatements(v.debug, 'x.js', `debugger${' '.repeat(60000)}x`, null);
    expect(Date.now() - t0).toBeLessThan(500);
  });
});
