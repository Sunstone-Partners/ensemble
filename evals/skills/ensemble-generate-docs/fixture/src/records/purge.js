'use strict';

const settings = require('../tenant-settings');

const DAY = 24 * 60 * 60 * 1000;

function purge(tenant, records, now) {
  const keepFor = settings.get(tenant, 'retention-days') * DAY;
  return records.filter((record) => now.getTime() - record.deliveredAt.getTime() <= keepFor);
}

module.exports = { purge };
