'use strict';

/**
 * FAC.0.1 build gate: `trd-cli clarifications` warns, and lets the build go on, over an unresolved
 * [NEEDS CLARIFICATION] in the TRD or the PRD it names, reporting file, line and question. It never refuses
 * (exit 0, ok true); `--allow-open-clarifications` is a retired no-op. TODO, TBD and ??? never warn.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const { runClarifications } = require('../lib/trd-cli');
const { findOpenClarifications } = require('../lib/trd-checks');

const FX = path.join(__dirname, 'fixtures', 'trd-checks');
const CLI = path.join(__dirname, '..', 'lib', 'trd-cli.js');

let dir;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clarifications-gate-'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

/** Copy a fixture into the temp dir, transformed, and return its path. */
function write(name, fixture, transform = (s) => s) {
  const out = path.join(dir, name);
  fs.writeFileSync(out, transform(fs.readFileSync(path.join(FX, fixture), 'utf8')));
  return out;
}

function cli(...args) {
  const r = spawnSync(process.execPath, [CLI, 'clarifications', ...args], { encoding: 'utf8' });
  return { status: r.status, json: JSON.parse(r.stdout) };
}

describe('findOpenClarifications', () => {
  test('reports file, line and the question of each [NEEDS CLARIFICATION] marker', () => {
    const md = [
      '# Doc',
      'Limit is 10MB [NEEDS CLARIFICATION: configurable per tenant?]',
      'Owner [NEEDS CLARIFICATION] and region [NEEDS CLARIFICATION: EU only?]',
    ].join('\n');
    expect(findOpenClarifications(md, 'a.md').map((m) => [m.file, m.line, m.question])).toEqual([
      ['a.md', 2, 'configurable per tenant?'],
      ['a.md', 3, null],
      ['a.md', 3, 'EU only?'],
    ]);
  });

  test('ignores TODO, TBD, ???, code, comments and the create-prd placeholder', () => {
    const md = [
      'TODO: later. Owner TBD. Really???',
      'Use `[NEEDS CLARIFICATION: in code]` here <!-- [NEEDS CLARIFICATION: hidden] -->',
      '```',
      '[NEEDS CLARIFICATION: fenced]',
      '```',
      'Template: [NEEDS CLARIFICATION: <specific question>]',
    ].join('\n');
    expect(findOpenClarifications(md, 'a.md')).toEqual([]);
  });

  test.each([
    ['a marker inside a URL', 'see https://x.io/[NEEDS CLARIFICATION: ignored] [NEEDS CLARIFICATION: real]', ['real']],
    ['a marker in the tail of an open comment', '<!--\nold [NEEDS CLARIFICATION: hidden] --> [NEEDS CLARIFICATION: real]', ['real']],
    ['a lower-case look-alike (not a marker)', '[needs clarification: lower] [NEEDS CLARIFICATION: real]', ['real']],
    ['a colon-less marker before a real one', '[NEEDS CLARIFICATION <x>] [NEEDS CLARIFICATION: real]', ['<x>', 'real']],
    ['a bare marker between two questions', '[NEEDS CLARIFICATION: one] [NEEDS CLARIFICATION] [NEEDS CLARIFICATION: three]', ['one', null, 'three']],
    ['a code span and a comment before the marker', '`[NEEDS CLARIFICATION: code]` <!-- [NEEDS CLARIFICATION: c] --> [NEEDS CLARIFICATION: real]', ['real']],
  ])('each marker reports its own question: %s', (_name, md, questions) => {
    expect(findOpenClarifications(md, 'a.md').map((m) => m.question)).toEqual(questions);
  });

  test('the gate reports a marker after a comment that holds a fence line, and a question in angle brackets', () => {
    const fenced = '<!--\n```\n-->\nOwner [NEEDS CLARIFICATION: who owns it?]';
    expect(findOpenClarifications(fenced, 'a.md').map((m) => [m.line, m.question])).toEqual([[4, 'who owns it?']]);
    const angled = 'Auth [NEEDS CLARIFICATION: <which auth provider, OAuth or SAML?>]';
    expect(findOpenClarifications(angled, 'a.md').map((m) => m.question)).toEqual(['<which auth provider, OAuth or SAML?>']);
    expect(findOpenClarifications('[NEEDS CLARIFICATION: <specific question>]', 'a.md')).toEqual([]);
  });

  test('an end-to-end run warns about a TRD whose only open question sits after a comment with a fence line', () => {
    const trd = write('trd.md', 'valid.md', (s) => `${s}\n<!--\n\`\`\`\n-->\nQueue [NEEDS CLARIFICATION: <SQS or Kafka?>]\n`);

    const { status, json } = cli(trd);

    expect(status).toBe(0);
    expect(json.ok).toBe(true);
    expect(json.markers.map((m) => m.question)).toEqual(['<SQS or Kafka?>']);
  });

  test('a question that holds a URL or a code span is reported whole, not cut where the URL or span sat', () => {
    const q = (md) => findOpenClarifications(md, 'a.md').map((m) => m.question);
    expect(q('[NEEDS CLARIFICATION: use `foo` or https://x.io/a?]')).toEqual(['use `foo` or https://x.io/a?']);
    expect(q('[NEEDS CLARIFICATION: https://x.io/a]')).toEqual(['https://x.io/a']);
    expect(q('[NEEDS CLARIFICATION: see https://x.io/a]')).toEqual(['see https://x.io/a']);
    // a marker that is itself inside a code span, or after a comment, still counts only where it is real
    expect(q('`[NEEDS CLARIFICATION: code]` <!-- c --> [NEEDS CLARIFICATION: real https://x.io/b]')).toEqual(['real https://x.io/b']);
  });

  test('a --> straight after a URL does not hide the clarification that follows the comment', () => {
    const md = '<!-- spec: https://x.io/a-->\nOwner [NEEDS CLARIFICATION: who?]';
    expect(findOpenClarifications(md, 'a.md').map((m) => [m.line, m.question])).toEqual([[2, 'who?']]);
  });

  test('a code span before a real marker on the same line does not shift the question', () => {
    const md = '`[NEEDS CLARIFICATION: code]` then [NEEDS CLARIFICATION: real one?]';
    expect(findOpenClarifications(md, 'a.md').map((m) => m.question)).toEqual(['real one?']);
  });
});

