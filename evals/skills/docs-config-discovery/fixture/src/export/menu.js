'use strict';

const flags = require('../flags');

function exportMenu(tenant) {
  const items = ['Export this page (CSV)'];
  if (flags.isEnabled('bulk-export', tenant)) {
    items.push('Export all shipments (CSV)');
  }
  if (tenant.plan === 'pro') {
    items.push('Schedule a weekly export');
  }
  return items;
}

module.exports = { exportMenu };
