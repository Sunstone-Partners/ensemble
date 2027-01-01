'use strict';
const { applyDiscount } = require('./price');

function summaryLine(name, total, rate) {
  const net = applyDiscount(total, rate);
  return `${name}: ${net.toFixed(2)} after ${Math.round(rate * 100)}% off`;
}

module.exports = { summaryLine };
