#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const bridge = require('./bead-hooks-bridge');

async function trust(projectRoot) {
  const api = bridge.core();
  const loaded = api.loadHooksConfig(projectRoot);
  if (loaded.status !== 'valid') {
    process.stderr.write(loaded.status === 'absent' ? 'No .ensemble/hooks.yaml to trust.\n' : `Invalid hooks configuration: ${JSON.stringify(loaded.errors)}\n`);
    return 1;
  }
  const digest = api.computeHooksDigest(projectRoot, loaded.config);
  process.stdout.write(['Trust this project\'s lifecycle hooks?', ...api.describeHooksForTrust(loaded.config), ''].join('\n'));
  const input = readline.createInterface({ input: process.stdin, output: process.stdout });
  let answer;
  try {
    answer = await new Promise(resolve => {
      input.on('close', () => resolve(''));
      input.question('Type yes to trust: ', resolve);
    });
  }
  finally { input.close(); }
  if (answer.trim() !== 'yes') {
    process.stdout.write('Nothing was trusted.\n');
    return 1;
  }
  api.recordTrust(projectRoot, digest);
  process.stdout.write('Trusted until the hooks file or its referenced files change.\n');
  return 0;
}

async function main() {
  if (process.argv[2] === 'trust') {
    process.exitCode = await trust(path.resolve(process.argv[3] || process.cwd()));
    return;
  }
  const { selection, event } = JSON.parse(fs.readFileSync(0, 'utf8'));
  await bridge.deliver(selection, event);
}

if (require.main === module) main().catch(error => {
  bridge.warn({}, error.message);
  process.exitCode = 1;
});

module.exports = { CLI_PATH: __filename };
