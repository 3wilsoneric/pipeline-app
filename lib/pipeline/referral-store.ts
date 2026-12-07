import "server-only";

import { withLocalMutation, localStoreGeneration, onLocalMutationRollback, stageLocalStoreWrite } from "@/lib/persistence/local-mutation";
import { mutationRequestFingerprint, resolveMutationReplay, assertMutationReplayFingerprint, MutationReplayConflictError, type MutationReplayRequest } from "@/lib/persistence/mutation-replay";

import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";

import type { JSONValue, TransactionSql } from "postgres";

import { getPipelineDatabaseReadiness, getPipelineSql } from "@/lib/database/pipeline-database";
import { isDocumentContentAvailable } from "@/lib/extraction/document-access-policy";
import {
  resolveDurableStoreMode,
  selectStoreAdapter,
  type StoreAdapters,
} from "@/lib/persistence/store-adapter";
import { decodeKeysetCursor, encodeKeysetCursor, isAfterDescendingCursor } from "@/lib/pipeline/keyset-cursor";
import { normalizeClientName } from "@/lib/pipeline/client-identity-presentation.mjs";
import { normalizeCalendarDate } from "@/lib/pipeline/calendar-date";
import { assumedAdmissionDate } from "@/lib/pipeline/admission-lifecycle";
import { historicalAdmissionSource, isHistoricalAdmissionPatch } from "@/lib/pipeline/historical-admission";
import { toPipelinePath } from "@/lib/pipeline/base-path";
import { referralAuditValues } from "@/lib/pipeline/referral-activity-presentation";
import { isUnassignedOwner, normalizeOwnerName, normalizeReferralOwners } from "@/lib/pipeline/referral-ownership";
import { referralReceivedDate, type ReferralSort } from "@/lib/pipeline/referral-sort";
import { decodeReferralSortCursor, encodeReferralSortCursor } from "@/lib/pipeline/referral-sort-cursor";
import type {
  AdmissionDecision,
  AdmissionRequirement,
  Priority,
  Referral,
  ReferralCreateInput,
  ReferralFile,
  ReferralPatch,
  ReferralSection,
  ReferralSectionVersions,
  ReferralWorkflowStatus,
  WorkspaceStatus,
} from "@/lib/pipeline/referral-types";
export type { ReferralCreateInput, ReferralPatch } from "@/lib/pipeline/referral-types";
import {
  defaultReferralSectionVersions,
  getReferralPatchSections,
  incrementReferralSections,
  normalizeReferralSectionVersions,
} from "@/lib/pipeline/referral-sections";
import {
  getReferralTransitionBlockers,
  isReferralStage,
  type ReferralStage,
} from "@/lib/pipeline/referral-workflow";
import {
  resolveReferralWorkflowStatus,
  resolveReferralWorkflowStatusAfterReferralChange,
} from "@/lib/pipeline/workflow-status";
import {
  isRecordedWorkspaceCommunity,
  presentWorkspaceNote,
  resolveWorkspaceCounty,
  visibleWorkspaceTags,
} from "@/lib/pipeline/workspace-presentation";
import { currentWorkspaceMonth, resolveWorkspaceMonth, workspaceDirectoryMonthKeys, workspaceMonthKey } from "@/lib/pipeline/workspace-month.mjs";
import { assertPersonaDemoIsolation } from "@/shared/persona-demo-config.mjs";
import { documentMutationDisposition, detachDocument, documentUndoMilliseconds, restoreDocumentLinks, type LocalUploadedDocument } from "./document-lifecycle-policy";

type ReferralStoreState = {
  initialized: boolean;
  loadPromise?: Promise<void>;
  revision: number;
  nextId: number;
  referrals: Referral[];
  auditEvents: StoredReferralAuditEvent[];
  uploadedDocuments: LocalUploadedDocument[];
  requestFingerprints: Map<string, string>;
  draftReferrals: Map<string, number>;
  loadedGeneration: number;
  createMutations: Map<string, number>;
  patchMutations: Map<string, number>;
};

type ReferralStoreFile = {
  version: 1;
  revision: number;
  next_id: number;
  referrals: Referral[];
  audit_events?: StoredReferralAuditEvent[];
  uploaded_documents?: LocalUploadedDocument[];
  request_fingerprints?: Record<string, string>;
  draft_referrals?: Record<string, number>;
  create_mutations?: Record<string, number>;
  patch_mutations?: Record<string, number>;
};

export type StoredReferralAuditEvent = {
  audit_event_id: string;
  referral_id: number;
  action: string;
  actor_id: string | null;
  actor_name: string;
  changed_fields: string[];
  before_values: JSONValue | null;
  after_values: JSONValue;
  metadata: JSONValue;
  from_version: number | null;
  to_version: number;
  created_at: string;
};

export type ReferralCreateOptions = {
  replayRequest?: MutationReplayRequest;
  draftBinding?: string;
  confirmedDistinctReferralIds?: number[];
  canReviewSuspectedDuplicate?: (referral: Referral) => boolean;
  /** Internal only: a new episode for the access-checked source's existing person. */
  newEpisodeSourceReferralId?: number;
};
export type ReferralQueueView = "my_work" | "unassigned" | "packet_review" | "assessment" | "decision";

export type ReferralListOptions = {
  scope?: "mine" | "team";
  query?: string;
  limit?: number;
  cursor?: string;
  sort?: ReferralSort;
  nameInitial?: string;
  stage?: ReferralStage;
  /** Include due, unverified admit plans alongside recorded admissions. */
  includeAssumedAdmissions?: boolean;
  community?: string;
  communities?: string[];
  county?: string;
  owner?: string;
  owners?: string[];
  priority?: Priority;
  tag?: string;
  month?: string;
  /** Workspaces month browsing includes still-open referrals from earlier months. */
  includeCarryover?: boolean;
  workflowStatus?: ReferralWorkflowStatus;
  /** Source-owned decision filter; applied before totals and pagination. */
  decisionOutcome?: AdmissionDecision["outcome"];
  activeOnly?: boolean;
  closedOnly?: boolean;
  /** Internal reporting filter for recorded placement cancellations. */
  placementCancelled?: boolean;
  /** Internal operational filter for assessments deliberately created after an outcome. */
  postOutcomeAssessment?: boolean;
  /** Active is the safe default so archived workspaces never enter live work queues. */
  workspaceStatus?: WorkspaceStatus | "all";
  queue?: ReferralQueueView;
  /** Internal access-control filter. Never populated from query parameters. */
  assignedOwnerId?: string;
  /** Legacy fallback while older rows are backfilled with stable owner ids. */
  assignedOwnerNames?: string[];
  /** Internal bulk readers can skip an exact count that they never display. */
  includeTotal?: boolean;
  /** Internal Pipeline-origin admission reader; filter before pagination. */
  pipelineAdmittedBetween?: { from: string; through: string };
};

export type ReferralFacetValue = {
  value: string;
  count: number;
};

export type ReferralFacets = {
  communities: ReferralFacetValue[];
  counties: ReferralFacetValue[];
  stages: ReferralFacetValue[];
  owners: ReferralFacetValue[];
  priorities: ReferralFacetValue[];
  tags: ReferralFacetValue[];
  months: Array<ReferralFacetValue & { communities: ReferralFacetValue[] }>;
};

export type ReferralListResult = {
  referrals: Referral[];
  total: number;
  revision: number;
  next_cursor?: string;
  generated_at: string;
};

export type ReferralFileListOptions = {
  scope?: "mine" | "team";
  query?: string;
  limit?: number;
  cursor?: string;
  referralId?: number;
  clientId?: string;
  canonicalClientId?: string;
  community?: string;
  communities?: string[];
  owner?: string;
  owners?: string[];
  category?: string;
  identityStatus?: "linked" | "candidate" | "unmatched";
  sourceSystem?: "pipeline" | "alamo_platform" | "allo" | "import";
  uploadedAfter?: string;
  uploadedBefore?: string;
  assignedOwnerId?: string;
  assignedOwnerNames?: string[];
};

export type ReferralFileListResult = {
  files: ReferralFile[];
  total: number;
  revision: number;
  next_cursor?: string;
  generated_at: string;
};

export type ReferralConflict = {
  ok: false;
  conflict: true;
  referral: Referral;
  conflictingSections?: ReferralSection[];
};

export type ReferralTransitionBlocked = {
  ok: false;
  blocked: true;
  blockers: { code: string; label: string }[];
  referral: Referral;
};

export type ReferralMutation =
  | { ok: true; referral: Referral; revision: number; idempotentReplay?: boolean }
  | ReferralConflict
  | ReferralTransitionBlocked;

export type ReferralCreateResult = {
  referral: Referral;
  revision: number;
  idempotentReplay: boolean;
  warnings?: string[];
};

export type DeletedReferralListResult = {
  referrals: Referral[];
  total: number;
  revision: number;
  generated_at: string;
};

export type DeletedReferralListOptions = Pick<
  ReferralListOptions,
  "query" | "assignedOwnerId" | "assignedOwnerNames"
>;

export type ReferralStoreReadiness = {
  mode: "local_file" | "postgres";
  ready: boolean;
  multi_instance_safe: boolean;
  message?: string;
};

export type ReferralActor = { id: string; name: string };

export type ReferralMutationMetadata = {
  /** Internal, exact two-field command; never grants ordinary historical editing. */
  historicalAdmissionConfirmed?: boolean;
  auditAction?: string;
  auditReason?: string;
  /** Internal workflow commands may atomically persist a transition they already validated. */
  workflowTransitionValidated?: boolean;
  /** Stable identity used to make an operator retry safe after an unknown response. */
  mutationId?: string;
  /** Separates independent command types that happen to use the same mutation id. */
  mutationScope?: string;
  replayRequest?: MutationReplayRequest;
};

export type ReferralChangeMetadata = {
  sequence: number;
  sectionVersions: ReferralSectionVersions;
  updatedAt: string;
  updatedBy?: ReferralActor;
};

export interface ReferralStore {
  revision(): Promise<number>;
  list(options?: ReferralListOptions): Promise<ReferralListResult>;
  facets(query?: string, access?: Pick<ReferralListOptions, "assignedOwnerId" | "assignedOwnerNames" | "workspaceStatus" | "includeCarryover">): Promise<ReferralFacets>;
  get(id: number): Promise<Referral | null>;
  getDeleted(id: number): Promise<Referral | null>;
  getByPacketId(packetId: string): Promise<Referral | null>;
  changeMetadata(id: number): Promise<ReferralChangeMetadata | null>;
  listByClient(clientId: string): Promise<Referral[]>;
  listFiles(options?: ReferralFileListOptions): Promise<ReferralFileListResult>;
  listFilesByClient(clientId: string): Promise<ReferralFile[]>;
  listDeleted(options?: DeletedReferralListOptions): Promise<DeletedReferralListResult>;
  softDelete(id: number, actor: ReferralActor, expectedVersion?: number, mutationId?: string, replayRequest?: MutationReplayRequest): Promise<ReferralMutation | null>;
  restore(id: number, actor: ReferralActor, expectedVersion?: number, mutationId?: string, replayRequest?: MutationReplayRequest): Promise<ReferralMutation | null>;
  create(
    input: ReferralCreateInput,
    actor: ReferralActor,
    mutationId?: string,
    options?: ReferralCreateOptions,
  ): Promise<ReferralCreateResult>;
  patch(
    id: number,
    patch: ReferralPatch,
    actor: ReferralActor,
    expectedVersion?: number,
    expectedSectionVersions?: Partial<ReferralSectionVersions>,
    metadata?: ReferralMutationMetadata,
  ): Promise<ReferralMutation | null>;
}

export class SuspectedDuplicateReferralError extends Error {
  constructor(
    public readonly referrals: Referral[],
    public readonly additionalMatches: boolean,
  ) {
    super("A referral with this client name and county already exists.");
    this.name = "SuspectedDuplicateReferralError";
  }
}

export class HistoricalWorkspaceReadOnlyError extends Error {
  constructor(public readonly referralId: number) {
    super("Historical workspaces are read-only. Create a new referral for current activity.");
    this.name = "HistoricalWorkspaceReadOnlyError";
  }
}

function assertMutableWorkspace(referral: Referral, patch?: ReferralPatch, metadata?: ReferralMutationMetadata) {
  if (metadata?.historicalAdmissionConfirmed) {
    if (patch && isHistoricalAdmissionPatch(referral, patch)) return;
    throw new HistoricalWorkspaceReadOnlyError(referral.id);
  }
  if (referral.workspaceStatus === "historical") {
    throw new HistoricalWorkspaceReadOnlyError(referral.id);
  }
}

const globalForReferralStore = globalThis as typeof globalThis & {
  __pipelineReferralStore?: ReferralStoreState;
};

const state =
  globalForReferralStore.__pipelineReferralStore ??
  (globalForReferralStore.__pipelineReferralStore = {
    initialized: false,
    revision: 0,
    nextId: 1,
    referrals: [],
    auditEvents: [],
    uploadedDocuments: [],
    requestFingerprints: new Map<string, string>(),
    draftReferrals: new Map<string, number>(),
    loadedGeneration: 0,
    createMutations: new Map<string, number>(),
    patchMutations: new Map<string, number>(),
  });

state.requestFingerprints ??= new Map<string, string>();
state.draftReferrals ??= new Map<string, number>();
state.loadedGeneration ??= 0;
state.auditEvents ??= [];
state.uploadedDocuments ??= [];
state.createMutations ??= new Map<string, number>();
state.patchMutations ??= new Map<string, number>();

const maxReferralRows = 100_000;
const maxPageSize = 200;
const maximumSuspectedDuplicateCandidates = 20;

export async function resetPersonaDemoReferrals() {
  if (process.env.PIPELINE_PERSONA_DEMO !== "true") throw new Error("Referral reset is available only in the persona demo.");
  assertPersonaDemoIsolation();
  if (getReferralStoreReadiness().mode !== "local_file") throw new Error("Persona demo referrals must use local storage.");
  return withReferralMutation(async () => {
    await ensureLoaded();
    state.referrals = [];
    state.auditEvents = [];
    state.uploadedDocuments = [];
    state.createMutations.clear();
    state.requestFingerprints.clear();
    state.draftReferrals.clear();
    state.patchMutations.clear();
    state.revision += 1;
    await persist();
  });
}

export function getReferralStoreReadiness(): ReferralStoreReadiness {
  const mode = resolveDurableStoreMode({
    configuredModes: [process.env.PIPELINE_REFERRAL_STORE_MODE],
    databaseMode: process.env.PIPELINE_DATABASE_MODE,
  });

  if (mode === "postgres") {
    const database = getPipelineDatabaseReadiness();
    return {
      mode: "postgres",
      ready: database.ready,
      multi_instance_safe: database.ready,
      message: database.message ?? "PostgreSQL referral storage is ready.",
    };
  }

  const allowLocalForTests = process.env.PIPELINE_ALLOW_LOCAL_REFERRAL_STORE === "true";

  if (process.env.NODE_ENV === "production" && !allowLocalForTests) {
    return {
      mode: "local_file",
      ready: false,
      multi_instance_safe: false,
      message: "Production requires PIPELINE_REFERRAL_STORE_MODE=postgres.",
    };
  }

  return {
    mode: "local_file",
    ready: true,
    multi_instance_safe: false,
    message: "Local file mode is suitable for one app instance and development only.",
  };
}

const localReferralStore: ReferralStore = {
  revision: (...args) => withLocalMutation(() => getLocalReferralRevision(...args)),
  list: (...args) => withLocalMutation(() => listLocalReferrals(...args)),
  facets: (...args) => withLocalMutation(() => listLocalReferralFacets(...args)),
  get: (...args) => withLocalMutation(() => getLocalReferral(...args)),
  getDeleted: (...args) => withLocalMutation(() => getLocalDeletedReferral(...args)),
  getByPacketId: (...args) => withLocalMutation(() => getLocalReferralByPacketId(...args)),
  changeMetadata: (...args) => withLocalMutation(() => getLocalReferralChangeMetadata(...args)),
  listByClient: (...args) => withLocalMutation(() => listLocalReferralsByClient(...args)),
  listFiles: (...args) => withLocalMutation(() => listLocalReferralFiles(...args)),
  listFilesByClient: (...args) => withLocalMutation(() => listLocalReferralFilesByClient(...args)),
  listDeleted: (...args) => withLocalMutation(() => listLocalDeletedReferrals(...args)),
  softDelete: (...args) => withReferralMutation(() => softDeleteLocalReferral(...args)),
  restore: (...args) => withReferralMutation(() => restoreLocalReferral(...args)),
  create: (input, actor, mutationId, options) => withReferralMutation(() => createLocalReferral(input, actor, mutationId, options)),
  patch: (id, patch, actor, expectedVersion, expectedSectionVersions, metadata) =>
    withReferralMutation(() => patchLocalReferral(id, patch, actor, expectedVersion, expectedSectionVersions, metadata)),
};

const postgresReferralStore: ReferralStore = {
  revision: getPostgresReferralRevision,
  list: listPostgresReferrals,
  facets: listPostgresReferralFacets,
  get: getPostgresReferral,
  getDeleted: getPostgresDeletedReferral,
  getByPacketId: getPostgresReferralByPacketId,
  changeMetadata: getPostgresReferralChangeMetadata,
  listByClient: listPostgresReferralsByClient,
  listFiles: listPostgresReferralFiles,
  listFilesByClient: listPostgresReferralFilesByClient,
  listDeleted: listPostgresDeletedReferrals,
  softDelete: softDeletePostgresReferral,
  restore: restorePostgresReferral,
  create: createPostgresReferral,
  patch: patchPostgresReferral,
};

const referralStoreAdapters: StoreAdapters<ReferralStore> = {
  local_file: localReferralStore,
  postgres: postgresReferralStore,
};

function getReferralStore(): ReferralStore {
  return selectStoreAdapter(getReferralStoreReadiness().mode, referralStoreAdapters);
}

function systemActor(): ReferralActor {
  return { id: "pipeline-system", name: "Pipeline System" };
}

export async function listReferrals(options: ReferralListOptions = {}) {
  return getReferralStore().list(options);
}

export async function getReferralStoreRevision() {
  return getReferralStore().revision();
}

export async function listReferralFacets(
  query = "",
  access: Pick<ReferralListOptions, "assignedOwnerId" | "assignedOwnerNames" | "workspaceStatus" | "includeCarryover"> = {},
) {
  return getReferralStore().facets(query, access);
}

export async function getReferral(id: number) {
  return getReferralStore().get(id);
}

export async function getDeletedReferral(id: number) {
  return getReferralStore().getDeleted(id);
}

export async function getReferralByPacketId(packetId: string) {
  const normalized = packetId.trim();
  if (!normalized || normalized.length > 256) return null;
  return getReferralStore().getByPacketId(normalized);
}

export async function getReferralChangeMetadata(id: number) {
  return getReferralStore().changeMetadata(id);
}

export async function listLocalReferralAuditEvents(id: number) {
  if (getReferralStoreReadiness().mode !== "local_file") return [];
  return withLocalMutation(async () => {
    await ensureLoaded();
    return state.auditEvents
      .filter((event) => event.referral_id === id)
      .sort((left, right) => right.created_at.localeCompare(left.created_at))
      .slice(0, 100);
  });
}

