'use strict';

/**
 * br-d5hk4: deterministic plumbing of completion-verification's AC-UNMET step. The judgment itself (an LLM reading code
 * against an AC) is not tested here; these tests cover the plan, the evidence requirement, the report/verdict plumbing and
 * the skip flag, using a REQ with 3 ACs where the code implements only AC-1 and a fixture where all are implemented.
 */

const fs = require('fs');
const path = require('path');
const { parseTRD } = require('../lib/trd-parser');
const os = require('os');
const { spawnSync } = require('child_process');
const { planAcCheck, validateFindings, renderSection, applyToGapSummary } = require('../lib/ac-unmet');
const CLI = path.join(__dirname, '..', 'lib', 'ac-unmet.js');

const FX = path.join(__dirname, 'fixtures', 'ac-unmet');
const prdMarkdown = fs.readFileSync(path.join(FX, 'prd.md'), 'utf8');
const trd = parseTRD(fs.readFileSync(path.join(FX, 'trd.md'), 'utf8'));
const SKILL = fs.readFileSync(path.join(__dirname, '..', 'skills', 'completion-verification', 'SKILL.md'), 'utf8');

const BASE_SUMMARY = '### REQ-UNSATISFIED (1)\n- REQ-009 (Must): no closed satisfying task\n\n### TEST-SUITE-FAILURE (1)\n- suite x\n';
const f = (ac, evidence, reason = 'not implemented') => ({ req: 'REQ-001', ac, evidence, reason });

