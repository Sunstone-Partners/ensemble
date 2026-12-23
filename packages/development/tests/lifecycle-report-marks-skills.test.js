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
  test('the wave skill spells out the full mark command, phases, tag and ref rules', () => {
    const t = TEXTS['ensemble-beads-build-wave'];
    expect(t).toMatch(/lifecycle-report-cli\.js/);
    expect(t).toMatch(/tool-path-resolution/);
    expect(t).toMatch(/mark --tag '<tag>' --phase <Implement\|Test\|Verification> --event <start\|end> --ref '<TRD task id>'/);
    expect(t).toMatch(/`Test` for a `TRD-NNN-TEST` task/);
    expect(t).toMatch(/`Verification` for the code-review dispatch/);
    expect(t).toMatch(/\^\[0-9\]\{4\}-\[0-9a-f\]\{8\}-\[a-z0-9-\]\+\$/);
  });

  test.each(['ensemble-beads-build', 'ensemble-implement-bead'])('%s builds lifecycle_marks per the wave skill', name => {
    const t = TEXTS[name];
    expect(t).toMatch(/build `lifecycle_marks`[^.]*beads-build-wave skill's "Lifecycle marks"/);
    expect(t).toMatch(/`Implement`; `Test` for `TRD-NNN-TEST`/);
    expect(t).toMatch(/`Verification`/);
  });

  test('completion-verification marks Verification start and end around its steps', () => {
    const t = TEXTS['completion-verification'];
    expect(t).toMatch(/lifecycle-report-cli\.js/);
    expect(t).toMatch(/mark --tag '<tag>' --phase Verification --event start/);
    expect(t).toMatch(/--event end/);
  });

  test.each(Object.keys(DISPATCH_REFS))('%s carries the marks into the track dispatch payload', name => {
    const r = DISPATCH_REFS[name];
    expect(r).toMatch(/lifecycle_marks/);
    expect(r).toMatch(/lifecycle_marks[^\n]*\{ command: "node '<abs LIFECYCLE_CLI>' mark --tag '<tag>' --phase <PHASE> --event <EVENT> --ref '<TASK_ID>'"/);
    expect(r).toMatch(/Lifecycle marks/);
  });
});

describe('TRD-008-TEST: the actor that dispatches builders and reviewers is told to mark', () => {
  const agent = fs.readFileSync(path.join(__dirname, '..', 'agents', 'tech-lead-orchestrator.yaml'), 'utf8');
  test('the orchestrator definition carries the instruction, phases, events, ref rule and failure rule', () => {
    expect(agent).toMatch(/Lifecycle marks: when the payload's `lifecycle_marks` is non-null, run its `command`/);
    for (const w of ['--event start', '--event end', '--phase Implement', '`Test` for a `TRD-NNN-TEST`', '--phase Verification', "--ref '<the bead's TRD task id>'", '[A-Za-z0-9._-]{1,64}']) {
      expect(agent).toContain(w);
    }
    expect(agent).toMatch(/LIFECYCLE MARK FAILED: <message>` once and the build continues/);
    expect(agent).toMatch(/never place other bead, TRD or PRD text on the command\s+line/);
  });
  test('the generated agent markdown carries it too', () => {
    const md = fs.readFileSync(path.join(__dirname, '..', 'agents', 'tech-lead-orchestrator.md'), 'utf8');
    expect(md).toMatch(/Lifecycle marks: when the payload's `lifecycle_marks` is non-null/);
  });
  test('no source skill places a TRD-derived value on a lifecycle command line', () => {
    const all = [...Object.values(TEXTS), ...Object.values(DISPATCH_REFS)];
    for (const t of all) {
      expect(t).not.toMatch(/generate[^\n`]*--prd/);
      expect(t).not.toMatch(/lifecycle-report-cli[^\n]*--prd/);
      expect(t).not.toMatch(/mark[^\n`]*--tag "/);
    }
    expect(TEXTS['completion-verification']).toMatch(/never pass `--prd`/);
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
    for (const n of ['ensemble-beads-build-wave', 'completion-verification']) expect(TEXTS[n]).toMatch(/dropping the `TRD-` prefix and `\.md`|without the `TRD-` prefix and `\.md`/);
  });

  test('every phase a skill names is accepted by mark, with the task id as ref', () => {
    const phases = new Set();
    for (const t of [...Object.values(TEXTS), ...Object.values(DISPATCH_REFS)]) {
      for (const m of t.matchAll(/--phase (\w+)/g)) phases.add(m[1]);
      for (const m of t.matchAll(/--phase <(\w+(?:\|\w+)+)>/g)) m[1].split('|').forEach(x => phases.add(x));
    }
    expect([...phases].filter(x => x !== 'PHASE').sort()).toEqual(['Implement', 'Test', 'Verification']);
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
