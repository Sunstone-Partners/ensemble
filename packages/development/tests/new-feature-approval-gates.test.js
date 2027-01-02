'use strict';

/**
 * Skill behavior for the PRD and TRD approval gates (TRD-2027-75b40e71, TRD-003-TEST). The gates
 * are prose in the skill's phase files, so these tests read the prose and pin what it tells the
 * model to do: which stage follows refinement, what the operator is shown, and which run-index
 * patch each decision writes.
 */

const { readNewFeature } = require('./helpers/new-feature-skill');

const feature = readNewFeature();
const steps = feature.workflow.phases.flatMap((p) => p.steps);
const step = (title) => {
  const found = steps.find((s) => s.title === title);
  if (!found) throw new Error(`no step titled ${title}`);
  return found.actions.join('\n');
};
const bullet = (text, prefix) => {
  const line = text.split('\n').find((l) => l.startsWith(prefix));
  if (!line) throw new Error(`no bullet starting ${prefix}`);
  return line;
};

const loadStep = step('Load Current Checkpoint');
const dispatchStep = step('Dispatch to the Eligible Stage');
const recordStep = step('Record the Stage Outcome');
const prdGate = step('PRD Approval Checkpoint');
const trdGate = step('TRD Approval Checkpoint');
const implGate = step('Implementation Approval Checkpoint');

describe('gates follow refinement (REQ-001, REQ-002)', () => {
  test('a successful refine advances to the gate with approval_wait, never straight to the next create stage', () => {
    expect(bullet(recordStep, 'Entering a stage')).toMatch(
      /every advance patch.*ends with setStageOutcome kind approval_wait, detail "<stage> not yet attempted"/
    );
    expect(bullet(recordStep, 'Entering a stage')).toMatch(/\[appendArtifact, setStageOutcome kind success, setStage prd_approval, setStageOutcome kind approval_wait/);
  });

  test('dispatch sends each gate to its checkpoint and never skips to the stage after it', () => {
    expect(dispatchStep).toMatch(/prd_refine -> Execute Stage: PRD Refinement; prd_approval -> PRD Approval Checkpoint; trd_create ->/);
    expect(dispatchStep).toMatch(/trd_refine -> Execute Stage: TRD Refinement; trd_approval -> TRD Approval Checkpoint; beads_plan ->/);
  });

  test('a gate is eligible only after its refine stage: the successor rule and the parked-outcome rule', () => {
    expect(loadStep).toMatch(/kind === "success": ELIGIBLE_STAGE is the next entry in STAGE_ORDER/);
    expect(loadStep).toMatch(/"approval_wait", "decline", or "failure"\): ELIGIBLE_STAGE is ACTIVE_RUN\.stage itself/);
    const { STAGE_ORDER } = require('../lib/run-index/new-feature/types');
    expect(STAGE_ORDER.indexOf('prd_approval')).toBe(STAGE_ORDER.indexOf('prd_refine') + 1);
    expect(STAGE_ORDER.indexOf('trd_approval')).toBe(STAGE_ORDER.indexOf('trd_refine') + 1);
    // trd_approval follows trd_create, which only the PRD gate's approve patch can reach.
    expect(prdGate).toMatch(/Approve: .*setPrdApprovedAt now, setStage trd_create/);
  });

  test('each gate presents the document path, id and version; the TRD gate shows the approved PRD beside it', () => {
    expect(bullet(prdGate, 'Present')).toMatch(/path, document id and version from the latest `prd_refine`/);
    expect(bullet(trdGate, 'Present')).toMatch(/path, document id and version from the latest `trd_refine`.*alongside the approved PRD/);
    for (const gate of [prdGate, trdGate]) expect(bullet(gate, 'Present')).toMatch(/approve, request changes, abandon/);
  });
});

describe('approve, no decision and per-gate approvals (REQ-004)', () => {
  test('approve sets the approval, the next stage and approval_wait in one mutate call', () => {
    expect(bullet(prdGate, 'Approve')).toMatch(
      /\[setPrdApprovedAt now, setStage trd_create, setStageOutcome kind approval_wait, detail "trd_create not yet attempted"\] in one call/
    );
    expect(bullet(trdGate, 'Approve')).toMatch(
      /\[setTrdApprovedAt now, setStage beads_plan, setStageOutcome kind approval_wait, detail "beads_plan not yet attempted"\] in one call/
    );
  });

  test('no decision makes no mutate call and the run stays at the gate', () => {
    expect(bullet(prdGate, 'No decision')).toMatch(/make no mutate call; the run stays at prd_approval/);
    expect(bullet(trdGate, 'No decision')).toMatch(/make no mutate call; the run stays at trd_approval/);
  });

  test('approvals are per gate: the TRD gate writes only trdApprovedAt and the PRD gate only prdApprovedAt', () => {
    expect(trdGate).not.toMatch(/setPrdApprovedAt/);
    expect(prdGate).not.toMatch(/setTrdApprovedAt/);
    expect(bullet(trdGate, 'Approve')).toMatch(/separate from prdApprovedAt/);
    expect(bullet(prdGate, 'Approve')).toMatch(/never satisfies the TRD gate/);
  });
});

