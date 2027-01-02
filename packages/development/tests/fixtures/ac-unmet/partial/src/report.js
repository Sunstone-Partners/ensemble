'use strict';
const fs = require('fs');

// AC-001-1 only: writes the file. It never removes older reports (AC-001-2)
// and lets a write error escape uncaught (AC-001-3).
function exportReport(dir, name, body) {
  fs.writeFileSync(`${dir}/${name}.md`, body);
}

module.exports = { exportReport };