export async function getLocalUploadedDocument(id: string) {
  return withLocalMutation(async () => {
    await ensureLoaded();
    return state.uploadedDocuments.find((document) => document.file.id === id) ?? null;
  });
}

export async function getLocalDeletedPacket(packetId: string) {
  return withLocalMutation(async () => {
    await ensureLoaded();
    return state.uploadedDocuments.find((document) => document.packetId === packetId && document.deletedAt) ?? null;
  });
}

export async function recordLocalUploadedDocument(document: LocalUploadedDocument, actor: ReferralActor) {
  return withReferralMutation(async () => {
    await ensureLoaded();
    if (state.uploadedDocuments.some((entry) => entry.file.id === document.file.id)) return;
    state.uploadedDocuments.push(document);
    appendDocumentAudit(document, "document_uploaded", actor);
    state.revision += 1;
    await persist();
  });
}

export async function mutateLocalUploadedDocument(id: string, action: "delete" | "restore", actor: ReferralActor, authorize: (referral: Referral) => void, deletionId?: string) {
  return withReferralMutation(async () => {
    await ensureLoaded();
    const document = state.uploadedDocuments.find((entry) => entry.file.id === id);
    const index = state.referrals.findIndex((referral) => referral.id === document?.file.referralId && !isDeletedReferral(referral));
    if (!document || index < 0) return null;
    const current = state.referrals[index];
    authorize(current);
    assertMutableWorkspace(current);
    const now = new Date().toISOString();
    const disposition = documentMutationDisposition(document, action, deletionId);
    if (disposition === "replay") return document;
    if (disposition === "unavailable") return null;
    const next = updateLocalDocumentState(document, current, action, now);
    state.referrals[index] = { ...next, workflowStatus: resolveReferralWorkflowStatusAfterReferralChange(current, next), version: (current.version ?? 1) + 1, updatedAt: now, updatedBy: actor,
      sectionVersions: incrementReferralSections(normalizeReferralSectionVersions(current.sectionVersions), ["documents", "workflow"]) };
    appendDocumentAudit(document, action === "delete" ? "document_deleted" : "document_restored", actor);
    state.revision += 1;
    await persist();
    return document;
  });
}

function updateLocalDocumentState(document: LocalUploadedDocument, current: Referral, action: "delete" | "restore", now: string) {
  if (action === "delete") {
    const detached = detachDocument(current, document.file, now, current.packetId === document.packetId);
    Object.assign(document, { deletedAt: now, undoUntil: new Date(Date.now() + documentUndoMilliseconds).toISOString(),
      deletionId: randomUUID(), recovery: detached.recovery });
    return detached.referral;
  }
  const next = restoreDocumentLinks(current, document.recovery ?? { requirements: [] }, now);
  delete document.deletedAt;
  delete document.undoUntil;
  delete document.recovery;
  return next;
}

function appendDocumentAudit(document: LocalUploadedDocument, action: string, actor: ReferralActor) {
  state.auditEvents.unshift({ audit_event_id: randomUUID(), referral_id: document.file.referralId!, action,
    actor_id: actor.id, actor_name: actor.name, changed_fields: ["document"], before_values: null,
    after_values: { document: document.file.name },
    metadata: { document_id: document.file.id, deletion_id: document.deletionId ?? null, undo_until: document.undoUntil ?? null },
    from_version: null, to_version: 1, created_at: new Date().toISOString() });
}

export async function localDocumentUndoState(referralId: number) {
  return withLocalMutation(async () => {
    await ensureLoaded();
    return state.uploadedDocuments.filter((entry) => entry.file.referralId === referralId && entry.deletedAt)
      .map((entry) => ({ document_id: entry.file.id, deletion_id: entry.deletionId, undo_until: entry.undoUntil }));
  });
}

export async function listReferralsByClient(clientId: string) {
  return getReferralStore().listByClient(clientId);
}

export async function listReferralFiles(options: ReferralFileListOptions = {}) {
  return getReferralStore().listFiles(options);
}

export async function recordLocalAdditionalReferralDocuments(
  referralId: number,
  documents: Array<{ document_id: string; filename: string; category: string }>,
) {
  if (getReferralStoreReadiness().mode !== "local_file") return;
  return withReferralMutation(async () => {
    await ensureLoaded();
    const index = state.referrals.findIndex((referral) => referral.id === referralId && !isDeletedReferral(referral));
    if (index < 0) return;
    const current = state.referrals[index];
    const existing = current.additionalDocuments ?? [];
    const known = new Set(existing.map((document) => document.id));
    const added = documents
      .filter((document) => document.category === "other" && document.document_id && document.filename && !known.has(document.document_id))
      .map((document) => ({ id: document.document_id, name: document.filename, uploadedAt: new Date().toISOString() }));
    if (!added.length) return;
    state.referrals[index] = { ...current, additionalDocuments: [...existing, ...added] };
    state.revision += 1;
    await persist();
  });
}

export async function listReferralFilesByClient(clientId: string) {
  return getReferralStore().listFilesByClient(clientId);
}

export async function listDeletedReferrals(options: DeletedReferralListOptions = {}) {
  return getReferralStore().listDeleted(options);
}

export async function softDeleteReferral(
  id: number,
  actor: ReferralActor,
  expectedVersion?: number,
  mutationId?: string,
  replayRequest?: MutationReplayRequest,
) {
  return getReferralStore().softDelete(id, actor, expectedVersion, mutationId, replayRequest);
}

export async function restoreReferral(
  id: number,
  actor: ReferralActor,
  expectedVersion?: number,
  mutationId?: string,
  replayRequest?: MutationReplayRequest,
) {
  return getReferralStore().restore(id, actor, expectedVersion, mutationId, replayRequest);
}

export async function listReferralFilesByCanonicalClient(canonicalClientId: string) {
  const files: ReferralFile[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 500; page += 1) {
    const result = await getReferralStore().listFiles({
      canonicalClientId,
      limit: maxPageSize,
      cursor,
    });
    files.push(...result.files);
    cursor = result.next_cursor;
    if (!cursor) return files;
  }
  throw new Error("The canonical client document inventory exceeded its safe pagination limit.");
}

// The binding is generated by the authenticated route from both principals and
// the draft UUID. It is committed with creation, independently of retry payloads.
export async function getReferralForDraft(binding: string) {
  let id: number | undefined;
  if (getReferralStoreReadiness().mode === "postgres") {
    const sql = getPipelineSql();
    const rows = await sql<{ entity_id: string }[]>`
      select entity_id from pipeline.idempotency_keys where scope='referral_draft' and mutation_id=${binding}
    `;
    id = rows[0] ? Number(rows[0].entity_id) : undefined;
  } else {
    id = await withLocalMutation(async () => {
      await ensureLoaded();
      return state.draftReferrals.get(binding);
    });
  }
  return id ? getReferral(id) : null;
}

export async function createReferral(
  input: ReferralCreateInput,
  mutationId?: string,
  actor: ReferralActor = systemActor(),
  options: ReferralCreateOptions = {},
) {
  const name = normalizeClientName(input.name, {
    gender: input.gender,
    community: input.community,
  });
  if (!name) throw new Error("A client name is required.");
  return getReferralStore().create({ ...input, name }, actor, mutationId, options);
}

export async function patchReferral(
  id: number,
  patch: ReferralPatch,
  expectedVersion?: number,
  actor: ReferralActor = systemActor(),
  expectedSectionVersions?: Partial<ReferralSectionVersions>,
  metadata?: ReferralMutationMetadata,
) {
  return getReferralStore().patch(id, patch, actor, expectedVersion, expectedSectionVersions, metadata);
}

export async function recordHistoricalAdmission(
  id: number,
  admission: Pick<Referral, "admissionDate" | "community">,
  expectedVersion: number,
  actor: ReferralActor,
  mutationId: string,
  replayRequest?: MutationReplayRequest,
) {
  const current = await getReferral(id);
  if (!current || !isHistoricalAdmissionPatch(current, admission)) return null;
  return patchReferral(id, admission, expectedVersion, actor, undefined, {
    historicalAdmissionConfirmed: true,
    auditAction: "historical_admission_recorded",
    auditReason: "Operator confirmed a prior admission. Historical workspace retained; no new intake or clinical identity link created.",
    mutationId,
    mutationScope: "historical_admission",
    replayRequest,
  });
}

export async function renameReferralFromAssessment(
  id: number,
  name: string,
  expectedName: string | null,
  actor: ReferralActor,
  transaction?: TransactionSql,
) {
  const current = transaction ? await getReferralInTransaction(transaction, id, true) : await getReferral(id);
  if (!current) throw new Error("The assessment referral no longer exists.");
  assertMutableWorkspace(current);
  // A retry after a lost response must not rename or audit the workspace twice.
  if (current.name === name) return { ok: true as const, referral: current };
  if (current.name !== expectedName) return { ok: false as const, conflict: true as const, referral: current };
  const metadata = { auditReason: "Client name corrected in assessment." };
  return transaction
    ? patchPostgresReferral(id, { name }, actor, current.version, undefined, metadata, transaction)
    : patchReferral(id, { name }, current.version, actor, undefined, metadata);
}

export async function getReferralMutationReplay(
  id: number,
  scope: string,
  mutationId: string | undefined,
  actor: ReferralActor,
  replayRequest: MutationReplayRequest,
): Promise<Referral | null> {
  const normalizedMutationId = mutationId?.trim();
  if (!normalizedMutationId) return null;
  const fingerprint = mutationRequestFingerprint(scope, String(id), actor, {}, replayRequest);
  if (getReferralStoreReadiness().mode !== "postgres") {
    return withLocalMutation(async () => {
      await ensureLoaded();
      const replay = localReferralMutationReplay(id, `${scope}:${normalizedMutationId}`, fingerprint);
      if (replay && isDeletedReferral(replay) && !["referral_delete", "referral_restore"].includes(scope)) throw new MutationReplayConflictError();
      return replay;
    });
  }
  const sql = getPipelineSql();
  const rows = await sql<{ entity_id: string; request_fingerprint: string | null }[]>`
    select entity_id, request_fingerprint from pipeline.idempotency_keys
    where scope = ${scope} and mutation_id = ${normalizedMutationId}
  `;
  if (!rows[0]) return null;
  assertMutationReplayFingerprint(rows[0].request_fingerprint, fingerprint);
  if (rows[0].entity_id !== String(id)) throw new MutationReplayConflictError();
  const referral = await getReferral(id) ?? (["referral_delete", "referral_restore"].includes(scope) ? await getDeletedReferral(id) : null);
  if (!referral) throw new MutationReplayConflictError();
  return referral;
}

function localReferralMutationReplay(id: number, key: string, fingerprint: string) {
  return resolveMutationReplay(state.patchMutations.get(key), state.requestFingerprints.get(key), fingerprint,
    (savedId) => savedId === id ? state.referrals.find((referral) => referral.id === id) : null);
}

export function requireReferralStore() {
  const readiness = getReferralStoreReadiness();
  if (readiness.ready) return { ok: true as const, readiness };

  return {
    ok: false as const,
    response: Response.json(
      {
        error: readiness.message,
        readiness,
      },
      { status: 503 },
    ),
    readiness,
  };
}

function storePath() {
  return (
    process.env.PIPELINE_REFERRAL_STORE_PATH?.trim() ||
    ".data/referrals.json"
  );
}

async function ensureLoaded() {
  if (state.loadedGeneration !== localStoreGeneration()) {
    state.initialized = false;
    state.loadedGeneration = localStoreGeneration();
  }
  if (state.initialized) {
    if (state.loadPromise) await state.loadPromise;
    return;
  }

  state.initialized = true;
  state.loadPromise = (async () => {
    try {
      const raw = await readFile(/* turbopackIgnore: true */ storePath(), "utf8");
      const parsed = JSON.parse(raw) as Partial<ReferralStoreFile>;
      if (parsed.version !== 1 || !Array.isArray(parsed.referrals)
        || parsed.referrals.length > maxReferralRows || !parsed.referrals.every(isReferralRecord)
        || (parsed.audit_events !== undefined && (!Array.isArray(parsed.audit_events) || !parsed.audit_events.every(isStoredReferralAuditEvent)))
        || (parsed.uploaded_documents !== undefined && !Array.isArray(parsed.uploaded_documents))) {
        throw new Error("The referral store is invalid. Restore the saved file before continuing.");
      }
      state.referrals = parsed.referrals.map(normalizeReferral);
      state.requestFingerprints = new Map(Object.entries(parsed.request_fingerprints ?? {}));
      state.draftReferrals = new Map(Object.entries(parsed.draft_referrals ?? {}));
      state.uploadedDocuments = parsed.uploaded_documents ?? [];
      state.auditEvents = Array.isArray(parsed.audit_events)
        ? parsed.audit_events
        : [];
      state.revision = Number.isInteger(parsed.revision) ? Number(parsed.revision) : 0;
      state.createMutations = new Map(
        Object.entries(parsed.create_mutations ?? {}).filter(
          ([key, value]) => Boolean(key) && Number.isInteger(value),
        ),
      );
      state.patchMutations = new Map(
        Object.entries(parsed.patch_mutations ?? {}).filter(
          ([key, value]) => Boolean(key) && Number.isInteger(value),
        ),
      );
      state.nextId = Math.max(
        Number.isInteger(parsed.next_id) ? Number(parsed.next_id) : 1,
        ...state.referrals.map((referral) => referral.id + 1),
      );
    } catch (error) {
      if (!isMissingFile(error)) {
        console.warn(JSON.stringify({
          service: "pipeline-app",
          event: "referral_store_load_failed",
        }));
        throw error;
      }
    }
  })();

  try {
    await state.loadPromise;
  } catch (error) {
    state.initialized = false;
    throw error;
  } finally {
    state.loadPromise = undefined;
  }
}

async function withReferralMutation<T>(work: () => Promise<T>): Promise<T> {
  return withLocalMutation(async () => {
    await ensureLoaded();
    const snapshot = {
      revision: state.revision, nextId: state.nextId,
      referrals: structuredClone(state.referrals), auditEvents: structuredClone(state.auditEvents),
      uploadedDocuments: structuredClone(state.uploadedDocuments),
      createMutations: new Map(state.createMutations), patchMutations: new Map(state.patchMutations),
      requestFingerprints: new Map(state.requestFingerprints), draftReferrals: new Map(state.draftReferrals),
    };
    onLocalMutationRollback(() => { Object.assign(state, snapshot); });
    return work();
  });
}

async function persist() {
  const snapshot: ReferralStoreFile = {
    version: 1,
    revision: state.revision,
    next_id: state.nextId,
    referrals: state.referrals,
    audit_events: state.auditEvents,
    uploaded_documents: state.uploadedDocuments,
    request_fingerprints: Object.fromEntries(state.requestFingerprints),
    draft_referrals: Object.fromEntries(state.draftReferrals),
    create_mutations: Object.fromEntries(state.createMutations),
    patch_mutations: Object.fromEntries(state.patchMutations),
  };
  stageLocalStoreWrite("referrals", storePath(), JSON.stringify(snapshot));
}

async function listLocalReferrals(
  options: ReferralListOptions = {},
): Promise<ReferralListResult> {
  await ensureLoaded();

  const queryTokens = normalizedSearchTokens(options.query ?? "");
  const sort = options.sort ?? "updated_desc";
  const communities = selectedListFilterValues(options.community, options.communities);
  const owners = selectedListFilterValues(options.owner, options.owners).map(normalizeOwnerName);
  const matching = state.referrals
    .filter((referral) => !isDeletedReferral(referral))
    .filter((referral) => matchesSearchTokens(searchableReferralText(referral), queryTokens) && matchesReferralFilters(referral, options, communities, owners))
    .sort((left, right) => compareReferrals(left, right, sort));
  const cursor = decodeReferralSortCursor(options.cursor, sort);
  const limit = clampPageSize(options.limit);
  const page = matching
    .filter((referral) => isReferralAfterCursor(referral, sort, cursor))
    .slice(0, limit + 1);
  const referrals = page.slice(0, limit);

  return {
    referrals,
    total: matching.length,
    revision: state.revision,
    next_cursor:
      page.length > limit && referrals.at(-1)
        ? encodeReferralSortCursor({
            sort,
            value: referralSortValue(referrals.at(-1)!, sort),
            key: paddedNumericKey(referrals.at(-1)!.id),
          })
        : undefined,
    generated_at: new Date().toISOString(),
  };
}

async function getLocalReferralRevision() {
  await ensureLoaded();
  return state.revision;
}

async function listLocalReferralFacets(
  query = "",
  access: Pick<ReferralListOptions, "assignedOwnerId" | "assignedOwnerNames" | "workspaceStatus" | "includeCarryover"> = {},
): Promise<ReferralFacets> {
  await ensureLoaded();
  const queryTokens = normalizedSearchTokens(query);
  const referrals = state.referrals.filter(
    (referral) => !isDeletedReferral(referral)
      && matchesSearchTokens(searchableReferralText(referral), queryTokens)
      && matchesWorkspaceStatus(referral, access.workspaceStatus)
      && matchesAssignmentScope(referral, access),
  );
  return buildReferralFacets(referrals, access.includeCarryover === true);
}

async function getLocalReferral(id: number): Promise<Referral | null> {
  await ensureLoaded();
  return state.referrals.find((referral) => referral.id === id && !isDeletedReferral(referral)) ?? null;
}

async function getLocalDeletedReferral(id: number): Promise<Referral | null> {
  await ensureLoaded();
  return state.referrals.find((referral) => referral.id === id && isDeletedReferral(referral)) ?? null;
}

async function getLocalReferralByPacketId(packetId: string): Promise<Referral | null> {
  await ensureLoaded();
  return state.referrals.find((referral) => referral.packetId === packetId && !isDeletedReferral(referral)) ?? null;
}

async function getLocalReferralChangeMetadata(id: number): Promise<ReferralChangeMetadata | null> {
  const referral = await getLocalReferral(id);
  if (!referral) return null;
  return {
    sequence: referral.version ?? 1,
    sectionVersions: normalizeReferralSectionVersions(referral.sectionVersions),
    updatedAt: referral.updatedAt ?? referral.createdAt,
    updatedBy: referral.updatedBy,
  };
}

/**
 * Read all referral episodes for one client from the store boundary. The local
 * implementation scans memory; an external adapter can replace this with an
 * indexed query without changing callers.
 */
async function listLocalReferralsByClient(clientId: string): Promise<Referral[]> {
  await ensureLoaded();
  return state.referrals
    .filter((referral) => referral.clientId === clientId && !isDeletedReferral(referral))
    .sort(compareReferrals);
}

async function listLocalReferralFilesByClient(clientId: string): Promise<ReferralFile[]> {
  await ensureLoaded();
  return state.referrals
    .filter((referral) => referral.clientId === clientId && !isDeletedReferral(referral))
    .flatMap(getReferralFiles)
    .sort(compareFiles);
}

