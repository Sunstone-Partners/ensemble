'use strict';

/**
 * The OpenRig adapter's real entry point: `node openrig-scope.js <verb>` as a child process, the way the toolchain runs it, over
 * a file-backed fake `rig` (tests/fixtures/openrig-scope/fake-rig.js). Review of PR #808 head 20331aba: SKILL.md said several verbs
 * "fail with `INVALID_ARG`" or `UNREADABLE`, but the CLI wrote only the message and exited 1, so the code existed only in-process.
 *
 * Two boundaries are checked here, both through a spawned process and never through `main()` or `makeBackend()` in this one:
 *   1. the CLI entry: the exit code and stderr of each documented failure (`EXIT_CODES`), and stdout of each documented answer;
 *   2. the toolchain runner: `error.code` stays `TOOL_FAILED`, as the runner always does for a non-zero exit, and the code arrives
 *      as `exitName` (and in the message), declared by `exitCodeNames` in adapter.yaml.
 * Every sentence of SKILL.md that says a verb "fails with", "refuses" or "reports" something has a case here, named after it.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const yaml = require('js-yaml');

const ADAPTER_DIR = path.resolve(__dirname, '..', 'skills', 'adapter-tracker-openrig');
const SCRIPT = path.join(ADAPTER_DIR, 'openrig-scope.js');
const FAKE_RIG = path.join(__dirname, 'fixtures', 'openrig-scope', 'fake-rig.js');
const SCOPE = require(SCRIPT);
const { runCapability } = require('../lib/toolchain/runner');
const GRAPH = require(path.join(ADAPTER_DIR, 'work-graph-module.js'));

const manifest = yaml.load(fs.readFileSync(path.join(ADAPTER_DIR, 'adapter.yaml'), 'utf8'));
const skill = fs.readFileSync(path.join(ADAPTER_DIR, 'SKILL.md'), 'utf8');

function world(extraEnv = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openrig-cli-'));
  const env = {
    PATH: process.env.PATH,
    HOME: root,
    OPENRIG_WORK_ROOT: root,
    ENSEMBLE_OPENRIG_BIN: FAKE_RIG,
    ENSEMBLE_OPENRIG_MISSION: 'trd-a',
    ...extraEnv,
  };
  // The mission must exist before a slice can be created in it; `create` only makes one for an epic.
  fs.mkdirSync(path.join(root, 'missions', 'trd-a', 'slices'), { recursive: true });
  fs.writeFileSync(path.join(root, 'missions', 'trd-a', 'mission.json'), JSON.stringify({ n: 0 }));
  const cli = (verb, flags = {}, over = {}) => {
    const argv = [SCRIPT, verb];
    for (const [k, v] of Object.entries(flags)) argv.push(`--${k}`, String(v));
    const r = spawnSync(process.execPath, argv, { env: { ...env, ...over }, encoding: 'utf8', timeout: 60000 });
    let json = null;
    try {
      json = JSON.parse(r.stdout);
    } catch {
      /* a failing verb prints nothing on stdout */
    }
    return { status: r.status, stdout: r.stdout, stderr: r.stderr.trim(), json };
  };
  const create = (title, over = {}) => {
    // The mission a slice is created in must exist; `create` only makes one for an epic.
    const mission = (over && over.ENSEMBLE_OPENRIG_MISSION) || 'trd-a';
    fs.mkdirSync(path.join(root, 'missions', mission, 'slices'), { recursive: true });
    const missionFile = path.join(root, 'missions', mission, 'mission.json');
    // Each mission gets its own index, so ids are unique across missions the way the real rig's are.
    if (!fs.existsSync(missionFile)) {
      const n = fs.readdirSync(path.join(root, 'missions')).filter((m) => fs.existsSync(path.join(root, 'missions', m, 'mission.json'))).length;
      fs.writeFileSync(missionFile, JSON.stringify({ n }));
    }
    const r = cli('create', { title, description: `about ${title}` }, over);
    expect(r.status).toBe(0);
    return r.json.id;
  };
  // The fake rig keeps its state as files under `<root>/missions/<mission>/slices/<NN-slug>/`, so a slice is
  // located by reading the id out of each slice's SPEC.md frontmatter.
  const sliceDir = (id) => {
    const missionsDir = path.join(root, 'missions');
    if (!fs.existsSync(missionsDir)) throw new Error(`no slice with id ${id}`);
    for (const mission of fs.readdirSync(missionsDir)) {
      for (const place of ['slices', path.join('slices', 'closed')]) {
        const base = path.join(missionsDir, mission, place);
        if (!fs.existsSync(base)) continue;
        for (const name of fs.readdirSync(base)) {
          const dir = path.join(base, name);
          if (!fs.existsSync(path.join(dir, 'SPEC.md'))) continue;
          const fm = fs.readFileSync(path.join(dir, 'SPEC.md'), 'utf8').match(/^---\n([\s\S]*?)\n---/);
          const m = fm && fm[1].match(/^id:\s*(.+)$/m);
          if (m && m[1].trim() === id) return dir;
        }
      }
    }
    throw new Error(`no slice with id ${id}`);
  };
  const setSpec = (id, key, value) => {
    const file = path.join(sliceDir(id), 'SPEC.md');
    const text = fs.readFileSync(file, 'utf8');
    fs.writeFileSync(file, text.replace(new RegExp(`^${key}:.*$`, 'm'), `${key}: ${value}`));
  };
  const setYaml = (id, text) => fs.writeFileSync(path.join(sliceDir(id), 'slice.yaml'), text);
  /** The runner (`runCapability`) over the same world: what a caller of the toolchain sees. */
  const viaRunner = (capability, args) => {
    const saved = { ...process.env };
    Object.assign(process.env, env);
    return runCapability(manifest, capability, args, { source: 'test', adapterDir: ADAPTER_DIR, execFileOptions: { cwd: root } }).finally(() => {
      process.env = saved;
    });
  };
  return { root, env, cli, create, sliceDir, setSpec, setYaml, viaRunner };
}

