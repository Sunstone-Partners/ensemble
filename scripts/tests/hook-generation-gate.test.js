'use strict';
// TRD-023 / REQ-014 AC-014-3: generated output for the hook features is current, and the check that says so can fail.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const trustRuntime = require('../generate-trust-runtime');

const ROOT = path.join(__dirname, '..', '..');
const node = (args) => spawnSync(process.execPath, args, { cwd: ROOT, encoding: 'utf8', timeout: 120000 });

describe('AC-014-3: generation and validation', () => {
  test.each([
    ['markdown (agents, commands)', ['scripts/generate-markdown.js', '--validate']],
    ['run-index lib', ['scripts/generate-run-index-lib.js', '--check']],
    ['bead hook runtime', ['scripts/generate-bead-hooks-lib.js', '--check']],
    ['trust runtime and shared guards modules', ['scripts/generate-trust-runtime.js', '--check']],
    ['pi vendored output', ['scripts/validate-pi-generated.js']],
  ])('%s is current', (_name, args) => {
    const r = node(args);
    expect(r.stderr + r.stdout).not.toMatch(/drift|differs|missing - run/i);
    expect(r.status).toBe(0);
  });

  test('every hook script registered by full resolves to its owning plugin source (symlink, not a stale copy)', () => {
    const hooks = path.join(ROOT, 'packages', 'full', 'hooks');
    const registered = fs.readFileSync(path.join(hooks, 'hooks.json'), 'utf8').match(/hooks\/[A-Za-z0-9._-]+\.js/g);
    for (const rel of new Set(registered)) {
      const link = path.join(hooks, path.basename(rel));
      if (path.basename(rel) === 'old-guards-check.js') continue; // authored in full itself
      expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
      expect(fs.statSync(link).isFile()).toBe(true);
    }
  });

  test('the check fails when a generated shared guards module is edited by hand', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ensemble-hgg-'));
    try {
      const copy = (rel) => fs.cpSync(path.join(ROOT, rel), path.join(dir, rel), { recursive: true });
      copy('packages/agent-core/src/lifecycle-hooks');
      copy('packages/guards/lib');
      for (const pkg of trustRuntime.RUNTIME_TARGETS) copy(`packages/${pkg}/lib/trust-runtime`);
      for (const f of trustRuntime.SHARED_GUARDS_LIB) copy(`packages/development/lib/${f}`);
      expect(trustRuntime.check({ root: dir })).toEqual([]);
      fs.appendFileSync(path.join(dir, 'packages/development/lib/self-accept.js'), '// hand edit\n');
      expect(trustRuntime.check({ root: dir }).join('\n')).toMatch(/packages\/development\/lib\/self-accept\.js: differs/);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});