describe('trd-cli clarifications', () => {
  test('a TRD and PRD with markers warn (exit 0) with file, line and question for each', () => {
    const prd = write('prd.md', 'valid-prd.md', (s) =>
      s.replace('- AC-001-1:', '- Retention [NEEDS CLARIFICATION: How long are widgets kept?]\n- AC-001-1:'));
    const trd = write('trd.md', 'valid.md', (s) =>
      s.replace('# TRD: Widget', '# TRD: Widget\n\nStorage engine [NEEDS CLARIFICATION: Postgres or SQLite?]'));

    const { status, json } = cli(trd, '--prd', prd);

    expect(status).toBe(0);
    expect(json.ok).toBe(true);
    expect(json.warned).toBe(true);
    expect(json.count).toBe(2);
    expect(json.markers.map((m) => [path.basename(m.file), m.line, m.question])).toEqual([
      ['trd.md', 3, 'Postgres or SQLite?'],
      ['prd.md', 10, 'How long are widgets kept?'],
    ]);
    expect(json.message).toContain(`${trd}:3: Postgres or SQLite?`);
    expect(json.message).toContain(`${prd}:10: How long are widgets kept?`);
    expect(json.message).toContain('Continuing anyway');
    expect(json.message).not.toContain('--allow-open-clarifications');
  });

  test('the PRD is found from the TRD reference when --prd is not given', () => {
    write('prd.md', 'valid-prd.md', (s) => `${s}\nScope [NEEDS CLARIFICATION: Mobile too?]\n`);
    const trd = write('trd.md', 'valid.md', (s) => `---\nprd_reference: prd.md\n---\n${s}`);

    const { status, json } = cli(trd);

    expect(status).toBe(0);
    expect(json.markers.map((m) => m.question)).toEqual(['Mobile too?']);
  });

  test('a clean TRD and PRD pass, even with TODO/TBD prose', () => {
    const prd = write('prd.md', 'valid-prd.md');
    const trd = write('trd.md', 'valid.md', (s) => `${s}\nOwner TBD. TODO: tidy.\n`);

    const { status, json } = cli(trd, '--prd', prd);

    expect(status).toBe(0);
    expect(json.ok).toBe(true);
    expect(json.count).toBe(0);
    expect(json.warned).toBe(false);
    expect(json.message).toBe('Clarification check: no unresolved [NEEDS CLARIFICATION] markers');
  });

  test('the retired --allow-open-clarifications flag changes nothing', () => {
    const prd = write('prd.md', 'valid-prd.md');
    const trd = write('trd.md', 'valid.md', (s) => `${s}\nQueue [NEEDS CLARIFICATION: SQS or Kafka?]\n`);

    const plain = cli(trd, '--prd', prd);
    const flagged = cli(trd, '--prd', prd, '--allow-open-clarifications');

    expect(flagged.status).toBe(0);
    expect(flagged.json).toEqual(plain.json);
    expect(flagged.json.markers.map((m) => m.question)).toEqual(['SQS or Kafka?']);
    expect(flagged.json.message).toContain('SQS or Kafka?');
  });

  test('a prd_reference that names no file WARNS that the PRD was not checked, and continues', () => {
    const trd = write('trd.md', 'valid.md', (s) => `---\nprd_reference: no-such-prd.md\n---\n${s}`);

    const { status, json } = cli(trd);

    expect(status).toBe(0);
    expect(json).toMatchObject({ ok: true, warned: true, prdPath: null, prdUnresolved: 'no-such-prd.md', count: 0 });
    expect(json.message).toContain("prd_reference 'no-such-prd.md'");
    expect(json.message).toContain('NOT checked');
    expect(json.message).toContain('Continuing anyway');
  });

  test.each(['N/A', 'n/a', 'NA', 'none', '-', 'TBD'])('prd_reference: %s declares no PRD, so nothing is unresolved', (value) => {
    const trd = write('trd.md', 'valid.md', (s) => `---\nprd_reference: ${value}\n---\n${s}`);
    const { status, json } = cli(trd);
    expect(status).toBe(0);
    expect(json).toMatchObject({ ok: true, warned: false, prdUnresolved: null, count: 0 });
  });

  test('a "PRD: N/A" line declares no PRD either', () => {
    const trd = write('trd.md', 'valid.md', (s) => `PRD: N/A\n${s}`);
    expect(cli(trd).json).toMatchObject({ ok: true, warned: false, prdUnresolved: null });
  });

  test('a TRD that names no PRD at all is not an unresolved reference', () => {
    const trd = write('trd.md', 'valid.md');

    const { status, json } = cli(trd);

    expect(status).toBe(0);
    expect(json).toMatchObject({ ok: true, prdUnresolved: null });
  });

  test('a docs/PRD path that only appears in prose does not outrank the frontmatter reference', () => {
    write('prd.md', 'valid-prd.md');
    const trd = write('trd.md', 'valid.md', (s) => `---\nprd_reference: prd.md\n---\nSee e.g. docs/PRD/old-example.md for the old layout.\n${s}`);

    const { status, json } = cli(trd);

    expect(status).toBe(0);
    expect(json).toMatchObject({ ok: true, prdUnresolved: null });
    expect(path.basename(json.prdPath)).toBe('prd.md');
  });

  test('the PRD the frontmatter names is the one scanned, whatever the prose mentions', () => {
    write('prd.md', 'valid-prd.md', (s) => `${s}\nScope [NEEDS CLARIFICATION: Mobile too?]\n`);
    const trd = write('trd.md', 'valid.md', (s) => `---\nprd_reference: prd.md\n---\nSee docs/PRD/old-example.md\n${s}`);

    const { status, json } = cli(trd);

    expect(status).toBe(0);
    expect(json.markers.map((m) => m.question)).toEqual(['Mobile too?']);
    expect(json.prdUnresolved).toBeNull();
  });

  test('a "PRD:" line outranks a prose path too, and an unresolved one is the reference that is warned about', () => {
    const trd = write('trd.md', 'valid.md', (s) => `See docs/PRD/old-example.md\nPRD: gone/real-prd.md\n${s}`);

    expect(cli(trd).json).toMatchObject({ ok: true, prdUnresolved: 'gone/real-prd.md' });
  });

  test('with no deliberate reference, a docs/PRD path in the body is still used and still warned about when missing', () => {
    const trd = write('trd.md', 'valid.md', (s) => `${s}\nDerived from docs/PRD/never-written.md\n`);

    expect(cli(trd).json).toMatchObject({ ok: true, prdUnresolved: 'docs/PRD/never-written.md' });
  });

  test('a PRD the reference does resolve is not flagged', () => {
    write('prd.md', 'valid-prd.md');
    const trd = write('trd.md', 'valid.md', (s) => `---\nprd_reference: prd.md\n---\n${s}`);

    expect(cli(trd).json).toMatchObject({ ok: true, prdUnresolved: null });
  });

  test('runClarifications is the same result in process', () => {
    const prd = write('prd.md', 'valid-prd.md');
    const trd = write('trd.md', 'valid.md');
    expect(runClarifications([trd, '--prd', prd])).toMatchObject({ ok: true, count: 0, markers: [] });
  });
});
