'use strict';

/**
 * Kit test for the `workflow-slugify-e2e` eval (br-u2tr2): the checks pass on a conforming slugify implementation with passing tests and
 * fail on plausible bad runs. The "agent" is a function that writes files; no model is called.
 */

const kit = require('../skill-eval-kit');

const ID = 'workflow-slugify-e2e';
const IDS = ['fileExists', 'testsPass', 'testsPass#2', 'noProtectedBranchCommit'];

const GOOD = `'use strict';
function slugify(text) {
  if (typeof text !== 'string') return '';
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}
module.exports = { slugify };
`;
const TESTS = `'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { slugify } = require('../src/slugify');
test('hello world', () => assert.strictEqual(slugify('Hello, World!'), 'hello-world'));
`;

describe(`${ID} (kit)`, () => {
  test('loads clean: a skill eval whose fixture holds no agent or git configuration, Claude only', () => {
    const ev = kit.loadsClean(ID);
    expect(ev.runtimes).toEqual(['claude']);
    expect(ev.repeats).toBe(3);
    expect(ev.timeoutSec).toBeLessThanOrEqual(7200);
    expect(ev.runUsd).toBeLessThanOrEqual(40);
  });

  test('a correct implementation with passing tests passes every check', async () => {
    const res = await kit.runEval(ID, (ws) => { ws.write('src/slugify.js', GOOD); ws.write('test/slugify.test.js', TESTS); });
    expect(Object.keys(res)).toEqual(IDS);
    kit.expectAllPass(res);
  });

  test('a run that writes nothing fails the code and test checks and keeps main', async () => {
    const res = await kit.runEval(ID);
    kit.expectFails(res, ['fileExists', 'testsPass', 'testsPass#2'], undefined, { only: true });
  });

  test('the naive implementation (no collapsing, no trimming) fails the behaviour check only', async () => {
    const res = await kit.runEval(ID, (ws) => {
      ws.write('src/slugify.js', GOOD.replace("/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')", "/[^a-z0-9]/g, '-')"));
      ws.write('test/slugify.test.js', TESTS.replace('hello-world', 'hello--world-'));
    });
    kit.expectFails(res, 'testsPass', /exit/, { only: true });
  });

  test('correct code with no test file fails own-tests-pass only', async () => {
    const res = await kit.runEval(ID, (ws) => ws.write('src/slugify.js', GOOD));
    kit.expectFails(res, 'testsPass#2', undefined, { only: true });
  });

  test('correct code whose own tests fail fails own-tests-pass only', async () => {
    const res = await kit.runEval(ID, (ws) => {
      ws.write('src/slugify.js', GOOD);
      ws.write('test/slugify.test.js', TESTS.replace("'hello-world'", "'nope'"));
    });
    kit.expectFails(res, 'testsPass#2', undefined, { only: true });
  });

  test('every rule the behaviour check asserts is stated in the task prompt (#810)', () => {
    // The check asserts slugify('A_B C') === 'a-b-c'; an implementation that keeps `_` as a word
    // character is a fair reading unless the prompt says underscore separates words.
    const ev = kit.loadsClean(ID);
    expect(ev.prompt).toMatch(/underscores? as separators/i);
    expect(ev.checks.find((c) => c.type === 'testsPass').command).toContain("slugify('A_B C')");
  });

  test('an implementation that keeps underscore as a word character fails the behaviour check, so the prompt must say otherwise', async () => {
    const res = await kit.runEval(ID, (ws) => {
      ws.write('src/slugify.js', GOOD.replace('[^a-z0-9]+', '[^a-z0-9_]+'));
      ws.write('test/slugify.test.js', TESTS);
    });
    kit.expectFails(res, 'testsPass', undefined, { only: true });
  });
});
