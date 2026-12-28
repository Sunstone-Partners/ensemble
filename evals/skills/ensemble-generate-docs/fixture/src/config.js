'use strict';

// Process configuration. Read once at start-up; the same for every tenant.
module.exports = {
  databaseUrl: process.env.DATABASE_URL || 'postgres://localhost:5432/parceldesk',
  port: Number(process.env.PORT || 8080),
  logLevel: process.env.LOG_LEVEL || 'info',
  requestTimeoutMs: Number(process.env.REQUEST_TIMEOUT_MS || 15000)
};
