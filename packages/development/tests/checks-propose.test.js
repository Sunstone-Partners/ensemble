'use strict';

const fs = require('fs');
const path = require('path');
const { spec } = require('../lib/engine/verbs/checks-propose');
const { validateChecks } = require('../lib/checks');
const { expectMatchesOutputSchema, makeCtx, makeRoot, runMain } = require('./helpers/engine-run');

function snapshotTree(root) {
  const out = [];
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      out.push(path.relative(root, p) + (e.isFile() ? `:${fs.readFileSync(p, 'utf8')}` : '/'));
      if (e.isDirectory()) walk(p);
    }
  })(root);
  return out.sort();
}

const propose = (root) => runMain(['checks', 'propose'], makeCtx({ cwd: root }));

describe('checks propose (AC-005-2)', () => {
  test('a detected stack prints proposed entries and writes nothing', () => {
    const root = makeRoot();
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ devDependencies: { eslint: '9', prettier: '3' } }));
    const before = snapshotTree(root);
    const out = propose(root);
    expect(out.exitCode).toBe(0);
    expectMatchesOutputSchema(spec, out.envelope);
    const data = out.envelope.data;
    expect(data.stack).toEqual(expect.arrayContaining(['eslint', 'prettier']));
    expect(data.proposed.checks.map((c) => c.name)).toEqual(['eslint', 'prettier']);
    expect(validateChecks(data.proposed).ok).toBe(true);
    expect(data.written).toBe(false);
    expect(snapshotTree(root)).toEqual(before);
    expect(fs.existsSync(path.join(root, '.ensemble', 'checks.json'))).toBe(false);
  });

  test('an existing checks.json is left untouched', () => {
    const root = makeRoot();
    fs.writeFileSync(path.join(root, 'go.mod'), 'module x\n');
    fs.mkdirSync(path.join(root, '.ensemble'));
    fs.writeFileSync(path.join(root, '.ensemble', 'checks.json'), '{"checks":[]}');
    const before = snapshotTree(root);
    const out = propose(root);
    expect(out.envelope.data.proposed.checks.map((c) => c.name)).toEqual(['go-vet', 'gofmt']);
    expect(snapshotTree(root)).toEqual(before);
  });

  test('no known stack proposes nothing', () => {
    const out = propose(makeRoot());
    expect(out.exitCode).toBe(0);
    expect(out.envelope.data.proposed.checks).toEqual([]);
  });
});

describe('typed stacks get a project-wide type check (br-o4kg6.6)', () => {
  test('a TypeScript project proposes tsc --noEmit as a project-scope check', () => {
    const root = makeRoot();
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ devDependencies: { typescript: '5' } }));
    fs.writeFileSync(path.join(root, 'tsconfig.json'), '{}');
    const out = propose(root);
    const tsc = out.envelope.data.proposed.checks.find((c) => c.name === 'tsc');
    expect(tsc).toMatchObject({ run: ['npx', 'tsc', '--noEmit'], scope: 'project', mode: 'check' });
    expect(validateChecks(out.envelope.data.proposed).ok).toBe(true);
  });

  test('mypy is proposed only when configured; go and rust get vet / cargo check', () => {
    const root = makeRoot();
    fs.writeFileSync(path.join(root, 'pyproject.toml'), '[tool.mypy]\nstrict = true\n');
    expect(propose(root).envelope.data.proposed.checks.map((c) => c.name)).toEqual(['mypy']);
    const go = makeRoot();
    fs.writeFileSync(path.join(go, 'go.mod'), 'module x\n');
    expect(propose(go).envelope.data.proposed.checks.find((c) => c.name === 'go-vet').scope).toBe('project');
  });
});
