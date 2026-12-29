# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [4.0.0] - 2025-12-09

### Added

- 7.2.2: the create-prd and refine-prd output phases locate `interaction-cli.js` through tool-path-resolution and print "Open questions not announced: interaction-cli unavailable" when it does not resolve (for example a standalone ensemble-product install), instead of skipping silently.
- Initial release extracted from ensemble v3.x monolith
- Plugin structure created for modular installation

## [Unreleased]

### Changed

- 7.2.1: `create-prd --from-meeting` extraction changed in 7.2.0 and the 7.2.0 entry below said it was unchanged. It now also searches the summary for scope and non-goals, failure cases and open risks, and marks each `[NEEDS CLARIFICATION]` when the summary is silent: a risk the summary never surfaced is a gap, not a pass. `from-meeting-fold.test.js` now fails if any of the three is dropped from the search rule or the gap rule.
- 7.2.1: the interview step now names the ask tool that exists in each runtime (`AskUserQuestion` in Claude Code, `ask` in Pi and OMP); it named `ask_user` for Pi, a tool no Pi runtime ships.

### Added

- 7.2.0: `create-prd` opens its interview with a self-contained grill-me session: one question at a time, each with a recommended answer, repository facts read instead of asked, and no drafting until problem, users, scope and non-goals, success measures, constraints, failure cases and open risks are answered or deferred (deferred and early-ended areas become `[NEEDS CLARIFICATION]` markers). It folds the old Problem Space questions, uses the runtime ask tool with a stated plain-text fallback, leaves `--foreman` non-interactive and unchanged, and keeps `--from-meeting` non-interactive (its extraction also changed: see 7.2.1).

### Fixed

- Emit anchored literal Reqnroll expressions so slash alternatives, parentheses and other punctuation match the generated Gherkin.
- Upgrade existing generated attributes without overwriting filled bodies; add `migrate-bindings --steps-dir` for renamed, split and nested binding files.
- Keep logical binding drift identities stable and ignore attribute-shaped text inside comments, strings and collection expressions.


## [5.6.0] - 2026-06-20

### Added

- Use micro UUID document IDs for generated PRD artifact filenames instead of sequence numbers.

- Plugin extraction and population (in progress)