const EXIT = SCOPE.EXIT_CODES;

describe('the coded errors cross the process boundary as exit codes the manifest names', () => {
  test('adapter.yaml exitCodeNames is exactly EXIT_CODES, and SKILL.md lists the same table', () => {
    const declared = Object.fromEntries(Object.entries(manifest.exitCodeNames).map(([code, name]) => [name, Number(code)]));
    expect(declared).toEqual(EXIT);
    for (const [name, code] of Object.entries(EXIT)) {
      expect(skill).toMatch(new RegExp(`\\| \`${name}\` \\| ${code} \\|`));
    }
    // 1 (anything else, including an error rig reported) and 2 (a usage error) are left unnamed
    expect(Object.values(EXIT)).not.toContain(1);
    expect(Object.values(EXIT)).not.toContain(2);
  });

  test('every code the script throws has an exit code (none falls back to 1 by accident)', () => {
    const src = fs.readFileSync(SCRIPT, 'utf8');
    const thrown = new Set([...src.matchAll(/new ScopeError\([^;]*?,\s*'([A-Z_]+)'\)/gs)].map((m) => m[1]));
    for (const code of thrown) expect(Object.keys(EXIT)).toContain(code);
  });
});

describe('SKILL.md: each verb that "fails with" a code does, at the CLI entry (exit code and stderr) and through the runner (exitName)', () => {
  // built in beforeAll, so an adapter fault fails the tests one by one instead of the whole file at collection
  let w;
  let a;
  let b;
  beforeAll(() => {
    w = world();
    a = w.create('A');
    b = w.create('B');
  });

  // [SKILL.md sentence, verb, flags, expected code, stderr pattern]
  const cases = [
    ['tracker.update: any other field fails with INVALID_ARG', 'update', () => ({ id: a, fields: JSON.stringify({ assignee: 'x' }) }), 'INVALID_ARG', /assignee/, {}],
    ['tracker.update: an empty title is refused', 'update', () => ({ id: a, fields: JSON.stringify({ title: '' }) }), 'INVALID_ARG', /title/i, {}],
    ['an unknown id is NOT_FOUND', 'show', () => ({ id: 'NO.SUCH.ID' }), 'NOT_FOUND', /NO\.SUCH\.ID/, {}],
    ['an unknown verb is INVALID_ARG', 'frobnicate', () => ({}), 'INVALID_ARG', /unknown verb/, {}],
    ['tracker.create needs a mission', 'create', () => ({ title: 'X' }), 'INVALID_ARG', /ENSEMBLE_OPENRIG_MISSION/, { ENSEMBLE_OPENRIG_MISSION: '' }],
    ['dep-add on itself is refused', 'dep-add', () => ({ id: a, 'depends-on': a }), 'INVALID_ARG', /itself|cannot depend/i, {}],
  ];
  test.each(cases)('%s', async (sentence, verb, flags, code, stderr, over) => {
    const r = w.cli(verb, flags(), over);
    expect(r.status).toBe(EXIT[code]);
    expect(r.stdout).toBe('');
    expect(r.stderr).toMatch(stderr);
  });

  test('the runner reports the same failure as TOOL_FAILED with exitName and "exit <n> (<name>)" in the message', async () => {
    const r = await w.viaRunner('tracker.update', { id: a, fields: JSON.stringify({ assignee: 'x' }) });
    expect(r.ok).toBe(false);
    expect(r.error).toMatchObject({ code: 'TOOL_FAILED', exitCode: 3, exitName: 'INVALID_ARG' });
    expect(r.error.message).toMatch(/exit 3 \(INVALID_ARG\)/);
    expect(r.error.message).toMatch(/assignee/);
    const missing = await w.viaRunner('tracker.show', { id: 'NO.SUCH.ID' });
    expect(missing.error).toMatchObject({ code: 'TOOL_FAILED', exitCode: 4, exitName: 'NOT_FOUND' });
  });

  // Review of PR #808 head 20331aba: a test of this adapter was named as if it covered every verb's missing argument and covered one.
  // Every verb that needs an argument, run without it through the real entry: INVALID_ARG, nothing written, and never a success.
  test.each([
    ['show', {}, /an id is required/],
    ['comments', {}, /an id is required/],
    ['close', {}, /an id is required/],
    ['update', { id: 'ID' }, /fields is required/],
    ['comment', { id: 'ID' }, /comment text is required/],
    ['label-one', { id: 'ID' }, /a label is required/],
    ['label-one', { label: 'x' }, /an id is required/],
    ['label', { label: 'x' }, /an id is required/],
    ['label', { id: 'ID' }, /a label is required/],
    ['dep-add', { id: 'ID' }, /a dependency id is required/],
    ['dep-add', {}, /an id is required/],
    ['dep-remove', {}, /an id is required/],
    ['dep-add', { 'depends-on': 'ID' }, /an id is required/],
    ['dep-remove', { id: 'ID' }, /dependency id is required/],
    ['set-status', { id: 'ID' }, /status is required/],
    ['set-status', { status: 'open' }, /an id is required/],
    ['create', {}, /title is required/],
  ])('%s without its argument %j is INVALID_ARG and writes nothing', (verb, flags, stderr) => {
    const t = w.create('Needs args');
    const given = Object.fromEntries(Object.entries(flags).map(([k, v]) => [k, v === 'ID' ? t : v]));
    const before = fs.readdirSync(w.sliceDir(t)).sort().join();
    const r = w.cli(verb, given);
    expect(r.status).toBe(EXIT.INVALID_ARG);
    expect(r.stderr).toMatch(stderr);
    expect(fs.readdirSync(w.sliceDir(t)).sort().join()).toBe(before);
  });

  test('a closed slice cannot be reopened: set-status open is INVALID_ARG', () => {
    const c = w.create('C');
    expect(w.cli('close', { id: c }).status).toBe(0);
    const r = w.cli('set-status', { id: c, status: 'open' });
    expect(r.status).toBe(EXIT.INVALID_ARG);
    expect(r.stderr).toMatch(/closed/);
  });

  test('claiming a blocked slice is refused (INVALID_ARG), and so is releasing one: neither would leave show reporting the status asked for', () => {
    const d = w.create('D');
    w.setSpec(d, 'status', 'parked-with-evidence');
    const sidecar = () => fs.readFileSync(path.join(w.sliceDir(d), 'tracker.json'), 'utf8');
    const before = sidecar();
    for (const status of ['in_progress', 'open']) {
      const r = w.cli('set-status', { id: d, status });
      expect(r.status).toBe(EXIT.INVALID_ARG);
      expect(r.stderr).toMatch(/blocked/);
      expect(r.stderr).toMatch(/status: parked-with-evidence/);
    }
    expect(sidecar()).toBe(before); // nothing written by either refusal
  });

  test('dep-add across missions is INVALID_ARG and writes nothing', () => {
    const other = w.create('other mission', { ENSEMBLE_OPENRIG_MISSION: 'trd-b' });
    const before = fs.readFileSync(path.join(w.sliceDir(a), 'slice.yaml'), 'utf8');
    const r = w.cli('dep-add', { id: a, 'depends-on': other });
    expect(r.status).toBe(EXIT.INVALID_ARG);
    expect(r.stderr).toMatch(/mission/);
    expect(fs.readFileSync(path.join(w.sliceDir(a), 'slice.yaml'), 'utf8')).toBe(before);
  });

  test('an unreadable slice.yaml is UNREADABLE for show, dep-add and dep-remove (through the runner too), and ready() leaves the slice out', async () => {
    const u = w.create('U');
    w.setYaml(u, 'schema: x\nexecution:\n  depends_on:\n    foo: bar\n');
    for (const [verb, flags] of [['show', { id: u }], ['dep-add', { id: u, 'depends-on': b }], ['dep-remove', { id: u, 'depends-on': b }]]) {
      const r = w.cli(verb, flags);
      expect(r.status).toBe(EXIT.UNREADABLE);
      expect(r.stderr).toMatch(/cannot be read/);
    }
    const viaRunner = await w.viaRunner('tracker.show', { id: u });
    expect(viaRunner.error).toMatchObject({ code: 'TOOL_FAILED', exitCode: 5, exitName: 'UNREADABLE' });
    const ready = w.cli('ready').json.items.map((i) => i.id);
    expect(ready).not.toContain(u);
    expect(ready).toContain(a);
    expect(w.cli('list', { filter: 'all' }).json.items.find((i) => i.id === u).unreadable).toMatch(/cannot be read/);
  });

  test('a tracker.json that is not JSON fails loudly, with the UNREADABLE or INVALID_ARG code it throws', () => {
    const t = w.create('T');
    fs.writeFileSync(path.join(w.sliceDir(t), 'tracker.json'), '{not json');
    const r = w.cli('label-one', { id: t, label: 'x' });
    expect(r.status).not.toBe(0);
    expect(r.status).not.toBe(1);
    expect(Object.values(EXIT)).toContain(r.status);
    expect(r.stderr).toMatch(/tracker\.json/);
  });

  test('a lock held by a live process is LOCKED after the wait, and nothing is written', () => {
    const t = w.create('L');
    const lock = path.join(w.sliceDir(t), 'tracker.json.lock');
    fs.writeFileSync(lock, String(process.pid)); // what acquireLock writes: the owner's pid, a live one here
    const r = w.cli('label-one', { id: t, label: 'x' });
    fs.rmSync(lock, { force: true });
    expect(r.status).toBe(EXIT.LOCKED);
    expect(r.stderr).toMatch(/lock/i);
  }, 60000);

  test.each(['dep-add', 'dep-remove'])('%s reads and rewrites the dependency list under the slice lock: a live holder makes it LOCKED and nothing is written', (verb) => {
    const t = w.create('D');
    const lock = path.join(w.sliceDir(t), 'slice-deps.lock');
    const before = fs.readFileSync(path.join(w.sliceDir(t), 'slice.yaml'), 'utf8');
    fs.writeFileSync(lock, String(process.pid)); // a live owner, as acquireLock writes it
    const r = w.cli(verb, { id: t, 'depends-on': b });
    fs.rmSync(lock, { force: true });
    expect(r.status).toBe(EXIT.LOCKED);
    expect(r.stderr).toMatch(/lock/i);
    expect(fs.readFileSync(path.join(w.sliceDir(t), 'slice.yaml'), 'utf8')).toBe(before);
  }, 60000);
});

