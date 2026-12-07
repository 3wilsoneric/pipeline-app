#!/usr/bin/env node

import { readFileSync } from "node:fs";

import { loadTypeScriptModule } from "./ts-module-loader.mjs";

const root = process.cwd();
const read = (file) => readFileSync(file, "utf8");
const workflow = loadTypeScriptModule(root, "lib/pipeline/workflow-status.ts");
const referralFlow = loadTypeScriptModule(root, "lib/pipeline/referral-flow.ts");
const referralTransitions = loadTypeScriptModule(root, "lib/pipeline/referral-workflow.ts");
const referralProgress = loadTypeScriptModule(root, "lib/pipeline/referral-progress.ts");
const workspaceState = loadTypeScriptModule(root, "lib/pipeline/workspace-state.ts");
const lifecycle = loadTypeScriptModule(root, "lib/assessment/assessment-lifecycle-validation.ts");
const records = loadTypeScriptModule(root, "lib/pipeline/workflow-records.ts");
const assessmentSeed = loadTypeScriptModule(root, "lib/assessment/assessment-seed.ts");
const interviewSchema = loadTypeScriptModule(root, "lib/assessment/assessment-interview-schema.ts");
const narrativeGuide = loadTypeScriptModule(root, "lib/assessment/assessment-narrative-guide.ts");
const fieldWritingSpec = loadTypeScriptModule(root, "lib/assessment/assessment-field-writing-spec.ts");
const assessmentSummary = loadTypeScriptModule(root, "lib/assessment/assessment-summary.ts");
const meetClientTemplate = loadTypeScriptModule(root, "lib/notifications/meet-client-email-template.ts");
const attachmentPolicy = loadTypeScriptModule(root, "lib/notifications/meet-client-attachment-policy.ts");
const documentAccess = loadTypeScriptModule(root, "lib/extraction/document-access-policy.ts");
const memberEligibility = loadTypeScriptModule(root, "lib/pipeline/workspace-member-eligibility.ts");
const workflowPanel = loadTypeScriptModule(root, "components/pipeline/referral-workflow-panel-model.ts");

const checks = [];
const check = (name, condition) => checks.push({ name, ok: Boolean(condition) });

const referral = {
  id: 71,
  name: "Workflow Fixture",
  dob: "1980-01-02",
  community: "San Pablo",
  source: "County referral",
  owner: "Assigned Assessor",
  ownerId: "assessor-1",
  stage: "New",
  documentStatus: "Uploaded",
  documentName: "fixture-packet.pdf",
  packetId: "packet-71",
};
const assessment = {
  assessment_id: "assessment-71",
  referral_id: 71,
  assessor_id: "assessor-1",
  assessor: "Assigned Assessor",
  status: "draft",
  schedule_status: "unscheduled",
  started_at: null,
};

const scheduledContext = { assessmentId: "assessment-71", assessmentExists: true, assessmentScheduleStatus: "scheduled", assessmentStarted: false };
const workflowPanelFixture = {
  referral,
  context: scheduledContext,
  work_items: [],
  transitions: [{ target: "Packet Needed", blockers: [] }],
  capabilities: { can_authorize_manual_intake: true },
};
check("a scheduled assessment replaces the stale intake gate without authorizing manual intake", (() => {
  const view = workflowPanel.deriveWorkflowPanelView(workflowPanelFixture);
  return view.assessmentState === "Scheduled" && !view.showManualIntake && !referral.manualIntakeAuthorization;
})());
check("draft, cancelled and no-show appointments do not become scheduled interviews", ["unscheduled", "cancelled", "no_show"].every((status) =>
  workflowPanel.deriveWorkflowPanelView({ ...workflowPanelFixture, context: { ...scheduledContext, assessmentScheduleStatus: status } }).assessmentState === null));
check("the supervisor's pre-scheduling manual-intake exception remains available", (() => {
  const unscheduled = { ...workflowPanelFixture, context: {} };
  return workflowPanel.deriveWorkflowPanelView(unscheduled).showManualIntake
    && !workflowPanel.deriveWorkflowPanelView({ ...unscheduled, capabilities: { can_authorize_manual_intake: false } }).showManualIntake;
})());
check("accepted signed assessments retain admission actions", workflowPanel.deriveWorkflowPanelView({
  ...workflowPanelFixture, context: { ...scheduledContext, assessmentSigned: true }, decision: { outcome: "accepted" },
}).assessmentState === null);
check("historical workspaces do not expose an active interview action", workflowPanel.deriveWorkflowPanelView({
  ...workflowPanelFixture, referral: { ...referral, workspaceStatus: "historical" },
}).assessmentState === null);
const decisionFixture = (context = {}, overrides = {}) => ({
  ...workflowPanelFixture,
  context: { assessmentId: "assessment-71", assessmentExists: true, ...context },
  decision: null,
  recommendation: null,
  review: null,
  capabilities: { can_decide: true, can_recommend: true, can_update: true },
  ...overrides,
});
const doneSteps = (fixture) => workflowPanel.decisionProgressSteps(fixture).filter((step) => step.state === "done").map((step) => step.key).join(",");
const fixtureDecision = { decisionId: "decision-panel", outcome: "accepted", decidedByName: "Synthetic Supervisor", decidedAt: "2026-09-20T17:30:00.000Z" };
const progressStages = [
  doneSteps(decisionFixture({ assessmentStarted: true, assessmentStatus: "draft" })),
  doneSteps(decisionFixture({ assessmentStarted: true, assessmentScheduleStatus: "completed" })),
  doneSteps(decisionFixture({ assessmentStarted: true, assessmentComplete: true, assessmentSigned: true })),
  doneSteps(decisionFixture({ assessmentStarted: true, assessmentComplete: true, assessmentSigned: true }, { decision: fixtureDecision })),
  doneSteps(decisionFixture({ assessmentStarted: true, assessmentComplete: true, assessmentSigned: true, packetSentAt: "2026-09-21T16:00:00.000Z" }, { decision: fixtureDecision })),
];
check("decision context distinguishes saved answers, interview complete, signed, decision recorded, and packet sent",
  progressStages.join(" | ") === "answers | answers,interview | answers,interview,signed | answers,interview,signed,decision | answers,interview,signed,decision,packet");
check("a complete interview is not reported as signed and a decision is not reported as a sent packet", (() => {
  const complete = workflowPanel.decisionProgressSteps(decisionFixture({ assessmentStarted: true, assessmentScheduleStatus: "completed" }));
  const decided = workflowPanel.decisionProgressSteps(decisionFixture({ assessmentStarted: true }, { decision: fixtureDecision }));
  return complete.find((step) => step.key === "signed").label === "Assessment not signed"
    && decided.find((step) => step.key === "signed").state === "open"
    && decided.find((step) => step.key === "packet").label === "Meet the Client packet not sent"
    && decided.find((step) => step.key === "decision").detail.startsWith("Synthetic Supervisor · ");
})());
check("a denied referral reports the packet as not needed rather than pending", workflowPanel.decisionProgressSteps(decisionFixture({}, { decision: { ...fixtureDecision, outcome: "declined" } }))
  .find((step) => step.key === "packet").state === "not_needed");
