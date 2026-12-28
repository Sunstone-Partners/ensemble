'use strict';

/** TRD-006: scripts/pr-overlap.js reports open PRs into dev that touch the same files. gh is always mocked. */

const { classify, findOverlaps, formatReport, run } = require('../pr-overlap');

const pr = (number, title, paths, headRefName = `b${number}`) => ({
  number, title, headRefName, files: paths.map((p) => ({ path: p })),
});

describe('classify', () => {
  test.each([
    ['packages/core/package.json', 'version'],
    ['packages/core/.claude-plugin/plugin.json', 'version'],
    ['package-lock.json', 'version'],
    ['marketplace.json', 'marketplace'],
    ['.claude-plugin/marketplace.json', 'marketplace'],
    ['packages/lifecycle-claude/bundle/lifecycle.js', 'bundle'],
    ['packages/pi/agents/x.md', 'mirror'],
    ['packages/codex/skills/x.md', 'mirror'],
    ['packages/opencode/a.md', 'mirror'],
    ['packages/core/src/a.js', 'content'],
    ['packages/core/test/fixtures/package.json', 'content'],
    ['foo-package.json', 'content'],
  ])('%s -> %s', (file, cls) => expect(classify(file)).toBe(cls));
});

describe('findOverlaps', () => {
  test('names the PR and the overlapping files', () => {
    const mine = ['packages/core/package.json', 'packages/core/src/a.js'];
    const out = findOverlaps(mine, [pr(7, 'Other', ['packages/core/package.json', 'x.js']), pr(8, 'Unrelated', ['y.js'])]);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ number: 7, title: 'Other' });
    expect(out[0].files).toEqual([{ path: 'packages/core/package.json', class: 'version' }]);
  });

  test('skips the PR for the current branch', () => {
    const out = findOverlaps(['a.js'], [pr(9, 'Mine', ['a.js'], 'my-branch')], 'my-branch');
    expect(out).toEqual([]);
  });

  test('accepts plain string file entries', () => {
    const out = findOverlaps(['a.js'], [{ number: 1, title: 't', files: ['a.js'] }]);
    expect(out[0].files[0].path).toBe('a.js');
  });
});

describe('formatReport', () => {
  test('says there is no overlap', () => {
    expect(formatReport([], 'b')).toMatch(/no overlap/i);
  });

  test('names PRs, files and next step per class', () => {
    const overlaps = findOverlaps(
      ['packages/core/package.json', 'packages/lifecycle-claude/bundle/x.js'],
      [pr(7, 'A', ['packages/core/package.json']), pr(8, 'B', ['packages/lifecycle-claude/bundle/x.js'])],
    );
    const text = formatReport(overlaps, 'feat');
    expect(text).toContain('#7');
    expect(text).toContain('#8');
    expect(text).toContain('packages/core/package.json');
    expect(text).toContain('packages/lifecycle-claude/bundle/x.js');
    expect(text).toMatch(/Next step \(version\)/);
    expect(text).toMatch(/Next step \(bundle\)/);
  });
});

describe('run', () => {
  const lines = () => { const out = []; return { out, log: (s) => out.push(s) }; };

  test('prints a clear message and returns 0 when gh is missing', () => {
    const l = lines();
    const code = run({
      exec: (cmd) => { if (cmd === 'gh') { const e = new Error('spawn gh ENOENT'); e.code = 'ENOENT'; throw e; } return 'a.js\n'; },
      log: l.log,
    });
    expect(code).toBe(0);
    expect(l.out.join('\n')).toMatch(/gh/);
    expect(l.out.join('\n')).toMatch(/cannot check|unavailable|not installed/i);
  });

  test('returns 0 when gh fails (unauthenticated)', () => {
    const l = lines();
    const code = run({
      exec: (cmd) => { if (cmd === 'gh') throw new Error('gh auth login'); return 'a.js\n'; },
      log: l.log,
    });
    expect(code).toBe(0);
    expect(l.out.join('\n')).toMatch(/gh/);
  });

  test('returns 0 and reports overlap using mocked gh and git', () => {
    const l = lines();
    const calls = [];
    const code = run({
      exec: (cmd, args) => {
        calls.push([cmd, ...args]);
        if (cmd === 'gh') return JSON.stringify([pr(7, 'Other', ['packages/core/package.json'])]);
        if (args[0] === 'rev-parse') return 'my-branch\n';
        return 'packages/core/package.json\nz.js\n';
      },
      log: l.log,
    });
    expect(code).toBe(0);
    expect(l.out.join('\n')).toContain('#7');
    expect(calls.find((c) => c[0] === 'gh')).toEqual(expect.arrayContaining(['pr', 'list', '--base', 'dev', '--json']));
  });

  test('says no overlap when none', () => {
    const l = lines();
    const code = run({
      exec: (cmd, args) => (cmd === 'gh' ? '[]' : args[0] === 'rev-parse' ? 'b\n' : 'a.js\n'),
      log: l.log,
    });
    expect(code).toBe(0);
    expect(l.out.join('\n')).toMatch(/no overlap/i);
  });

  test('returns 0 when git cannot diff', () => {
    const l = lines();
    const code = run({ exec: (cmd) => { if (cmd === 'git') throw new Error('bad ref'); return '[]'; }, log: l.log });
    expect(code).toBe(0);
  });
});
