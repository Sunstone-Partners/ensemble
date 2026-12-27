# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [4.0.0] - 2025-12-09

### Added

- Initial release extracted from ensemble v3.x monolith
- Plugin structure created for modular installation

## [Unreleased]

### Added

- 7.2.0: `create-prd` opens its interview with a self-contained grill-me session: one question at a time, each with a recommended answer, repository facts read instead of asked, and no drafting until problem, users, scope and non-goals, success measures, constraints, failure cases and open risks are answered or deferred (deferred and early-ended areas become `[NEEDS CLARIFICATION]` markers). It folds the old Problem Space questions, uses the runtime ask tool with a stated plain-text fallback, and leaves `--foreman` and `--from-meeting` non-interactive and unchanged.

### Fixed

- Emit anchored literal Reqnroll expressions so slash alternatives, parentheses and other punctuation match the generated Gherkin.
- Upgrade existing generated attributes without overwriting filled bodies; add `migrate-bindings --steps-dir` for renamed, split and nested binding files.
- Keep logical binding drift identities stable and ignore attribute-shaped text inside comments, strings and collection expressions.


## [5.6.0] - 2026-06-20

### Added

- Use micro UUID document IDs for generated PRD artifact filenames instead of sequence numbers.

- Plugin extraction and population (in progress)
