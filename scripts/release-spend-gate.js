#!/usr/bin/env node
'use strict';

const fs = require('fs');

function readJson(file) {
  const value = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${file} must contain a JSON object`);
  return value;
}

function number(value, name) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw new Error(`${name} must be a non-negative number`);
  return value;
}

function totals(report) {
  if (!report || report.schemaVersion !== 2 || !report.provenance || typeof report.provenance.sourceCommit !== 'string' || !report.provenance.sourceCommit || report.provenance.sourceCommit === 'unknown' || typeof report.provenance.releaseVersion !== 'string' || !report.provenance.releaseVersion || report.provenance.releaseVersion === 'unknown' || typeof report.provenance.evalConfig !== 'string' || !report.provenance.evalConfig || report.provenance.evalConfig === 'unknown' || typeof report.provenance.packagesTree !== 'string' || !report.provenance.packagesTree || report.provenance.packagesTree === 'unknown' || typeof report.provenance.evalsTree !== 'string' || !report.provenance.evalsTree || report.provenance.evalsTree === 'unknown' || !report.coverage || !Array.isArray(report.coverage.evalIds) || !report.coverage.evalIds.length || !Number.isInteger(report.recordCount) || report.recordCount <= 0) {
    throw new Error('report must be schemaVersion 2 with provenance and a positive recordCount');
  }
  const byModel = {};
  if (report.modelUsage && typeof report.modelUsage === 'object') {
    for (const [model, usage] of Object.entries(report.modelUsage)) {
      const cost = number(usage.costUSD ?? usage.costUsd ?? usage.cost ?? 0, `${model} cost`);
      const inputTokens = number(usage.inputTokens, `${model} inputTokens`);
      const outputTokens = number(usage.outputTokens, `${model} outputTokens`);
      if (inputTokens + outputTokens <= 0) throw new Error(`${model} has no measured token usage`);
      byModel[model] = {
        costUsd: cost,
        inputTokens,
        outputTokens,
        cacheCreationInputTokens: number(usage.cacheCreationInputTokens ?? usage.cache_creation_input_tokens ?? 0, `${model} cacheCreationInputTokens`),
        cacheReadInputTokens: number(usage.cacheReadInputTokens ?? usage.cache_read_input_tokens ?? 0, `${model} cacheReadInputTokens`),
      };
    }
  }
  const totalCostUsd = report.totalCostUsd !== undefined
    ? number(report.totalCostUsd, 'totalCostUsd')
    : Object.values(byModel).reduce((sum, usage) => sum + usage.costUsd, 0);
  if (!Object.keys(byModel).length || totalCostUsd <= 0) throw new Error('report has no positive measured model spend');
  const modelCost = Object.values(byModel).reduce((sum, usage) => sum + usage.costUsd, 0);
  const judgeCostUsd = number(report.judgeCostUsd ?? 0, 'judgeCostUsd');
  if (Math.abs(modelCost + judgeCostUsd - totalCostUsd) > 0.000001) throw new Error('totalCostUsd does not reconcile with modelUsage and judge costs');
  return { totalCostUsd, byModel, provenance: report.provenance };
}

function compare(baseline, current, { noiseUsd = 1, noisePercent = 0.05, noiseTokens = 200000 } = {}) {
  number(noiseUsd, 'noiseUsd');
  number(noisePercent, 'noisePercent');
  const before = totals(baseline);
  const after = totals(current);
  if (before.provenance.evalConfig !== after.provenance.evalConfig) throw new Error('baseline and current evalConfig differ');
  const increaseUsd = after.totalCostUsd - before.totalCostUsd;
  const thresholdUsd = Math.max(noiseUsd, before.totalCostUsd * noisePercent);
  const tokenGrowth = [];
  for (const model of new Set([...Object.keys(before.byModel), ...Object.keys(after.byModel)])) {
    const oldUsage = before.byModel[model] || {};
    const newUsage = after.byModel[model] || {};
    const costDelta = (newUsage.costUsd || 0) - (oldUsage.costUsd || 0);
    const costThreshold = Math.max(noiseUsd, (oldUsage.costUsd || 0) * noisePercent);
    if (costDelta > costThreshold) tokenGrowth.push({ model, field: 'costUsd', delta: costDelta, threshold: costThreshold });
    for (const field of ['inputTokens', 'outputTokens', 'cacheCreationInputTokens', 'cacheReadInputTokens']) {
      const delta = (newUsage[field] || 0) - (oldUsage[field] || 0);
      const threshold = Math.max(noiseTokens, (oldUsage[field] || 0) * noisePercent);
      if (delta > threshold) tokenGrowth.push({ model, field, delta, threshold });
    }
  }
  const approvalRequired = increaseUsd > thresholdUsd || tokenGrowth.length > 0;
  return { before, after, increaseUsd, thresholdUsd, tokenGrowth, approvalRequired };
}

function parse(argv) {
  const options = {};
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (!['--baseline', '--current', '--noise-usd', '--noise-percent'].includes(key)) throw new Error(`unknown option ${key}`);
    const value = argv[++i];
    if (!value || value.startsWith('--')) throw new Error(`${key} needs a value`);
    options[key.slice(2).replaceAll('-', '')] = key === '--baseline' || key === '--current' ? value : Number(value);
  }
  if (!options.baseline || !options.current) throw new Error('--baseline and --current are required');
  return options;
}

function main(argv = process.argv.slice(2)) {
  try {
    const options = parse(argv);
    const result = compare(readJson(options.baseline), readJson(options.current), { noiseUsd: options.noiseusd ?? 1, noisePercent: options.noisepercent ?? 0.05 });
    const output = { ...result, approvalRequired: result.approvalRequired ? 'true' : 'false' };
    console.log(JSON.stringify(output, null, 2));
    if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `approval_required=${output.approvalRequired}\nincrease_usd=${result.increaseUsd.toFixed(2)}\n`);
    return result.approvalRequired ? 10 : 0;
  } catch (error) {
    console.error(error.message);
    return 2;
  }
}

if (require.main === module) process.exitCode = main();
module.exports = { compare, totals, parse, main };
