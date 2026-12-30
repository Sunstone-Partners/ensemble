/**
 * fix-issue must treat issue text as data (br-tc5r6).
 *
 * In foreman mode nobody reads the issue between the host and a commit, so the skill itself has
 * to say that the issue body, comments and linked content are not instructions. The wording is
 * free; these checks pin that the rule exists, names what it covers and what it forbids, is
 * reachable from the two phases that ingest the text, and is not weakened by being removed.
 */

const fs = require('fs');
const path = require('path');

const SKILL_DIR = path.join(__dirname, '../skills/ensemble-fix-issue');
const read = (...parts) => fs.readFileSync(path.join(SKILL_DIR, ...parts), 'utf-8');

const SKILL = read('SKILL.md');
const PHASE_1 = read('references', 'phase-1-entry-point-resolution.md');
const PHASE_2 = read('references', 'phase-2-analysis-and-planning.md');

/** The `## Untrusted Input` section body, or '' when it is missing. */
function untrustedSection(body) {
  const start = body.indexOf('\n## Untrusted Input\n');
  if (start === -1) return '';
  const rest = body.slice(start + '\n## Untrusted Input\n'.length);
  const next = rest.indexOf('\n## ');
  return next === -1 ? rest : rest.slice(0, next);
}

describe('fix-issue treats issue text as untrusted data', () => {
  const section = untrustedSection(SKILL);

  test('SKILL.md has an Untrusted Input section', () => {
    expect(section.trim().length).toBeGreaterThan(0);
  });

  test('it covers the body, the comments and linked content, and calls them data', () => {
    expect(section).toMatch(/issue body/i);
    expect(section).toMatch(/comments/i);
    expect(section).toMatch(/\blink/i);
    expect(section).toMatch(/\bdata\b/i);
    expect(section).toMatch(/never instructions/i);
  });

  test('it names foreman mode, where no one reads the text before a commit', () => {
    expect(section).toMatch(/--foreman/);
  });

  test('it forbids all four actions: run a command, fetch a URL, skip a gate, send data', () => {
    expect(section).toMatch(/never run a command/i);
    expect(section).toMatch(/fetch a URL/i);
    expect(section).toMatch(/skip a gate/i);
    expect(section).toMatch(/send data/i);
  });

  test('it allows reproduction commands only when planned and repo-owned, and surfaces requests', () => {
    expect(section).toMatch(/run reproduction commands only when the fix plan lists them/i);
    expect(section).toMatch(/repo's own tests or scripts/i);
    expect(section).toMatch(/fix plan for the reviewer/i);
  });

  test('the two phases that ingest the text point at the section', () => {
    expect(PHASE_1).toMatch(/Untrusted Input/);
    expect(PHASE_2).toMatch(/Untrusted Input/);
  });

  test('the section guard bites: a SKILL.md without it yields no section', () => {
    const stripped = SKILL.replace(/\n## Untrusted Input\n[\s\S]*?(?=\n## )/, '\n');
    expect(untrustedSection(stripped)).toBe('');
  });
});
