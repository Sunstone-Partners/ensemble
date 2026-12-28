'use strict';

const flags = require('../flags');

function printLabel(tenant, shipment, printer) {
  if (flags.isEnabled('label-preview', tenant)) {
    return { step: 'preview', label: printer.render(shipment) };
  }
  printer.print(printer.render(shipment));
  return { step: 'printed' };
}

module.exports = { printLabel };
