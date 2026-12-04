import type {
  ExtractedField,
  PacketFieldsResponse,
  PacketStatusResponse,
} from "@/lib/extraction/contracts";
import type { PipelineCommunity } from "@/lib/pipeline/community-config";
import type { ReferralStage as Stage } from "@/lib/pipeline/referral-workflow";
import type { WorkspaceMonthBasis } from "@/lib/pipeline/workspace-month.mjs";

export type Priority = "urgent" | "high" | "standard";
export type WorkspaceOrigin = "pipeline" | "allo" | "import";
export type WorkspaceStatus = "active" | "historical" | "archived";
export type ReferralWorkflowStatus =
  | "intake_unassigned"
  | "intake_documents_needed"
  | "profile_incomplete"
  | "ready_to_schedule"
  | "assessment_scheduled"
  | "assessment_in_progress"
  | "waiting_for_information"
  | "assessment_ready_to_sign"
  | "assessment_signed"
  | "recommendation_submitted"
  | "changes_requested"
  | "decision_pending"
  | "approved_for_placement"
  | "accepted"
  | "admitted"
  | "declined"
  | "closed";

export const referralSectionNames = [
  "identity",
  "intake",
  "documents",
  "assessment",
  "workflow",
  "decision",
] as const;

export type ReferralSection = (typeof referralSectionNames)[number];
export type ReferralSectionVersions = Record<ReferralSection, number>;

export const referralCanvasFieldKeys = [
  "name",
  "gender",
  "age",
  "dob",
  "ssn",
  "owner",
  "referralReceived",
  "admissionDate",
  "community",
  "county",
  "referent",
  "responsiblePerson",
  "phone",
  "email",
  "referrerName",
  "summary",
  "currentMedications",
] as const;

export type ReferralCanvasFieldKey = (typeof referralCanvasFieldKeys)[number];

export type ReferralOwnerResponsibility = "creator" | "assignee" | "assigning_supervisor";

export type ReferralOwner = {
  id: string;
  name: string;
  responsibilities: ReferralOwnerResponsibility[];
};

export type CanvasWorkflowStage = "pre" | "assessment" | "post";
export type PostAssessmentDecision = "accepted" | "not-accepted" | "pending";

export type RequirementType =
  | "profile_field"
  | "medication_list"
  | "tb_test"
  | "signed_admission_agreement"
  | "conservatorship_document"
  | "lic_602"
  | "lic_601_603"
  | "provider_form"
  | "face_sheet"
  | "payer_verification"
  | "responsible_party"
  | "no_admission_reason";

export type RequirementStatus =
  | "needed"
  | "requested"
  | "received"
  | "reviewed"
  | "waived"
  | "expired"
  | "unavailable"
  | "not_applicable";

export type RequirementGate =
  | "profile_completion"
  | "pre_assessment"
  | "admission_decision"
  | "move_in"
  | "ehr_export";

export type AdmissionRequirement = {
  id: string;
  version?: number;
  type: RequirementType;
  label: string;
  status: RequirementStatus;
  requiredFor: RequirementGate;
  ownerId?: string;
  owner: string;
  dueAt: string;
  nextStep: string;
  blocker: boolean;
  evidenceDocumentId?: string;
  evidenceDocumentName?: string;
  waiverReason?: string;
  fieldKey?: string;
  requestedFrom?: string;
  requestedAt?: string;
  followUpAt?: string;
  unavailableReason?: string;
  updatedAt: string;
};

export type AssessmentRecommendation = {
  recommendationId: string;
  assessmentId: string;
  outcome: "accept" | "decline" | "needs_more_information";
  reasonCode: string;
  reasonNote: string;
  recommendedBy: string;
  recommendedByName: string;
  recommendedAt: string;
  version: number;
};

export type AssessmentReviewStatus =
  | "submitted"
  | "changes_requested"
  | "approved_for_placement"
  | "not_accepted";

export type AssessmentReview = {
  reviewId: string;
  referralId: number;
  assessmentId: string;
  assessmentVersion: number;
  recommendationId: string;
  recommendationVersion: number;
  submissionNumber: number;
  status: AssessmentReviewStatus;
  submittedBy: string;
  submittedByName: string;
  submittedAt: string;
  dueAt: string;
  assignedReviewerId?: string;
  assignedReviewerName: string;
  notificationStatus: "pending" | "acknowledged";
  reviewedBy?: string;
  reviewedByName?: string;
  reviewedAt?: string;
  reviewNote?: string;
  successorAssessmentId?: string;
  previousReviewId?: string;
  version: number;
  updatedAt: string;
};