describe('change request (REQ-005)', () => {
  test('the PRD gate clears the approval, re-enters prd_refine and records the reason', () => {
    expect(bullet(prdGate, 'Request changes')).toMatch(
      /\[setPrdApprovedAt null, setStage prd_refine, setStageOutcome kind approval_wait, detail "changes requested: <reason>"\]/
    );
  });

  test('the TRD gate re-enters only trd_refine and leaves earlier stages alone', () => {
    const line = bullet(trdGate, 'Request changes');
    expect(line).toMatch(/\[setTrdApprovedAt null, setStage trd_refine, setStageOutcome kind approval_wait, detail "changes requested: <reason>"\]/);
    expect(line).toMatch(/approved PRD and earlier stages are not re-executed/);
    expect(trdGate).not.toMatch(/setStage (prd_|trd_create)/);
  });

  test('a change-request reason is handed to the re-run refine stage as feedback', () => {
    expect(step("Load and Execute the Stage's Existing Skill Body")).toMatch(/A `changes requested:` stageOutcome\.detail is passed as feedback/);
    expect(bullet(prdGate, 'Request changes')).toMatch(/Step 3\.1 passes the reason to the re-run/);
    expect(bullet(trdGate, 'Request changes')).toMatch(/Step 3\.1 passes the reason to the re-run/);
  });

  test('an empty reason writes nothing and leaves the run at the gate', () => {
    for (const gate of [prdGate, trdGate]) {
      expect(bullet(gate, 'Request changes')).toMatch(/non-empty reason first; an empty reason writes nothing and the run stays at the gate/);
    }
  });
});

describe('abandon (REQ-006)', () => {
  test('abandon calls the store abandon with a reason naming the gate stage', () => {
    expect(bullet(prdGate, 'Abandon')).toMatch(/RUN_INDEX_CLI abandon with a reason naming the stage, "abandoned at prd_approval"/);
    expect(bullet(trdGate, 'Abandon')).toMatch(/RUN_INDEX_CLI abandon with a reason naming the stage, "abandoned at trd_approval"/);
    expect(bullet(prdGate, 'Abandon')).toMatch(/releases the single-active-run lock/);
  });
});

