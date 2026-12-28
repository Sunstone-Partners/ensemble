---
name: docs-config-discovery
description: "Use when generating documentation needs the list of settings that change how the application behaves (feature flags, per-tenant settings and similar); produces the configuration catalogue document. Not for documenting build or deployment configuration."
---

# Configuration discovery

Find every setting that makes the application behave differently for different users, and write them down as the configuration catalogue: one document whose front matter carries a `catalogue` list. Variant sections in other documents may only depend on settings listed here.

Read the code. Do not ask the user to enumerate settings, and do not run the application.

## What counts

A setting belongs in the catalogue when its value is read at runtime and a branch in the code depends on it. Group settings by **dimension**, the kind of setting:

- `feature-flag`: a named switch, usually boolean or one of a few variations, checked through a flag client, a flags table, an environment toggle or a constants file.
- `tenant-setting`: a value stored per client, tenant, organization or account and read through a settings or configuration object for that tenant.

These two are what to look for by default. Use another dimension name (for example `license-tier` or `region`) when the project has a different kind of setting, and use the names the project already uses for them.

Leave out: connection strings, credentials, hosts, ports, timeouts, log levels and other operational configuration that does not change what a user sees or can do.

## How to look

1. Read `.ensemble/docs.yaml`. Its `settings` list holds settings the project declares itself. They always go in the catalogue.
2. Find where settings are defined: flag registries, enums or constants of flag names, settings classes or schemas, seed and migration files for settings tables, default configuration files.
3. Find where they are read. Search for the accessor the project uses and follow each call to the branch that depends on it. A definition nobody reads is not a setting; leave it out.
4. For each setting, collect the values the code distinguishes. A boolean check gives `true` and `false`. A comparison or switch gives the values compared against. An enum gives its members.
5. Record the default when the code or a default file states one.

## What to write

One entry per setting:

```yaml
catalogue:
  - dimension: tenant-setting
    key: auth-mode
    values: [password, sso]
    default: password
    description: How people sign in.
    readAt:
      - src/auth/sign-in.js
  - dimension: feature-flag
    key: bulk-export
    values: [true, false]
    readAt:
      - src/export/menu.js
  - dimension: tenant-setting
    key: retention-days
    values: []
    undetermined: Any whole number; the code compares it with a record's age.
    readAt:
      - src/records/purge.js
```

- `key` is the name the code uses, unchanged.
- `readAt` lists repository-relative paths, forward slashes, no line numbers.
- When the values cannot be told from the code (free text, a number range, values that come from another system), leave `values` empty and give the reason in `undetermined`. Never invent values.
- A setting from the `settings` list of `.ensemble/docs.yaml` gets `declared: true`, keeps every declared value, and gains `readAt` and any further values if the code shows them.
- Order entries by dimension, then key.

The document's body describes the same settings in prose for a reader: what each one changes, in a sentence or two, grouped by dimension. Its kind is `configuration` unless the project's kinds say otherwise.

## What must not appear

The catalogue names settings and their possible values. It never contains a tenant's name or identifier, which tenant has which value, or any credential, token or key value. If a default file holds real tenant data, take the setting names from it and nothing else.

## Check

Run `node "$DOCS_DOCUMENT_CLI" validate <catalogue file>`, where `DOCS_DOCUMENT_CLI` is `docs-document.js` under the plugin's `lib` directory, and fix what it reports. Then report the number of settings per dimension and list any marked undetermined.