async function listLocalReferralFiles(
  options: ReferralFileListOptions = {},
): Promise<ReferralFileListResult> {
  await ensureLoaded();

  const queryTokens = normalizedSearchTokens(options.query ?? "");
  const communities = selectedListFilterValues(options.community, options.communities);
  const owners = selectedListFilterValues(options.owner, options.owners).map(normalizeOwnerName);
  const matching = state.referrals
    .filter((referral) => !isDeletedReferral(referral))
    .filter((referral) => !options.referralId || referral.id === options.referralId)
    .filter((referral) => !options.clientId || referral.clientId === options.clientId)
    .filter((referral) => matchesAssignmentScope(referral, options))
    .flatMap(getReferralFiles)
    .filter((file) => matchesSearchTokens(searchableFileText(file), queryTokens))
    .filter((file) => !options.canonicalClientId || file.canonicalClientId === options.canonicalClientId)
    .filter((file) => !communities.length || communities.includes(file.community ?? ""))
    .filter((file) => !owners.length || owners.includes(normalizeOwnerName(file.owner)))
    .filter((file) => !options.category || file.category === options.category)
    .filter((file) => !options.identityStatus || (file.identityStatus ?? "linked") === options.identityStatus)
    .filter((file) => !options.sourceSystem || (file.sourceSystem ?? "pipeline") === options.sourceSystem)
    .filter((file) => !options.uploadedAfter || file.uploadedAt.slice(0, 10) >= options.uploadedAfter)
    .filter((file) => !options.uploadedBefore || file.uploadedAt.slice(0, 10) <= options.uploadedBefore)
    .sort(compareFiles);
  const cursor = decodeKeysetCursor(options.cursor);
  const limit = clampPageSize(options.limit);
  const page = matching
    .filter((file) => isAfterDescendingCursor(file.uploadedAt, file.id, cursor))
    .slice(0, limit + 1);
  const files = page.slice(0, limit);

  return {
    files,
    total: matching.length,
    revision: state.revision,
    next_cursor:
      page.length > limit && files.at(-1)
        ? encodeKeysetCursor({ timestamp: files.at(-1)!.uploadedAt, key: files.at(-1)!.id })
        : undefined,
    generated_at: new Date().toISOString(),
  };
}

async function createLocalReferral(
  input: ReferralCreateInput,
  actor: ReferralActor,
  mutationId?: string,
  options: ReferralCreateOptions = {},
): Promise<ReferralCreateResult> {
  await ensureLoaded();

  const fingerprint = mutationRequestFingerprint("referral_create", "referral:new", actor, {
    input, newEpisodeSourceReferralId: options.newEpisodeSourceReferralId,
    confirmedDistinctReferralIds: options.confirmedDistinctReferralIds,
  }, options.replayRequest);
  const existingReferral = resolveMutationReplay(
    mutationId ? state.createMutations.get(mutationId) : undefined,
    mutationId ? state.requestFingerprints.get(`referral_create:${mutationId}`) : undefined, fingerprint,
    (id) => state.referrals.find((referral) => referral.id === id && !isDeletedReferral(referral)),
  );

  if (existingReferral) {
    return { referral: existingReferral, revision: state.revision, idempotentReplay: true };
  }

  const creationReason = confirmLocalReferralCreation(input, options);
  if (state.referrals.length >= maxReferralRows) {
    throw new Error("Referral capacity reached. Archive closed referrals before creating more.");
  }

  const createdAt = input.createdAt || new Date().toISOString();
  const referral = normalizeReferral({
    ...input,
    createdAt,
    workflowStatus: input.workflowStatus ?? resolveReferralWorkflowStatus(input as Referral),
    assignedAt: hasAssignedOwner(input) ? createdAt : undefined,
    assignmentDueAt: hasAssignedOwner(input) ? input.assignmentDueAt ?? assignmentDueAt(createdAt) : undefined,
    assignmentVersion: 1,
    id: state.nextId,
    version: 1,
    sectionVersions: defaultReferralSectionVersions(),
    updatedBy: actor,
  });

  state.nextId += 1;
  state.revision += 1;
  state.referrals = [referral, ...state.referrals];
  if (mutationId) {
    state.createMutations.set(mutationId, referral.id);
    state.requestFingerprints.set(`referral_create:${mutationId}`, fingerprint);
  }
  if (options.draftBinding) state.draftReferrals.set(options.draftBinding, referral.id);
  appendLocalReferralAudit(
    referral.id,
    "referral_created",
    actor,
    [],
    null,
    referral,
    1,
    creationReason,
    createdAt,
  );
  await persist();

  return { referral, revision: state.revision, idempotentReplay: false, warnings: [creationReason].filter((reason) => typeof reason === "string") };
}

async function patchLocalReferral(
  id: number,
  patch: ReferralPatch,
  actor: ReferralActor,
  expectedVersion?: number,
  expectedSectionVersions?: Partial<ReferralSectionVersions>,
  metadata?: ReferralMutationMetadata,
): Promise<ReferralMutation | null> {
  await ensureLoaded();

  const idempotencyKey = referralPatchIdempotencyKey(metadata);
  const fingerprint = referralPatchFingerprint(id, patch, actor, expectedVersion, expectedSectionVersions, metadata);
  const replay = idempotencyKey ? localReferralMutationReplay(id, idempotencyKey, fingerprint) : null;
  if (replay) {
    if (isDeletedReferral(replay)) throw new MutationReplayConflictError();
    return { ok: true, referral: replay, revision: state.revision, idempotentReplay: true };
  }
  const index = state.referrals.findIndex((referral) => referral.id === id);
  if (index < 0) return null;

  const current = state.referrals[index];
  assertMutableWorkspace(current, patch, metadata);
  const safePatch = sanitizePatch(patch);
  if (metadata?.historicalAdmissionConfirmed) safePatch.fieldSources = { ...current.fieldSources, admissionDate: historicalAdmissionSource, community: historicalAdmissionSource };
  const assignmentChanged = assignmentHasChanged(current, safePatch);
  const now = new Date().toISOString();
  const nextOwner = {
    owner: safePatch.owner ?? current.owner,
    ownerId: safePatch.ownerId === undefined ? current.ownerId : safePatch.ownerId,
  };
  const nextRequirements = assignmentChanged
    ? synchronizeRequirementAssignment(safePatch.requirements ?? current.requirements, nextOwner, now)
    : safePatch.requirements ?? current.requirements;
  const statusCandidate = { ...current, ...safePatch, ...nextOwner, requirements: nextRequirements } as Referral;
  const nextWorkflowStatus = metadata?.historicalAdmissionConfirmed ? current.workflowStatus : resolveReferralWorkflowStatusAfterReferralChange(
    current,
    statusCandidate,
    safePatch.workflowStatus,
  );
  const workflowStatusChanged = nextWorkflowStatus !== current.workflowStatus;
  const touchedSections = getReferralPatchSections({
    ...safePatch,
    ...(assignmentChanged
      ? {
          requirements: nextRequirements,
        }
      : {}),
  });
  const sectionConflict = getSectionConflicts(
    normalizeReferralSectionVersions(current.sectionVersions),
    touchedSections,
    expectedSectionVersions,
  );
  if (sectionConflict.length > 0) {
    return { ok: false, conflict: true, referral: current, conflictingSections: sectionConflict };
  }
  if (!expectedSectionVersions && expectedVersion !== undefined && expectedVersion !== current.version) {
    return { ok: false, conflict: true, referral: current };
  }

  if (patch.stage && patch.stage !== current.stage && !metadata?.workflowTransitionValidated) {
    if (!isReferralStage(patch.stage)) {
      return {
        ok: false,
        blocked: true,
        blockers: [{ code: "stage_invalid", label: "Choose a valid workflow stage." }],
        referral: current,
      };
    }
    const blockers = getReferralTransitionBlockers({ ...current, ...safePatch }, patch.stage as ReferralStage, {
      assessmentComplete: await hasCompleteLocalAssessment(current.id),
      decision: safePatch.admissionDecision ?? current.admissionDecision ?? null,
      requirements: safePatch.requirements ?? current.requirements ?? [],
    });
    if (blockers.length > 0) {
      return { ok: false, blocked: true, blockers, referral: current };
    }
  }


  const internallyTouchedSections = workflowStatusChanged
    ? [...new Set([...touchedSections, "workflow" as const])]
    : touchedSections;
  const changedFields = referralAuditChangedFields(safePatch, assignmentChanged, workflowStatusChanged);

  const next = normalizeReferral({
    ...current,
    ...safePatch,
    ...nextOwner,
    requirements: nextRequirements,
    workflowStatus: nextWorkflowStatus,
    assignedAt: assignmentChanged ? hasAssignedOwner(nextOwner) ? now : undefined : current.assignedAt,
    assignmentDueAt: assignmentChanged
      ? hasAssignedOwner(nextOwner) ? safePatch.assignmentDueAt ?? assignmentDueAt(now) : undefined
      : safePatch.assignmentDueAt ?? current.assignmentDueAt,
    assignmentVersion: (current.assignmentVersion ?? 1) + (assignmentChanged ? 1 : 0),
    id: current.id,
    version: (current.version ?? 1) + 1,
    sectionVersions: incrementReferralSections(
      normalizeReferralSectionVersions(current.sectionVersions),
      internallyTouchedSections,
    ),
    updatedBy: actor,
    updatedAt: now,
  });

  if (assignmentChanged) {
    await syncLocalOpenAssessmentAssignments(current.id, nextOwner, actor);
  }
  const auditAction = referralAuditAction(metadata, current, next, safePatch, assignmentChanged, nextOwner);
  state.referrals[index] = next;
  if (idempotencyKey) {
    state.patchMutations.set(idempotencyKey, id);
    state.requestFingerprints.set(idempotencyKey, fingerprint);
  }
  appendLocalReferralAudit(
    id,
    auditAction,
    actor,
    changedFields,
    current,
    next,
    Number(next.version),
    metadata?.auditReason,
    now,
  );
  state.revision += 1;
  await persist();

  return { ok: true, referral: next, revision: state.revision };
}

async function hasCompleteLocalAssessment(referralId: number) {
  const { listAssessments } = await import("@/lib/assessment/assessment-store");
  const assessments = await listAssessments({ referralId, limit: 100 });
  return assessments.assessments.some((assessment) => assessment.status === "complete");
}

async function syncLocalOpenAssessmentAssignments(
  referralId: number,
  assignment: Pick<Referral, "owner" | "ownerId">,
  actor: ReferralActor,
) {
  const { listAssessments, patchAssessment } = await import("@/lib/assessment/assessment-store");
  const assessments = await listAssessments({ referralId, limit: 100 });
  for (const assessment of assessments.assessments) {
    if (assessment.status === "complete") continue;
    const nextAssessor = hasAssignedOwner(assignment)
      ? { id: assignment.ownerId!, name: assignment.owner }
      : null;
    if ((assessment.assessor_id ?? "") === (nextAssessor?.id ?? "")
      && (assessment.assessor ?? "") === (nextAssessor?.name ?? "")) continue;
    const result = await patchAssessment(
      assessment.assessment_id,
      { assigned_assessor: nextAssessor },
      actor,
      { expectedVersion: assessment.version },
    );
    if (!result?.ok) throw new Error("An open assessment changed while its referral was reassigned.");
  }
}

async function listLocalDeletedReferrals(options: DeletedReferralListOptions = {}): Promise<DeletedReferralListResult> {
  await ensureLoaded();
  const queryTokens = normalizedSearchTokens(options.query ?? "");
  const referrals = state.referrals
    .filter(isDeletedReferral)
    .filter((referral) => matchesSearchTokens(searchableReferralText(referral), queryTokens))
    .filter((referral) => matchesAssignmentScope(referral, options))
    .sort((left, right) => (right.deletedAt ?? "").localeCompare(left.deletedAt ?? ""));
  return {
    referrals,
    total: referrals.length,
    revision: state.revision,
    generated_at: new Date().toISOString(),
  };
}

async function softDeleteLocalReferral(
  id: number,
  actor: ReferralActor,
  expectedVersion?: number,
  mutationId?: string,
  replayRequest?: MutationReplayRequest,
): Promise<ReferralMutation | null> {
  await ensureLoaded();
  const normalizedMutationId = mutationId?.trim();
  const mutationKey = normalizedMutationId ? `referral_delete:${normalizedMutationId}` : null;
  const fingerprint = mutationRequestFingerprint("referral_delete", String(id), actor, { expectedVersion }, replayRequest);
  const replay = mutationKey ? localReferralMutationReplay(id, mutationKey, fingerprint) : null;
  if (replay) return { ok: true, referral: replay, revision: state.revision, idempotentReplay: true };
  const index = state.referrals.findIndex((referral) => referral.id === id);
  if (index < 0 || isDeletedReferral(state.referrals[index])) return null;
  const current = state.referrals[index];
  assertMutableWorkspace(current);
  if (expectedVersion !== undefined && expectedVersion !== current.version) {
    return { ok: false, conflict: true, referral: current };
  }
  const deletedAt = new Date();
  const next = normalizeReferral({
    ...current,
    version: (current.version ?? 1) + 1,
    updatedAt: deletedAt.toISOString(),
    updatedBy: actor,
    deletedAt: deletedAt.toISOString(),
    deleteAfter: new Date(deletedAt.getTime() + 30 * 24 * 60 * 60 * 1_000).toISOString(),
    deletedBy: actor,
  });
  state.referrals[index] = next;
  if (mutationKey) {
    state.patchMutations.set(mutationKey, id);
    state.requestFingerprints.set(mutationKey, fingerprint);
  }
  appendLocalReferralAudit(
    id,
    "referral_moved_to_trash",
    actor,
    ["deletedAt", "deleteAfter"],
    current,
    next,
    next.version ?? 1,
    undefined,
    deletedAt.toISOString(),
  );
  state.revision += 1;
  await persist();
  return { ok: true, referral: next, revision: state.revision };
}

async function restoreLocalReferral(
  id: number,
  actor: ReferralActor,
  expectedVersion?: number,
  mutationId?: string,
  replayRequest?: MutationReplayRequest,
): Promise<ReferralMutation | null> {
  await ensureLoaded();
  const normalizedMutationId = mutationId?.trim();
  const mutationKey = normalizedMutationId ? `referral_restore:${normalizedMutationId}` : null;
  const fingerprint = mutationRequestFingerprint("referral_restore", String(id), actor, { expectedVersion }, replayRequest);
  const replay = mutationKey ? localReferralMutationReplay(id, mutationKey, fingerprint) : null;
  if (replay) return { ok: true, referral: replay, revision: state.revision, idempotentReplay: true };
  const index = state.referrals.findIndex((referral) => referral.id === id);
  if (index < 0 || !isDeletedReferral(state.referrals[index])) return null;
  const current = state.referrals[index];
  if (!current.deleteAfter || new Date(current.deleteAfter).getTime() <= Date.now()) return null;
  if (expectedVersion !== undefined && expectedVersion !== current.version) {
    return { ok: false, conflict: true, referral: current };
  }
  const { deletedAt: _deletedAt, deleteAfter: _deleteAfter, deletedBy: _deletedBy, ...active } = current;
  void _deletedAt;
  void _deleteAfter;
  void _deletedBy;
  const next = normalizeReferral({
    ...active,
    version: (current.version ?? 1) + 1,
    updatedAt: new Date().toISOString(),
    updatedBy: actor,
  });
  state.referrals[index] = next;
  if (mutationKey) {
    state.patchMutations.set(mutationKey, id);
    state.requestFingerprints.set(mutationKey, fingerprint);
  }
  appendLocalReferralAudit(
    id,
    "referral_restored",
    actor,
    ["deletedAt", "deleteAfter"],
    current,
    next,
    next.version ?? 1,
    undefined,
    next.updatedAt,
  );
  state.revision += 1;
  await persist();
  return { ok: true, referral: next, revision: state.revision };
}

type ReferralRow = {
  referral_id: number | string;
  external_client_id: string;
  display_name: string;
  version: number;
  stage: Referral["stage"];
  community: Referral["community"];
  county: string | null;
  owner_name: string | null;
  owner_id: string | null;
  workflow_status?: Referral["workflowStatus"];
  assigned_at?: Date | string | null;
  assignment_due_at?: Date | string | null;
  assignment_version?: number | string;
  priority: Referral["priority"];
  source: string;
  received_date: Date | string | null;
  workspace_month?: Date | string | null;
  workspace_month_basis?: Referral["workspaceMonthBasis"];
  tags: string[];
  summary: string | null;
  document_sha256: string | null;
  data: unknown;
  section_versions: unknown;
  updated_by: string;
  updated_by_name: string;
  created_at: Date | string;
  updated_at: Date | string;
  total_count?: number | string;
  cursor_time?: string;
  cursor_created_time?: string;
  cursor_received_date?: string;
  sort_owner?: string;
  sort_community?: string;
  sort_client?: string;
  workspace_origin?: Referral["workspaceOrigin"];
  workspace_status?: Referral["workspaceStatus"];
  source_workspace_id?: string | null;
  source_workspace_name?: string | null;
  source_project_id?: string | null;
  source_project_name?: string | null;
  source_material_count?: number | string;
  deleted_at?: Date | string | null;
  delete_after?: Date | string | null;
  deleted_by?: string | null;
  deleted_by_name?: string | null;
};

type ReferralFileRow = {
  id: string;
  name: string;
  category: ReferralFile["category"];
  referral_id: number | string | null;
  referral_name: string;
  community: Referral["community"] | null;
  owner_name: string | null;
  owners: unknown;
  uploaded_at: Date | string;
  size_bytes: number | string | null;
  status: ReferralFile["status"];
  content_type: string | null;
  preview_status: ReferralFile["previewStatus"];
  malware_scan_status: string;
  page_count: number | string | null;
  external_client_id: string | null;
  canonical_client_id: string | null;
  source_system: ReferralFile["sourceSystem"] | null;
  identity_status: ReferralFile["identityStatus"] | null;
  total_count?: number | string;
  cursor_time?: string;
};

function referralSqlCursor(cursor: ReturnType<typeof decodeReferralSortCursor>, sort: NonNullable<ReferralListOptions["sort"]>) {
  // Bind cursor timestamps as text in SQL; postgres.js timestamp serialization
  // otherwise rounds this exact microsecond boundary through a JS Date.
  const cursorTimestamp = cursor && ["updated_desc", "created_desc", "created_asc"].includes(sort)
    ? cursor.value
    : null;
  const cursorText = cursor && ["owner_asc", "community_asc", "client_asc"].includes(sort)
    ? cursor.value
    : null;
  const cursorId = cursor ? Number.parseInt(cursor.key, 10) : null;
  if (cursor && (!Number.isSafeInteger(cursorId) || cursorId! <= 0)) throw new Error("Invalid referral cursor.");
  return { cursorTimestamp, cursorText, cursorId };
}

