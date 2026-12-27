'use strict';

/**
 * br-o4kg6.8 (TRD-003 REQ-008): the declared mount table for the `trust` group, so
 * `ensemble trust accept|digest|list|revoke` runs the trust CLI (`lib/trust-cli.js`, generated from
 * `packages/guards/lib/trust-cli.js`) byte for byte. Data only: acceptance stays in that CLI, which
 * asks the user for a typed "yes" at a terminal and writes only the user's trust store.
 */

const path = require('path');

const CLI_PATH = path.join(__dirname, '..', '..', 'trust-cli.js');

const VERBS = Object.freeze(['accept', 'digest', 'list', 'revoke']);

const SIDE_EFFECTS = Object.freeze({ accept: 'write', digest: 'read', list: 'read', revoke: 'write' });

const SUMMARIES = Object.freeze({
  accept: 'accept one repository command (dod or check:<name>) in your own terminal',
  digest: 'print the digest a command has now, for a non-interactive accept',
  list: 'list the commands accepted on this machine',
  revoke: 'withdraw an acceptance',
});

module.exports = Object.freeze({
  cliPath: CLI_PATH,
  exitCodes: Object.freeze([0, 1, 2]),
  group: 'trust',
  sideEffects: SIDE_EFFECTS,
  summaries: SUMMARIES,
  verbs: VERBS,
});
