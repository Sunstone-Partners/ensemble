#!/usr/bin/env node
'use strict';
// PostToolUse(Edit|Write|MultiEdit): run the accepted checks for the edited file (TRD-013).
// Registered by ensemble-development and ensemble-full; the dedupe keeps one report per edit
// when both are installed. Fails open: an internal error never blocks an edit.
try {
  require('../lib/post-edit').main({ dedupe: true });
} catch {
  process.exit(0);
}