export type AdmissionDecision = {
  decisionId: string;
  outcome: "accepted" | "declined";
  reasonCode: string;
  reasonNote: string;
  decidedBy: string;
  decidedByName: string;
  decidedAt: string;
  version: number;
  recommendationId?: string;
  reviewId?: string;
  reviewVersion?: number;
  assessmentId?: string;
  assessmentVersion?: number;
  decidedByRole?: string;
};

export type PlacementCancellation = {
  reason: string;
  cancelledBy: string;
  cancelledByName: string;
  cancelledAt: string;
  updatedBy: string;
  updatedByName: string;
  updatedAt: string;
};

export type AdmissionFlowHoldReason =
  | "source_records"
  | "client_availability"
  | "clinical_clearance"
  | "payer_authorization"
  | "admission_paperwork"
  | "staffed_bed"
  | "transport"
  | "scheduling"
  | "needs_clarification";

export type AdmissionFlowHold = {
  reason: AdmissionFlowHoldReason;
  responsibleParty: "referral_source" | "client_or_family" | "pipeline" | "community" | "external_partner" | "unassigned";
  startedAt: string;
  endedAt?: string;
  recordedBy: string;
  recordedByName: string;
};

/** Coordinator-owned measurement facts. Assessment work never writes these fields. */
export type AdmissionFlowTracking = {
  readyToMoveInDate?: string;
  readyRecordedAt?: string;
  readyRecordedBy?: string;
  readyDateHistory?: Array<{ date: string; recordedAt: string; recordedBy: string }>;
  holds: AdmissionFlowHold[];
};

export type EhrHandoffStatus = "not_ready" | "ready" | "queued" | "sent" | "failed";

export type EhrHandoffRecord = {
  status: EhrHandoffStatus;
  version: number;
  updatedAt: string;
  queuedAt?: string;
  queuedBy?: string;
  queuedByName?: string;
  sentAt?: string;
  failureReason?: string;
};

export type ManualIntakeAuthorization = {
  mode: "manual_chart";
  reason: string;
  authorizedBy: string;
  authorizedByName: string;
  authorizedAt: string;
};

export type AssessmentProfile = {
  requestedAt: string;
  scheduledDate: string;
  startedAt?: string;
  completedAt?: string;
  preAssessment: {
    demographics: string;
    referralSource: string;
    estimatedLosDays: number;
  };
  assessment: {
    carry: string;
    careNeeds: string;
    riskLevel: string;
  };
  postAssessment: {
    decision: PostAssessmentDecision;
    reason: string;
  };
};

export type AssessmentMetrics = {
  averageDurationMinutes: number;
  averageDurationLabel: string;
  completedCount: number;
  scheduledCount: number;
  preAssessmentOpen: number;
  acceptedCount: number;
  notAcceptedCount: number;
  pendingDecisionCount: number;
};