check("the recommendation beside the decision is attributed, dated, and flagged when it predates the current assessment", (() => {
  const recommendation = { recommendationId: "rec-1", assessmentId: "assessment-71", outcome: "accept", reasonCode: "", reasonNote: "Synthetic note.", recommendedBy: "assessor-1", recommendedByName: "Synthetic Assessor", recommendedAt: "2026-09-19T15:00:00.000Z", version: 1 };
  const current = workflowPanel.recommendationPresentation(decisionFixture({}, { recommendation }));
  const earlier = workflowPanel.recommendationPresentation(decisionFixture({}, { recommendation: { ...recommendation, assessmentId: "assessment-70" } }));
  return current.outcomeLabel === "Accept" && /^Synthetic Assessor · Sep \d+, 2026/.test(current.attribution) && !current.earlierAssessment
    && earlier.earlierAssessment
    && workflowPanel.recommendationPresentation(decisionFixture()) === null;
})());
check("an unavailable decision action explains itself instead of only dimming", (() => {
  const none = workflowPanel.decisionActionState(decisionFixture(), { outcome: "" }, false);
  const readOnly = workflowPanel.decisionActionState(decisionFixture({}, { capabilities: { can_decide: false } }), { outcome: "accept" }, false);
  const noAssessment = workflowPanel.decisionActionState(decisionFixture({ assessmentId: null }), { outcome: "needs_more_information" }, false);
  const accept = workflowPanel.decisionActionState(decisionFixture(), { outcome: "accept" }, false);
  return none.disabled && /Choose Accept, Deny, or Under review/.test(none.hint)
    && readOnly.disabled && /cannot record it/.test(readOnly.hint)
    && noAssessment.disabled && /Open the assessment/.test(noAssessment.hint)
    && !accept.disabled && /Nothing is signed or sent/.test(accept.hint);
})());
check("stage transitions are labeled as stage changes, never as a send, signature, or approval",
  ["Packet Needed", "Packet Review", "Assessment", "Community Review"].every((target) =>
    workflowPanel.transitionActionLabel(target).startsWith("Change stage to ")
    && !/send|sign|approv|decision/i.test(workflowPanel.transitionActionLabel(target) + workflowPanel.transitionSuccessMessage(target)))
  && !workflowPanel.transitionActionLabel("Accepted / Admitted").includes("Confirm admission"));
check("an ongoing interview stays the next action while unresolved packet evidence remains visible", (() => {
  const progress = referralProgress.getReferralProgress({ ...referral, date: "2026-09-15", packetStatus: "ready_for_review" }, {
    ...scheduledContext, assessmentStarted: true,
  });
  return progress.next_action === "Complete the assessment" && progress.blockers.includes("Extracted fields reviewed");
})());

check("unassigned referrals enter the assignment queue", workflow.resolveReferralWorkflowStatus({ ...referral, owner: "Unassigned", ownerId: undefined }) === "intake_unassigned");
check("assigned referrals without initial evidence request documents", workflow.resolveReferralWorkflowStatus({ ...referral, documentStatus: "Missing", documentName: "", packetId: "" }) === "intake_documents_needed");
check("a reserved filename is not proof of an uploaded document", !workflow.hasInitialDocument({ ...referral, documentStatus: "Missing", packetId: "" }));
check("manual intake authorization satisfies the initial evidence gate", workflow.resolveReferralWorkflowStatus({
  ...referral,
  documentStatus: "Missing",
  documentName: "",
  packetId: "",
  manualIntakeAuthorization: {
    mode: "manual_chart",
    reason: "Source documents are temporarily unavailable.",
    authorizedBy: "supervisor-1",
    authorizedByName: "Supervisor",
    authorizedAt: "2026-08-23T12:00:00.000Z",
  },
}) === "ready_to_schedule");
check("complete intake becomes ready to schedule", workflow.resolveReferralWorkflowStatus(referral) === "ready_to_schedule");
check("intake edits recalculate a stale intake status", workflow.resolveReferralWorkflowStatusAfterReferralChange(
  { ...referral, workflowStatus: "profile_incomplete" },
  { ...referral, workflowStatus: "profile_incomplete" },
) === "ready_to_schedule");
check("referral edits cannot regress an assessment lifecycle status", workflow.resolveReferralWorkflowStatusAfterReferralChange(
  { ...referral, workflowStatus: "assessment_in_progress" },
  { ...referral, workflowStatus: "assessment_in_progress", dob: "" },
) === "assessment_in_progress");
check("referral edits cannot reopen a terminal referral", workflow.resolveReferralWorkflowStatusAfterReferralChange(
  { ...referral, workflowStatus: "accepted", stage: "Accepted / Admitted" },
  { ...referral, workflowStatus: "accepted", stage: "Accepted / Admitted", owner: "Unassigned", ownerId: undefined },
) === "accepted");
check("explicit schedule drives calendar workflow state", workflow.resolveReferralWorkflowStatus(referral, { assessment: { ...assessment, schedule_status: "scheduled" } }) === "assessment_scheduled");
check("active reviewer-only members are assignable assessors", memberEligibility.isAssignableAssessorMember({
  principal_id: "assessor-1",
  active: true,
  roles: ["reviewer", "viewer"],
  identity_status: "provisional",
  merged_into_principal_id: null,
}));
check("assessment coordinators may remain assessors when that is their operating role", memberEligibility.isAssignableAssessorMember({
  principal_id: "assessing-supervisor-1",
  active: true,
  roles: ["assessment_coordinator", "reviewer", "viewer"],
  identity_status: "entra_linked",
  merged_into_principal_id: null,
}));
check("Andrew can receive assessments while retaining his supervisor roles", memberEligibility.isAssignableAssessorMember({
  principal_id: "e9f39185-d751-45c0-bcf5-c24d3565bdd9",
  active: true,
  roles: ["assessment_coordinator", "reviewer", "viewer"],
  identity_status: "entra_linked",
  merged_into_principal_id: null,
}));
check("Andrew's retired provisional identity remains excluded", !memberEligibility.isAssignableAssessorMember({
  principal_id: "provisional:allo:andrew-dominici",
  active: false,
  roles: ["reviewer", "viewer"],
  identity_status: "provisional",
  merged_into_principal_id: null,
}));
check("administrators remain excluded from assessor assignment", !memberEligibility.isAssignableAssessorMember({
  principal_id: "admin-1",
  active: true,
  roles: ["admin", "reviewer", "viewer"],
  identity_status: "entra_linked",
  merged_into_principal_id: null,
}));
check("inactive and merged members never appear as assignable assessors", !memberEligibility.isAssignableAssessorMember({
  principal_id: "inactive-assessor",
  active: false,
  roles: ["reviewer", "viewer"],
  identity_status: "provisional",
  merged_into_principal_id: null,
}) && !memberEligibility.isAssignableAssessorMember({
  principal_id: "merged-assessor",
  active: false,
  roles: ["reviewer", "viewer"],
  identity_status: "merged",
  merged_into_principal_id: "active-assessor",
}));
check("started assessment is in progress", workflow.resolveReferralWorkflowStatus(referral, { assessment: { ...assessment, schedule_status: "scheduled", started_at: "2026-08-23T15:00:00.000Z" } }) === "assessment_in_progress");
check("an unstarted draft with complete fields remains ready to schedule", workflow.resolveReferralWorkflowStatus(referral, { assessment: { ...assessment, resident_number: "71", resident_name: "Workflow Fixture", date_of_birth: "1980-01-02", community: "San Pablo", assessment_date: "2026-08-23", assessor: "Assigned Assessor", primary_diagnosis: "Fixture", adl_needs: "Fixture", behavioral_history: "Fixture", medications_at_intake: ["Fixture"] } }) === "ready_to_schedule");
check("legacy completion is ready to sign, never silently signed", workflow.resolveReferralWorkflowStatus(referral, { assessment: { ...assessment, status: "complete" } }) === "assessment_ready_to_sign");
check("only an explicit signature produces signed status", workflow.resolveReferralWorkflowStatus(referral, { assessment: { ...assessment, status: "complete", signed_at: "2026-08-23T16:00:00.000Z" } }) === "assessment_signed");
check("signed assessments remain signed even when historical recommendations exist", workflow.resolveReferralWorkflowStatus(referral, {
  assessment: { ...assessment, status: "complete", signed_at: "2026-08-23T16:00:00.000Z" },
  recommendation: { recommendationId: "rec-1" },
}) === "assessment_signed");
check("final decision approves placement without inventing admission", workflow.resolveReferralWorkflowStatus(referral, { decision: { outcome: "accepted" } }) === "approved_for_placement");
check("active referral statuses map to one operational flow state", [
  ["intake_unassigned", "ready_to_schedule"],
  ["intake_documents_needed", "ready_to_schedule"],
  ["profile_incomplete", "ready_to_schedule"],
  ["ready_to_schedule", "ready_to_schedule"],
  ["assessment_scheduled", "scheduled"],
  ["assessment_in_progress", "assessment"],
  ["waiting_for_information", "assessment"],
  ["assessment_ready_to_sign", "complete_chart"],
  ["assessment_signed", "complete_chart"],
  ["recommendation_submitted", "complete_chart"],
  ["decision_pending", "complete_chart"],
  ["changes_requested", "assessment"],
  ["approved_for_placement", "complete_chart"],
].every(([status, state]) => referralFlow.referralFlowStateForStatus(status) === state));
check("terminal referral statuses stay out of current work", ["accepted", "admitted", "declined", "closed"]
  .every((status) => referralFlow.referralFlowStateForStatus(status) === "complete"));

