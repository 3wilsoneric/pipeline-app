import assert from "node:assert/strict";
import test from "node:test";
import { loadTypeScriptModule } from "./ts-module-loader.mjs";

const { getReferralBoardState } = loadTypeScriptModule(process.cwd(), "lib/pipeline/referral-flow.ts");
const { getReferralProgress } = loadTypeScriptModule(process.cwd(), "lib/pipeline/referral-progress.ts");
const { assessmentProgressLabel } = loadTypeScriptModule(process.cwd(), "lib/assessment/assessment-records.ts");
const referral = { id: 42, name: "Synthetic Status Client", community: "Turlock", dob: "", date: "2026-12-07", source: "Referral packet", owner: "Synthetic Assessor", ownerId: "synthetic", documentStatus: "Missing", stage: "New", workflowStatus: "assessment_in_progress", workspaceStatus: "active", requirements: [] };
const assessment = { assessmentId: "current", assessmentExists: true, assessmentCreatedAt: "2026-12-01T12:00:00Z", assessmentStarted: true };
const accepted = { outcome: "accepted", decidedAt: "2026-12-03T12:00:00Z" };

const cases = [
  ["received", {}, {}, "Referral received"],
  ["preparation", { documentStatus: "Uploaded" }, {}, "Preparation"],
  ["scheduled", {}, { ...assessment, assessmentStarted: false, assessmentScheduleStatus: "scheduled" }, "Assessment scheduled"],
  ["rescheduled", {}, { ...assessment, assessmentStarted: false, assessmentScheduleStatus: "rescheduled" }, "Assessment scheduled"],
  ["underway", {}, assessment, "Assessment underway"],
  ["interview finished with unsigned answers", {}, { ...assessment, assessmentScheduleStatus: "completed" }, "Interview complete"],
  ["completed legacy assessment", {}, { ...assessment, assessmentStatus: "complete" }, "Ready to sign"],
  ["confirmed chart", {}, { ...assessment, assessmentSigned: true }, "Under review"],
  ["saved review over stale status", { assessmentRecommendation: { assessmentId: "current", outcome: "needs_more_information" } }, assessment, "Under review"],
  ["changes requested after signature", { assessmentReview: { status: "changes_requested" } }, { ...assessment, assessmentSigned: true }, "Changes requested"],
  ["legacy change request", { workflowStatus: "changes_requested" }, assessment, "Changes requested"],
  ["acceptance before confirmation", { admissionDecision: accepted }, assessment, "Accepted"],
  ["signed acceptance awaiting arrival", { admissionDecision: accepted }, { ...assessment, assessmentSigned: true }, "Awaiting admit"],
  ["handoff sent is not admission", { admissionDecision: accepted }, { ...assessment, assessmentSigned: true, packetSentAt: "2026-12-04T12:00:00Z" }, "Awaiting admit"],
  ["denial outranks unfinished answers", { admissionDecision: { outcome: "declined" } }, assessment, "Denied"],
  ["admitted outranks unfinished answers", { stage: "Accepted / Admitted", workflowStatus: "admitted", actualAdmissionDate: "2026-12-04", admissionDecision: accepted }, assessment, "Admitted"],
  ["cancelled placement", { placementCancellation: { reason: "Did not move in", cancelledAt: "2026-12-04T12:00:00Z" } }, assessment, "Did not move in"],
  ["closed", { workflowStatus: "closed" }, assessment, "Closed"],
  ["archived", { workspaceStatus: "archived" }, assessment, "Archived"],
  ["reassessment after acceptance", { admissionDecision: accepted }, { ...assessment, decision: accepted, assessmentCreatedAt: "2026-12-05T12:00:00Z" }, "Assessment underway"],
  ["older review does not finish new assessment", { workflowStatus: "decision_pending", assessmentRecommendation: { assessmentId: "older", outcome: "needs_more_information" } }, assessment, "Assessment underway"],
  ["older change request does not override a new review", { assessmentReview: { assessmentId: "older", status: "changes_requested" }, assessmentRecommendation: { assessmentId: "current", outcome: "needs_more_information" } }, assessment, "Under review"],
];
for (const [name, patch, context, label] of cases) test(`Home and Workspaces agree: ${name}`, () => {
  const record = { ...referral, ...patch };
  assert.equal(getReferralBoardState(record, context).detail, label);
  assert.equal(getReferralProgress(record, context).board.detail, label);
});

test("client chart labels give recorded completion precedence over start time without inventing a signature", () => {
  const started = { started_at: "2026-12-01T12:00:00Z", signed_at: null, status: "draft" };
  assert.equal(assessmentProgressLabel(started), "In progress");
  assert.equal(assessmentProgressLabel({ ...started, schedule_status: "completed" }), "Interview complete");
  assert.equal(assessmentProgressLabel({ ...started, status: "complete" }), "Ready to sign");
  assert.equal(assessmentProgressLabel({ ...started, signed_at: "2026-12-03T12:00:00Z" }), "Signed");
});

test("client chart review matches the current assessment without completing or signing it", () => {
  const started = { assessment_id: "current", started_at: "2026-12-01T12:00:00Z", signed_at: null, status: "draft" };
  const review = { ...referral, assessmentRecommendation: { assessmentId: "current", outcome: "needs_more_information" } };
  assert.equal(assessmentProgressLabel(started, review), "Under review");
  assert.equal(assessmentProgressLabel({ ...started, status: "complete" }, review), "Under review");
  assert.equal(assessmentProgressLabel(started, { ...referral, workflowStatus: "decision_pending" }), "Under review");
  assert.equal(assessmentProgressLabel({ ...started, assessment_id: "newer" }, review), "In progress");
  assert.equal(assessmentProgressLabel(started, { ...review, assessmentReview: { status: "changes_requested", assessmentId: "current" } }), "Changes requested");
  assert.equal(assessmentProgressLabel(started, { ...review, assessmentReview: { status: "changes_requested", assessmentId: "older" } }), "Under review");
  assert.equal(assessmentProgressLabel(started, { ...review, assessmentReview: { status: "changes_requested", assessmentId: "older", successorAssessmentId: "current" } }), "Changes requested");
  assert.equal(started.signed_at, null);
  assert.equal(started.status, "draft");
});
