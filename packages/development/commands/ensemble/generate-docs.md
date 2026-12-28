---
name: "ensemble:generate-docs"
description: "Generate technical and user documentation from the code, including how behavior differs by configuration, and publish it through the docs-site toolchain category"
version: "1.0.0"
category: "implementation"
last-updated: "2026-12-26"
allowed-tools: "Read"
capabilities-required: "docs-site.list, docs-site.upsert"
capabilities-optional: "docs-site.describe, docs-site.validate, docs-site.remove, docs-site.publish"
argument-hint: "[--dry-run] [--audience <name>] [<path or subject to limit the run to>] (a narrowed run removes nothing)"
model: "sonnet"
---
<!-- DO NOT EDIT - Generated from generate-docs.yaml -->
<!-- To modify this file, edit the YAML source and run: npm run generate -->

Read the file ${CLAUDE_PLUGIN_ROOT}/skills/ensemble-generate-docs/SKILL.md and follow its instructions exactly; resolve any relative paths in it against ${CLAUDE_PLUGIN_ROOT}/skills/ensemble-generate-docs/. Wherever that file refers to its ARGUMENTS, use this value: $ARGUMENTS
