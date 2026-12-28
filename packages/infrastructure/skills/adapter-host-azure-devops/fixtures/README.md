# Fixtures: two synthetic, one captured

Two fixtures in this directory are synthetic: they were not captured from a live Azure DevOps /
`az` CLI run. No `az` binary is installed in this environment (TRD-2026-8d825f54 TRD-040), the
one they were written in. Both are labeled synthetic in their own content/header and here, per
TRD-040's own Implementation AC 4. The third was captured later from the real CLI.

- `az-repos-pr-update-help.captured.txt`: the unedited output of `az repos pr update --help`
  (Azure CLI 2.73.0, `azure-devops` extension 1.0.11, captured 2026-12-28; trailing spaces
  removed). It is here because the synthetic reconstruction below left out `--squash`, and the
  manifest was written from it: `method=squash` completed with a merge commit (issue #776). The
  flags `host.change-request-merge` passes are checked against this file.

- `az-repos-pr-help.txt`: a synthetic reconstruction of `az repos pr --help` plus each of its
  subcommands' own `--help` output (`create`, `show`, `list`, `update`, `set-vote`,
  `work-item add`), `az account show --help`, `az devops configure --help`, `az extension show
  --help` and `az --version`, built from this adapter's author's own independently-verifiable
  knowledge of the real, publicly documented Azure CLI `repos` extension command surface,
  extended to cover every `allowlist[].sub` entry. Used to cross-check every allowlist entry
  names a subcommand that exists in this recorded text (TRD-040 Implementation AC 4).

- `az-repos-pr-show.sample.json`: a synthetic but realistic Azure DevOps REST API pull-request
  object (the shape `az repos pr show --id <id> --output json` returns BEFORE this adapter's
  own `--query` flattening is applied), with `status: "active"` and `refs/heads/`-prefixed
  `sourceRefName`/`targetRefName` -- used to hand-verify that this adapter's declared
  `host.change-request-view` `run`/`parse` pipeline maps `status: "active"` to `state: "open"`
  and that the mapped result validates against
  `packages/development/toolchain/schemas/normalized/change-request.json` (TRD-040
  Implementation AC 2; see this bead's report for the exact command and output). Field names
  (`pullRequestId`, `status`, `sourceRefName`, `targetRefName`, `url`, `reviewers[].vote`)
  match the real, publicly documented Azure DevOps REST API pull-request schema.
  `repository.webUrl` is the one field added from a live observation: `az repos pr show`
  returns it, and `host.change-request-view` builds the pull request's web address from it
  (issue #779).
