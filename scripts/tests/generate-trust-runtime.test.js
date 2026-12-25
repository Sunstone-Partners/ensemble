'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { check, expected, RUNTIME_TARGETS } = require('../generate-trust-runtime');

const ROOT = path.join(__dirname, '..', '..');
const scratchRoot = path.join(os.homedir(), '.omp/factory');

function scratch(prefix) {
  fs.mkdirSync(scratchRoot, { recursive: true });
  return fs.mkdtempSync(path.join(scratchRoot, prefix));
}

describe('generate-trust-runtime', () => {
  test('committed copies match their sources', () => {
    expect(check()).toEqual([]);
  });

  test.each(RUNTIME_TARGETS)('%s trust runtime loads from a copy outside the repository using only builtins', pkg => {
    const dir = scratch('trust-runtime-copy-');
    try {
      const copy = path.join(dir, pkg);
      fs.cpSync(path.join(ROOT, 'packages', pkg, 'lib', 'trust-runtime'), path.join(copy, 'lib', 'trust-runtime'), { recursive: true });
      const out = execFileSync(process.execPath, ['-e',
        `const m=require(${JSON.stringify(path.join(copy, 'lib/trust-runtime/trust-store-io.js'))});` +
        'console.log(typeof m.recordKeyedTrust, typeof m.isKeyedTrusted, typeof m.listKeyedTrust, typeof m.revokeKeyedTrust)'],
        { cwd: dir, encoding: 'utf8' });
      expect(out.trim()).toBe('function function function function');
      for (const rel of expected()) {
        if (!rel[0].includes(`packages/${pkg}/lib/trust-runtime/`)) continue;
        const requires = [...rel[1].matchAll(/require\("([^"]+)"\)/g)].map(m => m[1]);
        for (const r of requires) expect(r.startsWith('node:') || require('module').builtinModules.includes(r)).toBe(true);
      }
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  test('a hand edit, a missing file and a stray file are all reported', () => {
    const dir = scratch('trust-runtime-drift-');
    try {
      fs.cpSync(path.join(ROOT, 'packages'), path.join(dir, 'packages'), {
        recursive: true,
        filter: src => !src.includes(`${path.sep}node_modules`) && !src.endsWith(`${path.sep}dist`),
      });
      expect(check({ root: dir })).toEqual([]);
      const guards = path.join(dir, 'packages/guards/lib/trust-runtime/trust-store-io.js');
      fs.appendFileSync(guards, '// hand edit\n');
      fs.rmSync(path.join(dir, 'packages/development/lib/trust-runtime/trust-store-io.js'));
      fs.writeFileSync(path.join(dir, 'packages/development/lib/trust-runtime/stray.js'), '');
      const problems = check({ root: dir });
      expect(problems.some(p => p.startsWith('packages/guards/lib/trust-runtime/trust-store-io.js: differs'))).toBe(true);
      expect(problems.some(p => p.startsWith('packages/development/lib/trust-runtime/trust-store-io.js: missing'))).toBe(true);
      expect(problems.some(p => p.startsWith('packages/development/lib/trust-runtime/stray.js'))).toBe(true);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  test('a shared guards module is copied into development and drift in the copy is caught', () => {
    const dir = scratch('trust-runtime-shared-');
    try {
      for (const pkg of ['guards', 'development']) {
        fs.cpSync(path.join(ROOT, 'packages', pkg, 'lib', 'trust-runtime'), path.join(dir, 'packages', pkg, 'lib', 'trust-runtime'), { recursive: true });
      }
      fs.cpSync(path.join(ROOT, 'packages/agent-core/src/lifecycle-hooks'), path.join(dir, 'packages/agent-core/src/lifecycle-hooks'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'packages/guards/lib/acceptance.js'), "'use strict';\nmodule.exports = {};\n");
      let problems = check({ root: dir });
      expect(problems).toEqual(['packages/development/lib/acceptance.js: missing - run `npm run generate`']);
      require('../generate-trust-runtime').generate({ root: dir });
      expect(check({ root: dir })).toEqual([]);
      fs.appendFileSync(path.join(dir, 'packages/development/lib/acceptance.js'), '// edit\n');
      problems = check({ root: dir });
      expect(problems).toHaveLength(1);
      expect(problems[0]).toMatch(/acceptance\.js: differs/);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});
