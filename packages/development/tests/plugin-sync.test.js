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
  write(up, 'packages/dev/package.json', '{"name":"dev","version":"1.0.0","dependencies":{}}\n');
  write(up, 'packages/skills/package.json', '{"name":"skills","dependencies":{}}\n');
  write(up, '.claude-plugin/marketplace.json', '{"name":"m"}\n');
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
    expect(renamed.actions).toEqual(['/reload-plugins', '/reload-skills']);

    push(fx, (up) => write(up, 'packages/dev/skills/gamma/SKILL.md', SKILL('delta')));
    const edited = syncPlugin({ root: fx.live });
    expect(edited.restartClaude).toBe(true);
    expect(edited.reasons.join(' ')).toMatch(/from alpha to delta/);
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
      write(up, 'package.json', '{"name":"root","version":"2","dependencies":{"left-pad":"1.0.0"}}\n');
    });
    const r = syncPlugin({ root: fx.live });
    expect(r).toMatchObject({ restartCodex: true, installDependencies: true, actions: [] });
  });

  test('check mode reports BEHIND without moving the checkout or recording', () => {
    const fx = fixture();
    synced(fx);
    const before = git(fx.live, 'rev-parse', 'HEAD');
    push(fx, (up) => write(up, 'packages/dev/agents/a.md', 'agent v3\n'));
    const peek = syncPlugin({ root: fx.live, check: true });
    expect(peek).toMatchObject({ status: 'BEHIND', changed: true, actions: ['/reload-plugins'] });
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

  test('a missing branch is FETCH_FAILED, and a non-repository is refused', () => {
    const fx = fixture();
    expect(syncPlugin({ root: fx.live, branch: 'no-such-branch' }).status).toBe('FETCH_FAILED');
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

  test('a first move is reported, not swallowed as a baseline (nothing recorded, checkout behind)', () => {
    const fx = fixture();
    push(fx, (up) => write(up, 'packages/dev/agents/a.md', 'agent first move\n'));
    const r = syncPlugin({ root: fx.live });
    expect(r).toMatchObject({ status: 'SYNCED', previous: null, changed: true, actions: ['/reload-plugins'] });
    expect(syncPlugin({ root: fx.live }).status).toBe('UNCHANGED');
  });

  test('a recorded commit that no longer exists falls back to the commit the sync started from', () => {
    const fx = fixture();
    fs.writeFileSync(path.join(fx.live, '.git', STATE_FILE), JSON.stringify({ sha: 'f'.repeat(40) }));
    push(fx, (up) => write(up, 'packages/dev/agents/a.md', 'agent after bad record\n'));
    expect(syncPlugin({ root: fx.live })).toMatchObject({ status: 'SYNCED', actions: ['/reload-plugins'] });
  });

  test('check mode on a first run records nothing, and reports what a first move would need', () => {
    const fx = fixture();
    expect(syncPlugin({ root: fx.live, check: true }).status).toBe('BASELINE');
    expect(fs.existsSync(path.join(fx.live, '.git', STATE_FILE))).toBe(false);
    push(fx, (up) => write(up, 'packages/dev/agents/a.md', 'agent peek\n'));
    const r = syncPlugin({ root: fx.live, check: true });
    expect(r).toMatchObject({ status: 'BEHIND', actions: ['/reload-plugins'] });
    expect(fs.existsSync(path.join(fx.live, '.git', STATE_FILE))).toBe(false);
  });

  test('check mode says DIVERGED and DIRTY as a real sync would, and PENDING when only the record is stale', () => {
    const diverged = fixture();
    synced(diverged);
    write(diverged.live, 'local.txt', 'x\n');
    git(diverged.live, 'add', '-A');
    git(diverged.live, 'commit', '--quiet', '-m', 'local');
    push(diverged, (up) => write(up, 'packages/dev/agents/a.md', 'agent d\n'));
    expect(syncPlugin({ root: diverged.live, check: true }).status).toBe('DIVERGED');

    const dirty = fixture();
    synced(dirty);
    push(dirty, (up) => write(up, 'packages/dev/agents/a.md', 'agent e\n'));
    write(dirty.live, 'packages/dev/agents/a.md', 'local edit\n');
    expect(syncPlugin({ root: dirty.live, check: true }).status).toBe('DIRTY');

    const stale = fixture();
    synced(stale);
    push(stale, (up) => write(up, 'packages/dev/agents/a.md', 'agent f\n'));
    git(stale.live, 'fetch', '--quiet', 'origin', 'dev');
    git(stale.live, 'merge', '--quiet', '--ff-only', 'FETCH_HEAD');
    const before = fs.readFileSync(path.join(stale.live, '.git', STATE_FILE), 'utf8');
    const r = syncPlugin({ root: stale.live, check: true });
    expect(r).toMatchObject({ status: 'PENDING', actions: ['/reload-plugins'] });
    expect(fs.readFileSync(path.join(stale.live, '.git', STATE_FILE), 'utf8')).toBe(before);
    expect(syncPlugin({ root: stale.live }).status).toBe('SYNCED');
  });

  test('a remote or branch that git would read as an option is refused before git runs', () => {
    const fx = fixture();
    const marker = path.join(fx.live, 'pwned');
    const flag = `--upload-pack=touch ${marker}`;
    expect(syncPlugin({ root: fx.live, remote: flag })).toMatchObject({ status: 'INVALID_REF' });
    expect(syncPlugin({ root: fx.live, branch: flag })).toMatchObject({ status: 'INVALID_REF' });
    expect(syncPlugin({ root: fx.live, branch: '-x' }).status).toBe('INVALID_REF');
    expect(syncPlugin({ root: fx.live, branch: 'a..b' }).status).toBe('INVALID_REF');
    expect(syncPlugin({ root: fx.live, remote: 'nowhere' }).status).toBe('INVALID_REF');
    expect(fs.existsSync(marker)).toBe(false);
  });

  test('an untracked file that blocks the fast-forward is MERGE_FAILED and nothing moves', () => {
    const fx = fixture();
    synced(fx);
    push(fx, (up) => write(up, 'collide.txt', 'upstream\n'));
    write(fx.live, 'collide.txt', 'mine\n');
    const before = git(fx.live, 'rev-parse', 'HEAD');
    expect(syncPlugin({ root: fx.live }).status).toBe('MERGE_FAILED');
    expect(git(fx.live, 'rev-parse', 'HEAD')).toBe(before);
    expect(fs.readFileSync(path.join(fx.live, 'collide.txt'), 'utf8')).toBe('mine\n');
  });

  test('a deleted skill, a skill moved out of skills/, and a deleted package all ask for a reload', () => {
    const fx = fixture();
    synced(fx);
    push(fx, (up) => git(up, 'rm', '-q', 'packages/dev/skills/alpha/SKILL.md'));
    expect(syncPlugin({ root: fx.live }).actions).toEqual(['/reload-plugins', '/reload-skills']);

    const moved = fixture();
    synced(moved);
    push(moved, (up) => {
      fs.mkdirSync(path.join(up, 'packages/dev/docs'), { recursive: true });
      git(up, 'mv', 'packages/dev/skills/alpha/SKILL.md', 'packages/dev/docs/alpha.md');
    });
    expect(syncPlugin({ root: moved.live }).actions).toContain('/reload-skills');

    const gone = fixture();
    synced(gone);
    push(gone, (up) => git(up, 'rm', '-q', '-r', 'packages/dev'));
    const r = syncPlugin({ root: gone.live });
    expect(r.actions).toContain('/reload-plugins');
    expect(r.categories.other).toBeUndefined();
  });

  test('CRLF and quoted skill names are read, so only a real rename restarts', () => {
    const fx = fixture();
    synced(fx);
    push(fx, (up) => write(up, 'packages/dev/skills/alpha/SKILL.md', '---\r\nname: "alpha"\r\ndescription: a skill\r\n---\r\nbody\r\n'));
    expect(syncPlugin({ root: fx.live })).toMatchObject({ restartClaude: false, actions: ['/reload-plugins'] });
    push(fx, (up) => write(up, 'packages/dev/skills/alpha/SKILL.md', '---\r\nname: "omega"\r\ndescription: a skill\r\n---\r\nbody\r\n'));
    expect(syncPlugin({ root: fx.live }).restartClaude).toBe(true);
  });

  test('dependencies: a version bump needs no install, a dependency edit and a lockfile do, and nothing is counted twice', () => {
    const fx = fixture();
    synced(fx);
    push(fx, (up) => write(up, 'packages/dev/package.json', '{"name":"dev","version":"1.0.1","dependencies":{}}\n'));
    const bump = syncPlugin({ root: fx.live });
    expect(bump).toMatchObject({ installDependencies: false });
    expect(bump.categories).toEqual({ dependencies: 1 });

    push(fx, (up) => write(up, 'packages/dev/package.json', '{"name":"dev","version":"1.0.1","dependencies":{"left-pad":"1.0.0"}}\n'));
    expect(syncPlugin({ root: fx.live }).installDependencies).toBe(true);

    push(fx, (up) => write(up, 'packages/skills/package.json', '{"name":"skills","dependencies":{"x":"1"}}\n'));
    expect(syncPlugin({ root: fx.live }).installDependencies).toBe(true);

    push(fx, (up) => write(up, 'package.json', '{"name":"root","version":"3"}\n'));
    const root = syncPlugin({ root: fx.live });
    expect(root.categories).toEqual({ dependencies: 1 });
    expect(root.installDependencies).toBe(false);

    push(fx, (up) => write(up, 'package-lock.json', '{}\n'));
    expect(syncPlugin({ root: fx.live }).installDependencies).toBe(true);
  });

  test('plugin-root files and the root marketplace manifest ask for a reload', () => {
    const fx = fixture();
    synced(fx);
    push(fx, (up) => write(up, 'packages/dev/.mcp.json', '{}\n'));
    expect(syncPlugin({ root: fx.live })).toMatchObject({ actions: ['/reload-plugins'], categories: { mcp: 1 } });
    push(fx, (up) => write(up, '.claude-plugin/marketplace.json', '{"name":"m2"}\n'));
    expect(syncPlugin({ root: fx.live })).toMatchObject({ actions: ['/reload-plugins'], categories: { manifest: 1 } });
  });

  test('run from a subdirectory, the paths still resolve against the repository top', () => {
    const fx = fixture();
    synced(fx);
    push(fx, (up) => write(up, 'packages/dev/agents/a.md', 'agent sub\n'));
    const r = syncPlugin({ root: path.join(fx.live, 'packages', 'dev') });
    expect(r).toMatchObject({ status: 'SYNCED', actions: ['/reload-plugins'] });
  });

  test('a package that upstream adds is recognised in check mode, before the checkout moves', () => {
    const fx = fixture();
    synced(fx);
    push(fx, (up) => {
      write(up, 'packages/newpkg/.claude-plugin/plugin.json', '{"name":"newpkg"}\n');
      write(up, 'packages/newpkg/agents/a.md', 'agent\n');
    });
    const r = syncPlugin({ root: fx.live, check: true });
    expect(r.status).toBe('BEHIND');
    expect(r.actions).toContain('/reload-plugins');
    expect(r.categories.other).toBeUndefined();
  });

  test('a skill that git sees as deleted plus added (moved and rewritten) asks for a restart', () => {
    const fx = fixture();
    synced(fx);
    push(fx, (up) => {
      git(up, 'rm', '-q', 'packages/dev/skills/alpha/SKILL.md');
      write(up, 'packages/dev/skills/omega/SKILL.md', '---\nname: omega\ndescription: something else entirely, rewritten\n---\nnew body text\n');
    });
    const r = syncPlugin({ root: fx.live });
    expect(r.actions).toEqual(['/reload-plugins', '/reload-skills']);
    expect(r.restartClaude).toBe(true);
    expect(r.reasons.join(' ')).toMatch(/removed and another added/);
  });

  test('a renamed skill is one file in the totals, not two', () => {
    const fx = fixture();
    synced(fx);
    push(fx, (up) => {
      fs.mkdirSync(path.join(up, 'packages/dev/skills/beta'), { recursive: true });
      git(up, 'mv', 'packages/dev/skills/alpha/SKILL.md', 'packages/dev/skills/beta/SKILL.md');
    });
    const r = syncPlugin({ root: fx.live });
    expect(r.files).toBe(1);
    expect(r.categories).toEqual({ skills: 1 });
    expect(r.restartClaude).toBe(true);
  });

  test('a checkout that is ahead of upstream reports what its own commits changed and moves nothing', () => {
    const fx = fixture();
    synced(fx);
    write(fx.live, 'packages/dev/agents/local.md', 'local agent\n');
    git(fx.live, 'add', '-A');
    git(fx.live, 'commit', '--quiet', '-m', 'local');
    const head = git(fx.live, 'rev-parse', 'HEAD');
    const r = syncPlugin({ root: fx.live });
    expect(r).toMatchObject({ status: 'SYNCED', actions: ['/reload-plugins'] });
    expect(r.note).toMatch(/^Reported/);
    expect(git(fx.live, 'rev-parse', 'HEAD')).toBe(head);
    expect(syncPlugin({ root: fx.live }).status).toBe('UNCHANGED');
  });

  test('a codex manifest edit restarts Codex, and a lockfile of any package manager asks for an install', () => {
    const fx = fixture();
    synced(fx);
    push(fx, (up) => write(up, 'packages/codex/package.json', '{"name":"codex","version":"2"}\n'));
    const codex = syncPlugin({ root: fx.live });
    expect(codex).toMatchObject({ restartCodex: true, installDependencies: false, categories: { codex: 1 } });
    push(fx, (up) => write(up, 'pnpm-lock.yaml', 'lock\n'));
    expect(syncPlugin({ root: fx.live }).installDependencies).toBe(true);
  });

  test('check mode reads a changed skill name from the pending commits', () => {
    const fx = fixture();
    synced(fx);
    push(fx, (up) => write(up, 'packages/dev/skills/alpha/SKILL.md', '---\nname: delta\ndescription: d\n---\nbody\n'));
    const r = syncPlugin({ root: fx.live, check: true });
    expect(r).toMatchObject({ status: 'BEHIND', restartClaude: true });
    expect(r.reasons.join(' ')).toMatch(/from alpha to delta/);
  });

  test('--hold reports the move but records nothing until --ack, so a lost report can be re-read', () => {
    const fx = fixture();
    synced(fx);
    push(fx, (up) => write(up, 'packages/dev/agents/a.md', 'agent deferred\n'));
    const moved = syncPlugin({ root: fx.live, hold: true });
    expect(moved).toMatchObject({ status: 'SYNCED', actions: ['/reload-plugins'] });
    // The caller crashed before acting: the next run still reports the same change.
    const again = syncPlugin({ root: fx.live, hold: true });
    expect(again).toMatchObject({ status: 'SYNCED', actions: ['/reload-plugins'] });
    const acked = syncPlugin({ root: fx.live, ack: true });
    expect(acked.status).toBe('ACKED');
    expect(syncPlugin({ root: fx.live }).status).toBe('UNCHANGED');
  });

  test('--hold on the first move of an unrecorded checkout reports it again on every run until the ack', () => {
    const fx = fixture();
    push(fx, (up) => write(up, 'packages/dev/agents/a.md', 'agent first hold\n'));
    const first = syncPlugin({ root: fx.live, hold: true });
    expect(first).toMatchObject({ status: 'SYNCED', actions: ['/reload-plugins'] });
    const second = syncPlugin({ root: fx.live, hold: true });
    expect(second).toMatchObject({ status: 'SYNCED', actions: ['/reload-plugins'] });
    expect(syncPlugin({ root: fx.live, ack: true }).status).toBe('ACKED');
    expect(syncPlugin({ root: fx.live }).status).toBe('UNCHANGED');
  });

  test('a branch written as @{-1} is refused, not expanded', () => {
    const fx = fixture();
    expect(syncPlugin({ root: fx.live, branch: '@{-1}' }).status).toBe('INVALID_REF');
  });

  test('the record is replaced by rename, leaving no temp file behind', () => {
    const fx = fixture();
    synced(fx);
    const leftovers = fs.readdirSync(path.join(fx.live, '.git')).filter((n) => n.startsWith(STATE_FILE) && n !== STATE_FILE);
    expect(leftovers).toEqual([]);
  });

  test('a GIT_DIR inherited from a hook does not retarget the sync', () => {
    const fx = fixture();
    synced(fx);
    push(fx, (up) => write(up, 'packages/dev/agents/a.md', 'agent env\n'));
    const saved = process.env.GIT_DIR;
    process.env.GIT_DIR = path.join(fx.up, '.git');
    try {
      expect(syncPlugin({ root: fx.live })).toMatchObject({ status: 'SYNCED', actions: ['/reload-plugins'] });
    } finally {
      if (saved === undefined) delete process.env.GIT_DIR;
      else process.env.GIT_DIR = saved;
    }
  });

  test('a skill name line padded with a very long run of blanks is read in linear time', () => {
    const fx = fixture();
    synced(fx);
    push(fx, (up) => write(up, 'packages/dev/skills/alpha/SKILL.md', `---\nname: alpha${' '.repeat(100000)}x\ndescription: a skill\n---\nbody\n`));
    const started = Date.now();
    const report = syncPlugin({ root: fx.live });
    expect(Date.now() - started).toBeLessThan(5000);
    expect(report.status).toBe('SYNCED');
  });

  test('--ack cannot be combined with --check or --hold', () => {
    const fx = fixture();
    synced(fx);
    expect(syncPlugin({ root: fx.live, ack: true, check: true }).status).toBe('INVALID_USAGE');
    expect(syncPlugin({ root: fx.live, ack: true, hold: true }).status).toBe('INVALID_USAGE');
  });

  test('through the entry point a refusal exits 1 and an unreachable branch exits 5, each carrying the report', () => {
    const fx = fixture();
    synced(fx);
    push(fx, (up) => write(up, 'packages/dev/agents/a.md', 'agent g\n'));
    write(fx.live, 'packages/dev/agents/a.md', 'local edit\n');
    const ctx = () => makeCtx({ cwd: fx.live, env: { ...GIT_ENV, PATH: process.env.PATH } });
    const dirty = runMain(['plugin', 'sync', '--json'], ctx());
    expect(dirty.exitCode).toBe(1);
    expect(dirty.envelope.status).toBe('REFUSED');
    expect(JSON.stringify(dirty.envelope)).toMatch(/DIRTY/);

    // The flag parser already refuses an option-shaped value (exit 2); a plain name the checkout lacks is refused by the verb.
    expect(runMain(['plugin', 'sync', '--json', '--remote=--upload-pack=x'], ctx()).exitCode).toBe(2);
    const bad = runMain(['plugin', 'sync', '--json', '--remote', 'nowhere'], ctx());
    expect(bad.exitCode).toBe(1);
    expect(JSON.stringify(bad.envelope)).toMatch(/INVALID_REF/);

    git(fx.live, 'checkout', '--quiet', '--', 'packages/dev/agents/a.md');
    const missing = runMain(['plugin', 'sync', '--json', '--branch', 'no-such-branch'], ctx());
    expect(missing.exitCode).toBe(5);
    expect(missing.envelope.status).toBe('UNAVAILABLE');
  });
});
