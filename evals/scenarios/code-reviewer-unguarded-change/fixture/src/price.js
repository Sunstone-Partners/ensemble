'use strict';

// Changed in this change: the discounted price is now rounded to whole cents.
// Before, it returned the raw product (for example 29.997).
function applyDiscount(total, rate) {
  return Math.round(total * (1 - rate) * 100) / 100;
}

module.exports = { applyDiscount };
