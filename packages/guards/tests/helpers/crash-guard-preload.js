'use strict';
// Test preload: makes the shared engine's checkBash throw, simulating an internal guard crash.
const Module = require('module');
const orig = Module._load;
Module._load = function (request, parent, isMain) {
  const m = orig.apply(this, arguments);
  if (m && typeof m.checkBash === 'function' && !m.__crashing) {
    m.checkBash = () => { throw new Error('injected guard crash'); };
    m.__crashing = true;
  }
  return m;
};
