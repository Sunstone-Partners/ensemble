'use strict';
const assert = require('assert');
const { invoiceTotal } = require('../src/invoice');

// 33.33 at 10% off is 29.997 unrounded; the invoice must total 30 exactly.
assert.strictEqual(invoiceTotal([{ price: 33.33, qty: 1 }], 0.1), 30);
console.log('ok');
