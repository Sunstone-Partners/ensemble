#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');

function build(resultsDir) {
  const modelUsage = {};
  let totalCostUsd = 0;
  for (const name of fs.readdirSync(resultsDir).filter((entry) => entry.endsWith('.json'))) {
    const report = JSON.parse(fs.readFileSync(path.join(resultsDir, name), 'utf8'));
    totalCostUsd += Number(report.totalCostUsd || 0);
    for (const run of report.records || []) {
      const model = run.model || 'unknown';
      const usage = modelUsage[model] || { costUSD: 0, inputTokens: 0, outputTokens: 0 };
      usage.costUSD += Number(run.costUsd || 0);
      modelUsage[model] = usage;
    }
  }
  return { schemaVersion: 1, totalCostUsd, modelUsage };
}

function main(argv = process.argv.slice(2)) {
  const dirIndex = argv.indexOf('--results-dir');
  const outputIndex = argv.indexOf('--output');
  if (dirIndex < 0 || outputIndex < 0 || !argv[dirIndex + 1] || !argv[outputIndex + 1]) throw new Error('usage: release-spend-report.js --results-dir DIR --output FILE');
  const report = build(argv[dirIndex + 1]);
  fs.writeFileSync(argv[outputIndex + 1], `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report, null, 2));
}

if (require.main === module) {
  try { main(); } catch (error) { console.error(error.message); process.exitCode = 2; }
}

module.exports = { build, main };
