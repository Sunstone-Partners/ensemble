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
    expect(out.envelope.data.proposed.checks.map((c) => c.name)).toEqual(['gofmt']);
    expect(snapshotTree(root)).toEqual(before);
  });

  test('no known stack proposes nothing', () => {
    const out = propose(makeRoot());
    expect(out.exitCode).toBe(0);
    expect(out.envelope.data.proposed.checks).toEqual([]);
  });
});
