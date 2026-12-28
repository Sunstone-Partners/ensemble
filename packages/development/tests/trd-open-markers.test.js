'use strict';

/**
 * Open-marker gate (br-5r612): analyze warns on unresolved [NEEDS CLARIFICATION], TODO, TBD and ???
 * in the PRD and TRD; validate fails on them only under --strict.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const { runValidate, runAnalyze } = require('../lib/trd-cli');
const { findOpenMarkers } = require('../lib/trd-checks');

const FX = path.join(__dirname, 'fixtures', 'trd-checks');
const fx = (name) => path.join(FX, name);

let dir;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'open-markers-'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function withPrd(transform) {
  const prd = path.join(dir, 'prd.md');
  fs.writeFileSync(prd, transform(fs.readFileSync(fx('valid-prd.md'), 'utf8')));
  return prd;
}
function withTrd(transform) {
  const trd = path.join(dir, 'trd.md');
  fs.writeFileSync(trd, transform(fs.readFileSync(fx('valid.md'), 'utf8')));
  return trd;
}

describe('findOpenMarkers', () => {
  test('finds each marker kind with file and 1-based line', () => {
    const md = ['# Doc', 'Limit is 10MB [NEEDS CLARIFICATION: configurable?]', 'TODO: later', 'Owner TBD', 'Really???'].join('\n');
    expect(findOpenMarkers(md, 'a.md').map((m) => [m.file, m.line, m.marker])).toEqual([
      ['a.md', 2, '[NEEDS CLARIFICATION]'],
      ['a.md', 3, 'TODO'],
      ['a.md', 4, 'TBD'],
      ['a.md', 5, '???'],
    ]);
  });

  test('ignores fenced code (backtick and tilde), inline code, html comments and template placeholders', () => {
    const md = [
      '```',
      'TODO inside fence [NEEDS CLARIFICATION: x]',
      '```',
      '~~~md',
      'TBD in tilde fence',
      '~~~',
      'Use `TBD` or `[NEEDS CLARIFICATION: q]` inline.',
      '<!-- TODO hidden -->',
      '<!--',
      'TBD in multiline comment',
      '-->',
      'Mark with [NEEDS CLARIFICATION: <specific question>] like so.',
      'a todo list and to-do are prose, not markers',
      'Real one: TBD',
    ].join('\n');
    expect(findOpenMarkers(md, 'a.md').map((m) => m.line)).toEqual([14]);
  });

  test('does not flag TODO-list style words or markers inside a URL', () => {
    const md = ['See the TODO-list and TBD_owner and MY-TBD.', 'Link https://example.com/x?a=???&b=TBD ends here.', 'Real: TODO'].join('\n');
    expect(findOpenMarkers(md, 'a.md').map((m) => m.line)).toEqual([3]);
  });

  test('a fence line inside a multi-line HTML comment opens no fence, so later markers are still found', () => {
    for (const fenceLine of ['```', '~~~', '   ```js', '```text']) {
      const md = ['<!--', fenceLine, '-->', '[NEEDS CLARIFICATION: real q]', 'TODO: later'].join('\n');
      expect(findOpenMarkers(md, 'a.md').map((m) => [m.line, m.marker])).toEqual([[4, '[NEEDS CLARIFICATION]'], [5, 'TODO']]);
    }
    // text inside that comment is still hidden, and a fence outside a comment still hides what it covers
    expect(findOpenMarkers('<!--\n```\nTODO hidden\n-->\nTODO shown', 'a.md').map((m) => m.line)).toEqual([5]);
    expect(findOpenMarkers('```\n<!--\nTODO hidden\n```\nTODO shown', 'a.md').map((m) => m.line)).toEqual([5]);
  });

  test('a question written in angle brackets is real; only the create-prd template text is a placeholder', () => {
    expect(findOpenMarkers('[NEEDS CLARIFICATION: <which auth provider, OAuth or SAML?>]', 'a.md')).toHaveLength(1);
    expect(findOpenMarkers('[NEEDS CLARIFICATION: <question>]', 'a.md')).toHaveLength(1);
    for (const placeholder of ['[NEEDS CLARIFICATION: <specific question>]', '[NEEDS CLARIFICATION:<specific question>]', '[needs clarification: <Specific Question>]'.replace('needs clarification', 'NEEDS CLARIFICATION')]) {
      expect(findOpenMarkers(placeholder, 'a.md')).toEqual([]);
    }
  });

  test('a --> straight after a URL still closes the comment, so later markers are found', () => {
    for (const closer of ['https://x.io/a-->', 'http://x.io/a/b?c=d-->', 'https://x.io/a --> ']) {
      const md = ['<!-- spec: ' + closer, '[NEEDS CLARIFICATION: after the comment]', 'TODO: later'].join('\n');
      expect(findOpenMarkers(md, 'a.md').map((m) => [m.line, m.marker])).toEqual([[2, '[NEEDS CLARIFICATION]'], [3, 'TODO']]);
    }
    // the URL itself is still not scanned, and a comment that really is open still hides what it covers
    expect(findOpenMarkers('See https://x.io/?q=TODO???--> end', 'a.md')).toEqual([]);
    expect(findOpenMarkers('<!-- spec: https://x.io/a\n[NEEDS CLARIFICATION: hidden]\n-->\nTODO', 'a.md').map((m) => m.line)).toEqual([4]);
  });

  test('ignores a fenced block nested in a list item, at 4 and 8 spaces and with tilde fences', () => {
    const md = [
      '- item',
      '    ```',
      '    TODO in a 4-space fence',
      '    ```',
      '  - nested',
      '        ```sh',
      '        TBD in an 8-space fence ???',
      '        ```',
      '1. step',
      '    ~~~',
      '    TODO in a tilde fence',
      '    ~~~',
      '- same block at 3 spaces',
      '   ```',
      '   TODO',
      '   ```',
      'Real: TODO',
    ].join('\n');
    expect(findOpenMarkers(md, 'a.md').map((m) => m.line)).toEqual([17]);
  });

  test('an indented fence closes only on a matching fence, and a longer outer fence is not closed by a shorter one', () => {
    const md = ['- item', '    ````', '    ```', '    TODO still inside', '    ````', 'Real: TBD'].join('\n');
    expect(findOpenMarkers(md, 'a.md').map((m) => m.line)).toEqual([6]);
  });

  test('ignores code spans by the CommonMark rule: a run of N backticks closed by a run of exactly N', () => {
    const md = [
      'Double ``TODO`` and ``TBD ???`` are code.',
      'Triple ```TBD``` is code too.',
      'A span holding a single backtick: ``a ` TODO`` is code.',
      'Unequal runs do not close: ``TODO` is prose.',
      'Single `TBD` still works.',
      'After a span: ``x`` TODO',
    ].join('\n');
    expect(findOpenMarkers(md, 'a.md').map((m) => [m.line, m.marker])).toEqual([[4, 'TODO'], [6, 'TODO']]);
  });

  test('an inline triple-backtick span on one line is not a fence', () => {
    const md = ['```TODO``` and more', 'Real: TBD'].join('\n');
    expect(findOpenMarkers(md, 'a.md').map((m) => m.line)).toEqual([2]);
  });

  test('a fence line with an info string inside a fence does not close it', () => {
    const md = ['````', '```js', 'TBD still in the outer fence', '````', 'Real: TBD'].join('\n');
    expect(findOpenMarkers(md, 'a.md').map((m) => m.line)).toEqual([5]);
  });
});

describe('analyze open markers', () => {
  test('clean PRD and TRD stay READY with no markers', () => {
    const r = runAnalyze([fx('valid.md'), '--prd', fx('valid-prd.md')]);
    expect(r.verdict).toBe('READY');
    expect(r.openMarkers).toEqual([]);
  });

  test('marker in the PRD is a warning with file and line and moves the verdict off READY', () => {
    const prd = withPrd((t) => t.replace('Create widgets', 'Create widgets [NEEDS CLARIFICATION: which sizes?]'));
    const r = runAnalyze([fx('valid.md'), '--prd', prd]);
    expect(r.verdict).not.toBe('READY');
    expect(r.openMarkers).toEqual([expect.objectContaining({ file: prd, line: 9, marker: '[NEEDS CLARIFICATION]' })]);
    expect(r.markerWarnings[0]).toContain(`${prd}:9`);
    expect(r.errorCount).toBe(0);
  });

  test('TODO, TBD and ??? in the TRD are reported with the TRD path, with or without a PRD', () => {
    const trd = withTrd((t) => `${t}\nTODO: size the cache\nOwner TBD\nWhy???\n`);
    const r = runAnalyze([trd]);
    expect(r.openMarkers.map((m) => [m.file, m.marker])).toEqual([[trd, 'TODO'], [trd, 'TBD'], [trd, '???']]);
    expect(r.verdict).not.toBe('READY');
  });

  test('markers in code fences do not affect the verdict', () => {
    const prd = withPrd((t) => `${t}\n\`\`\`\nTBD [NEEDS CLARIFICATION: x]\n\`\`\`\n`);
    const r = runAnalyze([fx('valid.md'), '--prd', prd]);
    expect(r.verdict).toBe('READY');
    expect(r.openMarkers).toEqual([]);
  });
});

describe('validate --strict', () => {
  test('default: markers do not change the result', () => {
    const trd = withTrd((t) => `${t}\nTBD\n`);
    const r = runValidate([trd, '--prd', fx('valid-prd.md')]);
    expect(r.ok).toBe(true);
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
  });

  test('--strict fails on markers in the TRD and PRD with file and line', () => {
    const trd = withTrd((t) => `${t}\nTBD\n`);
    const prd = withPrd((t) => `${t}\nTODO later\n`);
    const r = runValidate([trd, '--prd', prd, '--strict']);
    expect(r.ok).toBe(false);
    expect(r.errors.map((e) => [e.code, e.file, e.marker])).toEqual([
      ['OPEN_MARKER', trd, 'TBD'],
      ['OPEN_MARKER', prd, 'TODO'],
    ]);
    expect(r.errors[0].line).toBeGreaterThan(1);
  });

  test('the CLI exits 1 under --strict when markers are found, and 0 without it', () => {
    const cli = path.join(__dirname, '..', 'lib', 'trd-cli.js');
    const trd = withTrd((t) => `${t}\nTBD\n`);
    const run = (...extra) => spawnSync(process.execPath, [cli, 'validate', trd, '--prd', fx('valid-prd.md'), ...extra], { encoding: 'utf8' });
    const strict = run('--strict');
    expect(strict.status).toBe(1);
    expect(JSON.parse(strict.stdout).ok).toBe(false);
    expect(run().status).toBe(0);
  });

  test('--strict passes a clean TRD and PRD, ignoring fenced markers', () => {
    const trd = withTrd((t) => `${t}\n\`\`\`\nTBD\n\`\`\`\n`);
    const r = runValidate([trd, '--prd', fx('valid-prd.md'), '--strict']);
    expect(r.ok).toBe(true);
  });
});
