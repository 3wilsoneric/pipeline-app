"use client";

import { normalizeClientName } from "@/lib/pipeline/client-identity-presentation.mjs";

import HistoricalAdmissionPanel from "./HistoricalAdmissionPanel";
import { startEditingPresenceSession } from "./editing-presence-session";

import { usePersonaSwitchSave } from "@/lib/demo/persona-switch-save";
import ReferralHandoffContacts from "./ReferralHandoffContacts";
import { useHandoffRecipients } from "./useHandoffRecipients";
import FeedbackCue from "@/components/pipeline/FeedbackCue";

import { useCallback, useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState, type CSSProperties, type Dispatch, type FocusEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type SetStateAction } from "react";
import {
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  CircleAlert,
  FolderOpen,
  GripVertical,
  History,
  LoaderCircle,
  Plus,
  RefreshCw,
  Trash2,
  UploadCloud,
  X,
} from "lucide-react";

import { pipelineCommunities, type PipelineCommunity } from "@/lib/pipeline/community-config";
import { assumedAdmissionDate, getPlannedAdmissionDate, handoffWorkspaceView } from "@/lib/pipeline/admission-lifecycle";
import { DUE_AWAITING_CENSUS_LABEL } from "@/lib/pipeline/admission-confirmation";
import { formatProfileDate } from "@/lib/pipeline/client-profile-presentation";
import { workflowStatusLabels } from "@/lib/pipeline/workflow-status";
import { formatPhoneForEntry } from "@/lib/pipeline/phone-display";
import {
  californiaCountyOptions,
  isImportedWorkspace,
  isInternalWorkspaceTag,
  displayWorkspaceSource,
} from "@/lib/pipeline/workspace-presentation";
import PacketExtractionReview from "@/components/pipeline/PacketExtractionReview";
import { usePacketExtraction } from "@/components/pipeline/use-packet-extraction";
import { useIntakeFileExtraction } from "@/components/pipeline/use-intake-file-extraction";
import { IntakeExtractionProgress, IntakeSuggestionLabel } from "@/components/pipeline/IntakeExtractionProgress";
import AssessmentWorkspace, { assessmentOpenLabel } from "@/components/pipeline/AssessmentWorkspace";
import AssessmentChartWorkspace from "@/components/pipeline/AssessmentChartWorkspace";
import PipelineIllustration from "@/components/pipeline/PipelineIllustration";
import ReferralWorkflowPanel from "@/components/pipeline/ReferralWorkflowPanel";
import { usePipelineShell } from "@/components/pipeline/pipeline-shell-context";
import TransferredWorkspaceChart from "@/components/pipeline/TransferredWorkspaceChart";
import StartReferralFromChart from "@/components/pipeline/StartReferralFromChart";
import { ClientChartFrame, ChartBand } from "@/components/pipeline/ClientMedicalChart";
import folderStyles from "./ClientFolder.module.css";
import { usePhoneAssessment } from "./use-phone-layout";
import { ClientNotesButton } from "@/components/pipeline/ClientNotes";
import workspaceFolderStyles from "./ReferralWorkspaceFolder.module.css";
import intakeFormStyles from "./ReferralIntakeForm.module.css";
import { assessmentProgressLabel, assessmentReviewLabel, type AssessmentListResponse, type PipelineAssessmentRecord } from "@/lib/assessment/assessment-records";
import { hasActiveAssessmentSchedule } from "@/components/pipeline/assessment-workspace-state";
import DeleteWorkspaceDialog from "@/components/pipeline/DeleteWorkspaceDialog";
import ActionDetailDialog from "@/components/pipeline/ActionDetailDialog";
import DuplicateReferralReviewDialog, {
  type ReferralDuplicateReview,
} from "@/components/pipeline/DuplicateReferralReviewDialog";
import ReferralActivityPanel from "@/components/pipeline/ReferralActivityPanel";
import ReferralDocumentUpload from "./ReferralDocumentUpload";
import { validateReferralDocumentFiles, type LabeledReferralFile } from "@/lib/pipeline/referral-document-labels";
import type {
  Referral,
  ReferralFile,
  ReferralCanvasFieldKey,
  ReferralSection,
  RequirementType,
} from "@/lib/pipeline/referral-types";
import { canEditWorkspace, canModifyReferral, isUnassignedOwner } from "@/lib/pipeline/referral-ownership";
import type { ReferralCreateInput, ReferralPatch } from "@/lib/pipeline/referral-store";
import {
  fetchCurrentPipelineUser,
  fetchPipelineJson,
  usePipelineDataGeneration,
  PipelineApiError,
  type PipelineCurrentUser,
} from "@/lib/auth/authenticated-fetch";
import { recordRecentDestination } from "@/lib/pipeline/recent-destinations";
import { formatClientIdentityTitle } from "@/lib/pipeline/client-identity-presentation.mjs";
import {
  clearServerReferralDraft,
  loadServerReferralDraft,
  saveServerReferralDraft,
  type ReferralRecoveryDraftKey,
  usesServerReferralDrafts,
} from "@/lib/pipeline/referral-draft-recovery";
import {
  type PipelineReferralDraft,
} from "@/lib/pipeline/user-workspace-state-types";
import {
  clearLocalReferralRecovery,
  loadLocalReferralRecovery,
  referralRecoveryPrincipal,
  saveLocalReferralRecovery,
  type ReferralLocalRecovery,
} from "@/lib/pipeline/referral-local-recovery";
import { forgetVolatileReferralRecovery, registerReferralEditor, rememberVolatileReferralRecovery, volatileReferralRecovery } from "@/lib/pipeline/volatile-recovery";
import { isActiveOtherRecoverySession } from "@/lib/offline/offline-assessment-store";
import { createDefaultAdmissionRequirements } from "@/lib/pipeline/workflow-records";
import type { ReferralChangeSnapshot, ReferralPresenceView } from "@/lib/pipeline/collaboration-types";
import { getReferralPatchSections, normalizeReferralSectionVersions } from "@/lib/pipeline/referral-sections";
import { documentCategoryForRequirement } from "@/lib/pipeline/document-requirements";
import type { WorkspaceMember } from "@/lib/pipeline/workspace-members";
import {
  referralDocumentAutofillEnabled,
  maxUploadFileBytes,
  type ExtractedField,
  type PacketFieldsResponse,
  type ReviewFieldResponse,
} from "@/lib/extraction/contracts";
import type { TrainingAssessmentMode } from "@/lib/training/mock-assessment";
import { toPipelinePath } from "@/lib/pipeline/base-path";
import { workspaceCanvasCacheTtlMs } from "@/lib/pipeline/client-navigation";
import type { AssessmentToolSection } from "@/lib/assessment/assessment-tool-schema";
import {
  createMutationId,
  hashPacket,
  uploadReferralPacket,
  uploadReferralSupportingDocument,
  type InitialDocumentCategory,
} from "@/lib/pipeline/referral-packet-upload";
import {
  extractedCanvasFieldKeys,
  intakePreviewSuggestions,
  populateFormFromExtraction,
  type IntakeFieldSuggestion,
  type ReferralCanvasDirtyKey,
  type ReferralCanvasPacketField,
} from "@/lib/pipeline/referral-canvas-extraction";
import {
  buildReferralCanvasCreateInput,
  buildReferralCanvasPatch,
  canRebaseReferralCanvasPatch,
  isPersistedCanvasFieldKey,
  persistedCanvasFieldKeys,
  referralCanvasValue,
  type PersistedCanvasFieldKey,
} from "@/lib/pipeline/referral-canvas-persistence";
import {
  canvasDraftStorageKey,
  readCanvasSessionDraft,
  captureReferralSaveSnapshot,
  currentDraftValues,
  draftKeySignature,
  hasPendingDocumentUploads,
  mergePendingDocumentNames,
  normalizeTags,
  reconcileSavedDirtyKeys,
  referralDraftSaveStatus,
  referralSaveStatus,
  type ReferralSaveSnapshot,
  type DraftValueSnapshot,
} from "@/components/pipeline/referral-canvas-save-state";
import type { AssessmentEntryAction, PipelineWorkspaceLocation } from "@/lib/pipeline/work-continuity";
import type { ReferralChartEditField } from "@/lib/pipeline/client-chart-context";
import ReferralContactsCard from "@/components/pipeline/ReferralContactsCard";
import AssignedWorkButton from "@/components/pipeline/AssignedWorkButton";
import ContactDirectorySuggestion from "@/components/pipeline/ContactDirectorySuggestion";
import { ageFromCalendarDate, calendarToday, normalizeCalendarDate } from "@/lib/pipeline/calendar-date";
import { stringLimits } from "@/lib/pipeline/referral-validation";
import { useDesignV2 } from "@/components/design/DesignSwitch";

type FieldKey = ReferralCanvasFieldKey;

type PacketField = ReferralCanvasPacketField;

const fileChartRefreshWarning = "The file change was saved. Reload to update the chart if it does not refresh.";

type PacketFieldReviewResult = ReviewFieldResponse & {
  packet_fields?: PacketFieldsResponse;
  referral?: Referral;
  projection_status?: "synchronized" | "not_linked";
};

type Requirement = {
  id: string;
  label: string;
  type: RequirementType;
};

type ReferralPacketCanvasProps = {
  referral?: {
    id: number;
    name?: string;
    community?: string;
  };
  newDraftKey?: `new-${string}`;
  initialWorkspaceStage?: WorkspaceStageName;
  initialWorkspaceLocation?: PipelineWorkspaceLocation;
  assessmentEntryAction?: AssessmentEntryAction;
  onAssessmentEntryHandled?: () => void;
  resumeWorkflowOnOpen?: boolean;
  trainingAssessmentMode?: TrainingAssessmentMode;
  trainingAssessmentSection?: AssessmentToolSection;
  trainingIntakeMode?: boolean;
  onReferralSaved?: (referral: Pick<Referral, "id" | "name" | "community">) => void;
  onReferralDeleted?: () => void;
  onWorkspaceStageChange?: (stage: WorkspaceStageName) => void;
  onWorkspaceLocationChange?: (location: PipelineWorkspaceLocation, reflectRoute?: boolean) => void;
  onOpenProfile?: (canonicalClientId: string) => void;
  onOpenAssignedWork?: () => void;
};

type DirtyDraftKey = ReferralCanvasDirtyKey;

type CanvasSessionDraft = PipelineReferralDraft;

type InitialPacketSelectionResult =
  | { accepted: false; error?: string }
  | { accepted: true; file: File };

type RemoteFieldConflict = {
  key: DirtyDraftKey;
  label: string;
  localValue: string;
  remoteValue: string;
};

type RemoteChange = {
  referral: Referral;
  updatedBy: string;
  conflicts: RemoteFieldConflict[];
};

type ExtractionReviewConflict = {
  field: ExtractedField;
  attemptedValue: string;
  latestValue: string;
};

type WorkspaceStage = 1 | 2 | 3;
type WorkspaceView = WorkspaceStage | "workflow" | "email" | "files" | "activity";
type WorkspaceStep = { page: WorkspaceStage | "workflow" | "email"; label: string };
type WorkspaceStageName = "intake" | "assessment" | "chart";

const packetSteps: ReadonlyArray<{ page: WorkspaceStage; label: string }> = [
  { page: 1, label: "Intake" },
] as const;

const savedWorkspaceSteps: ReadonlyArray<WorkspaceStep> = [
  { page: 3, label: "Chart" },
  { page: 2, label: "Assessment" },
  { page: "workflow", label: "Decision" },
  { page: "email", label: "Handoff" },
];

const importedWorkspaceSteps: ReadonlyArray<{ page: WorkspaceStage; label: string }> = [
  { page: 1, label: "Chart" },
] as const;

function mutableReferralId(loadedReferral: Referral | null, routeReferralId?: number, readOnly = false) {
  if (readOnly || !loadedReferral || loadedReferral.id !== routeReferralId || loadedReferral.workspaceStatus === "historical") return null;
  return routeReferralId;
}

function isWorkspacePermissionReadOnly(referral: Referral | null, viewer: PipelineCurrentUser | null, trainingMode?: TrainingAssessmentMode) {
  if (!referral || trainingMode) return false;
  return !viewer?.id || !canModifyReferral(referral, { ...viewer, id: viewer.id });
}

function IntakeEditScope({ readOnly, accessError, accessChecking, children }: { readOnly: boolean; accessError: string; accessChecking: boolean; children: React.ReactNode }) {
  return <>
    {!accessError && !accessChecking && readOnly ? <p role="status" className="mb-4 text-sm font-bold text-[#595959]">Sign in with an approved Pipeline account to make changes.</p> : null}
    <fieldset disabled={readOnly} className="min-w-0" onDropCapture={readOnly ? (event) => { event.preventDefault(); event.stopPropagation(); } : undefined}>
      {children}
    </fieldset>
  </>;
}

function visibleWorkspacePage(
  activePage: WorkspaceView,
  steps: ReadonlyArray<WorkspaceStep>,
): WorkspaceView {
  // Intake remains the detail editor inside the saved chart, not another tab.
  if (activePage === 1 && steps.some((step) => step.page === 3)) return 1;
  if (activePage === "workflow" && !steps.some((step) => step.page === "workflow")) return steps.some((step) => step.page === 2) ? 2 : 1;
  if (typeof activePage !== "number" || steps.some((step) => step.page === activePage)) return activePage;
  return steps[0]?.page ?? 1;
}

function showWorkspaceEditingControls(trainingAssessmentMode: TrainingAssessmentMode | undefined, readOnly: boolean) {
  return !trainingAssessmentMode && !readOnly;
}

function showWorkspaceTrashControl(referral: Referral | null, canSupervise: boolean, readOnly: boolean) {
  return Boolean(referral && canSupervise && !readOnly);
}

export const initialFields: Record<FieldKey, PacketField> = {
  name: { label: "NAME", value: "", placeholder: "Client name" },
  gender: { label: "GENDER", value: "", placeholder: "" },
  age: { label: "AGE", value: "", placeholder: "" },
  dob: { label: "DOB", value: "", placeholder: "M/D/YYYY" },
  ssn: { label: "SSN", value: "", placeholder: "" },
  owner: { label: "Owner (@name):", value: "", placeholder: "Assign owner" },
  referralReceived: {
    label: "Referral received:",
    value: "",
    placeholder: "M/D/YYYY",
  },
  admissionDate: {
    label: "Admission date:",
    value: "",
    placeholder: "M/D/YYYY",
  },
  community: { label: "Community:", value: "", placeholder: "Select community" },
  county: { label: "County:", value: "", placeholder: "Select county" },
  referent: { label: "Referent:", value: "", placeholder: "Facility or referring provider" },
  responsiblePerson: {
    label: "Responsible Person:",
    value: "",
    placeholder: "",
  },
  phone: { label: "Referrer phone:", value: "", placeholder: "Phone number" },
  email: { label: "Referrer email:", value: "", placeholder: "Email address" },
  referrerName: { label: "Referrer name:", value: "", placeholder: "Name" },
  summary: {
    label: "Summary",
    value: "",
    placeholder: "Referral summary",
  },
  currentMedications: {
    label: "Medication history",
    value: "",
    placeholder: "List all past and current medications, one per line.",
  },
};

const genderOptions = ["Male", "Female", "Non-binary", "Unknown", "Other"] as const;

const visibleChartFieldKeys: readonly FieldKey[] = [
  "name",
  "gender",
  "dob",
  "ssn",
  "owner",
  "referralReceived",
  "community",
  "county",
  "referent",
  "responsiblePerson",
  "referrerName",
  "phone",
  "email",
];

const requirements: Requirement[] = [
  {
    id: "medication-list",
    label: "Signed Medication List",
    type: "medication_list",
  },
  {
    id: "conservatorship",
    label: "Letters of Conservatorship (if applicable)",
    type: "conservatorship_document",
  },
  {
    id: "admission-agreement",
    label: "Signed Admission Agreement + LIC Forms",
    type: "signed_admission_agreement",
  },
  {
    id: "lic-602",
    label: "LIC602",
    type: "lic_602",
  },
  {
    id: "tb-test",
    label: "TB Test-Results",
    type: "tb_test",
  },
  {
    id: "lic-601-603",
    label: "LIC 601 & LIC 603",
    type: "lic_601_603",
  },
];

const attachments: Requirement[] = [
  { id: "provider-form", label: "Provider Form", type: "provider_form" },
  { id: "face-sheet", label: "Face Sheet", type: "face_sheet" },
];

function hasRememberedAssessmentWork(location: PipelineWorkspaceLocation | undefined) {
  return Boolean(location?.assessmentDialog || location?.assessmentMode === "prepare" || location?.assessmentMode === "interview");
}

const interviewRailKey = "pipeline:interview-rail";
const defaultInterviewRailWidth = 188;
const maxInterviewRailWidth = 300;

