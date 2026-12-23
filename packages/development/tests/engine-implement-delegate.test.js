'use strict';

const fs = require('fs');
const path = require('path');
const { useDelegateFixture } = require('./helpers/engine-delegate-fixture');

const { fx, shared, run, delegate, task, TRD } = useDelegateFixture();

test('requires the epic before reading or writing the tracker', () => {
  const before = fx.tracker.snapshot();
  const out = run(['implement', 'delegate', TRD]);
  expect(out.envelope.status).toBe('REFUSED');
  expect(out.envelope.error.message).toBe('Cannot delegate to beads-build — ROOT_EPIC_ID missing.');
  expect(fx.tracker.snapshot()).toBe(before);
});

test('backfills scoped labels and returns both exact invocations with sorted flags', () => {
  const state = JSON.parse(fx.tracker.snapshot());
  for (const issue of state.issues) issue.labels = [];
  state.issues.push({ id: 'foreign', title: '[trd:other:task:TRD-001] Other', status: 'open', labels: [] });
  fx.tracker.restore(JSON.stringify(state));
  const out = delegate(['--max-parallel', '3']);
  expect(out.exitCode).toBe(3);
  expect(out.envelope.status).toBe('NEEDS_AGENT');
  const agent = out.envelope.data.agents[0];
  expect(agent.role).toBe('builder-wave');
  const brief = JSON.parse(fs.readFileSync(path.join(fx.root, agent.briefPath), 'utf8'));
  const roles = `'{"builder":{"agents":["fixture-builder"],"owns":["implementation"]}}'`;
  const flags = `--defer-completion --label widget-engine --max-parallel 3 --team-roles ${roles} --trd ${TRD}`;
  expect(brief.instructions.split('\n')[0]).toBe(`/ensemble:beads-build ${shared.epic} ${flags}`);
  expect(brief.instructions.split('\n')[1]).toBe(`Without slash dispatch, invoke the skill: ensemble-beads-build --defer-completion --epic ${shared.epic} ${flags.slice('--defer-completion '.length)}`);
  expect(agent.prompt).toContain('ensemble-beads-build --defer-completion --epic');
  for (const issue of fx.tracker.issues().filter(issue => issue.id !== 'foreign')) {
    expect(issue.labels).toContain('widget-engine');
  }
  expect(fx.tracker.issues().find(issue => issue.id === 'foreign').labels).toEqual([]);
});

test('lists every scoped bead lacking references and refuses before dispatch', () => {
  fx.tracker.setDescription(task('TRD-001'), 'missing references');
  fx.tracker.setDescription(task('TRD-003'), 'also missing');
  const out = delegate();
  expect(out.envelope.status).toBe('REFUSED');
  expect(out.envelope.error.details.missing).toEqual([
    `${task('TRD-001')}: missing ## References`, `${task('TRD-003')}: missing ## References`,
  ]);
  expect(fs.existsSync(path.join(fx.root, '.ensemble', 'state', 'engine', 'r1', 'briefs'))).toBe(false);
});