const acceptedDecision = {
  decisionId: "decision-71",
  outcome: "accepted",
  reasonCode: "meets_criteria",
  reasonNote: "Synthetic workflow fixture.",
  decidedBy: "supervisor-1",
  decidedByName: "Supervisor",
  decidedAt: "2026-08-25T18:00:00.000Z",
  version: 1,
};
const acceptedReferral = {
  ...referral,
  date: "2026-08-23",
  stage: "Accepted / Admitted",
  workspaceStatus: "active",
  admissionDecision: acceptedDecision,
};
const requirement = (overrides = {}) => ({
  id: "requirement-tb",
  version: 1,
  type: "tb_test",
  label: "TB test",
  status: "needed",
  requiredFor: "move_in",
  ownerId: "assessor-1",
  owner: "Assigned Assessor",
  dueAt: "2026-08-27T18:00:00.000Z",
  nextStep: "Attach the current TB test.",
  blocker: true,
  updatedAt: "2026-08-25T18:00:00.000Z",
  ...overrides,
});
const acceptedContext = {
  assessmentExists: true,
  assessmentComplete: true,
  assessmentSigned: true,
  assessmentCreatedAt: "2026-08-25T12:00:00.000Z",
  decision: acceptedDecision,
};
const acceptedWithLateDocument = workspaceState.getWorkspaceState(acceptedReferral, {
  ...acceptedContext,
  requirements: [requirement()],
});
check("accepted outcomes remain authoritative while late documents become follow-up work",
  acceptedWithLateDocument.outcome === "accepted"
  && acceptedWithLateDocument.focus === "follow_up"
  && acceptedWithLateDocument.open_requirement_ids.includes("requirement-tb")
  && acceptedWithLateDocument.open_document_count === 1);
check("accepted follow-up work appears in the operational board without reopening the outcome",
  referralFlow.getReferralFlowState(acceptedReferral, {
    ...acceptedContext,
    requirements: [requirement()],
  }) === "complete_chart");
const acceptedWithReplacementEvidence = workspaceState.getWorkspaceState(acceptedReferral, {
  ...acceptedContext,
  requirements: [requirement({
    status: "received",
    evidenceDocumentId: "document-replacement",
    evidenceDocumentName: "current-tb-test.pdf",
  })],
});
check("replacement evidence resolves its requirement without changing the admission outcome",
  acceptedWithReplacementEvidence.outcome === "accepted"
  && acceptedWithReplacementEvidence.focus === "complete"
  && acceptedWithReplacementEvidence.open_requirement_ids.length === 0);
const acceptedWithoutOriginalPacket = workspaceState.getWorkspaceState({
  ...acceptedReferral,
  documentStatus: "Missing",
  documentName: "",
  packetId: "",
}, {
  ...acceptedContext,
  requirements: [],
});
check("a completed outcome does not invent new work for missing historical intake evidence",
  acceptedWithoutOriginalPacket.documents === "complete"
  && acceptedWithoutOriginalPacket.focus === "complete");
const pendingWithFutureMoveInRequirement = workspaceState.getWorkspaceState({
  ...referral,
  date: "2026-08-23",
  workspaceStatus: "active",
}, {
  assessmentExists: true,
  assessmentComplete: false,
  decision: null,
  requirements: [requirement()],
});
check("future move-in requirements stay out of pre-decision queues",
  pendingWithFutureMoveInRequirement.outcome === "pending"
  && !pendingWithFutureMoveInRequirement.active_requirement_ids.includes("requirement-tb"));
const declinedDecision = { ...acceptedDecision, decisionId: "decision-declined", outcome: "declined" };
const declinedState = workspaceState.getWorkspaceState({
  ...acceptedReferral,
  stage: "Declined",
  admissionDecision: declinedDecision,
}, {
  ...acceptedContext,
  decision: declinedDecision,
  requirements: [requirement({ status: "expired" })],
});
check("declined outcomes do not create artificial document work",
  declinedState.outcome === "declined"
  && declinedState.focus === "complete"
  && declinedState.active_requirement_ids.length === 0);
const reassessmentDraft = workspaceState.getWorkspaceState(acceptedReferral, {
  ...acceptedContext,
  assessmentSigned: false,
  assessmentComplete: false,
  assessmentStatus: "draft",
  assessmentScheduleStatus: "unscheduled",
  assessmentCreatedAt: "2026-08-26T12:00:00.000Z",
});
check("a post-outcome assessment is explicit current work while the prior outcome remains intact",
  reassessmentDraft.assessment_is_reassessment
  && reassessmentDraft.outcome === "accepted"
  && reassessmentDraft.focus === "ready_to_schedule");
const scheduledReassessment = workspaceState.getWorkspaceState(acceptedReferral, {
  ...acceptedContext,
  assessmentSigned: false,
  assessmentComplete: false,
  assessmentStatus: "draft",
  assessmentScheduleStatus: "scheduled",
  assessmentCreatedAt: "2026-08-26T12:00:00.000Z",
});
check("a scheduled reassessment uses the same calendar-facing state without erasing the prior outcome",
  scheduledReassessment.outcome === "accepted" && scheduledReassessment.focus === "scheduled");