export default function ReferralPacketCanvas({
  referral,
  newDraftKey,
  initialWorkspaceStage = "intake",
  initialWorkspaceLocation,
  assessmentEntryAction,
  onAssessmentEntryHandled,
  resumeWorkflowOnOpen = false,
  trainingAssessmentMode,
  trainingAssessmentSection,
  trainingIntakeMode = false,
  onReferralSaved,
  onReferralDeleted,
  onWorkspaceStageChange,
  onWorkspaceLocationChange,
  onOpenProfile = () => undefined,
  onOpenAssignedWork,
}: ReferralPacketCanvasProps = {}) {
  const designV2 = useDesignV2();
  const dataGeneration = usePipelineDataGeneration();
  const phone = usePhoneAssessment();
  const [fields, setFields] = useState<Record<FieldKey, PacketField>>(() => ({
    ...initialFields,
    name: { ...initialFields.name, value: referral?.name ?? "" },
    referralReceived: { ...initialFields.referralReceived, value: referral?.id ? "" : calendarToday() },
  }));
  const [conserved, setConserved] = useState<"yes" | "no" | "">("");
  const [documents, setDocuments] = useState<Record<string, string>>({});
  const [documentChecklistOpen, setDocumentChecklistOpen] = useState(false);
  const documentChecklistId = useId();
  const [pendingDocuments, setPendingDocuments] = useState<Record<string, File>>({});
  const [additionalFiles, setAdditionalFiles] = useState<LabeledReferralFile[]>([]);
  const [workspaceFiles, setWorkspaceFiles] = useState<ReferralFile[]>([]);
  const [workspaceFilesLoading, setWorkspaceFilesLoading] = useState(Boolean(referral?.id));
  const [workspaceFilesError, setWorkspaceFilesError] = useState("");
  const [workspaceFilesRevision, setWorkspaceFilesRevision] = useState(0);
  const [uploadingDocumentIds, setUploadingDocumentIds] = useState<Set<string>>(() => new Set());
  const [initialPacket, setInitialPacket] = useState<File | null>(null);
  const [initialPacketCategory, setInitialPacketCategory] = useState<InitialDocumentCategory>("face_sheet");
  const [tagsInput, setTagsInput] = useState("");
  const routedWorkspaceLocation = initialWorkspaceLocationOrStage(initialWorkspaceLocation, initialWorkspaceStage);
  const lastAssessmentSectionRef = useRef(routedWorkspaceLocation.assessmentSection);
  const lastAssessmentQuestionRef = useRef(routedWorkspaceLocation.assessmentQuestion);
  const lastAssessmentLocationRef = useRef<PipelineWorkspaceLocation>(routedWorkspaceLocation.view === "assessment"
    ? { ...routedWorkspaceLocation, assessmentMode: routedWorkspaceLocation.assessmentMode === "review" ? undefined : routedWorkspaceLocation.assessmentMode }
    : { view: "assessment" });
  const [activePage, setActivePage] = useState<WorkspaceView>(workspacePageForLocation(routedWorkspaceLocation, referral?.id));
  const [assessmentVisitedReferral, setAssessmentVisitedReferral] = useState<number | undefined>();
  // The interview rail can be dragged like the Current information divider; remember its width on this device.
  const [interviewRailWidth, setInterviewRailWidth] = useState(defaultInterviewRailWidth);
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(interviewRailKey);
      if (saved === "shown") setInterviewRailWidth(defaultInterviewRailWidth);
      else if (saved === "tucked") setInterviewRailWidth(0);
      else if (saved && saved !== "tucked") {
        const width = Number(saved);
        if (Number.isFinite(width) && width >= 0 && width <= maxInterviewRailWidth) setInterviewRailWidth(width);
      }
    } catch { /* storage unavailable: keep the Chart step reachable */ }
  }, []);
  const interviewRailShown = interviewRailWidth > 0;
  const commitInterviewRailWidth = (width: number) => {
    const next = width < 80 ? 0 : Math.min(maxInterviewRailWidth, Math.max(160, Math.round(width)));
    setInterviewRailWidth(next);
    try { window.localStorage.setItem(interviewRailKey, String(next)); } catch { /* not remembered */ }
  };
  const dragInterviewRail = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const handle = event.currentTarget;
    const startX = event.clientX;
    const startWidth = interviewRailWidth;
    handle.setPointerCapture(event.pointerId);
    const move = (moveEvent: PointerEvent) => commitInterviewRailWidth(startWidth + moveEvent.clientX - startX);
    const end = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", end);
      handle.removeEventListener("pointercancel", end);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", end);
    handle.addEventListener("pointercancel", end);
  };
  // Kept-mounted steps: the element the assessment editor draws the Chart into.
  const [chartSlot, setChartSlot] = useState<HTMLElement | null>(null);
  const [chartReferenceSource, setChartReferenceSource] = useState<HTMLDivElement | null>(null);

  const [decisionVisitedReferral, setDecisionVisitedReferral] = useState<number | undefined>();
  const [filesVisitedReferral, setFilesVisitedReferral] = useState<number | undefined>();
  const [decisionSaveState, setDecisionSaveState] = useState<{ referralId?: number; pending: number; failed: number }>({ pending: 0, failed: 0 });
  const [assessmentSaveState, setAssessmentSaveState] = useState<{ referralId?: number; assessmentId?: string; dirty: boolean; error: boolean; pendingOfflineSaves: number; appointmentDraft: boolean; appointmentSaving: boolean }>({ dirty: false, error: false, pendingOfflineSaves: 0, appointmentDraft: false, appointmentSaving: false });
  const [assessmentSummary, setAssessmentSummary] = useState<{
    captured: number;
    total: number;
    status: string;
    assessmentId?: string;
    scheduledStartAt?: string | null;
    scheduleStatus?: PipelineAssessmentRecord["schedule_status"];
    startedAt?: string | null;
    signedAt?: string | null;
  }>({
    captured: 0,
    total: 52,
    status: "not_started",
  });
  const [entryAssessment, setEntryAssessment] = useState<PipelineAssessmentRecord | null>();
  const entryResolvedRef = useRef(false);
  const publishedAssessmentSectionRef = useRef<AssessmentToolSection | undefined>(undefined);
  const [emailSending, setEmailSending] = useState(false);
  const [emailFinishing, setEmailFinishing] = useState(false);
  const emailSendingRef = useRef(false);
  const workspaceNavigationIntentRef = useRef(0);
  const assessmentNavigationRef = useRef<((destination?: "email") => Promise<void>) | null>(null);
  const [decisionReviewTarget, setDecisionReviewTarget] = useState<HTMLDivElement | null>(null);
  const assessmentExitRef = useRef<(() => Promise<void>) | null>(null);
  const decisionExitRef = useRef<(() => Promise<void>) | null>(null);
  const placementExitRef = useRef<(() => Promise<void>) | null>(null);
  const preserveIntakeBeforeNavigationRef = useRef<() => Promise<void>>(async () => undefined);
  const [savedAt, setSavedAt] = useState(referral?.id ? "Loading referral..." : "Draft");
  const [loadedReferral, setLoadedReferral] = useState<Referral | null>(null);
  const handoff = useHandoffRecipients(activeReferralId(loadedReferral, referral), fields.community.value);
  const leaveHandoff = handoff.leave;
  const { beforeNavigationRef, assessmentFocused, setAssessmentFocused } = usePipelineShell();
  // Keep the shell stable for the whole folder, not just while its assessment is mounted.
  useLayoutEffect(() => {
    setAssessmentFocused(true);
    return () => setAssessmentFocused(false);
  }, [setAssessmentFocused]);
  useEffect(() => {
    const waitForDelivery = async () => {
      if (emailSendingRef.current) throw new Error("Wait for the email delivery result before leaving.");
      await preserveIntakeBeforeNavigationRef.current();
      await leaveHandoff();
      await assessmentExitRef.current?.();
      await decisionExitRef.current?.();
      await placementExitRef.current?.();
    };
    beforeNavigationRef.current = waitForDelivery;
    return () => {
      if (beforeNavigationRef.current === waitForDelivery) beforeNavigationRef.current = null;
    };
  }, [beforeNavigationRef, emailSending, leaveHandoff]);
  const extraction = usePacketExtraction(extractionPacketId(loadedReferral));
  const intakeExtraction = useIntakeFileExtraction();
  const [dismissedSuggestionKeys, setDismissedSuggestionKeys] = useState<Set<FieldKey>>(() => new Set());
  const { start: startIntakeExtraction, reset: resetIntakeExtraction } = intakeExtraction;
  useEffect(() => {
    resetIntakeExtraction();
    setDismissedSuggestionKeys(new Set());
  }, [newDraftKey, referral?.id, resetIntakeExtraction]);
  const serverDraftsEnabled = usesServerReferralDrafts() && !trainingIntakeMode;
  const [draftRecoveryLoading, setDraftRecoveryLoading] = useState(true);
  const [referralLoadRetry, setReferralLoadRetry] = useState(0);
  const [isSaving, setIsSaving] = useState(false);
  const [createdWorkspaceId, setCreatedWorkspaceId] = useState<number | null>(null);
  const [showCreationHandoff, setShowCreationHandoff] = useState(routedWorkspaceLocation.workspaceDialog === "created");
  const creationHandoffPendingRef = useRef(false);
  useEffect(() => {
    if (!showCreationHandoff || activePage !== 3 || !referral?.id || initialWorkspaceLocation?.workspaceDialog === "created") return;
    onWorkspaceLocationChange?.({ view: "chart", workspaceDialog: "created" });
  }, [showCreationHandoff, activePage, referral?.id, initialWorkspaceLocation?.workspaceDialog, onWorkspaceLocationChange]);
  const [scheduleRequested, setScheduleRequested] = useState(false);
  const [preparingReferralId, setPreparingReferralId] = useState<number | null>(null);
  const [reviewBusyFieldKey, setReviewBusyFieldKey] = useState<string>();
  const [isBulkReviewing, setIsBulkReviewing] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [deleteError, setDeleteError] = useState("");
  const [recoveredDraftAt, setRecoveredDraftAt] = useState("");
  const [recoveredPacketName, setRecoveredPacketName] = useState("");
  const [dirtyKeys, setDirtyKeys] = useState<Set<DirtyDraftKey>>(() => new Set());
  const [remoteChange, setRemoteChange] = useState<RemoteChange | null>(null);
  const [extractionConflict, setExtractionConflict] = useState<ExtractionReviewConflict | null>(null);
  const [presence, setPresence] = useState<ReferralPresenceView[]>([]);
  const [members, setMembers] = useState<WorkspaceMember[]>([]);
  const [membersError, setMembersError] = useState("");
  const [membersRetry, setMembersRetry] = useState(0);
  const [canSupervise, setCanSupervise] = useState(false);
  const [viewer, setViewer] = useState<PipelineCurrentUser | null>(null);
  const [accessError, setAccessError] = useState("");
  const [accessChecking, setAccessChecking] = useState(true);
  const [accessRetry, setAccessRetry] = useState(0);
  const [ownerPrincipalId, setOwnerPrincipalId] = useState("");
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [duplicateReview, setDuplicateReview] = useState<ReferralDuplicateReview | null>(null);
  const [saveAlert, setSaveAlert] = useState("");
  const [pendingOwnerChange, setPendingOwnerChange] = useState<{ principalId: string; displayName: string } | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const permissionReadOnly = Boolean(!trainingAssessmentMode && (accessError || accessChecking))
    || Boolean(referral?.id && loadedReferral?.id !== referral.id)
    || isWorkspacePermissionReadOnly(loadedReferral, viewer, trainingAssessmentMode);
  const editableReferralId = mutableReferralId(loadedReferral, referral?.id, permissionReadOnly);
  const canvasRef = useRef<HTMLDivElement>(null);
  const loadedReferralRef = useRef<Referral | null>(null);
  const fieldsRef = useRef(fields);
  const tagsInputRef = useRef(tagsInput);
  const documentsRef = useRef(documents);
  const pendingDocumentsRef = useRef(pendingDocuments);
  const additionalFilesRef = useRef(additionalFiles);
  const initialPacketRef = useRef(initialPacket);
  const conservedRef = useRef(conserved);
  const dirtyKeysRef = useRef(dirtyKeys);
  const isSavingRef = useRef(isSaving);
  const draftRevisionRef = useRef(0);
  const confirmedRecoveryRef = useRef<{ reference: ReferralRecoveryDraftKey; revision: number } | null>(null);
  const localRecoveryAttemptRef = useRef<{ reference: ReferralRecoveryDraftKey; revision: number; promise: Promise<void> } | null>(null);
  const recoveryPrincipalRef = useRef("");
  const retryCanonicalIntakeRef = useRef(false);
  const retryCanonicalIntakeRunningRef = useRef(false);
  const creationMutationIdRef = useRef(newReferralCreationMutationId(newDraftKey));
  const creationRequestRef = useRef<string | undefined>(undefined);
  const promotionBaseValuesRef = useRef<Partial<Record<DirtyDraftKey, string>>>({});
  const patchMutationIdsRef = useRef(new Map<string, string>());
  const deleteMutationIdRef = useRef(createMutationId());
  const ownerPrincipalIdRef = useRef(ownerPrincipalId);
  const lastFocusRef = useRef<FieldKey | undefined>(initialIntakeFocus(routedWorkspaceLocation));
  const chartEditTargetRef = useRef<ReferralChartEditField | null>(null);
  // The chart edit control that opened intake, so Done returns to it.
  const chartReturnRef = useRef<{ label: string; index: number } | null>(null);
  const lastChartEditControlRef = useRef<HTMLElement | null>(null);
  const locallyFocusedFieldRef = useRef<FieldKey | undefined>(undefined);
  useWorkspaceLocationRouting(referral?.id, newDraftKey, routedWorkspaceLocation, setActivePage);
  const defaultOwnerRef = useRef<{ principalId: string; displayName: string } | null>(null);
  const handoffReasonRef = useRef("");
  const draftBaseVersionRef = useRef<number | undefined>(undefined);
  const draftBaseValuesRef = useRef<Partial<Record<DirtyDraftKey, string>>>({});
  const recoveryDraftReferenceRef = useRef<ReferralRecoveryDraftKey>(referralRecoveryDraftReference(referral?.id, newDraftKey));
  useEffect(() => registerReferralEditor(loadedReferral?.id ?? referral?.id ?? newDraftKey), [loadedReferral?.id, newDraftKey, referral?.id]);
  const initialPacketCategoryRef = useRef(initialPacketCategory);
  const persistRecoveryDraftRef = useRef<() => void>(() => undefined);
  const persistRecoveryDraftWithStatusRef = useRef<() => void>(() => undefined);
  const intakeSaveQueueRef = useRef<Promise<unknown>>(Promise.resolve());
  const fileUploadQueueRef = useRef<Promise<unknown>>(Promise.resolve());
  const deletedFileIdsRef = useRef(new Set<string>());
  const focusedCellRef = useRef<{ key: DirtyDraftKey; signature: string } | null>(null);
  const intakeIdleTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(intakeIdleTimerRef.current), []);

  useEffect(() => {
    loadedReferralRef.current = loadedReferral;
  }, [loadedReferral]);

  useEffect(() => {
    fieldsRef.current = fields;
  }, [fields]);

  useEffect(() => {
    tagsInputRef.current = tagsInput;
  }, [tagsInput]);

  useEffect(() => {
    documentsRef.current = documents;
  }, [documents]);

  useEffect(() => {
    pendingDocumentsRef.current = pendingDocuments;
  }, [pendingDocuments]);

  useEffect(() => {
    additionalFilesRef.current = additionalFiles;
  }, [additionalFiles]);

  useEffect(() => {
    const referralId = loadedReferral?.id;
    if (!referralId) return;
    const controller = new AbortController();
    setWorkspaceFilesLoading(true);
    setWorkspaceFilesError("");
    loadWorkspaceFileInventory(referralId, controller.signal)
      .then((files) => { if (!controller.signal.aborted) setWorkspaceFiles(files.filter((file) => !deletedFileIdsRef.current.has(file.id))); })
      .catch(() => {
        if (!controller.signal.aborted) setWorkspaceFilesError(deletedFileIdsRef.current.size > 0
          ? "The file was deleted, but the file list could not be refreshed."
          : "The file list could not be loaded.");
      })
      .finally(() => { if (!controller.signal.aborted) setWorkspaceFilesLoading(false); });
    return () => controller.abort();
  }, [loadedReferral?.id, loadedReferral?.sectionVersions?.documents, loadedReferral?.sectionVersions?.workflow, workspaceFilesRevision]);

  useEffect(() => {
    const refreshDocuments = (event: Event) => {
      const detail = (event as CustomEvent<{ referralId: number; refreshChart?: boolean; deletedFileId?: string }>).detail;
      if (detail?.referralId !== loadedReferralRef.current?.id) return;
      const id = loadedReferralRef.current!.id;
      if (detail.deletedFileId) {
        deletedFileIdsRef.current.add(detail.deletedFileId);
        setWorkspaceFiles((files) => files.filter((file) => file.id !== detail.deletedFileId));
      } else deletedFileIdsRef.current.clear();
      setWorkspaceFilesRevision((revision) => revision + 1);
      if (detail.refreshChart === false) return;
      void fetchPipelineJson<{ referral: Referral }>(`/api/referrals/${id}/canvas`, { cache: "no-store" }).then((result) => {
        const current = loadedReferralRef.current;
        if (current?.id !== id) return;
        const latest = (current.version ?? 1) > (result.referral.version ?? 1) ? current : result.referral;
        loadedReferralRef.current = latest;
        setLoadedReferral(latest);
        const next = mergePendingDocumentNames(documentsFromReferral(latest), pendingDocumentsRef.current);
        documentsRef.current = next;
        setDocuments(next);
        setSaveAlert((alert) => alert === fileChartRefreshWarning ? "" : alert);
      }).catch(() => {
        if (loadedReferralRef.current?.id === id) setSaveAlert(fileChartRefreshWarning);
      });
    };
    window.addEventListener("pipeline:documents-changed", refreshDocuments);
    return () => window.removeEventListener("pipeline:documents-changed", refreshDocuments);
  }, []);

  useEffect(() => {
    initialPacketRef.current = initialPacket;
    initialPacketCategoryRef.current = initialPacketCategory;
  }, [initialPacket, initialPacketCategory]);

  useEffect(() => {
    conservedRef.current = conserved;
  }, [conserved]);

  useEffect(() => {
    dirtyKeysRef.current = dirtyKeys;
  }, [dirtyKeys]);

  useEffect(() => {
    isSavingRef.current = isSaving;
  }, [isSaving]);

  useEffect(() => {
    ownerPrincipalIdRef.current = ownerPrincipalId;
  }, [ownerPrincipalId]);

  const referralWorkspaceId = activeReferralId(loadedReferral, referral);
  useEffect(() => {
    const referralId = referralWorkspaceId;
    if (!referralId) {
      setAssessmentSummary({ captured: 0, total: 52, status: "not_started" });
      return;
    }
    setAssessmentSummary({ captured: 0, total: 52, status: "not_started" });
    setEntryAssessment(undefined);
    let cancelled = false;
    fetchPipelineJson<AssessmentListResponse>(`/api/referrals/${referralId}/assessments`, { cache: "no-store" })
      .then((payload) => {
        if (cancelled) return;
        const assessment = payload.assessments[0];
        setEntryAssessment(assessment ?? null);
        if (!assessment) return;
        setAssessmentSummary({
          captured: 0,
          total: 52,
          status: assessment.status,
          assessmentId: assessment.assessment_id,
          scheduledStartAt: assessment.scheduled_start_at,
          scheduleStatus: assessment.schedule_status,
          startedAt: assessment.started_at,
          signedAt: assessment.signed_at,
        });
      })
      .catch(() => {
        // Workspace navigation remains usable if the assessment summary cannot be loaded.
        if (!cancelled) setEntryAssessment(null);
      });
    return () => {
      cancelled = true;
    };
  }, [referralWorkspaceId]);

  useEffect(() => {
    if (!resumeWorkflowOnOpen || entryResolvedRef.current || entryAssessment === undefined || !loadedReferral || draftRecoveryLoading) return;
    entryResolvedRef.current = true;
    // Never pull someone away after they have started editing or chosen a tab.
    if (dirtyKeysRef.current.size || locallyFocusedFieldRef.current) return;
    // A remembered preparation/interview task is unfinished work, including
    // revisiting answers after signing. Only completion sends it forward.
    if (hasRememberedAssessmentWork(initialWorkspaceLocation)) return;
    const view = handoffWorkspaceView(loadedReferral, { signedAt: entryAssessment?.signed_at, packetSentAt: entryAssessment?.meet_client_sent_at });
    if (!view) return;
    setActivePage(view);
    onWorkspaceLocationChange?.({ view });
  }, [resumeWorkflowOnOpen, entryAssessment, loadedReferral, draftRecoveryLoading, onWorkspaceLocationChange, initialWorkspaceLocation]);

  useEffect(() => {
    let cancelled = false;
    fetchPipelineJson<{ members: WorkspaceMember[]; current_principal_id: string }>("/api/members?scope=assessors", { cache: "no-store" }, { cacheTtlMs: 30_000 })
      .then((payload) => {
        if (cancelled) return;
        setMembersError("");
        setMembers(payload.members);
        const current = payload.members.find((member) => member.principal_id === payload.current_principal_id);
        defaultOwnerRef.current = current
          ? { principalId: current.principal_id, displayName: current.display_name }
          : null;
        if (!loadedReferralRef.current && !fieldsRef.current.owner.value.trim()) {
          if (current) {
            setOwnerPrincipalId(current.principal_id);
            setFields((fields) => ({ ...fields, owner: { ...fields.owner, value: current.display_name } }));
          }
        }
      })
      .catch(() => {
        if (!cancelled) setMembersError("The assessor list could not be loaded.");
      });
    return () => {
      cancelled = true;
    };
  }, [membersRetry]);

  useEffect(() => {
    let cancelled = false;
    fetchCurrentPipelineUser()
      .then(({ user }) => {
        if (!cancelled) {
          setAccessError("");
          setViewer(user ?? null);
          setCanSupervise(canEditWorkspace(user));
          setAccessChecking(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setViewer(null);
          setCanSupervise(false);
          setAccessError("Pipeline could not verify your access.");
          setAccessChecking(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [accessRetry]);

  const captureRecoveryDraft = (): CanvasSessionDraft | null => {
    const activeDirtyKeys = dirtyKeysRef.current;
    if (!workspaceHasQueuedChanges(activeDirtyKeys, pendingDocumentsRef.current, initialPacketRef.current, additionalFilesRef.current)) return null;
    return {
      schema: 1,
      savedAt: new Date().toISOString(),
      ...(draftBaseVersionRef.current ? { baseVersion: draftBaseVersionRef.current } : {}),
      ...(Object.keys(draftBaseValuesRef.current).length > 0 ? { baseValues: { ...draftBaseValuesRef.current } } : {}),
      dirtyKeys: [...activeDirtyKeys],
      creationRequest: creationRequestRef.current,
      ...(newDraftKey && Object.keys(promotionBaseValuesRef.current).length > 0
        ? { promotionBaseValues: promotionBaseValuesRef.current } : {}),
      fields: Object.fromEntries(
        persistedFieldKeys.map((key) => [key, {
          value: fieldsRef.current[key].value,
          ...(fieldsRef.current[key].sourceFile ? { sourceFile: fieldsRef.current[key].sourceFile } : {}),
        }]),
      ) as CanvasSessionDraft["fields"],
      conserved: conservedRef.current,
      tagsInput: tagsInputRef.current,
      documents: documentsRef.current,
      ...(lastFocusRef.current ? { lastFocus: lastFocusRef.current } : {}),
      ...(initialPacketRef.current ? { initialPacketName: initialPacketRef.current.name } : {}),
      initialPacketCategory: initialPacketCategoryRef.current,
    };
  };

  const preservePendingIntake = async (allowServerFallback = true) => {
    const draft = captureRecoveryDraft();
    if (!draft || trainingIntakeMode) return;
    const reference = recoveryDraftReferenceRef.current;
    const revision = draftRevisionRef.current;
    if (confirmedRecoveryRef.current?.reference === reference && confirmedRecoveryRef.current?.revision === revision) return;
    const recovery: ReferralLocalRecovery = {
      draft, ownerPrincipalId: ownerPrincipalIdRef.current,
      initialPacket: initialPacketRef.current,
      pendingDocuments: { ...pendingDocumentsRef.current }, additionalFiles: [...additionalFilesRef.current],
    };
    const principal = viewer?.id ?? await referralRecoveryPrincipal();
    recoveryPrincipalRef.current = principal;
    const attempt = localRecoveryAttemptRef.current;
    const local = attempt && attempt.reference === reference && attempt.revision === revision
      ? attempt.promise
      : (async () => {
        await saveLocalReferralRecovery(principal, reference, recovery);
      })();
    if (local !== attempt?.promise) {
      localRecoveryAttemptRef.current = { reference, revision, promise: local };
      void local.catch(() => {
        if (localRecoveryAttemptRef.current?.promise === local) localRecoveryAttemptRef.current = null;
      });
    }
    let savedOnDevice = false;
    try {
      await local;
      savedOnDevice = true;
      // Retire only this account's legacy plaintext copy, after encryption commits.
      try { window.sessionStorage.removeItem(canvasDraftStorageKey(reference, principal)); }
      catch { /* Keep the old copy if browser storage cleanup is unavailable. */ }
    } catch (localError) {
      try {
        if (!allowServerFallback || recovery.initialPacket || Object.keys(recovery.pendingDocuments).length || recovery.additionalFiles.length) throw localError;
        await saveServerReferralDraft(reference, draft);
      } catch (error) {
        if (recoveryDraftReferenceRef.current === reference && draftRevisionRef.current === revision
          && workspaceHasQueuedChanges(dirtyKeysRef.current, pendingDocumentsRef.current, initialPacketRef.current, additionalFilesRef.current)) {
          rememberVolatileReferralRecovery(principal, reference, recovery);
        }
        throw error;
      }
    }
    const volatile = volatileReferralRecovery(principal, reference);
    if (volatile && recoveryDraftReferenceRef.current === reference && draftRevisionRef.current === revision
      && Date.parse(volatile.draft.savedAt) <= Date.parse(draft.savedAt)) forgetVolatileReferralRecovery(reference);
    if (savedOnDevice && recoveryDraftReferenceRef.current === reference && draftRevisionRef.current === revision) {
      confirmedRecoveryRef.current = { reference, revision };
    }
  };

  preserveIntakeBeforeNavigationRef.current = async () => {
    while (captureRecoveryDraft() && !trainingIntakeMode) {
      const reference = recoveryDraftReferenceRef.current;
      const revision = draftRevisionRef.current;
      const canonical = intakeSaveQueueRef.current.then(() => {
        if (workspaceHasQueuedChanges(dirtyKeysRef.current, pendingDocumentsRef.current, initialPacketRef.current, additionalFilesRef.current)) {
          throw new Error("Intake changes are still pending.");
        }
      });
      try {
        // A confirmed canonical save or encrypted recovery copy is enough to
        // leave, but it must cover the latest edit, not an earlier snapshot.
        await Promise.any([preservePendingIntake(), canonical]);
      } catch {
        if (reference !== recoveryDraftReferenceRef.current || revision !== draftRevisionRef.current) continue;
        if (!recoveryPrincipalRef.current || !volatileReferralRecovery(recoveryPrincipalRef.current, reference)) {
          throw new Error("Your account could not be confirmed for this recovery copy. Keep the workspace open and try again.");
        }
        const message = "Your latest intake changes are only in this open tab. Keep it open while saving retries.";
        setSavedAt("Only in this open tab");
        setSaveError(message);
        return;
      }
      if (reference === recoveryDraftReferenceRef.current && revision === draftRevisionRef.current) return;
    }
  };

  const restoreLocalFiles = useCallback((recovery: ReferralLocalRecovery) => {
    initialPacketRef.current = recovery.initialPacket;
    setInitialPacket(recovery.initialPacket);
    pendingDocumentsRef.current = recovery.pendingDocuments;
    setPendingDocuments(recovery.pendingDocuments);
    additionalFilesRef.current = recovery.additionalFiles;
    setAdditionalFiles(recovery.additionalFiles);
    if (dirtyKeysRef.current.has("owner")) {
      ownerPrincipalIdRef.current = recovery.ownerPrincipalId;
      setOwnerPrincipalId(recovery.ownerPrincipalId);
    }
    if (recovery.initialPacket) {
      dirtyKeysRef.current.add("initialPacket");
      setDirtyKeys(new Set(dirtyKeysRef.current));
      setRecoveredPacketName("");
      startIntakeExtraction(recovery.initialPacket, "initial", loadedReferralRef.current?.id);
    }
    Object.entries(recovery.pendingDocuments).forEach(([key, file]) => startIntakeExtraction(file, key, loadedReferralRef.current?.id));
    recovery.additionalFiles.forEach(({ file }) => startIntakeExtraction(file, `additional-${createMutationId()}`, loadedReferralRef.current?.id));
  }, [startIntakeExtraction]);

  const loadIntakeRecovery = useCallback(async (reference: ReferralRecoveryDraftKey) => {
    const confirmedPrincipal = referralRecoveryPrincipal();
    const [server, local, principal] = await Promise.allSettled([
      serverDraftsEnabled ? loadServerReferralDraft(reference) : confirmedPrincipal.then(id => readSessionDraft(reference, id)),
      loadLocalReferralRecovery(reference), confirmedPrincipal,
    ]);
    if (principal.status === "fulfilled") recoveryPrincipalRef.current = principal.value;
    const unavailable = server.status === "rejected" || local.status === "rejected" || principal.status === "rejected";
    const localRecovery = local.status === "fulfilled" ? local.value : null;
    const candidateServerDraft = server.status === "fulfilled" ? server.value : null;
    const serverDraft = candidateServerDraft && !await isActiveOtherRecoverySession(candidateServerDraft.recoverySessionId)
      ? candidateServerDraft : null;
    const volatile = principal.status === "fulfilled" ? volatileReferralRecovery(principal.value, reference) : null;
    if (volatile && (!localRecovery || Date.parse(volatile.draft.savedAt) >= Date.parse(localRecovery.draft.savedAt))
      && (!serverDraft || Date.parse(volatile.draft.savedAt) >= Date.parse(serverDraft.savedAt))) {
      return { draft: volatile.draft, local: volatile, unavailable };
    }
    if (localRecovery && (!serverDraft || Date.parse(localRecovery.draft.savedAt) >= Date.parse(serverDraft.savedAt)
      || serverDraftsEnabled && (localRecovery.draft.dirtyKeys.length > 0 || localRecovery.initialPacket || localRecovery.additionalFiles.length > 0 || Object.keys(localRecovery.pendingDocuments).length > 0))) {
      return { draft: localRecovery.draft, local: localRecovery, unavailable };
    }
    if (!serverDraft) {
      if (server.status === "rejected") throw server.reason;
      if (local.status === "rejected") throw local.reason;
      if (principal.status === "rejected") throw principal.reason;
    }
    return { draft: serverDraft, local: serverDraftsEnabled ? localRecovery : null, unavailable };
  }, [serverDraftsEnabled]);

  const persistRecoveryDraft = (reportStatus: boolean) => {
    if (!captureRecoveryDraft() || trainingIntakeMode) return;
    const revision = draftRevisionRef.current;
    const canReportRecovery = () => reportStatus && draftRevisionRef.current === revision
      && (!loadedReferralRef.current || dirtyKeysRef.current.size > 0);
    void preservePendingIntake(false)
      .then(() => {
        if (canReportRecovery()) setSavedAt(serverDraftsEnabled ? "Saved on this device; not synced" : deviceOnlySaveStatus);
      })
      .catch((error) => {
        if (!canReportRecovery()) return;
        if (serverDraftsEnabled) {
          const message = error instanceof Error ? error.message : "Could not save on this device.";
          setSavedAt(`Pending · ${message}`);
        } else {
          setSaveError("This browser could not keep a recovery draft. Your changes are still open in this tab.");
        }
      });
  };
  persistRecoveryDraftRef.current = () => persistRecoveryDraft(false);
  persistRecoveryDraftWithStatusRef.current = () => persistRecoveryDraft(true);

  useEffect(() => {
    if (isSaving || (dirtyKeys.size === 0 && Object.keys(pendingDocuments).length === 0)) return;
    const timer = window.setTimeout(() => {
      if (!isSavingRef.current) persistRecoveryDraftWithStatusRef.current();
    }, 350);
    return () => window.clearTimeout(timer);
  }, [conserved, dirtyKeys, documents, fields, initialPacket, initialPacketCategory, isSaving, pendingDocuments, tagsInput]);

  useEffect(() => {
    if (dirtyKeys.size === 0) return;
    const warnBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warnBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", warnBeforeUnload);
      persistRecoveryDraftRef.current();
    };
  }, [dirtyKeys, pendingDocuments]);

  const markDirty = (key: DirtyDraftKey) => {
    draftRevisionRef.current += 1;
    const next = new Set(dirtyKeysRef.current);
    if (!next.has(key)) {
      const base = loadedReferralRef.current;
      if (base && draftBaseVersionRef.current === undefined) draftBaseVersionRef.current = base.version;
      draftBaseValuesRef.current = {
        ...draftBaseValuesRef.current,
        [key]: referralBaseDraftValue(base, key),
      };
    }
    next.add(key);
    dirtyKeysRef.current = next;
    setDirtyKeys(next);
  };

  const restoreDraftTracking = (draft: CanvasSessionDraft | null, newIntake = false) => {
    if (!draft) return null;
    lastFocusRef.current = draft.lastFocus;
    if (newIntake) {
      creationRequestRef.current = draft.creationRequest;
      promotionBaseValuesRef.current = draft.promotionBaseValues ?? Object.fromEntries(
        [...persistedFieldKeys, "conserved", "tags", "documents"].map((key) => [key, recoveredReferralValue(draft, key as DirtyDraftKey)]),
      );
    }
    const recoveredDirtyKeys = new Set(draft.dirtyKeys.filter((key) => key !== "initialPacket"));
    dirtyKeysRef.current = recoveredDirtyKeys;
    draftBaseVersionRef.current = draft.baseVersion;
    draftBaseValuesRef.current = { ...draft.baseValues };
    return draft;
  };

  const clearDraftTracking = () => {
    draftBaseVersionRef.current = undefined;
    draftBaseValuesRef.current = {};
  };

  const rebaseDraftTracking = (latest: Referral, activeDirtyKeys: ReadonlySet<DirtyDraftKey>, savedKeys?: ReadonlySet<DirtyDraftKey>) => {
    if (activeDirtyKeys.size === 0) {
      clearDraftTracking();
      return;
    }
    draftBaseVersionRef.current = latest.version;
    draftBaseValuesRef.current = Object.fromEntries(
      [...activeDirtyKeys].map((key) => [key, savedKeys && !savedKeys.has(key)
        ? draftBaseValuesRef.current[key] ?? referralBaseDraftValue(latest, key)
        : referralBaseDraftValue(latest, key)]),
    );
  };

  useEffect(() => {
    const nextDraftReference = referralRecoveryDraftReference(referral?.id, newDraftKey);
    if (recoveryDraftReferenceRef.current !== nextDraftReference) persistRecoveryDraftRef.current();
    recoveryDraftReferenceRef.current = nextDraftReference;
    if (!referral?.id) {
      let cancelled = false;
      creationMutationIdRef.current = newReferralCreationMutationId(newDraftKey);
      creationRequestRef.current = undefined;
      promotionBaseValuesRef.current = {};
      const defaultOwner = defaultOwnerRef.current;
      const resetFields = {
        ...initialFields,
        name: { ...initialFields.name },
        owner: { ...initialFields.owner, value: defaultOwner?.displayName ?? "" },
        referralReceived: { ...initialFields.referralReceived, value: calendarToday() },
      };
      fieldsRef.current = resetFields;
      setFields(resetFields);
      ownerPrincipalIdRef.current = defaultOwner?.principalId ?? "";
      setOwnerPrincipalId(defaultOwner?.principalId ?? "");
      conservedRef.current = "";
      setConserved("");
      tagsInputRef.current = "";
      setTagsInput("");
      documentsRef.current = {};
      setDocuments({});
      initialPacketRef.current = null;
      setInitialPacket(null);
      initialPacketCategoryRef.current = "face_sheet";
      setInitialPacketCategory("face_sheet");
      setLoadedReferral(null);
      loadedReferralRef.current = null;
      const resetDirtyKeys = new Set<DirtyDraftKey>();
      dirtyKeysRef.current = resetDirtyKeys;
      setDirtyKeys(resetDirtyKeys);
      clearDraftTracking();
      draftRevisionRef.current = 0;
      setRemoteChange(null);
      setExtractionConflict(null);
      setPresence([]);
      pendingDocumentsRef.current = {};
      setPendingDocuments({});
      additionalFilesRef.current = [];
      setAdditionalFiles([]);
      setWorkspaceFiles([]);
      setUploadingDocumentIds(new Set());
      setRecoveredDraftAt("");
      setRecoveredPacketName("");
      setSaveError("");
      const setters = {
        setFields,
        setConserved,
        setTagsInput,
        setDocuments,
        setInitialPacketCategory,
        setDirtyKeys,
        setRecoveredDraftAt,
        setRecoveredPacketName,
      };
      if (!trainingIntakeMode) {
        setDraftRecoveryLoading(true);
        void loadIntakeRecovery(newDraftKey).then(({ draft, local, unavailable }) => {
          if (cancelled) return;
          if (unavailable) setSaveError("Could not check for a recovery draft.");
          const recovered = draft ? restoreDraftTracking(applyRecoveryDraft(draft, setters), true) : null;
          if (local) restoreLocalFiles(local);
          if (recovered || dirtyKeysRef.current.size === 0) setSavedAt(recovered ? "Restored edits · not yet saved" : "Draft");
          if (recovered) retryCanonicalIntakeRef.current = true;
        }).catch(() => {
          if (!cancelled) setSaveError("Could not check for a recovery draft.");
        }).finally(() => {
          if (!cancelled) setDraftRecoveryLoading(false);
        });
      } else {
        setDraftRecoveryLoading(false);
        const recovered = restoreDraftTracking(restoreSessionDraft(newDraftKey, setters, recoveryPrincipalRef.current));
        setSavedAt(recovered ? "Restored edits · not yet saved" : "Draft");
      }
      return () => {
        cancelled = true;
      };
    }
    if (loadedReferralRef.current?.id === referral.id) return;

    let cancelled = false;
    setSaveError("");
    setDraftRecoveryLoading(true);
    fetchPipelineJson<{ referral?: Referral }>(`/api/referrals/${referral.id}/canvas`, { cache: "no-store" }, { cacheTtlMs: workspaceCanvasCacheTtlMs }).then((canvasPayload) => {
      if (cancelled) return;
      const savedRecord = canvasPayload.referral ?? null;
      const record = savedRecord;
      loadedReferralRef.current = record;
      setLoadedReferral(record);
      additionalFilesRef.current = [];
      setAdditionalFiles([]);
      if (record) {
        const identityTitle = formatClientIdentityTitle(record);
        recordRecentDestination({
          id: `referral:${record.id}`,
          kind: "referral",
          screen: "packet",
          title: identityTitle.slice(0, 200),
          detail: "Referral workspace",
          referralId: record.id,
          community: record.community,
        });
        setFields((current) => {
          const next = fieldsFromReferral(current, record);
          fieldsRef.current = next;
          return next;
        });
        ownerPrincipalIdRef.current = record.ownerId ?? "";
        setOwnerPrincipalId(record.ownerId ?? "");
        conservedRef.current = record.conserved ?? "";
        setConserved(record.conserved ?? "");
        const nextTags = workspaceTagsInput(record.tags);
        tagsInputRef.current = nextTags;
        setTagsInput(nextTags);
        const nextDocuments = documentsFromReferral(record);
        documentsRef.current = nextDocuments;
        setDocuments(nextDocuments);
        const nextPacketCategory = initialDocumentCategoryFromReferral(record);
        initialPacketCategoryRef.current = nextPacketCategory;
        setInitialPacketCategory(nextPacketCategory);
        const cleanKeys = new Set<DirtyDraftKey>();
        dirtyKeysRef.current = cleanKeys;
        setDirtyKeys(cleanKeys);
        clearDraftTracking();
        setRemoteChange(null);
        setExtractionConflict(null);
        setSavedAt("Workspace loaded");
        if (record.workspaceStatus === "historical") {
          setDraftRecoveryLoading(false);
          return;
        }
        const setters = {
          setFields,
          setConserved,
          setTagsInput,
          setDocuments,
          setInitialPacketCategory,
          setDirtyKeys,
          setRecoveredDraftAt,
          setRecoveredPacketName,
        };
        const finishRecovery = (recovered: CanvasSessionDraft | null) => {
          const recoveredConflicts = recovered ? buildRecoveredDraftConflicts(recovered, record) : [];
          if (recoveredConflicts.length > 0) {
            setRemoteChange({
              referral: record,
              updatedBy: record.updatedBy?.name || "Another user",
              conflicts: recoveredConflicts,
            });
          }
          if (recovered) {
            setSavedAt("Restored edits · not yet saved");
            retryCanonicalIntakeRef.current = true;
          }
        };
        if (!trainingIntakeMode) {
          setDraftRecoveryLoading(true);
          void loadIntakeRecovery(record.id)
            .then(({ draft, local, unavailable }) => {
              if (cancelled) return;
              if (unavailable) setSaveError("Could not check for a recovery draft.");
              const pending = draft ? unreconciledReferralRecovery(draft, record, local) : null;
              finishRecovery(pending ? restoreDraftTracking(applyRecoveryDraft(pending, setters)) : null);
              if (pending && local) restoreLocalFiles(local);
              if (draft && !pending) void clearSessionDraft(record.id);
            })
            .catch(() => {
              if (!cancelled) setSaveError("Could not check for a recovery draft.");
            })
            .finally(() => {
              if (!cancelled) setDraftRecoveryLoading(false);
            });
        } else {
          setDraftRecoveryLoading(false);
          const draft = recoveryPrincipalRef.current ? readSessionDraft(record.id, recoveryPrincipalRef.current) : null;
          const pending = draft ? unreconciledReferralRecovery(draft, record, null) : null;
          finishRecovery(pending ? restoreDraftTracking(applyRecoveryDraft(pending, setters)) : null);
          if (draft && !pending) void clearSessionDraft(record.id);
        }
      } else {
        setDraftRecoveryLoading(false);
      }
    }).catch(() => {
      if (!cancelled) {
        setSaveError("Could not load the saved referral record.");
        setDraftRecoveryLoading(false);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [newDraftKey, referral?.id, referralLoadRetry, loadIntakeRecovery, trainingIntakeMode, restoreLocalFiles]);

  useEffect(() => {
    const packet = extraction?.packet;
    if (!packet) return;
    setLoadedReferral((current) => {
      if (!current || current.packetId !== packet.packet_id) return current;
      const known = new Map(current.packetFields?.map((field) => [field.field_key, field]) ?? []);
      const updates = packet.fields.filter((field) => !known.has(field.field_key) || (known.get(field.field_key)?.version ?? 0) < field.version);
      if (!updates.length) return current;
      for (const field of updates) known.set(field.field_key, field);
      const next = { ...current, packetFields: [...known.values()], packetReadiness: packet.ehr_readiness, packetCompleteness: packet.packet_completeness };
      loadedReferralRef.current = next;
      return next;
    });
  }, [extraction?.packet, loadedReferral?.packetFields]);

  useEffect(() => {
    const extractedFields = loadedReferral?.packetFields;
    const sourceFile = loadedReferral?.documentName;
    if (!referralDocumentAutofillEnabled || loadedReferral?.workspaceStatus === "historical" || !extractedFields?.length) return;

    setFields((current) => {
      const next = populateFormFromExtraction(
        current,
        extractedFields,
        sourceFile || "Uploaded packet",
        dirtyKeysRef.current,
      );
      if (next !== current) {
        const changed = persistedFieldKeys.filter((key) => (
          next[key].value !== current[key].value || next[key].sourceFile !== current[key].sourceFile
        ));
        const nextDirtyKeys = new Set(dirtyKeysRef.current);
        for (const key of changed) {
          if (!nextDirtyKeys.has(key)) {
            const base = loadedReferralRef.current;
            if (base && draftBaseVersionRef.current === undefined) draftBaseVersionRef.current = base.version;
            draftBaseValuesRef.current = {
              ...draftBaseValuesRef.current,
              [key]: referralBaseDraftValue(base, key),
            };
          }
          nextDirtyKeys.add(key);
        }
        if (changed.length > 0) draftRevisionRef.current += 1;
        dirtyKeysRef.current = nextDirtyKeys;
        setDirtyKeys(nextDirtyKeys);
        setSavedAt("Extracted values ready to save");
      }
      return next;
    });
  }, [loadedReferral?.documentName, loadedReferral?.packetFields, loadedReferral?.workspaceStatus]);

  useEffect(() => {
    const editTarget = chartEditTargetRef.current;
    const field = editTarget ?? (routedWorkspaceLocation.view === "intake" ? routedWorkspaceLocation.intakeField : undefined);
    if (!field || draftRecoveryLoading || activePage !== 1) return;
    if (!editTarget && locallyFocusedFieldRef.current === field) {
      locallyFocusedFieldRef.current = undefined;
      return;
    }
    if (field !== "conserved") lastFocusRef.current = field;
    const frame = window.requestAnimationFrame(() => {
      const cell = canvasRef.current?.querySelector<HTMLElement>(`[data-workspace-field="${field}"]`);
      if (editTarget) {
        chartEditTargetRef.current = null;
        cell?.querySelector<HTMLElement>("input, select, textarea")?.focus({ preventScroll: true });
      }
      cell?.scrollIntoView({ block: "center", behavior: "smooth" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [activePage, draftRecoveryLoading, newDraftKey, referral?.id, routedWorkspaceLocation.intakeField, routedWorkspaceLocation.view]);

  useEffect(() => {
    const target = chartReturnRef.current;
    if (activePage !== 3 || !target) return;
    // The chart and its supporting records render asynchronously. Wait briefly
    // for the same control, then return to it; otherwise stay at the chart top.
    let frame = 0;
    let attempts = 0;
    const restore = () => {
      const control = canvasRef.current?.querySelectorAll<HTMLElement>(`[data-chart-edit="${CSS.escape(target.label)}"]`)[Math.max(target.index, 0)];
      if (!control && attempts++ < 120) { frame = window.requestAnimationFrame(restore); return; }
      control?.scrollIntoView({ block: "center", behavior: "instant" });
      control?.focus({ preventScroll: true });
      // Supporting chart sections can settle after the tab itself appears.
      // Keep the return target until its focused control is actually on screen.
      const bounds = control?.getBoundingClientRect();
      if (bounds && (bounds.bottom <= 0 || bounds.top >= window.innerHeight) && attempts++ < 120) {
        frame = window.requestAnimationFrame(restore);
        return;
      }
      chartReturnRef.current = null;
    };
    // The Chart portal and route update settle on the next paint; restoring
    // immediately can scroll a still-moving page that then snaps back to top.
    const settle = window.setTimeout(() => { frame = window.requestAnimationFrame(restore); }, 80);
    return () => { window.clearTimeout(settle); window.cancelAnimationFrame(frame); };
  }, [activePage]);

  const receiveRemoteReferral = (latest: Referral, updatedBy?: string, force = false) => {
    const base = loadedReferralRef.current;
    if (!base || (latest.version ?? 1) <= (base.version ?? 1) || (isSavingRef.current && !force)) return;
    const dirty = dirtyKeysRef.current;
    // Queued additive uploads mark documents dirty without editing the existing
    // evidence. A poll may see their commit even when the chart refresh failed.
    if (dirty.has("documents") && Object.keys(pendingDocumentsRef.current).length === 0
      && documentNames(documentsRef.current) === documentNames(documentsFromReferral(base))) {
      documentsRef.current = documentsFromReferral(latest);
      setDocuments(documentsRef.current);
      draftBaseValuesRef.current.documents = referralBaseDraftValue(latest, "documents");
    }
    const conflicts = buildRemoteFieldConflicts({
      base,
      latest,
      dirty,
      fields: fieldsRef.current,
      conserved: conservedRef.current,
      tags: tagsInputRef.current,
      documents: documentsRef.current,
      initialPacket: initialPacketRef.current,
    });

    setLoadedReferral(latest);
    loadedReferralRef.current = latest;
    setFields((current) => mergeRemoteReferralFields(current, latest, dirty));
    if (!dirty.has("conserved")) setConserved(latest.conserved ?? "");
    if (!dirty.has("owner")) setOwnerPrincipalId(latest.ownerId ?? "");
    if (!dirty.has("tags")) setTagsInput(workspaceTagsInput(latest.tags));
    if (!dirty.has("documents")) setDocuments(documentsFromReferral(latest));
    if (!dirty.has("initialPacket")) setInitialPacket(null);
    setRemoteChange((previous) => ({
      referral: latest,
      updatedBy: updatedBy?.trim() || latest.updatedBy?.name || "Another user",
      // A later unrelated update cannot resolve a conflict on the user's behalf.
      conflicts: [...conflicts, ...(previous?.conflicts ?? []).filter((conflict) =>
        dirty.has(conflict.key) && !conflicts.some((next) => next.key === conflict.key)
        && draftKeySignature(conflict.key, currentDraftValues(fieldsRef.current, conservedRef.current, tagsInputRef.current, documentsRef.current, initialPacketRef.current)) !== referralBaseDraftValue(latest, conflict.key)
      ).map((conflict) => ({ ...conflict, remoteValue: remoteDisplayValue(latest, conflict.key) }))],
    }));
    if (dirty.size === 0) setSavedAt(`Updated by ${updatedBy?.trim() || latest.updatedBy?.name || "another user"}`);
  };

  const applyConfirmedWorkflowReferral = (latest: Referral) => {
    const current = loadedReferralRef.current;
    if (current && (latest.version ?? 1) <= (current.version ?? 1)) return;
    loadedReferralRef.current = latest;
    setLoadedReferral(latest);
    setRemoteChange(null);
    setSavedAt("Workflow updated");
  };

  useEffect(() => {
    const referralId = editableReferralId;
    if (!referralId) return;
    let cancelled = false;
    let checking = false;

    const checkForChanges = async () => {
      const current = loadedReferralRef.current;
      if (cancelled || checking || !current) return;
      checking = true;
      try {
        const change = await fetchPipelineJson<ReferralChangeSnapshot>(
          `/api/referrals/${referralId}/changes?after=${current.version ?? 1}`,
          { cache: "no-store" },
        );
        if (cancelled) return;
        setPresence(dedupePresence(change.presence.filter((item) => !item.is_me)));
        if (change.changed) {
          const payload = await fetchPipelineJson<{ referral?: Referral }>(`/api/referrals/${referralId}`, { cache: "no-store" });
          if (!cancelled && payload.referral) receiveRemoteReferral(payload.referral, change.updated_by?.name);
        }
      } catch {
        // A missed poll is retried in three seconds; it never blocks local editing.
      } finally {
        checking = false;
      }
    };

    const refreshOnFocus = () => void checkForChanges();
    void checkForChanges();
    const interval = window.setInterval(checkForChanges, 3_000);
    window.addEventListener("focus", refreshOnFocus);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
      window.removeEventListener("focus", refreshOnFocus);
    };
  }, [editableReferralId, dataGeneration]);

  useEffect(() => {
    const referralId = editableReferralId;
    if (!referralId) return;
    return startEditingPresenceSession({ referralId, section: presenceSection(activePage) });
  }, [activePage, editableReferralId]);

  const updateField = (key: FieldKey, value: string) => {
    setDismissedSuggestionKeys((current) => new Set(current).add(key));
    setSaveError("");
    setDuplicateReview((current) => duplicateIdentityFields.has(key) ? null : current);
    setSavedAt("Unsaved changes");
    markDirty(key);
    const next = { ...fieldsRef.current, [key]: { ...fieldsRef.current[key], value } };
    fieldsRef.current = next;
    setFields(next);
    // Redesign: save while typing too, a moment after the person pauses (owner, 2026-09-26: "make it
    // save quick"). Leaving the field still saves at once; the snapshot is advanced so nothing is sent twice.
    if (designV2 && !trainingIntakeMode) {
      clearTimeout(intakeIdleTimerRef.current);
      intakeIdleTimerRef.current = setTimeout(() => {
        const focus = focusedCellRef.current;
        if (!focus || focus.key !== key) return;
        const signature = draftKeySignature(focus.key, currentDraftValues(fieldsRef.current, conservedRef.current, tagsInputRef.current, documentsRef.current, null));
        if (signature === focus.signature) return;
        focus.signature = signature;
        commitIntakeCell(focus.key);
      }, 900);
    }
  };

  const acceptIntakeSuggestion = (key: FieldKey, suggestion: IntakeFieldSuggestion) => {
    if (permissionReadOnly || suggestion.conflicting || fieldsRef.current[key].value.trim() || dirtyKeysRef.current.has(key)) return;
    updateField(key, suggestion.value);
    const next = { ...fieldsRef.current, [key]: { ...fieldsRef.current[key], sourceFile: suggestion.fileName } };
    fieldsRef.current = next;
    setFields(next);
    commitIntakeCell(key);
    focusedCellRef.current = null;
  };

  const applyOwnerChange = (change: { principalId: string; displayName: string }, handoffReason = "") => {
    handoffReasonRef.current = handoffReason;
    ownerPrincipalIdRef.current = change.principalId;
    setOwnerPrincipalId(change.principalId);
    updateField("owner", change.displayName);
  };

  const attachAdditionalFiles = (files: LabeledReferralFile[]) => {
    if (permissionReadOnly || loadedReferralRef.current?.workspaceStatus === "historical" || !files.length) return;
    const error = validateReferralDocumentFiles(files.map(({ file }) => file));
    if (error) {
      setSaveError(error);
      return;
    }
    const next = [...additionalFilesRef.current, ...files];
    additionalFilesRef.current = next;
    setAdditionalFiles(next);
    files.forEach(({ file }) => intakeExtraction.start(file, `additional-${createMutationId()}`, loadedReferralRef.current?.id));
    markDirty("documents");
    setSaveError("");
    setSavedAt(loadedReferralRef.current ? "Uploading files..." : "Files queued with referral draft");
    if (loadedReferralRef.current) void queueFileUpload(async () => {
      const current = loadedReferralRef.current;
      if (!current) return;
      const snapshot = captureReferralSaveSnapshot(new Set(["documents"]),
        currentDraftValues(fieldsRef.current, conservedRef.current, tagsInputRef.current, documentsRef.current, initialPacketRef.current),
        initialPacketCategoryRef.current, pendingDocumentsRef.current);
      const saved = await uploadAdditionalFiles(current, files);
      // Retire the recovery copy through the same completion path as a chart save.
      // It keeps newer field edits and any other queued uploads recoverable.
      await finishReferralSave(saved, snapshot, true);
      setSavedAt("Files uploaded");
    }).catch((error) => setSaveError(error instanceof Error ? error.message : "File upload failed. Retry Save."));
  };

  const uploadAdditionalFiles = async (referral: Referral, files: LabeledReferralFile[]) => {
    if (!files.length) return referral;
    let latest = referral;
    const addedDocumentIds: string[] = [];
    try {
      for (const entry of files) {
        const { file, category } = entry;
        setSavedAt(`Uploading ${file.name}...`);
        const result = await uploadReferralSupportingDocument(referral, file, category);
        if (!result.documents?.length) throw new Error(`${file.name} uploaded without a document record. Check the file list before retrying.`);
        addedDocumentIds.push(...result.documents.map(document => document.document_id));
        const remaining = additionalFilesRef.current.filter((queued) => queued !== entry);
        additionalFilesRef.current = remaining;
        setAdditionalFiles(remaining);
        window.dispatchEvent(new CustomEvent("pipeline:documents-changed", { detail: { referralId: referral.id, refreshChart: false } }));
      }
    } finally {
      // A later failure does not undo earlier commits. Reconcile even a partial
      // batch so our own completed upload cannot block the remaining file retry.
      try {
        const refreshed = await fetchPipelineJson<{ referral?: Referral }>(`/api/referrals/${referral.id}/canvas`, { cache: "no-store" });
        if (!refreshed.referral) throw new Error("The chart refresh returned no referral.");
        latest = refreshed.referral;
        const current = loadedReferralRef.current;
        if (current?.id === referral.id) {
          if ((current.version ?? 1) > (latest.version ?? 1)) latest = current;
          const nextDocuments = mergePendingDocumentNames(documentsFromReferral(latest), pendingDocumentsRef.current);
          documentsRef.current = nextDocuments;
          setDocuments(nextDocuments);
          receiveRemoteReferral(latest);
          loadedReferralRef.current = latest;
          setLoadedReferral(latest);
          if (documentNames(nextDocuments) === documentNames(documentsFromReferral(latest))) {
            draftBaseValuesRef.current.documents = referralBaseDraftValue(latest, "documents");
            setRemoteChange((previous) => previous ? {
              ...previous, conflicts: previous.conflicts.filter((conflict) => conflict.key !== "documents"),
            } : null);
          }
          setSaveAlert((alert) => alert === fileChartRefreshWarning ? "" : alert);
        }
      } catch {
        if (loadedReferralRef.current?.id === referral.id) setSaveAlert(fileChartRefreshWarning);
        latest = loadedReferralRef.current?.id === referral.id ? loadedReferralRef.current : referral;
      }
      if (addedDocumentIds.length) window.dispatchEvent(new CustomEvent("pipeline:documents-changed", {
        detail: { referralId: referral.id, refreshChart: false, addedDocumentIds },
      }));
    }
    return latest;
  };

  const retainQueuedAdditionalFileDraft = () => {
    if (additionalFilesRef.current.length) markDirty("documents");
  };

  const uploadAndLinkSupportingDocument = async (currentReferral: Referral, requirementId: string, file: File) => {
    const definition = [...requirements, ...attachments].find((item) => item.id === requirementId);
    if (!definition) return currentReferral;
    setUploadingDocumentIds((current) => new Set(current).add(requirementId));
    setSaveError("");
    setSavedAt(`Uploading ${definition.label}...`);
    try {
      let workingReferral = currentReferral;
      let workItem = workingReferral.requirements?.find((item) => item.type === definition.type);
      if (!workItem) {
        workingReferral = await persistExistingChanges(workingReferral, new Set(["documents"]));
        workItem = workingReferral.requirements?.find((item) => item.type === definition.type);
      }
      if (!workItem) throw new Error(`${definition.label} could not be linked to its requirement.`);

      const uploaded = await uploadReferralSupportingDocument(
        workingReferral,
        file,
        documentCategoryForRequirement(definition.type),
      );
      const document = uploaded.documents?.[0];
      if (!document) throw new Error("Pipeline uploaded the file but did not return its document record.");
      const refreshed = await fetchPipelineJson<{ referral?: Referral }>(`/api/referrals/${workingReferral.id}/canvas`, { cache: "no-store" });
      if (!refreshed.referral) throw new Error("The document was saved, but the refreshed referral was unavailable.");
      const linkedRequirement = refreshed.referral.requirements?.find((item) => item.type === definition.type);
      if (linkedRequirement?.evidenceDocumentId !== document.document_id) {
        throw new Error(`${definition.label} was stored, but its checklist item was not updated. Retry the upload.`);
      }
      loadedReferralRef.current = refreshed.referral;
      setLoadedReferral(refreshed.referral);
      const refreshedDocuments = mergePendingDocumentNames(
        documentsFromReferral(refreshed.referral),
        pendingDocumentsRef.current,
      );
      documentsRef.current = refreshedDocuments;
      setDocuments(refreshedDocuments);
      completeSupportingDocumentUpload(requirementId, file);
      setSavedAt(`${definition.label} uploaded`);
      return refreshed.referral;
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : `Could not upload ${definition.label}.`);
      throw error;
    } finally {
      setUploadingDocumentIds((current) => {
        const next = new Set(current);
        next.delete(requirementId);
        return next;
      });
    }
  };

  const completeSupportingDocumentUpload = (requirementId: string, uploadedFile: File) => {
    if (pendingDocumentsRef.current[requirementId] !== uploadedFile) return;
    const nextPendingDocuments = { ...pendingDocumentsRef.current };
    delete nextPendingDocuments[requirementId];
    pendingDocumentsRef.current = nextPendingDocuments;
    setPendingDocuments(nextPendingDocuments);
    if (hasPendingDocumentUploads(nextPendingDocuments, additionalFilesRef.current)) return;
    const nextDirtyKeys = new Set(dirtyKeysRef.current);
    nextDirtyKeys.delete("documents");
    dirtyKeysRef.current = nextDirtyKeys;
    setDirtyKeys(nextDirtyKeys);
    const latest = loadedReferralRef.current;
    if (latest) rebaseDraftTracking(latest, nextDirtyKeys);
  };

  const selectInitialPacket = (file: File | undefined): InitialPacketSelectionResult => {
    const selection = validateInitialPacketSelection(file);
    if (!selection.accepted) {
      setSaveError(selection.error ?? "");
      return selection;
    }

    initialPacketRef.current = selection.file;
    setInitialPacket(selection.file);
    intakeExtraction.start(selection.file, "initial", loadedReferralRef.current?.id);
    markDirty("initialPacket");
    setSaveError("");
    setSavedAt("Unsaved changes");
    return selection;
  };

  const selectInitialFiles = (files: File[]): InitialPacketSelectionResult => {
    const selection = validateInitialPacketSelection(files[0]);
    if (!selection.accepted) return selection;
    selectInitialPacket(selection.file);
    if (loadedReferralRef.current) {
      void queueFileUpload(async () => {
        const current = loadedReferralRef.current;
        if (!current) return;
        const snapshot = captureReferralSaveSnapshot(new Set(["initialPacket"]), currentDraftValues(fieldsRef.current, conservedRef.current, tagsInputRef.current, documentsRef.current, selection.file), initialPacketCategoryRef.current, {});
        const hash = await resolveInitialDocumentHash(selection.file, current.documentHash, setSavedAt);
        const saved = await uploadAndLinkInitialPacket(current, snapshot, hash);
        await finishReferralSave(saved, snapshot, true);
      }).catch((error) => setSaveError(error instanceof Error ? error.message : "Packet upload failed. Retry the upload."));
    }
    return selection;
  };

  const addLabeledFiles = (files: LabeledReferralFile[]) => {
    if (permissionReadOnly || loadedReferralRef.current?.workspaceStatus === "historical") return;
    const invalid = validateReferralDocumentFiles(files.map(({ file }) => file));
    if (invalid) { setSaveError(invalid); return; }
    // Only establish a primary document when there isn't one already.
    const current = loadedReferralRef.current;
    const hasPacket = initialPacketRef.current || (current?.documentName && current.documentStatus !== "Missing");
    const primary = !hasPacket ? files.find(({ category }) => category === "face_sheet" || category === "referral_packet") : undefined;
    if (primary && (primary.category === "face_sheet" || primary.category === "referral_packet")) {
      initialPacketCategoryRef.current = primary.category;
      setInitialPacketCategory(primary.category);
      selectInitialFiles([primary.file]);
    }
    attachAdditionalFiles(files.filter((entry) => entry !== primary));
  };

  const removeQueuedFile = (file: File) => {
    if (permissionReadOnly || uploadingDocumentIds.size || isSavingRef.current) return;
    intakeExtraction.removeFile(file);
    if (initialPacketRef.current === file) {
      initialPacketRef.current = null;
      setInitialPacket(null);
      markDirty("initialPacket");
    }
    const pending = Object.fromEntries(Object.entries(pendingDocumentsRef.current).filter(([, queued]) => queued !== file));
    const names = Object.fromEntries(Object.entries(documentsRef.current).filter(([key]) => pendingDocumentsRef.current[key] !== file));
    pendingDocumentsRef.current = pending;
    setPendingDocuments(pending);
    documentsRef.current = names;
    setDocuments(names);
    additionalFilesRef.current = additionalFilesRef.current.filter((entry) => entry.file !== file);
    setAdditionalFiles(additionalFilesRef.current);
    markDirty("documents");
    setSavedAt("Unsaved changes");
  };

  const locationForPage = (page: WorkspaceView, editField?: ReferralChartEditField, assessmentMode?: "prepare" | "interview" | "review" | null): PipelineWorkspaceLocation => (page === 1 && loadedReferralRef.current
      ? { view: "intake", intakeField: editField && editField !== "conserved" ? editField : "name" }
      : page === 2 ? { ...lastAssessmentLocationRef.current, view: "assessment", assessmentSection: lastAssessmentSectionRef.current, ...(assessmentMode !== undefined ? { assessmentMode: assessmentMode ?? undefined, assessmentDialog: undefined } : {}) }
      : workspaceLocationForPage(page));

  const openPage = (page: WorkspaceView, editField?: ReferralChartEditField, assessmentMode?: "prepare" | "interview" | "review" | null) => {
    entryResolvedRef.current = true;
    // Kept-mounted steps keep Handoff mounted, so a send in progress never blocks moving around.
    if (emailSendingRef.current && !recordStack) return;
    if (page !== 2) setPreparingReferralId(null);
    setActivePage(page);
    chartEditTargetRef.current = editField ?? null;
    if (page !== 1 && page !== 3) chartReturnRef.current = null;
    const returningToChart = page === 3 && chartReturnRef.current !== null;
    if (typeof page === "number") onWorkspaceStageChange?.(workspaceStageName(page));
    onWorkspaceLocationChange?.(locationForPage(page, editField, assessmentMode));
    requestAnimationFrame(() => {
      // The assessment restores its own section/scroll position when reopened.
      if (page !== 2 && !editField && !returningToChart) canvasRef.current?.scrollTo({ top: 0, behavior: "smooth" });
    });
  };

  const editReferralFieldFromChart = (field: ReferralChartEditField) => {
    const control = lastChartEditControlRef.current;
    lastChartEditControlRef.current = null;
    const label = control?.dataset.chartEdit;
    chartReturnRef.current = label && canvasRef.current?.contains(control)
      ? { label, index: [...canvasRef.current.querySelectorAll(`[data-chart-edit="${CSS.escape(label)}"]`)].indexOf(control!) }
      : null;
    void navigatePage(1, field);
  };

  // Kept-mounted steps: the Chart has its own step drawn by the same editor, so only the signed review
  // replaces the questions.
  const assessmentChartProps = (stacked = false) => ({
    chartReview: handoffChartReview || (!stacked && displayedPage === 3) || routedWorkspaceLocation.assessmentMode === "review",
    assessmentReview: handoffChartReview || (displayedPage === 2 && routedWorkspaceLocation.assessmentMode === "review"),
    chartActions: !permissionReadOnly && loadedReferral ? <button type="button" onClick={() => void navigatePage(1)} className="min-h-11 px-3 text-[13px] font-semibold text-[#08735e] underline-offset-4 hover:underline focus-visible:outline-2">Edit referral details</button> : undefined,
    onEditReferralField: !permissionReadOnly && loadedReferral ? editReferralFieldFromChart : undefined,
  });

  const navigatePage = async (page: WorkspaceView, editField?: ReferralChartEditField, assessmentMode?: "prepare" | "interview" | "review" | null) => {
    const intent = ++workspaceNavigationIntentRef.current;
    entryResolvedRef.current = true;
    // Kept-mounted steps: every step stays mounted and saves as it goes, so moving between them (or to
    // Files and Activity) needs no save-before-leaving. Only leaving intake, which unmounts, keeps its save.
    if (recordStack && activePage !== 1 && page !== 1) {
      openPage(page, editField, assessmentMode);
      return;
    }
    if ((page === activePage && !(page === 2 && routedWorkspaceLocation.assessmentMode === "review")) || emailSendingRef.current) return;
    try {
      await assessmentNavigationRef.current?.(page === "email" ? "email" : undefined);
      if (intent !== workspaceNavigationIntentRef.current) return;
      if (activePage === 1) await preserveIntakeBeforeNavigationRef.current();
      if (intent !== workspaceNavigationIntentRef.current) return;
      if (assessmentMode === undefined && (activePage === 1 || activePage === 3) && page === 2 && hasReferralRecord(loadedReferralRef.current, referral?.id)) {
        await openQuestionnaireFromIntake(intent);
      } else {
        openPage(page, editField, assessmentMode);
      }
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : "Your last changes could not be saved. Try again before leaving this page.");
    }
  };

  const focusWorkspaceField = (key: FieldKey) => {
    lastFocusRef.current = key;
    if (activePage === 1 && onWorkspaceLocationChange) {
      locallyFocusedFieldRef.current = key;
      // Keep the recovery target without routing during the focus/input event.
      onWorkspaceLocationChange({ view: "intake", intakeField: key }, false);
    }
  };

  const persistExistingChanges = async (
    current: Referral,
    keys: ReadonlySet<DirtyDraftKey>,
    packet?: { file: File; hash: string },
    captured: { values: DraftValueSnapshot; ownerId: string; handoffReason: string } = {
      values: currentDraftValues(fieldsRef.current, conservedRef.current, tagsInputRef.current, documentsRef.current, initialPacketRef.current),
      ownerId: ownerPrincipalIdRef.current, handoffReason: handoffReasonRef.current,
    },
  ) => {
    const { values, ownerId, handoffReason } = captured;
    const tags = normalizeTags(values.tagsInput);
    const admissionRequirements = canvasAdmissionRequirements(current, values, ownerId);
    // Bound contention retries; a sustained collision remains an unsaved draft.
    for (let attempt = 0; ; attempt += 1) {
      const patch = buildCanvasPatch({
        keys,
        fields: values.fields,
        conserved: values.conserved,
        tags,
        requirements: admissionRequirements,
        existingFieldSources: current.fieldSources,
        packet,
      });
      if (Object.keys(patch).length === 0) return current;
      const ownerTouched = keys.has("owner");
      const mutationKey = canvasMutationKey(current.id, keys, values, packet?.hash, ownerId, handoffReason);
      const clientMutationId = patchMutationIdsRef.current.get(mutationKey) ?? createMutationId();
      patchMutationIdsRef.current.set(mutationKey, clientMutationId);
      let payload: { referral?: Referral; error?: string };
      try {
        payload = await fetchPipelineJson<{ referral?: Referral; error?: string }>(`/api/referrals/${current.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: canvasMutationBody(current, patch, clientMutationId, ownerTouched, ownerId, handoffReason),
        });
      } catch (error) {
        const latest = error instanceof PipelineApiError && error.status === 409 ? getConflictReferral(error.payload) : null;
        if (!latest || attempt >= 3 || !canRebaseReferralCanvasPatch(current, latest, patch)) throw error;
        // The 409 confirms this mutation was not applied. A new version gets a new
        // mutation ID; an uncertain network response keeps its original ID.
        patchMutationIdsRef.current.delete(mutationKey);
        current = latest;
        continue;
      }
      if (!payload.referral) throw new Error(payload.error ?? "Could not save this referral.");
      const saved = payload.referral;
      loadedReferralRef.current = saved;
      setLoadedReferral(saved);
      setFields((fields) => mergeRemoteReferralFields(fields, saved, dirtyKeysRef.current));
      setSaveError("");
      patchMutationIdsRef.current.delete(mutationKey);
      if (ownerTouched) acceptSavedOwner(saved, ownerId);
      return saved;
    }
  };

  const acceptSavedOwner = (saved: Referral, sentOwnerId: string) => {
    if (ownerPrincipalIdRef.current !== sentOwnerId) return;
    setOwnerPrincipalId(saved.ownerId ?? "");
    handoffReasonRef.current = "";
  };

  const queueIntakeSave = <T,>(save: () => Promise<T>): Promise<T> => {
    const next = intakeSaveQueueRef.current.then(save);
    intakeSaveQueueRef.current = next.catch(() => undefined);
    return next;
  };

  const queueFileUpload = <T,>(upload: () => Promise<T>): Promise<T> => {
    const key = `upload:${createMutationId()}`;
    setUploadingDocumentIds((current) => new Set(current).add(key));
    const next = fileUploadQueueRef.current.then(upload).finally(() => {
      setUploadingDocumentIds((current) => {
        const remaining = new Set(current);
        remaining.delete(key);
        return remaining;
      });
    });
    fileUploadQueueRef.current = next.catch(() => undefined);
    return next;
  };

  const commitIntakeCell = (key: DirtyDraftKey, resolvedConflict = false) => {
    const values = currentDraftValues(fieldsRef.current, conservedRef.current, tagsInputRef.current, documentsRef.current, null);
    const snapshot = captureReferralSaveSnapshot(new Set([key]), values, initialPacketCategoryRef.current, {});
    const captured = { values, ownerId: ownerPrincipalIdRef.current, handoffReason: handoffReasonRef.current };
    const referralId = loadedReferralRef.current?.id;
    const reference = recoveryDraftReferenceRef.current;
    const draft = captureRecoveryDraft();
    const conflicted = remoteChange?.conflicts.some((conflict) => conflict.key === key);
    if (conflicted && !resolvedConflict) return;
    void queueIntakeSave(async () => {
      if (reference !== recoveryDraftReferenceRef.current) return;
      setSavedAt("Saving changes...");
      if (trainingIntakeMode || !referralId) {
        if (!trainingIntakeMode && serverDraftsEnabled && draft) await saveServerReferralDraft(reference, draft);
        else persistRecoveryDraft(false);
        setSavedAt(trainingIntakeMode ? "Practice changes saved in this tab" : "Draft saved");
        return;
      }
      const current = loadedReferralRef.current;
      if (!current || current.id !== referralId) return;
      const saved = await persistExistingChanges(current, snapshot.dirtyKeys, undefined, captured);
      await finishReferralSave(saved, snapshot, true);
    }).catch((error) => {
      if (error instanceof PipelineApiError && error.status === 409) {
        const latest = getConflictReferral(error.payload);
        if (latest) receiveRemoteReferral(latest, latest.updatedBy?.name, true);
      }
      setSaveError(error instanceof Error ? error.message : "Could not save this field.");
      setSavedAt("Unsaved changes");
      retryCanonicalIntakeRef.current = true;
      void preservePendingIntake(false).catch(() => undefined);
    });
  };

  const focusIntakeCell = (event: FocusEvent<HTMLDivElement>) => {
    const cell = (event.target as HTMLElement).closest<HTMLElement>("[data-workspace-field]");
    const key = cell?.dataset.workspaceField;
    if (!key || (!isPersistedFieldKey(key as DirtyDraftKey) && key !== "tags" && key !== "conserved")) return;
    if (focusedCellRef.current?.key === key) return;
    focusedCellRef.current = { key: key as DirtyDraftKey, signature: draftKeySignature(key as DirtyDraftKey, currentDraftValues(fieldsRef.current, conservedRef.current, tagsInputRef.current, documentsRef.current, null)) };
  };

  const blurIntakeCell = (event: FocusEvent<HTMLDivElement>) => {
    const cell = (event.target as HTMLElement).closest<HTMLElement>("[data-workspace-field]");
    if (!cell || cell.contains(event.relatedTarget)) return;
    const focus = focusedCellRef.current;
    focusedCellRef.current = null;
    if (!focus || focus.key !== cell.dataset.workspaceField) return;
    const signature = draftKeySignature(focus.key, currentDraftValues(fieldsRef.current, conservedRef.current, tagsInputRef.current, documentsRef.current, null));
    if (signature !== focus.signature) commitIntakeCell(focus.key);
  };

  const persistReferralSave = async (
    snapshot: ReferralSaveSnapshot,
    community: PipelineCommunity,
    tags: string[],
    admissionRequirements: Referral["requirements"],
    documentHash: string | undefined,
    confirmedDistinctReferralIds: number[],
  ) => {
    const currentReferral = loadedReferralRef.current;
    const referralId = referral?.id ?? currentReferral?.id;
    if (referralId) {
      if (!currentReferral) throw new Error("Wait for the saved referral to finish loading before making changes.");
      const saved = await persistExistingChanges(
        currentReferral,
        snapshot.dirtyKeys,
        packetPatch(snapshot.initialPacket, documentHash),
      );
      return { referral: saved, created: !referral?.id };
    }

    const owner = fieldsRef.current.owner.value.trim() || "Unassigned";
    const createdReferral: ReferralCreateInput = buildReferralCanvasCreateInput({
      fields: fieldsRef.current,
      conserved: conservedRef.current,
      community,
      tags: referralCreateTags(tags, owner, community),
      requirements: admissionRequirements,
      createdAt: new Date().toISOString(),
      ...initialDocumentInput(snapshot.initialPacket, documentHash),
    });
    if (!creationRequestRef.current) {
      creationRequestRef.current = JSON.stringify({
        referral: createdReferral,
        client_mutation_id: creationMutationIdRef.current,
        ...(newDraftKey ? { draft_key: newDraftKey } : {}),
        ...(ownerPrincipalIdRef.current ? { assignee_id: ownerPrincipalIdRef.current } : {}),
        ...(confirmedDistinctReferralIds.length > 0
          ? { duplicate_confirmation: { referral_ids: confirmedDistinctReferralIds } }
          : {}),
      });
      // The command is part of the recovery snapshot, even without a field edit.
      draftRevisionRef.current += 1;
      await preservePendingIntake().catch(() => undefined);
    }

    const creationRequest = creationRequestRef.current;
    let payload: { referral?: Referral; error?: string; idempotent_replay?: boolean; warnings?: string[] };
    let promoted = false;
    try {
      payload = await fetchPipelineJson("/api/referrals", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: creationRequest,
      });
    } catch (error) {
      if (error instanceof PipelineApiError && [400, 401, 403, 404, 413, 422].includes(error.status)) {
        creationRequestRef.current = undefined;
      }
      if (!(error instanceof PipelineApiError) || error.status !== 409 || !newDraftKey
        || (error.payload as { code?: string } | null)?.code !== "mutation_replay_conflict") throw error;
      const resolved = await fetchPipelineJson<{ referral?: Referral }>(`/api/referrals?draft_key=${encodeURIComponent(newDraftKey)}`, { cache: "no-store" });
      if (!resolved.referral) throw error;
      payload = { referral: resolved.referral, idempotent_replay: true };
      promoted = true;
    }
    if (!payload.referral) throw new Error(payload.error ?? "Could not save this referral workspace.");
    setSaveAlert(payload.warnings?.join(" ") ?? "");
    const submitted = JSON.parse(creationRequest) as { referral: Referral };
    const baseValues = promoted ? promotionBaseValuesRef.current : Object.fromEntries(
      [...snapshot.dirtyKeys].map(key => [key, referralBaseDraftValue(submitted.referral, key)]),
    );
    const saved = await mergeIdempotentCreateReplay(payload.referral, payload.idempotent_replay, snapshot, documentHash, baseValues);
    creationRequestRef.current = undefined;
    return { referral: saved, created: true };
  };

  const mergeIdempotentCreateReplay = async (
    savedReferral: Referral,
    replayed: boolean | undefined,
    snapshot: ReferralSaveSnapshot,
    documentHash: string | undefined,
    baseValues: Partial<Record<DirtyDraftKey, string>>,
  ) => {
    if (!replayed || snapshot.dirtyKeys.size === 0) return savedReferral;
    const draft = captureRecoveryDraft();
    const changedKeys = new Set([...snapshot.dirtyKeys].filter(key =>
      !draft || baseValues[key] === undefined || recoveredReferralValue(draft, key) !== baseValues[key],
    ));
    const conflicts = draft ? buildRecoveredDraftConflicts({
      ...draft, dirtyKeys: [...changedKeys], baseValues: canonicalCreatedDraftBaseValues(baseValues, savedReferral),
    }, savedReferral, true) : [];
    loadedReferralRef.current = savedReferral;
    setLoadedReferral(savedReferral);
    const pendingKeys = new Set([...dirtyKeysRef.current].filter(key =>
      !draft || baseValues[key] === undefined || recoveredReferralValue(draft, key) !== baseValues[key],
    ));
    // Adopt the winning tab's untouched values and provenance before building
    // the patch; a shared draft does not contain its later field sources.
    fieldsRef.current = mergeRemoteReferralFields(fieldsRef.current, savedReferral, pendingKeys);
    setFields(fieldsRef.current);
    dirtyKeysRef.current = pendingKeys;
    setDirtyKeys(pendingKeys);
    if (!pendingKeys.has("owner")) {
      ownerPrincipalIdRef.current = savedReferral.ownerId ?? "";
      setOwnerPrincipalId(ownerPrincipalIdRef.current);
    }
    if (!pendingKeys.has("conserved")) { conservedRef.current = savedReferral.conserved ?? ""; setConserved(conservedRef.current); }
    if (!pendingKeys.has("tags")) { tagsInputRef.current = workspaceTagsInput(savedReferral.tags); setTagsInput(tagsInputRef.current); }
    if (!pendingKeys.has("documents")) { documentsRef.current = documentsFromReferral(savedReferral); setDocuments(documentsRef.current); }
    if (conflicts.length > 0) {
      setRemoteChange({ referral: savedReferral, updatedBy: savedReferral.updatedBy?.name || "Another session", conflicts });
      throw new Error("This draft was saved in another session. Review the conflicting fields before saving.");
    }
    return persistExistingChanges(
      savedReferral,
      changedKeys,
      packetPatch(snapshot.initialPacket, documentHash),
    );
  };

  const uploadAndLinkInitialPacket = async (
    currentReferral: Referral,
    snapshot: ReferralSaveSnapshot,
    documentHash: string | undefined,
  ) => {
    const packet = snapshot.initialPacket;
    if (!packet || !documentHash) return currentReferral;
    setSavedAt("Uploading packet...");
    const upload = await uploadReferralPacket(currentReferral, packet, documentHash, snapshot.initialPacketCategory);
    const refreshedWorkspace = await fetchPipelineJson<{ referral?: Referral }>(`/api/referrals/${currentReferral.id}/canvas`, { cache: "no-store" });
    if (!refreshedWorkspace.referral) throw new Error("The document was saved, but the referral workspace could not be refreshed.");
    assertInitialDocumentLinked(refreshedWorkspace.referral, snapshot.initialPacketCategory, upload.document?.document_id);
    loadedReferralRef.current = refreshedWorkspace.referral;
    setLoadedReferral(refreshedWorkspace.referral);
    const refreshedDocuments = mergePendingDocumentNames(
      documentsFromReferral(refreshedWorkspace.referral),
      pendingDocumentsRef.current,
    );
    documentsRef.current = refreshedDocuments;
    setDocuments(refreshedDocuments);
    setSavedAt("Saving document...");
    const extractedForm = upload.fields
      ? populateFormFromExtraction(fieldsRef.current, upload.fields.fields, packet.name, dirtyKeysRef.current)
      : fieldsRef.current;
    const extractedKeys = changedExtractionKeys(fieldsRef.current, extractedForm, dirtyKeysRef.current);
    const extractedPatch = buildReferralCanvasPatch({
      keys: extractedKeys,
      fields: extractedForm,
      conserved: conservedRef.current,
      tags: normalizeTags(tagsInputRef.current),
      requirements: refreshedWorkspace.referral.requirements ?? [],
      existingFieldSources: refreshedWorkspace.referral.fieldSources,
    });
    const linkMutationKey = JSON.stringify(["packet-link", currentReferral.id, refreshedWorkspace.referral.version, upload.packetId, extractedPatch]);
    const linkMutationId = patchMutationIdsRef.current.get(linkMutationKey) ?? createMutationId();
    patchMutationIdsRef.current.set(linkMutationKey, linkMutationId);
    const linkedPayload = await fetchPipelineJson<{ referral?: Referral; error?: string }>(`/api/referrals/${currentReferral.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        if_match: refreshedWorkspace.referral.version,
        if_match_sections: normalizeReferralSectionVersions(refreshedWorkspace.referral.sectionVersions),
        client_mutation_id: linkMutationId,
        patch: {
          ...extractedPatch,
          documentName: packet.name,
          documentSizeBytes: packet.size,
          documentHash,
          documentStatus: "Uploaded",
          packetId: upload.packetId,
          packetStatus: upload.status,
          packetFields: upload.fields?.fields,
          packetReadiness: upload.fields?.ehr_readiness,
          packetCompleteness: upload.fields?.packet_completeness,
          packetMessage: packetUploadStatusMessage(upload.mock, upload.pageCount),
        },
      }),
    });
    if (!linkedPayload.referral) throw new Error(linkedPayload.error ?? "Could not link the packet to this referral.");
    patchMutationIdsRef.current.delete(linkMutationKey);
    loadedReferralRef.current = linkedPayload.referral;
    setLoadedReferral(linkedPayload.referral);
    setFields((current) => {
      const next = mergeExtractedFields(current, extractedForm, extractedKeys, dirtyKeysRef.current);
      fieldsRef.current = next;
      return next;
    });
    if (initialPacketRef.current === packet) {
      initialPacketRef.current = null;
      setInitialPacket(null);
    }
    return linkedPayload.referral;
  };

  const finishReferralSave = async (savedReferral: Referral, snapshot: ReferralSaveSnapshot, preserveConflicts = false) => {
    const remainingDirtyKeys = reconcileSavedDirtyKeys(
      dirtyKeysRef.current,
      snapshot,
      currentDraftValues(fieldsRef.current, conservedRef.current, tagsInputRef.current, documentsRef.current, initialPacketRef.current),
      !hasPendingDocumentUploads(pendingDocumentsRef.current, additionalFilesRef.current),
    );
    dirtyKeysRef.current = remainingDirtyKeys;
    setDirtyKeys(remainingDirtyKeys);
    setFields((current) => mergeRemoteReferralFields(current, savedReferral, remainingDirtyKeys));
    rebaseDraftTracking(savedReferral, remainingDirtyKeys, snapshot.dirtyKeys);
    if (remainingDirtyKeys.size === 0) {
      retryCanonicalIntakeRef.current = false;
      forgetVolatileReferralRecovery(savedReferral.id);
      forgetVolatileReferralRecovery(newDraftKey);
      await clearSessionDraft(savedReferral.id);
    }
    setRecoveredDraftAt("");
    setRecoveredPacketName("");
    if (!preserveConflicts) setRemoteChange(null);
    setSavedAt(referralSaveStatus(remainingDirtyKeys.size, Boolean(snapshot.initialPacket)));
  };

  const completeCreationHandoff = () => {
    if (!creationHandoffPendingRef.current) return;
    creationHandoffPendingRef.current = false;
    openPage(3);
    setShowCreationHandoff(true);
  };

  const assessmentEntryProps = () => ({
    startQuestionnaire: preparingReferralId === referralWorkspaceId || Boolean(assessmentEntryAction),
    scheduleRequested: scheduleRequested || assessmentEntryAction === "schedule",
    onScheduleRequestHandled: () => { setScheduleRequested(false); onAssessmentEntryHandled?.(); },
    beginRequested: assessmentEntryAction === "begin",
    onBeginRequestHandled: onAssessmentEntryHandled,
  });

  const saveDraft = async (confirmedDistinctReferralIds: number[] = []): Promise<Referral | null> => {
    setSaveError("");
    const blockedMessage = referralSaveBlockedMessage(uploadingDocumentIds.size, Boolean(remoteChange?.conflicts.length));
    if (blockedMessage) {
      setSaveError(blockedMessage);
      return null;
    }
    setIsSaving(true);
    isSavingRef.current = true;
    const snapshot = captureReferralSaveSnapshot(
      dirtyKeysRef.current,
      currentDraftValues(fieldsRef.current, conservedRef.current, tagsInputRef.current, documentsRef.current, initialPacketRef.current),
      initialPacketCategory,
      pendingDocumentsRef.current,
    );
    const additionalFilesSnapshot = [...additionalFilesRef.current];
    let savedReferral = loadedReferralRef.current;
    try {
      const tags = normalizeTags(tagsInputRef.current);
      const community = resolveDraftCommunity(
        fieldsRef.current.community.value,
        loadedReferralRef.current?.community ?? referral?.community,
      );
      const admissionRequirements = createDefaultAdmissionRequirements(
        loadedReferralRef.current?.requirements ?? [],
        getEvidenceByType(documentsRef.current),
        new Date().toISOString(),
        fieldsRef.current.owner.value.trim() || "Unassigned",
        ownerPrincipalIdRef.current || undefined,
        {
          date_of_birth: fieldsRef.current.dob.value,
          community,
          referral_source: fieldsRef.current.referent.value,
        },
      );
      const documentHash = await resolveInitialDocumentHash(snapshot.initialPacket, loadedReferralRef.current?.documentHash, setSavedAt);
      const persisted = await persistReferralSave(
        snapshot,
        community,
        tags,
        admissionRequirements,
        documentHash,
        confirmedDistinctReferralIds,
      );
      savedReferral = persisted.referral;
      loadedReferralRef.current = savedReferral;
      setLoadedReferral(savedReferral);
      if (persisted.created) {
        creationHandoffPendingRef.current = true;
        setCreatedWorkspaceId(savedReferral.id);
        recoveryDraftReferenceRef.current = savedReferral.id;
        onReferralSaved?.({ id: savedReferral.id, name: savedReferral.name, community: savedReferral.community });
        void preservePendingIntake().then(() => clearSessionDraft(newDraftKey)).catch(() => undefined);
        setSavedAt(snapshot.initialPacket ? "Referral created; uploading packet..." : "Referral created");
      }
      savedReferral = await uploadAndLinkInitialPacket(savedReferral, snapshot, documentHash);
      for (const [requirementId, file] of Object.entries(snapshot.pendingDocuments)) {
        savedReferral = await uploadAndLinkSupportingDocument(savedReferral, requirementId, file);
      }
      savedReferral = await uploadAdditionalFiles(savedReferral, additionalFilesSnapshot);
      await finishReferralSave(savedReferral, snapshot);
      retainQueuedAdditionalFileDraft();
      completeCreationHandoff();
      return savedReferral;
    } catch (error) {
      let latestConflict: Referral | null = null;
      if (error instanceof PipelineApiError && error.status === 409) {
        const suspectedDuplicate = getSuspectedDuplicateReview(error.payload);
        if (suspectedDuplicate) {
          creationRequestRef.current = undefined;
          setDuplicateReview(suspectedDuplicate);
          setSavedAt("Review possible duplicate");
          return null;
        }
        latestConflict = getConflictReferral(error.payload);
        if (latestConflict) receiveRemoteReferral(latestConflict, latestConflict.updatedBy?.name, true);
      }
      if (!latestConflict && savedReferral) setLoadedReferral(savedReferral);
      setSaveError(error instanceof Error ? error.message : "Could not save this referral workspace.");
      void preservePendingIntake().catch(() => undefined);
      setSavedAt(intakeSaveFailureStatus(error));
      retryCanonicalIntakeRef.current = true;
      return null;
    } finally {
      isSavingRef.current = false;
      setIsSaving(false);
    }
  };

  const saveWorkspaceDraft = (confirmedDistinctReferralIds: number[] = []): Promise<Referral | null> => queueIntakeSave(async () => {
    if (isSavingRef.current) return null;
    setCreatedWorkspaceId(null);
    setSavedAt(loadedReferralRef.current ? "Saving changes..." : "Creating referral...");
    if (!trainingIntakeMode) return saveDraft(confirmedDistinctReferralIds);
    setSaveError("");
    setSavedAt("Practice changes saved in this tab");
    return null;
  });
  const retryIntakeSave = useEffectEvent(() => saveWorkspaceDraft());

  useEffect(() => {
    // A shared draft stays a draft until its last conflict is resolved. Finish
    // the normal creation handoff even when Use latest leaves no dirty fields.
    if (referral?.id || !loadedReferral?.id || remoteChange?.conflicts.length !== 0) return;
    void retryIntakeSave();
  }, [referral?.id, loadedReferral?.id, remoteChange]);

  useEffect(() => {
    if (!loadedReferral?.id || trainingIntakeMode) return;
    const retry = () => {
      if (!retryCanonicalIntakeRef.current || retryCanonicalIntakeRunningRef.current || isSavingRef.current
        || !window.navigator.onLine || remoteChange?.conflicts.length
        || !workspaceHasQueuedChanges(dirtyKeysRef.current, pendingDocumentsRef.current, initialPacketRef.current, additionalFilesRef.current)) return;
      if (document.activeElement?.closest("[data-workspace-field]")) return;
      retryCanonicalIntakeRunningRef.current = true;
      void retryIntakeSave().finally(() => { retryCanonicalIntakeRunningRef.current = false; });
    };
    const timer = window.setInterval(retry, 10_000);
    window.addEventListener("online", retry);
    return () => { window.clearInterval(timer); window.removeEventListener("online", retry); };
  }, [loadedReferral?.id, remoteChange, trainingIntakeMode]);

  const openAssignedWork = async () => {
    if (!onOpenAssignedWork || emailSendingRef.current) return;
    await handoff.leave();
    await assessmentExitRef.current?.();
    await decisionExitRef.current?.();
    await placementExitRef.current?.();
    await preserveIntakeBeforeNavigationRef.current();
    onOpenAssignedWork();
  };

  const openClientProfile = (clientId: string) => {
    void (async () => {
      try {
        await beforeNavigationRef.current?.();
        onOpenProfile(clientId);
      } catch {
        // The active editor keeps its working copy open and explains the failure.
      }
    })();
  };

  usePersonaSwitchSave(async () => {
    if (emailSendingRef.current) throw new Error("Wait for the email delivery result before switching.");
    if (isSavingRef.current || uploadingDocumentIds.size > 0) throw new Error("Wait for the workspace and files to finish saving before switching.");
    const pending = workspaceHasPendingChanges(dirtyKeysRef.current, pendingDocumentsRef.current, initialPacketRef.current);
    if (pending && !await saveWorkspaceDraft()) throw new Error("Finish saving this intake before switching accounts.");
  });

  const openQuestionnaireFromIntake = async (intent = ++workspaceNavigationIntentRef.current) => {
    const id = activeReferralId(loadedReferralRef.current, referral);
    if (!id) return;
    await preserveIntakeBeforeNavigationRef.current();
    await intakeSaveQueueRef.current;
    if (intent !== workspaceNavigationIntentRef.current) return;
    setPreparingReferralId(id);
    openPage(2);
  };

  const continueToAssessment = async () => {
    if (trainingIntakeMode) {
      window.location.assign(toPipelinePath("/?view=referrals&screen=packet&workspaceStage=assessment&trainingAssessment=prepare&demo=1"));
      return;
    }
    await openQuestionnaireFromIntake();
  };

  const reviewExtractedField = async (
    extractedField: ExtractedField,
    action: "accept" | "edit",
    correctedValue?: string,
    allowManualOverride = true,
  ) => {
    if (!loadedReferral?.packetId || !loadedReferral.packetFields) {
      setSaveError("Wait for the packet to finish uploading and extracting before reviewing its values.");
      return;
    }

    setSaveError("");
    setReviewBusyFieldKey(extractedField.field_key);
    let fieldReviewSaved = false;
    try {
      const result = await fetchPipelineJson<PacketFieldReviewResult>(
        `/api/packets/${encodeURIComponent(loadedReferral.packetId)}/fields/${encodeURIComponent(extractedField.field_key)}/review`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            if_match: extractedField.version,
            action,
            ...(action === "edit" ? { value: correctedValue } : {}),
          }),
        },
      );
      fieldReviewSaved = true;

      const currentPacket = result.packet_fields ?? await fetchPipelineJson<PacketFieldsResponse>(
          `/api/packets/${encodeURIComponent(loadedReferral.packetId)}/fields`,
          { cache: "no-store" },
        ).catch(() => null);
      const packetFields = reviewedPacketFields(loadedReferral.packetFields, result, currentPacket);
      const {
        mappedFieldKeys,
        mappedFields,
        referralPatch,
        currentReferral,
      } = prepareReviewedExtraction({
        fieldKey: extractedField.field_key,
        packetFields,
        currentPacket,
        currentFields: fieldsRef.current,
        dirtyKeys: dirtyKeysRef.current,
        allowManualOverride,
        documentName: loadedReferral.documentName || "Uploaded packet",
        requirements: loadedReferral.requirements ?? [],
        conserved: conservedRef.current,
        tags: normalizeTags(tagsInputRef.current),
        projectionWasServerOwned: result.projection_status === "synchronized" && Boolean(result.referral),
        currentReferral: result.referral ?? loadedReferralRef.current ?? loadedReferral,
      });
      if (Object.keys(referralPatch).length === 0) {
        loadedReferralRef.current = currentReferral;
        setLoadedReferral(currentReferral);
        applyReviewedExtraction(mappedFieldKeys, mappedFields, currentReferral);
        setExtractionConflict(null);
        setSavedAt(action === "edit" ? "Correction saved" : "Extracted value confirmed");
        return;
      }
      const touchedSections = getReferralPatchSections(referralPatch as Record<string, unknown>);
      const expectedSections = normalizeReferralSectionVersions(currentReferral.sectionVersions);
      const reviewMutationKey = JSON.stringify(["extraction-review", currentReferral.id, currentReferral.version, referralPatch]);
      const reviewMutationId = patchMutationIdsRef.current.get(reviewMutationKey) ?? createMutationId();
      patchMutationIdsRef.current.set(reviewMutationKey, reviewMutationId);

      const payload = await fetchPipelineJson<{ referral?: Referral; error?: string }>(
        `/api/referrals/${currentReferral.id}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            if_match: currentReferral.version,
            if_match_sections: Object.fromEntries(
              touchedSections.map((section) => [section, expectedSections[section]]),
            ),
            client_mutation_id: reviewMutationId,
            patch: referralPatch,
          }),
        },
      );
      if (!payload.referral) throw new Error(payload.error ?? "The reviewed value could not be linked to this referral.");
      patchMutationIdsRef.current.delete(reviewMutationKey);

      loadedReferralRef.current = payload.referral;
      setLoadedReferral(payload.referral);
      applyReviewedExtraction(mappedFieldKeys, mappedFields, payload.referral);
      setExtractionConflict(null);
      setSavedAt(action === "edit" ? "Correction saved" : "Extracted value confirmed");
    } catch (error) {
      if (shouldReloadExtractionConflict(error, fieldReviewSaved)) {
        const latestPacket = await fetchPipelineJson<PacketFieldsResponse>(
          `/api/packets/${encodeURIComponent(loadedReferral.packetId)}/fields`,
          { cache: "no-store" },
        ).catch(() => null);
        const latestField = latestPacket?.fields.find((field) => field.field_key === extractedField.field_key);
        if (latestPacket && latestField) {
          setLoadedReferral((current) => current ? {
            ...current,
            packetFields: latestPacket.fields,
            packetReadiness: latestPacket.ehr_readiness,
            packetCompleteness: latestPacket.packet_completeness,
          } : current);
          setExtractionConflict({
            field: latestField,
            attemptedValue: action === "edit"
              ? correctedValue ?? ""
              : extractedField.final_value ?? extractedField.proposed_value ?? "",
            latestValue: latestField.final_value ?? latestField.proposed_value ?? "",
          });
        }
      } else if (error instanceof PipelineApiError && error.status === 409) {
        const latest = getConflictReferral(error.payload);
        if (latest) receiveRemoteReferral(latest, latest.updatedBy?.name, true);
      }
      setSaveError(error instanceof Error ? error.message : "The extracted value could not be reviewed.");
      throw error;
    } finally {
      setReviewBusyFieldKey(undefined);
    }
  };

  const applyReviewedExtraction = (
    mappedFieldKeys: ReadonlySet<PersistedFieldKey>,
    mappedFields: Record<FieldKey, PacketField>,
    latest: Referral,
  ) => {
    if (mappedFieldKeys.size === 0) return;
    setFields((current) => {
      const next = { ...current };
      for (const key of mappedFieldKeys) next[key] = mappedFields[key];
      return next;
    });
    const nextDirtyKeys = new Set(dirtyKeysRef.current);
    for (const key of mappedFieldKeys) nextDirtyKeys.delete(key);
    dirtyKeysRef.current = nextDirtyKeys;
    setDirtyKeys(nextDirtyKeys);
    rebaseDraftTracking(latest, nextDirtyKeys);
  };

  const acceptExtractedFields = async (extractedFields: ExtractedField[]) => {
    if (extractedFields.length === 0) return;
    setIsBulkReviewing(true);
    setSaveError("");
    try {
      for (const extractedField of extractedFields) {
        await reviewExtractedField(extractedField, "accept", undefined, false);
      }
      setSavedAt(`${extractedFields.length} extracted values confirmed`);
    } finally {
      setIsBulkReviewing(false);
    }
  };

  const resolveRemoteConflict = (conflict: RemoteFieldConflict, useLatest: boolean) => {
    const latest = remoteChange?.referral;
    if (!latest) return;
    const remainingConflicts = remoteChange.conflicts.filter((item) => item.key !== conflict.key);
    const nextDirtyKeys = new Set(dirtyKeysRef.current);
    if (useLatest) {
      applyLatestConflictValue(conflict.key, latest);
      nextDirtyKeys.delete(conflict.key);
      delete draftBaseValuesRef.current[conflict.key];
    } else {
      draftBaseValuesRef.current = {
        ...draftBaseValuesRef.current,
        [conflict.key]: referralBaseDraftValue(latest, conflict.key),
      };
    }
    dirtyKeysRef.current = nextDirtyKeys;
    setDirtyKeys(nextDirtyKeys);
    if (remainingConflicts.length === 0) rebaseDraftTracking(latest, nextDirtyKeys);
    setRemoteChange({
      ...remoteChange,
      conflicts: remainingConflicts,
    });
    if (!useLatest && (referral?.id || remainingConflicts.length > 0)) commitIntakeCell(conflict.key, true);
  };

  const applyLatestConflictValue = (key: DirtyDraftKey, latest: Referral) => {
    if (isPersistedFieldKey(key)) {
      setFields((current) => {
        const next = {
          ...current,
          [key]: {
            ...current[key],
            value: referralDraftValue(latest, key),
            sourceFile: latest.fieldSources?.[key],
          },
        };
        fieldsRef.current = next;
        return next;
      });
      if (key === "owner") {
        ownerPrincipalIdRef.current = latest.ownerId ?? "";
        setOwnerPrincipalId(latest.ownerId ?? "");
      }
      return;
    }
    if (key === "tags") {
      const nextTags = workspaceTagsInput(latest.tags);
      tagsInputRef.current = nextTags;
      setTagsInput(nextTags);
      return;
    }
    if (key === "documents") {
      const nextDocuments = documentsFromReferral(latest);
      documentsRef.current = nextDocuments;
      setDocuments(nextDocuments);
      return;
    }
    if (key === "conserved") {
      const nextConserved = latest.conserved ?? "";
      conservedRef.current = nextConserved;
      setConserved(nextConserved);
      return;
    }
    initialPacketRef.current = null;
    setInitialPacket(null);
  };

  const discardRecoveredDraft = () => {
    const current = loadedReferralRef.current;
    if (current) {
      const restoredFields = fieldsFromReferral(fieldsRef.current, current);
      const restoredTags = workspaceTagsInput(current.tags);
      const restoredDocuments = documentsFromReferral(current);
      const restoredCategory = initialDocumentCategoryFromReferral(current);
      fieldsRef.current = restoredFields;
      setFields(restoredFields);
      conservedRef.current = current.conserved ?? "";
      setConserved(current.conserved ?? "");
      tagsInputRef.current = restoredTags;
      setTagsInput(restoredTags);
      documentsRef.current = restoredDocuments;
      setDocuments(restoredDocuments);
      initialPacketCategoryRef.current = restoredCategory;
      setInitialPacketCategory(restoredCategory);
    } else {
      const restoredFields = { ...initialFields, name: { ...initialFields.name, value: referral?.name ?? "" }, referralReceived: { ...initialFields.referralReceived, value: calendarToday() } };
      fieldsRef.current = restoredFields;
      setFields(restoredFields);
      conservedRef.current = "";
      setConserved("");
      tagsInputRef.current = "";
      setTagsInput("");
      documentsRef.current = {};
      setDocuments({});
      initialPacketCategoryRef.current = "face_sheet";
      setInitialPacketCategory("face_sheet");
    }
    initialPacketRef.current = null;
    setInitialPacket(null);
    const cleanKeys = new Set<DirtyDraftKey>();
    dirtyKeysRef.current = cleanKeys;
    setDirtyKeys(cleanKeys);
    clearDraftTracking();
    setRemoteChange(null);
    setRecoveredDraftAt("");
    setRecoveredPacketName("");
    void clearSessionDraft(current?.id ?? referral?.id ?? newDraftKey);
    setSavedAt(current ? "Saved chart kept; unsaved edits discarded" : "Unfinished intake cleared");
  };

  const fieldCount = countCompleteFields(fields, visibleChartFieldKeys);
  const admissionDocumentCount = requirements.filter((requirement) => Boolean(documents[requirement.id])).length;
  const attachmentCount = attachments.filter((attachment) => Boolean(documents[attachment.id])).length;
  const workspaceTitle = formatClientIdentityTitle({
    name: loadedReferral?.name?.trim()
      || referral?.name?.trim()
      || fields.name.value.trim()
      || "New referral",
    gender: loadedReferral?.gender || fields.gender.value,
    community: loadedReferral?.community || referral?.community || fields.community.value,
    referralId: loadedReferral?.id ?? referral?.id,
  });
  const workspacePresentation = getWorkspacePresentation(
    loadedReferral,
    admissionDocumentCount,
    attachmentCount,
    permissionReadOnly,
  );
  const { readOnly, historicalReadOnly, steps } = workspacePresentation;
  const workspaceSteps = trainingAssessmentMode
    ? savedWorkspaceSteps.filter((step) => step.page !== "workflow" && step.page !== "email")
    : workspacePresentation.usesSourceProfile && !historicalReadOnly
      ? [...steps, savedWorkspaceSteps[3]] : steps;
  const navigableWorkspaceSteps: ReadonlyArray<WorkspaceStep> = loadedReferral?.chartSource && !historicalReadOnly
    ? [{ page: 1, label: "Intake" }, ...workspaceSteps]
    : workspaceSteps;
  const chartPage = workspacePresentation.usesSourceProfile || historicalReadOnly ? 1 : 3;
  const displayedPage = visibleWorkspacePage(activePage, navigableWorkspaceSteps);
  // Preparation is the Chart's editing view; the underlying assessment route
  // still owns question position, recovery, and the single saved assessment.
  const chartPreparation = designV2 && displayedPage === 2 && routedWorkspaceLocation.assessmentMode === "prepare";
  const signInHandoff = designV2 && !trainingAssessmentMode && !historicalReadOnly;
  const handoffChartReview = signInHandoff && displayedPage === "email" && loadedReferral?.admissionDecision?.outcome === "accepted" && Boolean(assessmentSummary.assessmentId) && !assessmentSummary.signedAt;
  // Redesign vertical flow (docs/design/DECISIONS.md, "Record layout").
  const verticalFlow = designV2 && !phone;
  const railActivePage = chartPreparation || (displayedPage === 1 && loadedReferral && !navigableWorkspaceSteps.some((step) => step.page === 1)) ? chartPage : displayedPage;
  // Recording a later decision does not finish an unsigned assessment. Every
  // step stays reachable for the remaining work and for reviewing filed work.
  const railSteps = navigableWorkspaceSteps.filter((step) => step.page !== "workflow" || !navigableWorkspaceSteps.some((entry) => entry.page === 2));
  const railStepIndex = railSteps.findIndex((step) => step.page === railActivePage);
  const nextWorkspaceStep = railStepIndex >= 0 ? railSteps[railStepIndex + 1] : undefined;
  const readingAssessment = (displayedPage === 2 || displayedPage === 3 || handoffChartReview) && !historicalReadOnly;
  const readingDecision = displayedPage === "workflow" && Boolean(loadedReferral);
  // Kept-mounted steps (docs/design/DECISIONS.md, "Kept-mounted steps"): on wide screens with the
  // redesign, Chart, Assessment, Decision, and Handoff load once and stay mounted; one shows at a
  // time, as before. Switching shows another without unmounting, so no step has to finish saving first.
  const recordStack = verticalFlow && Boolean(loadedReferral) && !historicalReadOnly && !workspacePresentation.usesSourceProfile && !trainingAssessmentMode && !trainingIntakeMode;
  const stackVisible = recordStack && recordStepPages.has(displayedPage);
  const stackSteps = recordStack ? recordStepOrder.filter((page) => navigableWorkspaceSteps.some((step) => step.page === page)) : [];
  useEffect(() => {
    if (readingAssessment || (signInHandoff && displayedPage === "email")) setAssessmentVisitedReferral(referralWorkspaceId);
  }, [readingAssessment, signInHandoff, displayedPage, referralWorkspaceId]);
  useEffect(() => {
    if (readingDecision || decisionReviewTarget) setDecisionVisitedReferral(referralWorkspaceId);
  }, [readingDecision, decisionReviewTarget, referralWorkspaceId]);
  useEffect(() => {
    if (displayedPage === "files") setFilesVisitedReferral(referralWorkspaceId);
  }, [displayedPage, referralWorkspaceId]);
  const editingControlsVisible = showWorkspaceEditingControls(trainingAssessmentMode, readOnly);
  const trashControlVisible = showWorkspaceTrashControl(loadedReferral, canSupervise, readOnly);
  const referralContextPacketFields = (loadedReferral?.packetFields ?? []).filter(
    (field) => extractedCanvasFieldKeys(field.field_key).length > 0,
  );
  const intakeSuggestions = intakePreviewSuggestions(fields, intakeExtraction.previews, new Set([...dirtyKeys, ...dismissedSuggestionKeys]));
  const suggestionCount = visibleChartFieldKeys.filter((key) => intakeSuggestions[key] && !intakeSuggestions[key]?.conflicting).length;
  const packetEvidenceVersion = referralPacketEvidenceVersion(loadedReferral);
  const hasPendingWorkspaceChanges = workspaceHasPendingChanges(dirtyKeys, pendingDocuments, initialPacket) || additionalFiles.length > 0;
  const hasReferral = hasReferralRecord(loadedReferral, referral?.id);
  // Redesign: a new referral's Create referral sits at the bottom right of the intake, where the form ends,
  // like Next section and Review assessment on the other steps (owner, 2026-09-26).
  const intakeFooterSave = designV2 && !hasReferral;
  const renderSaveControl = () => <WorkspaceSaveControl
    saving={isSaving}
    hasReferral={hasReferral}
    hasChanges={hasPendingWorkspaceChanges}
    blocked={workspaceSaveIsBlocked(uploadingDocumentIds, remoteChange)}
    onSave={saveWorkspaceDraft}
    retry={false}
  />;
  const queuedFileCount = Object.keys(pendingDocuments).length + Number(Boolean(initialPacket)) + additionalFiles.length;
  const saveStatus = referralDraftSaveStatus(savedAt, hasReferral, queuedFileCount);
  const decisionSaveForCurrent = decisionSaveState.referralId === referralWorkspaceId ? decisionSaveState : null;
  const decisionSaveNotice = Boolean(decisionSaveForCurrent && (decisionSaveForCurrent.pending > 0 || decisionSaveForCurrent.failed > 0));
  const assessmentSaveForCurrent = assessmentSaveState.referralId === referralWorkspaceId && assessmentSaveState.assessmentId ? assessmentSaveState : null;
  const assessmentSaveNotice = Boolean(!readingAssessment && assessmentSaveForCurrent && (assessmentSaveForCurrent.dirty || assessmentSaveForCurrent.error || assessmentSaveForCurrent.pendingOfflineSaves > 0 || assessmentSaveForCurrent.appointmentDraft || assessmentSaveForCurrent.appointmentSaving));

  const moveWorkspaceToTrash = async () => {
    const current = loadedReferralRef.current;
    if (!current) return;
    setIsDeleting(true);
    setDeleteError("");
    try {
      await Promise.allSettled([intakeSaveQueueRef.current, fileUploadQueueRef.current]);
      const latest = await fetchPipelineJson<{ referral: Referral }>(`/api/referrals/${current.id}`, { cache: "no-store" });
      await fetchPipelineJson(`/api/referrals/${current.id}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ if_match: latest.referral.version, client_mutation_id: deleteMutationIdRef.current }),
      });
      await clearSessionDraft(current.id);
      setDeleteDialogOpen(false);
      onReferralDeleted?.();
    } catch (error) {
      setDeleteError(error instanceof Error ? error.message : "The workspace could not be moved to trash.");
    } finally {
      setIsDeleting(false);
    }
  };

  const renderRestoredEdits = () => (
    recoveredDraftAt ? (
          <section aria-label="Restored edits" className="mb-3 flex flex-wrap items-center justify-between gap-3 border-l-2 border-[#0f8b73] bg-[#effaf5] px-4 py-3" aria-live="polite">
            <div>
              <div className="text-[12px] font-black text-[#174f43]">
                Unfinished edits restored
              </div>
              <div className="mt-1 text-[11px] text-[#3c665d]">
                {hasReferral
                  ? "These edits are back in the form, but aren't saved to the chart yet."
                  : "Continue intake, then choose Create referral when you're ready."}
                {recoveredPacketName ? <span className="block">Re-select {recoveredPacketName} before uploading the packet.</span> : null}
              </div>
            </div>
            <button type="button" onClick={discardRecoveredDraft} className="h-8 border border-[#0f8b73] px-3 text-[10px] font-black text-[#174f43] hover:bg-white">
              Discard unsaved edits
            </button>
          </section>
        ) : null
  );

  const renderWorkspaceConflicts = () => (
    remoteChange && remoteChange.conflicts.length > 0 ? (
          <section aria-label="Remote changes" className="mb-3 border border-[#d5b75b] bg-[#fffbe8] px-4 py-3" aria-live="assertive">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="text-[12px] font-black text-[#4e451d]">{remoteChange.updatedBy} updated this referral.</div>
                <div className="mt-1 text-[11px] leading-5 text-[#6a6031]">
                  Choose which value to keep for the fields changed in both sessions.
                </div>
              </div>
            </div>
            {remoteChange.conflicts.length > 0 ? (
              <div className="mt-3 divide-y divide-[#dfd39c] border-y border-[#dfd39c]">
                {remoteChange.conflicts.map((conflict) => (
                  <div key={conflict.key} className="grid gap-3 py-3 md:grid-cols-[150px_minmax(0,1fr)_minmax(0,1fr)_auto] md:items-center">
                    <div className="text-[11px] font-black text-[#111111]">{conflict.label}</div>
                    <div className="min-w-0">
                      <div className="text-[9px] font-black uppercase tracking-[0.08em] text-[#737373]">Your draft</div>
                      <div className="mt-1 break-words text-[11px] text-[#303638]">{conflict.localValue || "Empty"}</div>
                    </div>
                    <div className="min-w-0">
                      <div className="text-[9px] font-black uppercase tracking-[0.08em] text-[#737373]">Latest saved</div>
                      <div className="mt-1 break-words text-[11px] text-[#303638]">{conflict.remoteValue || "Empty"}</div>
                    </div>
                    <div className="flex gap-2">
                      <button type="button" onClick={() => resolveRemoteConflict(conflict, false)} className="h-8 border border-[#111111] px-3 text-[10px] font-black hover:bg-white">Keep mine</button>
                      <button type="button" onClick={() => resolveRemoteConflict(conflict, true)} className="h-8 bg-[#111111] px-3 text-[10px] font-black text-white hover:bg-[#0f8b73]">Use latest</button>
                    </div>
                  </div>
                ))}
              </div>
            ) : null}
          </section>
        ) : null
  );

  const renderExtractionConflict = () => (
    extractionConflict ? (
          <section aria-label="Extracted field conflict" className="mb-3 border border-[#d4a39d] bg-[#f7faf9] px-4 py-3" aria-live="assertive">
            <div className="text-[12px] font-black text-[#7c3229]">This extracted field was reviewed in another session.</div>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <div><span className="text-[9px] font-black uppercase text-[#737373]">Your value</span><div className="mt-1 text-[11px]">{extractionConflict.attemptedValue || "Empty"}</div></div>
              <div><span className="text-[9px] font-black uppercase text-[#737373]">Latest saved</span><div className="mt-1 text-[11px]">{extractionConflict.latestValue || "Empty"}</div></div>
            </div>
            <div className="mt-3 flex gap-2">
              <button type="button" onClick={() => setExtractionConflict(null)} className="h-8 border border-[#7c3229] px-3 text-[10px] font-black text-[#7c3229]">Use latest</button>
              <button
                type="button"
                onClick={() => void reviewExtractedField(extractionConflict.field, "edit", extractionConflict.attemptedValue).catch(() => undefined)}
                className="h-8 bg-[#7c3229] px-3 text-[10px] font-black text-white"
              >
                Apply mine
              </button>
            </div>
          </section>
        ) : null
  );

  const renderWorkspaceSyncStatus = () => remoteChange && remoteChange.conflicts.length === 0 ? (
    <span role="status" data-testid="workspace-sync-status" className={workspaceFolderStyles.syncStatus} title={`Changes from ${remoteChange.updatedBy} were merged into your open draft.`}>
      <CheckCircle2 size={16} aria-hidden="true" />
      <span className="sr-only">Changes from {remoteChange.updatedBy} were merged into your open draft.</span>
    </span>
  ) : null;

  const renderWorkspaceActions = () => (
            <div className={workspaceFolderStyles.actions}>
              {renderWorkspaceSyncStatus()}
              <StartReferralFromChart
                sourceReferralId={loadedReferral?.id}
                allowed={Boolean(loadedReferral?.clientId && isImportedWorkspace(loadedReferral) && !loadedReferral.chartSource && !trainingAssessmentMode && !trainingIntakeMode)}
                inFolder
                beforeStart={async () => {
                  if (emailSendingRef.current) throw new Error("Wait for the email delivery result before starting an intake.");
                  await handoff.leave();
                  await assessmentNavigationRef.current?.();
                  await preservePendingIntake();
                  await intakeSaveQueueRef.current;
                }}
              />
              {/* Redesign rail: no Workspaces link (owner, 2026-09-26); the sidebar already has it. */}
              {!readingAssessment && !verticalFlow ? <WorkspaceAssignedWorkControl
                referral={loadedReferral}
                available={onOpenAssignedWork}
                onOpen={openAssignedWork}
                disabled={draftRecoveryLoading || emailSending}
              /> : null}
              {editingControlsVisible && !intakeFooterSave ? renderSaveControl() : null}
            </div>
  );

  const renderWorkspaceTools = () => (
            <div className={workspaceFolderStyles.recordTools} role="group" aria-label="Workspace tools">
              {hasReferral || displayedPage === "files" ? <button
                type="button"
                onClick={() => void navigatePage("files")}
                aria-current={displayedPage === "files" ? "page" : undefined}
                aria-label="Workspace files"
                title="Files"
                className={workspaceFolderStyles.utilityTab}
              >
                <FolderOpen size={18} aria-hidden="true" />
                <span>{workspacePresentation.filesLabel}</span>
              </button> : null}
              <button
                type="button"
                onClick={() => void navigatePage("activity")}
                aria-current={displayedPage === "activity" ? "page" : undefined}
                aria-label="Workspace activity"
                title="Activity"
                className={workspaceFolderStyles.utilityTab}
              >
                <History size={18} aria-hidden="true" />
                <span>Activity</span>
              </button>
              {trashControlVisible ? (
                <button
                  type="button"
                  className={`${workspaceFolderStyles.utilityTab} ${workspaceFolderStyles.trashTab}`}
                  aria-label="Move workspace to trash"
                  title="Move workspace to trash"
                  disabled={isDeleting}
                  onClick={() => {
                    setDeleteError("");
                    setDeleteDialogOpen(true);
                  }}
                ><Trash2 size={16} aria-hidden="true" /><span>Trash</span></button>
              ) : null}
            </div>
  );

  const renderWorkspaceHeader = () => (
    <div id="workspace-record-rail" data-testid="workspace-folder-header" className={workspaceFolderStyles.header} data-focused={assessmentFocused || undefined} data-reading-assessment={readingAssessment || undefined}>
          <div className={workspaceFolderStyles.tabRow}>
            <h1 data-testid="workspace-identity-title" className={workspaceFolderStyles.identity} title={workspaceTitle}>
              <span className={workspaceFolderStyles.nameLabel}>{workspaceTitle}</span>
            </h1>
            {verticalFlow && loadedReferral ? (
              <div className={workspaceFolderStyles.railMeta}>
                <span>{`Referral #${loadedReferral.id}`}{loadedReferral.community ? ` · ${loadedReferral.community}` : ""}</span>
              </div>
            ) : null}
            {renderWorkspaceTools()}
            {/* Notes stay beside preparation and the interview; other steps use the compact button. */}
            {designV2 && loadedReferral && (phone || displayedPage !== 2) && !trainingAssessmentMode && !trainingIntakeMode ? <ClientNotesButton key={loadedReferral.id} inline={phone} referralId={loadedReferral.id} readOnly={permissionReadOnly || historicalReadOnly} /> : null}
            <WorkspaceStageNavigation chartReferenceRef={setChartReferenceSource} showFiles={hasReferral || displayedPage === "files"} steps={navigableWorkspaceSteps} activePage={railActivePage} onOpen={(page) => void navigatePage(page)} progress={designV2 ? workspaceStepProgress(loadedReferral && assumedAdmissionDate(loadedReferral) ? "admitted" : loadedReferral?.workflowStatus, assessmentSummary) : undefined} details={designV2 ? workspaceStepDetails(loadedReferral, assessmentSummary) : undefined} />
            {recordStack && stackVisible && editingControlsVisible ? renderSaveCenter() : null}
            {/* Redesign: no "is editing" pills in the rail (owner, 2026-09-26). Saves still refuse and
                explain conflicting edits (renderWorkspaceConflicts). */}
            {renderWorkspaceActions()}
          </div>
          {((Boolean(saveError) && !(recordStack && stackVisible && editingControlsVisible)) || (editingControlsVisible && !stackVisible && displayedPage !== 2 && (displayedPage !== "email" || Boolean(isSaving || hasPendingWorkspaceChanges || saveStatus === deviceOnlySaveStatus)) && (!(decisionSaveNotice || assessmentSaveNotice) || Boolean(isSaving || hasPendingWorkspaceChanges || saveStatus === deviceOnlySaveStatus)))) ? (
            <WorkspaceSaveStatus
              status={saveStatus}
              error={saveError}
              createdWorkspaceId={createdWorkspaceId}
              referralId={editableReferralId}
              hasReferral={hasReferral}
              saving={isSaving}
              dirtyCount={dirtyKeys.size}
              queuedFileCount={queuedFileCount}
              retryLabel={referral?.id && loadedReferral?.id !== referral.id ? "Retry loading" : undefined}
              onRetry={referral?.id && loadedReferral?.id !== referral.id ? () => setReferralLoadRetry(value => value + 1) : hasReferral && hasPendingWorkspaceChanges ? () => void saveWorkspaceDraft() : undefined}
            />
          ) : null}
        </div>
  );

  const renderPacketReview = () => (
    referralDocumentAutofillEnabled && (loadedReferral?.workspaceStatus !== "historical" || referralContextPacketFields.length) ? (
              <PacketExtractionReview
                fields={referralContextPacketFields}
                packetId={loadedReferral?.packetId}
                fileName={loadedReferral?.documentName || "the uploaded packet"}
                status={extraction?.status}
                hasPacket={Boolean(loadedReferral?.packetId)}
                developmentOnly={loadedReferral?.packetMessage?.startsWith("Development")}
                busyFieldKey={reviewBusyFieldKey}
                bulkBusy={isBulkReviewing}
                onAccept={(field) => reviewExtractedField(field, "accept")}
                onAcceptAll={acceptExtractedFields}
                onEdit={(field, value) => reviewExtractedField(field, "edit", value)}
              />
            ) : null
  );

  const renderDocumentUpload = (collapsible: boolean, showChecklist = true, uploadOnly = false) => (
    <ReferralDocumentUpload
      readOnly={readOnly || draftRecoveryLoading || uploadOnly && !handoff.editable}
      collapsible={collapsible}
      uploadOnly={uploadOnly}
      queued={[
        ...(initialPacket ? [{ file: initialPacket, category: initialPacketCategory }] : []),
        ...Object.entries(pendingDocuments).map(([id, file]): LabeledReferralFile => {
          const requirement = [...requirements, ...attachments].find((item) => item.id === id);
          return { file, category: requirement ? documentCategoryForRequirement(requirement.type) : "other" };
        }),
        ...additionalFiles,
      ]}
      files={workspaceFiles}
      filesLoading={workspaceFilesLoading}
      filesError={workspaceFilesError}
      onRetryFiles={() => setWorkspaceFilesRevision((revision) => revision + 1)}
      onAdd={uploadOnly ? attachAdditionalFiles : addLabeledFiles}
      onRemove={removeQueuedFile}
      uploading={isSaving || uploadingDocumentIds.size > 0}
    >
      {uploadOnly && saveError ? <div role="alert"><p>{saveError}</p><button type="button" className={intakeFormStyles.checklistToggle} disabled={isSaving || uploadingDocumentIds.size > 0} onClick={() => void saveWorkspaceDraft()}>Retry upload</button></div> : null}
      {historicalReadOnly ? <p className="text-sm text-[#52655d]">Files in this imported chart can be opened and downloaded. Add new files to the current referral.</p> : null}
      {!uploadOnly ? renderPacketReview() : null}
      {showChecklist ? <>
        <button type="button" className={intakeFormStyles.checklistToggle}
          aria-expanded={documentChecklistOpen}
          aria-controls={`${documentChecklistId}-${collapsible ? "chart" : "intake"}`}
          onClick={() => setDocumentChecklistOpen((open) => !open)}>
          Document checklist <ChevronDown size={18} aria-hidden="true" />
        </button>
        <div id={`${documentChecklistId}-${collapsible ? "chart" : "intake"}`} hidden={!documentChecklistOpen} className={intakeFormStyles.checklistContent}>
        <ul className="mt-2 grid gap-x-6 sm:grid-cols-2">
          {[...requirements, ...attachments].map((item) => {
            const filename = getRequirementReviewValue(item, documents[item.id], loadedReferral);
            const queued = Boolean(pendingDocuments[item.id]) || additionalFiles.some((entry) => entry.category === documentCategoryForRequirement(item.type)) || Boolean(initialPacket && item.type === initialPacketCategory);
            const pending = queued || uploadingDocumentIds.has(item.id);
            return <li key={item.id} className="flex items-start justify-between gap-3 border-b border-[#edf0ee] py-3 text-[13px]">
              <span>{item.label}{filename ? <small className="mt-1 block break-all text-[#52655d]">{filename}</small> : null}</span>
              <span className={pending ? "text-[#755618]" : filename ? "text-[#08735e]" : "text-[#66736c]"}>{pending ? "Pending" : filename ? "Received" : "Not added"}</span>
            </li>;
          })}
        </ul>
        </div>
      </> : null}
    </ReferralDocumentUpload>
  );

  const renderCreationHandoff = () => showCreationHandoff && loadedReferral && displayedPage === chartPage ? (
    <section aria-label="Workspace created" className={intakeFormStyles.created}>
      <Check size={18} aria-hidden="true" />
      <span>Workspace created<span className="sr-only"> · {loadedReferral.name}</span></span>
      <button type="button" aria-label="Dismiss workspace next steps" onClick={() => {
        setShowCreationHandoff(false);
        onWorkspaceLocationChange?.({ view: "chart" });
      }}><X size={18} aria-hidden="true" /></button>
    </section>
  ) : null;

  const renderMeetClient = () => <AssessmentChartWorkspace key={referralWorkspaceId} referralId={referralWorkspaceId} emailPage embedded
                active={displayedPage === "email"} sourceVersion={designV2 ? loadedReferral?.version : undefined}
                onReferralChange={applyConfirmedWorkflowReferral}
                onSendingChange={(sending) => { emailSendingRef.current = sending; setEmailSending(sending); }}
                emailDraft={handoff}
                fileUpload={displayedPage === "email" ? renderDocumentUpload(false, false, true) : undefined}
                fileUploadPending={uploadingDocumentIds.size > 0 || additionalFiles.length > 0}
                onOpenIntake={() => void navigatePage(1)}
                onOpenFiles={() => void navigatePage("files")} onOpenAssessment={() => void navigatePage(2, undefined, "review")}
                onOpenDecision={() => void navigatePage("workflow")}
                finishActions={onOpenAssignedWork ? <button type="button" disabled={emailSending || emailFinishing} onClick={() => {
                  setEmailFinishing(true);
                  void openAssignedWork().catch((error) => setSaveError(error instanceof Error ? error.message : "The workspace could not be saved.")).finally(() => setEmailFinishing(false));
                }} className="min-h-12 rounded-md bg-primary px-6 text-[16px] font-semibold text-paper hover:bg-primary-hover focus-visible:outline-2 disabled:opacity-50">{emailFinishing ? "Saving..." : "Close workspace"}</button> : null} />;
  const renderEmailStep = () => handoffChartReview ? null : (
            <PacketPage id="packet-email" title="Handoff" flush>
              <WorkspaceChartFolder>
              {loadedReferral ? <ReferralWorkflowPanel key={`placement-${referralWorkspaceId}`} referral={loadedReferral} placementOnly workspaceActive={displayedPage === "email"}
                beforeWorkspaceExitRef={placementExitRef}
                onReferralChange={applyConfirmedWorkflowReferral}
                onOpenIntake={() => void navigatePage(1)}
                onOpenAssessment={() => void navigatePage(2)}
                onOpenFiles={() => void navigatePage("files")}
                onOpenDecision={() => void navigatePage("workflow")}
                onOpenEmail={() => void navigatePage("email")}
                onOpenProfile={openClientProfile}>{renderMeetClient()}</ReferralWorkflowPanel> : renderMeetClient()}
              </WorkspaceChartFolder>
            </PacketPage>
  );
  const renderDecisionStep = (active: boolean, current: Referral) => (
            <PacketPage id="admission-workflow" title="Decision" flush>
              <WorkspaceChartFolder>
                <ReferralWorkflowPanel
                  referral={current}
                  workspaceActive={active}
                  decisionReviewTarget={displayedPage === 2 ? decisionReviewTarget : null}
                  confirmRecommendation={signInHandoff}
                  beforeWorkspaceNavigationRef={assessmentNavigationRef}
                  beforeWorkspaceExitRef={decisionExitRef}
                  onRequirementStateChange={({ pending, failed }) => setDecisionSaveState({ referralId: current.id, pending, failed })}
                  onDone={onOpenAssignedWork ? openAssignedWork : undefined}
                  onReferralChange={applyConfirmedWorkflowReferral}
                  onOpenIntake={() => void navigatePage(1)}
                  onOpenAssessment={() => void navigatePage(2)}
                  onOpenFiles={() => void navigatePage("files")}
                  onOpenEmail={() => void navigatePage("email")}
                  onOpenProfile={openClientProfile}
                />
              </WorkspaceChartFolder>
            </PacketPage>
  );
  const renderAssessmentStep = (active: boolean, title: string, chartSlot?: HTMLElement | null) => (
            <PacketPage id="packet-page-2" title={title} flush>
                <AssessmentWorkspace
                  workspaceActive={active && !draftRecoveryLoading}
                  readOnly={permissionReadOnly}
                  referralId={referralWorkspaceId}
                  referral={loadedReferral ?? undefined}
                  referralFiles={workspaceFiles}
                  onDecisionReviewTarget={!signInHandoff && !trainingAssessmentMode && !historicalReadOnly ? setDecisionReviewTarget : undefined}
                  signInHandoff={signInHandoff}
                  handoffReview={handoffChartReview}
                  recommendationControl={loadedReferral && !permissionReadOnly && !trainingAssessmentMode ? (assessmentId, onSavingChange) => <ReferralWorkflowPanel key={assessmentId} compactRecommendation recommendationAssessmentId={assessmentId} onSavingChange={onSavingChange} referral={loadedReferral} onReferralChange={applyConfirmedWorkflowReferral} onOpenIntake={() => openPage(1)} onOpenAssessment={() => openPage(2)} onOpenFiles={() => openPage("files")} onOpenEmail={() => openPage("email")} onOpenProfile={openClientProfile} /> : undefined}
                  trainingAssessmentMode={trainingAssessmentMode}
                  trainingAssessmentSection={trainingAssessmentSection}
                  initialSection={routedWorkspaceLocation.assessmentSection ?? lastAssessmentSectionRef.current}
                  initialQuestion={routedWorkspaceLocation.assessmentQuestion ?? lastAssessmentQuestionRef.current}
                  initialLocation={routedWorkspaceLocation}
                  assignedAssessorId={loadedReferral?.ownerId}
                  {...assessmentEntryProps()}
                  workspaceTitle={workspaceTitle}
                  {...assessmentChartProps(Boolean(chartSlot))}
                  chartSlot={chartSlot}
                  onStartInterview={() => { setShowCreationHandoff(false); openPage(2, undefined, "interview"); }}
                  onPrepareAssessment={() => { setShowCreationHandoff(false); openPage(2, undefined, "prepare"); }}
                  chartReferenceSource={!phone && displayedPage === 2 ? chartReferenceSource : null}
                  sectionJumps={!chartSlot || displayedPage === 2}
                  questionsOnScreen={displayedPage === 2 || handoffChartReview}
                  chartDocuments={renderChartDocuments()}
                  onOpenChart={() => openPage(3)}
                  onOpenFiles={() => openPage("files")}
                  onReviewAssessment={() => openPage(2, undefined, "review")}
                  onOpenAssessment={() => openPage(2, undefined, null)}
                  beforeWorkspaceNavigationRef={assessmentNavigationRef}
                  beforeWorkspaceExitRef={assessmentExitRef}
                  packetEvidenceVersion={packetEvidenceVersion}
                  onSummaryChange={setAssessmentSummary}
                  onSaveStateChange={(state) => setAssessmentSaveState({ referralId: referralWorkspaceId, ...state })}
                  onContinueToWorkflow={() => openPage("workflow")}
                  onOpenFinish={() => openPage("email")}
                  onOpenWorkspace={() => openPage(3)}
                  workspaceRailShown={interviewRailShown}
                  onOpenAssignedWork={onOpenAssignedWork ? openAssignedWork : undefined}
                  onActiveSectionChange={(section, location, reflectRoute = true) => {
                    lastAssessmentSectionRef.current = section;
                    lastAssessmentQuestionRef.current = location.assessmentQuestion;
                    if (location.assessmentMode !== "review") lastAssessmentLocationRef.current = location;
                    const previous = publishedAssessmentSectionRef.current;
                    publishedAssessmentSectionRef.current = section;
                    // Mount-time section publication is not a deliberate navigation choice.
                    if (resumeWorkflowOnOpen && !entryResolvedRef.current && previous === undefined) return;
                    if (previous !== undefined && previous !== section) entryResolvedRef.current = true;
                    if (activePage === 2) onWorkspaceLocationChange?.(location, reflectRoute);
                  }}
                  onAssessmentSaved={async (assessment, savedReferral) => {
                    if (savedReferral) {
                      receiveRemoteReferral(savedReferral, savedReferral.updatedBy?.name, true);
                      return;
                    }
                    if (assessment.status !== "complete" || !assessment.signed_at) return;
                    const current = loadedReferralRef.current;
                    if (!current) return;
                    const canvas = await fetchPipelineJson<{
                      referral?: Referral;
                    }>(`/api/referrals/${current.id}/canvas`, { cache: "no-store" });
                    if (canvas.referral) receiveRemoteReferral(canvas.referral, canvas.referral.updatedBy?.name, true);
                  }}
                />
            </PacketPage>
  );
  // One place for the whole record's saving (owner, 2026-09-26: "if we need a save, or a collection area
  // that will help, then let's make it deliberate"): one line when all is well; what is saving or failed,
  // and how to fix it, when not. Uses each part's existing save state and wording.
  const renderSaveCenter = () => {
    const assessment = assessmentSaveForCurrent;
    const decision = decisionSaveForCurrent;
    // Each part: a short state for the narrow rail, the full existing message on hover and for screen readers.
    const parts: { key: string; label: string; failed: boolean; state: string; detail: string; action?: ReactNode }[] = [];
    if (saveError || isSaving || hasPendingWorkspaceChanges) parts.push({ key: "referral", label: "Referral details", failed: Boolean(saveError),
      state: saveError ? "Not saved" : "Saving…", detail: saveError || saveStatus,
      action: saveError && hasReferral && hasPendingWorkspaceChanges ? <button type="button" aria-label="Retry saving" onClick={() => void saveWorkspaceDraft()} disabled={isSaving}>Retry</button> : undefined });
    if (assessment && (assessment.error || assessment.pendingOfflineSaves > 0 || assessment.appointmentSaving || assessment.appointmentDraft)) parts.push({ key: "assessment", label: "Assessment", failed: assessment.error,
      state: assessment.error ? "Needs attention" : assessment.pendingOfflineSaves > 0 ? `${assessment.pendingOfflineSaves} to sync` : assessment.appointmentSaving ? "Appointment saving…" : "Appointment not booked",
      detail: assessment.error ? "Assessment needs attention. Check its save status." : assessment.pendingOfflineSaves > 0 ? `${assessment.pendingOfflineSaves} assessment change${assessment.pendingOfflineSaves === 1 ? "" : "s"} waiting to sync.` : assessment.appointmentSaving ? "Assessment appointment saving…" : "Assessment appointment draft is not booked.",
      action: displayedPage !== 2 ? <button type="button" onClick={() => void navigatePage(2)}>Open</button> : undefined });
    if (decision && (decision.failed > 0 || decision.pending > 0)) parts.push({ key: "decision", label: "Admission paperwork", failed: decision.failed > 0,
      state: decision.failed > 0 ? `${decision.failed} not saved` : `${decision.pending} saving…`,
      detail: decision.failed > 0 ? `${decision.failed} paperwork change${decision.failed === 1 ? "" : "s"} not saved. Open Files to retry.` : `${decision.pending} paperwork change${decision.pending === 1 ? "" : "s"} saving or queued…`,
      action: decision.failed > 0 && displayedPage !== "files" ? <button type="button" onClick={() => void navigatePage("files")}>Open</button> : undefined });
    const failed = parts.some((part) => part.failed);
    // Kept safely in this browser and retried automatically: say so rather than spinning.
    const deviceOnly = !failed && (saveStatus === deviceOnlySaveStatus || (assessment?.pendingOfflineSaves ?? 0) > 0);
    const saving = !failed && !deviceOnly && (parts.length > 0 || Boolean(assessment?.dirty) || emailSending);
    const Icon = failed ? CircleAlert : saving ? LoaderCircle : deviceOnly ? UploadCloud : CheckCircle2;
    const summary = failed ? "Not saved" : deviceOnly ? "Waiting to sync" : saving ? "Saving…" : "All changes saved";
    const summaryDetail = failed ? "Not saved to Pipeline" : deviceOnly ? "Saved on this device · waiting to sync" : summary;
    return <section aria-label="Saving" data-testid="workspace-save-status" data-save-center data-state={failed ? "failed" : deviceOnly ? "waiting" : saving ? "saving" : "saved"} className={workspaceFolderStyles.saveCenter}>
      <p role={failed ? "alert" : "status"} aria-live="polite" title={summaryDetail} className={workspaceFolderStyles.saveCenterSummary}>
        <Icon size={15} aria-hidden="true" className={saving ? "motion-safe:animate-spin" : undefined} />
        <span aria-hidden="true">{summary}</span><span className="sr-only">{summaryDetail}</span>
      </p>
      {parts.length ? <ul>{parts.map((part) => <li key={part.key} data-failed={part.failed || undefined} title={part.detail}>
        <span className={workspaceFolderStyles.saveCenterPart} aria-hidden="true"><strong>{part.label}</strong><span>{part.state}</span></span>
        <span className="sr-only">{part.detail}</span>
        {part.action}
      </li>)}</ul> : null}
    </section>;
  };
  // Files have one workspace tool and previews beside the questions. Avoid a
  // second uploader below the cumulative chart or the signed assessment review.
  const renderChartDocuments = () => !designV2 && loadedReferral && displayedPage === 3 ? renderDocumentUpload(true) : undefined;

  const renderIntakePage = () => (
    <PacketPage id="packet-page-1" title={loadedReferral ? "Referral details" : "Intake"} flush>
            <IntakeEditScope readOnly={permissionReadOnly || draftRecoveryLoading} accessError={accessError || (referral?.id && loadedReferral?.id !== referral.id ? saveError : "")} accessChecking={accessChecking}>
            <div data-testid="intake-client-folder" className={`${folderStyles.recordFolder} ${workspaceFolderStyles.connectedFolder} ${intakeFormStyles.form}`}>
              <div className={folderStyles.body}>
                <div className={`${folderStyles.paper} ${folderStyles.recordPaper}`}>
            {referralDocumentAutofillEnabled ? <IntakeExtractionProgress extraction={intakeExtraction} referralId={loadedReferral?.id} suggestionCount={suggestionCount} /> : null}
            <div className={intakeFormStyles.intakeDesk}>
            <aside className={intakeFormStyles.sourceTray}>
              {renderDocumentUpload(false)}
              {fields.currentMedications.value.trim() ? <details className="mt-4"><summary className="cursor-pointer text-label font-semibold text-ink-muted">Earlier typed medication history</summary><div className="mt-3" data-workspace-field="currentMedications" onFocusCapture={(event) => { focusIntakeCell(event); focusWorkspaceField("currentMedications"); }} onBlur={blurIntakeCell}><MedicationProfileField field={fields.currentMedications} onChange={(value) => updateField("currentMedications", value)} /></div></details> : null}
            </aside>
            <div className={intakeFormStyles.intakePaper}>
            <ClientChartFrame label="Referral intake chart">
              <section aria-label="Intake completion" className={intakeFormStyles.progress}>
                <div><strong>{fieldCount} of {visibleChartFieldKeys.length} details recorded</strong></div>
                <progress aria-label="Intake details recorded" max={visibleChartFieldKeys.length} value={fieldCount} aria-valuetext={`${fieldCount} of ${visibleChartFieldKeys.length} intake details recorded`} />
              </section>
              <div className="min-w-0" onFocusCapture={focusIntakeCell} onBlur={blurIntakeCell}>
                <ChartSection title="Identity" complete={countCompleteFields(fields, ["name", "dob", "gender", "ssn"])} total={4}>
                  <div className="grid gap-px bg-[#bfcac5] sm:grid-cols-2 xl:grid-cols-5">
                    {(["name", "dob", "gender", "ssn"] as FieldKey[]).map((key) => (
                      <EditablePacketField
                        key={key}
                        fieldKey={key}
                        field={fields[key]}
                        suggestion={intakeSuggestions[key]}
                        onAcceptSuggestion={acceptIntakeSuggestion}
                        className={key === "name" ? "sm:col-span-2" : key === "ssn" ? "sm:col-span-2 xl:col-span-1" : undefined}
                        options={key === "gender" ? genderOptions : undefined}
                        detail={key === "dob" ? (
                          ageFromCalendarDate(fields.dob.value) !== null
                            ? `Age ${ageFromCalendarDate(fields.dob.value)}`
                            : !fields.dob.value && fields.age.value ? `Reported age: ${fields.age.value}` : undefined
                        ) : undefined}
                        onChange={(value) => updateField(key, value)}
                        onFocus={focusWorkspaceField}
                      />
                    ))}
                  </div>
                </ChartSection>

                <ChartSection title="Referral details" complete={countCompleteFields(fields, ["owner", "community", "county", "referralReceived", "referent", "responsiblePerson"])} total={6}>
                  <div aria-label="Referral routing" className="grid gap-px bg-[#bfcac5] sm:grid-cols-2 lg:grid-cols-3">
                    {(["owner", "referralReceived", "community", "county", "referent", "responsiblePerson"] as FieldKey[]).map((key) => (
                      key === "owner" ? (
                        <OwnerPacketField
                          key={key}
                          fieldKey={key}
                          field={{ ...fields.owner, label: "Assessor", placeholder: "Assign assessor" }}
                          members={members}
                          membersError={membersError}
                          onRetryMembers={() => { setMembersError(""); setMembersRetry((retry) => retry + 1); }}
                          ownerPrincipalId={ownerPrincipalId}
                          confirmedOwnerId={loadedReferral?.ownerId ?? ""}
                          onChange={(principalId) => {
                            const member = members.find((candidate) => candidate.principal_id === principalId);
                            const change = { principalId, displayName: member?.display_name ?? "Unassigned" };
                            const current = loadedReferralRef.current;
                            if (current && !isUnassignedOwner(current.owner) && (current.ownerId ?? "") !== principalId) {
                              setPendingOwnerChange(change);
                              return;
                            }
                            applyOwnerChange(change);
                          }}
                          onFocus={focusWorkspaceField}
                        />
                      ) : (
                        <EditablePacketField
                          key={key}
                          fieldKey={key}
                          field={fields[key]}
                          suggestion={intakeSuggestions[key]}
                          onAcceptSuggestion={acceptIntakeSuggestion}
                          options={key === "community" ? pipelineCommunities : key === "county" ? californiaCountyOptions : undefined}
                          directory={canSupervise || editableReferralId ? (
                            key === "referent" ? "organization" : key === "responsiblePerson" ? "person" : undefined
                          ) : undefined}
                          referralId={editableReferralId ?? undefined}
                          onChange={(value) => updateField(key, value)}
                          onFocus={focusWorkspaceField}
                        />
                      )
                    ))}
                    <div data-workspace-field="tags" className="min-h-[82px] min-w-0 bg-white px-5 py-4 sm:px-6 lg:col-span-2">
                      <label htmlFor="packet-tags" className="text-[9px] font-black uppercase tracking-[0.09em] text-[#5f6b66] sm:text-[10px]">Tags</label>
                      <input
                        id="packet-tags"
                        aria-label="Tags"
                        value={tagsInput}
                        onChange={(event) => {
                          tagsInputRef.current = event.target.value;
                          setTagsInput(event.target.value);
                          markDirty("tags");
                          setSavedAt("Unsaved changes");
                        }}
                        placeholder="urgent, county-intake"
                        className="mt-1.5 h-8 w-full border-0 bg-transparent p-0 text-[14px] font-bold text-[#18211d] outline-none placeholder:text-[#a0a0a0] focus-visible:ring-2 focus-visible:ring-[#0f8b73]"
                      />
                    </div>
                    <div data-workspace-field="conserved" className="min-h-[82px] min-w-0 bg-white px-5 py-4 sm:px-6">
                      <label htmlFor="packet-conserved" className="text-[9px] font-black uppercase tracking-[0.09em] text-[#5f6b66] sm:text-[10px]">Conservatorship</label>
                      <select id="packet-conserved" value={conserved} onChange={(event) => {
                        setSaveError("");
                        conservedRef.current = event.target.value as "yes" | "no" | "";
                        setConserved(event.target.value as "yes" | "no" | "");
                        markDirty("conserved");
                        setSavedAt("Unsaved changes");
                      }} className="mt-1.5 h-8 w-full border-0 bg-transparent p-0 text-[14px] font-bold text-[#18211d] outline-none focus-visible:ring-2 focus-visible:ring-[#0f8b73]">
                        <option value="">Not yet verified</option>
                        <option value="yes">Yes</option>
                        <option value="no">No</option>
                      </select>
                    </div>
                  </div>
                </ChartSection>

                <ChartSection title="Contact and coordination" complete={countCompleteFields(fields, ["referrerName", "phone", "email"])} total={3}>
                  <div className="grid gap-px overflow-hidden bg-[#bfcac5] sm:grid-cols-2 lg:grid-cols-3">
                    {(["referrerName", "phone", "email"] as FieldKey[]).map((key) => (
                      <EditablePacketField
                        key={key}
                        fieldKey={key}
                        field={fields[key]}
                        suggestion={intakeSuggestions[key]}
                        onAcceptSuggestion={acceptIntakeSuggestion}
                        onChange={(value) => updateField(key, value)}
                        onFocus={focusWorkspaceField}
                      />
                    ))}
                  </div>
                  <div className="border-t border-[#bfcac5] px-5 py-4 sm:px-6"><ReferralContactsCard
                    referralId={editableReferralId ?? undefined}
                    referrerPhone={fields.phone.value}
                    referrerEmail={fields.email.value}
                  /></div>
                </ChartSection>

                {/* Redesign: a plain box so the summary paragraph that comes with a referral can be pasted as-is.
                    It saves to the referral's note, which the Chart shows as "Referral summary". */}
                {designV2 ? <ChartSection title="Referral summary" complete={countCompleteFields(fields, ["summary"])} total={1}>
                  <div className="px-5 py-4 sm:px-6" data-workspace-field="summary" onFocusCapture={() => focusWorkspaceField("summary")}>
                    <textarea
                      aria-label={fields.summary.label}
                      value={fields.summary.value}
                      placeholder={fields.summary.placeholder}
                      onChange={(event) => updateField("summary", event.target.value)}
                      className="min-h-[150px] w-full resize-y rounded-input border border-control-border bg-paper p-3 text-value text-ink outline-none placeholder:text-ink-muted focus:border-link"
                    />
                  </div>
                </ChartSection> : null}

              </div>

              {loadedReferral || trainingIntakeMode ? <aside aria-label="Intake progress" className={intakeFormStyles.nextStep}>
                {loadedReferral && chartPage === 3 ? <div className="flex justify-end px-4 py-3">
                  <button type="button" onClick={() => void navigatePage(3)} className="min-h-11 rounded-md bg-[#087d66] px-6 text-[14px] font-semibold text-white">Done</button>
                </div> : <ChartCompletionRail
                  assessmentSummary={assessmentSummary}
                  referral={loadedReferral}
                  continuing={isSaving}
                  hasReferral={Boolean(loadedReferral) || trainingIntakeMode}
                  onContinue={() => void continueToAssessment()}
                />}
              </aside> : null}
            </ClientChartFrame>
            <ReferralHandoffContacts key={fields.community.value} value={handoff} community={fields.community.value} disabled={permissionReadOnly} compact />
            </div></div>
                </div>
              </div>
            </div>
            {intakeFooterSave && editingControlsVisible ? <div className={workspaceFolderStyles.intakeFooter}>{renderSaveControl()}</div> : null}
            </IntakeEditScope>
          </PacketPage>
  );

  return (
    <div ref={canvasRef} onClickCapture={(event) => { lastChartEditControlRef.current = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-chart-edit]") : null; }} data-guide-target="packet-workspace" data-performance-ready={workspacePerformanceReady(draftRecoveryLoading, referral?.id, loadedReferral)} className={`relative h-full overflow-y-auto pipeline-page-surface text-[#111111] ${phone ? workspaceFolderStyles.phoneWorkspace : ""}`}>
      {draftRecoveryLoading ? (
        <div className="absolute inset-0 z-50 flex items-start justify-center bg-white/85 pt-24" role="status" aria-live="polite">
          <div className="border-l-2 border-[#0f8b73] bg-white px-4 py-3 text-[12px] font-black text-[#174f43] shadow-sm">
            Restoring saved work...
          </div>
        </div>
      ) : null}
      <div
        data-testid="packet-workspace"
        data-decision-outcome={designV2 ? loadedReferral?.admissionDecision?.outcome ?? (loadedReferral?.workflowStatus === "accepted" || loadedReferral?.workflowStatus === "declined" ? loadedReferral.workflowStatus : undefined) : undefined}
        inert={draftRecoveryLoading}
        aria-busy={draftRecoveryLoading}
        data-interview-rail-shown={verticalFlow && interviewRailShown ? true : undefined}
        style={verticalFlow ? { "--interview-rail-width": `${interviewRailWidth}px` } as CSSProperties : undefined}
        className={`mx-auto w-full max-w-[1480px] px-2 pb-10 pt-0 sm:px-4 lg:px-6 ${readingAssessment ? workspaceFolderStyles.readingWorkspace : ""} ${verticalFlow ? workspaceFolderStyles.verticalFlow : ""} ${!hasReferral ? workspaceFolderStyles.newIntake : ""}`}
      >
        {renderWorkspaceHeader()}
        {renderCreationHandoff()}
        {verticalFlow && displayedPage === 2 ? <div role="separator" tabIndex={0} data-interview-rail-resizer
          aria-label="Resize workspace rail" aria-orientation="vertical" aria-controls="workspace-record-rail"
          aria-valuemin={0} aria-valuemax={maxInterviewRailWidth} aria-valuenow={interviewRailWidth}
          aria-valuetext={interviewRailShown ? `${interviewRailWidth} pixels` : "Hidden"}
          className={workspaceFolderStyles.interviewRailDivider} onPointerDown={dragInterviewRail}
          onDoubleClick={() => commitInterviewRailWidth(defaultInterviewRailWidth)}
          onKeyDown={(event) => {
            const step = event.shiftKey ? 40 : 20;
            if (event.key === "ArrowLeft") { event.preventDefault(); commitInterviewRailWidth(interviewRailWidth - step); }
            else if (event.key === "ArrowRight") { event.preventDefault(); commitInterviewRailWidth(interviewRailWidth + step); }
            else if (event.key === "Home") { event.preventDefault(); commitInterviewRailWidth(0); }
            else if (event.key === "End") { event.preventDefault(); commitInterviewRailWidth(maxInterviewRailWidth); }
            else if (event.key === "Enter") { event.preventDefault(); commitInterviewRailWidth(defaultInterviewRailWidth); }
          }}><GripVertical size={16} aria-hidden="true" /></div> : null}
        {accessError ? <div role="alert" className="mb-3 border border-[#e2c592] bg-[#fff9ec] px-4 py-3 text-[12px] font-semibold text-[#7a4c0d]">
          {accessError} <button type="button" onClick={() => { setAccessChecking(true); setAccessRetry((retry) => retry + 1); }} disabled={accessChecking} className="font-bold underline underline-offset-2 disabled:opacity-50">{accessChecking ? "Checking access..." : "Retry access check"}</button>
        </div> : null}

        {!stackVisible && decisionSaveForCurrent && decisionSaveNotice ? <div role={decisionSaveForCurrent.failed > 0 ? "alert" : "status"} className="mb-3 border-l-2 border-[#c49a57] bg-[#fffaf1] px-4 py-2 text-[12px] font-semibold text-[#634d28]">
          {decisionSaveForCurrent.failed > 0
            ? `${decisionSaveForCurrent.failed} paperwork change${decisionSaveForCurrent.failed === 1 ? "" : "s"} not saved. Open Files to retry.`
            : `${decisionSaveForCurrent.pending} paperwork change${decisionSaveForCurrent.pending === 1 ? "" : "s"} saving or queued…`}
        </div> : null}

        {!stackVisible && assessmentSaveForCurrent && assessmentSaveNotice ? <div role={assessmentSaveForCurrent.error ? "alert" : "status"} className="mb-3 flex flex-wrap items-center justify-between gap-2 border-l-2 border-[#c49a57] bg-[#fffaf1] px-4 py-2 text-[12px] font-semibold text-[#634d28]">
          <span>{assessmentSaveForCurrent.error ? "Assessment needs attention. Check its save status." : assessmentSaveForCurrent.pendingOfflineSaves > 0 ? `${assessmentSaveForCurrent.pendingOfflineSaves} assessment change${assessmentSaveForCurrent.pendingOfflineSaves === 1 ? "" : "s"} waiting to sync.` : assessmentSaveForCurrent.appointmentSaving ? "Assessment appointment saving…" : assessmentSaveForCurrent.appointmentDraft ? "Assessment appointment draft is not booked." : "Assessment changes not yet saved."}</span>
          <button type="button" onClick={() => void navigatePage(2)} className="min-h-11 font-semibold text-[#08735e] underline underline-offset-2 focus-visible:outline-2">Open Assessment</button>
        </div> : null}

        {renderRestoredEdits()}

        {saveAlert ? <div role="status" className="mb-3 bg-[#fff9ec] px-4 py-3 text-[12px] font-semibold leading-5 text-[#7a4c0d]">{saveAlert}</div> : null}

        {!designV2 && presence.length > 0 ? (
          <div className="mb-3 flex flex-wrap items-center gap-2 border border-[#cfe4da] bg-[#f7fbf9] px-3 py-2" aria-live="polite" aria-label="People editing this workspace">
            {presence.map((item) => (
              <span key={item.lease_id} className="inline-flex items-center gap-2 rounded-full border border-[#c7ded4] bg-white px-2.5 py-1 text-[10px] font-bold text-[#315e50]">
                <span aria-hidden="true" className="h-2 w-2 rounded-full bg-[#20a464]" />
                {item.actor_name} is editing {presenceSectionLabel(item.section)}
              </span>
            ))}
          </div>
        ) : null}

        {renderWorkspaceConflicts()}

        {renderExtractionConflict()}

        {recordStack && loadedReferral ? stackSteps.filter((page) => page !== 2).map((page) => <div key={`record-step-${String(page)}`} data-record-step={String(page)}
          className="pipeline-step-enter"
          style={{ display: page === displayedPage ? undefined : "none" }} aria-hidden={page !== displayedPage} inert={page !== displayedPage}>
          {page === 3 ? <PacketPage id="packet-charts" title="Chart" flush><div ref={setChartSlot} /></PacketPage>
            : page === "workflow" ? renderDecisionStep(readingDecision, loadedReferral)
            : renderEmailStep()}
        </div>) : null}
        {(recordStack ? !stackVisible && displayedPage !== "files" : !readingAssessment && !readingDecision && displayedPage !== "files") ? <div key={displayedPage} className="pipeline-step-enter">
          {displayedPage === 1 && historicalReadOnly && loadedReferral ? (
            <PacketPage id="transferred-chart" title="Chart" flush>
              <WorkspaceChartFolder>
              <HistoricalAdmissionPanel key={`admission-${loadedReferral.id}`} referral={loadedReferral} readOnly={permissionReadOnly} onSaved={(saved) => setLoadedReferral((current) => current?.id === saved.id && (current.version ?? 1) <= (saved.version ?? 1) ? saved : current)} />
              <TransferredWorkspaceChart key={loadedReferral.id} referral={loadedReferral} />
              </WorkspaceChartFolder>
            </PacketPage>
          ) : displayedPage === 1 ? (
          renderIntakePage()
          ) : displayedPage === "email" ? (
            renderEmailStep()
          ) : displayedPage === 3 ? (
            <PacketPage id="packet-charts" title="Chart" flush>
              <WorkspaceChartFolder>
              <TransferredWorkspaceChart key={loadedReferral?.id} referral={loadedReferral} />
              </WorkspaceChartFolder>
            </PacketPage>
          ) : (
            <PacketPage id="packet-activity" title="Activity">
              <ReferralActivityPanel referralId={referralWorkspaceId} version={loadedReferral?.version} />
            </PacketPage>
          )}
        </div> : null}
        {(displayedPage === "files" || (filesVisitedReferral !== undefined && filesVisitedReferral === referralWorkspaceId)) ? <div key={`files-${referralWorkspaceId}`} className="pipeline-step-enter" style={{ display: displayedPage === "files" ? undefined : "none" }} aria-hidden={displayedPage !== "files"} inert={displayedPage !== "files"}>
          <PacketPage id="packet-files" title={workspacePresentation.filesLabel}>
            <div className="max-sm:px-3">
              {renderDocumentUpload(false, false)}
              {loadedReferral && !historicalReadOnly ? <ReferralWorkflowPanel
                key={`file-requirements-${loadedReferral.id}`}
                referral={loadedReferral}
                requirementsOnly
                onReferralChange={applyConfirmedWorkflowReferral}
                onOpenIntake={() => void navigatePage(1)}
                onOpenAssessment={() => void navigatePage(2)}
                onOpenFiles={() => void navigatePage("files")}
                onOpenEmail={() => void navigatePage("email")}
                onOpenProfile={openClientProfile}
                onRequirementStateChange={({ pending, failed }) => setDecisionSaveState({ referralId: loadedReferral.id, pending, failed })}
              /> : null}
            </div>
          </PacketPage>
        </div> : null}
        {!recordStack && loadedReferral && (readingDecision || decisionReviewTarget || decisionVisitedReferral === referralWorkspaceId) ? (
          <div key={`decision-${referralWorkspaceId}`} className="pipeline-step-enter" style={{ display: readingDecision ? undefined : "none" }} aria-hidden={!readingDecision} inert={!readingDecision}>
            {renderDecisionStep(readingDecision, loadedReferral)}
          </div>
        ) : null}
        {/* Keep the editor at one React position across phone/desktop layouts. A viewport change must
            not discard an open import preview, appointment draft, or other in-progress editor state. */}
        {recordStack || readingAssessment || (signInHandoff && displayedPage === "email") || (assessmentVisitedReferral !== undefined && assessmentVisitedReferral === referralWorkspaceId) ? (
          <div key={`assessment-${referralWorkspaceId ?? "training"}`} data-record-step={recordStack ? handoffChartReview ? "email" : "2" : undefined} data-chart-preparation={chartPreparation || undefined} className={workspaceFolderStyles.readingPages} style={{ display: (recordStack ? displayedPage === 2 || handoffChartReview : readingAssessment) ? undefined : "none" }} aria-hidden={recordStack ? displayedPage !== 2 && !handoffChartReview : !readingAssessment} inert={recordStack ? displayedPage !== 2 && !handoffChartReview : !readingAssessment}>
            {renderAssessmentStep(readingAssessment, handoffChartReview ? "Handoff" : chartPreparation || (!recordStack && displayedPage === 3) ? "Chart" : "Assessment", recordStack ? chartSlot : undefined)}
          </div>
        ) : null}
        {/* Each step ends by leading into the next one, so the record reads top to bottom (owner, 2026-09-26). */}
        {verticalFlow && !recordStack && nextWorkspaceStep && displayedPage === chartPage ? <div className={workspaceFolderStyles.stepContinue}>
          <button type="button" onClick={() => void navigatePage(nextWorkspaceStep.page)} data-folder-stage={nextWorkspaceStep.page}>
            Next: {nextWorkspaceStep.label}<ArrowRight size={17} aria-hidden="true" />
          </button>
        </div> : null}
      </div>
      {deleteDialogOpen && loadedReferral ? (
        <DeleteWorkspaceDialog
          name={loadedReferral.name}
          busy={isDeleting}
          unsavedChanges={hasPendingWorkspaceChanges}
          error={deleteError}
          onConfirm={() => void moveWorkspaceToTrash()}
          onClose={() => { if (!isDeleting) setDeleteDialogOpen(false); }}
        />
      ) : null}
      <OwnerChangeDialog
        change={pendingOwnerChange}
        currentOwner={fields.owner.value}
        onConfirm={(change, reason) => {
          setPendingOwnerChange(null);
          applyOwnerChange(change, reason);
          commitIntakeCell("owner");
        }}
        onClose={() => setPendingOwnerChange(null)}
      />
      <DuplicateReferralReviewDialog
        review={duplicateReview}
        busy={isSaving}
        onOpenExisting={(candidate) => {
          setDuplicateReview(null);
          onReferralSaved?.({
            id: candidate.referral_id,
            name: candidate.name,
            community: candidate.community,
          });
        }}
        onConfirmDistinctPerson={(referralIds) => {
          setDuplicateReview(null);
          void saveWorkspaceDraft(referralIds);
        }}
        onClose={() => {
          if (!isSaving) setDuplicateReview(null);
        }}
      />
    </div>
  );
}

function workspacePageForLocation(location: PipelineWorkspaceLocation, referralId?: number): WorkspaceView {
  if (location.view === "assessment") return 2;
  if (location.view === "chart") return 3;
  if (location.view === "workflow" || location.view === "email" || location.view === "files" || location.view === "activity") return location.view;
  if (referralId && !location.intakeField) return 3;
  return 1;
}

function initialWorkspaceLocationOrStage(
  location: PipelineWorkspaceLocation | undefined,
  stage: WorkspaceStageName,
): PipelineWorkspaceLocation {
  return location ?? { view: stage };
}

function initialIntakeFocus(location: PipelineWorkspaceLocation) {
  return location.view === "intake" ? location.intakeField : undefined;
}

function workspaceLocationForPage(page: WorkspaceView): PipelineWorkspaceLocation {
  if (page === 2) return { view: "assessment" };
  if (page === 3) return { view: "chart" };
  if (page === "workflow" || page === "email" || page === "files" || page === "activity") return { view: page };
  return { view: "intake" };
}

function workspaceStageName(stage: WorkspaceStage): WorkspaceStageName {
  if (stage === 2) return "assessment";
  if (stage === 3) return "chart";
  return "intake";
}

function useWorkspaceLocationRouting(
  referralId: number | undefined,
  draftKey: ReferralPacketCanvasProps["newDraftKey"],
  location: PipelineWorkspaceLocation,
  setActivePage: (page: WorkspaceView) => void,
) {
  const routedWorkspaceRef = useRef("");
  const routeKey = workspaceRouteKey(referralId, draftKey, location);
  const routedPage = workspacePageForLocation(location, referralId);
  useEffect(() => {
    if (routedWorkspaceRef.current === routeKey) return;
    routedWorkspaceRef.current = routeKey;
    setActivePage(routedPage);
  }, [routeKey, routedPage, setActivePage]);
}

function workspaceRouteKey(
  referralId: number | undefined,
  draftKey: ReferralPacketCanvasProps["newDraftKey"],
  location: PipelineWorkspaceLocation,
) {
  return `${referralId ?? draftKey ?? "new"}:${location.view}:${location.assessmentSection ?? ""}:${location.assessmentMode ?? ""}:${location.intakeField ?? ""}`;
}

function getWorkspacePresentation(
  referral: Referral | null,
  admissionDocumentCount: number,
  attachmentCount: number,
  permissionReadOnly = false,
) {
  const usesSourceProfile = referral ? isImportedWorkspace(referral) : false;
  const historicalReadOnly = referral?.workspaceStatus === "historical";
  return {
    readOnly: historicalReadOnly || permissionReadOnly,
    historicalReadOnly,
    usesSourceProfile,
    steps: usesSourceProfile || historicalReadOnly ? importedWorkspaceSteps : referral ? savedWorkspaceSteps : packetSteps,
    filesLabel: "Files",
    admissionTitle: usesSourceProfile ? "Admission documents" : "Required for admission",
    admissionDetail: usesSourceProfile
      ? `${admissionDocumentCount} linked`
      : `${admissionDocumentCount} of ${requirements.length} attached`,
    supportingTitle: usesSourceProfile ? "Supporting files" : "Assessment and supporting files",
    supportingDetail: usesSourceProfile
      ? `${attachmentCount} linked`
      : `${attachmentCount} of ${attachments.length} attached`,
  };
}

function WorkspaceChartFolder({ children }: { children: React.ReactNode }) {
  return <div data-testid="workspace-chart-folder" className={`${folderStyles.recordFolder} ${workspaceFolderStyles.connectedFolder}`}>
    <div className={folderStyles.body}><div className={`${folderStyles.paper} ${folderStyles.recordPaper}`}>{children}</div></div>
  </div>;
}

function WorkspaceStageNavigation({ chartReferenceRef, steps, activePage, onOpen, progress, details, showFiles = true }: {
  chartReferenceRef?: (element: HTMLDivElement | null) => void;
  steps: ReadonlyArray<WorkspaceStep>;
  activePage: WorkspaceView;
  onOpen: (page: WorkspaceView) => void;
  progress?: StepProgress;
  details?: StepDetails;
  showFiles?: boolean;
}) {
  return (
    <nav data-guide-target="workspace-stage-nav" aria-label="Workspace stages" data-single-step={steps.length === 1 || undefined} className={workspaceFolderStyles.stages}>
      <select aria-label="Workspace view" className={workspaceFolderStyles.phoneStagePicker} value={activePage} onChange={(event) => {
        const view = [...steps, { page: "files" as const }, { page: "activity" as const }].find((step) => String(step.page) === event.target.value)?.page;
        if (view !== undefined) onOpen(view);
      }}>
        {steps.map((step) => <option key={step.page} value={step.page}>{step.label}</option>)}
        <optgroup label="File tools">{showFiles ? <option value="files">Files</option> : null}<option value="activity">Activity</option></optgroup>
      </select>
      {steps.filter((step) => step.page !== "workflow" || !steps.some((entry) => entry.page === 2)).map((step, index) => <div key={step.page} ref={step.page === 3 ? chartReferenceRef : undefined} className={workspaceFolderStyles.stageEntry} data-step-state={progress?.[String(step.page)]}>
        <WorkspaceStageButton {...step} number={index + 1} selected={activePage === step.page} onOpen={onOpen} progress={progress?.[String(step.page)]} detail={details?.[String(step.page)]} />
        {step.page === 2 && steps.some((entry) => entry.page === "workflow") ? <button type="button" className={workspaceFolderStyles.filedDecision} aria-label="Decision" aria-current={activePage === "workflow" ? "page" : undefined} onClick={() => onOpen("workflow")}>Decision<span>{details?.workflow?.date ? details.workflow.label : null}</span></button> : null}
      </div>)}
    </nav>
  );
}

function WorkspaceStageButton({ page, label, number, selected, onOpen, progress, detail }: {
  page: WorkspaceStep["page"]; label: string; number: number; selected: boolean; onOpen: (page: WorkspaceView) => void; progress?: StepState; detail?: StepDetail;
}) {
  const picture = page === 2 ? "assessment" : page === "workflow" ? "decision" : page === "email" ? "placement" : "chart";
  const descriptionId = useId();
  const date = formatProfileDate(detail?.date);
  return <button type="button" data-guide-target={page === 2 ? "assessment-stage" : label === "Chart" ? "chart-stage" : page === "email" ? "chart-meet-client-tab" : undefined}
    onClick={() => onOpen(page)} aria-current={selected ? "page" : undefined} aria-label={label}
    aria-describedby={detail ? descriptionId : undefined}
    data-folder-stage={page}
    data-step-state={progress}
    data-step-neutral={detail?.neutral || undefined}
    className={workspaceFolderStyles.stageTab}>
    {detail ? <span id={descriptionId} className="sr-only">{[detail.label, date].filter(Boolean).join(" · ")}</span> : null}
    <span aria-hidden="true" className={workspaceFolderStyles.stageStop}>
      {progress === "done" ? <Check size={14} strokeWidth={3} /> : number}
    </span>
    <span className={workspaceFolderStyles.stageSurface}>
      <span className={workspaceFolderStyles.stagePicture}><PipelineIllustration kind={picture} size={40} /></span>
      <span className={workspaceFolderStyles.stageCopy}>
        <span className={workspaceFolderStyles.stageLabel}>{label}</span>
        {detail ? <span className={workspaceFolderStyles.stageDetail}>{detail.label}</span> : null}
        {date ? <time className={workspaceFolderStyles.stageDate} dateTime={detail?.date ?? undefined}>{date}</time> : null}
      </span>
    </span>
  </button>;
}

type StepDetail = { label: string; date?: string | null; neutral?: boolean };
type StepDetails = Partial<Record<string, StepDetail>>;

// Dates describe recorded events, never completion inferred from the page being viewed.
function workspaceStepDetails(referral: Referral | null, assessment: {
  assessmentId?: string; status?: string; signedAt?: string | null; startedAt?: string | null;
  scheduledStartAt?: string | null; scheduleStatus?: PipelineAssessmentRecord["schedule_status"];
}): StepDetails {
  if (!referral) return {};
  const decision = referral.admissionDecision;
  const plannedDate = getPlannedAdmissionDate(referral);
  const status = assumedAdmissionDate(referral) ? "admitted" : referral.workflowStatus;
  const reviewLabel = assessmentReviewLabel(referral, assessment.assessmentId);
  const details: StepDetails = {
    3: { label: workflowStatusLabels.ready_to_schedule, date: referral.createdAt },
    workflow: decision
      ? { label: workflowStatusLabels[decision.outcome], date: decision.decidedAt, neutral: decision.outcome === "declined" }
      : { label: reviewLabel ?? "Decision not recorded" },
    email: referral.placementCancellation
      ? { label: "Did not move in", date: referral.placementCancellation.cancelledAt, neutral: true }
      : status === "admitted"
        ? assumedAdmissionDate(referral)
          ? { label: DUE_AWAITING_CENSUS_LABEL, date: assumedAdmissionDate(referral) }
          : { label: workflowStatusLabels.admitted, date: referral.actualAdmissionDate }
        : status === "closed"
          ? { label: workflowStatusLabels.closed, neutral: true }
          : plannedDate
            ? { label: "Planned admission date", date: plannedDate }
            : { label: "Meet the Client" },
  };
  if (assessment.assessmentId) details[2] = {
    label: assessmentRailStatus(assessment, referral),
    date: assessment.signedAt || assessment.startedAt || (hasActiveAssessmentSchedule({ scheduled_start_at: assessment.scheduledStartAt, schedule_status: assessment.scheduleStatus }) ? assessment.scheduledStartAt : null),
  };
  return details;
}

type StepState = "done" | "active" | "todo";
type StepProgress = Partial<Record<string, StepState>>;

// Assessment progress follows its own recorded completion, not the referral outcome.
function workspaceStepProgress(status: Referral["workflowStatus"], assessment: { assessmentId?: string; status?: string; scheduleStatus?: PipelineAssessmentRecord["schedule_status"]; signedAt?: string | null }): StepProgress {
  const decisionDone = ["approved_for_placement", "accepted", "admitted", "declined", "closed"];
  const decisionActive = ["recommendation_submitted", "changes_requested", "decision_pending"];
  const finishDone = ["admitted", "closed"];
  const state = (done: string[], active: string[]): StepState => status && done.includes(status) ? "done" : status && active.includes(status) ? "active" : "todo";
  return { 2: assessment.signedAt || assessment.status === "complete" || assessment.scheduleStatus === "completed" ? "done" : assessment.assessmentId ? "active" : "todo", workflow: state(decisionDone, decisionActive), email: state(finishDone, ["approved_for_placement", "accepted"]) };
}

function WorkspaceSaveStatus({ status, error, createdWorkspaceId, referralId, hasReferral, saving, dirtyCount, queuedFileCount, onRetry, retryLabel = "Retry saving" }: {
  status: string; error: string; createdWorkspaceId: number | null; referralId: number | null;
  hasReferral: boolean; saving: boolean; dirtyCount: number; queuedFileCount: number; onRetry?: () => void; retryLabel?: string;
}) {
  const created = createdWorkspaceId !== null && createdWorkspaceId === referralId;
  const presentation = workspaceSavePresentation(status, error, hasReferral, saving, dirtyCount, queuedFileCount);
  const { Icon } = presentation;
  // Confirmed saves do not need a second visible strip below the folder tabs.
  // Keep pending, device-only, and failed saves visible.
  const quiet = !error && !saving && (presentation.confirmed || status === "No unsaved changes" || /^Draft(?: saved.*)?$/.test(status));
  // Draft fields save on blur. Reserve their status line so it cannot move the
  // next control between pointer-down and click, especially on phones.
  return <div data-testid="workspace-save-status" data-quiet={quiet || undefined} className={hasReferral ? quiet ? "sr-only" : workspaceFolderStyles.saveNotice : `${workspaceFolderStyles.saveNotice} ${workspaceFolderStyles.draftSaveNotice}`} aria-live="polite" title={error || status}>
    <span className={!hasReferral && quiet ? "sr-only" : "contents"}>
    <FeedbackCue value={status} enabled={presentation.confirmed} />
    <Icon size={13} aria-hidden="true" className={`shrink-0 ${presentation.iconClassName}`} />
    <span className={`shrink-0 ${presentation.textClassName}`}>{presentation.label}</span>
    {created ? <span className="sr-only">Workspace created</span> : null}
    {presentation.label !== status ? <span className="sr-only">{status}</span> : null}
    {error ? <span role="alert" className="min-w-0 max-w-[45ch] text-sm font-medium text-[#93382d]">{error}</span> : null}
    {error && onRetry ? <button type="button" aria-label={retryLabel} onClick={onRetry} disabled={saving} className="shrink-0 text-sm font-bold text-[#0c705f] underline underline-offset-2">Retry</button> : null}
    </span>
  </div>;
}

// The one status that means the edit exists only in this browser's recovery copy.
const deviceOnlySaveStatus = "Saved on this device; not synced";

function workspaceSavePresentation(status: string, error: string, hasReferral: boolean, saving: boolean, dirtyCount: number, queuedFileCount: number) {
  const deviceOnly = status === deviceOnlySaveStatus;
  const confirmed = hasReferral && !saving && dirtyCount === 0 && queuedFileCount === 0
    && !deviceOnly && /^(Saved |All changes saved|Packet uploaded|Updated by )/.test(status);
  if (error) return { label: "Not saved to Pipeline", Icon: CircleAlert, iconClassName: "text-[#a4473c]", textClassName: "text-[#93382d]", confirmed: false };
  if (saving) return { label: "Saving...", Icon: LoaderCircle, iconClassName: "motion-safe:animate-spin text-[#68716c]", textClassName: "text-[#59645e]", confirmed: false };
  if (deviceOnly) return { label: "Saved on this device · waiting to sync", Icon: UploadCloud, iconClassName: "text-[#68716c]", textClassName: "text-[#59645e]", confirmed: false };
  if (status === "No unsaved changes") return { label: status, Icon: CheckCircle2, iconClassName: "text-[#68716c]", textClassName: "text-[#59645e]", confirmed: false };
  if (confirmed) return { label: "Saved to Pipeline", Icon: CheckCircle2, iconClassName: "text-[#0c705f]", textClassName: "text-[#0c705f]", confirmed: true };
  return { label: status, Icon: UploadCloud, iconClassName: "text-[#68716c]", textClassName: "text-[#59645e]", confirmed: false };
}

function WorkspaceSaveControl({
  saving,
  hasReferral,
  hasChanges,
  blocked,
  onSave,
  retry,
}: {
  saving: boolean;
  hasReferral: boolean;
  hasChanges: boolean;
  blocked: boolean;
  onSave: () => void;
  retry: boolean;
}) {
  const control = workspaceSaveControlState(saving, hasReferral, hasChanges, blocked, retry);
  if (!control.visible) return null;
  const Icon = saving ? LoaderCircle : hasReferral ? RefreshCw : Plus;
  return (
    <button
      type="button"
      data-guide-target={control.target}
      aria-label={control.label}
      onClick={onSave}
      disabled={control.disabled}
      aria-busy={saving}
      className={workspaceFolderStyles.createTab}
    >
      <Icon size={20} aria-hidden="true" className={saving ? "motion-safe:animate-spin" : undefined} />
      <span>{control.expandedLabel}</span>
    </button>
  );
}

function workspaceSaveControlState(saving: boolean, hasReferral: boolean, hasChanges: boolean, blocked: boolean, retry: boolean) {
  const mode = hasReferral
    ? { label: "Retry saving", busyLabel: "Saving...", target: undefined }
    : { label: "Create referral", busyLabel: "Creating...", target: "create-workspace" };
  return {
    ...mode,
    visible: !hasReferral || retry,
    disabled: saving || blocked || (hasReferral && !hasChanges),
    expandedLabel: saving ? mode.busyLabel : mode.label,
  };
}

function hasReferralRecord(referral: Referral | null, referralId: number | undefined) {
  return Boolean(referral || referralId);
}

function workspaceSaveIsBlocked(uploadingDocumentIds: Set<string>, remoteChange: RemoteChange | null, saving = false, recovering = false) {
  return uploadingDocumentIds.size > 0 || Boolean(remoteChange?.conflicts.length) || saving || recovering;
}

function workspacePerformanceReady(recovering: boolean, referralId: number | undefined, referral: Referral | null) {
  return !recovering && (!referralId || referral) ? "packet" : undefined;
}

function referralPacketEvidenceVersion(referral: Referral | null) {
  if (!referral?.packetId) return "";
  return `${referral.packetId}:${(referral.packetFields ?? [])
    .map((field) => `${field.field_key}:${field.version}`)
    .join("|")}`;
}

// Kept-mounted step order. Intake, Files, and Activity stay their own views.
const recordStepOrder: readonly WorkspaceView[] = [3, 2, "workflow", "email"];
const recordStepPages: ReadonlySet<WorkspaceView> = new Set(recordStepOrder);

function WorkspaceAssignedWorkControl({ referral, available, onOpen, disabled }: {
  referral: Referral | null;
  available: ReferralPacketCanvasProps["onOpenAssignedWork"];
  onOpen: () => Promise<void>;
  disabled: boolean;
}) {
  if (!referral || !available) return null;
  return <AssignedWorkButton onOpen={() => void onOpen().catch(() => undefined)} disabled={disabled} />;
}

export function ChartSection({
  title,
  children,
}: {
  title: string;
  complete: number;
  total: number;
  children: React.ReactNode;
}) {
  return (
    <section data-guide-target={chartGuideTarget(title)} aria-label={`${title} chart section`}>
      <ChartBand title={title}>{children}</ChartBand>
    </section>
  );
}

function chartGuideTarget(title: string) {
  if (title === "Identity") return "intake-identity";
  if (title === "Referral details") return "intake-routing";
  if (title === "Medication history") return "intake-medications";
  return undefined;
}

function ChartCompletionRail({
  assessmentSummary,
  referral,
  continuing,
  hasReferral,
  onContinue,
}: {
  assessmentSummary: {
    captured: number;
    total: number;
    status: string;
    assessmentId?: string;
    scheduledStartAt?: string | null;
    scheduleStatus?: PipelineAssessmentRecord["schedule_status"];
    startedAt?: string | null;
    signedAt?: string | null;
  };
  referral: Referral | null;
  continuing: boolean;
  hasReferral: boolean;
  onContinue: () => void;
}) {
  const action = assessmentRailAction(assessmentSummary);
  const status = assessmentRailStatus(assessmentSummary, referral);

  return (
    <div className={intakeFormStyles.continueRow}>
      <dl><ChartStatusRow label="Assessment" value={status} /></dl>
      {hasReferral ? <button
        type="button"
        onClick={onContinue}
        disabled={continuing}
        className={intakeFormStyles.continueButton}
      >
        <span>{action}</span><ArrowRight size={16} className="shrink-0" aria-hidden="true" />
      </button> : null}
    </div>
  );
}

function assessmentRailAction(
  summary: { status?: string; signedAt?: string | null; startedAt?: string | null; scheduledStartAt?: string | null; scheduleStatus?: PipelineAssessmentRecord["schedule_status"] },
) {
  return assessmentOpenLabel({
    status: summary.status,
    signed_at: summary.signedAt ?? null,
    started_at: summary.startedAt ?? null,
    scheduled_start_at: summary.scheduledStartAt ?? null,
    schedule_status: summary.scheduleStatus,
  });
}

function assessmentRailStatus(summary: { assessmentId?: string; status?: string; signedAt?: string | null; startedAt?: string | null; scheduledStartAt?: string | null; scheduleStatus?: PipelineAssessmentRecord["schedule_status"] }, referral?: Referral | null) {
  return assessmentProgressLabel({ assessment_id: summary.assessmentId, status: summary.status, signed_at: summary.signedAt, started_at: summary.startedAt, scheduled_start_at: summary.scheduledStartAt, schedule_status: summary.scheduleStatus }, referral);
}

function ChartStatusRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-3 py-2.5">
      <dt className="text-[13px] text-[#595959]">{label}</dt>
      <dd className="text-[13px] font-bold text-[#2f4a41]">{value}</dd>
    </div>
  );
}

function PacketPage({
  id,
  title,
  flush = false,
  children,
}: {
  id: string;
  title: string;
  flush?: boolean;
  children: React.ReactNode;
}) {
  return (
    <section id={id} data-guide-target={id === "packet-files" ? "workspace-files" : undefined} aria-label={title} className={id === "admission-workflow" || id === "packet-email" ? "overflow-clip bg-white" : "overflow-hidden bg-white"}>
      <h2 className="sr-only">{title}</h2>
      <div className={flush ? undefined : "px-0 py-1 sm:px-2 sm:py-2"}>{children}</div>
    </section>
  );
}

async function loadWorkspaceFileInventory(referralId: number, signal: AbortSignal) {
  const files: ReferralFile[] = [];
  let cursor: string | null = null;
  do {
    const result: {
      files: ReferralFile[];
      next_cursor: string | null;
    } = await fetchPipelineJson<{
      files: ReferralFile[];
      next_cursor: string | null;
    }>(`/api/files?referral_id=${referralId}&limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`, { cache: "no-store", signal });
    files.push(...result.files);
    cursor = result.next_cursor;
    if (files.length >= 10_000 && cursor) throw new Error("This workspace has too many files to show at once.");
  } while (cursor);
  return files;
}

function countCompleteFields(fields: Record<FieldKey, PacketField>, keys: readonly FieldKey[]) {
  return keys.filter((key) => {
    const value = fields[key].value.trim();
    return Boolean(value) && value !== "Unassigned";
  }).length;
}

function isAssignedValue(value: string) {
  return !isUnassignedOwner(value);
}

function getRequirementReviewValue(requirement: Requirement, localFileName: string | undefined, referral: Referral | null) {
  if (localFileName) return localFileName;
  const savedRequirement = referral?.requirements?.find((item) => item.label === requirement.label || item.id === requirement.id);
  if (savedRequirement?.evidenceDocumentName) return savedRequirement.evidenceDocumentName;
  if (savedRequirement && ["received", "reviewed", "waived", "not_applicable"].includes(savedRequirement.status)) return "Recorded";
  return "";
}

function getEvidenceByType(documents: Record<string, string>) {
  return Object.fromEntries(
    [...requirements, ...attachments]
      .map((definition) => [definition.type, documents[definition.id]?.trim()] as const)
      .filter((entry): entry is readonly [RequirementType, string] => Boolean(entry[1])),
  ) as Partial<Record<RequirementType, string>>;
}

function OwnerPacketField({
  fieldKey,
  field,
  members,
  membersError,
  onRetryMembers,
  ownerPrincipalId,
  confirmedOwnerId,
  onChange,
  onFocus,
}: {
  fieldKey: FieldKey;
  field: PacketField;
  members: WorkspaceMember[];
  membersError: string;
  onRetryMembers: () => void;
  ownerPrincipalId: string;
  confirmedOwnerId: string;
  onChange: (principalId: string) => void;
  onFocus: (key: FieldKey) => void;
}) {
  const hasLegacyOwner = !ownerPrincipalId && !isUnassignedOwner(field.value);
  const hasCurrentOwnerOption = !ownerPrincipalId || members.some((member) => member.principal_id === ownerPrincipalId);
  return (
    <div data-workspace-field={fieldKey} onFocusCapture={() => onFocus(fieldKey)} className="group relative min-h-[82px] min-w-0 bg-white px-5 py-4 sm:px-6 focus-within:z-10 focus-within:outline focus-within:outline-2 focus-within:outline-[#0f8b73]">
      <FeedbackCue value={confirmedOwnerId} />
      <label className="text-[9px] font-black uppercase tracking-[0.09em] text-[#5f6b66] sm:text-[10px]">{field.label}</label>
      <select
        aria-label={field.label}
        value={ownerPrincipalId || (hasLegacyOwner ? "__unlinked" : "")}
        onChange={(event) => onChange(event.target.value)}
        className="mt-1.5 h-8 w-full border-0 bg-transparent p-0 text-[14px] font-bold text-[#18211d] outline-none"
      >
        <option value="">Unassigned</option>
        {hasLegacyOwner ? <option value="__unlinked" disabled>{field.value} (choose member)</option> : null}
        {!hasCurrentOwnerOption ? <option value={ownerPrincipalId}>{field.value || "Current owner"} · Current owner</option> : null}
        {members.map((member) => (
          <option key={member.principal_id} value={member.principal_id}>
            {member.display_name}{member.identity_status === "provisional" ? " · Microsoft access pending" : ""}
          </option>
        ))}
      </select>
      {membersError ? <div role="alert" className="mt-1 text-[10px] text-[#8a5a10]">{membersError} <button type="button" onClick={onRetryMembers} className="font-bold underline underline-offset-2">Retry</button></div>
        : members.length === 0 ? <div className="mt-1 text-[10px] text-[#8a5a10]">No active members loaded</div> : null}
    </div>
  );
}

function OwnerChangeDialog({
  change,
  currentOwner,
  onConfirm,
  onClose,
}: {
  change: { principalId: string; displayName: string } | null;
  currentOwner: string;
  onConfirm: (change: { principalId: string; displayName: string }, reason: string) => void;
  onClose: () => void;
}) {
  if (!change) return null;
  return (
    <ActionDetailDialog
      title="Reassign referral"
      description={`${currentOwner || "Unassigned"} → ${change.displayName}`}
      label="Handoff reason"
      confirmLabel="Reassign"
      minimumLength={3}
      onConfirm={(reason) => onConfirm(change, reason)}
      onClose={onClose}
    />
  );
}

type EditablePacketFieldProps = {
  fieldKey: FieldKey;
  field: PacketField;
  suggestion?: IntakeFieldSuggestion;
  onAcceptSuggestion?: (key: FieldKey, suggestion: IntakeFieldSuggestion) => void;
  options?: readonly string[];
  className?: string;
  detail?: string;
  directory?: "organization" | "person";
  referralId?: number;
  onChange: (value: string) => void;
  onFocus: (key: FieldKey) => void;
};

export function EditablePacketField({
  fieldKey,
  field,
  suggestion,
  onAcceptSuggestion,
  options,
  className,
  detail,
  directory,
  referralId,
  onChange,
  onFocus,
}: EditablePacketFieldProps) {
  const label = ({ dob: "Date of birth", ssn: "SSN (optional)", community: "Requested community", county: "Client county", referent: "Referral facility / source", responsiblePerson: "Responsible person (optional)" } as Partial<Record<FieldKey, string>>)[fieldKey] ?? field.label;
  const displayField = packetFieldForControl(fieldKey, field, suggestion);
  return (
    <div data-workspace-field={fieldKey} onFocusCapture={() => onFocus(fieldKey)} className={`group relative min-h-[82px] min-w-0 bg-white px-5 py-4 sm:px-6 focus-within:z-10 focus-within:outline focus-within:outline-2 focus-within:outline-[#0f8b73] ${className ?? ""}`}>
      <div className="flex items-start justify-between gap-2">
        <label className="text-[9px] font-black uppercase tracking-[0.09em] text-[#5f6b66] sm:text-[10px]">{label}</label>
      </div>
      <PacketFieldControl fieldKey={fieldKey} field={displayField} options={options} directory={directory} referralId={referralId} label={label} onChange={onChange} />
      {suggestion ? <IntakeSuggestionLabel suggestion={suggestion} label={label} onAccept={() => onAcceptSuggestion?.(fieldKey, suggestion)} /> : null}
      {detail ? <div className="mt-1 text-[12px] font-bold text-[#176f60]" aria-live="polite">{detail}</div> : null}
      <GenderFieldDetail fieldKey={fieldKey} field={field} displayValue={displayField.value} onChange={onChange} />
      {field.sourceFile ? (
        <div className="mt-2 flex items-center gap-1 text-[10px] font-black text-[#317f8f]">
          <CheckCircle2 size={12} />
          {displayWorkspaceSource(field.sourceFile)}
        </div>
      ) : null}
    </div>
  );
}

function packetFieldForControl(fieldKey: FieldKey, field: PacketField, suggestion?: IntakeFieldSuggestion): PacketField {
  const displayField = suggestion && !suggestion.conflicting ? { ...field, value: suggestion.value } : field;
  if (fieldKey !== "gender" || !displayField.value || (genderOptions as readonly string[]).includes(displayField.value)) return displayField;
  return { ...displayField, value: "Other" };
}

function GenderFieldDetail({ fieldKey, field, displayValue, onChange }: {
  fieldKey: FieldKey;
  field: PacketField;
  displayValue: string;
  onChange: (value: string) => void;
}) {
  if (fieldKey !== "gender" || displayValue !== "Other") return null;
  return <input
    aria-label="Specify gender"
    value={field.value === "Other" ? "" : field.value}
    placeholder="Specify gender"
    maxLength={80}
    onChange={(event) => onChange(event.target.value || "Other")}
    className="mt-2 h-9 w-full border-b border-[#aebdb6] bg-[#f7faf8] px-2 text-[14px] font-semibold text-[#18211d] outline-none placeholder:text-[#7a8881] focus:border-[#0f8b73]"
  />;
}

function PacketFieldControl({ fieldKey, field, options, directory, referralId, label, onChange }: Pick<EditablePacketFieldProps, "fieldKey" | "field" | "options" | "directory" | "referralId" | "onChange"> & { label: string }) {
  if (directory) {
    const limits = { organization: stringLimits.source, person: stringLimits.responsiblePerson };
    return <ContactDirectorySuggestion label={label} value={field.value} placeholder={field.placeholder} kind={directory} maxLength={limits[directory]} referralId={referralId} onChange={onChange} />;
  }
  if (options) return (
    <select aria-label={label} value={field.value} onChange={(event) => onChange(event.target.value)} className="mt-1.5 h-8 w-full border-0 bg-transparent p-0 text-[14px] font-bold text-[#18211d] outline-none">
      <option value="">{field.placeholder || `Select ${field.label.replace(/:$/, "").toLowerCase()}`}</option>
      {field.value && !options.includes(field.value) ? <option value={field.value}>{field.value}</option> : null}
      {options.map((option) => <option key={option} value={option}>{option}</option>)}
    </select>
  );
  return <input
    {...nativePacketInputProps(fieldKey, field.value)}
    aria-label={label}
    autoComplete="off"
    placeholder={field.placeholder}
    onChange={(event) => onChange(event.target.value)}
    onBlur={fieldKey === "phone" ? (event) => {
      const formatted = formatPhoneForEntry(event.target.value);
      if (formatted !== field.value) onChange(formatted);
    } : undefined}
    className={`mt-1.5 h-9 w-full min-w-0 border-0 bg-transparent p-0 font-bold text-[#18211d] outline-none placeholder:text-[#a0a0a0] ${fieldKey === "name" ? "text-[22px] sm:text-[24px]" : "text-[16px] sm:text-[14px]"}`}
  />;
}

function nativePacketInputProps(key: FieldKey, value: string) {
  if (key === "dob" || key === "referralReceived") {
    const normalized = normalizeCalendarDate(value);
    return { type: !value || normalized ? "date" : "text", value: normalized ?? value, max: calendarToday() };
  }
  const types: Partial<Record<FieldKey, string>> = { phone: "tel", email: "email" };
  return { type: types[key] ?? "text", value };
}

function MedicationProfileField({
  field,
  onChange,
}: {
  field: PacketField;
  onChange: (value: string) => void;
}) {
  const medicationCount = field.value
    .split(/\r?\n|;/)
    .map((entry) => entry.trim())
    .filter(Boolean)
    .length;

  return (
    <section aria-label={`${field.label} chart field`} className="border border-[#d7ddd9] bg-white p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-[11px] font-black uppercase tracking-[0.08em] text-[#3f4745]">{field.label}</h3>
          <p className="mt-1 text-[11px] font-semibold text-[#737373]">
            {medicationCount ? `${medicationCount} medication${medicationCount === 1 ? "" : "s"} captured` : "No medications captured yet"}
          </p>
        </div>
      </div>
      <textarea
        aria-label={field.label}
        value={field.value}
        placeholder={field.placeholder}
        onChange={(event) => onChange(event.target.value)}
        className="mt-4 min-h-[150px] w-full resize-y border border-[#d7ddd9] bg-[#fbfdfc] p-3 text-[13px] font-medium leading-6 text-[#303638] outline-none placeholder:text-[#9a9a9a] focus:border-[#0f8b73] focus:bg-white"
      />
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[#e3e6e4] pt-3 text-[10px] text-[#737373]">
        <span>Use one medication per line when possible.</span>
        {field.sourceFile ? <span className="font-black text-[#317f8f]">Source: {displayWorkspaceSource(field.sourceFile)}</span> : <span>Manual chart entry</span>}
      </div>
    </section>
  );
}

const persistedFieldKeys = persistedCanvasFieldKeys;
type PersistedFieldKey = PersistedCanvasFieldKey;

function isPersistedFieldKey(value: DirtyDraftKey): value is PersistedFieldKey {
  return isPersistedCanvasFieldKey(value);
}

function referralDraftValue(referral: Referral, key: PersistedFieldKey) {
  return referralCanvasValue(referral, key);
}

function canvasAdmissionRequirements(current: Referral, values: DraftValueSnapshot, ownerId: string) {
  return createDefaultAdmissionRequirements(
    current.requirements ?? [], getEvidenceByType(values.documents), new Date().toISOString(),
    values.fields.owner.value.trim() || "Unassigned", ownerId || undefined,
    {
      date_of_birth: values.fields.dob.value,
      community: pipelineCommunities.includes(values.fields.community.value.trim() as PipelineCommunity)
        ? values.fields.community.value.trim() : current.community,
      referral_source: values.fields.referent.value,
    },
  );
}

function canvasMutationKey(id: number, keys: ReadonlySet<DirtyDraftKey>, values: DraftValueSnapshot, packetHash: string | undefined, ownerId: string, handoffReason: string) {
  const ownerTouched = keys.has("owner");
  return JSON.stringify([id, [...keys].sort().map((key) => [key, draftKeySignature(key, values)]),
    packetHash, ownerTouched ? ownerId : null, ownerTouched ? handoffReason : null]);
}

function canvasMutationBody(current: Referral, patch: ReturnType<typeof buildCanvasPatch>, clientMutationId: string, ownerTouched: boolean, ownerId: string, handoffReason: string) {
  const expectedSections = normalizeReferralSectionVersions(current.sectionVersions);
  const touchedSections = getReferralPatchSections({
    ...patch,
    ...(ownerTouched ? { requirements: current.requirements ?? [] } : {}),
  } as Record<string, unknown>);
  return JSON.stringify({
    if_match: current.version,
    if_match_sections: Object.fromEntries(touchedSections.map((section) => [section, expectedSections[section]])),
    client_mutation_id: clientMutationId, patch,
    ...(ownerTouched ? { assignee_id: ownerId || undefined } : {}),
    ...(ownerTouched && handoffReason ? { handoff_reason: handoffReason } : {}),
  });
}

function fieldsFromReferral(current: Record<FieldKey, PacketField>, referral: Referral) {
  return Object.fromEntries(persistedFieldKeys.map((key) => [key, {
    ...current[key],
    value: referralDraftValue(referral, key),
    ...(referral.fieldSources?.[key] ? { sourceFile: referral.fieldSources[key] } : { sourceFile: undefined }),
  }])) as Record<FieldKey, PacketField>;
}

function mergeRemoteReferralFields(
  current: Record<FieldKey, PacketField>,
  latest: Referral,
  dirty: ReadonlySet<DirtyDraftKey>,
) {
  const next = { ...current };
  for (const key of persistedFieldKeys) {
    if (dirty.has(key)) continue;
    next[key] = {
      ...current[key],
      value: referralDraftValue(latest, key),
      sourceFile: latest.fieldSources?.[key],
    };
  }
  return next;
}

type RemoteFieldConflictInput = {
  base: Referral;
  latest: Referral;
  dirty: ReadonlySet<DirtyDraftKey>;
  fields: Record<FieldKey, PacketField>;
  conserved: "yes" | "no" | "";
  tags: string;
  documents: Record<string, string>;
  initialPacket: File | null;
};

function buildRemoteFieldConflicts(input: RemoteFieldConflictInput) {
  return [...buildPersistedFieldConflicts(input), ...buildRemoteMetadataConflicts(input)];
}

function buildPersistedFieldConflicts(input: RemoteFieldConflictInput) {
  const conflicts: RemoteFieldConflict[] = [];
  for (const key of persistedFieldKeys) {
    if (!input.dirty.has(key)) continue;
    const baseValue = referralDraftValue(input.base, key);
    const remoteValue = referralDraftValue(input.latest, key);
    const localValue = input.fields[key].value;
    const baseSource = input.base.fieldSources?.[key] ?? "";
    const remoteSource = input.latest.fieldSources?.[key] ?? "";
    const localSource = input.fields[key].sourceFile ?? "";
    if ((baseValue !== remoteValue || baseSource !== remoteSource)
      && (localValue !== remoteValue || localSource !== remoteSource)) {
      conflicts.push({ key, label: input.fields[key].label, localValue, remoteValue });
    }
  }
  return conflicts;
}

function buildRemoteMetadataConflicts(input: RemoteFieldConflictInput) {
  const conflicts: RemoteFieldConflict[] = [];
  if (input.dirty.has("tags")) {
    const baseValue = (input.base.tags ?? []).join(", ");
    const remoteValue = (input.latest.tags ?? []).join(", ");
    const localValue = normalizeTags(input.tags).join(", ");
    if (baseValue !== remoteValue && localValue !== remoteValue) {
      conflicts.push({ key: "tags", label: "Tags", localValue, remoteValue });
    }
  }

  return [...conflicts, ...buildConservedConflicts(input), ...buildRemoteFileConflicts(input)];
}

function buildRemoteFileConflicts(input: RemoteFieldConflictInput) {
  const conflicts: RemoteFieldConflict[] = [];
  if (input.dirty.has("documents")) {
    const baseValue = documentNames(documentsFromReferral(input.base));
    const remoteValue = documentNames(documentsFromReferral(input.latest));
    const localValue = documentNames(input.documents);
    if (baseValue !== remoteValue && localValue !== remoteValue) {
      conflicts.push({ key: "documents", label: "Admission documents", localValue, remoteValue });
    }
  }

  if (input.dirty.has("initialPacket") && input.initialPacket && input.base.documentHash !== input.latest.documentHash) {
    conflicts.push({
      key: "initialPacket",
      label: "Initial packet",
      localValue: input.initialPacket.name,
      remoteValue: input.latest.documentName || "No packet",
    });
  }
  return conflicts;
}

function documentsFromReferral(referral: Referral) {
  return Object.fromEntries(
    [...requirements, ...attachments]
      .map((definition) => [
        definition.id,
        referral.requirements?.find((item) => item.type === definition.type)?.evidenceDocumentName,
      ] as const)
      .filter((entry): entry is readonly [string, string] => Boolean(entry[1])),
  );
}

function initialDocumentCategoryFromReferral(referral: Referral): InitialDocumentCategory {
  const faceSheet = referral.requirements?.find((item) => item.type === "face_sheet");
  return referral.documentName && faceSheet?.evidenceDocumentName === referral.documentName
    ? "face_sheet"
    : "referral_packet";
}

function isPacketProjectionPendingError(error: unknown) {
  if (!(error instanceof PipelineApiError) || error.status !== 409) return false;
  const payload = error.payload;
  return Boolean(
    payload
    && typeof payload === "object"
    && !Array.isArray(payload)
    && "code" in payload
    && payload.code === "packet_projection_pending",
  );
}

function shouldReloadExtractionConflict(error: unknown, fieldReviewSaved: boolean) {
  return error instanceof PipelineApiError
    && error.status === 409
    && !fieldReviewSaved
    && !isPacketProjectionPendingError(error);
}

function documentNames(documents: Record<string, string>) {
  return Object.values(documents).filter(Boolean).sort().join(", ");
}

function buildCanvasPatch(input: {
  keys: ReadonlySet<DirtyDraftKey>;
  fields: Record<FieldKey, PacketField>;
  conserved: "yes" | "no" | "";
  tags: string[];
  requirements: Referral["requirements"];
  existingFieldSources?: Referral["fieldSources"];
  packet?: { file: File; hash: string };
}): ReferralPatch {
  const { packet, ...canvasInput } = input;
  return buildReferralCanvasPatch({
    ...canvasInput,
    ...(packet
      ? { packet: { name: packet.file.name, size: packet.file.size, hash: packet.hash } }
      : {}),
  });
}

function reviewedPacketFields(
  existing: ExtractedField[],
  result: PacketFieldReviewResult,
  currentPacket: PacketFieldsResponse | null,
) {
  if (currentPacket) return currentPacket.fields;
  return existing.map((field) => field.field_key === result.field_key
    ? {
        ...field,
        version: result.version,
        review_status: result.review_status,
        final_value: result.final_value,
      }
    : field);
}

function prepareReviewedExtraction(input: {
  fieldKey: string;
  packetFields: ExtractedField[];
  currentPacket: PacketFieldsResponse | null;
  currentFields: Record<FieldKey, PacketField>;
  dirtyKeys: ReadonlySet<DirtyDraftKey>;
  allowManualOverride: boolean;
  documentName: string;
  requirements: Referral["requirements"];
  conserved: "yes" | "no" | "";
  tags: string[];
  projectionWasServerOwned: boolean;
  currentReferral: Referral;
}) {
  const mappedKeys = new Set(extractedCanvasFieldKeys(input.fieldKey));
  const extractionDirtyKeys = new Set(input.dirtyKeys);
  for (const key of mappedKeys) extractionDirtyKeys.delete(key);
  const mappedFields = populateFormFromExtraction(
    input.currentFields,
    input.packetFields,
    input.documentName,
    extractionDirtyKeys,
    input.allowManualOverride ? mappedKeys : new Set(),
  );
  const mappedFieldKeys = new Set<PersistedFieldKey>(
    persistedFieldKeys.filter((key) => mappedKeys.has(key) && (
      mappedFields[key].value !== input.currentFields[key].value
      || mappedFields[key].sourceFile !== input.currentFields[key].sourceFile
    )),
  );
  const mappedPatch = buildCanvasPatch({
    keys: mappedFieldKeys,
    fields: mappedFields,
    conserved: input.conserved,
    tags: input.tags,
    requirements: input.requirements,
    existingFieldSources: input.currentReferral.fieldSources,
  });
  const referralPatch: ReferralPatch = {
    ...mappedPatch,
    ...(!input.projectionWasServerOwned ? { packetFields: input.packetFields } : {}),
    ...(!input.projectionWasServerOwned && input.currentPacket
      ? {
          packetReadiness: input.currentPacket.ehr_readiness,
          packetCompleteness: input.currentPacket.packet_completeness,
        }
      : {}),
  };
  return { mappedFieldKeys, mappedFields, referralPatch, currentReferral: input.currentReferral };
}

function resolveDraftCommunity(value: string, fallback: string | undefined): PipelineCommunity {
  const selected = value.trim() as PipelineCommunity;
  if (pipelineCommunities.includes(selected)) return selected;
  if (pipelineCommunities.includes(fallback as PipelineCommunity)) return fallback as PipelineCommunity;
  return "Unassigned";
}

function referralCreateTags(tags: string[], owner: string, community: PipelineCommunity) {
  if (tags.length > 0) return tags;
  const defaults = ["packet-import", "needs-review"];
  if (!isAssignedValue(owner) || community === "Unassigned") defaults.push("needs-assignment");
  return defaults;
}

function initialDocumentInput(packet: File | null, hash: string | undefined) {
  if (!packet) return {};
  return { document: { name: packet.name, size: packet.size, hash } };
}

function packetPatch(packet: File | null, hash: string | undefined) {
  if (!packet || !hash) return undefined;
  return { file: packet, hash };
}

async function resolveInitialDocumentHash(
  packet: File | null,
  existingHash: string | undefined,
  setSavedAt: Dispatch<SetStateAction<string>>,
) {
  if (!packet) return existingHash;
  setSavedAt("Checking packet...");
  return hashPacket(packet);
}

function assertInitialDocumentLinked(
  referral: Referral,
  category: InitialDocumentCategory,
  documentId: string | undefined,
) {
  if (category !== "face_sheet" || !documentId) return;
  const faceSheet = referral.requirements?.find((item) => item.type === "face_sheet");
  if (faceSheet?.evidenceDocumentId !== documentId) {
    throw new Error("The face sheet was stored, but its checklist item was not updated. Retry the upload.");
  }
}

function changedExtractionKeys(
  current: Record<FieldKey, PacketField>,
  extracted: Record<FieldKey, PacketField>,
  dirtyKeys: ReadonlySet<DirtyDraftKey>,
) {
  return new Set<PersistedFieldKey>(persistedFieldKeys.filter((key) => (
    !dirtyKeys.has(key)
    && (extracted[key].value !== current[key].value
      || extracted[key].sourceFile !== current[key].sourceFile)
  )));
}

function mergeExtractedFields(
  current: Record<FieldKey, PacketField>,
  extracted: Record<FieldKey, PacketField>,
  extractedKeys: ReadonlySet<PersistedFieldKey>,
  dirtyKeys: ReadonlySet<DirtyDraftKey>,
) {
  const next = { ...current };
  for (const key of extractedKeys) {
    if (!dirtyKeys.has(key)) next[key] = extracted[key];
  }
  return next;
}

function packetUploadStatusMessage(mock: boolean, pageCount: number) {
  if (!referralDocumentAutofillEnabled) return "Document saved.";
  if (!mock) return "Packet uploaded and extraction started.";
  const pageLabel = pageCount === 1 ? "page" : "pages";
  return `Development local extraction completed. ${pageCount} source ${pageLabel} preserved; confirm the stripped values below.`;
}

function referralBaseDraftValue(referral: Referral | null, key: DirtyDraftKey) {
  if (!referral) return "";
  if (isPersistedFieldKey(key)) return JSON.stringify([
    referralDraftValue(referral, key),
    referral.fieldSources?.[key] ?? "",
  ]);
  if (key === "conserved") return referral.conserved ?? "";
  if (key === "tags") return (referral.tags ?? []).join("\n");
  if (key === "documents") return JSON.stringify(Object.entries(documentsFromReferral(referral)).sort(([left], [right]) => left.localeCompare(right)));
  return JSON.stringify([referral.documentName, referral.documentSizeBytes ?? 0, referral.documentHash ?? ""]);
}

type DraftRestoreSetters = {
  setFields: Dispatch<SetStateAction<Record<FieldKey, PacketField>>>;
  setConserved: Dispatch<SetStateAction<"yes" | "no" | "">>;
  setTagsInput: Dispatch<SetStateAction<string>>;
  setDocuments: Dispatch<SetStateAction<Record<string, string>>>;
  setInitialPacketCategory: Dispatch<SetStateAction<InitialDocumentCategory>>;
  setDirtyKeys: Dispatch<SetStateAction<Set<DirtyDraftKey>>>;
  setRecoveredDraftAt: Dispatch<SetStateAction<string>>;
  setRecoveredPacketName: Dispatch<SetStateAction<string>>;
};

function restoreSessionDraft(draftReference: ReferralRecoveryDraftKey, setters: DraftRestoreSetters, principalId: string) {
  const draft = principalId ? readSessionDraft(draftReference, principalId) : null;
  return draft ? applyRecoveryDraft(draft, setters) : null;
}

function readSessionDraft(draftReference: ReferralRecoveryDraftKey, principalId: string) {
  return readCanvasSessionDraft(window.sessionStorage, draftReference, principalId);
}

function applyRecoveryDraft(draft: CanvasSessionDraft, setters: DraftRestoreSetters) {
  const dirty = new Set(draft.dirtyKeys.filter((key) => key !== "initialPacket"));
  setters.setFields((current) => {
    const next = { ...current };
    for (const key of persistedFieldKeys) {
      if (!dirty.has(key)) continue;
      const candidate = draft?.fields[key];
      if (!candidate || typeof candidate.value !== "string") continue;
      next[key] = {
        ...current[key],
        value: candidate.value,
        sourceFile: typeof candidate.sourceFile === "string" ? candidate.sourceFile : undefined,
      };
    }
    return next;
  });
  if (dirty.has("conserved")) setters.setConserved(draft.conserved);
  if (dirty.has("tags")) setters.setTagsInput(draft.tagsInput);
  if (dirty.has("documents")) setters.setDocuments(draft.documents);
  setters.setInitialPacketCategory(draft.initialPacketCategory ?? "face_sheet");
  setters.setDirtyKeys(dirty);
  setters.setRecoveredDraftAt(draft.savedAt);
  setters.setRecoveredPacketName(draft.initialPacketName ?? "");
  return draft;
}

function canonicalCreatedDraftBaseValues(base: Partial<Record<DirtyDraftKey, string>>, saved: Referral) {
  const fields = { ...initialFields };
  const values = { ...base };
  for (const key of persistedFieldKeys) {
    if (base[key] === undefined) continue;
    try {
      const value = JSON.parse(base[key]);
      if (!Array.isArray(value) || value.length !== 2 || value.some(part => typeof part !== "string")) throw new Error("Invalid field baseline");
      fields[key] = { ...initialFields[key], value: value[0], sourceFile: value[1] || undefined };
    } catch { delete values[key]; }
  }
  // Creation fills absent source/date/owner values. Compare against that same
  // canonical baseline so a default is not mistaken for another tab's edit.
  const created = buildReferralCanvasCreateInput({
    fields, conserved: "", community: saved.community, tags: [], requirements: [], createdAt: saved.createdAt,
  });
  created.name = normalizeClientName(created.name, { gender: created.gender, community: created.community });
  for (const key of persistedFieldKeys) {
    if (key !== "community" && values[key] !== undefined) values[key] = referralBaseDraftValue(created as Referral, key);
  }
  return values;
}

function buildRecoveredDraftConflicts(draft: CanvasSessionDraft, latest: Referral, promoted = false) {
  if (!promoted && !draft.baseVersion) return [];
  const conflicts: RemoteFieldConflict[] = [];
  for (const key of draft.dirtyKeys) {
    if (key === "initialPacket") continue;
    const baseValue = draft.baseValues?.[key];
    if (baseValue === undefined && !promoted) continue;
    const remoteComparison = referralBaseDraftValue(latest, key);
    const localComparison = recoveredReferralValue(draft, key);
    if (baseValue === remoteComparison || localComparison === remoteComparison) continue;
    conflicts.push({
      key,
      label: dirtyKeyLabel(key),
      localValue: draftDisplayValue(draft, key),
      remoteValue: remoteDisplayValue(latest, key),
    });
  }
  return conflicts;
}

function unreconciledReferralRecovery(draft: CanvasSessionDraft, latest: Referral, local: ReferralLocalRecovery | null) {
  const pendingFiles = Boolean(local?.initialPacket || Object.keys(local?.pendingDocuments ?? {}).length || local?.additionalFiles.length);
  const dirtyKeys = draft.dirtyKeys.filter((key) => {
    if (key === "initialPacket") return Boolean(local?.initialPacket);
    if (key === "documents" && Object.keys(local?.pendingDocuments ?? {}).length) return true;
    if (key === "owner" && local && local.ownerPrincipalId !== (latest.ownerId ?? "")) return true;
    return recoveredReferralValue(draft, key) !== referralBaseDraftValue(latest, key);
  });
  return dirtyKeys.length || pendingFiles ? { ...draft, dirtyKeys } : null;
}

function recoveredReferralValue(draft: CanvasSessionDraft, key: DirtyDraftKey) {
  if (isPersistedFieldKey(key)) return JSON.stringify([draft.fields[key]?.value ?? "", draft.fields[key]?.sourceFile ?? ""]);
  if (key === "conserved") return draft.conserved;
  if (key === "tags") return normalizeTags(draft.tagsInput).join("\n");
  return JSON.stringify(Object.entries(draft.documents).sort(([left], [right]) => left.localeCompare(right)));
}

function draftDisplayValue(draft: CanvasSessionDraft, key: DirtyDraftKey) {
  if (isPersistedFieldKey(key)) return draft.fields[key]?.value ?? "";
  if (key === "conserved") return conservedLabel(draft.conserved);
  if (key === "tags") return normalizeTags(draft.tagsInput).join(", ");
  if (key === "documents") return documentNames(draft.documents);
  return draft.initialPacketName ?? "";
}

function remoteDisplayValue(referral: Referral, key: DirtyDraftKey) {
  if (isPersistedFieldKey(key)) return referralDraftValue(referral, key);
  if (key === "conserved") return conservedLabel(referral.conserved ?? "");
  if (key === "tags") return (referral.tags ?? []).join(", ");
  if (key === "documents") return documentNames(documentsFromReferral(referral));
  return referral.documentName;
}

function dirtyKeyLabel(key: DirtyDraftKey) {
  if (isPersistedFieldKey(key)) return initialFields[key].label;
  return {
    conserved: "Conserved",
    tags: "Tags",
    documents: "Admission documents",
    initialPacket: "Initial packet",
  }[key];
}

function conservedLabel(value: Referral["conserved"]) {
  return value === "yes" ? "Yes" : value === "no" ? "No" : "Not entered";
}

function newReferralCreationMutationId(draftReference?: `new-${string}`) {
  return draftReference
    ? `referral-create:${draftReference}`
    : `referral-create:${createMutationId()}`;
}

async function clearSessionDraft(draftReference?: ReferralRecoveryDraftKey) {
  if (usesServerReferralDrafts()) {
    // The versioned server clear also retires the local recovery copy.
    await clearServerReferralDraft(draftReference).catch(() => undefined);
    return;
  }
  try {
    window.sessionStorage.removeItem(canvasDraftStorageKey(draftReference, await referralRecoveryPrincipal()));
  } catch {
    // Session recovery is best effort; canonical data remains server-side.
  }
  await clearLocalReferralRecovery(draftReference).catch(() => undefined);
}

function getConflictReferral(payload: unknown) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const referral = (payload as { referral?: unknown }).referral;
  if (!referral || typeof referral !== "object" || Array.isArray(referral)) return null;
  const candidate = referral as Partial<Referral>;
  return Number.isSafeInteger(candidate.id) && typeof candidate.name === "string"
    ? referral as Referral
    : null;
}

function getSuspectedDuplicateReview(payload: unknown): ReferralDuplicateReview | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const value = payload as Record<string, unknown>;
  if (value.suspected_duplicate !== true || !Array.isArray(value.candidates)) return null;
  const candidates = parseReferralDuplicateCandidates(value.candidates);
  if (!candidates) return null;
  const confirmationReferralIds = parsePositiveReferralIds(value.confirmation_referral_ids);
  const canConfirmDistinctPerson = canConfirmReferralDuplicate(value, candidates, confirmationReferralIds);
  return {
    canConfirmDistinctPerson,
    confirmationReferralIds: canConfirmDistinctPerson ? confirmationReferralIds : [],
    candidates,
  };
}

const referralDuplicateTextFields = [
  "name",
  "county",
  "community",
  "date_of_birth",
  "referral_received",
  "owner",
  "stage",
] as const;

function parseReferralDuplicateCandidates(value: unknown[]): ReferralDuplicateReview["candidates"] | null {
  const candidates = value.map(parseReferralDuplicateCandidate);
  return candidates.some((candidate) => candidate === null)
    ? null
    : candidates as ReferralDuplicateReview["candidates"];
}

function parseReferralDuplicateCandidate(candidate: unknown): ReferralDuplicateReview["candidates"][number] | null {
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) return null;
  const item = candidate as Record<string, unknown>;
  const hasTextFields = referralDuplicateTextFields.every((field) => typeof item[field] === "string");
  if (!Number.isSafeInteger(item.referral_id) || Number(item.referral_id) <= 0 || !hasTextFields) return null;
  if (!pipelineCommunities.includes(item.community as PipelineCommunity) || typeof item.in_trash !== "boolean") return null;
  return {
    referral_id: Number(item.referral_id),
    name: item.name as string,
    county: item.county as string,
    community: item.community as PipelineCommunity,
    date_of_birth: item.date_of_birth as string,
    referral_received: item.referral_received as string,
    owner: item.owner as string,
    stage: item.stage as string,
    in_trash: item.in_trash,
  };
}

function parsePositiveReferralIds(value: unknown) {
  return Array.isArray(value)
    ? value.filter((id): id is number => Number.isSafeInteger(id) && Number(id) > 0)
    : [];
}

function canConfirmReferralDuplicate(
  value: Record<string, unknown>,
  candidates: ReferralDuplicateReview["candidates"],
  confirmationReferralIds: number[],
) {
  const candidateIds = new Set(candidates.map((candidate) => candidate.referral_id));
  return value.can_confirm_distinct_person === true
    && confirmationReferralIds.length > 0
    && confirmationReferralIds.every((id) => candidateIds.has(id));
}

const duplicateIdentityFields = new Set<FieldKey>(["name", "county", "community"]);

function referralSaveBlockedMessage(uploadingDocumentCount: number, hasConflicts: boolean) {
  if (uploadingDocumentCount > 0) return "Wait for the selected documents to finish uploading before saving again.";
  return hasConflicts ? "Resolve the remote field changes before saving." : "";
}

function referralRecoveryDraftReference(
  referralId: number | undefined,
  newDraftKey: `new-${string}` | undefined,
): ReferralRecoveryDraftKey {
  return referralId ?? newDraftKey;
}

function workspaceHasPendingChanges(
  dirtyKeys: ReadonlySet<DirtyDraftKey>,
  pendingDocuments: Record<string, File>,
  initialPacket: File | null,
) {
  return dirtyKeys.size > 0 || Object.keys(pendingDocuments).length > 0 || Boolean(initialPacket);
}

function workspaceHasQueuedChanges(
  dirtyKeys: ReadonlySet<DirtyDraftKey>,
  pendingDocuments: Record<string, File>,
  initialPacket: File | null,
  additionalFiles: readonly LabeledReferralFile[],
) {
  return workspaceHasPendingChanges(dirtyKeys, pendingDocuments, initialPacket) || additionalFiles.length > 0;
}

function extractionPacketId(referral: Referral | null) {
  return !referralDocumentAutofillEnabled || referral?.workspaceStatus === "historical" ? undefined : referral?.packetId;
}

function activeReferralId(loadedReferral: Referral | null, referral: { id: number } | undefined) {
  return loadedReferral?.id ?? referral?.id;
}

function presenceSection(page: WorkspaceView): ReferralSection {
  if (page === "files") return "documents";
  if (page === "activity" || page === "email") return "workflow";
  if (page === 3) return "assessment";
  if (page === 2) return "assessment";
  return "intake";
}

function presenceSectionLabel(section: ReferralSection) {
  return {
    identity: "Identity",
    intake: "Intake",
    documents: "Documents",
    assessment: "Assessment",
    workflow: "Workflow",
    decision: "Workflow",
  }[section];
}

function dedupePresence(items: ReferralPresenceView[]) {
  const byActorAndSection = new Map<string, ReferralPresenceView>();
  for (const item of items) {
    const key = `${item.actor_id}:${item.section}`;
    const current = byActorAndSection.get(key);
    if (!current || item.expires_at > current.expires_at) byActorAndSection.set(key, item);
  }
  return [...byActorAndSection.values()];
}

function workspaceTagsInput(tags: string[] | undefined) {
  return (tags ?? []).filter((tag) => !isInternalWorkspaceTag(tag)).join(", ");
}

function validateInitialPacketSelection(file: File | undefined): InitialPacketSelectionResult {
  if (!file) return { accepted: false };
  if (file.size === 0 || file.size > maxUploadFileBytes) {
    return { accepted: false, error: "Choose a nonempty file, up to 100 MB." };
  }
  return { accepted: true, file };
}

function isRetryableIntakeSave(error: unknown) {
  return error instanceof PipelineApiError && [0, 429, 500, 502, 503, 504].includes(error.status);
}

function intakeSaveFailureStatus(error: unknown) {
  return isRetryableIntakeSave(error) ? "Not synced · retry Save" : "Pending · you can keep navigating";
}

function buildConservedConflicts(input: RemoteFieldConflictInput) {
  const conflicts: RemoteFieldConflict[] = [];
  if (input.dirty.has("conserved")) {
    const baseValue = input.base.conserved ?? "";
    const remoteValue = input.latest.conserved ?? "";
    const localValue = conservedLabel(input.conserved);
    if (baseValue !== remoteValue && input.conserved !== remoteValue) {
      conflicts.push({
        key: "conserved",
        label: "Conserved",
        localValue,
        remoteValue: conservedLabel(remoteValue),
      });
    }
  }

  return conflicts;
}
