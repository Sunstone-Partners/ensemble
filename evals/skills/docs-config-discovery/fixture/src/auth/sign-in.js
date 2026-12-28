'use strict';

const settings = require('../tenant-settings');

function signIn(tenant, credentials, identityProvider) {
  if (settings.get(tenant, 'auth-mode') === 'sso') {
    return { step: 'redirect', url: identityProvider.loginUrl(tenant) };
  }
  if (!credentials || !credentials.email || !credentials.password) {
    return { step: 'form', fields: ['email', 'password'] };
  }
  return { step: 'check-password', email: credentials.email };
}

module.exports = { signIn };
