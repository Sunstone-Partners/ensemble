#!/usr/bin/env node
'use strict';
// PreToolUse: the `trust-self-accept` rule only (REQ-008), so a development-only install cannot let
// an agent accept a command or write the trust store. The other guard rules live in ensemble-guards.
// When guards or full are installed too, the dedupe prints one message; both still block.
try {
  const fs = require('fs');
  let input = null;
  try { input = JSON.parse(fs.readFileSync(0, 'utf8')); } catch { /* no payload */ }
  const hit = require('../lib/self-accept').checkSelfAccept(input && input.tool_name, input && input.tool_input);
  if (hit) {
    let first = true;
    try { first = require('../lib/dedupe').claim(input); } catch { /* evaluate normally */ }
    if (first) process.stderr.write(hit.message + '\n');
    process.exit(2);
  }
} catch { /* an internal error is not a verdict: fail open */ }
process.exit(0);