const inProgressReassessment = referralProgress.getReferralProgress(acceptedReferral, {
  ...acceptedContext,
  assessmentSigned: false,
  assessmentComplete: false,
  assessmentStarted: true,
  assessmentStatus: "draft",
  assessmentScheduleStatus: "completed",
  assessmentCreatedAt: "2026-08-26T12:00:00.000Z",
});
check("a post-outcome reassessment keeps its own next action instead of reopening intake",
  inProgressReassessment.state.assessment_is_reassessment
  && inProgressReassessment.next_action === "Complete the reassessment");
const signedReassessment = workspaceState.getWorkspaceState(acceptedReferral, {
  ...acceptedContext,
  assessmentCreatedAt: "2026-08-26T12:00:00.000Z",
});
check("a signed reassessment waits in follow-up rather than silently closing",
  signedReassessment.assessment_is_reassessment
  && signedReassessment.outcome === "accepted"
  && signedReassessment.focus === "follow_up");

const seededAssessment = assessmentSeed.buildAssessmentSeedFromReferral({
  ...referral,
  date: "2026-08-23",
  county: "Contra Costa County",
  currentMedications: "Olanzapine 10 mg\nMetformin 500 mg",
  createdAt: "2026-08-23T08:00:00.000Z",
  packetFields: [
    {
      field_key: "assessment_tool.mobility",
      version: 1,
      proposed_value: "Independent",
      confidence: 0.91,
      review_status: "pending",
      source_page_no: 14,
      is_conflict: false,
      candidates: [],
    },
    {
      field_key: "assessment_tool.community",
      version: 1,
      proposed_value: "Wrong community",
      confidence: 0.8,
      review_status: "pending",
      source_page_no: 2,
      is_conflict: false,
      candidates: [],
    },
  ],
}, "Assigned Assessor", new Date("2026-08-25T12:00:00.000Z"));
check("paused document autofill leaves clinical answers for the assessor", seededAssessment.data.mobility === null && seededAssessment.status === "draft");
check("opening a draft does not invent an assessment encounter date", seededAssessment.data.assessment_date === null && !seededAssessment.field_provenance.assessment_date);
check("referral context remains authoritative during assessment seeding", seededAssessment.data.community === "San Pablo" && seededAssessment.data.county === "Contra Costa County");
const referredBy = assessmentSeed.buildAssessmentSeedFromReferral({
  ...referral,
  referrerName: " County coordinator ",
  phone: " 555-0100 ",
  email: " coordinator@example.org ",
}, "Assigned Assessor");
check("intake referrer name and contact carry into later assessment questions",
  referredBy.data.referrer_name === "County coordinator"
  && referredBy.data.referrer_contact === "555-0100 · coordinator@example.org"
  && referredBy.data.referring_facility === null
  && referredBy.field_provenance.referrer_name?.at(-1)?.source_field_key === "referral.referrer_name");
check("an unconfirmed referral source does not become a person or prior placement",
  seededAssessment.data.referrer_name === null
  && seededAssessment.data.referring_facility === null
  && !seededAssessment.field_provenance.referrer_name
  && !seededAssessment.field_provenance.referring_facility);
const notConserved = assessmentSeed.buildAssessmentSeedFromReferral({ ...referral, conserved: "no" }, "Assigned Assessor");
const conservedTypeUnknown = assessmentSeed.buildAssessmentSeedFromReferral({ ...referral, conserved: "yes" }, "Assigned Assessor");
check("a documented non-conserved status populates legal questions without guessing a conservatorship type",
  notConserved.data.conservatorship_type === "non_conserved"
  && notConserved.field_provenance.conservatorship_type?.at(-1)?.source_field_key === "referral.conserved"
  && conservedTypeUnknown.data.conservatorship_type === null);
check("earlier typed intake medications do not become a current assessment medication list",
  seededAssessment.data.medications_at_intake.length === 0
  && !seededAssessment.field_provenance.medications_at_intake);
check("paused autofill does not attach unused packet evidence to answers", !seededAssessment.field_provenance.mobility);
check("referral-owned packet duplicates do not enter assessment review", !seededAssessment.field_provenance.community?.some((entry) => entry.review_status === "pending"));
const riskAnswerGuide = narrativeGuide.getAssessmentNarrativeGuide("behavioral_history");
const guideCoverage = narrativeGuide.getAssessmentNarrativeGuideCoverage();
const activeQuestions = interviewSchema.assessmentInterviewQuestions;
check("retired questions are absent from the active assessment", !activeQuestions.some((question) =>
  /hallucinat|primary_diagnosis|acuity|lai_vs_oral|resident_number|admit_date/.test(question.field)));
const injectionDetail = activeQuestions.find((question) => question.field === "im_injections_details");
check("injection details appear after yes and remain optional", injectionDetail?.showWhen?.field === "im_injections"
  && injectionDetail.showWhen.value === "yes" && !injectionDetail.requiredWhen);
const sobrietyQuestion = activeQuestions.find((question) => question.field === "longest_sobriety_period");
check("sobriety uses a bounded month-or-year menu", sobrietyQuestion?.control === "select"
  && sobrietyQuestion.options?.at(-1)?.label === "More than 2 years");
check("narrative fields have purpose-specific answer guidance", riskAnswerGuide?.domain === "behavioral_risk" && riskAnswerGuide.purposeTrack === "behavior_pattern" && riskAnswerGuide.thingsToCover.length >= 4 && riskAnswerGuide.strongPattern.includes("[source]"));
check("every assessment textarea has an explicit answer-purpose track", guideCoverage.coachableFields.length >= 50 && guideCoverage.coveredFields.length === guideCoverage.coachableFields.length && guideCoverage.missingFields.length === 0);
check("structured fields do not receive narrative guidance", !narrativeGuide.isCoachableAssessmentField("current_self_harm_ideation") && narrativeGuide.getAssessmentNarrativeGuide("current_self_harm_ideation") === null);
check("answer guidance is deterministic for the same field", JSON.stringify(narrativeGuide.getAssessmentNarrativeGuide("behavioral_history")) === JSON.stringify(riskAnswerGuide));
const writingSpecCoverage = fieldWritingSpec.getAssessmentFieldWritingSpecCoverage();
const medicationWritingSpec = fieldWritingSpec.getAssessmentFieldWritingSpec("medications_at_intake");
const safetyWritingSpec = fieldWritingSpec.getAssessmentFieldWritingSpec("current_self_harm_details");
check("every narrative field has an explicit writing specification", writingSpecCoverage.coachableFields.length >= 50
  && writingSpecCoverage.coveredFields.length === writingSpecCoverage.coachableFields.length
  && writingSpecCoverage.missingFields.length === 0);
check("medication fields use a structured line format", medicationWritingSpec?.preferredFormat === "structured_lines"
  && medicationWritingSpec.formatTemplate.includes("Dose") && medicationWritingSpec.requiredElements.includes("Route"));
check("safety fields use a current risk sequence", safetyWritingSpec?.preferredFormat === "risk_sequence"
  && safetyWritingSpec.requiredElements.includes("Intent") && safetyWritingSpec.requiredElements.includes("Protective factors"));
