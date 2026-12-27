# Phase 1: Structured Elicitation

**1. Scale Detection**
   Determine project complexity to calibrate PRD depth

- HALT CHECK (run first, before anything else in this command): IF $ARGUMENTS contains BOTH --from-meeting and --foreman, HALT immediately and print: 'ERROR: --from-meeting takes the PRD subject from the meeting summary in $ARGUMENTS, while --foreman takes it from FOREMAN_TASK_TITLE / FOREMAN_TASK_DESCRIPTION; the two cannot be combined. Drop one of the two flags.' Do not read the meeting summary, do not read FOREMAN_TASK_TITLE, and do not write any file.
- IF --from-meeting flag is set: skip this step and every other step in this phase -- there is no one to interview. Scale depth is inferred from the meeting summary, and the Grill-Me Session and Creative Elicitation questions are answered from it (or marked [NEEDS CLARIFICATION: ...]), in the Meeting Summary Intake phase.
- IF --foreman flag is set: the PRD subject is FOREMAN_TASK_TITLE and its requirements input is FOREMAN_TASK_DESCRIPTION. Read both before anything else, print the title you read, and use them everywhere these steps say 'the product description provided as arguments'. If FOREMAN_TASK_TITLE is unset or empty AND no product description was passed as arguments, STOP here -- write no PRD and report that the subject was never delivered. Never substitute a subject inferred from the repository, git history, or docs/PRD/ contents.
- IF --foreman flag is set: skip asking, default depth level to STANDARD, and announce that STANDARD was auto-selected (not asked) because foreman mode is active -- then proceed directly to the next step.
- Ask the user (with a recommended answer, per the Grill-Me Session protocol): 'Is this a solo/side project, small team (2-5), or enterprise/multi-team effort?'
- If user provided a product description as arguments, read it first, then ask -- don't make them repeat themselves
- Set depth level: LIGHT (solo -- 5-10 requirements, minimal ceremony), STANDARD (small team -- 10-25 requirements, full ACs), DEEP (enterprise -- 25+ requirements, risk analysis, compliance section)
- Announce the chosen depth level so the user can override if needed

**2. Grill-Me Session**
   Open the interview by grilling the user until the PRD has the detail it needs. This step is self-contained: it needs no grilling skill installed.

- IF --from-meeting flag is set: skip this step entirely -- do not ask any of these questions. The Meeting Summary Intake phase maps the summary onto the five Grill-Me questions (Q1-Q5) and marks each unanswered one [NEEDS CLARIFICATION: ...].
- IF --foreman flag is set: do not ask any of these questions. Resolve each area below with the most reasonable default from the product description and note the assumption in the PRD, or mark it inline [NEEDS CLARIFICATION: <question>] if genuinely unresolvable. Do not block.
- INTERVIEW PROTOCOL: ask ONE question at a time, never batched, and wait for the full answer. Give every question a recommended answer with a one-line reason ('Recommended: X, because Y'), so the user can accept it in a word. Read any product description passed as arguments first and never ask what it answers.
- If a fact can be found in the repository (existing behavior, stack, platforms, prior PRDs in docs/PRD/, written conventions), read it from the repository instead of asking, and state what you found. Ask only for intent, priorities, users, success measures and decisions.
- Ask through the runtime's ask tool (AskUserQuestion in Claude Code, ask_user in Pi), recommended answer first. With no ask tool, say so and ask each question as plain text, one at a time; never silently skip the interview and never answer your own questions.
- Follow each open branch: resolve any new question or contradiction an answer raises before moving on.
- 'Enough detail' means each area is answered or explicitly deferred by the user: (Q1) problem and who feels the pain today; (Q2) primary users, by role; scope and non-goals; (Q3) success measures, ideally with metrics; (Q4) constraints -- budget, timeline, regulatory obligations, platforms; failure cases -- data loss, abuse, scale, accessibility, offline; open risks; (Q5) existing solutions tried and why they were not enough.
- These areas absorb the old Problem Space and Creative Elicitation failure/scope questions: never ask twice.
- The session does not draft anything -- no requirements, no PRD text -- until every area is answered or the user explicitly defers it. Each deferred area becomes an inline [NEEDS CLARIFICATION: <the open question>] marker; never invent an answer.
- The user can end the session early at any time ('that's enough', 'skip the rest'). Treat every unanswered area as deferred and mark it the same way.
- Close with a 3-4 sentence summary and the deferred areas; ask the user to confirm.

**3. Creative Elicitation**
   Surface hidden and edge-case requirements, one question at a time

- IF --from-meeting flag is set: skip this step entirely -- do not ask any SCAMPER, failure-scenario or scope-boundary question. The Meeting Summary Intake phase captures an edge case, risk or alternative only if the summary surfaces one, and Approvals and Decision Ownership / Entry and Exit Criteria are derived from the summary in Requirements Definition.
- IF --foreman flag is set: do not ask any SCAMPER or failure-scenario questions. Reason through the same angles internally, resolving each with a default and noting the assumption, or marking unresolvable items inline as [NEEDS CLARIFICATION: <question>]. Do not block.
- INTERVIEW PROTOCOL: Ask ONE question at a time, each with a recommended answer, via the ask tool as in the Grill-Me Session. Skip any angle or scenario already settled in the Grill-Me Session.
- Choose 2-3 SCAMPER angles most relevant to this product and ask them sequentially:
- - Substitute angle: 'What if [key component] were replaced or unavailable? What would break?'
- - Combine angle: 'What adjacent problem could this solve at the same time?'
- - Adapt angle: 'What existing product does this most resemble, and where must yours differ?'
- - Eliminate angle: 'What is the simplest version that still solves the core problem?'
- After SCAMPER, ask one failure scenario at a time not already covered by the Grill-Me failure cases: 'What happens if [scenario]?'
- Record every insight -- these become requirements or risk flags
- Close the interview with the scope-boundary questions not already settled in the Grill-Me Session, and record both answers as explicit PRD sections:
- - 'Who signs off that this is the right thing to build, and what are their acceptance criteria?' -- becomes *Approvals and Decision Ownership*, naming the approver/role and the criteria they will judge against.
- - 'What has to be true before we start, and what has to be true before we can call this done?' -- becomes *Entry and Exit Criteria*: preconditions the work assumes, and the observable conditions that end it.
- For LIGHT depth: 2 SCAMPER questions + 2 failure scenario questions
- For DEEP depth: all 4 SCAMPER angles + 5+ failure scenario questions
