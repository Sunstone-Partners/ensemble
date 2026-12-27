# Phase 1: Structured Elicitation

**1. Scale Detection**
   Determine project complexity to calibrate PRD depth

- HALT CHECK (run first, before anything else in this command): IF $ARGUMENTS contains BOTH --from-meeting and --foreman, HALT immediately and print: 'ERROR: --from-meeting takes the PRD subject from the meeting summary in $ARGUMENTS, while --foreman takes it from FOREMAN_TASK_TITLE / FOREMAN_TASK_DESCRIPTION; the two cannot be combined. Drop one of the two flags.' Do not read the meeting summary, do not read FOREMAN_TASK_TITLE, and do not write any file.
- IF --from-meeting flag is set: skip this step and every other step in this phase -- there is no one to interview. Scale depth is inferred from the meeting summary, and the Grill-Me Session and Creative Elicitation questions are answered from it (or marked [NEEDS CLARIFICATION: ...]), in the Meeting Summary Intake phase.
- IF --foreman flag is set: the PRD subject is FOREMAN_TASK_TITLE and its requirements input is FOREMAN_TASK_DESCRIPTION. Read both before anything else, print the title you read, and use them everywhere these steps say 'the product description provided as arguments'. If FOREMAN_TASK_TITLE is unset or empty AND no product description was passed as arguments, STOP here -- write no PRD and report that the subject was never delivered. Never substitute a subject inferred from the repository, git history, or docs/PRD/ contents.
- IF --foreman flag is set: skip asking, default depth level to STANDARD, announce that STANDARD was auto-selected (not asked) because foreman mode is active, and proceed to the next step.
- Read any product description passed as arguments first. Then ask, as the first grill-me question (one question, a recommended answer, via the runtime ask tool, per the Grill-Me Session protocol): 'Is this a solo/side project, small team (2-5), or enterprise/multi-team effort?'
- Set depth level: LIGHT (solo -- 5-10 requirements, minimal ceremony), STANDARD (small team -- 10-25 requirements, full ACs), DEEP (enterprise -- 25+ requirements, risk analysis, compliance section)
- Announce the chosen depth level so the user can override it

**2. Grill-Me Session**
   Grill the user until the PRD has the detail it needs. This step is self-contained: no grilling skill needed.

- IF --from-meeting flag is set: skip this step entirely -- ask nothing. The Meeting Summary Intake phase maps the summary onto every area below, marking gaps [NEEDS CLARIFICATION: ...].
- IF --foreman flag is set: do not ask these questions. Resolve each area below with a default from the product description, noting the assumption, or mark it inline [NEEDS CLARIFICATION: <question>]. Do not block.
- INTERVIEW PROTOCOL: ask ONE question at a time, never batched. Give every question a recommended answer with a one-line reason ('Recommended: X, because Y'). Skip what the product description answers.
- If a fact can be found in the repository (existing behavior, stack, platforms, prior PRDs), read it from the repository instead of asking, and state what you found. Ask only for intent and decisions.
- Ask through the runtime's ask tool (AskUserQuestion in Claude Code, ask in Pi and OMP). With no ask tool, say so and ask each question as plain text; never silently skip the interview.
- Follow each open branch: resolve new questions and contradictions before moving on.
- 'Enough detail' means each is answered or explicitly deferred by the user: (Q1) the problem and who feels the pain; (Q2) primary users, by role; scope and non-goals; (Q3) success measures; (Q4) constraints -- budget, timeline, regulatory, platforms; failure cases -- data loss, abuse, scale, accessibility, offline; open risks; (Q5) existing solutions tried and why they fell short.
- The session does not draft anything until every area is answered or the user explicitly defers it. Each deferred area becomes an inline [NEEDS CLARIFICATION: <the open question>] marker.
- The user can end the session early at any time ('that's enough', 'skip the rest'). Mark every unanswered area the same way.
- Close with a short summary and the deferred areas; ask the user to confirm. Never ask twice.

**3. Creative Elicitation**
   Surface hidden and edge-case requirements, one question at a time

- IF --from-meeting flag is set: skip this step entirely -- ask no SCAMPER, failure-scenario or scope-boundary question. The Meeting Summary Intake phase captures an edge case, risk or alternative only if the summary surfaces one, and Approvals and Decision Ownership / Entry and Exit Criteria are derived from the summary in Requirements Definition.
- IF --foreman flag is set: do not ask any SCAMPER or failure-scenario questions. Reason through the same angles internally, resolving each with a default and noting the assumption, or marking unresolvable items inline as [NEEDS CLARIFICATION: <question>]. Do not block.
- INTERVIEW PROTOCOL: ONE question at a time, each with a recommended answer, via the ask tool; skip anything already settled in the Grill-Me Session.
- Choose the 2-3 most relevant SCAMPER angles:
- - Substitute angle: 'What if [key component] were replaced or unavailable? What would break?'
- - Combine angle: 'What adjacent problem could this solve at the same time?'
- - Adapt angle: 'What existing product does this most resemble, and where must yours differ?'
- - Eliminate angle: 'What is the simplest version that still solves the core problem?'
- After SCAMPER, ask one not-yet-covered failure scenario at a time: 'What happens if [scenario]?'
- Record each insight as a requirement or risk flag
- Close with these scope-boundary questions unless the Grill-Me Session settled them, recording each as an explicit PRD section:
- - 'Who signs off that this is the right thing to build, and what are their acceptance criteria?' -- becomes *Approvals and Decision Ownership* (approver/role and their criteria).
- - 'What has to be true before we start, and what has to be true before we can call this done?' -- becomes *Entry and Exit Criteria* (assumed preconditions, observable end conditions).
- LIGHT depth: 2 SCAMPER + 2 failure scenario questions; DEEP depth: all 4 SCAMPER angles + 5+ failure scenario questions
