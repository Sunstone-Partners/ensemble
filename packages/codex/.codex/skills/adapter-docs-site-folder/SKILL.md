---
name: adapter-docs-site-folder
description: 'Folder `docs-site` toolchain adapter. Loaded by the toolchain resolver, not invoked directly by name. Shipped default docs-site adapter: writes generated documents as Markdown files in the project.'
---

# Folder Docs Site Adapter

This is a `docs-site`-only toolchain adapter (`adapter: folder`), the shipped default for the
`docs-site` category (`packages/development/toolchain/toolchain.default.yaml`), selectable
explicitly by setting `docs-site: folder` in `toolchain.yaml`. A skill directory, not a command:
the toolchain resolver loads `adapter.yaml` and runs its capabilities through the shared runner.

The target is a folder in the project. No external tool and no credential is needed
(`env: []`); `docs-folder.js` in this directory does the work with Node built-ins only.

## Vocabulary

- `docs-site.list`: report the documents recorded in the folder's index, each with its `key`,
  `kind`, `contentHash`, `updatedAt` and `path`
- `docs-site.upsert`: write one document file to `<folder>/<kind>/<key>.md` and record its
  `contentHash`; `action` is `created`, `updated` or `unchanged`
- `docs-site.remove`: delete one document's file and its index entry

## Where documents go

The folder is `docs/generated`. A project changes it with a top-level `folder:` value in
`.ensemble/docs.yaml`. The value must be a relative path inside the project.

`<folder>/.docs-index.json` records each key's kind, path, `contentHash` and the SHA-256 of the
bytes written. Commit it with the documents.

## Known limits

- **The content hash is the caller's.** It is stored and returned as given and never computed
  here. When a document's file no longer has the bytes that were written, `list` returns an
  empty `contentHash` for it, so a hand-edited document is published again on the next run.
- **A file added to the folder by hand is not listed.** Only documents in the index are.
- **`project` is ignored.** A folder holds one project's documents.
- **`key` and `kind` are restricted** to lowercase letters, digits and hyphens. Anything else,
  including a path separator or `..`, is refused before a file is touched.
- **`describe`, `get`, `validate` and `publish` are not implemented.** All four are optional in
  the contract.
