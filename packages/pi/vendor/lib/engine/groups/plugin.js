'use strict';

/** The `plugin` group -- keeping an in-place plugin checkout current. */

const sync = require('../verbs/plugin-sync');

function register(registry) {
  return [registry.register(sync.spec)];
}

module.exports = { group: 'plugin', register, verbs: [sync.spec] };
