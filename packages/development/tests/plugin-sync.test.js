'use strict';

/**
 * `ensemble plugin sync`: every scenario uses real git (a bare origin, an upstream clone that
 * pushes commits, and the checkout the verb moves) and reads what happened off git and the
 * recorded state, never off the verb's own report. The entry-point scenario drives
 * `main(argv, ctx)` through the real registry and checks the output schema.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const { STATE_FILE, syncPlugin } = require('../lib/plugin-sync');
const { expectMatchesOutputSchema, makeCtx, runMain } = require('./helpers/engine-run');

jest.setTimeout(60000);

const GIT_ENV = {
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@example.com',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@example.com',
  GIT_CONFIG_GLOBAL: os.devNull,
  GIT_CONFIG_SYSTEM: os.devNull,
};
const saved = {};
beforeAll(() => {
  for (const [k, v] of Object.entries(GIT_ENV)) {
    saved[k] = process.env[k];
    process.env[k] = v;
  }
});
afterAll(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

const SKILL = (name) => `---\nname: ${name}\ndescription: a skill\n---\nbody\n`;
const dirs = [];

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env } }).trim();
}

function write(root, rel, text) {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

/** origin (bare), `up` (pushes), `live` (the checkout under test), all on `dev`. */
function fixture() {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-sync-')));
  dirs.push(base);
  const origin = path.join(base, 'origin.git');
  const up = path.join(base, 'up');
  const live = path.join(base, 'live');
  git(base, 'init', '--bare', '--quiet', '-b', 'dev', origin);
  git(base, 'clone', '--quiet', origin, up);
  git(up, 'checkout', '--quiet', '-b', 'dev');
  write(up, 'packages/dev/.claude-plugin/plugin.json', '{"name":"dev"}\n');
  write(up, 'packages/dev/skills/alpha/SKILL.md', SKILL('alpha'));
  write(up, 'packages/dev/agents/a.md', 'agent\n');
  write(up, 'packages/dev/lib/x.js', 'x\n');
  write(up, 'packages/codex/README.md', 'codex\n');
  write(up, 'package.json', '{"name":"root"}\n');
  git(up, 'add', '-A');
  git(up, 'commit', '--quiet', '-m', 'init');
  git(up, 'push', '--quiet', 'origin', 'dev');
  git(base, 'clone', '--quiet', '--branch', 'dev', origin, live);
  git(live, 'checkout', '--quiet', '--detach');
  return { live, up };
}

function push(fx, edit) {
  edit(fx.up);
  git(fx.up, 'add', '-A');
  git(fx.up, 'commit', '--quiet', '-m', 'change');
  git(fx.up, 'push', '--quiet', 'origin', 'dev');
}

function synced(fx) {
  const first = syncPlugin({ root: fx.live });
  expect(first.status).toBe('BASELINE');
  return first;
}

