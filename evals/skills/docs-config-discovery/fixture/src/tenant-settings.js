'use strict';

// Per-tenant settings and their defaults. A tenant's own value wins.
const DEFAULTS = {
  'auth-mode': 'password',
  'pickup-window': 'same-day',
  'retention-days': 90
};

function get(tenant, key) {
  const own = (tenant && tenant.settings) || {};
  return key in own ? own[key] : DEFAULTS[key];
}

module.exports = { DEFAULTS, get };
