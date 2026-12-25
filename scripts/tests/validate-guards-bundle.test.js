'use strict';
/**
 * TRD-009: ensemble-full must carry the guard hooks. Every ${CLAUDE_PLUGIN_ROOT} path in the
 * bundle's hooks.json must resolve inside the bundle, every guards hook script and lib file must
 * be mirrored from guards, the trust-runtime directory must be mirrored, and PermissionRequest
 * must still run the permitter.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { validateBundleGuards, FULL_LIB_MIRROR_OWNERS } = require('../validate-all');

const REAL_PACKAGES = path.join(__dirname, '..', '..', 'packages');

function build() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'guards-bundle-'));
  const w = (rel, text = '// x\n') => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  };
  const ln = (rel, target) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.symlinkSync(target, path.join(root, rel));
  };
  w('guards/hooks/pre-bash.js');
  w('guards/hooks/stop-gate.js');
  w('guards/lib/guards.js');
  w('guards/lib/trust-runtime/trust-store-io.js');
  w('development/lib/trust-runtime/trust-store-io.js');
  w('permitter/hooks/permitter.js');
  ln('full/hooks/pre-bash.js', '../../guards/hooks/pre-bash.js');
  ln('full/hooks/stop-gate.js', '../../guards/hooks/stop-gate.js');
  ln('full/hooks/permitter.js', '../../permitter/hooks/permitter.js');
  ln('full/lib/guards.js', '../../guards/lib/guards.js');
  ln('full/lib/trust-runtime', '../../development/lib/trust-runtime');
  w('full/hooks/hooks.json', JSON.stringify({
    hooks: {
      PermissionRequest: [{ matcher: 'Bash', hooks: [{ type: 'command', command: '"${CLAUDE_PLUGIN_ROOT}/hooks/permitter.js"' }] }],
      PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node "${CLAUDE_PLUGIN_ROOT}/hooks/pre-bash.js"' }] }],
      Stop: [{ hooks: [{ type: 'command', command: 'node "${CLAUDE_PLUGIN_ROOT}/hooks/stop-gate.js"' }] }],
    },
  }));
  return root;
}

describe('validateBundleGuards', () => {
  let root;
  let log;
  beforeEach(() => { root = build(); log = jest.spyOn(console, 'log').mockImplementation(() => {}); });
  afterEach(() => { log.mockRestore(); fs.rmSync(root, { recursive: true, force: true }); });

  test('a complete bundle passes', () => {
    expect(validateBundleGuards(root)).toEqual([]);
  });

  test('the real repository bundle passes', () => {
    expect(validateBundleGuards(REAL_PACKAGES)).toEqual([]);
  });

  test('a hook script removed from the bundle fails', () => {
    fs.rmSync(path.join(root, 'full/hooks/pre-bash.js'));
    const f = validateBundleGuards(root);
    expect(f.join('\n')).toMatch(/hooks\/pre-bash\.js/);
  });

  test('a hooks.json path that does not resolve fails', () => {
    const p = path.join(root, 'full/hooks/hooks.json');
    const j = JSON.parse(fs.readFileSync(p, 'utf8'));
    j.hooks.Stop[0].hooks[0].command = 'node "${CLAUDE_PLUGIN_ROOT}/hooks/nope.js"';
    fs.writeFileSync(p, JSON.stringify(j));
    expect(validateBundleGuards(root).join('\n')).toMatch(/nope\.js/);
  });

  test('a guards lib mirror removed from the bundle fails', () => {
    fs.rmSync(path.join(root, 'full/lib/guards.js'));
    expect(validateBundleGuards(root).join('\n')).toMatch(/lib\/guards\.js/);
  });

  test('a guards hook script not registered in hooks.json fails', () => {
    const p = path.join(root, 'full/hooks/hooks.json');
    const j = JSON.parse(fs.readFileSync(p, 'utf8'));
    delete j.hooks.Stop;
    fs.writeFileSync(p, JSON.stringify(j));
    expect(validateBundleGuards(root).join('\n')).toMatch(/stop-gate\.js.*not registered/);
  });

  test('a hook mirror that is a regular file fails', () => {
    fs.rmSync(path.join(root, 'full/hooks/stop-gate.js'));
    fs.writeFileSync(path.join(root, 'full/hooks/stop-gate.js'), '// copy\n');
    expect(validateBundleGuards(root).join('\n')).toMatch(/stop-gate\.js.*not a mirror/);
  });

  test('a missing trust-runtime directory fails', () => {
    fs.rmSync(path.join(root, 'full/lib/trust-runtime'));
    expect(validateBundleGuards(root).join('\n')).toMatch(/trust-runtime/);
  });

  test('a trust-runtime mirror lacking a file the source has fails', () => {
    fs.writeFileSync(path.join(root, 'guards/lib/trust-runtime/extra.js'), '// x\n');
    expect(validateBundleGuards(root).join('\n')).toMatch(/trust-runtime\/extra\.js/);
  });

  test('PermissionRequest no longer running the permitter fails', () => {
    const p = path.join(root, 'full/hooks/hooks.json');
    const j = JSON.parse(fs.readFileSync(p, 'utf8'));
    delete j.hooks.PermissionRequest;
    fs.writeFileSync(p, JSON.stringify(j));
    expect(validateBundleGuards(root).join('\n')).toMatch(/PermissionRequest.*permitter/);
  });
});

test('guards owns its lib mirrors in the owner map', () => {
  expect(FULL_LIB_MIRROR_OWNERS.get('guards.js')).toBe('guards');
});
