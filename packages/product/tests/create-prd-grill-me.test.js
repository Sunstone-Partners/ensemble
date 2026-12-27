'use strict';

// create-prd opens its interactive interview with a self-contained grill-me session
// (br-1n2vj.1). These tests pin that the step exists in the skill sources and keeps
// its contract, so removing or hollowing it out fails here. They read the sources
// (SKILL.md and references/), never the generated copies.

const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');

const { readSkill, parseWorkflow } = require('./helpers/skill-prompt');

const manifest = yaml.load(fs.readFileSync(path.join(__dirname, '..', 'commands', 'create-prd.yaml'), 'utf8'));
const skill = readSkill(manifest.skill);
const doc = { workflow: { phases: parseWorkflow(skill) } };

const elicitation = doc.workflow.phases.find((p) => p.name === 'Structured Elicitation');
const grill = elicitation && elicitation.steps.find((s) => s.title === 'Grill-Me Session');
const grillText = grill ? [grill.description, ...grill.actions].join('\n') : '';

describe('create-prd grill-me session', () => {
  test('is a step of Structured Elicitation, right after Scale Detection and before Creative Elicitation', () => {
    expect(grill).toBeDefined();
    expect(elicitation.steps.map((s) => s.title)).toEqual([
      'Scale Detection',
      'Grill-Me Session',
      'Creative Elicitation',
    ]);
  });

  test('the SKILL.md phase index lists it', () => {
    expect(skill.body).toMatch(/Scale Detection; Grill-Me Session; Creative Elicitation/);
  });

  test.each([
    'ONE question at a time',
    'recommended answer',
    'follow each open branch',
    'read it from the repository instead of asking',
    'problem',
    'users',
    'scope and non-goals',
    'success measures',
    'constraints',
    'failure cases',
    'open risks',
    'does not draft',
    'explicitly defers',
    '[NEEDS CLARIFICATION',
    'end the session early',
    'AskUserQuestion',
    'no ask tool',
    'never silently skip',
    'self-contained',
  ])('contains %s', (phrase) => {
    expect(grillText.toLowerCase()).toContain(phrase.toLowerCase());
  });

  test('--foreman and --from-meeting skip it', () => {
    expect(grill.actions.some((a) => a.startsWith('IF --from-meeting flag is set: skip'))).toBe(true);
    expect(grill.actions.some((a) => a.startsWith('IF --foreman flag is set: do not ask'))).toBe(true);
  });

  test('does not depend on an installed grilling skill', () => {
    expect(grillText).not.toMatch(/Skill\(|invoke the .* skill|grill-with-docs|\/grill/i);
  });

  test('the old Problem Space questions are folded in, not asked a second time', () => {
    expect(elicitation.steps.map((s) => s.title)).not.toContain('Problem Space Interview');
    const creative = elicitation.steps.find((s) => s.title === 'Creative Elicitation');
    expect([creative.description, ...creative.actions].join('\n')).toMatch(/already settled in the Grill-Me Session/);
  });
});
