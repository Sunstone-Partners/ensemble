'use strict';

/** TRD-022-TEST: every runtime gap for guards, edit checks and handoff is stated (REQ-013, AC-013-1). */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..', '..');
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8');
const FEATURES = ['guards', 'edit checks', 'handoff'];

describe('runtime coverage docs (TRD-022-TEST)', () => {
  const guide = read('docs/guides/runtime-coverage.md');

  test('guide has a row for every runtime and names every feature', () => {
    for (const rt of ['Claude Code', 'Pi', 'Codex', 'OpenCode']) expect(guide).toMatch(new RegExp(`\\|\\s*${rt}\\b`));
    for (const f of FEATURES) expect(guide.toLowerCase()).toContain(f);
  });

  test.each([
    ['Pi', 'packages/pi/README.md'],
    ['Codex', 'packages/codex/README.md'],
    ['root (OpenCode)', 'README.md'],
  ])('%s docs state the gap and link the guide', (_n, file) => {
    const text = read(file);
    expect(text).toContain('runtime-coverage.md');
    expect(text).toMatch(/not (supported|available|implemented)/i);
  });

  test('guards and development READMEs state the Claude Code only scope', () => {
    for (const f of ['packages/guards/README.md', 'packages/development/README.md']) {
      const text = read(f);
      expect(text).toContain('runtime-coverage.md');
      expect(text).toMatch(/Claude Code only|only on Claude Code/i);
    }
  });
});