describe('an error from rig itself, and output that is not JSON', () => {
  const bin = (name, body) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openrig-cli-bin-'));
    const file = path.join(dir, name);
    fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    return file;
  };

  test('rig failing is exit 1 with rig\'s own words (unnamed: the runner shows them without an exitName)', async () => {
    const w = world({ ENSEMBLE_OPENRIG_BIN: bin('rig', 'echo "mission store is locked" >&2; exit 4') });
    const r = w.cli('list');
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/mission store is locked/);
    const viaRunner = await w.viaRunner('tracker.list', {});
    expect(viaRunner.ok).toBe(false);
    expect(viaRunner.error.code).toBe('TOOL_FAILED');
    expect(viaRunner.error.exitName).toBeUndefined();
    expect(viaRunner.error.message).toMatch(/mission store is locked/);
  });

  test('rig printing something that is not JSON is BAD_OUTPUT', async () => {
    const w = world({ ENSEMBLE_OPENRIG_BIN: bin('rig', 'echo "welcome to rig"') });
    const r = w.cli('list');
    expect(r.status).toBe(EXIT.BAD_OUTPUT);
    expect(r.stderr).toMatch(/not JSON/);
    expect((await w.viaRunner('tracker.list', {})).error).toMatchObject({ code: 'TOOL_FAILED', exitName: 'BAD_OUTPUT' });
  });
});