async function listPostgresReferrals(options: ReferralListOptions = {}): Promise<ReferralListResult> {
  const sql = getPipelineSql();
  const queryTokens = normalizedSearchTokens(options.query ?? "");
  const stage = options.stage ?? null;
  const includeAssumedAdmissions = options.includeAssumedAdmissions === true && stage === "Accepted / Admitted";
  const communities = selectedListFilterValues(options.community, options.communities);
  const county = options.county?.trim() || null;
  const owners = selectedListFilterValues(options.owner, options.owners).map(normalizeOwnerName);
  const assignedOwnerId = options.assignedOwnerId?.trim() || null;
  const assignedOwnerNames = options.assignedOwnerNames ?? [];
  const priority = options.priority ?? null;
  const tag = options.tag?.trim() || null;
  const month = options.month?.trim() || null;
  const includeCarryover = options.includeCarryover === true;
  const throughMonth = currentWorkspaceMonth();
  const workflowStatus = options.workflowStatus ?? null;
  const decisionOutcome = options.decisionOutcome ?? null;
  const activeOnly = options.activeOnly === true;
  const closedOnly = options.closedOnly === true;
  const placementCancelled = options.placementCancelled === true;
  const postOutcomeAssessment = options.postOutcomeAssessment === true;
  const workspaceStatus = options.workspaceStatus ?? "active";
  const admittedFrom = options.pipelineAdmittedBetween?.from ?? null;
  const admittedThrough = options.pipelineAdmittedBetween?.through ?? null;
  const queue = options.queue ?? null;
  const sort = options.sort ?? "updated_desc";
  const cursor = decodeReferralSortCursor(options.cursor, sort);
  const { cursorTimestamp, cursorText, cursorId } = referralSqlCursor(cursor, sort);
  const limit = clampPageSize(options.limit);
  const includeTotal = options.includeTotal !== false;
  const rows = await sql<ReferralRow[]>`
    with admission_state as (
      select r.*, coalesce((
          r.workspace_origin = 'pipeline' and r.workspace_status = 'active'
          and r.stage not in ('Declined', 'Accepted / Admitted') and r.data->'admissionDecision'->>'outcome' = 'accepted'
          and coalesce(r.data->>'actualAdmissionDate', '') = ''
          and (r.data->'placementCancellation' is null or r.data->'placementCancellation' = 'null'::jsonb)
          and case
            when coalesce(r.data->>'plannedAdmissionDate', r.data->>'admissionDate', '') ~ '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$'
              and left(coalesce(r.data->>'plannedAdmissionDate', r.data->>'admissionDate', ''), 4) <> '0000'
            then substring(coalesce(r.data->>'plannedAdmissionDate', r.data->>'admissionDate', ''), 9, 2)::integer <= case
              when substring(coalesce(r.data->>'plannedAdmissionDate', r.data->>'admissionDate', ''), 6, 2) = '02'
                then case when left(coalesce(r.data->>'plannedAdmissionDate', r.data->>'admissionDate', ''), 4)::integer % 4 = 0
                  and (left(coalesce(r.data->>'plannedAdmissionDate', r.data->>'admissionDate', ''), 4)::integer % 100 <> 0
                    or left(coalesce(r.data->>'plannedAdmissionDate', r.data->>'admissionDate', ''), 4)::integer % 400 = 0)
                  then 29 else 28 end
              when substring(coalesce(r.data->>'plannedAdmissionDate', r.data->>'admissionDate', ''), 6, 2) in ('04', '06', '09', '11') then 30
              else 31
            end
              and coalesce(r.data->>'plannedAdmissionDate', r.data->>'admissionDate', '') <= to_char(now() at time zone 'America/Los_Angeles', 'YYYY-MM-DD')
            else false
          end
      ), false) as assumed_admitted
      from pipeline.referrals r
    ), filtered as (
      select r.*, p.external_client_id, p.display_name,
        to_char(r.updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as cursor_time,
        to_char(r.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as cursor_created_time,
        lower(case
          when lower(coalesce(nullif(trim(r.owner_name), ''), 'unassigned')) in ('unassigned', 'unknown', 'pending')
            then 'Unassigned'
          else trim(r.owner_name)
        end) as sort_owner,
        lower(trim(r.community::text)) as sort_community,
        lower(trim(p.display_name)) as sort_client,
        coalesce(r.received_date, (r.created_at at time zone 'UTC')::date) as sort_received,
        to_char(coalesce(r.received_date, (r.created_at at time zone 'UTC')::date), 'YYYY-MM-DD') as cursor_received_date
      from admission_state r
      join pipeline.people p on p.person_id = r.person_id
      where r.deleted_at is null
        and ((${queryTokens.length === 0}) or not exists (
          select 1 from unnest(${queryTokens}::text[]) as search_term(value)
          where r.search_text not ilike ('%' || search_term.value || '%')
        ))
        and (${stage}::text is null or r.stage = ${stage} or (
          ${includeAssumedAdmissions} and r.assumed_admitted
        ))
        and (${options.nameInitial ?? null}::text is null or left(lower(trim(p.display_name)), 1) = lower(${options.nameInitial ?? null}))
        and (${communities.length === 0} or r.community = any(${communities}::text[]))
        and (${county}::text is null or r.county = ${county})
        and (${owners.length === 0} or case
          when lower(coalesce(nullif(trim(r.owner_name), ''), 'unassigned')) in ('unassigned', 'unknown', 'pending')
            then 'Unassigned'
          else regexp_replace(trim(r.owner_name), '[[:space:]]+', ' ', 'g')
        end = any(${owners}::text[]))
        and (${assignedOwnerId}::text is null or r.owner_id = ${assignedOwnerId}
          or exists (
            select 1
            from jsonb_array_elements(coalesce(r.data->'owners', '[]'::jsonb)) as workspace_owner(value)
            where lower(trim(workspace_owner.value->>'id')) = lower(${assignedOwnerId})
          )
          or (r.owner_id is null and lower(trim(coalesce(r.owner_name, ''))) = any(${assignedOwnerNames}::text[])))
        and (${priority}::text is null or r.priority = ${priority})
        and (${tag}::text is null or ${tag} = any(r.tags))
        and (
          ${month}::text is null
          or (${month} = 'unknown' and r.workspace_month is null)
          or to_char(r.workspace_month, 'YYYY-MM') = ${month}
          or (
            ${includeCarryover} and r.workspace_status = 'active' and r.workspace_origin = 'pipeline'
            and r.workspace_month < to_date(${month}, 'YYYY-MM')
            and to_date(${month}, 'YYYY-MM') <= to_date(${throughMonth}, 'YYYY-MM')
            and r.stage not in ('Declined', 'Accepted / Admitted')
            and r.workflow_status <> 'closed'
            and coalesce(r.data->'admissionDecision'->>'outcome', '') <> 'declined'
            and not (
              coalesce(r.data->'admissionDecision'->>'outcome', '') = 'accepted'
              and nullif(btrim(coalesce(r.data->>'actualAdmissionDate', '')), '') is not null
            )
          )
        )
        and (${workflowStatus}::text is null or r.workflow_status = ${workflowStatus})
        and (${decisionOutcome}::text is null or r.data->'admissionDecision'->>'outcome' = ${decisionOutcome})
        and (${activeOnly} = false or (r.closed_at is null and not r.assumed_admitted))
        and (${closedOnly} = false or r.closed_at is not null or r.assumed_admitted)
        and (${placementCancelled} = false or jsonb_typeof(r.data->'placementCancellation') = 'object')
        and (
          ${postOutcomeAssessment} = false
          or exists (
            select 1
            from pipeline.assessments reassessment
            where reassessment.referral_id = r.referral_id
              and reassessment.created_at > coalesce(
                (
                  select decision.decided_at
                  from pipeline.admission_decisions decision
                  where decision.referral_id = r.referral_id
                  order by decision.decided_at desc
                  limit 1
                ),
                r.closed_at
              )
          )
        )
        and (${workspaceStatus} = 'all' or r.workspace_status = ${workspaceStatus})
        and (${admittedFrom}::text is null or (
          r.workspace_origin = 'pipeline'
          and r.data->>'actualAdmissionDate' >= ${admittedFrom}
          and r.data->>'actualAdmissionDate' <= ${admittedThrough}
        ))
        and (
          ${queue}::text is null
          or (${queue} = 'unassigned' and lower(coalesce(nullif(trim(r.owner_name), ''), 'unassigned')) in ('unassigned', 'unknown', 'pending'))
          or (${queue} = 'packet_review' and r.workflow_status in ('intake_documents_needed', 'profile_incomplete'))
          or (${queue} = 'assessment' and r.workflow_status in ('ready_to_schedule', 'assessment_scheduled', 'assessment_in_progress', 'waiting_for_information', 'assessment_ready_to_sign'))
          or (${queue} = 'decision' and r.workflow_status in ('assessment_signed', 'recommendation_submitted', 'decision_pending'))
        )
    )
    select filtered.*,
      case when ${includeTotal} then (select count(*) from filtered) else null end as total_count
    from filtered
    where (${cursor?.value ?? null}::text is null
      or (${sort} = 'updated_desc' and (updated_at, referral_id) < (${cursorTimestamp}::text::timestamptz, ${cursorId}::bigint))
      or (${sort} = 'received_desc' and (sort_received, referral_id) < (${sort === "received_desc" ? cursor?.value ?? null : null}::date, ${cursorId}::bigint))
      or (${sort} = 'created_desc' and (created_at, referral_id) < (${cursorTimestamp}::text::timestamptz, ${cursorId}::bigint))
      or (${sort} = 'created_asc' and (created_at, referral_id) > (${cursorTimestamp}::text::timestamptz, ${cursorId}::bigint))
      or (${sort} = 'owner_asc' and (sort_owner, referral_id) > (${cursorText}::text, ${cursorId}::bigint))
      or (${sort} = 'community_asc' and (sort_community, referral_id) > (${cursorText}::text, ${cursorId}::bigint))
      or (${sort} = 'client_asc' and (sort_client, referral_id) > (${cursorText}::text, ${cursorId}::bigint))
    )
    order by
      case when ${sort} = 'updated_desc' then updated_at end desc,
      case when ${sort} = 'received_desc' then sort_received end desc,
      case when ${sort} = 'created_desc' then created_at end desc,
      case when ${sort} = 'created_asc' then created_at end asc,
      case when ${sort} = 'owner_asc' then sort_owner end asc,
      case when ${sort} = 'community_asc' then sort_community end asc,
      case when ${sort} = 'client_asc' then sort_client end asc,
      case when ${sort} in ('updated_desc', 'created_desc', 'received_desc') then referral_id end desc,
      case when ${sort} in ('created_asc', 'owner_asc', 'community_asc', 'client_asc') then referral_id end asc
    limit ${limit + 1}
  `;
  const revision = await getPostgresReferralRevision();
  const pageRows = rows.slice(0, limit);
  const total = Number(rows[0]?.total_count ?? pageRows.length);
  const last = pageRows.at(-1);
  return {
    referrals: pageRows.map(mapReferralRow),
    total,
    revision,
    next_cursor: rows.length > limit && last
      ? encodeReferralSortCursor({
          sort,
          value: postgresReferralSortValue(last, sort),
          key: String(last.referral_id),
        })
      : undefined,
    generated_at: new Date().toISOString(),
  };
}

type FacetRow = { value: string; count: number | string };

async function listPostgresReferralFacets(
  query = "",
  access: Pick<ReferralListOptions, "assignedOwnerId" | "assignedOwnerNames" | "workspaceStatus" | "includeCarryover"> = {},
): Promise<ReferralFacets> {
  const sql = getPipelineSql();
  const queryTokens = normalizedSearchTokens(query);
  const assignedOwnerId = access.assignedOwnerId?.trim() || null;
  const assignedOwnerNames = access.assignedOwnerNames ?? [];
  const workspaceStatus = access.workspaceStatus ?? "active";
  const throughMonth = currentWorkspaceMonth();
  const searchClause = sql`(${queryTokens.length === 0} or not exists (
    select 1 from unnest(${queryTokens}::text[]) as search_term(value)
    where r.search_text not ilike ('%' || search_term.value || '%')
  )) and r.deleted_at is null
  and (${workspaceStatus} = 'all' or r.workspace_status = ${workspaceStatus})
  and (${assignedOwnerId}::text is null or r.owner_id = ${assignedOwnerId}
    or exists (
      select 1
      from jsonb_array_elements(coalesce(r.data->'owners', '[]'::jsonb)) as workspace_owner(value)
      where lower(trim(workspace_owner.value->>'id')) = lower(${assignedOwnerId})
    )
    or (r.owner_id is null and lower(trim(coalesce(r.owner_name, ''))) = any(${assignedOwnerNames}::text[])))`;
  const [communities, counties, stages, owners, priorities, tags, months] = await Promise.all([
    sql<FacetRow[]>`
      select r.community as value, count(*) as count
      from pipeline.referrals r where ${searchClause}
        and nullif(trim(r.community), '') is not null
        and lower(trim(r.community)) not in ('unassigned', 'unknown', 'not recorded', 'community not recorded')
      group by r.community order by r.community
    `,
    sql<FacetRow[]>`
      select r.county as value, count(*) as count
      from pipeline.referrals r where ${searchClause} and nullif(trim(r.county), '') is not null
      group by r.county order by r.county
    `,
    sql<FacetRow[]>`
      select r.stage as value, count(*) as count
      from pipeline.referrals r where ${searchClause}
      group by r.stage order by r.stage
    `,
    sql<FacetRow[]>`
      select case
        when lower(coalesce(nullif(trim(r.owner_name), ''), 'unassigned')) in ('unassigned', 'unknown', 'pending')
          then 'Unassigned'
        else trim(r.owner_name)
      end as value, count(*) as count
      from pipeline.referrals r where ${searchClause}
      group by value order by value
    `,
    sql<FacetRow[]>`
      select r.priority as value, count(*) as count
      from pipeline.referrals r where ${searchClause}
      group by r.priority order by r.priority
    `,
    sql<FacetRow[]>`
      select tag as value, count(*) as count
      from pipeline.referrals r cross join lateral unnest(r.tags) tag
      where ${searchClause} and lower(trim(tag)) <> 'historical'
      group by tag order by tag
    `,
    sql<Array<FacetRow & { communities: ReferralFacetValue[] }>>`
      select coalesce(to_char(r.workspace_month, 'YYYY-MM'), 'unknown') as value, sum(r.count) as count,
        coalesce(jsonb_agg(jsonb_build_object('value', r.community, 'count', r.count) order by r.community)
          filter (where nullif(trim(r.community), '') is not null
            and lower(trim(r.community)) not in ('unassigned', 'unknown', 'not recorded', 'community not recorded')),
          '[]'::jsonb) as communities
      from (
        select month_bucket.month as workspace_month, r.community, count(*) as count
        from pipeline.referrals r
        cross join lateral (
          select r.workspace_month as month
          union all
          select carried.month::date
          from generate_series(
            (r.workspace_month + interval '1 month')::date,
            to_date(${throughMonth}, 'YYYY-MM'),
            interval '1 month'
          ) carried(month)
          where ${access.includeCarryover === true}
            and r.workspace_status = 'active' and r.workspace_origin = 'pipeline'
            and r.stage not in ('Declined', 'Accepted / Admitted')
            and r.workflow_status <> 'closed'
            and coalesce(r.data->'admissionDecision'->>'outcome', '') <> 'declined'
            and not (
              coalesce(r.data->'admissionDecision'->>'outcome', '') = 'accepted'
              and nullif(btrim(coalesce(r.data->>'actualAdmissionDate', '')), '') is not null
            )
        ) month_bucket
        where ${searchClause}
        group by month_bucket.month, r.community
      ) r
      group by r.workspace_month order by r.workspace_month desc nulls last
    `,
  ]);

  return {
    communities: mapFacetRows(communities),
    counties: mapFacetRows(counties),
    stages: mapFacetRows(stages),
    owners: mapFacetRows(owners),
    priorities: mapFacetRows(priorities),
    tags: mapFacetRows(tags),
    months: months.map((row) => ({ value: row.value, count: Number(row.count), communities: row.communities })),
  };
}

async function getPostgresReferral(id: number) {
  const sql = getPipelineSql();
  const rows = await sql<ReferralRow[]>`
    select r.*, p.external_client_id, p.display_name
    from pipeline.referrals r
    join pipeline.people p on p.person_id = r.person_id
    where r.referral_id = ${id} and r.deleted_at is null
    limit 1
  `;
  return rows[0] ? mapReferralRow(rows[0]) : null;
}

async function getPostgresDeletedReferral(id: number) {
  const sql = getPipelineSql();
  const rows = await sql<ReferralRow[]>`
    select r.*, p.external_client_id, p.display_name
    from pipeline.referrals r
    join pipeline.people p on p.person_id = r.person_id
    where r.referral_id = ${id} and r.deleted_at is not null
    limit 1
  `;
  return rows[0] ? mapReferralRow(rows[0]) : null;
}

async function getPostgresReferralByPacketId(packetId: string) {
  const sql = getPipelineSql();
  const rows = await sql<ReferralRow[]>`
    select r.*, p.external_client_id, p.display_name
    from pipeline.referrals r
    join pipeline.people p on p.person_id = r.person_id
    where r.deleted_at is null and (
      r.data->>'packetId' = ${packetId}
      or exists (
        select 1 from pipeline.packet_uploads pu
        where pu.referral_id = r.referral_id and pu.packet_id::text = ${packetId}
      )
    )
    order by r.updated_at desc, r.referral_id desc
    limit 1
  `;
  return rows[0] ? mapReferralRow(rows[0]) : null;
}

async function getPostgresReferralChangeMetadata(id: number): Promise<ReferralChangeMetadata | null> {
  const sql = getPipelineSql();
  const rows = await sql<{
    version: number | string;
    section_versions: unknown;
    updated_at: Date | string;
    updated_by: string;
    updated_by_name: string;
  }[]>`
    select version, section_versions, updated_at, updated_by, updated_by_name
    from pipeline.referrals
    where referral_id = ${id} and deleted_at is null
    limit 1
  `;
  const row = rows[0];
  if (!row) return null;
  return {
    sequence: Number(row.version),
    sectionVersions: normalizeReferralSectionVersions(row.section_versions),
    updatedAt: isoTimestamp(row.updated_at),
    updatedBy: { id: row.updated_by, name: row.updated_by_name },
  };
}

async function listPostgresReferralsByClient(clientId: string) {
  const sql = getPipelineSql();
  const rows = await sql<ReferralRow[]>`
    select r.*, p.external_client_id, p.display_name
    from pipeline.referrals r
    join pipeline.people p on p.person_id = r.person_id
    where p.external_client_id = ${clientId} and r.deleted_at is null
    order by r.updated_at desc, r.referral_id desc
    limit ${maxReferralRows}
  `;
  return rows.map(mapReferralRow);
}

