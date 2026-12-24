'use strict';

/**
 * Issue #633: the engine writes the lifecycle phase marks itself, around the dispatches it makes, instead of
 * relying on an agent following prose. Every scenario drives the real `main(argv, ctx)` through the real registry
 * against a real git repository; the ledger is read off the disk.
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const { buildRegistry } = require('../lib/ensemble-cli');
const { handOff } = require('../lib/engine/handoff');
const { PHASE_OF_ROLE } = require('../lib/engine/lifecycle-marks');
const { makeCtx, runMain } = require('./helpers/engine-run');
const { initRepo, makeRepo } = require('./helpers/engine-repo');
const { createTrackerStub } = require('./fixtures/engine/tracker-stub');

const NOW = Math.floor(Date.UTC(2026, 10, 27, 12, 0, 0) / 1000);
const RUN = 'r1';
const TAG = '2026-aaaa1111-widget-engine';
const TRD = `docs/TRD/TRD-${TAG}.md`;

jest.setTimeout(60000);

const git = (fx, args) => execFileSync('git', args, { cwd: fx.root, env: fx.env, encoding: 'utf8' }).trim();

function repo() {
  const fx = makeRepo({ files: { 'README.md': 'widget\n' }, init: false });
  // The builder-wave precondition reads the tracker: the dispatched bead must be closed when its result is accepted.
  fx.tracker = createTrackerStub(fx.root, { issues: [{ id: 'bd-1', status: 'open', title: '[trd:w] TRD-001: one' }] });
  initRepo(fx, {});
  git(fx, ['branch', '-M', 'main']);
  const pre = runMain(['tool', 'preflight', '--require', 'tracker.list', '--run-id', RUN], makeCtx({ cwd: fx.root, env: fx.env }));
  expect(pre.exitCode).toBe(0);
  git(fx, ['switch', '-c', 'feat/widget']);
  fx.base = git(fx, ['rev-parse', 'HEAD']);
  // A reviewer's base must be a strict ancestor of HEAD: there has to be a diff to review.
  fs.writeFileSync(path.join(fx.root, 'change.txt'), 'change\n');
  git(fx, ['add', '--', 'change.txt']);
  git(fx, ['commit', '--quiet', '-m', 'change']);
  return fx;
}

/** Fixture verbs that call the same `handOff` the shipped verbs call, with the lifecycle context they pass. */
function registryFor(fx) {
  const registry = buildRegistry();
  const base = { exitCodes: [0, 1, 2, 3, 4, 5], group: 'fixture', policyKeys: [], sideEffect: 'write' };
  const empty = { additionalProperties: false, properties: {}, type: 'object' };
  const verb = (name, role, brief, lifecycle) => registry.register({
    ...base,
    handler: call => handOff(call, { agents: [{ brief, name: 'a1' }], lifecycle, role }),
    inputSchema: empty,
    name,
    outputSchema: empty,
    summary: `fixture: ${name}`,
  });
  verb('build', 'builder-wave', { beads: ['bd-1'], instructions: 'build' }, { trd: fx.trd });
  verb('review', 'reviewer', { base: fx.base, prId: 'pr-1' }, { trd: fx.trd });
  verb('prose', 'pr-prose', { base: fx.base, branch: 'feat/widget' }, { trd: fx.trd });
  return registry;
}

const run = (fx, argv) => runMain(['--run-id', RUN, ...argv], makeCtx({ cwd: fx.root, env: fx.env, now: NOW, registry: registryFor(fx) }));
const fill = t => JSON.parse(JSON.stringify(t), (k, v) => (typeof v === 'string' && v.startsWith('FILL: ') ? 'filled in' : v));

function ledger(fx, tag = TAG) {
  const file = path.join(fx.root, '.ensemble', 'state', 'lifecycle', `${tag}.jsonl`);
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
}

/** Hand off `verb`, write the agent's filled-in result and accept it. */
function dispatchAndAccept(fx, verb) {
  const out = run(fx, ['fixture', verb]);
  if (verb === 'build') fx.tracker.setStatus('bd-1', 'closed');
  expect(out.envelope.status).toBe('NEEDS_AGENT');
  const agent = out.envelope.data.agents[0];
  const file = path.join(fx.root, agent.outPath);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(fill(agent.resultTemplate)));
  const accepted = run(fx, ['implement', 'accept', '--step', agent.step, '--result-file', agent.outPath]);
  return { agent, handoff: out, accepted };
}

describe('the phase of each dispatched role', () => {
  test('the builder wave is Implement and both reviewers are Verification; prose is not a phase', () => {
    expect(PHASE_OF_ROLE).toEqual({ 'builder-wave': 'Implement', 'criteria-review': 'Verification', reviewer: 'Verification' });
  });
});

