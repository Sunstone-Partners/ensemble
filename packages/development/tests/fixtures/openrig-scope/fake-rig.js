#!/usr/bin/env node
'use strict';

// A `rig` binary for tests that run the adapter's real entry point (`node openrig-scope.js <verb>`) as a child process.
// It is the in-memory fake of tests/helpers/openrig-fake-rig.js with its state kept in `$OPENRIG_WORK_ROOT/state.json` between calls.
const fs = require('fs');
const path = require('path');
const { fakeRig } = require('../../helpers/openrig-fake-rig');

const root = process.env.OPENRIG_WORK_ROOT;
const stateFile = path.join(root, 'state.json');
const state = fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, 'utf8')) : { slices: [], next: {} };
try {
  process.stdout.write(`${fakeRig(root, state)('rig', process.argv.slice(2))}\n`);
  fs.writeFileSync(stateFile, JSON.stringify(state));
} catch (err) {
  process.stderr.write(`${err.message}\n`);
  process.exit(2);
}
