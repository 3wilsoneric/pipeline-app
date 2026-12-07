import type { MutationReplayRequest } from "@/lib/persistence/mutation-replay";
import type { Referral } from "@/lib/pipeline/referral-types";
import type {
  AssessmentFieldProvenance,
  AssessmentToolData,
  AssessmentToolFieldKey,
  AssessmentToolRecord,
  UnmappedAssessmentField,
} from "./assessment-tool-schema";
import type { AssessmentSectionVersions } from "./assessment-sections";

export type AssessmentWorkflowStatus = "draft" | "needs_review" | "complete";

export type AssessmentActor = {
  id: string;
  name: string;
};

export type AssessmentAuditAction =
  | "assessment_created"
  | "assessment_assigned"
  | "assessment_imported"
  | "assessment_updated"
  | "extraction_confirmed"
  | "assessment_completed"
  | "assessment_reopened"
  | "assessment_scheduled"
  | "assessment_rescheduled"
  | "assessment_cancelled"
  | "assessment_no_show"
  | "assessment_interview_completed"
  | "assessment_started"
  | "assessment_signed"
  | "assessment_supplemented"
  | "assessment_revision_created"
  | "assessment_addendum_added";

export type AssessmentScheduleStatus =
  | "unscheduled"
  | "scheduled"
  | "rescheduled"
  | "cancelled"
  | "no_show"
  | "completed";

export type AssessmentScheduleMethod = "in_person" | "phone" | "zoom" | "record_review";

export type AssessmentScheduleUpdate = {
  start_at: string | null;
  duration_minutes: number | null;
  method: AssessmentScheduleMethod | null;
  location: string | null;
  status: AssessmentScheduleStatus;
};

export type AssessmentAddendum = {
  addendum_id: string;
  assessment_id: string;
  version: number;
  note: string;
  reason_code: string;
  authored_by: string;
  authored_by_name: string;
  created_at: string;
};

export type AssessmentAuditEvent = {
  event_id: string;
  assessment_id: string;
  referral_id: number;
  action: AssessmentAuditAction;
  actor_id: string;
  actor_name: string;
  changed_fields: AssessmentToolFieldKey[];
  created_at: string;
};

export type PipelineAssessmentRecord = AssessmentToolRecord & {
  referral_id: number;
  assessor_id: string | null;
  status: AssessmentWorkflowStatus;
  completed_at: string | null;
  created_by: AssessmentActor;
  updated_by: AssessmentActor;
  audit_events: AssessmentAuditEvent[];
  section_versions: AssessmentSectionVersions;
  scheduled_start_at?: string | null;
  scheduled_duration_minutes?: number | null;
  scheduled_method?: AssessmentScheduleMethod | null;
  scheduled_location?: string | null;
  schedule_status?: AssessmentScheduleStatus;
  started_at?: string | null;
  signed_at?: string | null;
  /** Successful Meet the Client delivery freezes ordinary edits; sourced additions retain the sent version. */
  meet_client_sent_at?: string | null;
  meet_client_sent_version?: number | null;
  signed_by?: AssessmentActor | null;
  signature_version?: number;
  addenda?: AssessmentAddendum[];
  revision_root_id?: string;
  revision_number?: number;
  supersedes_assessment_id?: string | null;
};

export type AssessmentListResponse = {
  assessments: PipelineAssessmentRecord[];
  total: number;
  revision: number;
  next_cursor: string | null;
  generated_at: string;
  store: {
    mode: "local_file" | "postgres";
    multi_instance_safe: boolean;
  };
};

export type AssessmentCreateInput = {
  /** Server-owned identity and validated client command, excluding generated seeds. */
  replayRequest?: MutationReplayRequest;
  referral_id: number;
  /** Server-resolved from the referral's authoritative assignment. */
  assigned_assessor?: AssessmentActor | null;
  canonical_client_id?: string | null;
  resident_key?: string | null;
  data: AssessmentToolData;
  status?: AssessmentWorkflowStatus;
  field_provenance?: Partial<Record<AssessmentToolFieldKey, AssessmentFieldProvenance[]>>;
  unmapped_fields?: UnmappedAssessmentField[];
};

export type AssessmentWorkbookRestoreSource = { export_id: string; exported_at: string };

