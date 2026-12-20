'use strict';
/**
 * Per-phase model selection (issue #490): `Model: <tier|model-id>` lines under a heading, and
 * model ids accepted wherever a tier is.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { isValidModelValue, findPhaseModelLines, resolveModelAlias } = require('../lib/model-tier');
const { findPhaseModelErrors } = require('../lint-model-ids');

describe('isValidModelValue', () => {
  test.each(['high', 'medium', 'low', 'claude-sonnet-4-6', 'claude-opus-5-5', 'claude-haiku-4-5-20251001', 'claude-fable-5-2'])(
    'accepts %s',
    (v) => expect(isValidModelValue(v)).toBe(true)
  );
  test.each(['', 'opus', 'gpt-5', 'claude-opus-3-invalid', 'claude-sonnet', 'HIGH', 'constructor'])('rejects %j', (v) =>
    expect(isValidModelValue(v)).toBe(false)
  );
  test('a model id passes through the alias resolver unchanged', () => {
    expect(resolveModelAlias('claude-sonnet-4-6')).toBe('claude-sonnet-4-6');
    expect(resolveModelAlias('high')).toBe('opus');
  });
});

describe('findPhaseModelLines', () => {
  test('reads a Model line directly under a heading, with blank lines between', () => {
    const md = '### Phase 2: Review\n\nModel: medium\n\nDo the review.\n\n#### Step 2.4: Authoring\nModel: claude-opus-5-5\nWrite it.\n';
    expect(findPhaseModelLines(md)).toEqual([
      { line: 3, heading: 'Phase 2: Review', value: 'medium' },
      { line: 8, heading: 'Step 2.4: Authoring', value: 'claude-opus-5-5' },
    ]);
  });
  test('ignores a Model line that is not first under its heading', () => {
    expect(findPhaseModelLines('### Step\nDo this.\nModel: low\n')).toEqual([]);
  });
  test('ignores Model lines inside code fences and before any heading', () => {
    expect(findPhaseModelLines('Model: low\n### Step\n```\nModel: high\n```\nText\n')).toEqual([]);
    expect(findPhaseModelLines('### Step\n```md\nModel: high\n```\n')).toEqual([]);
  });
  test('strips quotes around the value', () => {
    expect(findPhaseModelLines('### S\nModel: "low"\n')[0].value).toBe('low');
  });
});

describe('findPhaseModelErrors', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'phase-model-'));
  const refs = path.join(root, 'packages', 'p', 'skills', 's', 'references');
  fs.mkdirSync(refs, { recursive: true });
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  test('reports an invalid value with file, line and heading; accepts a valid one', () => {
    fs.writeFileSync(path.join(refs, 'phase-1.md'), '### Phase 1\nModel: medium\n\n#### Step 1.1: Review\nModel: gpt-5\n');
    const errors = findPhaseModelErrors(root);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/phase-1\.md:5: Model: gpt-5 under "Step 1\.1: Review"/);
  });
});

describe('repository state', () => {
  test('lint-model-ids passes on the repository', () => {
    const out = execFileSync('node', [path.resolve(__dirname, '../lint-model-ids.js')], { encoding: 'utf8' });
    expect(out).toMatch(/lint passed/);
  });
  test('refine-trd documents how a Model line is honoured', () => {
    const skill = fs.readFileSync(path.resolve(__dirname, '../../packages/development/skills/ensemble-refine-trd/SKILL.md'), 'utf8');
    expect(skill).toMatch(/`Model: <tier\|model-id>` runs that step in a subagent/);
  });
});
