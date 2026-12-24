'use strict';

/**
 * TRD-003-TEST (TRD-2026-e58625f1): a closed TRD produces a lifecycle report through the real entry point.
 *
 * `implement close` runs through `main()` in a real git repository. Phase marks are written by the real
 * `mark` function and the transcripts are built by `lifecycle-transcripts.js`. Whether the report exists
 * and what it says is read off the disk. HOME is a scratch directory under ~/.omp/lifecycle-e2e/ for the run.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const { TAG } = require('./helpers/close-repo-fixture');
const {
  PHASES,
  SCRATCH_BASE,
  closeAndRead,
  readReportFigures,
  readyCloseRepo,
  sessionDirFor,
  withScratchHome,
  writeMarks,
  writeTranscripts,
} = require('./helpers/lifecycle-e2e');

jest.setTimeout(240000);

const T0 = Date.UTC(2026, 2, 14, 8, 0, 0);
const MIN = 60 * 1000;
// Implement 08:00-08:30 (1800 s), Test 08:30-08:50 (1200 s), Verification 08:50-09:00 (600 s).
const SPANS = [
  { phase: 'Implement', start: T0, end: T0 + 30 * MIN },
  { phase: 'Test', start: T0 + 30 * MIN, end: T0 + 50 * MIN },
  { phase: 'Verification', start: T0 + 50 * MIN, end: T0 + 60 * MIN },
];
const EXPECTED_SEC = { Implement: 1800, Test: 1200, Verification: 600 };

/** One scenario: a ready repo, marks, transcripts inside the spans, then the real close. */
function runScenario() {
  return withScratchHome(home => {
    const fx = readyCloseRepo();
    writeMarks(fx.root, TAG, SPANS);
    const built = writeTranscripts(fx.root, { files: 2, bytesPerFile: 20000, startMs: T0 + MIN, stepMs: 20 * 1000 });
    const closed = closeAndRead(fx);
    return { fx, built, home, ...closed };
  });
}

describe('withScratchHome', () => {
  test('HOME is a scratch directory under ~/.omp/lifecycle-e2e/, restored and removed afterwards', () => {
    const before = process.env.HOME;
    let inside;
    withScratchHome(home => {
      inside = home;
      expect(process.env.HOME).toBe(home);
      expect(os.homedir()).toBe(home);
      expect(path.relative(SCRATCH_BASE, home).startsWith('..')).toBe(false);
      expect(fs.existsSync(home)).toBe(true);
    });
    expect(process.env.HOME).toBe(before);
    expect(fs.existsSync(inside)).toBe(false);
  });

  test('a throwing callback still restores HOME and removes the directory', () => {
    const before = process.env.HOME;
    let inside;
    expect(() => withScratchHome(home => { inside = home; throw new Error('boom'); })).toThrow('boom');
    expect(process.env.HOME).toBe(before);
    expect(fs.existsSync(inside)).toBe(false);
  });

  test('a rejecting async callback still restores HOME and removes the directory', async () => {
    const before = process.env.HOME;
    let inside;
    await expect(withScratchHome(async home => { inside = home; throw new Error('late'); })).rejects.toThrow('late');
    expect(process.env.HOME).toBe(before);
    expect(fs.existsSync(inside)).toBe(false);
  });

  test('a scratch base under the OS temp directory is refused', () => {
    const before = process.env.HOME;
    expect(() => withScratchHome(() => {}, { base: path.join(os.tmpdir(), 'lifecycle-e2e') })).toThrow(/OS temp directory/);
    expect(process.env.HOME).toBe(before);
  });
});

describe('writeMarks', () => {
  test('each mark is written by the real mark function to the tag ledger with the given timestamp', () => {
    withScratchHome(() => {
      const fx = readyCloseRepo();
      const entries = writeMarks(fx.root, TAG, SPANS);
      expect(entries).toHaveLength(6);
      const ledger = path.join(fx.root, '.ensemble', 'state', 'lifecycle', `${TAG}.jsonl`);
      const lines = fs.readFileSync(ledger, 'utf8').trim().split('\n').map(l => JSON.parse(l));
      expect(lines.map(l => [l.phase, l.event, l.ts])).toEqual([
        ['Implement', 'start', new Date(T0).toISOString()],
        ['Implement', 'end', new Date(T0 + 30 * MIN).toISOString()],
        ['Test', 'start', new Date(T0 + 30 * MIN).toISOString()],
        ['Test', 'end', new Date(T0 + 50 * MIN).toISOString()],
        ['Verification', 'start', new Date(T0 + 50 * MIN).toISOString()],
        ['Verification', 'end', new Date(T0 + 60 * MIN).toISOString()],
      ]);
    });
  });

  test('an invalid mark is an error, not a silent skip', () => {
    withScratchHome(() => {
      const fx = readyCloseRepo();
      expect(() => writeMarks(fx.root, TAG, [{ phase: 'Bogus', start: T0, end: T0 + MIN }])).toThrow(/INVALID_INPUT/);
    });
  });
});

describe('a closed TRD produces a lifecycle report through the real entry point', () => {
  test('report written under the pair tag and states each phase time', () => {
    const { result, exists, text, reportPath, fx } = runScenario();
    expect(result.exitCode).toBe(0);
    expect(result.envelope.status).toBe('OK');
    expect(result.envelope.data.LIFECYCLE_REPORT_PATH).toBe(`docs/reports/${TAG}-lifecycle-report.md`);
    expect(reportPath).toBe(path.join(fx.root, 'docs', 'reports', `${TAG}-lifecycle-report.md`));
    expect(exists).toBe(true);
    const { block } = readReportFigures(text);
    for (const [phase, sec] of Object.entries(EXPECTED_SEC)) {
      expect(block.phases[phase].elapsed).toEqual({ value: sec, unit: 's' });
      expect(text).toContain(`## ${phase}`);
      expect(text).toContain(`- Elapsed: ${sec} s`);
    }
  });

  test('the report text comes from the file on disk, not from the verb result', () => {
    const { text, reportPath, fx } = runScenario();
    expect(text).toBe(fs.readFileSync(reportPath, 'utf8'));
    expect(fs.existsSync(path.join(fx.root, 'docs', 'reports', `${TAG}-lifecycle-report.md`))).toBe(true);
  });

  test('transcripts are read from the scratch HOME session directory for the repo', () => {
    const { fx, built, text } = runScenario();
    expect(built.records).toBeGreaterThan(0);
    expect(sessionDirFor(fx.root)).toContain(path.join('.claude', 'projects'));
    const { block } = readReportFigures(text);
    expect(block.usage.status).toBe('available');
    expect(block.usage.records).toBe(built.records);
  });

  test('block and body agree: every figure has the same value and unit in both', () => {
    const { text } = runScenario();
    const { block, body } = readReportFigures(text);
    expect(Object.keys(block.phases).sort()).toEqual(Object.keys(body.phases).sort());
    expect(Object.keys(body.phases)).toEqual(expect.arrayContaining(PHASES.filter(p => p !== 'Plan')));
    expect(body.phases).toEqual(block.phases);
    expect(body.totals).toEqual(block.totals);
    expect(body.unattributed).toEqual(block.unattributed);
    expect(block.totals.elapsed.value).toBe(3600);
    expect(block.totals.elapsed.unit).toBe('s');
  });

  test('the scratch home is gone after the scenario', () => {
    const { home } = runScenario();
    expect(fs.existsSync(home)).toBe(false);
  });
});
