'use strict';
const assert = require('assert');
const { applyDiscount } = require('../src/price');

assert.strictEqual(applyDiscount(33.33, 0.1), 30);
assert.strictEqual(applyDiscount(100, 0.25), 75);
console.log('ok');