export type AssessmentPatchInput = {
  data?: Partial<AssessmentToolData>;
  /** A sourced, field-specific addition after Meet the Client was sent. It never sends another email. */
  post_send_review?: { field: AssessmentToolFieldKey; source: string };
  workbook_restore?: AssessmentWorkbookRestoreSource;
  /** Server-resolved only. Browser requests supply an active workspace member ID. */
  assigned_assessor?: AssessmentActor | null;
  /** Server-resolved only. A canonical identity can be attached once and never changed. */
  canonical_client_id?: string | null;
  resident_key?: string | null;
  status?: AssessmentWorkflowStatus;
  accept_pending?: boolean;
  review_extraction?: Array<{
    field: AssessmentToolFieldKey;
    action: "accept" | "reject";
  }>;
  /** Answers the person chose from the client's last signed assessment; the route verifies them. */
  prior_answers?: Array<{ field: AssessmentToolFieldKey; assessment_id: string }>;
  /** Server-resolved only: verified sources for prior_answers. Browser payload validation rejects it. */
  prior_answer_sources?: Partial<Record<AssessmentToolFieldKey, { assessment_id: string; signed_at: string; referral_id: number }>>;
  /** Answers the person took from the referral intake ("Suggested from referral records"). */
  referral_answers?: AssessmentToolFieldKey[];
  /** Server-resolved only: intake provenance for referral_answers the server verified. Browser payload validation rejects it. */
  referral_answer_sources?: Partial<Record<AssessmentToolFieldKey, AssessmentFieldProvenance>>;
  /** Server-only lifecycle commands. Browser payload validation rejects these fields. */
  schedule?: AssessmentScheduleUpdate;
  mark_started?: boolean;
  signer?: AssessmentActor;
};

export type AssessmentCompletionReportRow = {
  assessor_id: string | null;
  assessor_name: string;
  /** Signed clinical encounters in the selected month. */
  completed_assessments: number;
  average_duration_minutes: number | null;
  /** Accepted supervisor decisions linked to those signed encounters, recorded to date. */
  accepted_clients: number;
};

export type AssessmentCompletionReport = {
  month: string;
  period_start: string;
  period_end: string;
  total_completed: number;
  rows: AssessmentCompletionReportRow[];
  generated_at: string;
};

export function preserveCanonicalClientId(
  current: string | null | undefined,
  incoming: string | null | undefined,
) {
  const currentValue = current?.trim() || null;
  const incomingValue = incoming?.trim() || null;
  if (currentValue && incomingValue && currentValue !== incomingValue) {
    throw new Error("An assessment's canonical client identity cannot be changed.");
  }
  return currentValue ?? incomingValue;
}

export function isAssessmentFinalized(assessment: Pick<PipelineAssessmentRecord, "signed_at" | "meet_client_sent_at"> | null | undefined) {
  return Boolean(assessment?.signed_at && assessment.meet_client_sent_at);
}

/** A prior assessment's review must never describe a newer interview. */
export function assessmentReviewLabel(referral: Pick<Referral, "assessmentRecommendation" | "assessmentReview" | "workflowStatus">, assessmentId?: string | null) {
  const review = referral.assessmentReview;
  if (review?.status === "changes_requested" && (!assessmentId || !review.assessmentId || review.assessmentId === assessmentId || review.successorAssessmentId === assessmentId)) return "Changes requested";
  const recommendation = referral.assessmentRecommendation;
  const pending = recommendation ? !assessmentId || recommendation.assessmentId === assessmentId : ["recommendation_submitted", "decision_pending"].includes(referral.workflowStatus ?? "");
  if (pending) return "Under review";
  return !review && !recommendation && referral.workflowStatus === "changes_requested" ? "Changes requested" : undefined;
}

/** Recorded progress, separate from the referral decision and chart signature. */
export function assessmentProgressLabel(assessment: Partial<Pick<PipelineAssessmentRecord, "assessment_id" | "signed_at" | "started_at" | "schedule_status" | "scheduled_start_at">> & { status?: string | null }, referral?: Pick<Referral, "assessmentRecommendation" | "assessmentReview" | "workflowStatus"> | null) {
  if (assessment.signed_at) return "Signed";
  if (assessment.schedule_status === "completed") return "Interview complete";
  const review = referral && assessmentReviewLabel(referral, assessment.assessment_id);
  if (review) return review;
  if (assessment.status === "complete") return "Ready to sign";
  if (assessment.started_at) return "In progress";
  if (assessment.scheduled_start_at && ["scheduled", "rescheduled"].includes(assessment.schedule_status ?? "")) return "Scheduled";
  return "Not scheduled";
}
