# Ensemble

Terms used in Ensemble's requirements and design documents.

## Language

**Rule**:
One coding convention recorded in a standards index.
_Avoid_: standard (for a single entry)

**Learned rule**:
A rule that a user approved from something that happened in a session. It is stored in a standards index like any other rule.
_Avoid_: learned skill, memory

**Repeat**:
A later occurrence, seen by a user or a review, of the problem a learned rule was written to prevent. A learned rule's use count is its number of repeats.
_Avoid_: application, match

**Evidence count**:
The number of separate events in a session that support a proposed lesson. It is shown to the user and saved with the rule; it never ranks injection, which uses the use count.
_Avoid_: confidence score, weight

**Pending lesson**:
A proposed lesson the user explicitly deferred. It is kept outside the repository and the standards index, is never injected, and is removed if not approved within N days.
_Avoid_: draft rule, saved lesson

**Handoff record**:
The saved state of one session on a worktree and branch, restored into a later or compacted session.
_Avoid_: hand-off report (the report a worker gives when it finishes a task)