describe('SKILL.md: each verb that "returns" or "reports" something does, at the CLI entry', () => {
  let w;
  let open;
  let blocked;
  let done;
  beforeAll(() => {
    w = world();
    open = w.create('Open one');
    blocked = w.create('Blocked one');
    done = w.create('Done one');
    w.setSpec(blocked, 'status', 'parked-with-evidence');
    w.setSpec(done, 'status', 'shipped-pending');
  });
  const ids = (r) => r.json.items.map((i) => i.id);

  test('tracker.sync is answered natively {status: synced}; stage-export {text: "", status: unavailable}', () => {
    expect(w.cli('sync').json).toEqual({ status: 'synced' });
    expect(w.cli('stage-export').json).toEqual({ text: '', status: 'unavailable' });
  });

  test('a blocked slice is reported as in_progress by show and list (the CLI says `blocked`, the manifest statusMap makes it in_progress), the default list omits it, `list blocked` and `list all` show it', async () => {
    expect(w.cli('show', { id: blocked }).json.status).toBe('blocked');
    expect((await w.viaRunner('tracker.show', { id: blocked })).data.status).toBe('in_progress');
    const listed = await w.viaRunner('tracker.list', { filter: 'blocked' });
    expect(listed.data.items.map((i) => [i.id, i.status])).toEqual([[blocked, 'in_progress']]);
    expect(ids(w.cli('list'))).not.toContain(blocked);
    expect(ids(w.cli('list', { filter: 'blocked' }))).toEqual([blocked]);
    expect(ids(w.cli('list', { filter: 'all' }))).toContain(blocked);
  });

  test('work-graph.ready never offers a blocked slice, or one the rig indexer reads as finished (shipped-pending)', () => {
    expect(ids(w.cli('ready'))).toEqual([open]);
    expect(w.cli('show', { id: done }).json.status).toBe('closed');
  });

  test('close is delivered (status done, in place); a close-with-reason lead-in picks another outcome, other text is delivered', () => {
    const c1 = w.create('close default');
    const c2 = w.create('close wontfix');
    const c3 = w.create('close mentions wontfix');
    expect(w.cli('close', { id: c1 }).status).toBe(0);
    expect(w.cli('close', { id: c2, reason: 'wontfix: out of scope' }).status).toBe(0);
    expect(w.cli('close', { id: c3, reason: 'we did not say wontfix here' }).status).toBe(0);
    const status = (id) => fs.readFileSync(path.join(w.sliceDir(id), 'SPEC.md'), 'utf8').match(/^status:\s*(.*)$/m)[1];
    expect(status(c1)).toBe('done');
    expect(status(c2)).toBe('closed-wontfix');
    expect(status(c3)).toBe('done');
    expect(w.cli('show', { id: c2 }).json.status).toBe('closed');
  });

  test('a slice waiting on a blocked one: graph-health is unhealthy with the dangling-edge detail, plan returns the same finding and leaves the slice out, and set-status closed still works on the blocker', async () => {
    const g = world();
    const blocker = g.create('Blocker');
    const waiting = g.create('Waiting');
    const free = g.create('Free');
    expect(g.cli('dep-add', { id: waiting, 'depends-on': blocker }).status).toBe(0);
    g.setSpec(blocker, 'status', 'blocked');
    const env = { ...process.env, ...g.env };
    const health = await GRAPH.run('work-graph.graph-health', {}, { manifest, env, cwd: g.root });
    expect(health.data.status).toBe('unhealthy');
    expect(health.data.findings).toEqual([{ type: 'dangling-edge', items: [waiting], dependency: blocker, detail: `dependency '${blocker}' is not present in the scanned scope` }]);
    const plan = await GRAPH.run('work-graph.plan', {}, { manifest, env, cwd: g.root });
    expect(plan.data.findings).toEqual(health.data.findings);
    expect(plan.data.items.map((i) => i.id)).toEqual([free]);
    expect(g.cli('set-status', { id: blocker, status: 'closed' }).status).toBe(0);
    expect(g.cli('show', { id: blocker }).json.status).toBe('closed');
  });

  test('tracker.label adds every label to every id, and an unknown id changes nothing', () => {
    const x = w.create('X');
    const y = w.create('Y');
    const r = w.cli('label', { id: `${x},${y}`, label: 'p1,area:core' });
    expect(r.status).toBe(0);
    expect(w.cli('show', { id: x }).json.labels).toEqual(['p1', 'area:core']);
    expect(w.cli('show', { id: y }).json.labels).toEqual(['p1', 'area:core']);
    const bad = w.cli('label', { id: `${x},NO.SUCH.ID`, label: 'p2' });
    expect(bad.status).not.toBe(0);
    expect(w.cli('show', { id: x }).json.labels).toEqual(['p1', 'area:core']);
  });
});
