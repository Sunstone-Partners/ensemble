/**
 * The planning skills run `interaction-cli.js` through tool-path-resolution, so the path they name must
 * resolve in every install layout that carries the module, and a layout that does not must be told so
 * out loud rather than skipped (PR #814).
 */
const fs = require('fs');
const path = require('path');

const REPO = path.join(__dirname, '..', '..', '..');
const RELATIVE_PATH = 'packages/development/lib/interaction-cli.js';
const SKILLS = [
  'packages/product/skills/ensemble-create-prd/references/phase-7-output-management.md',
  'packages/product/skills/ensemble-refine-prd/references/phase-6-output-management.md',
  'packages/pi/skills/ensemble-create-prd/references/phase-7-output-management.md',
  'packages/pi/skills/ensemble-refine-prd/references/phase-6-output-management.md',
  'packages/codex/.codex/skills/commands/ensemble-create-prd/references/phase-7-output-management.md',
  'packages/codex/.codex/skills/commands/ensemble-refine-prd/references/phase-6-output-management.md',
  'packages/development/skills/ensemble-create-trd/references/phase-6-output-management.md',
  'packages/development/skills/ensemble-refine-trd/references/phase-5-output-management.md',
  'packages/pi/skills/ensemble-create-trd/references/phase-6-output-management.md',
  'packages/pi/skills/ensemble-refine-trd/references/phase-5-output-management.md',
  'packages/skills/ensemble/packages/product/skills/ensemble-create-prd/references/phase-7-output-management.md',
  'packages/skills/ensemble/packages/product/skills/ensemble-refine-prd/references/phase-6-output-management.md'
].filter((file) => fs.existsSync(path.join(REPO, file)));

describe('interaction-cli.js is reachable from the planning skills', () => {
  test('at least the product source skills and one generated copy name it', () => {
    expect(SKILLS.length).toBeGreaterThanOrEqual(4);
  });

  test.each(SKILLS)('%s names the resolvable path and reports a missing CLI instead of skipping', (file) => {
    const text = fs.readFileSync(path.join(REPO, file), 'utf8');
    expect(text).toContain(RELATIVE_PATH);
    expect(text).toMatch(/tool-path-resolution/);
    expect(text).toMatch(/Open questions not announced: interaction-cli unavailable/);
    expect(text).not.toMatch(/skip if absent/i);
  });

  // The tiers tool-path-resolution tries, as files that must exist for the path the skills name.
  const layouts = {
    'checkout (tier 1 and 2)': RELATIVE_PATH,
    'development plugin root (tier 3: packages/<pkg>/ stripped)': 'packages/development/lib/interaction-cli.js',
    'full plugin root (tier 3: a symlink into development)': 'packages/full/lib/interaction-cli.js',
    'Pi vendor bundle (tier 4: vendor/lib)': 'packages/pi/vendor/lib/interaction-cli.js'
  };
  test.each(Object.entries(layouts))('resolves in the %s', (_layout, file) => {
    const resolved = path.join(REPO, file);
    expect(fs.existsSync(resolved)).toBe(true);
  });

  test('the full plugin copy is the development module, not a divergent file', () => {
    expect(fs.realpathSync(path.join(REPO, 'packages/full/lib/interaction-cli.js'))).toBe(fs.realpathSync(path.join(REPO, RELATIVE_PATH)));
  });

  test('the Pi vendor copy is byte-identical to the source', () => {
    expect(fs.readFileSync(path.join(REPO, 'packages/pi/vendor/lib/interaction-cli.js'), 'utf8')).toBe(fs.readFileSync(path.join(REPO, RELATIVE_PATH), 'utf8'));
  });

  test('ensemble-product declares the development plugin as an optional peer, since the CLI and the interaction adapters live there', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO, 'packages/product/package.json'), 'utf8'));
    expect(pkg.peerDependencies['@sunstone-partners/ensemble-development']).toBeDefined();
    expect(pkg.peerDependenciesMeta['@sunstone-partners/ensemble-development']).toEqual({ optional: true });
  });

  test('ensemble-product ships no copy, which is why the skills must say so when it is missing', () => {
    expect(fs.existsSync(path.join(REPO, 'packages/product/lib/interaction-cli.js'))).toBe(false);
  });
});
