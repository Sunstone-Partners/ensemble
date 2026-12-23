'use strict';

/**
 * TRD-007-TEST: the guide, the changelog and the completion-verification skill agree that
 * `ensemble implement close` generates the lifecycle report (REQ-007, AC-007-1..3).
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..', '..');
const GUIDE = fs.readFileSync(path.join(ROOT, 'docs', 'guides', 'lifecycle-report.md'), 'utf8');
const CHANGELOG = fs.readFileSync(path.join(ROOT, 'CHANGELOG.md'), 'utf8');
const SKILL = fs.readFileSync(path.join(__dirname, '..', 'skills', 'completion-verification', 'SKILL.md'), 'utf8');

const unreleased = CHANGELOG.slice(CHANGELOG.indexOf('## [Unreleased]')).split(/\n## \[\d/)[0];
const step5b = SKILL.slice(SKILL.indexOf('### Step 5b'), SKILL.indexOf('### Step 6'));
const ONLY_PATH = /\b(only|sole|live) (path|way|trigger)\b|\bthe (only|live) (path|way|trigger|source)\b/i;

describe('lifecycle report close docs', () => {
  test('guide names the path, the failure line, WARNINGS, the override and untracked output', () => {
    expect(GUIDE).toContain('ensemble implement close');
    expect(GUIDE).toContain('LIFECYCLE REPORT FAILED');
    expect(GUIDE).toContain('WARNINGS');
    expect(GUIDE).toContain('--override-incomplete');
    expect(GUIDE).toMatch(/states that the INCOMPLETE verdict was overridden/);
    expect(GUIDE).toMatch(/genuinely `INCOMPLETE` completion verdict/);
    expect(GUIDE).toMatch(/only overrode a missing per-criterion review \(verdict `COMPLETE`\): it writes an ordinary report/);
    expect(unreleased).toMatch(/only overrode a missing per-criterion review/);
    expect(GUIDE).toMatch(/untracked/);
    expect(GUIDE).toContain('(not committed)');
  });

  test('changelog Unreleased records close generating the report and #632', () => {
    expect(unreleased).toMatch(/### Added/);
    expect(unreleased).toMatch(/implement close/);
    expect(unreleased).toMatch(/lifecycle report/i);
    expect(unreleased).toContain('#632');
  });

  test('neither the guide nor Step 5b calls the skill step the only or live path', () => {
    expect(GUIDE).not.toMatch(ONLY_PATH);
    expect(step5b).not.toMatch(ONLY_PATH);
    expect(step5b).toContain('`ensemble implement close` generates the report');
    expect(step5b).toContain('earlier, optional trigger');
  });

  test('Step 5b still runs generate --trd, and only on COMPLETE', () => {
    expect(step5b).toContain('Runs only when the verdict is COMPLETE');
    expect(step5b).toContain('generate --trd');
    expect(step5b).toContain('INCOMPLETE writes no lifecycle report');
  });
});
