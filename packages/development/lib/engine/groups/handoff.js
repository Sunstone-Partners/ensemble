'use strict';

/** TRD-018: the `handoff` group -- session handoff notes. */

const note = require('../verbs/handoff-note');

function register(registry) {
  return [registry.register(note.spec)];
}

module.exports = { group: 'handoff', register, verbs: [note.spec] };
