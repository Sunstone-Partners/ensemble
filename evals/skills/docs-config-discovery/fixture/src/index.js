'use strict';

module.exports = {
  signIn: require('./auth/sign-in').signIn,
  exportMenu: require('./export/menu').exportMenu,
  printLabel: require('./labels/print').printLabel,
  bookPickup: require('./pickup/schedule').bookPickup,
  purge: require('./records/purge').purge
};
