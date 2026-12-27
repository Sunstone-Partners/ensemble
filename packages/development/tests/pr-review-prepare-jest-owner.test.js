'use strict';

/**
 * Baseline runs each test file under the jest config of the package that owns it (br-4lgx9). The engine used to hand every
 * file to the root jest, so a TypeScript suite of a package with its own ts-jest config (packages/pi-extension) could not
 * compile and local review never reached COMPLETE. Plain JavaScript on purpose: the root jest cannot parse TypeScript.
 */

const { fs, os, path, prepareReview, roots, write, makeFixture, opts, FIRST_ROUND } = require('./helpers/pr-review-prepare');
const { groupByJestOwner } = require('../lib/pr-review-prepare');

const blob = (p) => ({ type: 'blob', path: p });
const sel = (...files) => files.map((file) => ({ file, why: 'requested' }));

describe('groupByJestOwner', () => {
  const entries = ['jest.config.js', 'packages/a/jest.config.js', 'packages/a/tests/x.test.ts', 'packages/a/sub/deep/y.test.ts', 'packages/b/z.test.js', 'tests/r.test.js'].map(blob);

  it('assigns each file to the nearest ancestor holding a jest config, root when none', () => {
    expect(groupByJestOwner(entries, sel('tests/r.test.js', 'packages/b/z.test.js', 'packages/a/tests/x.test.ts', 'packages/a/sub/deep/y.test.ts'))).toEqual([
      { dir: '', files: ['tests/r.test.js', 'packages/b/z.test.js'] },
      { dir: 'packages/a', files: ['tests/x.test.ts', 'sub/deep/y.test.ts'] },
    ]);
  });

  it('keeps one root group when no package has its own config', () => {
    expect(groupByJestOwner([blob('a/b.test.js')], sel('a/b.test.js'))).toEqual([{ dir: '', files: ['a/b.test.js'] }]);
  });
});

describe('the default baseline runs a package suite with the package jest config', () => {
  const realJest = path.join(__dirname, '..', '..', '..', 'node_modules', 'jest', 'bin', 'jest.js');
  const jestCli = path.join(path.dirname(realJest), '..', '..', 'jest-cli', 'bin', 'jest.js');
  const maybe = fs.existsSync(realJest) ? it : it.skip;

  maybe('passes a TypeScript suite only the owning package config can compile, next to a root-owned suite', () => {
    const nm = fs.mkdtempSync(path.join(os.tmpdir(), 'prepare-nm-'));
    roots.push(nm);
    // A real jest, reached through a shim so the sandbox's private node_modules stays tiny.
    write(nm, 'jest/bin/jest.js', `require(${JSON.stringify(jestCli)});\n`);
    const fx = makeFixture({
      extra: {
        'package.json': '{"name":"fixture","private":true}\n',
        'pkg/ts/jest.config.js': "module.exports = { testEnvironment: 'node', transform: { '\\\\.ts$': '<rootDir>/strip-types.js' }, testMatch: ['**/tests/**/*.test.ts'] };\n",
        'pkg/ts/strip-types.js': "module.exports = { process: (src) => ({ code: src.replace(/: number/g, '') }) };\n",
        'pkg/ts/tests/typed.test.ts': "test('typed', () => { const n: number = 2; expect(n).toBe(2); });\n",
        'tests/plain.test.js': "test('plain', () => { expect(1).toBe(1); });\n",
      },
    });
    const r = prepareReview(opts(fx, { nodeModules: nm, testCommand: undefined, testFiles: ['pkg/ts/tests/typed.test.ts', 'tests/plain.test.js'], ...FIRST_ROUND }));
    expect(r).toMatchObject({ ok: true, baseline: { ran: true, exitCode: 0, timedOut: false } });
    const baseline = JSON.parse(fs.readFileSync(r.artifacts['baseline.json'].path, 'utf8'));
    expect(baseline.runs.map((x) => [x.dir, x.exitCode])).toEqual([['', 0], ['pkg/ts', 0]]);
    const log = fs.readFileSync(r.artifacts['baseline.log'].path, 'utf8');
    expect(log).toMatch(/PASS .*typed\.test\.ts/);
  }, 120000);

  maybe('still fails the baseline when a package suite fails', () => {
    const nm = fs.mkdtempSync(path.join(os.tmpdir(), 'prepare-nm-'));
    roots.push(nm);
    write(nm, 'jest/bin/jest.js', `require(${JSON.stringify(jestCli)});\n`);
    const fx = makeFixture({
      extra: {
        'package.json': '{"name":"fixture","private":true}\n',
        'pkg/ts/jest.config.js': "module.exports = { testEnvironment: 'node', testMatch: ['**/tests/**/*.test.js'] };\n",
        'pkg/ts/tests/bad.test.js': "test('bad', () => { expect(1).toBe(2); });\n",
        'tests/plain.test.js': "test('plain', () => { expect(1).toBe(1); });\n",
      },
    });
    const r = prepareReview(opts(fx, { nodeModules: nm, testCommand: undefined, testFiles: ['pkg/ts/tests/bad.test.js', 'tests/plain.test.js'], ...FIRST_ROUND }));
    expect(r.baseline.ran).toBe(true);
    expect(r.baseline.exitCode).not.toBe(0);
  }, 120000);
});
