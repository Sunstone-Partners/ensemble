'use strict';
const { applyDiscount } = require('./price');

function invoiceTotal(lines, rate) {
  const subtotal = lines.reduce((sum, l) => sum + l.price * l.qty, 0);
  return applyDiscount(subtotal, rate);
}

module.exports = { invoiceTotal };