check("field writing examples are deterministic and synthetic", JSON.stringify(fieldWritingSpec.getAssessmentFieldWritingSpec("medications_at_intake")) === JSON.stringify(medicationWritingSpec)
  && medicationWritingSpec.strongExample.includes("[date]"));

const signedAssessmentReport = assessmentSummary.buildAssessmentSummaryReport({
  ...seededAssessment.data,
  assessment_id: "assessment-summary-fixture",
  referral_id: referral.id,
  version: 7,
  status: "complete",
  assessment_date: "2026-08-25",
  assessor: "Assigned Assessor",
  signed_at: "2026-08-25T18:00:00.000Z",
  signed_by: { id: "assessor-1", name: "Assigned Assessor" },
  updated_by: { id: "assessor-1", name: "Assigned Assessor" },
  medications_at_intake: ["Olanzapine 10 mg nightly", "Metformin 500 mg twice daily"],
  current_location: "County treatment center",
  primary_diagnosis: "Recorded primary condition",
  secondary_diagnoses: ["Recorded secondary condition", "Another recorded condition"],
  prior_setting_bucket: "residential_program",
  conservatorship_type: "temporary",
  lai_vs_oral: "oral_and_lai",
  programming_notes: "Prefers a predictable morning routine.",
  family_involvement: "Sister participates in care planning.",
}, { ...referral, admissionDate: "2026-10-12" });
check("Meet the Client uses the saved referral admission date", signedAssessmentReport.meetClient.admissionDate === "2026-10-12");
const referrerReport = assessmentSummary.buildAssessmentSummaryReport({
  ...assessment,
  referrer_name: null,
  referrer_contact: null,
}, { ...referral, referrerName: "County coordinator", phone: "555-0100", email: "coordinator@example.org" });
check("unanswered assessment reports and handoff retain saved intake referrer details",
  referrerReport.identity.some((item) => item.label === "Referrer" && item.value === "County coordinator")
  && referrerReport.identity.some((item) => item.label === "Referrer contact" && item.value === "555-0100 · coordinator@example.org")
  && referrerReport.meetClient.admissionNotes?.some((item) => item.label === "Referrer contact" && item.value === "555-0100 · coordinator@example.org"));
check("assessment report carries its exact signed source version", signedAssessmentReport.signed && signedAssessmentReport.assessmentId === "assessment-summary-fixture" && signedAssessmentReport.assessmentVersion === 7);
check("the chart includes secondary answers without relabeling the existing primary diagnosis",
  signedAssessmentReport.sections.some((section) => section.items.some((item) => item.label === "Primary diagnosis" && item.value === "Recorded primary condition"))
  && signedAssessmentReport.sections.some((section) => section.items.some((item) => item.label === "Secondary diagnosis" && item.value === "Recorded secondary condition\nAnother recorded condition")));
check("assessment reports render governed option labels instead of storage tokens",
  signedAssessmentReport.sections.some((section) => section.items.some((item) => item.label === "Most recent setting type" && item.value === "Residential program"))
  && signedAssessmentReport.sections.some((section) => section.items.some((item) => item.label === "Conserved status" && item.value === "TCon"))
  && !signedAssessmentReport.sections.some((section) => section.items.some((item) => item.label === "LAI vs oral")));
check("Meet the Client is generated from structured identity, medication, and bio fields", signedAssessmentReport.meetClient.name === referral.name && signedAssessmentReport.meetClient.medications.length === 2 && signedAssessmentReport.meetClient.bio.length >= 2);
const renderedMeetClient = meetClientTemplate.renderMeetClientEmail({
  ...signedAssessmentReport.meetClient,
  name: "<Test Client>",
}, "Supervisor & Reviewer", "delivery-fixture", ["LIC 602 <signed>.pdf", "Medication list.pdf"]);
check("Meet the Client subject excludes the client name", !renderedMeetClient.subject.includes("Test Client"));
check("Meet the Client email includes a month/day/year admission date", renderedMeetClient.html.includes("Admission date") && renderedMeetClient.html.includes("10/12/2026") && !renderedMeetClient.html.includes("2026-10-12"));
check("Meet the Client HTML escapes clinical and identity content", renderedMeetClient.html.includes("&lt;Test Client&gt;") && renderedMeetClient.html.includes("Supervisor &amp; Reviewer") && !renderedMeetClient.html.includes("<Test Client>"));
check("Meet the Client identifies and escapes every attached admission file", renderedMeetClient.html.includes("LIC 602 &lt;signed&gt;.pdf") && renderedMeetClient.html.includes("Medication list.pdf") && !renderedMeetClient.html.includes("LIC 602 <signed>.pdf"));
check("small packets use direct Graph delivery", attachmentPolicy.meetClientAttachmentDeliveryMode([{ byteSize: 500_000 }, { byteSize: 500_000 }]) === "direct");
check("larger packet payloads use a draft upload", attachmentPolicy.meetClientAttachmentDeliveryMode([{ byteSize: 1_500_000 }, { byteSize: 1_500_000 }]) === "draft_upload");
const uploadRanges = attachmentPolicy.graphUploadRanges(10_000_001);
check("Graph attachment ranges are contiguous, bounded, and cover every byte", uploadRanges.length > 1
  && uploadRanges[0].start === 0
  && uploadRanges.at(-1).end === 10_000_000
  && uploadRanges.every((range, index) => range.end >= range.start
    && range.end - range.start + 1 <= attachmentPolicy.graphUploadChunkBytes
    && (index === 0 || range.start === uploadRanges[index - 1].end + 1)));

check("schedule requires time, duration, and method", !lifecycle.validateAssessmentScheduleCommand({ if_match: 1, schedule: { status: "scheduled", start_at: null, duration_minutes: null, method: null, location: null } }).ok);
check("schedule accepts a timezone-aware appointment", lifecycle.validateAssessmentScheduleCommand({ if_match: 1, schedule: { status: "scheduled", start_at: "2026-08-25T09:00:00-07:00", duration_minutes: 60, method: "in_person", location: "San Pablo" } }).ok);
check("addenda require an expected version", !lifecycle.validateAssessmentAddendumCommand({ note: "Later information", reason_code: "correction" }).ok);
check("not-applicable requirements satisfy gates only through an explicit reasoned status", records.isRequirementComplete("not_applicable"));

