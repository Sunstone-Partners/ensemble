'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { checkConfigEdit } = require('../lib/config-protection');

const PRE = path.join(__dirname, '..', 'hooks', 'pre-bash.js');
let proj;
beforeEach(() => { proj = fs.mkdtempSync(path.join(os.tmpdir(), 'cfgprot-')); });
afterEach(() => { fs.rmSync(proj, { recursive: true, force: true }); });

const edit = (file, oldS, newS) => ({ tool_name: 'Edit', tool_input: { file_path: path.join(proj, file), old_string: oldS, new_string: newS } });
const run = (input, env = {}) => {
  const e = { ...process.env, ...env };
  delete e.CLAUDE_PROJECT_DIR;
  if (!('ENSEMBLE_GUARDS' in env)) delete e.ENSEMBLE_GUARDS;
  return spawnSync(process.execPath, [PRE], { cwd: proj, env: e, input: JSON.stringify({ cwd: proj, hook_event_name: 'PreToolUse', ...input }), encoding: 'utf8' });
};

describe('checkConfigEdit (weakening detection)', () => {
  const blocked = (file, o, n) => checkConfigEdit('Edit', { file_path: path.join(proj, file), old_string: o, new_string: n });
  test.each([
    ['.eslintrc.json', '"no-console": "error"', '"no-console": "off"'],
    ['eslint.config.js', "'no-unused-vars': 'error'", "'no-unused-vars': 0"],
    ['eslint.config.mjs', 'rules: {}', 'rules: { "x": ["off"] }'],
    ['biome.json', '"noExplicitAny": "error"', '"noExplicitAny": "off"'],
    ['.prettierrc', '{}', '{ "requirePragma": true }'],
    ['tsconfig.json', '"strict": true', '"strict": false'],
    ['tsconfig.build.json', '"strict": true,\n', ''],
    ['tsconfig.json', '"noImplicitAny": true', '"noImplicitAny": false'],
    ['ruff.toml', 'ignore = ["E501"]', 'ignore = ["E501", "F401"]'],
    ['.rubocop.yml', 'Style/Foo:\n  Enabled: true', 'Style/Foo:\n  Enabled: false'],
    ['jest.config.js', 'branches: 80', 'branches: 50'],
    ['jest.config.js', 'coverageThreshold: { global: { lines: 90 } }', 'coverageThreshold: {}'],
    ['vitest.config.ts', 'lines: 80', 'lines: 10'],
    ['.coveragerc', 'fail_under = 90', 'fail_under = 40'],
    ['jest.config.js', 'testPathIgnorePatterns: []', 'testPathIgnorePatterns: ["/tests/"]'],
  ])('blocks weakening %s', (file, o, n) => {
    const r = blocked(file, o, n);
    expect(r).toBeTruthy();
    expect(r.reasons.length).toBeGreaterThan(0);
  });

  test.each([
    ['.eslintrc.json', '"no-console": "off"', '"no-console": "error"'],
    ['tsconfig.json', '"strict": false', '"strict": true'],
    ['jest.config.js', 'branches: 50', 'branches: 80'],
    ['ruff.toml', 'ignore = ["E501", "F401"]', 'ignore = ["E501"]'],
    ['tsconfig.json', '"target": "es2020"', '"target": "es2022"'],
    ['src/app.ts', 'strict: true', 'strict: false'],
    ['README.md', 'a', 'b'],
  ])('allows %s', (file, o, n) => { expect(blocked(file, o, n)).toBeNull(); });

  describe('review fixes (#741)', () => {
    const write = (file, before, after) => {
      const f = path.join(proj, file);
      fs.writeFileSync(f, before);
      return checkConfigEdit('Write', { file_path: f, content: after });
    };
    test('a bundler exclude in vite.config is not a test weakening, a test-runner ignore still is', () => {
      expect(write('vite.config.ts', 'export default {}\n', "export default { optimizeDeps: { exclude: ['fsevents'] } }\n")).toBeNull();
      expect(write('vite.config.ts', 'export default { test: { testPathIgnorePatterns: [] } }\n', 'export default { test: { testPathIgnorePatterns: ["/tests/"] } }\n')).toBeTruthy();
      expect(write('vite.config.ts', 'export default { test: { coverage: { lines: 80 } } }\n', 'export default { test: { coverage: { lines: 10 } } }\n')).toBeTruthy();
      // vitest.config keeps the broad signal
      expect(write('vitest.config.ts', 'export default {}\n', "export default { test: { exclude: ['a'] } }\n")).toBeTruthy();
    });
    test('a rule added at warn is a strengthening edit and passes; an error turned into a warn still blocks (#748)', () => {
      expect(write('.eslintrc.json', '{"rules":{"semi":"error"}}\n', '{"rules":{"semi":"error","no-console":"warn"}}\n')).toBeNull();
      expect(write('.eslintrc.yml', 'rules:\n  semi: error\n', 'rules:\n  semi: error\n  no-console: warn\n')).toBeNull();
      expect(write('.eslintrc.json', '{"rules":{"semi":"error"}}\n', '{"rules":{"semi":"warn"}}\n')).toBeTruthy();
      // the downgrade is seen even when the same edit adds an error elsewhere
      expect(write('.eslintrc.json', '{"rules":{"semi":"error"}}\n', '{"rules":{"semi":"warn","quotes":"error"}}\n')).toBeTruthy();
      expect(write('.eslintrc.json', '{"rules":{"semi":["error","always"]}}\n', '{"rules":{"semi":["warn","always"]}}\n')).toBeTruthy();
      // fragments without the key are still read by count
      expect(checkConfigEdit('Edit', { file_path: path.join(proj, '.eslintrc.json'), old_string: '"error"', new_string: '"warn"' })).toBeTruthy();
      expect(checkConfigEdit('Edit', { file_path: path.join(proj, '.eslintrc.json'), old_string: '{}', new_string: '{"no-console":"warn"}' })).toBeNull();
    });
    test('an error turned into a warn is caught in a file with many more errors than warns', () => {
      const rules = (sev) => `export default [{ rules: {\n  'a': '${sev[0]}',\n  'b': 'error',\n  'c': 'error',\n  'd': 'error',\n  'e': 'error',\n} }];\n`;
      expect(write('eslint.config.js', rules(['error']), rules(['warn']))).toBeTruthy();
      expect(write('eslint.config.js', rules(['warn']), rules(['error']))).toBeNull(); // strengthening passes
      expect(write('eslint.config.js', rules(['error']), rules(['error']))).toBeNull();
    });
    test.each([
      ['eslint.config.js', 'export default [{ rules: { eqeqeq: 2, semi: 2 } }];\n', 'export default [{ rules: { eqeqeq: 0, semi: 2 } }];\n'],
      ['eslint.config.js', 'export default [{ rules: { semi: 2 } }];\n', 'export default [{ rules: { semi: 0 } }];\n'],
      ['eslint.config.js', 'export default [{ rules: { "no-console": 2 } }];\n', 'export default [{ rules: { "no-console": 0 } }];\n'],
      ['.eslintrc.yml', 'rules:\n  no-console: error\n', 'rules:\n  no-console: off\n'],
      ['.eslintrc.yml', 'rules:\n  no-console: error\n', 'rules:\n  no-console: warn\n'],
      ['.eslintrc.yml', 'rules:\n  no-console: error\n', 'rules:\n  no-console: 0\n'],
    ])('turning a rule off is caught when the key is not quoted: %s', (file, before, after) => {
      expect(write(file, before, after)).toBeTruthy();
    });
    test('unrelated numeric keys and strengthening edits in an unquoted config pass', () => {
      expect(write('eslint.config.js', 'export default [{ rules: { semi: 2 } }];\n', 'export default [{ rules: { semi: 2, eqeqeq: 2 } }];\n')).toBeNull();
      expect(write('.eslintrc.yml', 'rules:\n  no-console: off\n', 'rules:\n  no-console: error\n')).toBeNull();
    });
  });

  test('MultiEdit is checked across all edits', () => {
    const r = checkConfigEdit('MultiEdit', { file_path: path.join(proj, 'tsconfig.json'), edits: [
      { old_string: 'a', new_string: 'b' }, { old_string: '"strict": true', new_string: '"strict": false' }] });
    expect(r).toBeTruthy();
  });

  test('Write compares against the file on disk; creating a new config is allowed', () => {
    const f = path.join(proj, 'tsconfig.json');
    expect(checkConfigEdit('Write', { file_path: f, content: '{"compilerOptions":{"strict":false}}' })).toBeNull();
    fs.writeFileSync(f, '{"compilerOptions":{"strict":true}}');
    expect(checkConfigEdit('Write', { file_path: f, content: '{"compilerOptions":{"strict":false}}' })).toBeTruthy();
    expect(checkConfigEdit('Write', { file_path: f, content: '{"compilerOptions":{"strict":true,"target":"es2022"}}' })).toBeNull();
  });

  test('malformed input fails open', () => {
    expect(checkConfigEdit('Edit', null)).toBeNull();
    expect(checkConfigEdit('Edit', { file_path: 5 })).toBeNull();
    expect(checkConfigEdit('Edit', { file_path: '/x/tsconfig.json', old_string: {}, new_string: 7 })).toBeNull();
  });
});