afterAll(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

describe('plugin sync', () => {
  test('first run records a baseline and asks nothing of the sessions', () => {
    const fx = fixture();
    const r = syncPlugin({ root: fx.live });
    expect(r).toMatchObject({ status: 'BASELINE', changed: false, actions: [], restartClaude: false });
    const state = JSON.parse(fs.readFileSync(path.join(fx.live, '.git', STATE_FILE), 'utf8'));
    expect(state.sha).toBe(git(fx.live, 'rev-parse', 'HEAD'));
  });

  test('nothing new upstream is UNCHANGED', () => {
    const fx = fixture();
    synced(fx);
    expect(syncPlugin({ root: fx.live })).toMatchObject({ status: 'UNCHANGED', changed: false, actions: [] });
  });

  test('an edited SKILL.md moves the checkout and asks for /reload-plugins only', () => {
    const fx = fixture();
    synced(fx);
    push(fx, (up) => write(up, 'packages/dev/skills/alpha/SKILL.md', `${SKILL('alpha')}more\n`));
    const r = syncPlugin({ root: fx.live });
    expect(r).toMatchObject({ status: 'SYNCED', changed: true, actions: ['/reload-plugins'], restartClaude: false });
    expect(r.categories).toEqual({ skills: 1 });
    expect(git(fx.live, 'rev-parse', 'HEAD')).toBe(git(fx.up, 'rev-parse', 'HEAD'));
    expect(syncPlugin({ root: fx.live }).status).toBe('UNCHANGED');
  });

  test('a new skill also asks for /reload-skills', () => {
    const fx = fixture();
    synced(fx);
    push(fx, (up) => write(up, 'packages/dev/skills/beta/SKILL.md', SKILL('beta')));
    expect(syncPlugin({ root: fx.live }).actions).toEqual(['/reload-plugins', '/reload-skills']);
  });

  test('a renamed skill and a changed name: field both require a restart', () => {
    const fx = fixture();
    synced(fx);
    push(fx, (up) => git(up, 'mv', 'packages/dev/skills/alpha', 'packages/dev/skills/gamma'));
    const renamed = syncPlugin({ root: fx.live });
    expect(renamed.restartClaude).toBe(true);
    expect(renamed.reasons.join(' ')).toMatch(/renamed/);

    push(fx, (up) => write(up, 'packages/dev/skills/gamma/SKILL.md', SKILL('delta')));
    const edited = syncPlugin({ root: fx.live });
    expect(edited.restartClaude).toBe(true);
    expect(edited.reasons.join(' ')).toMatch(/from alpha to delta|from .* to delta/);
  });

  test('agents ask for /reload-plugins; lib-only changes ask for nothing', () => {
    const fx = fixture();
    synced(fx);
    push(fx, (up) => write(up, 'packages/dev/agents/a.md', 'agent v2\n'));
    expect(syncPlugin({ root: fx.live }).actions).toEqual(['/reload-plugins']);
    push(fx, (up) => write(up, 'packages/dev/lib/x.js', 'x2\n'));
    const lib = syncPlugin({ root: fx.live });
    expect(lib).toMatchObject({ changed: true, actions: [], restartClaude: false });
    expect(lib.categories).toEqual({ code: 1 });
  });

  test('a Codex package change flags a Codex restart and a package.json change flags dependencies', () => {
    const fx = fixture();
    synced(fx);
    push(fx, (up) => {
      write(up, 'packages/codex/README.md', 'codex v2\n');
      write(up, 'package.json', '{"name":"root","version":"2"}\n');
    });
    const r = syncPlugin({ root: fx.live });
    expect(r).toMatchObject({ restartCodex: true, installDependencies: true, actions: [] });
  });

  test('check mode reports BEHIND without moving the checkout or recording', () => {
    const fx = fixture();
    synced(fx);
    const before = git(fx.live, 'rev-parse', 'HEAD');
    push(fx, (up) => write(up, 'packages/dev/agents/a.md', 'agent v3\n'));
    expect(syncPlugin({ root: fx.live, check: true }).status).toBe('BEHIND');
    expect(git(fx.live, 'rev-parse', 'HEAD')).toBe(before);
    expect(syncPlugin({ root: fx.live }).status).toBe('SYNCED');
  });

  test('uncommitted tracked changes are never overwritten', () => {
    const fx = fixture();
    synced(fx);
    push(fx, (up) => write(up, 'packages/dev/agents/a.md', 'agent v4\n'));
    write(fx.live, 'packages/dev/agents/a.md', 'local edit\n');
    const before = git(fx.live, 'rev-parse', 'HEAD');
    expect(syncPlugin({ root: fx.live }).status).toBe('DIRTY');
    expect(git(fx.live, 'rev-parse', 'HEAD')).toBe(before);
    expect(fs.readFileSync(path.join(fx.live, 'packages/dev/agents/a.md'), 'utf8')).toBe('local edit\n');
  });

  test('a checkout that has diverged from upstream is left alone', () => {
    const fx = fixture();
    synced(fx);
    write(fx.live, 'local.txt', 'x\n');
    git(fx.live, 'add', '-A');
    git(fx.live, 'commit', '--quiet', '-m', 'local');
    push(fx, (up) => write(up, 'packages/dev/agents/a.md', 'agent v5\n'));
    const before = git(fx.live, 'rev-parse', 'HEAD');
    expect(syncPlugin({ root: fx.live }).status).toBe('DIVERGED');
    expect(git(fx.live, 'rev-parse', 'HEAD')).toBe(before);
  });

  test('an unreachable remote is FETCH_FAILED, and a non-repository is refused', () => {
    const fx = fixture();
    expect(syncPlugin({ root: fx.live, remote: 'nowhere' }).status).toBe('FETCH_FAILED');
    const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-sync-plain-'));
    dirs.push(plain);
    expect(syncPlugin({ root: plain }).status).toBe('NOT_A_CHECKOUT');
  });

  test('the entry point answers with an envelope that matches the output schema', () => {
    const fx = fixture();
    synced(fx);
    push(fx, (up) => write(up, 'packages/dev/agents/a.md', 'agent v6\n'));
    const out = runMain(['plugin', 'sync', '--json'], makeCtx({ cwd: fx.live, env: { ...GIT_ENV, PATH: process.env.PATH } }));
    expect(out.exitCode).toBe(0);
    expect(out.envelope.status).toBe('OK');
    expect(out.envelope.data.actions).toEqual(['/reload-plugins']);
    expectMatchesOutputSchema(require('../lib/engine/verbs/plugin-sync').spec, out.envelope);
  });
});