async function listPostgresReferralFiles(options: ReferralFileListOptions = {}): Promise<ReferralFileListResult> {
  const sql = getPipelineSql();
  const queryTokens = normalizedSearchTokens(options.query ?? "");
  const referralId = normalizeReferralFileReferralId(options.referralId);
  const clientId = options.clientId?.trim() || null;
  const canonicalClientId = options.canonicalClientId?.trim() || null;
  const communities = selectedListFilterValues(options.community, options.communities);
  const owners = selectedListFilterValues(options.owner, options.owners).map(normalizeOwnerName);
  const category = options.category?.trim() || null;
  const identityStatus = options.identityStatus ?? null;
  const sourceSystem = options.sourceSystem ?? null;
  const uploadedAfter = options.uploadedAfter?.trim() || null;
  const uploadedBefore = options.uploadedBefore?.trim() || null;
  const assignedOwnerId = options.assignedOwnerId?.trim() || null;
  const assignedOwnerNames = options.assignedOwnerNames ?? [];
  const cursor = decodeKeysetCursor(options.cursor);
  const limit = clampPageSize(options.limit);
  const rows = await sql<ReferralFileRow[]>`
    with file_rows as (
      select
        d.document_id::text as id,
        d.file_name as name,
        case d.category
          when 'face_sheet' then 'Face sheet'
          when 'assessment' then 'Assessment'
          when 'assessment_workbook' then 'Assessment'
          when 'medication_list' then 'Medication list'
          when 'tb_test' then 'TB test'
          when 'signed_admission_agreement' then 'Admission agreement'
          when 'conservatorship_document' then 'Conservatorship'
          when 'lic_602' then 'LIC 602'
          when 'lic_601_603' then 'LIC 601/603'
          when 'provider_form' then 'Provider form'
          when 'payer_verification' then 'Payer verification'
          when 'responsible_party' then 'Responsible party'
          when 'other' then 'Other'
          else 'Referral packet'
        end::text as category,
        coalesce(r.referral_id, latest_referral.referral_id) as referral_id,
        p.external_client_id,
        d.canonical_client_id,
        coalesce(p.display_name, d.client_display_name, 'Identity review needed') as referral_name,
        coalesce(r.community, latest_referral.community, d.client_community) as community,
        coalesce(r.owner_id, latest_referral.owner_id) as owner_id,
        coalesce(r.owner_name, latest_referral.owner_name) as owner_name,
        coalesce(r.data->'owners', latest_referral.data->'owners', '[]'::jsonb) as owners,
        d.uploaded_at,
        d.byte_size as size_bytes,
        case when d.processing_status = 'reviewed' then 'Reviewed' else 'Uploaded' end::text as status,
        d.content_type,
        d.preview_status,
        d.malware_scan_status,
        d.page_count,
        d.source_system,
        d.identity_status
      from pipeline.documents d
      left join pipeline.referrals r on r.referral_id = d.referral_id
      left join pipeline.people p on p.person_id = coalesce(d.person_id, r.person_id)
      left join lateral (
        select lr.referral_id, lr.community, lr.owner_id, lr.owner_name, lr.data
        from pipeline.referrals lr
        where p.person_id is not null and lr.person_id = p.person_id and lr.deleted_at is null
        order by lr.updated_at desc, lr.referral_id desc
        limit 1
      ) latest_referral on true
      where d.deleted_at is null
        and d.processing_status <> 'reserved'
        and (r.referral_id is null or r.deleted_at is null)
      union all
      select
        ('referral-' || r.referral_id || '-packet')::text as id,
        r.data->>'documentName' as name,
        'Referral packet'::text as category,
        r.referral_id,
        p.external_client_id,
        null::text as canonical_client_id,
        p.display_name as referral_name,
        r.community,
        r.owner_id,
        r.owner_name,
        coalesce(r.data->'owners', '[]'::jsonb),
        r.updated_at as uploaded_at,
        case when coalesce(r.data->>'documentSizeBytes', '') ~ '^\\d+$'
          then (r.data->>'documentSizeBytes')::bigint else null end as size_bytes,
        case when r.data->>'documentStatus' = 'Reviewed' then 'Reviewed' else 'Uploaded' end::text as status,
        null::text as content_type,
        'unavailable'::text as preview_status,
        'pending'::text as malware_scan_status,
        null::integer as page_count,
        'pipeline'::text as source_system,
        'linked'::text as identity_status
      from pipeline.referrals r
      join pipeline.people p on p.person_id = r.person_id
      where coalesce(r.data->>'documentName', '') <> ''
        and r.deleted_at is null
        and coalesce(r.data->>'documentStatus', 'Missing') <> 'Missing'
        and not exists (
          select 1 from pipeline.documents d
          where d.referral_id = r.referral_id and d.deleted_at is null
            and d.category not in ('assessment', 'assessment_workbook')
        )
      union all
      select
        ('referral-' || r.referral_id || '-assessment')::text,
        r.data->>'assessmentDocumentName',
        'Assessment'::text,
        r.referral_id,
        p.external_client_id,
        null::text,
        p.display_name,
        r.community,
        r.owner_id,
        r.owner_name,
        coalesce(r.data->'owners', '[]'::jsonb),
        r.updated_at,
        case when coalesce(r.data->>'assessmentDocumentSizeBytes', '') ~ '^\\d+$'
          then (r.data->>'assessmentDocumentSizeBytes')::bigint else null end,
        'Uploaded'::text,
        null::text,
        'unavailable'::text,
        'pending'::text,
        null::integer,
        'pipeline'::text,
        'linked'::text
      from pipeline.referrals r
      join pipeline.people p on p.person_id = r.person_id
      where coalesce(r.data->>'assessmentDocumentName', '') <> ''
        and r.deleted_at is null
        and not exists (
          select 1 from pipeline.documents d
          where d.referral_id = r.referral_id and d.deleted_at is null
            and d.category in ('assessment', 'assessment_workbook')
        )
    )
    , filtered_rows as (
      select file_rows.*,
        to_char(uploaded_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as cursor_time
      from file_rows
      where (${queryTokens.length === 0} or not exists (
          select 1 from unnest(${queryTokens}::text[]) as search_term(value)
          where not (
            lower(coalesce(name, '')) ilike ('%' || search_term.value || '%')
            or lower(coalesce(category, '')) ilike ('%' || search_term.value || '%')
            or lower(coalesce(referral_name, '')) ilike ('%' || search_term.value || '%')
            or lower(coalesce(community, '')) ilike ('%' || search_term.value || '%')
            or lower(coalesce(status, '')) ilike ('%' || search_term.value || '%')
          )
        ))
        and (${referralId}::bigint is null or file_rows.referral_id = ${referralId})
        and (${clientId}::text is null or external_client_id = ${clientId})
        and (${canonicalClientId}::text is null or canonical_client_id = ${canonicalClientId})
        and (${communities.length === 0} or file_rows.community = any(${communities}::text[]))
        and (${owners.length === 0} or case
          when lower(coalesce(nullif(trim(file_rows.owner_name), ''), 'unassigned')) in ('unassigned', 'unknown', 'pending')
            then 'Unassigned'
          else regexp_replace(trim(file_rows.owner_name), '[[:space:]]+', ' ', 'g')
        end = any(${owners}::text[]))
        and (${category}::text is null or file_rows.category = ${category})
        and (${identityStatus}::text is null or file_rows.identity_status = ${identityStatus})
        and (${sourceSystem}::text is null or file_rows.source_system = ${sourceSystem})
        and (${uploadedAfter}::date is null or uploaded_at >= ${uploadedAfter}::date)
        and (${uploadedBefore}::date is null or uploaded_at < (${uploadedBefore}::date + interval '1 day'))
        and (${assignedOwnerId}::text is null or owner_id = ${assignedOwnerId}
          or exists (
            select 1
            from jsonb_array_elements(coalesce(owners, '[]'::jsonb)) as workspace_owner(value)
            where lower(trim(workspace_owner.value->>'id')) = lower(${assignedOwnerId})
          )
          or (owner_id is null and lower(trim(coalesce(owner_name, ''))) = any(${assignedOwnerNames}::text[])))
    )
    select filtered_rows.*, (select count(*) from filtered_rows) as total_count
    from filtered_rows
    where (${cursor?.timestamp ?? null}::text::timestamptz is null or
      (uploaded_at, id) < (${cursor?.timestamp ?? null}::text::timestamptz, ${cursor?.key ?? null}::text))
    order by uploaded_at desc, id desc
    limit ${limit + 1}
  `;
  const revision = await getPostgresReferralRevision();
  const total = Number(rows[0]?.total_count ?? 0);
  const pageRows = rows.slice(0, limit);
  const last = pageRows.at(-1);
  return {
    files: pageRows.map(mapReferralFileRow),
    total,
    revision,
    next_cursor: rows.length > limit && last
      ? encodeKeysetCursor({ timestamp: last.cursor_time ?? isoTimestamp(last.uploaded_at), key: last.id })
      : undefined,
    generated_at: new Date().toISOString(),
  };
}

function normalizeReferralFileReferralId(value: number | undefined) {
  return Number.isInteger(value) && Number(value) > 0 ? Number(value) : null;
}

async function listPostgresReferralFilesByClient(clientId: string) {
  const files: ReferralFile[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 500; page += 1) {
    const result = await listPostgresReferralFiles({ clientId, limit: maxPageSize, cursor });
    files.push(...result.files);
    cursor = result.next_cursor;
    if (!cursor) return files;
  }
  throw new Error("The client document inventory exceeded its safe pagination limit.");
}

async function createPostgresReferral(
  input: ReferralCreateInput,
  actor: ReferralActor,
  mutationId?: string,
  options: ReferralCreateOptions = {},
): Promise<ReferralCreateResult> {
  const fingerprint = mutationRequestFingerprint("referral_create", "referral:new", actor, {
    input, newEpisodeSourceReferralId: options.newEpisodeSourceReferralId,
    confirmedDistinctReferralIds: options.confirmedDistinctReferralIds,
  }, options.replayRequest);
  const sql = getPipelineSql();
  return sql.begin(async (tx) => {
    if (mutationId) {
      await tx`select pg_advisory_xact_lock(hashtextextended(${`referral_create:${mutationId}`}, 0))`;
      const idempotent = await tx<{ entity_id: string; request_fingerprint: string | null }[]>`
        select entity_id, request_fingerprint from pipeline.idempotency_keys
        where scope = 'referral_create' and mutation_id = ${mutationId}
        limit 1
      `;
      if (idempotent[0]) {
        assertMutationReplayFingerprint(idempotent[0].request_fingerprint, fingerprint);
        const existing = await getReferralInTransaction(tx, Number(idempotent[0].entity_id));
        if (!existing || isDeletedReferral(existing)) throw new MutationReplayConflictError();
        if (existing) {
          return {
            referral: existing,
            revision: await getReferralRevisionInTransaction(tx),
            idempotentReplay: true,
          };
        }
      }
    }

    const clientId = normalizeClientId(input.clientId) || `pipeline-client-${randomUUID()}`;
    const { personId, creationReason } = await resolvePostgresCreationPerson(tx, clientId, input, options);
    const county = resolveWorkspaceCounty(input);
    const assigned = hasAssignedOwner(input);
    const assignedAt = assigned ? new Date() : null;
    const assignedDueAt = assignedAt ? new Date(assignmentDueAt(assignedAt.toISOString())) : null;
    const workflowStatus = assigned
      ? resolveReferralWorkflowStatus(input as Referral)
      : "intake_unassigned";
    const payload = {
      ...input,
      clientId,
      county,
      workflowStatus,
      ...(assignedAt ? { assignedAt: assignedAt.toISOString() } : {}),
      ...(assignedDueAt ? { assignmentDueAt: assignedDueAt.toISOString() } : {}),
      assignmentVersion: 1,
    };
    const rows = await tx<ReferralRow[]>`
      insert into pipeline.referrals (
        person_id, stage, workflow_status, community, county, owner_id, owner_name,
        assigned_at, assignment_due_at, assignment_version, priority, source, received_date,
        tags, summary, document_sha256, search_text, data,
        closed_at, created_by, created_by_name, updated_by, updated_by_name
      ) values (
        ${personId}::uuid, ${input.stage}, ${workflowStatus}, ${input.community}, ${county ?? null},
        ${input.ownerId || null}, ${input.owner || null}, ${assignedAt}, ${assignedDueAt}, 1,
        ${input.priority}, ${input.source}, ${dateToSql(input.date)}::date, ${input.tags ?? []},
        ${input.note || null}, ${input.documentHash ?? null}, ${referralSearchText(payload)}, ${tx.json(payload)},
        ${isClosedStage(input.stage) ? new Date() : null}, ${actor.id}, ${actor.name}, ${actor.id}, ${actor.name}
      )
      returning *, ${clientId}::text as external_client_id, ${input.name}::text as display_name
    `;
    const referral = mapReferralRow(rows[0]);
    if (referral.requirements?.length) {
      await syncPostgresWorkItems(tx, referral.id, personId, referral.requirements);
    }
    await writeReferralAudit(
      tx,
      referral.id,
      "referral_created",
      actor,
      [],
      null,
      referral,
      1,
      creationReason,
    );
    if (mutationId) {
      await tx`
        insert into pipeline.idempotency_keys (scope, mutation_id, entity_type, entity_id, request_fingerprint)
        values ('referral_create', ${mutationId}, 'referral', ${String(referral.id)}, ${fingerprint})
        on conflict (scope, mutation_id) do nothing
      `;
    }
    if (options.draftBinding) await tx`
      insert into pipeline.idempotency_keys (scope, mutation_id, entity_type, entity_id)
      values ('referral_draft', ${options.draftBinding}, 'referral', ${String(referral.id)})
    `;
    const revision = await bumpReferralRevision(tx);
    return { referral, revision, idempotentReplay: false, warnings: [creationReason].filter((reason) => typeof reason === "string") };
  });
}

async function patchPostgresReferral(
  id: number,
  patch: ReferralPatch,
  actor: ReferralActor,
  expectedVersion?: number,
  expectedSectionVersions?: Partial<ReferralSectionVersions>,
  metadata?: ReferralMutationMetadata,
  transaction?: TransactionSql,
): Promise<ReferralMutation | null> {
  const sql = getPipelineSql();
  const mutate = async (tx: TransactionSql): Promise<ReferralMutation | null> => {
    const idempotency = referralPatchIdempotency(metadata);
    const fingerprint = referralPatchFingerprint(id, patch, actor, expectedVersion, expectedSectionVersions, metadata);
    const replayPatch = async (): Promise<ReferralMutation | null | undefined> => {
      if (idempotency) {
        await tx`select pg_advisory_xact_lock(hashtextextended(${`${idempotency.scope}:${idempotency.mutationId}`}, 0))`;
        const replay = await tx<{ entity_id: string; request_fingerprint: string | null }[]>`
          select entity_id, request_fingerprint from pipeline.idempotency_keys
          where scope = ${idempotency.scope} and mutation_id = ${idempotency.mutationId}
        `;
        if (replay[0]) {
          assertMutationReplayFingerprint(replay[0].request_fingerprint, fingerprint);
          if (replay[0].entity_id !== String(id)) throw new MutationReplayConflictError();
          const referral = await getReferralInTransaction(tx, id, true);
          if (!referral) throw new MutationReplayConflictError();
          const revisions = await tx<{ revision: number | string }[]>`
            select revision from pipeline.store_revisions where store_name = 'referrals'
          `;
          return {
            ok: true,
            referral,
            revision: Number(revisions[0]?.revision ?? 0),
            idempotentReplay: true,
          };
        }
      }
      };
    const replay = await replayPatch();
    if (replay !== undefined) return replay;
    const current = await getReferralInTransaction(tx, id, true);
    if (!current) return null;
    assertMutableWorkspace(current, patch, metadata);
    const preparePatch = () => {
      const currentVersion = current.version ?? 1;
      const clientId = current.clientId ?? buildLocalClientId(current.id);
      const safePatch = sanitizePatch(patch);
      if (metadata?.historicalAdmissionConfirmed) safePatch.fieldSources = { ...current.fieldSources, admissionDate: historicalAdmissionSource, community: historicalAdmissionSource };
      const assignmentChanged = assignmentHasChanged(current, safePatch);
      const now = new Date().toISOString();
      const nextOwner = {
        owner: safePatch.owner ?? current.owner,
        ownerId: safePatch.ownerId === undefined ? current.ownerId : safePatch.ownerId,
      };
      const nextRequirements = assignmentChanged
        ? synchronizeRequirementAssignment(safePatch.requirements ?? current.requirements, nextOwner, now)
        : safePatch.requirements ?? current.requirements;
      const touchedSections = getReferralPatchSections(assignmentChanged
        ? { ...safePatch, requirements: nextRequirements ?? [] }
        : safePatch);
      const currentSectionVersions = normalizeReferralSectionVersions(current.sectionVersions);
      return { currentVersion, clientId, safePatch, assignmentChanged, now, nextOwner, nextRequirements, touchedSections, currentSectionVersions };
    };
    const { currentVersion, clientId, safePatch, assignmentChanged, now, nextOwner, nextRequirements, touchedSections, currentSectionVersions } = preparePatch();
    const validatePatch = async (): Promise<ReferralMutation | undefined> => {
      const sectionConflict = getSectionConflicts(
        currentSectionVersions,
        touchedSections,
        expectedSectionVersions,
      );
      if (sectionConflict.length > 0) {
        return { ok: false, conflict: true, referral: current, conflictingSections: sectionConflict };
      }
      if (!expectedSectionVersions && expectedVersion !== undefined && expectedVersion !== currentVersion) {
        return { ok: false, conflict: true, referral: current };
      }
      const validateTransition = async (): Promise<ReferralMutation | undefined> => {
        if (patch.stage && patch.stage !== current.stage && !metadata?.workflowTransitionValidated) {
          if (!isReferralStage(patch.stage)) {
            return { ok: false, blocked: true, blockers: [{ code: "stage_invalid", label: "Choose a valid workflow stage." }], referral: current };
          }
          const workflow = await getPostgresWorkflowContext(tx, id, current);
          workflow.decision = safePatch.admissionDecision ?? workflow.decision;
          workflow.requirements = safePatch.requirements ?? workflow.requirements;
          const blockers = getReferralTransitionBlockers({ ...current, ...safePatch }, patch.stage as ReferralStage, workflow);
          if (blockers.length > 0) return { ok: false, blocked: true, blockers, referral: current };
        }
      };
      return validateTransition();
    };
    const rejected = await validatePatch();
    if (rejected) return rejected;
    const assignmentTiming = () => {
      const nextAssigned = hasAssignedOwner(nextOwner);
      const nextAssignedAt = assignmentChanged
        ? nextAssigned ? now : undefined
        : current.assignedAt;
      const nextAssignmentDueAt = assignmentChanged
        ? nextAssigned ? safePatch.assignmentDueAt ?? assignmentDueAt(now) : undefined
        : safePatch.assignmentDueAt ?? current.assignmentDueAt;
      const nextAssignmentVersion = (current.assignmentVersion ?? 1) + (assignmentChanged ? 1 : 0);
      return { nextAssignedAt, nextAssignmentDueAt, nextAssignmentVersion };
    };
    const { nextAssignedAt, nextAssignmentDueAt, nextAssignmentVersion } = assignmentTiming();
    const statusCandidate = {
      ...current,
      ...safePatch,
      owner: nextOwner.owner,
      ownerId: nextOwner.ownerId,
      requirements: nextRequirements,
    } as Referral;
    const nextWorkflowStatus = metadata?.historicalAdmissionConfirmed ? current.workflowStatus : resolveReferralWorkflowStatusAfterReferralChange(
      current,
      statusCandidate,
      safePatch.workflowStatus,
    );
    const workflowStatusChanged = nextWorkflowStatus !== current.workflowStatus;
    const changedFields = referralAuditChangedFields(safePatch, assignmentChanged, workflowStatusChanged);
    const internallyTouchedSections = assignmentChanged || workflowStatusChanged
      ? [...new Set([...touchedSections, "workflow" as const])]
      : touchedSections;
    const nextSectionVersions = incrementReferralSections(currentSectionVersions, internallyTouchedSections);
    const next = normalizeReferral({
      ...current,
      ...safePatch,
      owner: nextOwner.owner,
      ownerId: nextOwner.ownerId,
      requirements: nextRequirements,
      workflowStatus: nextWorkflowStatus,
      assignedAt: nextAssignedAt,
      assignmentDueAt: nextAssignmentDueAt,
      assignmentVersion: nextAssignmentVersion,
      id: current.id,
      clientId,
      version: currentVersion + 1,
      sectionVersions: nextSectionVersions,
      updatedBy: actor,
      updatedAt: now,
    });
    const writeReferralRow = async () => {
      const persistedWorkflowStatus = next.workflowStatus ?? "intake_unassigned";
      return tx<ReferralRow[]>`
        update pipeline.referrals r
        set stage = ${next.stage},
            workflow_status = ${persistedWorkflowStatus},
            community = ${next.community},
            county = ${next.county ?? null},
            owner_id = ${next.ownerId || null},
            owner_name = ${next.owner || null},
            assigned_at = ${optionalSqlTimestamp(next.assignedAt)},
            assignment_due_at = ${optionalSqlTimestamp(next.assignmentDueAt)},
            assignment_version = ${next.assignmentVersion ?? 1},
            priority = ${next.priority},
            source = ${next.source},
            received_date = ${dateToSql(next.date)}::date,
            tags = ${next.tags ?? []},
            summary = ${next.note || null},
            document_sha256 = ${next.documentHash ?? null},
            search_text = ${referralSearchText(next)},
            data = ${tx.json(referralDataPayload(next))},
            section_versions = ${tx.json(nextSectionVersions)},
            closed_at = case when ${isClosedStage(next.stage) || next.workflowStatus === "closed"} then coalesce(r.closed_at, now()) else null end,
            version = r.version + 1,
            updated_by = ${actor.id},
            updated_by_name = ${actor.name},
            updated_at = now()
        from pipeline.people p
        where r.referral_id = ${id} and p.person_id = r.person_id and r.version = ${currentVersion}
        returning r.*, p.external_client_id, p.display_name
      `;
    };
    const rows = await writeReferralRow();
    if (!rows[0]) {
      const latest = await getReferralInTransaction(tx, id);
      return latest ? { ok: false, conflict: true, referral: latest } : null;
    }
    const finishPatch = async (): Promise<ReferralMutation> => {
      await tx`
        update pipeline.people
        set display_name = ${next.name}, date_of_birth = coalesce(${dateToSql(next.dob)}::date, date_of_birth), updated_at = now()
        where external_client_id = ${clientId}
      `;
      const referral = mapReferralRow({ ...rows[0], display_name: next.name });
      if (safePatch.requirements || assignmentChanged) {
        await syncPostgresWorkItems(tx, id, null, referral.requirements ?? []);
      }
      if (assignmentChanged) {
        await syncPostgresOpenAssessmentAssignments(tx, referral, actor);
      }
      const auditAction = referralAuditAction(metadata, current, referral, safePatch, assignmentChanged, nextOwner);
      await writeReferralAudit(
        tx,
        id,
        auditAction,
        actor,
        changedFields,
        current,
        referral,
        referral.version ?? currentVersion + 1,
        metadata?.auditReason,
      );
      if (idempotency) {
        await tx`
          insert into pipeline.idempotency_keys (scope, mutation_id, entity_type, entity_id, request_fingerprint)
          values (${idempotency.scope}, ${idempotency.mutationId}, 'referral', ${String(id)}, ${fingerprint})
          on conflict (scope, mutation_id) do nothing
        `;
      }
      const revision = await bumpReferralRevision(tx);
      return { ok: true, referral, revision };
    };
    return finishPatch();
  };
  return transaction ? mutate(transaction) : sql.begin(mutate);
}

