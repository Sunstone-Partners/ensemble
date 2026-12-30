# `rig scope --help` fixtures

One file per command the OpenRig tracker adapter (`skills/adapter-tracker-openrig`) runs, holding the text of
`rig scope <tier> <verb> --help`, captured from rig 0.8.5 (`VERSION.txt`). `tests/openrig-adapter.test.js` parses every
`rig` argv the adapter builds against these files (the command exists, every flag is listed, a flag that needs a value
has one, the operand count matches) and, where `rig` is installed, against the live help too.

To refresh or extend: run `rig scope <tier> <verb> --help > <tier>-<verb>.txt` (and `rig scope --help > scope.txt`,
`rig scope <tier> --help > <tier>.txt`) with the rig you want to support, update `VERSION.txt`, and run the adapter tests.

## Audit: where the adapter and the CLI differ (against rig 0.8.5, probed on a scratch workspace)

Every command and flag the adapter builds today is in the help above. The help text does not mark required options
(`slice close` needs `--reason`, `slice progress` needs `--add`, `slice set` needs one of its two flags) or enum values;
the test pins the first three for the argv the adapter builds, and does not check enum values. Differences, and what the
adapter does about each:

| Adapter assumption | What the CLI does | Handled by |
| --- | --- | --- |
| `slice ls` is run with `--state all` | the default `active` state lists blocked slices and hides closed ones | the adapter classifies the authored `status:` word itself |
| only the authored `status:` is read | `slice ls --with-queue` adds a queue-derived state (blocked, in-progress, pending, idle) | not read; documented here only |
| `dep-add`/`dep-remove` rewrite the edge list | `slice set --execution-depends-on <dot-id...>` replaces the whole list | read, change, write back; no lock, so two seats editing one slice's edges at once can lose one |
| removing the last edge | the option is variadic: with no ids it takes the next argument (`--json`) as an id and fails | `--clear-execution-depends-on` is used for an empty list; a test pins it |
| a dependency id passed on | rig refuses an id that is not a sibling dot-ID ("Nothing was written") | an id that starts with a dash or holds whitespace is refused before rig is called |
| `comment` writes one row | `slice progress --add` writes its text raw: a newline then `## ` starts a section and hides later comments | line breaks become spaces |
| a title, intent or comment that begins with `--` | accepted as the option's value | not rewritten |
| `create` then writes `tracker.json` | `slice create` has already made the slice | if the second step fails the slice exists and no id is returned |
