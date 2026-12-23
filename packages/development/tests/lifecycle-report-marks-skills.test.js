'use strict';

/**
 * TRD-008-TEST: phase marks are written by the real skills. The assertions read the source
 * SKILL.md files (and the references they point to) and then run the exact `mark` commands
 * they specify against the real CLI in a synthetic temp project.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const lr = require('../lib/lifecycle-report');
const cli = require('../lib/lifecycle-report-cli');

const SKILLS = path.join(__dirname, '..', 'skills');
const read = (...p) => fs.readFileSync(path.join(SKILLS, ...p), 'utf8');

const ENGINE_SKILLS = ['ensemble-beads-build', 'ensemble-beads-build-wave', 'ensemble-implement-bead'];
const TEXTS = {
  'ensemble-beads-build': read('ensemble-beads-build', 'SKILL.md'),
  'ensemble-beads-build-wave': read('ensemble-beads-build-wave', 'SKILL.md'),
  'ensemble-implement-bead': read('ensemble-implement-bead', 'SKILL.md'),
  'completion-verification': read('completion-verification', 'SKILL.md'),
};
const DISPATCH_REFS = {
  'ensemble-beads-build-wave': read('ensemble-beads-build-wave', 'references', 'phase-2-execute.md'),
  'ensemble-implement-bead': read('ensemble-implement-bead', 'references', 'phase-2-execute.md'),
};

describe('TRD-008-TEST: skill text invokes mark for its phase', () => {
  test.each(ENGINE_SKILLS)('%s marks Implement, Test (-TEST tasks) and Verification', name => {
    const t = TEXTS[name];
    expect(t).toMatch(/lifecycle-report-cli\.js/);
    expect(t).toMatch(/tool-path-resolution/);
    expect(t).toMatch(/mark --tag "<tag>" --phase Implement --event start\|end --ref "<TRD task id>"/);
    expect(t).toMatch(/--phase Test/);
    expect(t).toMatch(/TRD-NNN-TEST/);
    expect(t).toMatch(/--phase Verification/);
    expect(t).toMatch(/code-review dispatch/);
  });

  test('completion-verification marks Verification start and end around its steps', () => {
    const t = TEXTS['completion-verification'];
    expect(t).toMatch(/lifecycle-report-cli\.js/);
    expect(t).toMatch(/mark --tag "<tag>" --phase Verification --event start/);
    expect(t).toMatch(/--event end/);
  });

  test.each(Object.keys(DISPATCH_REFS))('%s carries the marks into the track dispatch payload', name => {
    const r = DISPATCH_REFS[name];
    expect(r).toMatch(/lifecycle_marks/);
    expect(r).toMatch(/\{ lifecycle_cli, tag \}/);
    expect(r).toMatch(/Lifecycle marks/);
  });
});

describe('TRD-008-TEST: a failing mark never stops the skill', () => {
  test.each(Object.keys(TEXTS))('%s states execution continues and prints the notice once', name => {
    const t = TEXTS[name];
    expect(t).toMatch(/LIFECYCLE MARK FAILED: <message>`[^.]*once[^.]*continues/);
  });

  test('the dispatch references defer to that SKILL.md section, which states it', () => {
    for (const r of Object.values(DISPATCH_REFS)) expect(r).toMatch(/SKILL\.md "Lifecycle marks"|per SKILL\.md "Lifecycle marks"/);
  });

  test('the real CLI reports a failing mark as ok:false without throwing', () => {
    const bad = cli.run(['mark', '--tag', 'not a tag', '--phase', 'Implement', '--event', 'start']);
    expect(bad.ok).toBe(false);
  });
});

describe('TRD-008-TEST: the skills drive the real CLI', () => {
  const TAG = '2026-a3e62a03-demo-feature';
  let root;
  beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'lcr-marks-')); });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  test('the tag rule in the skills equals deriveTag for a pair', () => {
    const trdPath = `docs/TRD/TRD-${TAG}.md`;
    const fromRule = path.basename(trdPath).replace(/^TRD-/, '').replace(/\.md$/, '');
    expect(fromRule).toBe(lr.deriveTag(`docs/PRD/PRD-${TAG}.md`, trdPath).tag);
    for (const t of Object.values(TEXTS)) expect(t).toMatch(/dropping the `TRD-` prefix and `\.md`|without the `TRD-` prefix and `\.md`/);
  });

  test('every phase a skill names is accepted by mark, with the task id as ref', () => {
    const phases = new Set();
    for (const t of [...Object.values(TEXTS), ...Object.values(DISPATCH_REFS)]) {
      for (const m of t.matchAll(/--phase (\w+)/g)) phases.add(m[1]);
    }
    expect([...phases].sort()).toEqual(['Implement', 'Test', 'Verification']);
    for (const phase of phases) {
      for (const event of ['start', 'end']) {
        const r = cli.run(['mark', '--tag', TAG, '--phase', phase, '--event', event, '--ref', 'TRD-008-TEST', '--root', root]);
        expect(r.ok).toBe(true);
        expect(r.entry.ref).toBe('TRD-008-TEST');
      }
    }
    const lines = fs.readFileSync(path.join(root, '.ensemble', 'state', 'lifecycle', `${TAG}.jsonl`), 'utf8').trim().split('\n');
    expect(lines).toHaveLength(6);
  });
});