const referralStore = read("lib/pipeline/referral-store.ts");
const referralChangesRoute = read("app/api/referrals/changes/route.ts");
const referralHome = read("components/pipeline/ReferralHome.tsx");
const assessmentStore = read("lib/assessment/assessment-store.ts");
const assessmentAccess = read("lib/assessment/assessment-access.ts");
const assessmentCreateRoute = read("app/api/referrals/[referralId]/assessments/route.ts");
const assessmentImportRoute = read("app/api/referrals/[referralId]/assessments/import/route.ts");
const signRoute = read("app/api/assessments/[assessmentId]/sign/route.ts");
const startRoute = read("app/api/assessments/[assessmentId]/start/route.ts");
const assessmentRoute = read("app/api/assessments/[assessmentId]/route.ts");
const addendumRoute = read("app/api/assessments/[assessmentId]/addenda/route.ts");
const recommendationRoute = read("app/api/referrals/[referralId]/recommendation/route.ts");
const decisionRoute = read("app/api/referrals/[referralId]/decision/route.ts");
const referralRoute = read("app/api/referrals/[referralId]/route.ts");
const manualIntakeRoute = read("app/api/referrals/[referralId]/manual-intake/route.ts");
const workflowStore = read("lib/pipeline/workflow-store.ts");
const workItemRoute = read("app/api/referrals/[referralId]/work-items/[workItemId]/route.ts");
const assessmentWorkspace = [
  read("components/pipeline/AssessmentWorkspace.tsx"),
  read("components/pipeline/AssessmentInterviewFields.tsx"),
  read("components/pipeline/AssessmentPreparation.tsx"),
  read("components/pipeline/AssessmentSchedulingDialogs.tsx"),
].join("\n");
const assessmentInterviewSchema = read("lib/assessment/assessment-interview-schema.ts");
const assessmentSeedSource = read("lib/assessment/assessment-seed.ts");
const referralCanvasPersistence = read("lib/pipeline/referral-canvas-persistence.ts");
const migration = read("database/migrations/0015_assessor_workflow.sql");
const rollback = read("database/rollbacks/0015_assessor_workflow.sql");
const reviewMigration = read("database/migrations/0031_assessment_review_revisions.sql");
const reviewRollback = read("database/rollbacks/0031_assessment_review_revisions.sql");
const admissionSummaryRoute = read("app/api/referrals/[referralId]/admission-summary/route.ts");
const meetClientEmailRoute = read("app/api/referrals/[referralId]/meet-client-email/route.ts");
const graphMail = read("lib/notifications/microsoft-graph-mail.ts");
const meetClientAttachments = read("lib/notifications/meet-client-attachments.ts");
const meetClientTemplateSource = read("lib/notifications/meet-client-email-template.ts");
const deliveryAudit = read("lib/pipeline/meet-client-delivery-audit.ts");
const assessmentChartWorkspace = read("components/pipeline/AssessmentChartWorkspace.tsx");
const meetClientMessageEditor = read("components/pipeline/MeetClientMessageEditor.tsx");
const referralPacketCanvas = read("components/pipeline/ReferralPacketCanvas.tsx");

check("referral assignment propagates to open assessments", referralStore.includes("syncLocalOpenAssessmentAssignment") && referralStore.includes("syncPostgresOpenAssessmentAssignment"));
check("recommendations survive the referral store boundary", referralStore.includes('"assessmentRecommendation"'));
check("explicit workflow status updates are persisted in both referral stores", referralStore.match(/safePatch\.workflowStatus/g)?.length >= 2);
check(
  "the workspace directory refreshes from a lightweight referral revision",
  referralChangesRoute.includes("getReferralStoreRevision")
    && referralChangesRoute.includes("requirePipelineUser")
    && referralHome.includes("/api/referrals/changes?after=")
    && referralHome.includes("window.setInterval(checkForChanges, 10_000)"),
);
check("sent assessments keep the ordinary edit boundary and record sourced answer additions", assessmentStore.includes("isAssessmentFinalized(current)") && assessmentStore.includes("preparePostSendSupplement") && assessmentStore.includes("deliverAssessmentPacket") && assessmentStore.includes("addAssessmentAddendum") && migration.includes("assessment_addenda"));
check("creating or importing an assessment does not start its performance clock", assessmentStore.match(/started_at: null,/g)?.length >= 2 && assessmentStore.includes("started_at: current?.started_at ?? null"));
check("assessment assignment is preserved while approved teammates can cover unassigned work", assessmentAccess.includes("assessmentAssigneeForReferral") && assessmentAccess.includes("referral.ownerId") && assessmentAccess.includes("canEditWorkspace(user)"));
check("assessment creation and import use the shared workspace rule", assessmentCreateRoute.includes("canWorkAssessment") && assessmentImportRoute.includes("canWorkAssessment") && assessmentAccess.includes("canEditWorkspace(user)"));
check(
  "assessment drafts remain open when intake evidence or profile fields are incomplete",
  !assessmentCreateRoute.includes("hasInitialDocument")
    && !assessmentImportRoute.includes("hasInitialDocument")
    && !assessmentCreateRoute.includes("profileIsReady")
    && !assessmentImportRoute.includes("profileIsReady"),
);
check("new assessment creation uses the packet-to-assessment handoff", assessmentCreateRoute.includes("buildAssessmentSeedFromReferral") && assessmentCreateRoute.includes("field_provenance: seed.field_provenance"));
check("packet context and interview answers have explicit ownership", assessmentSeedSource.includes('assessmentFieldOwner(target) === "assessment_answer"'));
check("schedule exposes Zoom instead of a generic video meeting method", lifecycle.validateAssessmentScheduleCommand({ if_match: 1, schedule: { status: "scheduled", start_at: "2026-08-25T09:00:00-07:00", duration_minutes: 60, method: "zoom", location: "https://zoom.us/j/123" } }).ok && assessmentWorkspace.includes('<option value="zoom">Zoom</option>') && !assessmentWorkspace.includes('<option value="video">Video</option>'));
check("new referral saves do not write the legacy interview duplicate", !referralCanvasPersistence.includes('interview: fields.interview'));
check("assessment suggestions support field-level accept and reject", assessmentWorkspace.includes("reviewExtractedField") && assessmentWorkspace.includes('review_extraction: [{ field, action }]'));
check("assessment fields omit the retired Language Lab controls", !assessmentWorkspace.includes("AssessmentFieldWritingGuidePanel")
  && !assessmentWorkspace.includes("Language Lab") && !read("components/pipeline/GuidedAssessmentInterview.tsx").includes("AssessmentFieldWritingGuidePanel"));
check("the interview has no redundant generic assessment-notes question", !assessmentInterviewSchema.includes('q("assessment_notes"'));
check("embedded guidance has no provider or review request path", !/Claude|Anthropic|AI review|note-coach/.test(assessmentWorkspace)
  && !/fetch|provider|model/i.test(read("lib/assessment/assessment-narrative-guide.ts"))
  && !/fetch|provider|model/i.test(read("lib/assessment/assessment-field-writing-spec.ts")));
