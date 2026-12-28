# Document format

One document is one Markdown file: YAML front matter, then the body. The file is the same whatever target it is published to.

## Front matter

```yaml
---
schemaVersion: "1.0"
key: sign-in
kind: user-guide
audience: [end-user]
title: Sign in
summary: How to sign in, with a password or a company account.
sources:
  paths:
    - src/auth/sign-in.js
  commit: 4f2a9c1
variants:
  - id: sso-only
    when:
      - dimension: tenant-setting
        key: auth-mode
        values: [sso]
---
```

| Field | Required | Rule |
|---|---|---|
| `schemaVersion` | yes | The quoted string `"1.0"`. |
| `key` | yes | Lowercase letters, digits and hyphens. Identifies the document; the file is `<key>.md`. |
| `kind` | yes | One of the project's kinds. |
| `audience` | yes | A list of one or more of the project's audiences. |
| `title` | yes | Plain text. |
| `project`, `summary` | no | Plain text. |
| `status` | no | `draft`, `published` or `deprecated`. |
| `sources` | no | `paths`: repository-relative paths the document was written from. `commit`: the commit they were read at. |
| `variants` | no | See below. |

Defaults when `.ensemble/docs.yaml` does not set them:

- kinds: `reference`, `architecture`, `feature`, `how-to`, `user-guide`, `configuration`
- audiences: `developer`, `architect`, `operator`, `end-user`
- withheld: `reference` and `architecture` are not written for `end-user`

## Variant sections

Text that applies only under certain settings goes between two marker lines, and the condition is declared in front matter under the same id:

```markdown
## Signing in

Enter your email address.

<!-- variant:sso-only -->
You are sent to your company's sign-in page. There is no password to enter here.
<!-- /variant:sso-only -->
```

- Each marker is alone on its line, starts at the first column, and is not inside a code block, list or quote.
- An id is lowercase letters, digits and hyphens. One id may mark several sections. Sections do not nest.
- Every id used in the body is declared in `variants`, and every declared id is used.
- `when` lists one or more conditions, all of which must hold. Each names a `dimension`, a `key` and the `values` it applies to, and the setting must be in the configuration catalogue.
- Text outside any variant section applies always. Write it so the document reads correctly with every variant section removed.

## Writing

- State what the code does. Do not describe intentions, plans or history.
- Never include a credential, a token, a tenant's name or identifier, or which tenant has which setting.
- Write for the audience: an end-user document describes what the person sees and does, with no file paths or internal names.
