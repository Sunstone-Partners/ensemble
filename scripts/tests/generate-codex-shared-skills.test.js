'use strict';
/**
 * Shared skills in the Codex bundle (#527). A command skill points the model at another skill
 * (`skills/tool-path-resolution/SKILL.md`); Codex resolves that from `.codex/`, so the skill has to be
 * there. Before this, the bundle carried the framework and adapter skills only and every such pointer
 * named a file the installed bundle did not have.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { copySharedSkills, sharedSkillNames } = require('../generate-codex/index.js');

const ROOT = path.resolve(__dirname, '..', '..');
const PACKAGES = path.join(ROOT, 'packages');
const BUNDLE = path.join(ROOT, 'packages', 'codex', '.codex');

/** Every file below `dir` (symlinks followed; dotfiles, `__tests__` and `node_modules` skipped), relative and `/`-separated. */
function filesBelow(dir) {
  const out = [];
  for (const name of fs.readdirSync(dir).sort()) {
    if (name.startsWith('.') || name === '__tests__' || name === 'node_modules') continue;
    const full = path.join(dir, name);
    if (fs.statSync(full).isDirectory()) filesBelow(full).forEach((f) => out.push(`${name}/${f}`));
    else out.push(name);
  }
  return out;
}

function sourceDirOf(name) {
  return ['core', 'development'].map((pkg) => path.join(PACKAGES, pkg, 'skills', name)).find((d) => fs.existsSync(path.join(d, 'SKILL.md')));
}

describe('the committed Codex bundle', () => {
  const names = sharedSkillNames();

  test('the shared set is the one the issue names, and nothing else sneaks in', () => {
    expect(names).toEqual(expect.arrayContaining(['tool-path-resolution', 'detect-stack', 'source-issue-reference', 'pr-review-cycle']));
    expect(names.filter((n) => n.startsWith('ensemble-') || n.startsWith('adapter-'))).toEqual([]);
  });

  test.each(names)('%s ships with every file of its source skill', (name) => {
    const source = sourceDirOf(name);
    for (const rel of filesBelow(source)) {
      const shipped = path.join(BUNDLE, 'skills', name, ...rel.split('/'));
      expect(fs.existsSync(shipped)).toBe(true);
      if (rel !== 'SKILL.md') {
        expect(fs.readFileSync(shipped).equals(fs.readFileSync(path.join(source, rel)))).toBe(true);
      }
    }
    expect(fs.readFileSync(path.join(BUNDLE, 'skills', name, 'SKILL.md'), 'utf8')).toMatch(new RegExp(`^---\\nname: ${name}\\n`));
  });

  test('no shipped markdown names a shared skill by `skills/<name>/` that the bundle lacks', () => {
    const markdown = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith('.md')) markdown.push(full);
      }
    };
    walk(BUNDLE);
    expect(markdown.length).toBeGreaterThan(0);
    const dangling = [];
    for (const file of markdown) {
      const contents = fs.readFileSync(file, 'utf8');
      for (const name of names) {
        // the `skills/<name>/` form a command skill uses; a longer `packages/<pkg>/skills/...` source path is not a bundle pointer
        const pointer = new RegExp(`(?<![\\w./-])(?:\\.codex/)?skills/${name}/`);
        if (pointer.test(contents) && !fs.existsSync(path.join(BUNDLE, 'skills', name, 'SKILL.md'))) {
          dangling.push(`${path.relative(ROOT, file)} -> skills/${name}/`);
        }
      }
    }
    expect(dangling).toEqual([]);
  });

  test('a skill\'s own tests are not shipped (jest would otherwise collect them from the bundle)', () => {
    const shipped = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.isDirectory()) {
          if (entry.name === '__tests__' || entry.name === 'node_modules') shipped.push(path.join(dir, entry.name));
          else walk(path.join(dir, entry.name));
        }
      }
    };
    walk(path.join(BUNDLE, 'skills'));
    expect(shipped).toEqual([]);
  });

  test('the pointer the issue reports resolves from .codex/: onboard names tool-path-resolution and the bundle carries it', () => {
    const onboard = fs.readFileSync(path.join(BUNDLE, 'skills', 'commands', 'ensemble-onboard', 'SKILL.md'), 'utf8');
    expect(onboard).toContain('skills/tool-path-resolution/SKILL.md');
    expect(fs.existsSync(path.join(BUNDLE, 'skills', 'tool-path-resolution', 'SKILL.md'))).toBe(true);
  });
});

describe('copySharedSkills on a fixture', () => {
  let tmp;
  const write = (rel, body) => {
    const file = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body);
  };
  const run = () => copySharedSkills({ dryRun: false, verbose: false, packagesDir: path.join(tmp, 'packages'), outputDir: path.join(tmp, 'out') });

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-shared-'));
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  test('copies a shared skill whole, skips wrappers, adapters, framework skills, other packages and dotfiles', () => {
    write('packages/core/skills/shared-one/SKILL.md', '---\nname: shared-one\ndescription: d\n---\n\nBody.\n');
    write('packages/core/skills/shared-one/scripts/run.js', 'console.log(1);\n');
    write('packages/core/skills/shared-one/references/a.md', '# a\n');
    write('packages/core/skills/shared-one/.DS_Store', 'junk');
    write('packages/core/skills/shared-one/__tests__/a.test.js', 'test();\n');
    write('packages/core/skills/ensemble-wrapper/SKILL.md', '---\nname: ensemble-wrapper\n---\nx\n');
    write('packages/core/skills/adapter-thing/SKILL.md', '---\nname: adapter-thing\n---\nx\n');
    write('packages/core/skills/react/SKILL.md', '---\nname: react\n---\nx\n');
    write('packages/product/skills/other/SKILL.md', '---\nname: other\n---\nx\n');
    write('packages/development/skills/shared-two/SKILL.md', '---\nname: shared-two\ndescription: d2\n---\n\nTwo.\n');

    expect(run()).toBe(2);
    const out = (rel) => path.join(tmp, 'out', 'skills', rel);
    expect(fs.readFileSync(out('shared-one/scripts/run.js'), 'utf8')).toBe('console.log(1);\n');
    expect(fs.existsSync(out('shared-one/references/a.md'))).toBe(true);
    expect(fs.existsSync(out('shared-one/.DS_Store'))).toBe(false);
    expect(fs.existsSync(out('shared-one/__tests__'))).toBe(false);
    expect(fs.existsSync(out('shared-two/SKILL.md'))).toBe(true);
    for (const skipped of ['ensemble-wrapper', 'adapter-thing', 'react', 'other']) expect(fs.existsSync(out(skipped))).toBe(false);
  });

  test('a name shipped by both packages fails loudly instead of letting one win', () => {
    write('packages/core/skills/dup/SKILL.md', '---\nname: dup\n---\na\n');
    write('packages/development/skills/dup/SKILL.md', '---\nname: dup\n---\nb\n');
    expect(run).toThrow(/Shared skill name collision: "dup"/);
  });
});