check("approved teammates can sign", signRoute.includes("canWorkAssessment") && signRoute.includes("assigned assessor or a supervisor"));
check("approved teammates can edit clinical assessment fields", assessmentRoute.includes("canWorkAssessment") && assessmentRoute.includes("assigned assessor or a supervisor"));
check("assessment start is explicit, shared, and cannot rewrite completed history", startRoute.includes("canWorkAssessment") && startRoute.includes("assigned assessor or a supervisor") && startRoute.includes("AssessmentStartBlockedError") && assessmentStore.includes("A completed assessment cannot be started again"));
check("assessment start allows skipping scheduling without inventing an appointment", !startRoute.includes("Schedule the assessment before beginning the interview.") && startRoute.includes("mark_started: true"));
check("signing allows incomplete unstarted assessments while retaining signer authorization", !signRoute.includes("Begin the assessment before signing it") && signRoute.includes("canWorkAssessment"));
check("approved teammates can add attributed addenda without rewriting signed originals", addendumRoute.includes("requirePipelineUser(request)") && addendumRoute.includes("requireMutableReferralAccess") && addendumRoute.includes("addAssessmentAddendum") && !addendumRoute.includes("assessment.signed_by?.id !== auth.user.id"));
check("assigned assessors and supervisors can submit a recommendation", recommendationRoute.includes("allowSupervisorOverride") && workflowStore.includes("allowSupervisorOverride") && workflowStore.includes("assigned assessor or a supervisor"));
check("approved teammates record decisions with their actual role", decisionRoute.includes("requirePipelineUser(request)") && decisionRoute.includes("decidedByRole: auth.user.roles[0]"));
check("authorized referral users can open signed assessment charts", admissionSummaryRoute.includes("requirePipelineUser(request)") && admissionSummaryRoute.includes("requireReferralAccess") && !admissionSummaryRoute.includes('requirePipelineUser(request, ["admin", "assessment_coordinator"])'));
check("approved teammates can explicitly send Meet the Client", meetClientEmailRoute.includes("requirePipelineUser(request)") && meetClientEmailRoute.includes("requireMutableReferralAccess"));
check("Meet the Client requires explicit recipient confirmation and same-origin protection", meetClientEmailRoute.includes("if (!confirmedRequest(body.value))") && meetClientEmailRoute.includes("return isRecord(value) && value.confirmed === true") && meetClientEmailRoute.includes("requireSameOriginMutation"));
check("Meet the Client requires an accepted decision and signed assessment", meetClientEmailRoute.includes('snapshot.decision?.outcome !== "accepted"') && meetClientEmailRoute.includes("selectSignedAssessment") && read("lib/assessment/assessment-summary.ts").includes("assessment?.signed_at"));
check("summary and email select the signed assessment independently of the acceptance version",
  admissionSummaryRoute.includes("snapshot.decision?.assessmentId ?? snapshot.recommendation?.assessmentId")
    && admissionSummaryRoute.includes("selectSignedAssessment")
    && meetClientEmailRoute.includes("snapshot.decision?.assessmentId ?? snapshot.recommendation?.assessmentId")
    && meetClientEmailRoute.includes("selectSignedAssessment")
    && deliveryAudit.includes("assessment_version")
    && deliveryAudit.includes("review_version"));
check("reviewed recipients allow any domain while validating addresses and combined limits", !graphMail.includes("PIPELINE_MEET_CLIENT_ALLOWED_EMAIL_DOMAINS") && graphMail.includes("recipients.length > recipientListLimit") && graphMail.includes("!isEmail(value)") && meetClientEmailRoute.includes("confirmedRequest(body.value)"));
check("email subject excludes the client name", meetClientTemplateSource.includes('Meet the Client | ${summary.community') && !meetClientTemplateSource.match(/subject\s*=.*summary\.name/));
check("admission packet selection is server-owned and referral-scoped", meetClientEmailRoute.includes("getMeetClientAttachmentInventory")
  && meetClientAttachments.includes("referralId: referral.id")
  && meetClientAttachments.includes("if (file.referralId !== referral.id || candidates.has(file.id)) return false;")
  && meetClientAttachments.includes("renderClientDataSheet(options.report ?? null, referral)")
  && !meetClientEmailRoute.includes("document_ids"));
check("owner-approved unscanned and clean attachments are available; unsafe and unknown states are blocked",
  ["clean", "not_scanned"].every((status) => documentAccess.isDocumentContentAvailable(status))
  && ["pending", "infected", "failed", "unknown", undefined].every((status) => !documentAccess.isDocumentContentAvailable(status))
  && meetClientAttachments.includes("!isDocumentContentAvailable(status)")
  && meetClientAttachments.includes("files.some((file) => !file.ready)")
  && meetClientAttachments.includes("if (file.referralId !== referral.id || candidates.has(file.id)) return false;"));
check("packet delivery supports direct and resumable Graph attachment paths", graphMail.includes("sendDirectMessage")
  && graphMail.includes("createUploadSession")
  && graphMail.includes('Range: `bytes=${start}-${end}`')
  && graphMail.includes("deleteDraft"));
check("packet email has an explicit serverless delivery window", meetClientEmailRoute.includes("export const maxDuration = 300")
  && assessmentChartWorkspace.includes("timeoutMs: 300_000"));
check("email delivery is idempotent and audited without recipient addresses or filenames", deliveryAudit.includes("pipeline.idempotency_keys")
  && deliveryAudit.includes("recipient_domains")
  && deliveryAudit.includes("attachment_count")
  && !deliveryAudit.includes("recipient_addresses")
  && !deliveryAudit.includes("attachment_names"));
check("attachment inventory failures do not take down the signed chart", admissionSummaryRoute.includes("loadAdmissionPacketInventory")
  && admissionSummaryRoute.includes("Admission packet files are temporarily unavailable"));
check("current workspaces expose Assessment and Chart while transferred charts stay read-only",
  referralPacketCanvas.includes('{ page: 2, label: "Assessment" }')
    && referralPacketCanvas.includes('{ page: 3, label: "Chart" }')
    && referralPacketCanvas.includes('const importedWorkspaceSteps')
    && referralPacketCanvas.includes('{ page: 1, label: "Chart" }')
    && referralPacketCanvas.includes('steps: usesSourceProfile || historicalReadOnly ? importedWorkspaceSteps : referral ? savedWorkspaceSteps : packetSteps')
    && referralPacketCanvas.includes('readOnly: historicalReadOnly || permissionReadOnly')
    && referralPacketCanvas.includes('!canModifyReferral(referral, { ...viewer, id: viewer.id })')
    && referralPacketCanvas.includes('activePage === "workflow" && !steps.some((step) => step.page === "workflow")')
    && referralPacketCanvas.includes('<TransferredWorkspaceChart')
    && referralPacketCanvas.includes('displayedPage === 3')
    && referralPacketCanvas.includes('usesSourceProfile'));