describe('planAcCheck', () => {
  const plan = planAcCheck({ prdMarkdown, trd });
  it('covers only the Must REQ, with its 3 ACs and the implementing files the TRD tasks name', () => {
    expect(plan.skipped).toBe(false);
    expect(plan.gaps).toEqual([]);
    expect(plan.reqs.map((r) => r.req)).toEqual(['REQ-001']);
    expect(plan.reqs[0].acs.map((a) => a.id)).toEqual(['AC-001-1', 'AC-001-2', 'AC-001-3']);
    expect(plan.reqs[0].files).toEqual(['src/report.js']);
    expect(plan.reqs[0].noFiles).toBe(false);
  });
  it('flags a Must REQ whose TRD tasks name no implementing files', () => {
    const noTasks = planAcCheck({ prdMarkdown, trd: { tasksById: {} } });
    expect(noTasks.reqs[0]).toMatchObject({ req: 'REQ-001', files: [], noFiles: true });
    // fail closed: the completion gate gets a gap, not a skip
    expect(noTasks.gaps).toEqual([{ req: 'REQ-001', ac: 'AC-001-1', evidence: 'none', reason: expect.stringMatching(/no implementing files/) }]);
    // and validate returns it first, in the shape the section and the count read, with no findings at all
    const { validateFindings, renderSection, applyToGapSummary } = require('../lib/ac-unmet');
    const v = validateFindings(noTasks, []);
    expect(v.gaps).toHaveLength(1);
    expect(renderSection(v.gaps)).toMatch(/### AC-UNMET \(1\)\n- REQ-001 AC-001-1: no implementing files/);
    expect(applyToGapSummary('', 0, v.gaps)).toMatchObject({ gapCount: 1, gapSummary: expect.stringMatching(/AC-UNMET \(1\)/) });
  });
  it('the skip flag yields an empty plan', () => {
    expect(planAcCheck({ prdMarkdown, trd, skip: true })).toEqual({ skipped: true, reqs: [], notes: [], gaps: [] });
  });
});

describe('planAcCheck heading shapes (issue #822 f3)', () => {
  const prd = (...heads) => heads.map((h, i) => `${h}\n\n**Priority:** Must\n\n- AC-00${i + 1}-1: criterion of ${i + 1}\n`).join('\n');
  const plan = (md) => planAcCheck({ prdMarkdown: md, trd: { tasksById: {} } });

  it('keeps both REQs, each with its own criteria, for the reproduced pair (colon heading then parenthesised priority)', () => {
    const md = '### REQ-001: One (Must)\n\n- AC-001-1: first\n\n### REQ-002 (Must)\n\n- AC-002-1: second\n';
    const p = plan(md);
    expect(p.reqs.map((r) => r.req)).toEqual(['REQ-001', 'REQ-002']);
    expect(p.reqs[0].acs.map((a) => a.id)).toEqual(['AC-001-1']);
    expect(p.reqs[1].acs.map((a) => a.id)).toEqual(['AC-002-1']);
    expect(p.notes).toEqual([]);
  });

  it.each([
    ['colon', '### REQ-001: One'],
    ['dash', '### REQ-001 - One'],
    ['em dash', '### REQ-001 — One'],
    ['no spaces around a dash', '### REQ-001-One'],
    ['parenthesised priority', '### REQ-001 (Must)'],
    ['bracketed priority', '### REQ-001 [Must]'],
    ['no separator', '### REQ-001 One'],
    ['id only', '### REQ-001'],
  ])('a %s heading starts its own section', (_name, head) => {
    const md = prd(head, '### REQ-002 (Must)', '#### REQ-003: Three');
    const p = plan(md);
    expect(p.reqs.map((r) => r.req)).toEqual(['REQ-001', 'REQ-002', 'REQ-003']);
    p.reqs.forEach((r, i) => expect(r.acs.map((a) => a.id)).toEqual([`AC-00${i + 1}-1`]));
  });

  it('notes a Must REQ the priority scan found but the section parser did not, instead of dropping it', () => {
    jest.isolateModules(() => {
      jest.doMock('../lib/prd-parser', () => ({
        extractPrdContext: () => ({ requirements: {}, acs: {} }),
        extractReqPriorities: () => [{ id: 'REQ-007', title: 'x', priority: 'Must' }],
        scanDiagnostics: () => ({ unclosedFenceLine: null }),
      }));
      const { planAcCheck: isolated } = require('../lib/ac-unmet');
      const p = isolated({ prdMarkdown: '### REQ-007 (Must)\n', trd: { tasksById: {} } });
      expect(p.reqs).toEqual([]);
      expect(p.notes).toEqual(['NOTE: REQ-007 is a Must REQ but its PRD section was not found; AC check skipped']);
    });
    jest.dontMock('../lib/prd-parser');
  });
});

describe('validateFindings', () => {
  const plan = planAcCheck({ prdMarkdown, trd });
  const root = path.join(FX, 'partial');

  it('partial fixture: AC-2 and AC-3 are reported, each with file and line, giving a gap per unmet AC', () => {
    const { gaps, rejected } = validateFindings(plan, [f('AC-001-2', 'src/report.js:6'), f('AC-001-3', 'src/report.js:5-7')], { root });
    expect(rejected).toEqual([]);
    expect(gaps.map((g) => g.ac)).toEqual(['AC-001-2', 'AC-001-3']);
    for (const g of gaps) expect(g.evidence).toMatch(/^[^\s:]+:\d+(-\d+)?$/);
  });

  it('full fixture: line 12 exists only there, so the same finding is kept against full and rejected against partial; no findings, no section', () => {
    const late = [f('AC-001-3', 'src/report.js:12')];
    expect(validateFindings(plan, late, { root: path.join(FX, 'full') }).gaps).toHaveLength(1);
    expect(validateFindings(plan, late, { root: path.join(FX, 'partial') }).gaps).toEqual([]);
    const { gaps } = validateFindings(plan, [], { root: path.join(FX, 'full') });
    expect(gaps).toEqual([]);
    expect(renderSection(gaps)).toBe('');
  });

  it.each([
    ['missing evidence', f('AC-001-2', '')],
    ['file without a line', f('AC-001-2', 'src/report.js')],
    ['a prose location', f('AC-001-2', 'somewhere in report.js')],
    ['line zero', f('AC-001-2', 'src/report.js:0')],
    ['reversed range', f('AC-001-2', 'src/report.js:9-3')],
    ['absolute path', f('AC-001-2', '/etc/passwd:1')],
    ['path traversal', f('AC-001-2', '../x.js:1')],
    ['line past the end of the file', f('AC-001-2', 'src/report.js:999')],
    ['a file that does not exist', f('AC-001-2', 'src/nope.js:1')],
    ['no reason', f('AC-001-2', 'src/report.js:6', '  ')],
    ['an AC of a Should REQ', { req: 'REQ-002', ac: 'AC-002-1', evidence: 'src/colour.js:1', reason: 'x' }],
    ['an invented AC', f('AC-001-9', 'src/report.js:6')],
  ])('rejects %s and emits no gap', (_n, finding) => {
    const { gaps, rejected } = validateFindings(plan, [finding], { root });
    expect(gaps).toEqual([]);
    expect(rejected).toHaveLength(1);
  });

  it('accepts a path with a space, counts a trailing newline as no extra line, and refuses a symlink that leaves the root', () => {
    // Everything lives under one os.tmpdir() scratch dir; root and the outside target are siblings inside it, so the
    // symlink really leaves the root even where os.tmpdir() is itself a symlink (macOS /var -> /private/var).
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-unmet-'));
    const tmp = path.join(scratch, 'root');
    const outside = path.join(scratch, 'outside.js');
    try {
      fs.mkdirSync(path.join(tmp, 'src'), { recursive: true });
      fs.writeFileSync(path.join(tmp, 'src', 'my file.js'), 'a\nb\n');
      fs.writeFileSync(outside, 'x\n');
      fs.symlinkSync(outside, path.join(tmp, 'src', 'link.js'));
      // These files are all planned for REQ-001, so what is refused below is refused by the evidence checks alone.
      const planned = { ...plan, reqs: plan.reqs.map((r) => ({ ...r, files: [...r.files, 'src/my file.js', 'src/link.js', 'src/ok-link.js'] })) };
      const run = (ev) => validateFindings(planned, [f('AC-001-2', ev)], { root: tmp }).gaps.length;
      expect(validateFindings(planned, [f('AC-001-2', 'src/link.js:1')], { root: tmp }).rejected[0].why).toMatch(/usable file:line/);
      expect(run('src/my file.js:2')).toBe(1);
      expect(run('src/my file.js:3')).toBe(0);
      expect(run('src/link.js:1')).toBe(0);
      // control: the same link pointing inside the root is accepted, so the refusal above is the escape check
      fs.writeFileSync(path.join(tmp, 'src', 'inside.js'), 'y\n');
      fs.symlinkSync(path.join(tmp, 'src', 'inside.js'), path.join(tmp, 'src', 'ok-link.js'));
      expect(run('src/ok-link.js:1')).toBe(1);
    } finally {
      fs.rmSync(scratch, { recursive: true, force: true });
    }
  });

  it('without a root only the evidence shape is checked, and a duplicate is dropped', () => {
    const { gaps, rejected } = validateFindings(plan, [f('AC-001-2', 'src/report.js:600'), f('AC-001-2', 'src/report.js:7')]);
    expect(gaps).toHaveLength(1);
    expect(rejected[0].why).toBe('duplicate');
  });

  it('under the skip flag every finding is ignored', () => {
    const skipped = planAcCheck({ prdMarkdown, trd, skip: true });
    expect(validateFindings(skipped, [f('AC-001-2', 'src/report.js:6')])).toEqual({ gaps: [], rejected: [] });
  });
});

describe('an unusable input is an error, never an empty result (issue #825 f2)', () => {
  const plan = planAcCheck({ prdMarkdown, trd });
  it.each([
    ['an object wrapper', { findings: [f('AC-001-2', 'src/report.js:6')] }],
    ['null', null],
    ['a string', 'no findings'],
    ['a number', 0],
    ['an empty object', {}],
    ['undefined', undefined],
  ])('validateFindings throws for %s', (_name, bad) => {
    expect(() => validateFindings(plan, bad)).toThrow(/not a JSON array/);
  });
  it.each([[null], ['x'], [[]], [{}], [{ skipped: false }]])('validateFindings throws for the unusable plan %j', (badPlan) => {
    expect(() => validateFindings(badPlan, [])).toThrow(/plan/);
  });
  it('a skipped plan still yields an empty result, and an empty array of findings is "nothing unmet"', () => {
    expect(validateFindings({ skipped: true, reqs: [], notes: [] }, undefined)).toEqual({ gaps: [], rejected: [] });
    expect(validateFindings(plan, [])).toEqual({ gaps: [], rejected: [] });
  });
  it('planAcCheck refuses a PRD that is not text, and applyToGapSummary refuses gaps that are not an array', () => {
    expect(() => planAcCheck({ prdMarkdown: undefined, trd })).toThrow(/not a string/);
    expect(() => applyToGapSummary(BASE_SUMMARY, 2, null)).toThrow(/not a JSON array/);
    expect(() => applyToGapSummary(BASE_SUMMARY, 2, { gaps: [] })).toThrow(/not a JSON array/);
  });
  it('notes a Must REQ with no acceptance criteria instead of skipping it silently', () => {
    const p = planAcCheck({ prdMarkdown: '### REQ-001: One (Must)\n\nNo criteria here.\n', trd: { tasksById: {} } });
    expect(p.reqs).toEqual([]);
    expect(p.notes).toEqual(['NOTE: REQ-001 is a Must REQ with no acceptance criteria; AC check skipped']);
  });
  it('a repeated heading for the same id does not drop the real requirement (the reproduction)', () => {
    const md = '### REQ-001: Real (Must)\n\n- AC-001-1: first\n\n### REQ-001 Notes\n\nSome notes.\n';
    const p = planAcCheck({ prdMarkdown: md, trd: { tasksById: {} } });
    expect(p.reqs.map((r) => r.req)).toEqual(['REQ-001']);
    expect(p.reqs[0].title).toBe('Real (Must)');
    expect(p.reqs[0].acs.map((a) => a.id)).toEqual(['AC-001-1']);
    expect(p.notes).toEqual([]);
  });
});

describe('report and verdict plumbing', () => {
  const plan = planAcCheck({ prdMarkdown, trd });
  const { gaps } = validateFindings(plan, [f('AC-001-2', 'src/report.js:6', 'old reports are never removed'), f('AC-001-3', 'src/report.js:5', 'write errors are uncaught')]);

  it('renders an AC-UNMET section that cites the file and line for each gap', () => {
    expect(renderSection(gaps)).toBe(
      '### AC-UNMET (2)\n- REQ-001 AC-001-2: old reports are never removed (src/report.js:6)\n- REQ-001 AC-001-3: write errors are uncaught (src/report.js:5)\n',
    );
  });

  it('adds the gaps to the count and places the section before TEST-SUITE-FAILURE', () => {
    const out = applyToGapSummary(BASE_SUMMARY, 2, gaps);
    expect(out.gapCount).toBe(4);
    expect(out.gapSummary.indexOf('### AC-UNMET (2)')).toBeGreaterThan(out.gapSummary.indexOf('### REQ-UNSATISFIED'));
    expect(out.gapSummary.indexOf('### AC-UNMET (2)')).toBeLessThan(out.gapSummary.indexOf('### TEST-SUITE-FAILURE'));
  });

  it('a gap-free or skipped run returns the report inputs byte for byte', () => {
    expect(applyToGapSummary(BASE_SUMMARY, 2, [])).toEqual({ gapSummary: BASE_SUMMARY, gapCount: 2 });
    const skipped = validateFindings(planAcCheck({ prdMarkdown, trd, skip: true }), [f('AC-001-2', 'src/report.js:6')]);
    const out = applyToGapSummary(BASE_SUMMARY, 2, skipped.gaps);
    expect(out.gapSummary).toBe(BASE_SUMMARY);
    expect(out.gapCount).toBe(2);
  });

  it('a clean run with zero other gaps stays COMPLETE-eligible (count 0 stays 0)', () => {
    expect(applyToGapSummary('', 0, [])).toEqual({ gapSummary: '', gapCount: 0 });
    expect(applyToGapSummary('', 0, gaps).gapCount).toBe(2);
  });
});

describe('CLI the skill calls', () => {
  const cli = (...args) => spawnSync('node', [CLI, ...args], { encoding: 'utf8' });
  const scratchDirs = [];
  const mkScratch = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-unmet-')); scratchDirs.push(d); return d; };
  afterAll(() => { for (const d of scratchDirs) fs.rmSync(d, { recursive: true, force: true }); });
  it('plan prints the plan, and --skip prints an empty skipped plan', () => {
    const p = JSON.parse(cli('plan', path.join(FX, 'prd.md'), path.join(FX, 'trd.md')).stdout);
    expect(p.reqs.map((r) => r.req)).toEqual(['REQ-001']);
    expect(JSON.parse(cli('plan', path.join(FX, 'prd.md'), path.join(FX, 'trd.md'), '--skip').stdout)).toEqual({ skipped: true, reqs: [], notes: [], gaps: [] });
  });
  it('validate keeps the cited gap and drops the one without file:line', () => {
    const dir = mkScratch();
    const plan = path.join(dir, 'plan.json');
    const findings = path.join(dir, 'findings.json');
    fs.writeFileSync(plan, cli('plan', path.join(FX, 'prd.md'), path.join(FX, 'trd.md')).stdout);
    fs.writeFileSync(findings, JSON.stringify([f('AC-001-2', 'src/report.js:6'), f('AC-001-3', 'src/report.js')]));
    const out = JSON.parse(cli('validate', plan, findings, path.join(FX, 'partial')).stdout);
    expect(out.gaps.map((g) => g.ac)).toEqual(['AC-001-2']);
    expect(out.rejected).toHaveLength(1);
  });
  it('apply folds gaps in and leaves the summary alone when there are none', () => {
    const dir = mkScratch();
    const sum = path.join(dir, 's.txt');
    const g = path.join(dir, 'g.json');
    fs.writeFileSync(sum, BASE_SUMMARY);
    fs.writeFileSync(g, JSON.stringify([{ req: 'REQ-001', ac: 'AC-001-2', evidence: 'src/report.js:6', reason: 'r' }]));
    expect(JSON.parse(cli('apply', sum, '2', g).stdout).gapCount).toBe(3);
    fs.writeFileSync(g, '[]');
    expect(JSON.parse(cli('apply', sum, '2', g).stdout)).toEqual({ gapSummary: BASE_SUMMARY, gapCount: 2 });
  });
  it('validate exits non-zero, with a message, for a result that is not a JSON array or not JSON at all', () => {
    const dir = mkScratch();
    const plan = path.join(dir, 'plan.json');
    fs.writeFileSync(plan, cli('plan', path.join(FX, 'prd.md'), path.join(FX, 'trd.md')).stdout);
    const bad = path.join(dir, 'bad.json');
    const cases = [
      ['wrapper', JSON.stringify({ findings: [f('AC-001-2', 'src/report.js:6')] })],
      ['null', 'null'],
      ['string', '"none"'],
      ['number', '3'],
      ['empty object', '{}'],
      ['truncated JSON', '[{"req":"REQ-001"'],
      ['empty file', ''],
    ];
    for (const [name, text] of cases) {
      fs.writeFileSync(bad, text);
      const r = cli('validate', plan, bad, path.join(FX, 'partial'));
      expect([name, r.status]).toEqual([name, 1]);
      expect(r.stdout).toBe('');
      expect(r.stderr.length).toBeGreaterThan(0);
    }
    expect(cli('validate', plan, path.join(dir, 'missing.json'), path.join(FX, 'partial')).status).toBe(1);
    fs.writeFileSync(bad, '[]');
    expect(cli('validate', plan, bad, path.join(FX, 'partial')).status).toBe(0);
  });
  it('apply exits non-zero for gaps that are not an array', () => {
    const dir = mkScratch();
    const sum = path.join(dir, 's.txt');
    const g = path.join(dir, 'g.json');
    fs.writeFileSync(sum, BASE_SUMMARY);
    fs.writeFileSync(g, 'null');
    expect(cli('apply', sum, '2', g).status).toBe(1);
  });
  it('exits non-zero on bad usage', () => {
    expect(cli('bogus').status).toBe(1);
  });
  it('exits non-zero on a missing file and on malformed JSON', () => {
    const dir = mkScratch();
    const sum = path.join(dir, 's.txt');
    const bad = path.join(dir, 'bad.json');
    fs.writeFileSync(sum, BASE_SUMMARY);
    fs.writeFileSync(bad, '{not json');
    const missing = cli('apply', sum, '2', path.join(dir, 'nope.json'));
    expect(missing.status).toBe(1);
    expect(missing.stderr).toMatch(/ENOENT/);
    expect(cli('apply', sum, '2', bad).status).toBe(1);
    expect(cli('validate', bad, bad, dir).status).toBe(1);
    expect(cli('plan', path.join(dir, 'nope.md'), path.join(FX, 'trd.md')).status).toBe(1);
  });
  it('exits non-zero on a non-numeric apply count instead of a null gapCount', () => {
    const dir = mkScratch();
    const sum = path.join(dir, 's.txt');
    const g = path.join(dir, 'g.json');
    fs.writeFileSync(sum, BASE_SUMMARY);
    fs.writeFileSync(g, JSON.stringify([{ req: 'REQ-001', ac: 'AC-001-2', evidence: 'src/report.js:6', reason: 'r' }]));
    for (const bad of ['abc', '', '-1', '1.5']) expect(cli('apply', sum, bad, g).status).toBe(1);
  });
});

describe('SKILL.md wiring', () => {
  it('documents Step 3b, the AC-UNMET gap class, the skip input and the report-only rule', () => {
    expect(SKILL).toMatch(/### Step 3b/);
    expect(SKILL).toMatch(/GAP: class=AC-UNMET/);
    expect(SKILL).toMatch(/SKIP_AC_CHECK/);
    expect(SKILL).not.toMatch(/--skip-ac-check/);
    expect(SKILL).toMatch(/noFiles: true/);
    expect(SKILL).toMatch(/never skipped/);
    expect(SKILL).toMatch(/returns it first among the gaps/);
    expect(SKILL).toMatch(/### AC-UNMET \(<count>\)/);
    expect(SKILL).toMatch(/ac-unmet\.js/);
    expect(SKILL).toMatch(/read-only/i);
  });
});

describe('evidence must cite a file the plan listed for that REQ (issue #827 f3)', () => {
  const mkPlan = (files) => ({
    skipped: false,
    notes: [],
    reqs: [{ req: 'REQ-001', title: 't', acs: [{ id: 'AC-001-1', text: 'x' }], files, noFiles: files.length === 0 }],
  });
  const finding = (evidence) => ({ req: 'REQ-001', ac: 'AC-001-1', evidence, reason: 'not implemented' });
  let scratch;
  let root;
  beforeAll(() => {
    scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-unmet-planned-'));
    root = path.join(scratch, 'root');
    fs.mkdirSync(path.join(root, 'src', 'dir'), { recursive: true });
    fs.mkdirSync(path.join(root, 'lib'));
    fs.writeFileSync(path.join(root, 'src', 'planned.js'), 'a\nb\n');
    fs.writeFileSync(path.join(root, 'src', 'other.js'), 'a\nb\n');
    fs.writeFileSync(path.join(root, 'src', 'dir', 'inner.js'), 'a\nb\n');
    fs.symlinkSync(path.join(root, 'src', 'planned.js'), path.join(root, 'src', 'alias.js'));
    fs.symlinkSync(path.join(root, 'src', 'other.js'), path.join(root, 'src', 'sneaky.js'));
    fs.symlinkSync(path.join(root, 'src', 'dir'), path.join(root, 'lib', 'dirlink'));
  });
  afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const kept = (files, evidence, opts = { root }) => validateFindings(mkPlan(files), [finding(evidence)], opts);

  it('an existing file that is not in the plan is rejected, with a reason that says so', () => {
    const out = kept(['src/planned.js'], 'src/other.js:1');
    expect(out.gaps).toEqual([]);
    expect(out.rejected).toHaveLength(1);
    expect(out.rejected[0].why).toMatch(/not one of the files planned/);
  });
  it('a planned file is accepted', () => {
    expect(kept(['src/planned.js'], 'src/planned.js:2').gaps).toHaveLength(1);
  });
  it('a plan with no files matches nothing', () => {
    expect(kept([], 'src/planned.js:1').gaps).toEqual([]);
  });
  it('the check does not depend on a root: without one the paths are compared as written', () => {
    expect(kept(['src/planned.js'], 'src/other.js:1', {}).gaps).toEqual([]);
    expect(kept(['src/planned.js'], 'src/planned.js:1', {}).gaps).toHaveLength(1);
  });
  it.each([
    ['../ that leaves the repo', 'src/planned.js', '../root/src/planned.js:1'],
    ['../ that resolves to a planned file', 'src/planned.js', 'src/dir/../planned.js:1'],
    ['../ that resolves to an unplanned file', 'src/planned.js', 'src/dir/../other.js:1'],
  ])('a path with %s is rejected', (_n, planned, evidence) => {
    expect(kept([planned], evidence).gaps).toEqual([]);
  });
  it.each([
    ['a leading ./ on the evidence', ['src/planned.js'], './src/planned.js:1'],
    ['a leading ./ on the planned file', ['./src/planned.js'], 'src/planned.js:1'],
    ['a doubled slash', ['src//planned.js'], 'src/planned.js:1'],
    ['an absolute planned path under the root', [null], 'src/planned.js:1'],
    ['a symlink to a planned file', ['src/planned.js'], 'src/alias.js:1'],
    ['a planned symlink, cited by its target', ['src/alias.js'], 'src/planned.js:1'],
    ['a planned directory', ['src/dir/'], 'src/dir/inner.js:1'],
    ['a planned directory without the slash', ['src/dir'], 'src/dir/inner.js:1'],
    ['a planned directory reached through a symlink', ['lib/dirlink'], 'src/dir/inner.js:1'],
  ])('%s is the same file', (_n, files, evidence) => {
    const planned = files.map((x) => x || path.join(root, 'src', 'planned.js'));
    expect(kept(planned, evidence).gaps).toHaveLength(1);
  });
  it('a symlink to an unplanned file is not the planned file', () => {
    expect(kept(['src/planned.js'], 'src/sneaky.js:1').gaps).toEqual([]);
  });
  it('a directory is not a prefix match: src/dir does not cover src/dir2', () => {
    fs.mkdirSync(path.join(root, 'src', 'dir2'), { recursive: true });
    fs.writeFileSync(path.join(root, 'src', 'dir2', 'x.js'), 'a\n');
    expect(kept(['src/dir'], 'src/dir2/x.js:1').gaps).toEqual([]);
  });
  it('a different case is the planned file when the filesystem ignores case, and not otherwise', () => {
    const insensitive = fs.existsSync(path.join(root, 'SRC', 'PLANNED.JS'));
    expect(kept(['src/planned.js'], 'SRC/PLANNED.JS:1').gaps).toHaveLength(insensitive ? 1 : 0);
  });
  it('a plan entry without acs and files arrays is an error, not a pass', () => {
    expect(() => validateFindings({ skipped: false, reqs: [{ req: 'REQ-001', acs: [{ id: 'AC-001-1' }] }] }, [], { root })).toThrow(/files/);
  });
});

describe('an unclosed code fence in the PRD is surfaced, not silently swallowed (PR #815 review round 5)', () => {
  it('names the line of a fence that never closes, so a Must REQ hidden after it is noted', () => {
    const prd = '### REQ-001: A (Must)\n\n- **AC-001-1**: one\n\n```\n\n### REQ-002: B (Must)\n\n- **AC-002-1**: two\n';
    const plan = planAcCheck({ prdMarkdown: prd, trd: { tasksById: {} } });
    expect(plan.notes.join('\n')).toMatch(/code fence at line 5 that is never closed/);
  });
  it('a closed fence produces no such note', () => {
    const prd = '### REQ-001: A (Must)\n\n- **AC-001-1**: one\n\n```\ncode\n```\n';
    expect(planAcCheck({ prdMarkdown: prd, trd: { tasksById: {} } }).notes.join('\n')).not.toMatch(/never closed/);
  });
});
