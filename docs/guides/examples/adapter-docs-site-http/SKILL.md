---
name: adapter-docs-site-http
description: "Worked example. A docs-site adapter that publishes generated documents to a documentation site over HTTP."
---

# Documentation site over HTTP (worked example)

Publishes each generated document to a site's HTTP API. The runner cannot make an HTTP request itself, so `docs-api.js` does it and prints JSON for the manifest to map.

Set `DOCS_API_URL` to the API's base address and `DOCS_API_TOKEN` to a token allowed to write pages.

## Vocabulary

- **docs-site.list**: asks the site for the pages of one project and returns each page's key and the content hash stored with it.
- **docs-site.upsert**: creates or replaces one page from a document file, and stores the content hash beside it.