describe('resume and staleness (REQ-007, REQ-008)', () => {
  test('a bare resume at a gate re-presents it: approval_wait resolves to the parked stage itself', () => {
    expect(loadStep).toMatch(/ELIGIBLE_STAGE is ACTIVE_RUN\.stage itself/);
    expect(bullet(prdGate, 'No decision')).toMatch(/presents this same gate again/);
    expect(bullet(trdGate, 'No decision')).toMatch(/presents this same gate again/);
  });

  test('resume after approval proceeds to the next stage without asking again', () => {
    // The approve patch leaves stage = next stage with approval_wait, so the parked-stage rule
    // runs that stage. The assertions pin that tail of each patch; they cannot execute the gate.
    expect(bullet(prdGate, 'Approve')).toMatch(/setStage trd_create, setStageOutcome kind approval_wait, detail "trd_create not yet attempted"/);
    expect(bullet(trdGate, 'Approve')).toMatch(/setStage beads_plan, setStageOutcome kind approval_wait, detail "beads_plan not yet attempted"/);
    expect(loadStep).toMatch(/Gate staleness check: if ELIGIBLE_STAGE is "prd_approval" or "trd_create" \(or "trd_approval" or "beads_plan"\) and ACTIVE_RUN.prdApprovedAt \(or trdApprovedAt\) is a timestamp/);
  });

  test('a refine artifact newer than the approval clears it and shows the gate again', () => {
    const line = bullet(loadStep, 'Gate staleness check');
    expect(line).toMatch(/compare it with the recordedAt of every artifacts\[\] entry whose producingStage is "prd_refine" \(or "trd_refine"\)/);
    expect(line).toMatch(/\[setPrdApprovedAt null \(or setTrdApprovedAt null\), setStage prd_approval \(or trd_approval\), setStageOutcome kind approval_wait/);
    expect(line).toMatch(/gate is presented again/);
  });

  test('a gate skipped with a null approval is sent back to it, and a record without the field is left alone', () => {
    const line = bullet(loadStep, 'Gate staleness check');
    expect(line).toMatch(/A null field at "trd_create" \(or "beads_plan"\) means a skipped gate: apply the same patch\./);
    expect(line.indexOf('skipped gate')).toBeLessThan(line.indexOf('legacy run whose record has no'));
  });

  test('a legacy run that finished a refine stage with success resolves to the new gate', () => {
    const { STAGE_ORDER } = require('../lib/run-index/new-feature/types');
    const after = (stage) => STAGE_ORDER[STAGE_ORDER.indexOf(stage) + 1];
    expect(loadStep).toMatch(/kind === "success": ELIGIBLE_STAGE is the next entry in STAGE_ORDER/);
    expect(after('prd_refine')).toBe('prd_approval');
    expect(after('trd_refine')).toBe('trd_approval');
  });

  test('a legacy run without the new fields is treated as null and continues unchanged', () => {
    expect(bullet(loadStep, 'Gate staleness check')).toMatch(/legacy run whose record has no prdApprovedAt\/trdApprovedAt field is not checked and continues unchanged/);
  });
});

describe('Foreman mode (REQ-009)', () => {
  test('Foreman grants in one mutate call, asks nothing, and records Foreman policy and its source', () => {
    for (const [gate, ts, next] of [[prdGate, 'setPrdApprovedAt', 'trd_create'], [trdGate, 'setTrdApprovedAt', 'beads_plan']]) {
      const line = bullet(gate, 'Foreman mode');
      expect(line).toMatch(/ask nothing/);
      expect(line).toMatch(new RegExp(`single mutate call with patch \\[${ts} now, setStage ${next}, setStageOutcome kind approval_wait`));
      expect(line).toMatch(/granted by --foreman policy \(no human present\)/);
      expect(line).toMatch(/FOREMAN_SOURCE is env.*granted by Foreman dispatch \(FOREMAN_TASK_TITLE set; no human present\)/);
    }
  });

  test('without Foreman the gate never grants itself, whatever CI says', () => {
    expect(prdGate).toMatch(/When FOREMAN is not true the gate never grants itself: `CI` and `ENSEMBLE_NON_INTERACTIVE` do not imply Foreman/);
    expect(trdGate).toMatch(/Otherwise it never self-grants: `CI` and `ENSEMBLE_NON_INTERACTIVE` never imply Foreman/);
    expect(bullet(steps.find((s) => s.title === 'Reject Unsupported Flags Before Any Stage Runs').actions.join('\n'), 'Foreman mode')).toMatch(
      /CI\/ENSEMBLE_NON_INTERACTIVE never imply it/
    );
  });

  test('refinement still runs under Foreman: the gate states it never stands in for refinement', () => {
    expect(bullet(prdGate, 'Foreman mode')).toMatch(/Refinement has already run; the gate never stands in for it/);
    const { STAGE_ORDER } = require('../lib/run-index/new-feature/types');
    expect(STAGE_ORDER.indexOf('prd_refine')).toBeLessThan(STAGE_ORDER.indexOf('prd_approval'));
    expect(STAGE_ORDER.indexOf('trd_refine')).toBeLessThan(STAGE_ORDER.indexOf('trd_approval'));
  });
});

describe('the rest is unchanged (REQ-011)', () => {
  test('the implementation checkpoint keeps its own approval and is not polluted by gate bullets', () => {
    expect(implGate).toMatch(/\[setImplementationApprovedAt now, setStage implementation\]/);
    expect(implGate).not.toMatch(/setPrdApprovedAt|setTrdApprovedAt/);
  });

  test('--skip-refine and equivalents are still rejected before any run is created', () => {
    const entry = step('Reject Unsupported Flags Before Any Stage Runs');
    expect(entry).toMatch(/--skip-refine/);
    expect(entry).toMatch(/reject with 'Both PRD and TRD refinement are mandatory/);
  });

  test('the prose op list equals the CLI op list, including the two new ops', () => {
    const cli = require('../lib/run-index-cli');
    expect(cli.PATCH_OPS).toEqual(expect.arrayContaining(['setPrdApprovedAt', 'setTrdApprovedAt']));
    const ops = new Set(feature.prompt.match(/\b(?:set|append)[A-Z]\w*/g));
    expect([...ops].sort()).toEqual([...cli.PATCH_OPS].sort());
  });
});

describe('--status and resume at a gate (TRD-004-TEST; REQ-003, REQ-007)', () => {
  const statusAction = step('No Arguments -- Resume Active or Show Status');
  const statusLine = bullet(statusAction, 'status=true, STATUS_RUN found');

  test('status names the gate stage and whether its approval is granted', () => {
    expect(statusLine).toMatch(/prd_approval or trd_approval/);
    expect(statusLine).toMatch(/prdApprovedAt/);
    expect(statusLine).toMatch(/trdApprovedAt/);
    expect(statusLine).toMatch(/not granted/);
  });

  test('status is read-only and stops before Stage Resolution', () => {
    expect(statusLine).toMatch(/never proceeds to Stage Resolution/);
    expect(bullet(statusAction, 'If `status` is true')).toMatch(/no mutate call is made/);
  });

  test('a bare invocation on a run parked at a gate proceeds to Stage Resolution with no retry prompt', () => {
    expect(bullet(statusAction, 'status=false, found, any other stageOutcome.kind')).toMatch(
      /"approval_wait".*set ACTIVE_RUN and proceed to Stage Resolution/
    );
    expect(bullet(statusAction, 'status=false, found, and ACTIVE_RUN.stageOutcome.kind is "failure"')).toMatch(/Retry <stage>/);
  });
});

describe('regression guards (TRD-005; REQ-012)', () => {
  const { STAGE_ORDER } = require('../lib/run-index/new-feature/types');
  const TWELVE = [
    'prd_create', 'prd_refine', 'prd_approval', 'trd_create', 'trd_refine', 'trd_approval',
    'beads_plan', 'implementation_approval', 'implementation', 'pr_approval', 'pr_create', 'done',
  ];

  test('the run index stage order is the twelve-stage order with both gates', () => {
    expect(STAGE_ORDER).toEqual(TWELVE);
  });

  test('the skill constraint and dispatch table name the same twelve stages in order', () => {
    const constraint = feature.constraints.find((c) => c.includes('Stage order is fixed'));
    const positions = TWELVE.map((s) => constraint.search(new RegExp(`(?<![a-z_])${s}(?![a-z_])`)));
    expect(positions.every((p) => p >= 0)).toBe(true);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    const table = TWELVE.map((s) => dispatchStep.indexOf(`${s} ->`));
    expect(table.every((p) => p >= 0)).toBe(true);
    expect(table).toEqual([...table].sort((a, b) => a - b));
  });

  // Every patch in the prose is a bracketed op list. A stage must never be made runnable without
  // the approval that guards it: the only patches that set trd_create / beads_plan as the next
  // stage are the gate approvals (manual and Foreman), and each carries its own timestamp.
  const patches = [...feature.prompt.matchAll(/\[((?:set|append)[A-Z][^\]]*)\]/g)].map((m) => m[1]);

  test('a patch that sets stage trd_create also records prdApprovedAt now', () => {
    const hits = patches.filter((p) => /setStage trd_create\b/.test(p));
    expect(hits.length).toBeGreaterThanOrEqual(2);
    hits.forEach((p) => expect(p).toMatch(/setPrdApprovedAt now/));
  });

  test('a patch that sets stage beads_plan also records trdApprovedAt now', () => {
    const hits = patches.filter((p) => /setStage beads_plan\b/.test(p));
    expect(hits.length).toBeGreaterThanOrEqual(2);
    hits.forEach((p) => expect(p).toMatch(/setTrdApprovedAt now/));
  });

  test('every approval-field patch that enters or leaves a gate ends with approval_wait', () => {
    const gatePatches = patches.filter((p) => /setStage (prd_approval|trd_approval|prd_refine|trd_refine|trd_create|beads_plan)\b/.test(p) && /ApprovedAt/.test(p));
    expect(gatePatches.length).toBeGreaterThanOrEqual(6);
    gatePatches.forEach((p) => expect(p).toMatch(/setStageOutcome kind approval_wait/));
  });
});

describe('docs sync (TRD-007-TEST; REQ-010)', () => {
  const fs = require('fs');
  const path = require('path');
  const guide = fs.readFileSync(path.join(__dirname, '../../../docs/guides/user-guide.md'), 'utf8');

  test('the user guide lists the twelve-stage order with both gates and the three operator choices', () => {
    expect(guide).toContain(
      '`prd_create`, `prd_refine`, `prd_approval`, `trd_create`, `trd_refine`, `trd_approval`, `beads_plan`, `implementation_approval`'
    );
    expect(guide).toMatch(/approve, request changes .* or abandon/);
  });

  test('the changelog records the gates in a development release entry', () => {
    const changelog = fs.readFileSync(path.join(__dirname, '../CHANGELOG.md'), 'utf8');
    expect(changelog).toMatch(/- \d+\.\d+\.\d+: `\/ensemble:new-feature` halts at two operator approval gates/);
  });
});