describe('a dispatch writes its own marks', () => {
  test('hand-off writes the start and an accepted result writes the end, both from the engine', () => {
    const fx = repo();
    fx.trd = TRD;
    const out = run(fx, ['fixture', 'build']);
    expect(out.envelope.status).toBe('NEEDS_AGENT');
    const step = out.envelope.data.agents[0].step;
    expect(ledger(fx)).toEqual([{ phase: 'Implement', event: 'start', ref: step, ts: expect.any(String) }]);

    const agent = out.envelope.data.agents[0];
    const file = path.join(fx.root, agent.outPath);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(fill(agent.resultTemplate)));
    fx.tracker.setStatus('bd-1', 'closed');
    const accepted = run(fx, ['implement', 'accept', '--step', step, '--result-file', agent.outPath]);
    expect(accepted.envelope.status).toBe('OK');
    expect(ledger(fx).map(e => [e.phase, e.event, e.ref])).toEqual([['Implement', 'start', step], ['Implement', 'end', step]]);
  });

  test('a reviewer dispatch is a Verification span', () => {
    const fx = repo();
    fx.trd = TRD;
    const { agent, accepted } = dispatchAndAccept(fx, 'review');
    expect(accepted.envelope.status).toBe('OK');
    expect(ledger(fx).map(e => [e.phase, e.event, e.ref])).toEqual([['Verification', 'start', agent.step], ['Verification', 'end', agent.step]]);
  });

  test('the ledger the engine wrote closes into a report segment with no unknown phase', () => {
    const fx = repo();
    fx.trd = TRD;
    dispatchAndAccept(fx, 'build');
    const lr = require('../lib/lifecycle-report');
    const seg = lr.segmentsFromEntries(ledger(fx), 'Implement');
    expect(seg.ok).toBe(true);
    expect(seg.segments).toHaveLength(1);
  });

  test('a role that is not a phase writes no mark', () => {
    const fx = repo();
    fx.trd = TRD;
    dispatchAndAccept(fx, 'prose');
    expect(ledger(fx)).toEqual([]);
  });

  test('accepting the same step twice writes one end, so the phase never reads as an end with no start', () => {
    const fx = repo();
    fx.trd = TRD;
    const { agent } = dispatchAndAccept(fx, 'build');
    const again = run(fx, ['implement', 'accept', '--step', agent.step, '--result-file', agent.outPath]);
    expect(again.envelope.data.ACCEPTED).toBe(true);
    expect(ledger(fx).filter(e => e.event === 'end')).toHaveLength(1);
  });

  test('a refused result leaves the start open: no end is invented', () => {
    const fx = repo();
    fx.trd = TRD;
    const out = run(fx, ['fixture', 'build']);
    const agent = out.envelope.data.agents[0];
    const file = path.join(fx.root, agent.outPath);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ ...fill(agent.resultTemplate), head: '0'.repeat(40) }));
    const refused = run(fx, ['implement', 'accept', '--step', agent.step, '--result-file', agent.outPath]);
    expect(refused.envelope.ok).toBe(false);
    expect(ledger(fx).map(e => e.event)).toEqual(['start']);
  });

  test('a TRD with no report tag writes nothing and warns nothing: the report cannot be made for it either', () => {
    const fx = repo();
    fx.trd = 'docs/TRD/widget.md';
    const out = run(fx, ['fixture', 'build']);
    expect(out.envelope.status).toBe('NEEDS_AGENT');
    expect(out.envelope.data.lifecycleWarnings).toBeUndefined();
    expect(fs.existsSync(path.join(fx.root, '.ensemble', 'state', 'lifecycle'))).toBe(false);
  });
});

describe('a mark that cannot be written never changes the dispatch', () => {
  test('the hand-off still returns NEEDS_AGENT and says LIFECYCLE MARK FAILED once', () => {
    const fx = repo();
    fx.trd = TRD;
    fs.mkdirSync(path.join(fx.root, '.ensemble', 'state'), { recursive: true });
    fs.writeFileSync(path.join(fx.root, '.ensemble', 'state', 'lifecycle'), 'a file where the ledger directory belongs');
    const out = run(fx, ['fixture', 'build']);
    expect(out.envelope.status).toBe('NEEDS_AGENT');
    expect(out.envelope.data.lifecycleWarnings).toHaveLength(1);
    expect(out.envelope.data.lifecycleWarnings[0]).toMatch(/^LIFECYCLE MARK FAILED: /);
  });
});

describe('the shipped verbs pass their TRD to the hand-off', () => {
  const lib = path.join(__dirname, '..', 'lib', 'engine', 'verbs');
  test.each([
    ['implement-delegate.js', /lifecycle: \{ trd: /],
    ['implement-review-criteria.js', /lifecycle: \{ trd: /],
  ])('%s', (file, re) => {
    expect(fs.readFileSync(path.join(lib, file), 'utf8')).toMatch(re);
  });
});
