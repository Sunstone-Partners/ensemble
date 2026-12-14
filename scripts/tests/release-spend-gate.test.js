'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { compare } = require('../release-spend-gate');

test('aggregates model costs and stays below the justified noise threshold', () => {
  const result = compare({ modelUsage: { sonnet: { costUSD: 10, inputTokens: 100 } } }, { modelUsage: { sonnet: { costUSD: 10.5, inputTokens: 120 } } });
  assert.equal(result.increaseUsd, 0.5);
  assert.equal(result.approvalRequired, false);
  assert.equal(result.after.byModel.sonnet.inputTokens, 120);
});

test('requires approval when the increase exceeds both noise floors', () => {
  const result = compare({ totalCostUsd: 10 }, { totalCostUsd: 12 }, { noiseUsd: 1, noisePercent: 0.05 });
  assert.equal(result.thresholdUsd, 1);
  assert.equal(result.approvalRequired, true);
});

test('negative movement never requires approval', () => {
  assert.equal(compare({ totalCostUsd: 12 }, { totalCostUsd: 10 }).approvalRequired, false);
});
