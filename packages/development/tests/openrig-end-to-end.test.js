/**
 * The end-to-end proof for OPR.99.0.1 slice 4: a project with `tracker: openrig` and `work-graph: openrig`, no `.beads/`
 * and no `br` or `bv` on PATH, takes a two-task TRD through the real engine verb (`ensemble implement scaffold`) and the
 * real toolchain runner (`toolchain-cli`) to every slice closed, and a second process resumes the half-done run.
 *
 * Only `rig` is a stand-in: `fixtures/openrig-scope/fake-rig.js` keeps its state in files so separate processes share one
 * workspace, and `openrig-adapter.test.js` checks its answers against JSON recorded from the real rig. The planning
 * commands themselves (`implement-trd-tasks` is agent prose) need live agents and are not run here.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const DEV = path.resolve(__dirname, '..');
const ENSEMBLE = path.join(DEV, 'bin', 'ensemble');
const TOOLCHAIN_CLI = path.join(DEV, 'lib', 'toolchain-cli.js');
const HANDOFF = path.join(DEV, 'lib', 'handoff.js');
const FAKE_RIG = path.join(__dirname, 'fixtures', 'openrig-scope', 'fake-rig.js');
const TRD_PATH = 'docs/TRD/TRD-2026-aaaabbbb-widgets.md';
const TRD = [
  '---', 'Document ID: TRD-2026-aaaabbbb', 'Label: trd-widgets', 'prd_reference: docs/PRD/PRD-2026-aaaabbbb-widgets.md',
  'version: 1.0.0', 'status: Draft', '---', '', '# TRD: Widgets', '', '## Master Task List', '', '### PR 1: Orders', '',
  '**Shippable State:** orders work', '',
  '- [ ] **TRD-001**: Take payment (2h)', '  - Acceptance Criteria: AC-001-1',
  '- [ ] **TRD-002**: Ship order (2h) [depends: TRD-001]', '  - Acceptance Criteria: AC-002-1', ''
].join('\n');

const posix = process.platform === 'win32' ? describe.skip : describe;

posix('implement-trd on openrig with no beads: scaffold, ready, close, resume', () => {
  let root;
  let project;
  let env;

  const sh = (command, args, extra = {}) => spawnSync(command, args, { cwd: project, env: { ...env, ...extra }, encoding: 'utf8', timeout: 120000 });
  const tc = (...args) => sh(process.execPath, [TOOLCHAIN_CLI, ...args, '--project-root', project, '--non-interactive', '--json']);
  const scaffold = (runId) => {
    const pre = tc('preflight', '--require', 'tracker.create', '--require', 'tracker.list', '--require', 'tracker.dep-add', '--require', 'tracker.sync', '--require', 'work-graph.ready', '--run-id', runId);
    expect(pre.status).toBe(0);
    const r = sh(process.execPath, [ENSEMBLE, 'implement', 'scaffold', TRD_PATH, '--project-root', project, '--run-id', runId, '--json']);
    expect(r.status).toBe(0);
    return JSON.parse(r.stdout);
  };
  const ready = (runId) => {
    expect(tc('preflight', '--require', 'work-graph.ready', '--require', 'tracker.close', '--run-id', runId).status).toBe(0);
    const r = tc('run', 'work-graph.ready', '--run-id', runId);
    expect(r.status).toBe(0);
    return JSON.parse(r.stdout).data.items.map((i) => i.title);
  };
  const close = (id, runId) => {
    const r = tc('run', 'tracker.close', '--arg', `id=${id}`, '--run-id', runId);
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout).ok).toBe(true);
  };
  const slices = () => JSON.parse(sh('rig', ['scope', 'slice', 'ls', '--state', 'all', '--json']).stdout).slices;

  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'openrig-e2e-'));
    const bin = path.join(root, 'bin');
    fs.mkdirSync(bin);
    const workspace = path.join(root, 'workspace');
    fs.mkdirSync(workspace);
    fs.writeFileSync(path.join(bin, 'rig'), `#!/bin/sh\nexec "${process.execPath}" "${FAKE_RIG}" "${workspace}" "$@"\n`, { mode: 0o755 });
    fs.symlinkSync(process.execPath, path.join(bin, 'node'));
    const git = spawnSync('which', ['git'], { encoding: 'utf8' }).stdout.trim();
    fs.symlinkSync(git, path.join(bin, 'git'));
    // PATH holds only the stand-in rig, node and git: no br, no bv.
    env = { PATH: `${bin}${path.delimiter}/usr/bin${path.delimiter}/bin`, HOME: path.join(root, 'home'), OPENRIG_SESSION_NAME: 'build-seat@rig', CI: 'true' };
    project = path.join(root, 'project');
    fs.mkdirSync(path.join(project, 'docs', 'TRD'), { recursive: true });
    fs.mkdirSync(path.join(project, '.ensemble'), { recursive: true });
    fs.writeFileSync(path.join(project, '.ensemble', 'toolchain.yaml'), 'tracker: openrig\nwork-graph: openrig\n');
    fs.writeFileSync(path.join(project, TRD_PATH), TRD);
    spawnSync('git', ['init', '-q'], { cwd: project, env });
  });

  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  test('the project has no .beads and neither br nor bv can run', () => {
    expect(fs.existsSync(path.join(project, '.beads'))).toBe(false);
    for (const tool of ['br', 'bv']) expect(sh(tool, ['--version']).error).toMatchObject({ code: 'ENOENT' });
  });

  test('scaffold turns the TRD into four slices with four edges; only the first task is ready', () => {
    const out = scaffold('e2e-r1');
    const text = JSON.stringify(out);
    expect(text).toMatch(/"BEADS":\{"created":4,"reused":0,"total":4\}/);
    expect(text).toMatch(/"EDGES":\{"added":4,"planned":4,"skipped":0,"unresolved":\[\]\}/);
    expect(slices()).toHaveLength(4);
    expect(ready('e2e-r2')).toEqual([expect.stringContaining('TRD-001')]);
    expect(fs.existsSync(path.join(project, '.beads'))).toBe(false);
  });

  test('resume: after task 1 is closed a new process scaffolds nothing again and only task 2 is ready', () => {
    const first = slices().find((s) => /task-trd-001/.test(s.name));
    close(first.id, 'e2e-r2');
    const again = JSON.stringify(scaffold('e2e-r1'));
    expect(again).toMatch(/"BEADS":\{"created":0,"reused":4,"total":4\}/);
    expect(slices()).toHaveLength(4);
    expect(ready('e2e-r2')).toEqual([expect.stringContaining('TRD-002')]);
  });

  test('handoff lists the in-progress work item through the openrig tracker, with no br', () => {
    const second = slices().find((s) => /task-trd-002/.test(s.name));
    expect(tc('run', 'tracker.set-status', '--arg', `id=${second.id}`, '--arg', 'status=in_progress', '--run-id', 'e2e-r2').status).toBe(0);
    const r = sh(process.execPath, ['-e', `process.stdout.write(JSON.stringify(require(${JSON.stringify(HANDOFF)}).collect({ cwd: process.cwd() }).in_progress_beads))`]);
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout).map((b) => b.id)).toEqual([second.id]);
  });

  test('closing the rest in dependency order ends with every slice done and nothing ready', () => {
    const byName = (re) => slices().find((s) => re.test(s.name));
    for (const re of [/task-trd-002/, /pr-1/, /implement-trd/]) {
      close(byName(re).id, 'e2e-r2');
    }
    expect(slices().map((s) => s.status)).toEqual(['done', 'done', 'done', 'done']);
    expect(ready('e2e-r2')).toEqual([]);
  });
});
