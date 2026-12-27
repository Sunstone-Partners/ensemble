'use strict';

// Feature flags and their defaults. A tenant row in the flags table overrides the default.
const FLAGS = {
  'bulk-export': false,
  'label-preview': true,
  'legacy-importer': false
};

function isEnabled(name, tenant) {
  const overrides = (tenant && tenant.flags) || {};
  return name in overrides ? overrides[name] === true : FLAGS[name] === true;
}

module.exports = { FLAGS, isEnabled };