check("the Chart and email surfaces retain the signed record and sandboxed handoff without embedding decision controls",
  assessmentChartWorkspace.includes("<AssessmentRecord")
    && assessmentChartWorkspace.includes("<CompleteAssessmentChart")
    && assessmentChartWorkspace.includes("<MeetClientEmailPreview")
    && assessmentChartWorkspace.includes("<MeetClientMessageEditor")
    && meetClientMessageEditor.includes('srcDoc={rendered.html} sandbox=""')
    && meetClientMessageEditor.includes("renderMeetClientEmail(summary,")
    && /renderMeetClientEmail\(\s*input\.summary,\s*input\.preparedBy,\s*input\.deliveryId,\s*packetFiles\.map\(\(attachment\) => attachment\.name\),\s*input\.message,/.test(graphMail)
    && graphMail.includes("const packetFiles = input.packetFiles ?? input.attachments;")
    && !assessmentChartWorkspace.includes("DecisionPanel")
    && !assessmentChartWorkspace.includes("overrideReason"));
const outlookDraftControls = read("components/pipeline/OutlookHandoffControls.tsx");
check("staff reviews the exact packet and verified recipients before saving the Outlook draft", assessmentChartWorkspace.includes('aria-label="Referral packet attachments"')
  && assessmentChartWorkspace.includes("const files = email.admission_packet.files;")
  && assessmentChartWorkspace.includes("rows.map((file)")
  && assessmentChartWorkspace.includes("onSelectedFileIdsChange(files.filter((item) => next.has(item.document_id)).map((item) => item.document_id))")
  && assessmentChartWorkspace.includes('aria-label={groupedLicForms ? "Include LIC 601, LIC 602, LIC 603 files"')
  && assessmentChartWorkspace.includes("I verified that each recipient is authorized to receive this summary and the packet files.")
  && assessmentChartWorkspace.includes('ready={canSendHandoff(email, referral, selectedFileIds, emailDraft, confirmed, sending)}')
  && assessmentChartWorkspace.includes('selected_file_ids: selectedFileIds')
  && assessmentChartWorkspace.includes('const selectionIssue = packetSelectionIssue(email, selectedFileIds);')
  && !assessmentChartWorkspace.includes('medicationReviewReady')
  && assessmentChartWorkspace.includes('return !sending && handoffReadinessReasons(email, referral, selectedFileIds, draft, confirmed, sending).length === 0;')
  && outlookDraftControls.includes('const preparationDisabled = disabled || !ready || isDemo || state.occupied')
  && outlookDraftControls.includes('disabled={preparationDisabled}')
  && outlookDraftControls.includes("Save to Outlook Drafts"));
check("Outlook sending and sent-status reconciliation remain separate from preparation", outlookDraftControls.includes('Check sent status')
  && outlookDraftControls.includes('await action("check", await requireToken())')
  && outlookDraftControls.includes('draft.status === "sent"')
  && outlookDraftControls.includes('Pipeline does not request permission to send from your mailbox.'));
check("the complete chart is generated only from a signed assessment", admissionSummaryRoute.includes("selectSignedAssessment") && read("lib/assessment/assessment-summary.ts").includes("return assessment?.signed_at ? assessment : null"));
check("approved teammates can move a referral to trash", referralRoute.includes("requirePipelineUser(request)") && referralRoute.includes("requireMutableReferralAccess"));
check("approved teammates can authorize intake without an initial packet", manualIntakeRoute.includes("requirePipelineUser(request)") && manualIntakeRoute.includes("requireMutableReferralAccess"));
check("acceptance is independent and acknowledges only an actual matching submitted review",
  workflowStore.includes("const submittedReview = reviewForDecision(")
    && workflowStore.includes("reviewId: submittedReview?.reviewId")
    && workflowStore.includes("review.assessmentVersion === Number(assessment.version)")
    && !workflowStore.includes("review_not_ready"));
check(
  "placement approval preserves admission gates until an explicit admission transition",
  workflowStore.includes(': "Community Review"')
    && workflowStore.includes('targetStage === "Accepted / Admitted" ? { workflowStatus: "admitted" as const, actualAdmissionDate: normalizeCalendarDate(actualAdmissionDate as string)! }')
    && !workflowStore.includes("workflowTransitionValidated: true")
    && referralStore.match(/!metadata\?\.workflowTransitionValidated/g)?.length >= 2,
);
const acceptedGate = { ...referral, stage: "Community Review", admissionDecision: { outcome: "accepted" }, requirements: [] };
check("explicit admission requires actual arrival while a planned date alone leaves it open",
  referralTransitions.getReferralTransitionBlockers(acceptedGate, "Accepted / Admitted").some((item) => item.code === "admission_actual_date_required")
    && referralTransitions.getReferralTransitionBlockers({ ...acceptedGate, plannedAdmissionDate: "2026-09-15" }, "Accepted / Admitted").some((item) => item.code === "admission_actual_date_required")
    && referralTransitions.getReferralTransitionBlockers({ ...acceptedGate, actualAdmissionDate: "2026-09-15" }, "Accepted / Admitted").length === 0);

check("review submissions are durable and assessment-specific",
  reviewMigration.includes("create table if not exists pipeline.assessment_reviews")
    && reviewMigration.includes("unique (assessment_id)")
    && reviewMigration.includes("unique (referral_id, submission_number)")
    && reviewMigration.includes("assessment_reviews_open_queue_idx"));
check("signed assessment corrections create an explicit revision lineage",
  reviewMigration.includes("revision_root_id")
    && reviewMigration.includes("revision_number")
    && reviewMigration.includes("supersedes_assessment_id")
    && assessmentStore.includes("createAssessmentRevisionInTransaction")
    && assessmentStore.includes('status: "draft"')
    && assessmentStore.includes("signed_at: null"));
check("review change requests and revision creation share one PostgreSQL transaction",
  workflowStore.includes("createAssessmentRevisionInTransaction")
    && workflowStore.includes("recordPostgresReviewChanges")
    && workflowStore.includes("sql.begin(async (tx)"));
check("review rollback delegates transaction ownership to the drill", !/^\s*(begin|commit)\s*;/im.test(reviewRollback));
check("requirements cannot drift from the referral assignment", workItemRoute.includes("Change the referral assignment to change requirement ownership") && !workItemRoute.includes('"ownerId",'));
check(
  "assessment prep keeps scheduling separate from the confirmed interview start",
  assessmentWorkspace.includes("<AssessmentFileSurface")
    && read("components/pipeline/AssessmentPreparation.tsx").includes("createPortal(")
    && read("components/pipeline/AssessmentPreparation.tsx").includes('aria-label="Assessment interview"')
    && assessmentWorkspace.includes("<AssessmentWorkingNavigation")
    && assessmentWorkspace.includes("<AssessmentSchedulingDialogs")
    && /<AssessmentScheduleLayout\s+modal=\{modal\}\s+label="Schedule interview"/.test(read("components/pipeline/AssessmentSchedulingDialogs.tsx"))
    && read("components/pipeline/AssessmentSchedulingDialogs.tsx").includes('role="dialog" aria-modal={modal} aria-label={label}') && read("components/pipeline/AssessmentSchedulingDialogs.tsx").includes('scheduleModal = true')
    && read("components/pipeline/AssessmentWorkingSection.tsx").includes('aria-label="Assessment progress"')
    && assessmentWorkspace.includes('setShowBeginDialog(true)')
    && read("components/pipeline/AssessmentSchedulingDialogs.tsx").includes('aria-label="Begin interview"')
    && !assessmentWorkspace.includes("assessmentWorkbookTemplatePath")
    && !assessmentWorkspace.includes('role="tablist" aria-label="Assessment sections"'),
);
const requestedRequirement = {
  status: "requested",
  requestedFrom: "County case manager",
  followUpAt: "2026-09-16T12:00:00.000Z",
  nextStep: "Confirm the missing information.",
  dueAt: "2026-09-16T12:00:00.000Z",
};
check(
  "requested information exposes missing source and follow-up details",
  records.validateWorkItem({ ...requestedRequirement, requestedFrom: undefined })?.code === "requested_from_required"
    && records.validateWorkItem({ ...requestedRequirement, followUpAt: undefined })?.code === "follow_up_required"
    && records.validateWorkItem(requestedRequirement) === null,
);
check("legacy profile requirements are materialized without invented values", migration.includes("'profile_field'") && migration.includes("when definition.field_key = 'date_of_birth'") && migration.includes("else 'needed'"));
check("legacy backfill never invents a signature", migration.includes("then 'assessment_ready_to_sign'") && !migration.includes("then 'assessment_signed'"));
check("workflow rollback is transaction-neutral", !/^\s*(begin|commit)\s*;/im.test(rollback));

const failed = checks.filter((item) => !item.ok);
console.log(JSON.stringify({ ok: failed.length === 0, checks }, null, 2));
if (failed.length > 0) process.exit(1);
