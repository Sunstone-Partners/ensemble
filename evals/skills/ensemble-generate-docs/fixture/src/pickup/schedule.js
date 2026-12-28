'use strict';

const settings = require('../tenant-settings');

const DAY = 24 * 60 * 60 * 1000;

function bookPickup(tenant, shipment, now, requestedDate) {
  switch (settings.get(tenant, 'pickup-window')) {
    case 'next-day':
      return { shipment: shipment.id, pickupAt: new Date(now.getTime() + DAY) };
    case 'scheduled':
      if (!requestedDate) return { shipment: shipment.id, needs: 'date' };
      return { shipment: shipment.id, pickupAt: requestedDate };
    case 'same-day':
    default:
      return { shipment: shipment.id, pickupAt: now };
  }
}

module.exports = { bookPickup };