function optionalSqlTimestamp(value: string | undefined) {
  return value ? new Date(value) : null;
}

function referralPatchIdempotency(metadata?: ReferralMutationMetadata) {
  const mutationId = metadata?.mutationId?.trim();
  if (!mutationId) return null;
  return {
    mutationId,
    scope: metadata?.mutationScope?.trim() || "referral_patch",
  };
}

function referralPatchIdempotencyKey(metadata?: ReferralMutationMetadata) {
  const identity = referralPatchIdempotency(metadata);
  return identity ? `${identity.scope}:${identity.mutationId}` : null;
}

function referralPatchFingerprint(id: number, patch: ReferralPatch, actor: ReferralActor,
  expectedVersion: number | undefined, expectedSectionVersions: Partial<ReferralSectionVersions> | undefined,
  metadata?: ReferralMutationMetadata) {
  return mutationRequestFingerprint(metadata?.mutationScope?.trim() || "referral_patch", String(id), actor,
    { patch, expectedVersion, expectedSectionVersions, historicalAdmissionConfirmed: metadata?.historicalAdmissionConfirmed,
      auditAction: metadata?.auditAction, auditReason: metadata?.auditReason }, metadata?.replayRequest);
}

async function listPostgresDeletedReferrals(options: DeletedReferralListOptions = {}): Promise<DeletedReferralListResult> {
  const sql = getPipelineSql();
  const queryTokens = normalizedSearchTokens(options.query ?? "");
  const assignedOwnerId = options.assignedOwnerId?.trim() || null;
  const assignedOwnerNames = options.assignedOwnerNames ?? [];
  const rows = await sql<ReferralRow[]>`
    select r.*, p.external_client_id, p.display_name, count(*) over() as total_count
    from pipeline.referrals r
    join pipeline.people p on p.person_id = r.person_id
    where r.deleted_at is not null
      and ((${queryTokens.length === 0}) or not exists (
        select 1 from unnest(${queryTokens}::text[]) as search_term(value)
        where r.search_text not ilike ('%' || search_term.value || '%')
      ))
      and (${assignedOwnerId}::text is null
        or r.owner_id = ${assignedOwnerId}
        or exists (
          select 1
          from jsonb_array_elements(coalesce(r.data->'owners', '[]'::jsonb)) as workspace_owner(value)
          where lower(trim(workspace_owner.value->>'id')) = lower(${assignedOwnerId})
        )
        or (r.owner_id is null and lower(trim(coalesce(r.owner_name, ''))) = any(${assignedOwnerNames}::text[])))
    order by r.deleted_at desc, r.referral_id desc
    limit ${maxPageSize}
  `;
  return {
    referrals: rows.map(mapReferralRow),
    total: Number(rows[0]?.total_count ?? 0),
    revision: await getPostgresReferralRevision(),
    generated_at: new Date().toISOString(),
  };
}

async function softDeletePostgresReferral(
  id: number,
  actor: ReferralActor,
  expectedVersion?: number,
  mutationId?: string,
  replayRequest?: MutationReplayRequest,
): Promise<ReferralMutation | null> {
  mutationId = mutationId?.trim();
  const fingerprint = mutationRequestFingerprint("referral_delete", String(id), actor, { expectedVersion }, replayRequest);
  const sql = getPipelineSql();
  return sql.begin(async (tx) => {
    const replay = await getPostgresLifecycleReplay(tx, "referral_delete", mutationId, id, fingerprint);
    if (replay) return replay;
    const currentRows = await tx<ReferralRow[]>`
      select r.*, p.external_client_id, p.display_name
      from pipeline.referrals r
      join pipeline.people p on p.person_id = r.person_id
      where r.referral_id = ${id} and r.deleted_at is null
      for update of r
    `;
    if (!currentRows[0]) return null;
    const current = mapReferralRow(currentRows[0]);
    assertMutableWorkspace(current);
    if (expectedVersion !== undefined && expectedVersion !== current.version) {
      return { ok: false, conflict: true, referral: current };
    }
    const rows = await tx<ReferralRow[]>`
      update pipeline.referrals r
      set deleted_at = now(),
          delete_after = now() + interval '30 days',
          deleted_by = ${actor.id},
          deleted_by_name = ${actor.name},
          version = r.version + 1,
          updated_by = ${actor.id},
          updated_by_name = ${actor.name},
          updated_at = now()
      from pipeline.people p
      where r.referral_id = ${id} and p.person_id = r.person_id and r.deleted_at is null
      returning r.*, p.external_client_id, p.display_name
    `;
    const referral = mapReferralRow(rows[0]);
    await writeReferralAudit(tx, id, "referral_moved_to_trash", actor, ["deletedAt", "deleteAfter"], current, referral, referral.version ?? 1);
    await savePostgresLifecycleMutation(tx, "referral_delete", mutationId, id, fingerprint);
    const revision = await bumpReferralRevision(tx);
    return { ok: true, referral, revision };
  });
}

async function restorePostgresReferral(
  id: number,
  actor: ReferralActor,
  expectedVersion?: number,
  mutationId?: string,
  replayRequest?: MutationReplayRequest,
): Promise<ReferralMutation | null> {
  mutationId = mutationId?.trim();
  const fingerprint = mutationRequestFingerprint("referral_restore", String(id), actor, { expectedVersion }, replayRequest);
  const sql = getPipelineSql();
  return sql.begin(async (tx) => {
    const replay = await getPostgresLifecycleReplay(tx, "referral_restore", mutationId, id, fingerprint);
    if (replay) return replay;
    const currentRows = await tx<ReferralRow[]>`
      select r.*, p.external_client_id, p.display_name
      from pipeline.referrals r
      join pipeline.people p on p.person_id = r.person_id
      where r.referral_id = ${id}
        and r.deleted_at is not null
        and r.delete_after > now()
      for update of r
    `;
    if (!currentRows[0]) return null;
    const current = mapReferralRow(currentRows[0]);
    if (expectedVersion !== undefined && expectedVersion !== current.version) {
      return { ok: false, conflict: true, referral: current };
    }
    const rows = await tx<ReferralRow[]>`
      update pipeline.referrals r
      set deleted_at = null,
          delete_after = null,
          deleted_by = null,
          deleted_by_name = null,
          version = r.version + 1,
          updated_by = ${actor.id},
          updated_by_name = ${actor.name},
          updated_at = now()
      from pipeline.people p
      where r.referral_id = ${id}
        and p.person_id = r.person_id
        and r.deleted_at is not null
        and r.delete_after > now()
      returning r.*, p.external_client_id, p.display_name
    `;
    const referral = mapReferralRow(rows[0]);
    await writeReferralAudit(tx, id, "referral_restored", actor, ["deletedAt", "deleteAfter"], current, referral, referral.version ?? 1);
    await savePostgresLifecycleMutation(tx, "referral_restore", mutationId, id, fingerprint);
    const revision = await bumpReferralRevision(tx);
    return { ok: true, referral, revision };
  });
}

async function getPostgresLifecycleReplay(
  tx: TransactionSql,
  scope: string,
  mutationId: string | undefined,
  referralId: number,
  fingerprint: string,
): Promise<ReferralMutation | null> {
  if (!mutationId) return null;
  await tx`select pg_advisory_xact_lock(hashtextextended(${`${scope}:${mutationId}`}, 0))`;
  const keys = await tx<{ entity_id: string; request_fingerprint: string | null }[]>`
    select entity_id, request_fingerprint from pipeline.idempotency_keys
    where scope = ${scope} and mutation_id = ${mutationId}
  `;
  if (!keys[0]) return null;
  assertMutationReplayFingerprint(keys[0].request_fingerprint, fingerprint);
  if (keys[0].entity_id !== String(referralId)) throw new MutationReplayConflictError();
  const rows = await tx<ReferralRow[]>`
    select r.*, p.external_client_id, p.display_name
    from pipeline.referrals r
    join pipeline.people p on p.person_id = r.person_id
    where r.referral_id = ${referralId}
  `;
  if (!rows[0]) throw new MutationReplayConflictError();
  const revisions = await tx<{ revision: number | string }[]>`
    select revision from pipeline.store_revisions where store_name = 'referrals'
  `;
  return {
    ok: true,
    referral: mapReferralRow(rows[0]),
    revision: Number(revisions[0]?.revision ?? 0),
    idempotentReplay: true,
  };
}

async function savePostgresLifecycleMutation(
  tx: TransactionSql,
  scope: string,
  mutationId: string | undefined,
  referralId: number,
  fingerprint: string,
) {
  if (!mutationId) return;
  await tx`
    insert into pipeline.idempotency_keys (scope, mutation_id, entity_type, entity_id, request_fingerprint)
    values (${scope}, ${mutationId}, 'referral', ${String(referralId)}, ${fingerprint})
    on conflict (scope, mutation_id) do nothing
  `;
}

async function getReferralInTransaction(tx: TransactionSql, id: number, forUpdate = false) {
  const rows = forUpdate
    ? await tx<ReferralRow[]>`
        select r.*, p.external_client_id, p.display_name
        from pipeline.referrals r join pipeline.people p on p.person_id = r.person_id
        where r.referral_id = ${id} and r.deleted_at is null for update of r
      `
    : await tx<ReferralRow[]>`
        select r.*, p.external_client_id, p.display_name
        from pipeline.referrals r join pipeline.people p on p.person_id = r.person_id
        where r.referral_id = ${id} and r.deleted_at is null limit 1
      `;
  return rows[0] ? mapReferralRow(rows[0]) : null;
}

async function writeReferralAudit(
  tx: TransactionSql,
  referralId: number,
  action: string,
  actor: ReferralActor,
  changedFields: string[],
  before: Referral | null,
  after: Referral,
  version: number,
  reason?: string,
) {
  const valueFields = [...new Set(["stage", ...changedFields])];
  await tx`
    insert into pipeline.audit_events (
      entity_type, entity_id, action, actor_id, actor_name,
      from_version, to_version, changed_fields, before_values, after_values, metadata
    ) values (
      'referral', ${String(referralId)}, ${action}, ${actor.id}, ${actor.name},
      ${version > 1 ? version - 1 : null}, ${version}, ${changedFields},
      ${before ? tx.json(referralAuditValues(before, valueFields)) : null},
      ${tx.json(referralAuditValues(after, valueFields))},
      ${tx.json(reason ? { reason } : {})}
    )
  `;
}

function referralAuditChangedFields(
  patch: ReferralPatch,
  assignmentChanged: boolean,
  workflowStatusChanged: boolean,
) {
  const fields = Object.keys(patch);
  if (assignmentChanged) fields.push("assignedAt", "assignmentDueAt", "assignmentVersion", "requirements");
  if (workflowStatusChanged) fields.push("workflowStatus");
  return [...new Set(fields)];
}

function referralAuditAction(
  metadata: ReferralMutationMetadata | undefined,
  current: Referral,
  next: Referral,
  patch: ReferralPatch,
  assignmentChanged: boolean,
  nextOwner: Pick<Referral, "owner" | "ownerId">,
) {
  if (metadata?.auditAction) return metadata.auditAction;
  if (assignmentChanged) {
    if (!hasAssignedOwner(nextOwner)) return "referral_unassigned";
    return hasAssignedOwner(current) ? "referral_reassigned" : "referral_assigned";
  }
  if (patch.ehrHandoff !== undefined) return "ehr_handoff_updated";
  return current.stage === next.stage ? "referral_updated" : "referral_stage_changed";
}

function appendLocalReferralAudit(
  referralId: number,
  action: string,
  actor: ReferralActor,
  changedFields: string[],
  before: Referral | null,
  after: Referral,
  version: number,
  reason?: string,
  createdAt = new Date().toISOString(),
) {
  const valueFields = [...new Set(["stage", ...changedFields])];
  state.auditEvents = [{
    audit_event_id: randomUUID(),
    referral_id: referralId,
    action,
    actor_id: actor.id || null,
    actor_name: actor.name,
    changed_fields: changedFields,
    before_values: before ? referralAuditValues(before, valueFields) : null,
    after_values: referralAuditValues(after, valueFields),
    metadata: JSON.parse(JSON.stringify(reason ? { reason } : {})) as JSONValue,
    from_version: version > 1 ? version - 1 : null,
    to_version: version,
    created_at: createdAt,
  }, ...state.auditEvents].slice(0, 100_000);
}

async function syncPostgresOpenAssessmentAssignments(
  tx: TransactionSql,
  referral: Referral,
  actor: ReferralActor,
) {
  const nextAssessor = hasAssignedOwner(referral)
    ? { id: referral.ownerId!, name: referral.owner }
    : null;
  const rows = await tx<{
    assessment_id: string;
    assessor_id: string | null;
    assessor_name: string | null;
    version: number | string;
  }[]>`
    select assessment_id, assessor_id, assessor_name, version
    from pipeline.assessments
    where referral_id = ${referral.id}
      and status <> 'complete'
      and signed_at is null
      and (
        assessor_id is distinct from ${nextAssessor?.id ?? null}
        or assessor_name is distinct from ${nextAssessor?.name ?? null}
      )
    order by created_at, assessment_id
    for update
  `;

  for (const row of rows) {
    const currentVersion = Number(row.version);
    const updated = await tx<{ assessment_id: string }[]>`
      update pipeline.assessments
      set assessor_id = ${nextAssessor?.id ?? null},
          assessor_name = ${nextAssessor?.name ?? null},
          data = coalesce(data, '{}'::jsonb) || jsonb_build_object('assessor', ${nextAssessor?.name ?? null}::text),
          section_versions = jsonb_set(
            coalesce(section_versions, '{}'::jsonb),
            '{identity}',
            to_jsonb(coalesce((section_versions->>'identity')::integer, 1) + 1),
            true
          ),
          version = version + 1,
          updated_by = ${actor.id},
          updated_by_name = ${actor.name},
          updated_at = now()
      where assessment_id = ${row.assessment_id} and version = ${currentVersion}
      returning assessment_id
    `;
    if (!updated[0]) throw new Error("An open assessment changed while its referral was reassigned.");
    await tx`
      insert into pipeline.audit_events (
        entity_type, entity_id, action, actor_id, actor_name,
        from_version, to_version, changed_fields, before_values, after_values
      ) values (
        'assessment', ${row.assessment_id}, 'assessment_assigned', ${actor.id}, ${actor.name},
        ${currentVersion}, ${currentVersion + 1}, ${["assessor"]},
        ${tx.json({ assessor_id: row.assessor_id, assessor_name: row.assessor_name })},
        ${tx.json({ assessor_id: nextAssessor?.id ?? null, assessor_name: nextAssessor?.name ?? null })}
      )
    `;
  }
}

type WorkflowRequirementRow = {
  work_item_id: string;
  type: AdmissionRequirement["type"];
  label: string;
  gate: AdmissionRequirement["requiredFor"];
  status: AdmissionRequirement["status"];
  owner_id: string | null;
  owner_name: string | null;
  due_at: Date | string | null;
  next_action: string;
  blocker: boolean;
  evidence_document_id: string | null;
  evidence_document_name: string | null;
  waiver_reason: string | null;
  field_key: string | null;
  requested_from: string | null;
  requested_at: Date | string | null;
  follow_up_at: Date | string | null;
  unavailable_reason: string | null;
  version: number;
  updated_at: Date | string;
};

type WorkflowDecisionRow = {
  decision_id: string;
  outcome: AdmissionDecision["outcome"];
  reason_code: string | null;
  reason_note: string | null;
  decided_by: string;
  decided_by_name: string;
  decided_at: Date | string;
  version: number;
};