describe('whole-file comparison for Edit', () => {
  const e = (f, o, n) => checkConfigEdit('Edit', { file_path: f, old_string: o, new_string: n });
  test('value-only edits are caught using the file on disk', () => {
    const j = path.join(proj, 'jest.config.js');
    fs.writeFileSync(j, 'module.exports = { coverageThreshold: { global: { lines: 80 } } };');
    expect(e(j, '80', '10')).toBeTruthy();
    const t = path.join(proj, 'tsconfig.json');
    fs.writeFileSync(t, '{"compilerOptions":{"strict": true}}');
    expect(e(t, 'true', 'false')).toBeTruthy();
    expect(e(t, 'true', 'true')).toBeNull();
  });
  test('relative file_path resolves against cwd', () => {
    fs.writeFileSync(path.join(proj, 'tsconfig.json'), '{"strict": true}');
    expect(checkConfigEdit('Write', { file_path: 'tsconfig.json', content: '{"strict": false}' }, proj)).toBeTruthy();
  });
});

describe('pre-bash hook, config-protection', () => {
  const weak = () => edit('tsconfig.json', '"strict": true', '"strict": false');

  test('blocks with exit 2, steers to fix the code, names rule and off switch', () => {
    const r = run(weak());
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/\[config-protection\]/);
    expect(r.stderr).toMatch(/fix the code/i);
    expect(r.stderr).toContain('{"disable": ["config-protection"]}');
    expect(r.stderr).toContain('ENSEMBLE_GUARDS=0');
  });

  test('disable list in .ensemble/guards.json turns it off', () => {
    fs.mkdirSync(path.join(proj, '.ensemble'));
    fs.writeFileSync(path.join(proj, '.ensemble', 'guards.json'), JSON.stringify({ disable: ['config-protection'] }));
    expect(run(weak()).status).toBe(0);
  });

  test('ENSEMBLE_GUARDS=0 turns it off', () => {
    expect(run(weak(), { ENSEMBLE_GUARDS: '0' }).status).toBe(0);
  });

  test('an unrelated disable does not turn it off', () => {
    fs.mkdirSync(path.join(proj, '.ensemble'));
    fs.writeFileSync(path.join(proj, '.ensemble', 'guards.json'), JSON.stringify({ disable: ['bypass-flags'] }));
    expect(run(weak()).status).toBe(2);
  });

  test('non-weakening edit and non-config file pass', () => {
    expect(run(edit('tsconfig.json', '"strict": false', '"strict": true')).status).toBe(0);
    expect(run(edit('src/a.ts', 'strict: true', 'strict: false')).status).toBe(0);
  });

  test('fails open on internal error (malformed guards.json and garbage stdin)', () => {
    fs.mkdirSync(path.join(proj, '.ensemble'));
    fs.writeFileSync(path.join(proj, '.ensemble', 'guards.json'), '{not json');
    expect(run(edit('tsconfig.json', 1, 2)).status).toBe(0);
    const r = spawnSync(process.execPath, [PRE], { cwd: proj, input: 'not json', encoding: 'utf8' });
    expect(r.status).toBe(0);
  });

  test('fails open when the check itself throws', () => {
    // existing path is a directory: readFileSync throws inside the check
    fs.mkdirSync(path.join(proj, 'tsconfig.json'));
    expect(run({ tool_name: 'Write', tool_input: { file_path: path.join(proj, 'tsconfig.json'), content: '{"strict":false}' } }).status).toBe(0);
  });
});

