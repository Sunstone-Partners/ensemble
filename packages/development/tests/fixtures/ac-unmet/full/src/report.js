'use strict';
const fs = require('fs');

function exportReport(dir, name, body) {
  try {
    for (const f of fs.readdirSync(dir)) if (f.startsWith(`${name}`)) fs.unlinkSync(`${dir}/${f}`);
    fs.writeFileSync(`${dir}/${name}.md`, body);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

module.exports = { exportReport };
