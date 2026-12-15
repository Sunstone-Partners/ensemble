#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');

function finite(value, name) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw new Error(`${name} must be a non-negative number`);
  return value;
}

function integer(value, name) {
  if (!Number.isInteger(value) || value < 0) throw new Error(`${name} must be a non-negative integer`);
  return value;
}

function build(resultsDir, metadata = {}) {
  const files = fs.readdirSync(resultsDir).filter((entry) => entry.endsWith('.json')).sort();
  if (!files.length) throw new Error('no result files found; refusing to publish an empty spend report');
  const modelUsage = {};
  let totalCostUsd = 0;
  let recordCount = 0;
  for (const name of files) {
    const report = JSON.parse(fs.readFileSync(path.join(resultsDir, name), 'utf8'));
    if (!report || !Array.isArray(report.records) || !report.records.length) throw new Error(`${name} has no eval records; refusing an incomplete spend report`);
    for (const run of report.records) {
      if (!run || typeof run.model !== 'string' || !run.model || run.costUsd === null || run.costUsd === undefined) throw new Error(`${name} contains a record without model or measured cost`);
      if (run.outcome === 'incomplete' || run.outcome === 'timed_out') throw new Error(`${name} contains an incomplete eval record`);
      const cost = finite(run.costUsd, `${name} costUsd`);
      const inputTokens = integer(run.inputTokens, `${name} inputTokens`);
      const outputTokens = integer(run.outputTokens, `${name} outputTokens`);
      const usage = modelUsage[run.model] || { costUSD: 0, inputTokens: 0, outputTokens: 0, runs: 0 };
      usage.costUSD += cost;
      usage.inputTokens += inputTokens;
      usage.outputTokens += outputTokens;
      usage.runs += 1;
      modelUsage[run.model] = usage;
      totalCostUsd += cost;
      recordCount += 1;
    }
  }
  if (recordCount === 0 || totalCostUsd <= 0) throw new Error('spend report has no positive measured spend; refusing to treat it as a release baseline');
  return {
    schemaVersion: 2,
    provenance: { releaseVersion: metadata.releaseVersion || 'unknown', sourceCommit: metadata.sourceCommit || 'unknown', evalConfig: metadata.evalConfig || 'unknown' },
    recordCount,
    totalCostUsd,
    modelUsage,
  };
}

function main(argv = process.argv.slice(2)) {
  const options = {};
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (!['--results-dir', '--output', '--release-version', '--source-commit', '--eval-config'].includes(key)) throw new Error(`unknown option ${key}`);
    const value = argv[++i];
    if (!value || value.startsWith('--')) throw new Error(`${key} needs a value`);
    options[key.slice(2).replaceAll('-', '')] = value;
  }
  if (!options.resultsdir || !options.output) throw new Error('usage: release-spend-report.js --results-dir DIR --output FILE');
  const report = build(options.resultsdir, { releaseVersion: options.releaseversion, sourceCommit: options.sourcecommit, evalConfig: options.evalconfig });
  fs.writeFileSync(options.output, `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report, null, 2));
}

if (require.main === module) {
  try { main(); } catch (error) { console.error(error.message); process.exitCode = 2; }
}

module.exports = { build, main };
