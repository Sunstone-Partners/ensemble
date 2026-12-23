'use strict';

/** TRD-001-TEST: the close-override statement in the lifecycle report. Synthetic fixtures only. */

const fs = require('fs');
const os = require('os');
const path = require('path');
const yaml = require('js-yaml');
const cli = require('../lib/lifecycle-report-cli');

const TAG = '2026-a3e62a03-demo-feature';
const roots = [];
afterAll(() => roots.forEach(r => fs.rmSync(r, { recursive: true, force: true })));

function project() {
  const r = fs.mkdtempSync(path.join(os.tmpdir(), 'lcr-ovr-'));
  roots.push(r);
  fs.mkdirSync(path.join(r, 'docs', 'PRD'), { recursive: true });
  fs.mkdirSync(path.join(r, 'docs', 'TRD'), { recursive: true });
  fs.writeFileSync(path.join(r, 'docs', 'PRD', `PRD-${TAG}.md`), '# prd\n');
  fs.writeFileSync(path.join(r, 'docs', 'TRD', `TRD-${TAG}.md`), '# trd\n');
  const dir = path.join(r, '.ensemble', 'state', 'lifecycle');
  fs.mkdirSync(dir, { recursive: true });
  const L = (phase, event, hm) => JSON.stringify({ phase, event, ref: null, ts: `2026-12-22T${hm}:00.000Z` });
  fs.writeFileSync(path.join(dir, `${TAG}.jsonl`), [L('Implement', 'start', '09:00'), L('Implement', 'end', '10:00')].join('\n') + '\n');
  fs.mkdirSync(path.join(r, 'sessions'));
  return r;
}
const base = r => ({ prd: `docs/PRD/PRD-${TAG}.md`, trd: `docs/TRD/TRD-${TAG}.md`, root: r, 'session-dir': path.join(r, 'sessions') });
const deps = { runReader: () => ({ ok: true, run: null }), now: () => new Date('2026-12-23T00:00:00.000Z') };
const reportFile = r => path.join(r, 'docs', 'reports', `${TAG}-lifecycle-report.md`);

describe('generate with override', () => {
  test('states verdict, overridden and gap count in body and frontmatter', () => {
    const r = project();
    const out = cli.generate({ ...base(r), override: { verdict: 'INCOMPLETE', gapCount: 2 } }, deps);
    expect(out.ok).toBe(true);
    const text = fs.readFileSync(out.reportPath, 'utf8');
    const m = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
    const fm = yaml.load(m[1]);
    expect(fm.override).toEqual({ verdict: 'INCOMPLETE', overridden: true, gapCount: 2 });
    const section = m[2].split('## Close override\n')[1].split('\n## ')[0];
    expect(section).toContain('INCOMPLETE');
    expect(section).toContain('overridden');
    expect(section).toContain('2');
    expect(section.trim().split('\n').filter(Boolean)).toHaveLength(3);
  });

  test('without override the text is free of the statement and identical to a run with undefined override', () => {
    const r = project();
    const a = cli.generate(base(r), deps);
    const t1 = fs.readFileSync(a.reportPath, 'utf8');
    const b = cli.generate({ ...base(r), override: undefined }, deps);
    const t2 = fs.readFileSync(b.reportPath, 'utf8');
    expect(t1).toBe(t2);
    expect(t1).not.toMatch(/override/i);
    expect(yaml.load(/^---\n([\s\S]*?)\n---/.exec(t1)[1]).override).toBeUndefined();
  });

  test('override differs from the plain report only by the override statement', () => {
    const r = project();
    const plain = fs.readFileSync(cli.generate(base(r), deps).reportPath, 'utf8');
    const ov = fs.readFileSync(cli.generate({ ...base(r), override: { verdict: 'INCOMPLETE', gapCount: 0 } }, deps).reportPath, 'utf8');
    const strip = ov.replace(/override:[\s\S]*?(?=\n[a-zA-Z]|\n---)/, '').replace(/## Close override\n[\s\S]*?\n(?=## )/, '');
    expect(strip.replace(/\n+/g, '\n')).toBe(plain.replace(/\n+/g, '\n'));
  });

  test.each([
    ['a string', 'INCOMPLETE'],
    ['another verdict', { verdict: 'COMPLETE', gapCount: 1 }],
    ['negative gap count', { verdict: 'INCOMPLETE', gapCount: -1 }],
    ['non-integer gap count', { verdict: 'INCOMPLETE', gapCount: 1.5 }],
    ['string gap count', { verdict: 'INCOMPLETE', gapCount: '2' }],
    ['null', null],
    ['array', []],
  ])('rejects %s and writes nothing', (_n, override) => {
    const r = project();
    const out = cli.generate({ ...base(r), override }, deps);
    expect(out.ok).toBe(false);
    expect(out.code).toBe('INVALID_INPUT');
    expect(fs.existsSync(reportFile(r))).toBe(false);
  });
});