export type Referral = {
  id: number;
  version?: number;
  sectionVersions?: ReferralSectionVersions;
  updatedBy?: { id: string; name: string };
  deletedAt?: string;
  deleteAfter?: string;
  deletedBy?: { id: string; name: string };
  /** Stable client identity. A client may have more than one referral episode. */
  clientId?: string;
  /** Immutable provenance for an intake created from an existing client's chart. */
  chartSource?: { referralId: number; dataAsOf: string; capturedAt: string };
  workspaceOrigin?: WorkspaceOrigin;
  workspaceStatus?: WorkspaceStatus;
  sourceWorkspaceId?: string;
  sourceWorkspaceName?: string;
  sourceProjectId?: string;
  sourceProjectName?: string;
  sourceMaterialCount?: number;
  /** Month-precision filing date used by workspace navigation. */
  workspaceMonth?: string;
  /** Auditable source for workspaceMonth; unknown means no trustworthy month exists. */
  workspaceMonthBasis?: WorkspaceMonthBasis;
  name: string;
  date: string;
  stage: Stage;
  /** Explicit operational state. Legacy stage remains a compatibility projection. */
  workflowStatus?: ReferralWorkflowStatus;
  community: PipelineCommunity;
  /** Referring county. This is distinct from the destination community. */
  county?: string;
  source: string;
  priority: Priority;
  tags?: string[];
  documentName: string;
  documentSizeBytes?: number;
  /** SHA-256 of the original packet bytes for content integrity. */
  documentHash?: string;
  documentStatus: "Missing" | "Uploaded" | "Reviewed";
  /** Stable Entra object id for assignment enforcement. */
  ownerId?: string;
  owner: string;
  /** Current accountable owners. `owner`/`ownerId` remain the primary assessment assignment. */
  owners?: ReferralOwner[];
  assignedAt?: string;
  assignmentDueAt?: string;
  assignmentVersion?: number;
  note: string;
  createdAt: string;
  updatedAt?: string;
  dob: string;
  gender?: string;
  /** Age as written in the source packet. DOB remains the canonical calculated-age source. */
  reportedAge?: string;
  ssn?: string;
  /** Legacy admission date; imported records carry governed admission history here. */
  admissionDate?: string;
  /** Planned arrival date supplied with the outgoing packet, separate from actual arrival. */
  plannedAdmissionDate?: string;
  /** Actual arrival date, recorded only by an explicit admission confirmation. */
  actualAdmissionDate?: string;
  responsiblePerson?: string;
  /** Pre-assessment medication list or notes. This seeds assessment.medications_at_intake. */
  currentMedications?: string;
  /** @deprecated Legacy Allo-era narrative. New interview answers belong to assessment records. */
  interview?: string;
  conserved?: "yes" | "no" | "";
  fieldSources?: Partial<Record<ReferralCanvasFieldKey, string>>;
  phone: string;
  email: string;
  referrerName?: string;
  payer: string;
  packetId?: string;
  packetStatus?: PacketStatusResponse["status"];
  packetFields?: ExtractedField[];
  packetReadiness?: PacketFieldsResponse["ehr_readiness"];
  packetCompleteness?: PacketFieldsResponse["packet_completeness"];
  packetMessage?: string;
  /** Explicit, audited authorization to complete intake from the chart while source files remain outstanding. */
  manualIntakeAuthorization?: ManualIntakeAuthorization;
  /** @deprecated Legacy embedded assessment projection. Canonical assessments use the assessment store. */
  assessment?: AssessmentProfile;
  assessmentDocumentName?: string;
  assessmentDocumentSizeBytes?: number;
  assessmentMessage?: string;
  requirements?: AdmissionRequirement[];
  /** Completed ordinary document uploads for the durable local-store adapter. */
  additionalDocuments?: Array<{ id: string; name: string; uploadedAt: string }>;
  /** Synchronized decision projection. PostgreSQL stores the authoritative row separately. */
  admissionDecision?: AdmissionDecision;
  /** Prior decisions retained when a denial is explicitly reopened. */
  admissionDecisionHistory?: AdmissionDecision[];
  /** A later placement outcome; the accepted decision and sent handoff remain historical evidence. */
  placementCancellation?: PlacementCancellation;
  admissionFlow?: AdmissionFlowTracking;
  /** Latest assessor recommendation. The supervisor's decision remains authoritative. */
  assessmentRecommendation?: AssessmentRecommendation;
  /** Latest durable supervisor review projection. PostgreSQL stores the authoritative row separately. */
  assessmentReview?: AssessmentReview;
  /** Local-store history for immutable review submissions and outcomes. */
  assessmentReviewHistory?: AssessmentReview[];
  /** Pipeline-owned handoff state. This never represents an EHR write unless status is sent. */
  ehrHandoff?: EhrHandoffRecord;
};

export type ReferralCreateInput = Omit<Referral, "id" | "version" | "sectionVersions" | "updatedBy">;
export type ReferralPatch = Partial<Omit<Referral, "id" | "version" | "clientId" | "sectionVersions" | "updatedBy">>;

export type ReferralFile = {
  originalName?: string;
  id: string;
  name: string;
  category: "Referral packet" | "Face sheet" | "Assessment" | "Medication list" | "TB test" | "Admission agreement" | "Conservatorship" | "LIC 602" | "LIC 601/603" | "Provider form" | "Payer verification" | "Responsible party" | "Other";
  referralId: number | null;
  clientId?: string;
  canonicalClientId?: string;
  referralName: string;
  community: PipelineCommunity | "";
  owner?: string;
  uploadedAt: string;
  sizeBytes?: number;
  status: "Uploaded" | "Reviewed";
  contentType?: string;
  previewStatus: "pending" | "processing" | "ready" | "failed" | "unavailable";
  pageCount?: number;
  previewUrl?: string;
  downloadUrl?: string;
  thumbnailUrl?: string;
  sourceSystem?: "pipeline" | "alamo_platform" | "allo" | "import";
  identityStatus?: "linked" | "candidate" | "unmatched";
};
