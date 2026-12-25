'use strict';

/** TRD-012: the `checks` group -- edit-check configuration helpers. */

const propose = require('../verbs/checks-propose');

function register(registry) {
  return [registry.register(propose.spec)];
}

module.exports = { group: 'checks', register, verbs: [propose.spec] };
