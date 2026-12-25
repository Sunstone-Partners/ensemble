'use strict';
// TRD-009-TEST: the guard hooks work from a de-symlinked copy of packages/full, which is what an
// installed `ensemble-full` is (symlinks dereferenced, no sibling packages, no npm install).
// AC-001-1 (protected-branch block), AC-001-2 (permitter intact), AC-001-3 (bundle validation),
// AC-002-2 (guards-only rules unchanged).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { validateBundleGuards } = require('../../../scripts/validate-all');

const PACKAGES = path.join(__dirname, '..', '..');
let scratch; let bundle; let proj; let home;

const env = () => {
  const e = { ...process.env, HOME: home, ENSEMBLE_PERMITTER_DISABLE: '0' };
  delete e.ENSEMBLE_GUARDS; delete e.CLAUDE_PROJECT_DIR;
  return e;
};
const run = (root, rel, input) => spawnSync(process.execPath, [path.join(root, rel)], {
  cwd: proj, env: env(), input: JSON.stringify(input), encoding: 'utf8',
});

// Node 24's cpSync keeps symlinks even with dereference: true, so copy the
// targets explicitly to mirror what the installer puts on disk.
function copyDereferenced(src, dest) {
  const stat = fs.lstatSync(src);
  if (stat.isSymbolicLink()) {
    copyDereferenced(fs.realpathSync(src), dest);
    return;
  }
  if (stat.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src)) {
      copyDereferenced(path.join(src, entry), path.join(dest, entry));
    }
    return;
  }
  fs.copyFileSync(src, dest);
}

beforeAll(() => {
  scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'full-bundle-')));
  bundle = path.join(scratch, 'full');
  copyDereferenced(path.join(PACKAGES, 'full'), bundle);
  proj = path.join(scratch, 'proj');
  home = path.join(scratch, 'home');
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  fs.mkdirSync(proj);
  spawnSync('git', ['-C', proj, 'init', '-q', '-b', 'main']);
});
afterAll(() => { fs.rmSync(scratch, { recursive: true, force: true }); });

test('the copy holds no symlinks', () => {
  const links = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isSymbolicLink()) links.push(p);
      else if (e.isDirectory()) walk(p);
    }
  };
  walk(bundle);
  expect(links).toEqual([]);
});

test('AC-001-3 every hooks.json path resolves inside the de-symlinked copy', () => {
  const text = fs.readFileSync(path.join(bundle, 'hooks', 'hooks.json'), 'utf8');
  const rels = [...text.matchAll(/\$\{CLAUDE_PLUGIN_ROOT\}\/([A-Za-z0-9._/-]+)/g)].map((m) => m[1]);
  expect(rels.length).toBeGreaterThan(0);
  for (const rel of rels) expect(fs.statSync(path.join(bundle, rel)).isFile()).toBe(true);
});

describe('AC-001-1 protected branch blocked with only ensemble-full installed', () => {
  const pre = (command) => run(bundle, 'hooks/pre-bash.js', {
    hook_event_name: 'PreToolUse', session_id: 's', tool_use_id: `tu-${Math.random()}`,
    tool_name: 'Bash', cwd: proj, tool_input: { command },
  });

  test('git commit on main exits 2 and names the rule', () => {
    const r = pre('git commit -m x');
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/protected-branch/);
  });

  test('a harmless command is allowed', () => {
    expect(pre('ls').status).toBe(0);
  });

  test('ENSEMBLE_GUARDS=0 is honoured', () => {
    const r = spawnSync(process.execPath, [path.join(bundle, 'hooks/pre-bash.js')], {
      cwd: proj, env: { ...env(), ENSEMBLE_GUARDS: '0' }, encoding: 'utf8',
      input: JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's', tool_use_id: 'tu-off', tool_name: 'Bash', cwd: proj, tool_input: { command: 'git commit -m x' } }),
    });
    expect(r.status).toBe(0);
  });
});

test('AC-001-1 the Stop hook loads from the copy and exits cleanly with no gate configured', () => {
  fs.writeFileSync(path.join(home, 'transcript.jsonl'), '{}\n');
  const r = run(bundle, 'hooks/stop-gate.js', { hook_event_name: 'Stop', session_id: 's-stop', cwd: proj, transcript_path: path.join(home, 'transcript.jsonl') });
  expect(r.status).toBe(0);
});

describe('AC-001-2 permitter still handles permission requests', () => {
  test('hooks.json PermissionRequest runs the permitter', () => {
    const cfg = JSON.parse(fs.readFileSync(path.join(bundle, 'hooks', 'hooks.json'), 'utf8'));
    const cmds = cfg.hooks.PermissionRequest.flatMap((g) => g.hooks.map((h) => h.command));
    expect(cmds.some((c) => /hooks\/permitter\.js/.test(c))).toBe(true);
  });

  test('a deny rule yields a deny decision from the copy', () => {
    const cwd = fs.mkdtempSync(path.join(scratch, 'permit-'));
    fs.mkdirSync(path.join(cwd, '.claude'));
    fs.writeFileSync(path.join(cwd, '.claude', 'settings.json'), JSON.stringify({ permissions: { deny: ['Bash(rm:*)'] } }));
    const r = spawnSync(process.execPath, [path.join(bundle, 'hooks/permitter.js')], {
      cwd, env: env(), encoding: 'utf8',
      input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'rm -rf build' } }),
    });
    expect(JSON.parse(r.stdout).hookSpecificOutput.decision.behavior).toBe('deny');
  });
});

describe('AC-001-3 bundle validation', () => {
  let log;
  beforeEach(() => { log = jest.spyOn(console, 'log').mockImplementation(() => {}); });
  afterEach(() => log.mockRestore());

  test('passes for the real packages', () => {
    expect(validateBundleGuards(PACKAGES)).toEqual([]);
  });

  test('removing a file a hook loads makes validation fail', () => {
    const copy = path.join(scratch, 'pk');
    fs.mkdirSync(copy);
    // Keep symlinks relative so the copy mirrors the repo layout.
    for (const p of ['full', 'guards', 'permitter', 'development']) {
      fs.cpSync(path.join(PACKAGES, p), path.join(copy, p), { recursive: true, verbatimSymlinks: true, filter: (s) => !/node_modules/.test(s) });
    }
    expect(validateBundleGuards(copy)).toEqual([]);
    fs.rmSync(path.join(copy, 'full/lib/guards.js'));
    expect(validateBundleGuards(copy).join('\n')).toMatch(/lib\/guards\.js/);
  });
});

describe('AC-002-2 guards-only install enforces the same rules', () => {
  test('the guards package alone blocks the same command', () => {
    const guardsCopy = path.join(scratch, 'guards');
    fs.cpSync(path.join(PACKAGES, 'guards'), guardsCopy, { recursive: true, dereference: true });
    const r = run(guardsCopy, 'hooks/pre-bash.js', {
      hook_event_name: 'PreToolUse', session_id: 's', tool_use_id: 'tu-g', tool_name: 'Bash', cwd: proj, tool_input: { command: 'git commit -m x' },
    });
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/protected-branch/);
  });

  test('full and guards hook scripts resolve to the same bytes', () => {
    for (const f of ['pre-bash.js', 'stop-gate.js']) {
      expect(fs.readFileSync(path.join(bundle, 'hooks', f), 'utf8'))
        .toBe(fs.readFileSync(path.join(PACKAGES, 'guards', 'hooks', f), 'utf8'));
    }
  });
});
