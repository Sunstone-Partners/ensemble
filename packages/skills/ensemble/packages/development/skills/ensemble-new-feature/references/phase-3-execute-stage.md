### Phase 3: Execute Stage

Run the eligible stage's skill in-session, then checkpoint through RUN_INDEX_CLI.

#### Step 3.1: Load and Execute the Stage's Existing Skill Body

- Dispatch ELIGIBLE_STAGE to its skill in-session, as it runs standalone: prd_create -> ensemble-create-prd, input = the run's `idea`; prd_refine -> ensemble-refine-prd, input = the PRD artifacts[] entry `prd_create` (or the latest `prd_refine`) recorded; trd_create -> ensemble-create-trd, input = the PRD artifacts[] entry `prd_refine` recorded; trd_refine -> ensemble-refine-trd, input = the TRD artifacts[] entry `trd_create` recorded; beads_plan -> ensemble-implement-trd-tasks --plan, input = the TRD artifacts[] entry `trd_refine` recorded.
- Always pass the exact `path` from the named artifacts[] entry, never a globbed or recalled path. `--plan` is load-bearing: it stops after the beads-build Scaffold phase.
- Foreman mode: when FOREMAN == true, append `--foreman` to the dispatched skill: ensemble-create-prd --foreman, ensemble-refine-prd --foreman, ensemble-create-trd --foreman, ensemble-refine-trd --foreman, ensemble-implement-trd-tasks --plan --foreman. This command does not set or reinterpret FOREMAN_* environment variables (FOREMAN_TASK_TITLE, FOREMAN_ARTIFACT_PATH, ...); each stage skill keeps its own contract. When FOREMAN is not true, no `--foreman` is added.

#### Step 3.2: Record the Stage Outcome

Checkpoint success, decline, or failure as soon as the stage returns.

- Skill completed with a real, saved output artifact (PRD/TRD file, or a scaffolded bead epic for beads_plan): call RUN_INDEX_CLI mutate once with patch [appendArtifact setStageOutcome kind success, setStage <next STAGE_ORDER entry>].
- Entering a stage records "not yet attempted": stage resolution reads `success` as "run the stage after this one", which would skip a gate. So when the advance lands on prd_approval or trd_approval (the prd_refine or trd_refine success patch), the patch ends with setStageOutcome kind approval_wait, detail "<stage> not yet attempted"; every gate approval patch below ends the same way for the next stage (as run creation already does). The refine success patch is therefore [appendArtifact, setStageOutcome kind success, setStage prd_approval (or trd_approval), setStageOutcome kind approval_wait, detail "prd_approval not yet attempted"].
- User declines the output: mutate with setStageOutcome kind decline, detail <reason>; stage does not advance; artifacts[] unchanged. Ask the user for the correction needed; do not silently retry with no new input.
- User asks for an edit/regenerate: append the new version's artifacts[] entry, but do NOT advance `stage` or set stageOutcome.kind to "success" until the user explicitly accepts it; no dependent stage runs meanwhile.
- Foreman mode: when FOREMAN == true a stage that completed with a real saved artifact is recorded as success without asking for acceptance, and the decline and edit paths never apply. A stage-skill hard HALT (readiness gate FAIL, constitution violation) is still a failure recorded by step 3.

#### Step 3.3: Handle Stage Failure

A failure pauses the run at the failed stage.

- If the stage throws or reports a failure: call RUN_INDEX_CLI mutate with setStageOutcome kind failure, detail <error message>, at the CURRENT stage (do not advance `stage`); leave artifacts[] as it was before this invocation. Print the error and stage.
- Do not advance, do not retry, do not re-dispatch any stage within this invocation -- the run ends here. A later bare invocation leaves stage/stageOutcome/revision unchanged; Entry Point Resolution step 4 defines what an explicit retry looks like.

#### Step 3.4: Explicit-Retry-Only Resume of a Failed Stage

A failed stage is re-run only after Entry Point Resolution step 4's explicit 'yes'.

- Re-execute step 1 for the parked stage (Stage Resolution pins ELIGIBLE_STAGE to it). On success only that stage's artifact/outcome changes; earlier stages' artifacts[] entries are never re-executed or re-derived by a retry. Stages after the parked one remain blocked until the retry succeeds.

#### Step 3.5: Implementation Approval Checkpoint

Human checkpoint; nothing past it runs without a recorded approval timestamp.

- Present the accepted PRD/TRD references (artifacts[] from prd_refine/trd_refine) and the bead plan (beadRefs[]) via AskUserQuestion, exactly as recorded in the run, and wait for explicit approval.
- On explicit approval: call RUN_INDEX_CLI mutate with patch [setImplementationApprovedAt now, setStage implementation] in the same call.
- On absent or declined approval: make no mutate call -- the run stays parked at implementation_approval with implementationApprovedAt null.
- Foreman mode: when FOREMAN == true, ask nothing -- the Foreman dispatch is the approval. Grant it in a single mutate call with patch [setImplementationApprovedAt now, setStage implementation, setStageOutcome kind approval_wait, detail "implementation approval granted by --foreman policy (no human present)" or, when FOREMAN_SOURCE is env, "implementation approval granted by Foreman dispatch (FOREMAN_TASK_TITLE set; no human present)"].

#### Step 3.5a: PRD Approval Checkpoint

Human gate after PRD refinement; TRD creation does not start without a recorded prdApprovedAt.