async function getPostgresWorkflowContext(tx: TransactionSql, referralId: number, referral: Referral) {
  const [assessmentRows, requirementRows, decisionRows] = await Promise.all([
    tx<{ complete: boolean }[]>`
      select exists(
        select 1 from pipeline.assessments
        where referral_id = ${referralId} and status = 'complete'
      ) as complete
    `,
    tx<WorkflowRequirementRow[]>`
      select work_item_id, type, label, gate, status, owner_id, owner_name, due_at,
             next_action, blocker, evidence_document_id, evidence_document_name, waiver_reason,
             field_key, requested_from, requested_at, follow_up_at, unavailable_reason,
             version, updated_at
      from pipeline.work_items
      where referral_id = ${referralId}
      order by created_at, work_item_id
    `,
    tx<WorkflowDecisionRow[]>`
      select decision_id, outcome, reason_code, reason_note, decided_by,
             decided_by_name, decided_at, version
      from pipeline.admission_decisions
      where referral_id = ${referralId}
      limit 1
    `,
  ]);

  return {
    assessmentComplete: assessmentRows[0]?.complete || Boolean(referral.assessment?.completedAt),
    requirements: requirementRows.length > 0
      ? requirementRows.map(mapWorkflowRequirementRow)
      : referral.requirements ?? [],
    decision: decisionRows[0] ? mapWorkflowDecisionRow(decisionRows[0]) : referral.admissionDecision ?? null,
  };
}

function mapWorkflowRequirementRow(row: WorkflowRequirementRow): AdmissionRequirement {
  return {
    id: row.work_item_id,
    version: Number(row.version),
    type: row.type,
    label: row.label,
    status: row.status,
    requiredFor: row.gate,
    ownerId: row.owner_id ?? undefined,
    owner: row.owner_name ?? "",
    dueAt: row.due_at ? isoTimestamp(row.due_at) : "",
    nextStep: row.next_action,
    blocker: row.blocker,
    evidenceDocumentId: row.evidence_document_id ?? undefined,
    evidenceDocumentName: row.evidence_document_name ?? undefined,
    waiverReason: row.waiver_reason ?? undefined,
    fieldKey: row.field_key ?? undefined,
    requestedFrom: row.requested_from ?? undefined,
    requestedAt: row.requested_at ? isoTimestamp(row.requested_at) : undefined,
    followUpAt: row.follow_up_at ? isoTimestamp(row.follow_up_at) : undefined,
    unavailableReason: row.unavailable_reason ?? undefined,
    updatedAt: isoTimestamp(row.updated_at),
  };
}

function mapWorkflowDecisionRow(row: WorkflowDecisionRow): AdmissionDecision {
  return {
    decisionId: row.decision_id,
    outcome: row.outcome,
    reasonCode: row.reason_code ?? "",
    reasonNote: row.reason_note ?? "",
    decidedBy: row.decided_by,
    decidedByName: row.decided_by_name,
    decidedAt: isoTimestamp(row.decided_at),
    version: Number(row.version),
  };
}

async function syncPostgresWorkItems(
  tx: TransactionSql,
  referralId: number,
  knownPersonId: string | null,
  requirements: AdmissionRequirement[],
) {
  const personId = knownPersonId ?? (await tx<{ person_id: string }[]>`
    select person_id from pipeline.referrals where referral_id = ${referralId} limit 1
  `)[0]?.person_id;
  if (!personId) throw new Error("Referral person record is missing.");

  for (const requirement of requirements) {
    await tx`
      insert into pipeline.work_items (
        work_item_id, referral_id, person_id, type, label, gate, status,
        owner_id, owner_name, due_at, next_action, blocker, evidence_document_id, evidence_document_name,
        waiver_reason, field_key, requested_from, requested_at, follow_up_at, unavailable_reason,
        version, updated_at
      ) values (
        ${requirement.id}::uuid, ${referralId}, ${personId}::uuid, ${requirement.type},
        ${requirement.label}, ${requirement.requiredFor}, ${requirement.status},
        ${requirement.ownerId || null}, ${requirement.owner || null}, ${requirement.dueAt ? new Date(requirement.dueAt) : null},
        ${requirement.nextStep}, ${requirement.blocker}, ${requirement.evidenceDocumentId ?? null}::uuid,
        ${requirement.evidenceDocumentName ?? null},
        ${requirement.waiverReason ?? null}, ${requirement.fieldKey ?? null}, ${requirement.requestedFrom ?? null},
        ${requirement.requestedAt ? new Date(requirement.requestedAt) : null},
        ${requirement.followUpAt ? new Date(requirement.followUpAt) : null}, ${requirement.unavailableReason ?? null},
        ${requirement.version ?? 1}, ${new Date(requirement.updatedAt)}
      )
      on conflict (work_item_id) do update set
        type = excluded.type,
        label = excluded.label,
        gate = excluded.gate,
        status = excluded.status,
        owner_id = excluded.owner_id,
        owner_name = excluded.owner_name,
        due_at = excluded.due_at,
        next_action = excluded.next_action,
        blocker = excluded.blocker,
        evidence_document_id = excluded.evidence_document_id,
        evidence_document_name = excluded.evidence_document_name,
        waiver_reason = excluded.waiver_reason,
        field_key = excluded.field_key,
        requested_from = excluded.requested_from,
        requested_at = excluded.requested_at,
        follow_up_at = excluded.follow_up_at,
        unavailable_reason = excluded.unavailable_reason,
        version = greatest(pipeline.work_items.version, excluded.version),
        updated_at = excluded.updated_at
      where pipeline.work_items.referral_id = ${referralId}
    `;
  }

  const ids = requirements.map((requirement) => requirement.id);
  if (ids.length === 0) {
    await tx`delete from pipeline.work_items where referral_id = ${referralId}`;
  } else {
    await tx`
      delete from pipeline.work_items
      where referral_id = ${referralId}
        and not (work_item_id = any(${ids}::uuid[]))
    `;
  }
}

async function getPostgresReferralRevision() {
  const sql = getPipelineSql();
  const rows = await sql<{ revision: number | string }[]>`
    select revision from pipeline.store_revisions where store_name = 'referrals'
  `;
  return Number(rows[0]?.revision ?? 0);
}

async function getReferralRevisionInTransaction(tx: TransactionSql) {
  const rows = await tx<{ revision: number | string }[]>`
    select revision from pipeline.store_revisions where store_name = 'referrals'
  `;
  return Number(rows[0]?.revision ?? 0);
}

async function bumpReferralRevision(tx: TransactionSql) {
  const rows = await tx<{ revision: number | string }[]>`
    update pipeline.store_revisions
    set revision = revision + 1, updated_at = now()
    where store_name = 'referrals'
    returning revision
  `;
  return Number(rows[0]?.revision ?? 0);
}

function mapReferralRow(row: ReferralRow): Referral {
  const data = isPlainRecord(row.data) ? row.data as Partial<Referral> : {};
  return normalizeReferral({
    ...data,
    id: Number(row.referral_id),
    clientId: row.external_client_id ?? undefined,
    workspaceOrigin: row.workspace_origin ?? data.workspaceOrigin ?? "pipeline",
    workspaceStatus: row.workspace_status ?? data.workspaceStatus ?? "active",
    sourceWorkspaceId: row.source_workspace_id ?? data.sourceWorkspaceId ?? undefined,
    sourceWorkspaceName: row.source_workspace_name ?? data.sourceWorkspaceName ?? undefined,
    sourceProjectId: row.source_project_id ?? data.sourceProjectId ?? undefined,
    sourceProjectName: row.source_project_name ?? data.sourceProjectName ?? undefined,
    sourceMaterialCount: Number(row.source_material_count ?? data.sourceMaterialCount ?? 0),
    workspaceMonth: row.workspace_month ? isoTimestamp(row.workspace_month).slice(0, 7) : data.workspaceMonth ?? undefined,
    workspaceMonthBasis: row.workspace_month_basis ?? data.workspaceMonthBasis ?? undefined,
    version: Number(row.version),
    sectionVersions: normalizeReferralSectionVersions(row.section_versions ?? data.sectionVersions),
    updatedBy: {
      id: row.updated_by,
      name: row.updated_by_name,
    },
    name: storedReferralDisplayName(data, row.display_name),
    stage: row.stage,
    community: row.community,
    county: row.county ?? data.county ?? undefined,
    owner: row.owner_name ?? data.owner ?? "",
    ownerId: row.owner_id ?? data.ownerId ?? undefined,
    workflowStatus: row.workflow_status ?? data.workflowStatus,
    assignedAt: row.assigned_at ? isoTimestamp(row.assigned_at) : data.assignedAt,
    assignmentDueAt: row.assignment_due_at ? isoTimestamp(row.assignment_due_at) : data.assignmentDueAt,
    assignmentVersion: Number(row.assignment_version ?? data.assignmentVersion ?? 1),
    priority: row.priority,
    source: row.source,
    tags: row.tags ?? [],
    note: row.summary ?? data.note ?? "",
    documentHash: row.document_sha256 ?? undefined,
    createdAt: isoTimestamp(row.created_at),
    updatedAt: isoTimestamp(row.updated_at),
    ...(row.deleted_at ? { deletedAt: isoTimestamp(row.deleted_at) } : {}),
    ...(row.delete_after ? { deleteAfter: isoTimestamp(row.delete_after) } : {}),
    ...(row.deleted_by && row.deleted_by_name
      ? { deletedBy: { id: row.deleted_by, name: row.deleted_by_name } }
      : {}),
  } as Referral);
}

function mapReferralFileRow(row: ReferralFileRow): ReferralFile {
  return {
    id: row.id,
    name: row.name,
    category: row.category,
    referralId: row.referral_id === null ? null : Number(row.referral_id),
    clientId: row.external_client_id ?? undefined,
    canonicalClientId: row.canonical_client_id ?? undefined,
    referralName: normalizeClientName(row.referral_name, { community: row.community }) || row.referral_name.trim(),
    community: row.community ?? "",
    owner: row.owner_name ?? "Unassigned",
    uploadedAt: isoTimestamp(row.uploaded_at),
    ...(row.size_bytes === null ? {} : { sizeBytes: Number(row.size_bytes) }),
    status: row.status,
    ...(row.content_type ? { contentType: row.content_type } : {}),
    previewStatus: row.preview_status,
    sourceSystem: row.source_system ?? undefined,
    identityStatus: row.identity_status ?? undefined,
    ...(row.page_count === null ? {} : { pageCount: Number(row.page_count) }),
    ...(isDocumentContentAvailable(row.malware_scan_status) && /^[0-9a-f-]{36}$/i.test(row.id)
      ? {
          downloadUrl: toPipelinePath(`/api/files/${row.id}/download`),
          ...(row.preview_status === "ready" || isBrowserPreviewableContentType(row.content_type)
            ? { previewUrl: toPipelinePath(`/api/files/${row.id}/preview`) }
            : {}),
          ...(Number(row.page_count ?? 0) > 0
            ? { thumbnailUrl: toPipelinePath(`/api/files/${row.id}/preview?page=1&variant=thumbnail`) }
            : {}),
        }
      : {}),
  };
}

function isBrowserPreviewableContentType(contentType: string | null) {
  return contentType === "application/pdf" || contentType?.startsWith("image/") === true;
}

function referralSearchText(referral: Partial<Referral>) {
  return normalize([
    referral.name,
    referral.dob,
    referral.gender,
    referral.reportedAge,
    referral.community,
    referral.county,
    referral.source,
    referral.owner,
    referral.stage,
    referral.priority,
    referral.admissionDate,
    referral.responsiblePerson,
    referral.currentMedications,
    referral.phone,
    referral.email,
    referral.payer,
    referral.documentStatus,
    referral.packetStatus,
    referral.note,
    referral.interview,
    referral.assessment?.preAssessment.demographics,
    referral.assessment?.preAssessment.referralSource,
    referral.assessment?.assessment.carry,
    referral.assessment?.assessment.careNeeds,
    referral.assessment?.assessment.riskLevel,
    referral.assessment?.postAssessment.decision,
    referral.assessment?.postAssessment.reason,
    ...(referral.tags ?? []),
  ].filter(Boolean).join(" "));
}

function dateToSql(value: string | undefined) {
  return normalizeCalendarDate(value);
}

function isClosedStage(stage: Referral["stage"]) {
  return stage === "Accepted / Admitted" || stage === "Declined";
}