describe('input size cannot outlast the hook timeout (#748)', () => {
  // hooks.json gives PreToolUse 10 s and a timed-out hook allows the edit, so a weakening edit padded with a hostile run must still
  // be decided quickly and still be blocked.
  const big = 200000;
  const timed = (fn) => { const t = Date.now(); const r = fn(); return [r, Date.now() - t]; };
  const edit = (file, o, n) => ({ file_path: path.join(proj, file), old_string: o, new_string: n });
  test.each([
    ['a long run of key characters', 'a'.repeat(big)],
    ['a long run of dotted key characters', 'a.b-'.repeat(big / 4)],
    ['repeated keywords with no value', 'ignore '.repeat(big / 7)],
    ['repeated list openers', 'exclude: ['.repeat(big / 10)],
    ['a keyword followed by many spaces', `branches${' '.repeat(big)}x`],
    ['repeated quotes', "'a".repeat(big / 2)],
  ])('%s is scanned quickly and the weakening edit is still blocked', (_name, pad) => {
    for (const file of ['.eslintrc.json', 'jest.config.js', '.ruff.toml']) {
      const o = file === '.eslintrc.json' ? '"no-console": "error"' : file === 'jest.config.js' ? 'coverageThreshold: { global: { lines: 80 } }' : 'line-length = 100';
      const n = file === '.eslintrc.json' ? `"no-console": "off", "x": "${pad}"` : file === 'jest.config.js' ? `coverageThreshold: { global: { lines: 10 } } // ${pad}` : `line-length = 100\nignore = ["E501"]\n# ${pad}`;
      const [result, ms] = timed(() => checkConfigEdit('Edit', edit(file, o, n)));
      expect(ms).toBeLessThan(2000);
      expect(result).toBeTruthy();
    }
  });
  test('a 150 KB run of word characters in new_string is decided in under two seconds', () => {
    const [result, ms] = timed(() => checkConfigEdit('Edit', edit('.eslintrc.json', '"semi": "error"', `"semi": "off", "pad": "${'w'.repeat(150000)}"`)));
    expect(ms).toBeLessThan(2000);
    expect(result).toBeTruthy();
  });
});