- Present the PRD under review via AskUserQuestion: its path, document id and version from the latest `prd_refine` artifacts[] entry, exactly as recorded in the run. Offer three choices: approve, request changes, abandon.
- Approve: call RUN_INDEX_CLI mutate with patch [setPrdApprovedAt now, setStage trd_create, setStageOutcome kind approval_wait, detail "trd_create not yet attempted"] in one call. The approval applies to this document version only; an earlier approval never satisfies the TRD gate.
- Request changes: require a non-empty reason first; an empty reason writes nothing and the run stays at the gate. Then call mutate with patch [setPrdApprovedAt null, setStage prd_refine, setStageOutcome kind approval_wait, detail "changes requested: <reason>"]. The reason is the input of the re-run PRD refinement (ensemble-refine-prd); earlier artifacts[] are untouched. When refinement completes the run reaches this gate again.
- Abandon: call RUN_INDEX_CLI abandon with a reason naming the stage, "abandoned at prd_approval"; the store releases the single-active-run lock and the run stays readable through `--status`.
- No decision (bare resume, or the question is not answered): make no mutate call; the run stays at prd_approval and presents this same gate again.
- Foreman mode: when FOREMAN == true, ask nothing. Grant in a single mutate call with patch [setPrdApprovedAt now, setStage trd_create, setStageOutcome kind approval_wait, detail "PRD approval granted by --foreman policy (no human present); trd_create not yet attempted" or, when FOREMAN_SOURCE is env, "PRD approval granted by Foreman dispatch (FOREMAN_TASK_TITLE set; no human present); trd_create not yet attempted"]. Refinement has already run; the gate never stands in for it.
- When FOREMAN is not true the gate never grants itself: `CI` and `ENSEMBLE_NON_INTERACTIVE` do not imply Foreman.

#### Step 3.5b: TRD Approval Checkpoint

Human gate after TRD refinement; bead planning does not start without a recorded trdApprovedAt.

- Present the TRD under review via AskUserQuestion: its path, document id and version from the latest `trd_refine` artifacts[] entry, alongside the approved PRD it derives from (the latest `prd_refine` entry). Offer three choices: approve, request changes, abandon.
- Approve: call RUN_INDEX_CLI mutate with patch [setTrdApprovedAt now, setStage beads_plan, setStageOutcome kind approval_wait, detail "beads_plan not yet attempted"] in one call. The approval is separate from prdApprovedAt.
- Request changes: require a non-empty reason first; an empty reason writes nothing and the run stays at the gate. Then call mutate with patch [setTrdApprovedAt null, setStage trd_refine, setStageOutcome kind approval_wait, detail "changes requested: <reason>"]. The reason is the input of the re-run TRD refinement (ensemble-refine-trd); the approved PRD and earlier stages are not re-executed and their artifacts[] are untouched.
- Abandon: call RUN_INDEX_CLI abandon with a reason naming the stage, "abandoned at trd_approval".
- No decision (bare resume): make no mutate call; the run stays at trd_approval and presents this same gate again.
- Foreman mode: when FOREMAN == true, ask nothing. Grant in a single mutate call with patch [setTrdApprovedAt now, setStage beads_plan, setStageOutcome kind approval_wait, detail "TRD approval granted by --foreman policy (no human present); beads_plan not yet attempted" or, when FOREMAN_SOURCE is env, "TRD approval granted by Foreman dispatch (FOREMAN_TASK_TITLE set; no human present); beads_plan not yet attempted"].
- When FOREMAN is not true the gate never grants itself.

#### Step 3.6: PR Approval Checkpoint

Optional; requires an approval distinct from implementation_approval's.

- Enter only if the user opts in after implementation completes. Declining makes no PrProvider call at all.
- On opt-in: construct a GhCliPrProvider and call isAvailable(). If false: create no PR, mutate with patch [setStageOutcome detail "no PR provider available", setStage done].
- If isAvailable() === true: present the target repo/branch/title/body (repo/branch from the run's recorded references, title/body proposed from the accepted PRD/TRD) via AskUserQuestion and require a separate, immediate explicit approval before createPullRequest().
- On absent/declined approval: create no PR and advance stage to "done".
- On explicit approval: call RUN_INDEX_CLI mutate with patch [setPrApprovedAt now, setStage pr_create] immediately before the create call -- never in the same mutate call as setImplementationApprovedAt.
- Foreman mode: when FOREMAN == true, do not ask for the opt-in or present repo/branch/title/body (no question, no prompt) -- treat the opt-in as yes. Call RUN_INDEX_CLI mutate with patch [setPrApprovedAt now, setStage pr_create, setStageOutcome detail "PR approval granted by --foreman policy (no human present)" or, when FOREMAN_SOURCE is env, "PR approval granted by Foreman dispatch (FOREMAN_TASK_TITLE set; no human present)"] -- never in the same mutate call as setImplementationApprovedAt.
- Foreman mode: when FOREMAN == true and isAvailable() is false, the rule above applies unchanged: no PR, detail "no PR provider available", stage "done".

#### Step 3.7: Execute Stage: PR Creation

Only reached when prApprovedAt is already set by the PR Approval Checkpoint.

- Before createPullRequest(), read the current prApprovedAt from RUN_INDEX_CLI load; a null prApprovedAt denies the call, whatever conversational text claims.
- Call GhCliPrProvider.createPullRequest() with the exact repo/branch/title/body approved at the checkpoint.
- On success: mutate with patch [appendBeadRef `pr:<url>` (the returned { url }, prefixed; beadRefs[] also holds plain bead IDs, so the "pr:" prefix tells a PR reference apart), setStage done, setStageOutcome kind success].
- On failure (createPullRequest() throws): mutate with setStageOutcome kind failure, detail <error message>, at pr_create -- do not advance stage or fabricate a PR URL; steps 3/4 apply.