function isoTimestamp(value: Date | string) {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toISOString();
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function sanitizePatch(patch: ReferralPatch): ReferralPatch {
  const allowedKeys: ReadonlyArray<keyof ReferralPatch> = [
    "name",
    "date",
    "stage",
    "workflowStatus",
    "community",
    "county",
    "source",
    "priority",
    "tags",
    "documentName",
    "documentSizeBytes",
    "documentHash",
    "documentStatus",
    "owner",
    "ownerId",
    "owners",
    "note",
    "createdAt",
    "dob",
    "gender",
    "reportedAge",
    "ssn",
    "admissionDate",
    "plannedAdmissionDate",
    "actualAdmissionDate",
    "responsiblePerson",
    "currentMedications",
    "conserved",
    "fieldSources",
    "phone",
    "email",
    "referrerName",
    "payer",
    "packetId",
    "packetStatus",
    "packetFields",
    "packetReadiness",
    "packetCompleteness",
    "packetMessage",
    "manualIntakeAuthorization",
    "assessmentDocumentName",
    "assessmentDocumentSizeBytes",
    "assessmentMessage",
    "requirements",
    "assessmentRecommendation",
    "assessmentReview",
    "assessmentReviewHistory",
    "admissionDecision",
    "admissionDecisionHistory",
    "placementCancellation",
    "admissionFlow",
    "ehrHandoff",
  ];

  return Object.fromEntries(
    allowedKeys
      .filter((key) => key in patch)
      .map((key) => [key, patch[key]]),
  ) as ReferralPatch;
}

function getSectionConflicts(
  current: ReferralSectionVersions,
  touchedSections: ReferralSection[],
  expected?: Partial<ReferralSectionVersions>,
) {
  if (!expected) return [];
  return touchedSections.filter((section) => expected[section] !== current[section]);
}

function referralDataPayload(referral: Referral): JSONValue {
  const data: Record<string, unknown> = { ...referral };
  for (const key of [
    "id", "sectionVersions", "updatedAt", "updatedBy", "version",
    "workflowStatus", "assignedAt", "assignmentDueAt", "assignmentVersion",
    "workspaceMonth", "workspaceMonthBasis",
  ]) delete data[key];
  return JSON.parse(JSON.stringify(data)) as JSONValue;
}

function storedReferralDisplayName(data: Partial<Referral>, displayName: string) {
  return data.chartSource && data.name?.trim() ? data.name : displayName;
}

function confirmLocalReferralCreation(input: ReferralCreateInput, options: ReferralCreateOptions) {
  if (options.newEpisodeSourceReferralId !== undefined) {
    const source = requireEpisodeSource(input, state.referrals.find((referral) => referral.id === options.newEpisodeSourceReferralId));
    return chartEpisodeCreationReason(source.id);
  }
  const distinctIds = suspectedLocalDuplicateReferrals(input).map((referral) => referral.id);
  return distinctPersonConfirmationReason(distinctIds);
}

async function resolvePostgresCreationPerson(tx: TransactionSql, clientId: string, input: ReferralCreateInput, options: ReferralCreateOptions) {
  if (options.newEpisodeSourceReferralId !== undefined) {
    const source = requireEpisodeSource(input, await getReferralInTransaction(tx, options.newEpisodeSourceReferralId, true));
    const people = await tx<{ person_id: string }[]>`
      select person_id from pipeline.people where external_client_id = ${clientId} for share
    `;
    return { personId: people[0].person_id, creationReason: chartEpisodeCreationReason(source.id) };
  }
  const distinctIds = await findPostgresNameMatches(tx, input);
  const people = await tx<{ person_id: string }[]>`
    insert into pipeline.people (external_client_id, display_name, date_of_birth)
    values (${clientId}, ${input.name}, ${dateToSql(input.dob)}::date)
    on conflict (external_client_id) do update
      set display_name = excluded.display_name,
          date_of_birth = coalesce(pipeline.people.date_of_birth, excluded.date_of_birth),
          updated_at = now()
    returning person_id
  `;
  return { personId: people[0].person_id, creationReason: distinctPersonConfirmationReason(distinctIds) };
}

function chartEpisodeCreationReason(sourceId: number) {
  return `New intake from workspace #${sourceId}; carried chart fields require review.`;
}

function requireEpisodeSource(input: ReferralCreateInput, source: Referral | null | undefined) {
  if (!source || source.deletedAt || !source.clientId || input.clientId !== source.clientId) {
    throw new Error("The source workspace is unavailable or its client identity changed. Reopen the chart.");
  }
  return source;
}

function suspectedLocalDuplicateReferrals(input: ReferralCreateInput) {
  const identity = suspectedDuplicateIdentity(input);
  if (!identity) return [];
  return state.referrals.filter((referral) => (
    !referral.deletedAt && referral.name.trim().toLowerCase() === identity.name
    && resolveWorkspaceCounty(referral) === identity.county
  ));
}

function suspectedDuplicateIdentity(input: ReferralCreateInput) {
  const name = input.name.trim().replace(/\s+/g, " ").toLowerCase();
  const county = resolveWorkspaceCounty(input)?.trim();
  return name && county ? { name, county } : null;
}

async function findPostgresNameMatches(
  tx: TransactionSql,
  input: ReferralCreateInput,
) {
  const identity = suspectedDuplicateIdentity(input);
  if (!identity) return [];
  const duplicateRows = await tx<ReferralRow[]>`
    select r.*, p.external_client_id, p.display_name
    from pipeline.referrals r
    join pipeline.people p on p.person_id = r.person_id
    where r.deleted_at is null and lower(p.display_name) = ${identity.name}
      and r.county = ${identity.county}
    order by r.created_at desc, r.referral_id desc
    limit ${maximumSuspectedDuplicateCandidates + 1}
  `;
  return duplicateRows.map((row) => Number(row.referral_id));
}

function distinctPersonConfirmationReason(referralIds: number[]) {
  return referralIds.length > 0
    ? "A matching client name and county exists. This referral was saved separately; no client records were merged."
    : undefined;
}

function normalizeReferral(input: Referral): Referral {
  const workspaceMonth = resolveWorkspaceMonth(input);
  const normalized = {
    ...input,
    name: normalizeClientName(input.name, {
      gender: input.gender,
      community: input.community,
    }) || "Name not recorded",
    id: Number(input.id),
    clientId: normalizeClientId(input.clientId) || buildLocalClientId(Number(input.id)),
    workspaceOrigin: input.workspaceOrigin ?? "pipeline",
    workspaceStatus: input.workspaceStatus ?? "active",
    county: resolveWorkspaceCounty(input),
    tags: visibleWorkspaceTags(input.tags),
    note: presentWorkspaceNote(input.note ?? ""),
    sourceMaterialCount: Number.isSafeInteger(input.sourceMaterialCount) && Number(input.sourceMaterialCount) >= 0
      ? Number(input.sourceMaterialCount)
      : 0,
    workspaceMonth: workspaceMonth.month ?? undefined,
    workspaceMonthBasis: workspaceMonth.basis,
    version: Number.isInteger(input.version) && input.version && input.version > 0
      ? input.version
      : 1,
    sectionVersions: normalizeReferralSectionVersions(input.sectionVersions),
    ownerId: input.ownerId?.trim() || undefined,
    owners: normalizeReferralOwners(input.owners),
    assignedAt: input.assignedAt?.trim() || undefined,
    assignmentDueAt: input.assignmentDueAt?.trim() || undefined,
    assignmentVersion: Number.isInteger(input.assignmentVersion) && Number(input.assignmentVersion) > 0
      ? Number(input.assignmentVersion)
      : 1,
    gender: input.gender ?? "",
    reportedAge: input.reportedAge ?? "",
    ssn: input.ssn ?? "",
    ...normalizeReferralContactFields(input),
    admissionDate: input.admissionDate ?? "",
    responsiblePerson: input.responsiblePerson ?? "",
    currentMedications: input.currentMedications ?? "",
    interview: input.interview ?? "",
    conserved: input.conserved ?? "",
    fieldSources: input.fieldSources ?? {},
    requirements: input.requirements ?? [],
  } satisfies Referral;
  return {
    ...normalized,
    workflowStatus: input.workflowStatus ?? resolveReferralWorkflowStatus(normalized),
  };
}

function normalizeReferralContactFields(input: Referral): Pick<Referral, "phone" | "email" | "referrerName" | "payer"> {
  return { phone: input.phone ?? "", email: input.email ?? "", referrerName: input.referrerName ?? "", payer: input.payer ?? "" };
}

function hasAssignedOwner(value: Pick<Referral, "owner" | "ownerId">) {
  return Boolean(value.ownerId?.trim()) && !isUnassignedOwner(value.owner);
}

function synchronizeRequirementAssignment(
  requirements: AdmissionRequirement[] | undefined,
  assignment: Pick<Referral, "owner" | "ownerId">,
  updatedAt = new Date().toISOString(),
) {
  const owner = normalizeOwnerName(assignment.owner);
  const ownerId = assignment.ownerId?.trim() || undefined;
  return requirements?.map((requirement) => {
    if (requirement.owner === owner && requirement.ownerId === ownerId) return requirement;
    return {
      ...requirement,
      ownerId,
      owner,
      version: (requirement.version ?? 1) + 1,
      updatedAt,
    };
  });
}

function assignmentHasChanged(current: Referral, patch: ReferralPatch) {
  if (patch.owner === undefined && patch.ownerId === undefined) return false;
  return normalizeOwnerName(patch.owner ?? current.owner) !== normalizeOwnerName(current.owner)
    || (patch.ownerId?.trim() ?? current.ownerId?.trim() ?? "") !== (current.ownerId?.trim() ?? "");
}

function assignmentDueAt(from: string) {
  const due = new Date(from);
  due.setUTCDate(due.getUTCDate() + 2);
  return due.toISOString();
}

function normalizeClientId(value: string | undefined) {
  const normalized = value?.trim() ?? "";
  return normalized && /^[a-zA-Z0-9._:-]{1,128}$/.test(normalized) ? normalized : "";
}

function buildLocalClientId(referralId: number) {
  return `local-client-${String(referralId).padStart(6, "0")}`;
}

function isReferralRecord(value: unknown): value is Referral {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<Referral>;

  return (
    Number.isInteger(candidate.id) &&
    typeof candidate.name === "string" &&
    typeof candidate.stage === "string" &&
    typeof candidate.community === "string" &&
    typeof candidate.createdAt === "string"
  );
}

function isStoredReferralAuditEvent(value: unknown): value is StoredReferralAuditEvent {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const candidate = value as Partial<StoredReferralAuditEvent>;
  const requiredValuesAreValid = [
    typeof candidate.audit_event_id === "string",
    Number.isInteger(candidate.referral_id),
    typeof candidate.action === "string",
    typeof candidate.actor_name === "string",
    Number.isInteger(candidate.to_version),
    typeof candidate.created_at === "string",
  ].every(Boolean);
  return requiredValuesAreValid
    && Array.isArray(candidate.changed_fields)
    && candidate.changed_fields.every((field) => typeof field === "string");
}

function matchesReferralFilters(referral: Referral, options: ReferralListOptions, communities: string[], owners: string[]) {
  return matchesReferralPlacement(referral, options, communities, owners)
    && matchesReferralLabels(referral, options) && matchesReferralWork(referral, options);
}

function matchesReferralPlacement(referral: Referral, options: ReferralListOptions, communities: string[], owners: string[]) {
  if (!matchesReferralIdentity(referral, options)) return false;
  if (communities.length && !communities.includes(referral.community)) return false;
  if (options.county && resolveWorkspaceCounty(referral) !== options.county) return false;
  if (owners.length && !owners.includes(normalizeOwnerName(referral.owner))) return false;
  return true;
}

function matchesReferralIdentity(referral: Referral, options: ReferralListOptions) {
  if (!matchesWorkspaceStatus(referral, options.workspaceStatus)) return false;
  if (options.stage && referral.stage !== options.stage
    && !(options.includeAssumedAdmissions && options.stage === "Accepted / Admitted" && assumedAdmissionDate(referral))) return false;
  if (options.nameInitial && referral.name.trim().charAt(0).toUpperCase() !== options.nameInitial) return false;
  return true;
}

function matchesReferralLabels(referral: Referral, options: ReferralListOptions) {
  if (options.priority && referral.priority !== options.priority) return false;
  if (options.tag && !(referral.tags ?? []).includes(options.tag)) return false;
  if (options.month && !(options.includeCarryover
    ? workspaceDirectoryMonthKeys(referral).includes(options.month)
    : workspaceMonthKey(referral) === options.month)) return false;
  return true;
}

function matchesReferralWork(referral: Referral, options: ReferralListOptions) {
  if (options.pipelineAdmittedBetween && (
    referral.workspaceOrigin !== "pipeline" ||
    !referral.actualAdmissionDate ||
    referral.actualAdmissionDate < options.pipelineAdmittedBetween.from ||
    referral.actualAdmissionDate > options.pipelineAdmittedBetween.through
  )) return false;
  if (options.workflowStatus && referral.workflowStatus !== options.workflowStatus) return false;
  if (options.decisionOutcome && referral.admissionDecision?.outcome !== options.decisionOutcome) return false;
  if (options.activeOnly && (isClosedStage(referral.stage) || referral.workflowStatus === "closed" || assumedAdmissionDate(referral))) return false;
  if (options.closedOnly && !isClosedStage(referral.stage) && referral.workflowStatus !== "closed" && !assumedAdmissionDate(referral)) return false;
  if (options.placementCancelled && !referral.placementCancellation) return false;
  if (options.postOutcomeAssessment && !hasPostOutcomeAssessment(referral)) return false;
  if (options.queue && !matchesReferralQueue(referral, options.queue)) return false;
  if (!matchesAssignmentScope(referral, options)) return false;
  return true;
}

function selectedListFilterValues(single: string | undefined, multiple: string[] | undefined) {
  return multiple ?? (single ? [single] : []);
}

function hasPostOutcomeAssessment(referral: Referral) {
  const assessmentCreatedAt = referral.assessment?.requestedAt;
  const outcomeAt = referral.admissionDecision?.decidedAt;
  if (!assessmentCreatedAt || !outcomeAt) return false;
  return new Date(assessmentCreatedAt).getTime() > new Date(outcomeAt).getTime();
}

function isDeletedReferral(referral: Referral) {
  return Boolean(referral.deletedAt);
}

function matchesWorkspaceStatus(referral: Referral, requested: ReferralListOptions["workspaceStatus"]) {
  const workspaceStatus = requested ?? "active";
  return workspaceStatus === "all" || (referral.workspaceStatus ?? "active") === workspaceStatus;
}

function matchesAssignmentScope(
  referral: Referral,
  options: Pick<ReferralListOptions, "assignedOwnerId" | "assignedOwnerNames">,
) {
  const assignedOwnerId = options.assignedOwnerId?.trim();
  if (!assignedOwnerId) return true;
  if (normalizeReferralOwners(referral.owners).some((owner) => owner.id.trim().toLowerCase() === assignedOwnerId.toLowerCase())) return true;
  if (referral.ownerId?.trim()) return referral.ownerId.trim().toLowerCase() === assignedOwnerId.toLowerCase();
  return (options.assignedOwnerNames ?? []).includes(normalizeOwnerName(referral.owner).toLowerCase());
}

function matchesReferralQueue(referral: Referral, queue: ReferralQueueView) {
  if (queue === "unassigned") return isUnassignedOwner(referral.owner);
  if (queue === "packet_review") return ["intake_documents_needed", "profile_incomplete"].includes(referral.workflowStatus ?? "");
  if (queue === "assessment") return ["ready_to_schedule", "assessment_scheduled", "assessment_in_progress", "waiting_for_information", "assessment_ready_to_sign", "changes_requested"].includes(referral.workflowStatus ?? "");
  if (queue === "decision") return ["assessment_signed", "recommendation_submitted", "decision_pending"].includes(referral.workflowStatus ?? "");
  return true;
}

function buildReferralFacets(referrals: Referral[], includeCarryover = false): ReferralFacets {
  const monthCommunities = new Map<string, string[]>();
  for (const referral of referrals) {
    for (const month of includeCarryover ? workspaceDirectoryMonthKeys(referral) : [workspaceMonthKey(referral)]) {
      const communities = monthCommunities.get(month) ?? [];
      communities.push(referral.community);
      monthCommunities.set(month, communities);
    }
  }
  return {
    communities: countFacet(referrals
      .map((referral) => referral.community)
      .filter(isRecordedWorkspaceCommunity)),
    counties: countFacet(referrals.flatMap((referral) => resolveWorkspaceCounty(referral) ?? [])),
    stages: countFacet(referrals.map((referral) => referral.stage)),
    owners: countFacet(referrals.map((referral) => normalizeOwnerName(referral.owner))),
    priorities: countFacet(referrals.map((referral) => referral.priority)),
    tags: countFacet(referrals.flatMap((referral) => referral.tags ?? [])),
    months: [...monthCommunities].map(([value, communities]) => ({
      value,
      count: communities.length,
      communities: countFacet(communities.filter(isRecordedWorkspaceCommunity)),
    })).sort((left, right) => {
      if (left.value === "unknown") return 1;
      if (right.value === "unknown") return -1;
      return right.value.localeCompare(left.value);
    }),
  };
}

function countFacet(values: string[]): ReferralFacetValue[] {
  const counts = new Map<string, number>();
  for (const rawValue of values) {
    const value = rawValue.trim();
    if (value) counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return [...counts]
    .map(([value, count]) => ({ value, count }))
    .sort((left, right) => left.value.localeCompare(right.value));
}

function mapFacetRows(rows: FacetRow[]): ReferralFacetValue[] {
  return rows.map((row) => ({ value: row.value, count: Number(row.count) }));
}


function searchableReferralText(referral: Referral) {
  return normalize(
    [
      referral.name,
      referral.community,
      referral.county,
      referral.source,
      referral.owner,
      referral.stage,
      referral.priority,
      referral.documentStatus,
      referral.packetStatus,
      referral.note,
      referral.documentName,
      referral.sourceWorkspaceName,
      referral.sourceProjectName,
      ...(referral.tags ?? []),
    ]
      .filter(Boolean)
      .join(" "),
  );
}

function getReferralFiles(referral: Referral): ReferralFile[] {
  const files: ReferralFile[] = [];
  const initialDocumentRequirement = (referral.requirements ?? []).find((requirement) => (
    requirement.evidenceDocumentId
    && requirement.evidenceDocumentName?.trim() === referral.documentName.trim()
  ));

  if (referral.documentName.trim() && referral.documentStatus !== "Missing") {
    files.push({
      id: initialDocumentRequirement?.evidenceDocumentId ?? `referral-${referral.id}-packet`,
      name: referral.documentName,
      category: initialDocumentRequirement
        ? requirementFileCategory(initialDocumentRequirement.type)
        : "Referral packet",
      referralId: referral.id,
      clientId: referral.clientId,
      referralName: referral.name,
      community: referral.community,
      owner: referral.owner || "Unassigned",
      uploadedAt: referral.updatedAt ?? referral.createdAt,
      sizeBytes: referral.documentSizeBytes,
      status: referral.documentStatus,
      previewStatus: referral.documentHash ? "ready" : "unavailable",
      sourceSystem: "pipeline",
      identityStatus: "linked",
      ...(referral.documentHash
        ? { previewUrl: toPipelinePath(`/api/referrals/${referral.id}/packet`) }
        : {}),
    });
  }

  if (referral.assessmentDocumentName?.trim()) {
    files.push({
      id: `referral-${referral.id}-assessment`,
      name: referral.assessmentDocumentName,
      category: "Assessment",
      referralId: referral.id,
      clientId: referral.clientId,
      referralName: referral.name,
      community: referral.community,
      owner: referral.owner || "Unassigned",
      uploadedAt: referral.updatedAt ?? referral.createdAt,
      sizeBytes: referral.assessmentDocumentSizeBytes,
      status: "Uploaded",
      previewStatus: "unavailable",
      sourceSystem: "pipeline",
      identityStatus: "linked",
    });
  }

  const includedIds = new Set(files.map((file) => file.id));
  appendLocalAdditionalFiles(referral, files, includedIds);
  for (const requirement of referral.requirements ?? []) {
    if (!requirement.evidenceDocumentId || !requirement.evidenceDocumentName?.trim()) continue;
    if (includedIds.has(requirement.evidenceDocumentId)) continue;
    files.push({
      id: requirement.evidenceDocumentId,
      name: requirement.evidenceDocumentName,
      category: requirementFileCategory(requirement.type),
      referralId: referral.id,
      clientId: referral.clientId,
      referralName: referral.name,
      community: referral.community,
      owner: referral.owner || "Unassigned",
      uploadedAt: requirement.updatedAt || referral.updatedAt || referral.createdAt,
      status: requirement.status === "reviewed" ? "Reviewed" : "Uploaded",
      previewStatus: "unavailable",
      sourceSystem: "pipeline",
      identityStatus: "linked",
    });
    includedIds.add(requirement.evidenceDocumentId);
  }

  const recorded = state.uploadedDocuments.filter((document) => document.file.referralId === referral.id);
  const recordedIds = new Set(recorded.map((document) => document.file.id));
  return [
    ...files.filter((file) => !recordedIds.has(file.id) && !recorded.some((document) => (
      file.id.startsWith(`referral-${referral.id}-packet`) && file.name === document.file.name
    ))),
    ...recorded.filter((document) => !document.deletedAt).map((document) => ({
      ...document.file, referralName: referral.name, owner: referral.owner, community: referral.community,
    })),
  ];
}

function appendLocalAdditionalFiles(referral: Referral, files: ReferralFile[], includedIds: Set<string>) {
  for (const document of referral.additionalDocuments ?? []) {
    if (includedIds.has(document.id)) continue;
    includedIds.add(document.id);
    files.push({
      id: document.id,
      name: document.name,
      category: "Other",
      referralId: referral.id,
      clientId: referral.clientId,
      referralName: referral.name,
      community: referral.community,
      owner: referral.owner || "Unassigned",
      uploadedAt: document.uploadedAt,
      status: "Uploaded",
      previewStatus: "unavailable",
      sourceSystem: "pipeline",
      identityStatus: "linked",
    });
  }
}

function requirementFileCategory(type: AdmissionRequirement["type"]): ReferralFile["category"] {
  const categories: Partial<Record<AdmissionRequirement["type"], ReferralFile["category"]>> = {
    medication_list: "Medication list",
    tb_test: "TB test",
    signed_admission_agreement: "Admission agreement",
    conservatorship_document: "Conservatorship",
    lic_602: "LIC 602",
    lic_601_603: "LIC 601/603",
    provider_form: "Provider form",
    face_sheet: "Face sheet",
    payer_verification: "Payer verification",
    responsible_party: "Responsible party",
    no_admission_reason: "Other",
  };
  return categories[type] ?? "Other";
}

function searchableFileText(file: ReferralFile) {
  return normalize(
    [file.name, file.category, file.referralName, file.community, file.owner, file.status]
      .filter(Boolean)
      .join(" "),
  );
}

function compareFiles(left: ReferralFile, right: ReferralFile) {
  return right.uploadedAt.localeCompare(left.uploadedAt) || right.id.localeCompare(left.id);
}

function compareReferrals(left: Referral, right: Referral, sort: ReferralSort = "updated_desc") {
  const direction = sort === "updated_desc" || sort === "created_desc" || sort === "received_desc" ? -1 : 1;
  const valueOrder = referralSortValue(left, sort).localeCompare(referralSortValue(right, sort));
  return valueOrder * direction || (left.id - right.id) * direction;
}

function isReferralAfterCursor(
  referral: Referral,
  sort: ReferralSort,
  cursor: ReturnType<typeof decodeReferralSortCursor>,
) {
  if (!cursor) return true;
  const value = referralSortValue(referral, sort);
  const key = paddedNumericKey(referral.id);
  const comparison = value.localeCompare(cursor.value) || key.localeCompare(cursor.key);
  return sort === "updated_desc" || sort === "created_desc" || sort === "received_desc" ? comparison < 0 : comparison > 0;
}

function referralSortValue(referral: Referral, sort: ReferralSort) {
  if (sort === "received_desc") return referralReceivedDate(referral);
  if (sort === "updated_desc") return referral.updatedAt ?? referral.createdAt;
  if (sort === "created_desc" || sort === "created_asc") return referral.createdAt;
  if (sort === "owner_asc") return normalizeOwnerName(referral.owner).toLowerCase();
  if (sort === "community_asc") return referral.community.trim().toLowerCase();
  return referral.name.trim().toLowerCase();
}

function postgresReferralSortValue(row: ReferralRow, sort: ReferralSort) {
  if (["received_desc", "updated_desc", "created_desc", "created_asc"].includes(sort)) return postgresReferralDateSortValue(row, sort);
  if (sort === "owner_asc") return row.sort_owner ?? "unassigned";
  if (sort === "community_asc") return row.sort_community ?? "";
  return row.sort_client ?? "";
}

function postgresReferralDateSortValue(row: ReferralRow, sort: ReferralSort) {
  if (sort === "received_desc") return row.cursor_received_date ?? isoTimestamp(row.received_date ?? row.created_at).slice(0, 10);
  if (sort === "updated_desc") return row.cursor_time ?? isoTimestamp(row.updated_at);
  return row.cursor_created_time ?? isoTimestamp(row.created_at);
}

function normalize(value: string) {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ");
}

function normalizedSearchTokens(value: string) {
  return normalize(value).split(" ").filter(Boolean).slice(0, 12);
}

function matchesSearchTokens(haystack: string, tokens: string[]) {
  return tokens.every((token) => haystack.includes(token));
}

function paddedNumericKey(value: number) {
  return String(value).padStart(20, "0");
}

function clampPageSize(value: number | undefined) {
  if (!Number.isFinite(value)) return 100;
  return Math.min(maxPageSize, Math.max(1, Math.floor(value as number)));
}

function isMissingFile(error: unknown) {
  return Boolean(
    error &&
      typeof error === "object" &&
      "code" in error &&
      (error as { code?: string }).code === "ENOENT",
  );
}
