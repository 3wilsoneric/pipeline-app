import "server-only";

import { withLocalMutation, localStoreGeneration, onLocalMutationRollback, stageLocalStoreWrite } from "@/lib/persistence/local-mutation";

import { assertMutationReplayFingerprint, resolveMutationReplay, mutationRequestFingerprint, MutationReplayConflictError, type MutationReplayRequest } from "@/lib/persistence/mutation-replay";

import { priorAnswerProvenance } from "@/lib/assessment/assessment-prior-answers";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";

import type { TransactionSql } from "postgres";

import { getPipelineDatabaseReadiness, getPipelineSql } from "@/lib/database/pipeline-database";
import { normalizeClientName } from "@/lib/pipeline/client-identity-presentation.mjs";
import { completionMemoAddendumReason } from "@/lib/pipeline/completion-memo-fields";
import { assessmentFieldOwner } from "./assessment-field-ownership";
import type { Referral } from "@/lib/pipeline/referral-types";
import {
  resolveDurableStoreMode,
  selectStoreAdapter,
  type StoreAdapters,
} from "@/lib/persistence/store-adapter";
import {
  decodeKeysetCursor,
  encodeKeysetCursor,
  isAfterDescendingCursor,
} from "@/lib/pipeline/keyset-cursor";
import {
  assessmentToolFieldDefinitions,
  assignAssessmentToolValue,
  createEmptyAssessmentToolData,
  mapExtractedAssessmentFields,
  pickAssessmentToolData,
  validateAssessmentToolData,
  type AssessmentExtractionContext,
  type AssessmentExtractionField,
  type AssessmentFieldProvenance,
  type AssessmentToolData,
  type AssessmentToolFieldKey,
  type UnmappedAssessmentField,
} from "./assessment-tool-schema";
import {
  getAssessmentCompletionBlockers,
  getPendingAssessmentFields,
  getReferralWorkflowStatusAfterAssessment,
} from "./assessment-lifecycle-validation";
import {
  preserveCanonicalClientId,
  isAssessmentFinalized,
  type AssessmentCompletionReport,
  type AssessmentActor,
  type AssessmentAuditAction,
  type AssessmentAuditEvent,
  type AssessmentAddendum,
  type AssessmentCreateInput,
  type AssessmentListResponse,
  type AssessmentPatchInput,
  type AssessmentScheduleUpdate,
  type PipelineAssessmentRecord,
} from "./assessment-records";
import {
  assessmentSectionForField,
  defaultAssessmentSectionVersions,
  normalizeAssessmentSectionVersions,
  incrementAssessmentSectionVersions,
} from "./assessment-sections";
import type { AssessmentToolSection } from "./assessment-tool-schema";
import { assertPersonaDemoIsolation } from "@/shared/persona-demo-config.mjs";

type AssessmentStoreState = {
  initialized: boolean;
  loadPromise?: Promise<void>;
  revision: number;
  assessments: PipelineAssessmentRecord[];
  createMutations: Map<string, string>;
  importMutations: Map<string, string>;
  patchMutations: Map<string, string>;
  requestFingerprints: Map<string, string>;
  loadedGeneration: number;
};

type AssessmentStoreFile = {
  version: 1;
  revision: number;
  assessments: PipelineAssessmentRecord[];
  create_mutations?: Record<string, string>;
  import_mutations?: Record<string, string>;
  patch_mutations?: Record<string, string>;
  request_fingerprints?: Record<string, string>;
};

export type AssessmentPatchOptions = {
  replayRequest?: MutationReplayRequest;
  expectedVersion?: number;
  expectedReferralName?: string;
  section?: AssessmentToolSection;
  expectedSectionVersion?: number;
  mutationId?: string;
  allowScheduleConflict?: boolean;
};

export type AssessmentScheduleConflict = {
  assessment_id: string;
  referral_id: number;
  starts_at: string;
  duration_minutes: number;
};

export class AssessmentScheduleConflictError extends Error {
  constructor(public readonly conflicts: AssessmentScheduleConflict[]) {
    super("This assessor already has an assessment during that time.");
    this.name = "AssessmentScheduleConflictError";
  }
}

export type AssessmentListOptions = {
  referralId?: number;
  canonicalClientId?: string;
  residentNumber?: string;
  residentKey?: string;
  limit?: number;
  cursor?: string;
  dateField?: "created_at" | "completed_at" | "scheduled_start_at";
  from?: string;
  through?: string;
};

export type AssessmentStoreReadiness = {
  mode: "local_file" | "postgres";
  ready: boolean;
  multi_instance_safe: boolean;
  message?: string;
};

export type AssessmentMutation =
  | { ok: true; assessment: PipelineAssessmentRecord; revision: number; referral?: Referral; warnings?: ReturnType<typeof getAssessmentCompletionBlockers> }
  | { ok: false; conflict: true; assessment: PipelineAssessmentRecord; referralNameConflict?: boolean }
  | {
      ok: false;
      blocked: true;
      assessment: PipelineAssessmentRecord;
      blockers: { code: string; label: string; fields?: AssessmentToolFieldKey[] }[];
    };

export type AssessmentAddendumMutation =
  | { ok: true; assessment: PipelineAssessmentRecord; addendum: AssessmentAddendum; revision: number }
  | { ok: false; conflict: true; assessment: PipelineAssessmentRecord }
  | { ok: false; blocked: true; assessment: PipelineAssessmentRecord; blockers: { code: string; label: string }[] };

export type AssessmentImportInput = {
  replayRequest?: MutationReplayRequest;
  referralId: number;
  /** Server-resolved from the referral's authoritative assignment. */
  assignedAssessor?: AssessmentActor | null;
  canonicalClientId?: string | null;
  residentKey?: string | null;
  assessmentId?: string;
  expectedVersion?: number;
  fields: AssessmentExtractionField[];
  context: AssessmentExtractionContext;
  defaults: Partial<AssessmentToolData>;
  actor: AssessmentActor;
  mutationId?: string;
};

export interface AssessmentStore {
  list(options?: AssessmentListOptions): Promise<AssessmentListResponse>;
  get(assessmentId: string): Promise<PipelineAssessmentRecord | null>;
  create(input: AssessmentCreateInput, actor: AssessmentActor, mutationId?: string): Promise<AssessmentMutation>;
  patch(assessmentId: string, patch: AssessmentPatchInput, actor: AssessmentActor, options?: AssessmentPatchOptions): Promise<AssessmentMutation | null>;
  importExtraction(input: AssessmentImportInput): Promise<AssessmentMutation | null>;
  addAddendum(
    assessmentId: string,
    note: string,
    reasonCode: string,
    actor: AssessmentActor,
    expectedVersion: number,
    mutationId?: string,
    replayRequest?: MutationReplayRequest,
  ): Promise<AssessmentAddendumMutation | null>;
}

const globalForAssessmentStore = globalThis as typeof globalThis & {
  __pipelineAssessmentStore?: AssessmentStoreState;
};

const state = globalForAssessmentStore.__pipelineAssessmentStore ??
  (globalForAssessmentStore.__pipelineAssessmentStore = {
    initialized: false,
    revision: 0,
    assessments: [],
    createMutations: new Map<string, string>(),
    importMutations: new Map<string, string>(),
    patchMutations: new Map<string, string>(),
    requestFingerprints: new Map<string, string>(),
    loadedGeneration: 0,
  });

state.createMutations ??= new Map<string, string>();
state.importMutations ??= new Map<string, string>();
state.patchMutations ??= new Map<string, string>();
state.requestFingerprints ??= new Map<string, string>();
state.loadedGeneration ??= 0;

const maxAssessmentRows = 100_000;

export async function resetPersonaDemoAssessments() {
  if (process.env.PIPELINE_PERSONA_DEMO !== "true") throw new Error("Assessment reset is available only in the persona demo.");
  assertPersonaDemoIsolation();
  if (getAssessmentStoreReadiness().mode !== "local_file") throw new Error("Persona demo assessments must use local storage.");
  await withMutation(async () => {
    await ensureLoaded();
    state.assessments = [];
    state.createMutations.clear();
    state.importMutations.clear();
    state.patchMutations.clear();
    state.requestFingerprints.clear();
    state.revision += 1;
    await persist();
  });
}
const maxPageSize = 200;
const maxAuditEventsPerAssessment = 500;
const knownAssessmentFieldKeys = new Set(
  assessmentToolFieldDefinitions.map((definition) => definition.key),
);

export function getAssessmentStoreReadiness(): AssessmentStoreReadiness {
  const mode = resolveDurableStoreMode({
    configuredModes: [
      process.env.PIPELINE_ASSESSMENT_STORE_MODE,
      process.env.PIPELINE_REFERRAL_STORE_MODE,
    ],
    databaseMode: process.env.PIPELINE_DATABASE_MODE,
  });
  if (mode === "postgres") {
    const database = getPipelineDatabaseReadiness();
    return {
      mode: "postgres",
      ready: database.ready,
      multi_instance_safe: database.ready,
      message: database.message ?? "PostgreSQL assessment storage is ready.",
    };
  }

  const allowLocalForTests = process.env.PIPELINE_ALLOW_LOCAL_REFERRAL_STORE === "true";
  if (process.env.NODE_ENV === "production" && !allowLocalForTests) {
    return {
      mode: "local_file",
      ready: false,
      multi_instance_safe: false,
      message: "Production requires PIPELINE_ASSESSMENT_STORE_MODE=postgres.",
    };
  }

  return {
    mode: "local_file",
    ready: true,
    multi_instance_safe: false,
    message: "Local assessment storage is suitable for one app instance and development only.",
  };
}

export function requireAssessmentStore() {
  const readiness = getAssessmentStoreReadiness();
  if (readiness.ready) return { ok: true as const, readiness };
  return {
    ok: false as const,
    readiness,
    response: Response.json({ error: readiness.message, readiness }, { status: 503 }),
  };
}

const localAssessmentStore: AssessmentStore = {
  list: (...args) => withLocalMutation(() => listLocalAssessments(...args)),
  get: (...args) => withLocalMutation(() => getLocalAssessment(...args)),
  create: createLocalAssessment,
  patch: patchLocalAssessment,
  importExtraction: importLocalAssessmentExtraction,
  addAddendum: addLocalAssessmentAddendum,
};

const postgresAssessmentStore: AssessmentStore = {
  list: listPostgresAssessments,
  get: getPostgresAssessment,
  create: createPostgresAssessment,
  patch: patchPostgresAssessment,
  importExtraction: importPostgresAssessmentExtraction,
  addAddendum: addPostgresAssessmentAddendum,
};

const assessmentStoreAdapters: StoreAdapters<AssessmentStore> = {
  local_file: localAssessmentStore,
  postgres: postgresAssessmentStore,
};

function getAssessmentStore() {
  return selectStoreAdapter(getAssessmentStoreReadiness().mode, assessmentStoreAdapters);
}

export async function listAssessments(options: AssessmentListOptions = {}) {
  if (options.dateField !== undefined && !["created_at", "completed_at", "scheduled_start_at"].includes(options.dateField) ||
      (options.from !== undefined || options.through !== undefined) && !options.dateField ||
      [options.from, options.through].some(value => value !== undefined && (!/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value) || !Number.isFinite(Date.parse(value)))) ||
      options.from && options.through && Date.parse(options.from) > Date.parse(options.through)) {
    throw new Error("Choose an assessment date field and an ordered ISO timestamp range.");
  }
  return getAssessmentStore().list(options);
}

/** Source readers bracket multi-query reads with the owning store revision. */
export async function getAssessmentStoreRevision() {
  if (getAssessmentStoreReadiness().mode === "postgres") return getPostgresAssessmentRevision();
  getAssessmentStore(); // Preserve the configured adapter's availability check.
  await ensureLoaded();
  return state.revision;
}

/** Serialize only the final send against saves, so the emailed version is exact.
 * A failed send changes nothing. No editor is locked merely by signing.
 */
export async function deliverAssessmentPacket<T extends { acceptedAt: string }>(
  assessmentId: string,
  expectedVersion: number,
  send: () => Promise<T>,
): Promise<T> {
  function assertCurrent(current: PipelineAssessmentRecord | null): asserts current is PipelineAssessmentRecord {
    if (!current?.signed_at || current.version !== expectedVersion) {
      throw new Error("The assessment changed. Refresh Meet the Client before sending.");
    }
  }
  if (getAssessmentStoreReadiness().mode === "postgres") {
    const sql = getPipelineSql();
    return sql.begin(async (tx) => {
      const current = await getAssessmentInTransaction(tx, assessmentId, true);
      assertCurrent(current);
      const result = await send();
      await tx`
        update pipeline.assessments
        set meet_client_sent_at = ${result.acceptedAt}::timestamptz,
            meet_client_sent_version = ${expectedVersion},
            version = version + 1, updated_at = now()
        where assessment_id = ${assessmentId}
      `;
      await bumpAssessmentRevision(tx);
      return result;
    }) as Promise<T>;
  }
  return withMutation(async () => {
    const current = state.assessments.find((item) => item.assessment_id === assessmentId) ?? null;
    assertCurrent(current);
    const result = await send();
    state.assessments = state.assessments.map((item) => item.assessment_id !== assessmentId ? item : {
      ...current,
      meet_client_sent_at: result.acceptedAt,
      meet_client_sent_version: expectedVersion,
      version: current.version + 1,
      updated_at: result.acceptedAt,
    });
    state.revision += 1;
    await persist();
    return result;
  });
}

export async function getAssessment(assessmentId: string) {
  return getAssessmentStore().get(assessmentId);
}

export async function createAssessment(input: AssessmentCreateInput, actor: AssessmentActor, mutationId?: string) {
  return getAssessmentStore().create(input, actor, mutationId);
}

export async function createAssessmentRevision(
  assessmentId: string,
  actor: AssessmentActor,
  mutationId?: string,
): Promise<AssessmentMutation | null> {
  return getAssessmentStoreReadiness().mode === "postgres"
    ? createPostgresAssessmentRevision(assessmentId, actor, mutationId)
    : createLocalAssessmentRevision(assessmentId, actor, mutationId);
}

export async function discardUncommittedAssessmentRevision(
  assessmentId: string,
  sourceAssessmentId: string,
  mutationId: string,
): Promise<boolean> {
  if (getAssessmentStoreReadiness().mode !== "local_file") return false;
  return withMutation(async () => {
    const mutationKey = `revision:${mutationId}`;
    if (state.createMutations.get(mutationKey) !== assessmentId) return false;
    const index = state.assessments.findIndex((assessment) => assessment.assessment_id === assessmentId);
    if (index < 0) return false;
    const assessment = state.assessments[index];
    if (
      assessment.supersedes_assessment_id !== sourceAssessmentId
      || assessment.status !== "draft"
      || assessment.version !== 1
      || assessment.signed_at
      || assessment.audit_events.length !== 1
      || assessment.audit_events[0]?.action !== "assessment_revision_created"
    ) {
      return false;
    }
    state.assessments.splice(index, 1);
    state.createMutations.delete(mutationKey);
    state.requestFingerprints.delete(`assessment_revision:${mutationId}`);
    state.revision += 1;
    await persist();
    return true;
  });
}

export async function patchAssessment(
  assessmentId: string,
  patch: AssessmentPatchInput,
  actor: AssessmentActor,
  options?: AssessmentPatchOptions,
) {
  return getAssessmentStore().patch(assessmentId, patch, actor, options);
}

export async function importAssessmentExtraction(input: AssessmentImportInput) {
  return getAssessmentStore().importExtraction(input);
}

export async function addAssessmentAddendum(
  assessmentId: string,
  note: string,
  reasonCode: string,
  actor: AssessmentActor,
  expectedVersion: number,
  mutationId?: string,
  replayRequest?: MutationReplayRequest,
) {
  return getAssessmentStore().addAddendum(assessmentId, note, reasonCode, actor, expectedVersion, mutationId, replayRequest);
}

export async function getAssessmentCompletionReport(month: string): Promise<AssessmentCompletionReport> {
  const range = assessmentMonthRange(month);
  return getAssessmentStoreReadiness().mode === "postgres"
    ? getPostgresAssessmentCompletionReport(month, range)
    : withLocalMutation(() => getLocalAssessmentCompletionReport(month, range));
}

function storePath() {
  return process.env.PIPELINE_ASSESSMENT_STORE_PATH?.trim() || ".data/assessments.json";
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
      const parsed = JSON.parse(raw) as Partial<AssessmentStoreFile>;
      if (parsed.version !== 1 || !Array.isArray(parsed.assessments)
        || parsed.assessments.length > maxAssessmentRows || !parsed.assessments.every(isAssessmentRecord)) {
        throw new Error("The assessment store is invalid. Restore the saved file before continuing.");
      }
      state.assessments = parsed.assessments.map(normalizeAssessmentRecord);
      state.revision = Number.isInteger(parsed.revision) ? Number(parsed.revision) : 0;
      state.createMutations = safeMutationMap(parsed.create_mutations);
      state.importMutations = safeMutationMap(parsed.import_mutations);
      state.patchMutations = safeMutationMap(parsed.patch_mutations);
      state.requestFingerprints = safeMutationMap(parsed.request_fingerprints);
    } catch (error) {
      if (!isMissingFile(error)) {
        console.warn(JSON.stringify({
          service: "pipeline-app",
          event: "assessment_store_load_failed",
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

async function persist() {
  const snapshot: AssessmentStoreFile = {
    version: 1,
    revision: state.revision,
    assessments: state.assessments,
    create_mutations: Object.fromEntries(state.createMutations),
    import_mutations: Object.fromEntries(state.importMutations),
    patch_mutations: Object.fromEntries(state.patchMutations),
    request_fingerprints: Object.fromEntries(state.requestFingerprints),
  };
  stageLocalStoreWrite("assessments", storePath(), JSON.stringify(snapshot));
}

async function withMutation<T>(work: () => Promise<T>): Promise<T> {
  return withLocalMutation(async () => {
    await ensureLoaded();
    const snapshot = {
      revision: state.revision, assessments: structuredClone(state.assessments),
      createMutations: new Map(state.createMutations), importMutations: new Map(state.importMutations),
      patchMutations: new Map(state.patchMutations), requestFingerprints: new Map(state.requestFingerprints),
    };
    onLocalMutationRollback(() => { Object.assign(state, snapshot); });
    return work();
  });
}

async function listLocalAssessments(options: AssessmentListOptions = {}): Promise<AssessmentListResponse> {
  await ensureLoaded();
  const residentNumber = normalize(options.residentNumber ?? "");
  const residentKey = options.residentKey?.trim() ?? "";
  const canonicalClientId = options.canonicalClientId?.trim() ?? "";
  const matching = state.assessments
    .filter((assessment) => options.referralId === undefined || assessment.referral_id === options.referralId)
    .filter((assessment) => !canonicalClientId || assessment.canonical_client_id === canonicalClientId)
    .filter((assessment) => !residentNumber || normalize(assessment.resident_number ?? "") === residentNumber)
    .filter((assessment) => !residentKey || assessment.resident_key === residentKey)
    .filter((assessment) => {
      if (!options.from && !options.through) return true;
      const value = assessment[options.dateField!];
      const when = value ? Date.parse(value) : NaN;
      return Number.isFinite(when) && (!options.from || when >= Date.parse(options.from)) && (!options.through || when <= Date.parse(options.through));
    })
    .sort(compareAssessments);
  const cursor = decodeKeysetCursor(options.cursor);
  const limit = clampPageSize(options.limit);
  const afterCursor = matching.filter((assessment) =>
    isAfterDescendingCursor(assessment.updated_at, assessment.assessment_id, cursor),
  );
  const assessments = afterCursor.slice(0, limit);
  const last = assessments.at(-1);
  const readiness = getAssessmentStoreReadiness();

  return {
    assessments,
    total: matching.length,
    revision: state.revision,
    next_cursor: afterCursor.length > limit && last
      ? encodeKeysetCursor({ timestamp: last.updated_at, key: last.assessment_id })
      : null,
    generated_at: new Date().toISOString(),
    store: {
      mode: readiness.mode,
      multi_instance_safe: readiness.multi_instance_safe,
    },
  };
}

async function getLocalAssessmentCompletionReport(
  month: string,
  range: { start: string; end: string },
): Promise<AssessmentCompletionReport> {
  await ensureLoaded();
  const grouped = new Map<string, LocalCompletionReportRow>();
  for (const assessment of await latestLocalSignedAssessments()) {
    await addLocalCompletionReportAssessment(grouped, assessment, range);
  }
  return assessmentCompletionReport(month, range, [...grouped.values()].map((row) => ({
    assessor_id: row.assessor_id,
    assessor_name: row.assessor_name,
    completed_assessments: row.completed_assessments,
    average_duration_minutes: row.average_duration_minutes,
    accepted_clients: row.accepted_clients,
  })));
}

type LocalCompletionReportRow = AssessmentCompletionReport["rows"][number] & {
  duration_total: number;
  duration_count: number;
};

async function latestLocalSignedAssessments() {
  const latestSignedByRevision = new Map<string, PipelineAssessmentRecord>();
  for (const assessment of await localReportAssessments()) {
    if (!assessment.signed_at) continue;
    const root = assessment.revision_root_id ?? assessment.assessment_id;
    const current = latestSignedByRevision.get(root);
    if (!current || (assessment.revision_number ?? 1) > (current.revision_number ?? 1)) {
      latestSignedByRevision.set(root, assessment);
    }
  }
  return [...latestSignedByRevision.values()];
}

async function addLocalCompletionReportAssessment(
  grouped: Map<string, LocalCompletionReportRow>,
  assessment: PipelineAssessmentRecord,
  range: { start: string; end: string },
) {
  const signedAt = assessment.signed_at;
  if (!signedAt || signedAt < range.start || signedAt >= range.end) return;
  const assessor = localReportAssessor(assessment);
  const current = grouped.get(assessor.key) ?? emptyLocalCompletionRow(assessor.id, assessor.name);
  current.completed_assessments += 1;
  if (await hasAcceptedLocalAssessmentDecision(assessment)) current.accepted_clients += 1;
  addCompletionDuration(current, assessment.started_at, signedAt);
  grouped.set(assessor.key, current);
}

function localReportAssessor(assessment: PipelineAssessmentRecord) {
  const name = assessment.signed_by?.name.trim() || assessment.assessor?.trim() || "Unassigned";
  const id = assessment.signed_by?.id.trim() || assessment.assessor_id?.trim() || null;
  return { id, name, key: id || `legacy:${normalize(name)}` };
}

function emptyLocalCompletionRow(assessorId: string | null, assessorName: string): LocalCompletionReportRow {
  return {
    assessor_id: assessorId,
    assessor_name: assessorName,
    completed_assessments: 0,
    average_duration_minutes: null,
    accepted_clients: 0,
    duration_total: 0,
    duration_count: 0,
  };
}

async function hasAcceptedLocalAssessmentDecision(assessment: PipelineAssessmentRecord) {
  const referral = await loadLocalAssessmentReferral(assessment.referral_id);
  const decision = referral?.admissionDecision;
  const decisionAssessment = decision?.assessmentId
    ? state.assessments.find((candidate) => candidate.assessment_id === decision.assessmentId)
    : state.assessments.filter((candidate) => candidate.referral_id === assessment.referral_id)
      .sort((left, right) => left.created_at.localeCompare(right.created_at) || left.assessment_id.localeCompare(right.assessment_id))[0];
  return decision?.outcome === "accepted" && Boolean(decisionAssessment)
    && (decisionAssessment?.revision_root_id ?? decisionAssessment?.assessment_id) === (assessment.revision_root_id ?? assessment.assessment_id);
}

function addCompletionDuration(row: LocalCompletionReportRow, startedAt: string | null | undefined, signedAt: string) {
  const duration = elapsedMinutes(startedAt ?? null, signedAt);
  if (duration === null) return;
  row.duration_total += duration;
  row.duration_count += 1;
  row.average_duration_minutes = Math.round(row.duration_total / row.duration_count);
}

async function localReportAssessments() {
  const { isClientChartWorkspace } = await import("@/lib/pipeline/workspace-presentation");
  const visible: PipelineAssessmentRecord[] = [];
  for (const assessment of state.assessments) {
    const referral = await loadLocalAssessmentReferral(assessment.referral_id);
    if (referral && !isClientChartWorkspace(referral)) visible.push(assessment);
  }
  return visible;
}

async function getLocalAssessment(assessmentId: string) {
  await ensureLoaded();
  return state.assessments.find((assessment) => assessment.assessment_id === assessmentId) ?? null;
}

async function createLocalAssessment(
  input: AssessmentCreateInput,
  actor: AssessmentActor,
  mutationId?: string,
): Promise<AssessmentMutation> {
  const fingerprint = mutationRequestFingerprint("assessment_create", `referral:${input.referral_id}`, actor, input, input.replayRequest);
  return withMutation(async () => {
    const existing = resolveMutationReplay(
      mutationId ? state.createMutations.get(mutationId) : undefined,
      state.requestFingerprints.get(`assessment_create:${mutationId}`), fingerprint,
      (id) => state.assessments.find((assessment) => assessment.assessment_id === id),
    );
    if (existing) return { ok: true, assessment: existing, revision: state.revision };
    if (state.assessments.length >= maxAssessmentRows) throw new Error("Assessment capacity reached.");

    const data = pickAssessmentToolData(input.data);
    const issues = validateAssessmentToolData(data);
    if (issues.length > 0) throw new Error(issues[0].message);
    const status = input.status ?? "draft";
    const now = new Date().toISOString();
    const assessmentId = `asm_${randomUUID()}`;
    const assessment: PipelineAssessmentRecord = {
      ...data,
      assessment_id: assessmentId,
      revision_root_id: assessmentId,
      revision_number: 1,
      supersedes_assessment_id: null,
      referral_id: input.referral_id,
      assessor_id: input.assigned_assessor?.id ?? null,
      canonical_client_id: input.canonical_client_id?.trim() || null,
      resident_key: input.resident_key?.trim() || null,
      status,
      completed_at: status === "complete" ? now : null,
      schedule_status: "unscheduled",
      started_at: null,
      signed_at: null,
      signed_by: null,
      signature_version: 1,
      addenda: [],
      version: 1,
      section_versions: defaultAssessmentSectionVersions(),
      created_at: now,
      updated_at: now,
      created_by: actor,
      updated_by: actor,
      field_provenance: input.field_provenance ?? {},
      unmapped_fields: input.unmapped_fields ?? [],
      audit_events: [createAuditEvent(assessmentId, input.referral_id, "assessment_created", actor, [])],
    };
    state.assessments = [assessment, ...state.assessments];
    state.revision += 1;
    if (mutationId) state.createMutations.set(mutationId, assessmentId);
    if (mutationId) state.requestFingerprints.set(`assessment_create:${mutationId}`, fingerprint);
    await persist();
    await syncLocalReferralWorkflow(assessment, actor, "assessment_created");
    return { ok: true, assessment, revision: state.revision, warnings: status === "complete" ? getAssessmentCompletionBlockers(assessment) : [] };
  });
}

async function createLocalAssessmentRevision(
  assessmentId: string,
  actor: AssessmentActor,
  mutationId?: string,
): Promise<AssessmentMutation | null> {
  const fingerprint = mutationRequestFingerprint("assessment_revision", assessmentId, actor, {});
  return withMutation(async () => {
    const existing = resolveMutationReplay(
      mutationId ? state.createMutations.get(`revision:${mutationId}`) : undefined,
      state.requestFingerprints.get(`assessment_revision:${mutationId}`), fingerprint,
      (id) => state.assessments.find((assessment) => assessment.assessment_id === id),
    );
    if (existing) return { ok: true, assessment: existing, revision: state.revision };
    const source = state.assessments.find((assessment) => assessment.assessment_id === assessmentId);
    if (!source) return null;
    if (!source.signed_at) {
      return {
        ok: false,
        blocked: true,
        assessment: source,
        blockers: [{ code: "assessment_signature_required", label: "Only a signed assessment can be returned for correction." }],
      };
    }
    const root = source.revision_root_id ?? source.assessment_id;
    const nextRevisionNumber = Math.max(
      ...state.assessments
        .filter((assessment) => (assessment.revision_root_id ?? assessment.assessment_id) === root)
        .map((assessment) => assessment.revision_number ?? 1),
    ) + 1;
    const now = new Date().toISOString();
    const nextId = `asm_${randomUUID()}`;
    const assessment = normalizeAssessmentRecord({
      ...source,
      ...pickAssessmentToolData(source),
      assessment_id: nextId,
      revision_root_id: root,
      revision_number: nextRevisionNumber,
      supersedes_assessment_id: source.assessment_id,
      meet_client_sent_at: null,
      meet_client_sent_version: null,
      status: "draft",
      completed_at: null,
      signed_at: null,
      signed_by: null,
      signature_version: 1,
      addenda: [],
      version: 1,
      created_at: now,
      updated_at: now,
      created_by: actor,
      updated_by: actor,
      field_provenance: cloneProvenance(source.field_provenance),
      unmapped_fields: [...source.unmapped_fields],
      audit_events: [createAuditEvent(nextId, source.referral_id, "assessment_revision_created", actor, [])],
    });
    state.assessments = [assessment, ...state.assessments];
    state.revision += 1;
    if (mutationId) state.createMutations.set(`revision:${mutationId}`, nextId);
    if (mutationId) state.requestFingerprints.set(`assessment_revision:${mutationId}`, fingerprint);
    await persist();
    return { ok: true, assessment, revision: state.revision };
  });
}

async function patchLocalAssessment(
  assessmentId: string,
  patch: AssessmentPatchInput,
  actor: AssessmentActor,
  options: AssessmentPatchOptions = {},
): Promise<AssessmentMutation | null> {
  const fingerprint = mutationRequestFingerprint("assessment_patch", assessmentId, actor, { patch, expectedVersion: options.expectedVersion, expectedReferralName: options.expectedReferralName, section: options.section, expectedSectionVersion: options.expectedSectionVersion }, options.replayRequest);
  return withMutation(async () => {
    const index = state.assessments.findIndex((assessment) => assessment.assessment_id === assessmentId);
    if (index < 0) return null;
    const current = state.assessments[index];
    const replay = resolveMutationReplay(
      options.mutationId ? state.patchMutations.get(options.mutationId) : undefined,
      state.requestFingerprints.get(`assessment_patch:${options.mutationId}`), fingerprint,
      (id) => id === assessmentId ? current : null,
    );
    if (replay) return { ok: true, assessment: replay, revision: state.revision };
    if (hasAssessmentPatchVersionConflict(current, options)) {
      return { ok: false, conflict: true, assessment: current };
    }
    assertNoLocalScheduleConflict(current, patch, options, state.assessments);
    assertPatchMatchesSection(patch, options.section);
    const prepared = prepareAssessmentPatch(current, patch, actor);
    const candidate = prepared.candidate;
    const nameSync = await syncAssessmentReferralName(current, candidate, patch, actor, options);
    if (nameSync && !nameSync.ok) return { ok: false, conflict: true, assessment: current, referralNameConflict: true };
    candidate.audit_events = appendAuditEvent(
      current.audit_events,
      createAuditEvent(assessmentId, current.referral_id, prepared.action, actor, prepared.changedFields),
    );
    state.assessments[index] = candidate;
    state.revision += 1;
    if (options.mutationId) state.patchMutations.set(options.mutationId, assessmentId);
    if (options.mutationId) state.requestFingerprints.set(`assessment_patch:${options.mutationId}`, fingerprint);
    await persist();
    await syncLocalReferralWorkflow(candidate, actor, prepared.action);
    return { ok: true, assessment: candidate, revision: state.revision, referral: nameSync?.referral, warnings: candidate.status === "complete" ? getAssessmentCompletionBlockers(candidate) : [] };
  });
}

function hasAssessmentPatchVersionConflict(current: PipelineAssessmentRecord, options: AssessmentPatchOptions) {
  const versions = normalizeAssessmentSectionVersions(current.section_versions);
  if (options.section) return options.expectedSectionVersion !== versions[options.section];
  return options.expectedVersion !== undefined && options.expectedVersion !== current.version;
}

function assertNoLocalScheduleConflict(
  current: PipelineAssessmentRecord,
  patch: AssessmentPatchInput,
  options: AssessmentPatchOptions,
  assessments: PipelineAssessmentRecord[],
) {
  if (!patch.schedule || options.allowScheduleConflict) return;
  const conflicts = localScheduleConflicts(current, patch.schedule, assessments);
  if (conflicts.length > 0) throw new AssessmentScheduleConflictError(conflicts);
}

function localScheduleConflicts(
  current: PipelineAssessmentRecord,
  schedule: AssessmentScheduleUpdate,
  assessments: PipelineAssessmentRecord[],
): AssessmentScheduleConflict[] {
  const requested = scheduleWindow(schedule);
  if (!requested || !current.assessor_id) return [];
  return assessments.flatMap((candidate) => {
    if (
      candidate.assessment_id === current.assessment_id
      || candidate.assessor_id !== current.assessor_id
      || !["scheduled", "rescheduled"].includes(candidate.schedule_status ?? "unscheduled")
      || !candidate.scheduled_start_at
    ) return [];
    const candidateStart = Date.parse(candidate.scheduled_start_at);
    const candidateDuration = candidate.scheduled_duration_minutes ?? 60;
    const candidateEnd = candidateStart + candidateDuration * 60_000;
    if (!Number.isFinite(candidateStart) || candidateStart >= requested.end || candidateEnd <= requested.start) return [];
    return [{
      assessment_id: candidate.assessment_id,
      referral_id: candidate.referral_id,
      starts_at: candidate.scheduled_start_at,
      duration_minutes: candidateDuration,
    }];
  });
}

function scheduleWindow(schedule: AssessmentScheduleUpdate) {
  if (
    !["scheduled", "rescheduled"].includes(schedule.status)
    || !schedule.start_at
    || schedule.duration_minutes === null
  ) return null;
  const start = Date.parse(schedule.start_at);
  if (!Number.isFinite(start)) return null;
  return { start, end: start + schedule.duration_minutes * 60_000 };
}

async function importLocalAssessmentExtraction(input: AssessmentImportInput): Promise<AssessmentMutation | null> {
  const fingerprint = mutationRequestFingerprint("assessment_import", `referral:${input.referralId}:assessment:${input.assessmentId ?? "new"}`, input.actor, input, input.replayRequest);
  return withMutation(async () => {
    const existingMutation = resolveMutationReplay(
      input.mutationId ? state.importMutations.get(input.mutationId) : undefined,
      state.requestFingerprints.get(`assessment_import:${input.mutationId}`), fingerprint,
      (id) => state.assessments.find((assessment) => assessment.assessment_id === id),
    );
    if (existingMutation) return { ok: true, assessment: existingMutation, revision: state.revision };

    const currentIndex = input.assessmentId
      ? state.assessments.findIndex((assessment) => assessment.assessment_id === input.assessmentId)
      : -1;
    const current = currentIndex >= 0 ? state.assessments[currentIndex] : null;
    if (input.assessmentId && !current) return null;
    if (current && current.referral_id !== input.referralId) return null;
    if (current && input.expectedVersion !== undefined && input.expectedVersion !== current.version) {
      return { ok: false, conflict: true, assessment: current };
    }
    if (isAssessmentFinalized(current)) throw new Error("This assessment was sent. Use Add note for later information.");

    const prepared = prepareAssessmentImport(input, current);
    const assessment = prepared.assessment;

    if (currentIndex >= 0) state.assessments[currentIndex] = assessment;
    else state.assessments = [assessment, ...state.assessments];
    state.revision += 1;
    if (input.mutationId) state.importMutations.set(input.mutationId, assessment.assessment_id);
    if (input.mutationId) state.requestFingerprints.set(`assessment_import:${input.mutationId}`, fingerprint);
    await persist();
    await syncLocalReferralWorkflow(assessment, input.actor, "assessment_imported");
    return { ok: true, assessment, revision: state.revision };
  });
}

async function addLocalAssessmentAddendum(
  assessmentId: string,
  note: string,
  reasonCode: string,
  actor: AssessmentActor,
  expectedVersion: number,
  mutationId?: string,
  replayRequest?: MutationReplayRequest,
): Promise<AssessmentAddendumMutation | null> {
  const fingerprint = mutationRequestFingerprint("assessment_addendum", assessmentId, actor, { note, reasonCode, expectedVersion }, replayRequest);
  return withMutation(async () => {
    const index = state.assessments.findIndex((assessment) => assessment.assessment_id === assessmentId);
    if (index < 0) return null;
    const current = state.assessments[index];
    const mutationKey = mutationId ? `addendum:${mutationId}` : undefined;
    const replayId = mutationKey ? state.createMutations.get(mutationKey) : undefined;
    if (replayId) {
      assertMutationReplayFingerprint(state.requestFingerprints.get(`assessment_addendum:${mutationId}`), fingerprint);
      const addendum = current.addenda?.find((item) => item.addendum_id === replayId);
      return addendum
        ? { ok: true, assessment: current, addendum, revision: state.revision }
        : { ok: false, conflict: true, assessment: current };
    }
    if (current.version !== expectedVersion) return { ok: false, conflict: true, assessment: current };
    if (!isAssessmentFinalized(current)) {
      return {
        ok: false,
        blocked: true,
        assessment: current,
        blockers: [{ code: "assessment_packet_required", label: "Edit the assessment directly until it is signed and Meet the Client is sent." }],
      };
    }
    const now = new Date().toISOString();
    const addendum: AssessmentAddendum = {
      addendum_id: randomUUID(),
      assessment_id: assessmentId,
      version: 1,
      note,
      reason_code: reasonCode,
      authored_by: actor.id,
      authored_by_name: actor.name,
      created_at: now,
    };
    const assessment = normalizeAssessmentRecord({
      ...current,
      version: current.version + 1,
      updated_at: now,
      updated_by: actor,
      addenda: [...(current.addenda ?? []), addendum],
      audit_events: appendAuditEvent(
        current.audit_events,
        createAuditEvent(assessmentId, current.referral_id, "assessment_addendum_added", actor, []),
      ),
    });
    state.assessments[index] = assessment;
    if (mutationKey) state.createMutations.set(mutationKey, addendum.addendum_id);
    if (mutationId) state.requestFingerprints.set(`assessment_addendum:${mutationId}`, fingerprint);
    state.revision += 1;
    await persist();
    return { ok: true, assessment, addendum, revision: state.revision };
  });
}

type AssessmentRow = {
  assessment_id: string;
  revision_root_id: string;
  revision_number: number | string;
  supersedes_assessment_id: string | null;
  referral_id: number | string;
  canonical_client_id: string | null;
  resident_key: string | null;
  resident_number: string | null;
  assessment_date: Date | string | null;
  assessor_id: string | null;
  assessor_name: string | null;
  status: PipelineAssessmentRecord["status"];
  data: unknown;
  version: number;
  section_versions: unknown;
  completed_at: Date | string | null;
  scheduled_start_at: Date | string | null;
  scheduled_duration_minutes: number | string | null;
  scheduled_method: string | null;
  scheduled_location: string | null;
  schedule_status: PipelineAssessmentRecord["schedule_status"];
  started_at: Date | string | null;
  signed_at: Date | string | null;
  meet_client_sent_at: Date | string | null;
  meet_client_sent_version: number | null;
  signed_by: string | null;
  signed_by_name: string | null;
  signature_version: number | string;
  created_by: string;
  created_by_name: string;
  updated_by: string;
  updated_by_name: string;
  created_at: Date | string;
  updated_at: Date | string;
  total_count?: number | string;
  cursor_time?: string;
};

type AssessmentProvenanceRow = {
  assessment_id: string;
  field_key: string;
  source_field_key: string;
  source_file: string | null;
  source_page: number | null;
  confidence: number | string | null;
  evidence_blob_key: string | null;
  review_status: AssessmentFieldProvenance["review_status"];
};

type AssessmentUnmappedRow = {
  assessment_id: string;
  source_field_key: string;
  source_value: unknown;
  reason: string;
  source_file: string | null;
  source_page: number | null;
  confidence: number | string | null;
  evidence_blob_key: string | null;
  review_status: AssessmentFieldProvenance["review_status"];
};

type AssessmentAuditRow = {
  audit_event_id: string;
  entity_id: string;
  action: AssessmentAuditAction;
  actor_id: string;
  actor_name: string;
  changed_fields: string[];
  created_at: Date | string;
};

type AssessmentAddendumRow = {
  addendum_id: string;
  assessment_id: string;
  version: number | string;
  note: string;
  reason_code: string;
  authored_by: string;
  authored_by_name: string;
  created_at: Date | string;
};

type AssessmentRelations = {
  provenance: AssessmentProvenanceRow[];
  unmapped: AssessmentUnmappedRow[];
  audits: AssessmentAuditRow[];
  addenda: AssessmentAddendumRow[];
};

type IndexedAssessmentRelations = {
  provenance: Map<string, AssessmentProvenanceRow[]>;
  unmapped: Map<string, AssessmentUnmappedRow[]>;
  audits: Map<string, AssessmentAuditRow[]>;
  addenda: Map<string, AssessmentAddendumRow[]>;
};

async function listPostgresAssessments(options: AssessmentListOptions = {}): Promise<AssessmentListResponse> {
  const sql = getPipelineSql();
  const cursor = decodeKeysetCursor(options.cursor);
  const limit = clampPageSize(options.limit);
  const queryLimit = limit + 1;
  const cursorTimestamp = cursor?.timestamp ?? null;
  const cursorKey = cursor?.key ?? null;
  const residentNumber = options.residentNumber?.trim() || null;
  const residentKey = options.residentKey?.trim() || null;
  const canonicalClientId = options.canonicalClientId?.trim() || null;
  const referralId = options.referralId ?? null;
  const dateField = options.dateField ?? null;
  const from = options.from ?? null;
  const through = options.through ?? null;
  const rows = await sql<AssessmentRow[]>`
    with filtered as (
      select a.*, count(*) over() as total_count,
        to_char(a.updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as cursor_time
      from pipeline.assessments a
      where (${referralId}::bigint is null or a.referral_id = ${referralId})
        and (${canonicalClientId}::text is null or a.canonical_client_id = ${canonicalClientId})
        and (${residentNumber}::text is null or a.resident_number = ${residentNumber})
        and (${residentKey}::text is null or a.resident_key = ${residentKey})
        and (${from}::timestamptz is null or
          (case ${dateField}::text when 'created_at' then a.created_at when 'completed_at' then a.completed_at when 'scheduled_start_at' then a.scheduled_start_at end) >= ${from}::timestamptz)
        and (${through}::timestamptz is null or
          (case ${dateField}::text when 'created_at' then a.created_at when 'completed_at' then a.completed_at when 'scheduled_start_at' then a.scheduled_start_at end) <= ${through}::timestamptz)
    )
    select * from filtered
    where (${cursorTimestamp}::text::timestamptz is null
      or (updated_at, assessment_id) < (${cursorTimestamp}::text::timestamptz, ${cursorKey}::text))
    order by updated_at desc, assessment_id desc
    limit ${queryLimit}
  `;
  const pageRows = rows.slice(0, limit);
  const relations = await loadPostgresAssessmentRelations(pageRows.map((row) => row.assessment_id));
  const total = Number(rows[0]?.total_count ?? 0);
  const last = pageRows.at(-1);
  return {
    assessments: hydrateAssessmentRows(pageRows, relations),
    total,
    revision: await getPostgresAssessmentRevision(),
    next_cursor: rows.length > limit && last
      ? encodeKeysetCursor({ timestamp: last.cursor_time ?? isoTimestamp(last.updated_at), key: last.assessment_id })
      : null,
    generated_at: new Date().toISOString(),
    store: { mode: "postgres", multi_instance_safe: true },
  };
}

type AssessmentCompletionCountRow = {
  assessor_id: string | null;
  assessor_name: string | null;
  completed_assessments: number | string;
  average_duration_minutes: number | string | null;
  accepted_clients: number | string;
};

async function getPostgresAssessmentCompletionReport(
  month: string,
  range: { start: string; end: string },
): Promise<AssessmentCompletionReport> {
  const sql = getPipelineSql();
  const rows = await sql<AssessmentCompletionCountRow[]>`
    with latest_signed as (
      select distinct on (a.revision_root_id)
        a.signed_by, a.signed_by_name, a.assessor_name, a.signed_at, a.started_at,
        a.referral_id, a.revision_root_id
      from pipeline.assessments a
      join pipeline.referrals r on r.referral_id = a.referral_id
      where a.signed_at is not null
        and r.workspace_origin = 'pipeline'
        and r.workspace_status <> 'historical'
        and r.deleted_at is null
      order by a.revision_root_id, a.revision_number desc, a.signed_at desc, a.assessment_id desc
    )
    select signed_by as assessor_id,
      coalesce(nullif(btrim(signed_by_name), ''), nullif(btrim(assessor_name), ''), 'Unassigned') as assessor_name,
      count(*)::integer as completed_assessments,
      count(*) filter (where exists (
        select 1 from pipeline.admission_decisions d
        join pipeline.assessments decision_assessment on decision_assessment.assessment_id = coalesce(d.assessment_id, (
          select first_assessment.assessment_id from pipeline.assessments first_assessment
          where first_assessment.referral_id = d.referral_id
          order by first_assessment.created_at, first_assessment.assessment_id
          limit 1
        ))
        where d.referral_id = latest_signed.referral_id
          and d.outcome = 'accepted'
          and decision_assessment.revision_root_id = latest_signed.revision_root_id
      ))::integer as accepted_clients,
      round(avg(extract(epoch from (signed_at - started_at)) / 60.0))::integer as average_duration_minutes
    from latest_signed
    where signed_at >= ${range.start}::timestamptz
      and signed_at < ${range.end}::timestamptz
    group by signed_by, coalesce(nullif(btrim(signed_by_name), ''), nullif(btrim(assessor_name), ''), 'Unassigned')
    order by count(*) desc, lower(coalesce(nullif(btrim(signed_by_name), ''), nullif(btrim(assessor_name), ''), 'Unassigned')), signed_by nulls last
  `;
  return assessmentCompletionReport(month, range, rows.map((row) => ({
    assessor_id: row.assessor_id,
    assessor_name: row.assessor_name?.trim() || "Unassigned",
    completed_assessments: Number(row.completed_assessments),
    average_duration_minutes: row.average_duration_minutes === null ? null : Number(row.average_duration_minutes),
    accepted_clients: Number(row.accepted_clients),
  })));
}

async function getPostgresAssessment(assessmentId: string) {
  const sql = getPipelineSql();
  const rows = await sql<AssessmentRow[]>`
    select * from pipeline.assessments where assessment_id = ${assessmentId} limit 1
  `;
  if (!rows[0]) return null;
  const relations = await loadPostgresAssessmentRelations([assessmentId]);
  return hydrateAssessmentRows(rows, relations)[0] ?? null;
}

async function loadPostgresAssessmentRelations(assessmentIds: string[]): Promise<AssessmentRelations> {
  if (assessmentIds.length === 0) return { provenance: [], unmapped: [], audits: [], addenda: [] };
  const sql = getPipelineSql();
  const [provenance, unmapped, audits, addenda] = await Promise.all([
    sql<AssessmentProvenanceRow[]>`
      select assessment_id, field_key, source_field_key, source_file, source_page,
        confidence, evidence_blob_key, review_status
      from pipeline.assessment_field_provenance
      where assessment_id = any(${assessmentIds}::text[])
      order by created_at, provenance_id
    `,
    sql<AssessmentUnmappedRow[]>`
      select assessment_id, source_field_key, source_value, reason, source_file,
        source_page, confidence, evidence_blob_key, review_status
      from pipeline.assessment_unmapped_fields
      where assessment_id = any(${assessmentIds}::text[])
      order by created_at, unmapped_field_id
    `,
    sql<AssessmentAuditRow[]>`
      select audit_event_id, entity_id, action, actor_id, actor_name, changed_fields, created_at
      from pipeline.audit_events
      where entity_type = 'assessment' and entity_id = any(${assessmentIds}::text[])
      order by created_at, audit_event_id
    `,
    sql<AssessmentAddendumRow[]>`
      select addendum_id, assessment_id, version, note, reason_code,
        authored_by, authored_by_name, created_at
      from pipeline.assessment_addenda
      where assessment_id = any(${assessmentIds}::text[])
      order by created_at, addendum_id
    `,
  ]);
  return { provenance, unmapped, audits, addenda };
}

async function createPostgresAssessment(
  input: AssessmentCreateInput,
  actor: AssessmentActor,
  mutationId?: string,
): Promise<AssessmentMutation> {
  const fingerprint = mutationRequestFingerprint("assessment_create", `referral:${input.referral_id}`, actor, input, input.replayRequest);
  const data = pickAssessmentToolData(input.data);
  const issues = validateAssessmentToolData(data);
  if (issues.length > 0) throw new Error(issues[0].message);
  const status = input.status ?? "draft";
  const now = new Date().toISOString();
  const assessmentId = `asm_${randomUUID()}`;
  const assessment: PipelineAssessmentRecord = {
    ...data,
    assessment_id: assessmentId,
    revision_root_id: assessmentId,
    revision_number: 1,
    supersedes_assessment_id: null,
    referral_id: input.referral_id,
    assessor_id: input.assigned_assessor?.id ?? null,
    canonical_client_id: input.canonical_client_id?.trim() || null,
    resident_key: input.resident_key?.trim() || null,
    status,
    completed_at: status === "complete" ? now : null,
    schedule_status: "unscheduled",
    started_at: null,
    signed_at: null,
    signed_by: null,
    signature_version: 1,
    addenda: [],
    version: 1,
    section_versions: defaultAssessmentSectionVersions(),
    created_at: now,
    updated_at: now,
    created_by: actor,
    updated_by: actor,
    field_provenance: input.field_provenance ?? {},
    unmapped_fields: input.unmapped_fields ?? [],
    audit_events: [],
  };
  const sql = getPipelineSql();
  return sql.begin(async (tx) => {
    if (mutationId) {
      await lockIdempotencyMutation(tx, "assessment_create", mutationId);
      const existing = await findIdempotentAssessment(tx, "assessment_create", mutationId, fingerprint);
      if (existing) return { ok: true, assessment: existing, revision: await getAssessmentRevisionInTransaction(tx) };
    }
    await insertAssessmentRow(tx, assessment);
    await insertAssessmentProvenance(tx, assessmentId, assessment.field_provenance);
    await insertAssessmentUnmapped(tx, assessmentId, assessment.unmapped_fields);
    await writeAssessmentAudit(tx, assessment, "assessment_created", actor, []);
    await syncPostgresReferralWorkflow(tx, assessment, actor, "assessment_created");
    if (mutationId) await saveAssessmentIdempotency(tx, "assessment_create", mutationId, assessmentId, fingerprint);
    const saved = await getAssessmentInTransaction(tx, assessmentId);
    if (!saved) throw new Error("The assessment could not be read after creation.");
    return { ok: true, assessment: saved, revision: await bumpAssessmentRevision(tx), warnings: status === "complete" ? getAssessmentCompletionBlockers(saved) : [] };
  });
}

async function createPostgresAssessmentRevision(
  assessmentId: string,
  actor: AssessmentActor,
  mutationId?: string,
): Promise<AssessmentMutation | null> {
  const sql = getPipelineSql();
  return sql.begin((tx) => createAssessmentRevisionInTransaction(tx, assessmentId, actor, mutationId));
}

export async function createAssessmentRevisionInTransaction(
  tx: TransactionSql,
  assessmentId: string,
  actor: AssessmentActor,
  mutationId?: string,
): Promise<AssessmentMutation | null> {
  const fingerprint = mutationRequestFingerprint("assessment_revision", assessmentId, actor, {});
  if (mutationId) {
    await lockIdempotencyMutation(tx, "assessment_revision", mutationId);
    const existing = await findIdempotentAssessment(tx, "assessment_revision", mutationId, fingerprint);
    if (existing) return { ok: true, assessment: existing, revision: await getAssessmentRevisionInTransaction(tx) };
  }
  const source = await getAssessmentInTransaction(tx, assessmentId, true);
  if (!source) return null;
  if (!source.signed_at) {
    return {
      ok: false,
      blocked: true,
      assessment: source,
      blockers: [{ code: "assessment_signature_required", label: "Only a signed assessment can be returned for correction." }],
    };
  }
  const root = source.revision_root_id ?? source.assessment_id;
  const revisionRows = await tx<{ revision_number: number | string }[]>`
    select coalesce(max(revision_number), 0) + 1 as revision_number
    from pipeline.assessments
    where revision_root_id = ${root}
  `;
  const nextId = `asm_${randomUUID()}`;
  const now = new Date().toISOString();
  const assessment = normalizeAssessmentRecord({
    ...source,
    ...pickAssessmentToolData(source),
    assessment_id: nextId,
    revision_root_id: root,
    revision_number: Number(revisionRows[0]?.revision_number ?? 2),
    supersedes_assessment_id: source.assessment_id,
    meet_client_sent_at: null,
    meet_client_sent_version: null,
    status: "draft",
    completed_at: null,
    signed_at: null,
    signed_by: null,
    signature_version: 1,
    addenda: [],
    version: 1,
    created_at: now,
    updated_at: now,
    created_by: actor,
    updated_by: actor,
    field_provenance: cloneProvenance(source.field_provenance),
    unmapped_fields: [...source.unmapped_fields],
    audit_events: [],
  });
  await insertAssessmentRow(tx, assessment);
  await insertAssessmentProvenance(tx, nextId, assessment.field_provenance);
  await insertAssessmentUnmapped(tx, nextId, assessment.unmapped_fields);
  await writeAssessmentAudit(tx, assessment, "assessment_revision_created", actor, []);
  if (mutationId) await saveAssessmentIdempotency(tx, "assessment_revision", mutationId, nextId, fingerprint);
  const saved = await getAssessmentInTransaction(tx, nextId);
  if (!saved) throw new Error("The assessment revision could not be read after creation.");
  return { ok: true, assessment: saved, revision: await bumpAssessmentRevision(tx) };
}

async function patchPostgresAssessment(
  assessmentId: string,
  patch: AssessmentPatchInput,
  actor: AssessmentActor,
  options: AssessmentPatchOptions = {},
): Promise<AssessmentMutation | null> {
  const fingerprint = mutationRequestFingerprint("assessment_patch", assessmentId, actor, { patch, expectedVersion: options.expectedVersion, expectedReferralName: options.expectedReferralName, section: options.section, expectedSectionVersion: options.expectedSectionVersion }, options.replayRequest);
  const sql = getPipelineSql();
  return sql.begin(async (tx) => {
    if (options.mutationId) {
      await lockIdempotencyMutation(tx, "assessment_patch", options.mutationId);
      const existing = await findIdempotentAssessment(tx, "assessment_patch", options.mutationId, fingerprint);
      if (existing) return { ok: true, assessment: existing, revision: await getAssessmentRevisionInTransaction(tx) };
    }
    const current = await getAssessmentInTransaction(tx, assessmentId, true);
    if (!current) return null;
    if (hasAssessmentPatchVersionConflict(current, options)) {
      return { ok: false, conflict: true, assessment: current };
    }
    await assertNoPostgresScheduleConflict(tx, current, patch, options);
    assertPatchMatchesSection(patch, options.section);
    const prepared = prepareAssessmentPatch(current, patch, actor);
    if (prepared.completesAssessment) {
      const referralRows = await tx<{ referral_id: number | string }[]>`
        select referral_id from pipeline.referrals
        where referral_id = ${current.referral_id} and deleted_at is null
        for update
      `;
      if (!referralRows[0]) throw new Error("The assessment referral no longer exists.");
    }
    const candidate = prepared.candidate;
    const nameSync = await syncAssessmentReferralName(current, candidate, patch, actor, options, tx);
    if (nameSync && !nameSync.ok) return { ok: false, conflict: true, assessment: current, referralNameConflict: true };
    const updated = await updateAssessmentRow(tx, candidate, current.version);
    if (!updated) {
      const latest = await getAssessmentInTransaction(tx, assessmentId);
      return latest ? { ok: false, conflict: true, assessment: latest } : null;
    }
    await insertAssessmentProvenance(tx, assessmentId, candidate.field_provenance, current.field_provenance);
    if (prepared.supplement) {
      await tx`
        insert into pipeline.assessment_addenda (
          addendum_id, assessment_id, note, reason_code, authored_by, authored_by_name, created_at
        ) values (
          ${prepared.supplement.addendum_id}::uuid, ${assessmentId}, ${prepared.supplement.note},
          ${prepared.supplement.reason_code}, ${actor.id}, ${actor.name}, ${prepared.supplement.created_at}::timestamptz
        )
      `;
    }
    await writeAssessmentAudit(tx, candidate, prepared.action, actor, prepared.changedFields);
    await syncPostgresReferralWorkflow(tx, candidate, actor, prepared.action);
    if (options.mutationId) {
      await saveAssessmentIdempotency(tx, "assessment_patch", options.mutationId, assessmentId, fingerprint);
    }
    const saved = await getAssessmentInTransaction(tx, assessmentId);
    if (!saved) throw new Error("The assessment could not be read after update.");
    return { ok: true, assessment: saved, revision: await bumpAssessmentRevision(tx), referral: nameSync?.referral, warnings: candidate.status === "complete" ? getAssessmentCompletionBlockers(saved) : [] };
  });
}

type ScheduleConflictRow = {
  assessment_id: string;
  referral_id: number | string;
  scheduled_start_at: Date | string;
  scheduled_duration_minutes: number | string | null;
};

async function assertNoPostgresScheduleConflict(
  tx: TransactionSql,
  current: PipelineAssessmentRecord,
  patch: AssessmentPatchInput,
  options: AssessmentPatchOptions,
) {
  if (!patch.schedule || options.allowScheduleConflict || !current.assessor_id) return;
  const conflicts = await postgresScheduleConflicts(tx, current, patch.schedule);
  if (conflicts.length > 0) throw new AssessmentScheduleConflictError(conflicts);
}

async function postgresScheduleConflicts(
  tx: TransactionSql,
  current: PipelineAssessmentRecord,
  schedule: AssessmentScheduleUpdate,
): Promise<AssessmentScheduleConflict[]> {
  if (!current.assessor_id || !scheduleWindow(schedule) || !schedule.start_at || schedule.duration_minutes === null) return [];

  // Serializing by assessor closes the race between the overlap check and update.
  await tx`select pg_advisory_xact_lock(hashtextextended(${current.assessor_id}, 0))`;
  const rows = await tx<ScheduleConflictRow[]>`
    select assessment_id, referral_id, scheduled_start_at, scheduled_duration_minutes
    from pipeline.assessments
    where assessment_id <> ${current.assessment_id}
      and assessor_id = ${current.assessor_id}
      and schedule_status in ('scheduled', 'rescheduled')
      and scheduled_start_at < (${schedule.start_at}::timestamptz + (${schedule.duration_minutes} * interval '1 minute'))
      and (scheduled_start_at + (coalesce(scheduled_duration_minutes, 60) * interval '1 minute')) > ${schedule.start_at}::timestamptz
    order by scheduled_start_at, assessment_id
    limit 10
  `;
  return rows.map((row) => ({
    assessment_id: row.assessment_id,
    referral_id: Number(row.referral_id),
    starts_at: isoTimestamp(row.scheduled_start_at),
    duration_minutes: Number(row.scheduled_duration_minutes ?? 60),
  }));
}

function assertPatchMatchesSection(
  patch: AssessmentPatchInput,
  section: AssessmentToolSection | undefined,
) {
  if (!section) return;
  const patchedFields = Object.keys(patch.data ?? {})
    .filter((field): field is AssessmentToolFieldKey => assessmentToolFieldDefinitions.some((definition) => definition.key === field))
    .concat((patch.review_extraction ?? []).map((review) => review.field));
  const mismatched = patchedFields.filter((field) => assessmentSectionForField(field) !== section);
  if (mismatched.length > 0) {
    throw new Error(`Assessment section patch contains fields outside ${section}.`);
  }
}

function initializeInterviewDate(current: PipelineAssessmentRecord, requestedData: Partial<AssessmentToolData>, markStarted: boolean | undefined, now: string) {
  // Starting is an explicit interview action. Booking never supplies this date,
  // and a previously recorded/historical interview date must not be overwritten.
  if (markStarted && !current.started_at && !current.assessment_date && requestedData.assessment_date === undefined) {
    requestedData.assessment_date = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(now));
    return true;
  }
  return false;
}

export class AssessmentStartBlockedError extends Error {
  constructor() {
    super("A completed assessment cannot be started again.");
    this.name = "AssessmentStartBlockedError";
  }
}

function prepareAssessmentPatch(
  current: PipelineAssessmentRecord,
  patch: AssessmentPatchInput,
  actor: AssessmentActor,
) {
  if (patch.mark_started && (current.status === "complete" || current.signed_at)) {
    throw new AssessmentStartBlockedError();
  }
  assertAssessmentWorkbookRestoreAllowed(current, patch);
  if (isAssessmentFinalized(current) && (
    (patch.data !== undefined && !patch.post_send_review)
    || patch.review_extraction !== undefined
    || patch.status !== undefined
    || patch.assigned_assessor !== undefined
    || patch.schedule !== undefined
    || patch.mark_started
    || patch.signer
    || patch.accept_pending
  )) {
    throw new Error("This assessment was sent. Use Add note for later information.");
  }
  if (patch.post_send_review && !isAssessmentFinalized(current)) {
    throw new Error("Post-send review is available only after Meet the Client was sent.");
  }
  if (patch.post_send_review && (
    Object.keys(patch).some((key) => key !== "data" && key !== "post_send_review")
    || !patch.data
    || Object.keys(patch.data).some((key) => key !== patch.post_send_review?.field && key !== "unable_to_assess_reasons")
  )) {
    throw new Error("Post-send review may add only one assessment answer.");
  }
  const currentData = pickAssessmentToolData(current);
  const requestedData = { ...(patch.data ?? {}) };
  if (patch.post_send_review && requestedData.unable_to_assess_reasons) {
    requestedData.unable_to_assess_reasons = {
      ...current.unable_to_assess_reasons,
      ...requestedData.unable_to_assess_reasons,
    };
  }
  const now = new Date().toISOString();
  const interviewDateFromStart = initializeInterviewDate(current, requestedData, patch.mark_started, now);
  if (requestedData.resident_name !== undefined && requestedData.resident_name !== current.resident_name) {
    requestedData.resident_name = normalizeClientName(requestedData.resident_name ?? "");
    if (!requestedData.resident_name) throw new Error("Enter a client name before saving.");
  }
  const emptyData = createEmptyAssessmentToolData();
  for (const review of patch.review_extraction ?? []) {
    if (review.action === "reject" && !Object.hasOwn(requestedData, review.field)) {
      (requestedData as Record<string, unknown>)[review.field] = emptyData[review.field];
    }
  }
  const nextData = pickAssessmentToolData({ ...currentData, ...requestedData });
  const supplement = patch.post_send_review
    ? preparePostSendSupplement(current, currentData, nextData, patch.post_send_review, patch.data ?? {}, actor, now)
    : null;
  if (patch.assigned_assessor !== undefined) {
    nextData.assessor = patch.assigned_assessor?.name ?? null;
  }
  const issues = validateAssessmentToolData(nextData);
  if (issues.length > 0) throw new Error(issues[0].message);
  if (patch.signer && !nextData.assessment_date) {
    throw new Error("Record the date the assessment was performed before signing.");
  }

  const changedFields = assessmentToolFieldDefinitions
    .filter((definition) => !sameValue(currentData[definition.key], nextData[definition.key]))
    .map((definition) => definition.key);
  const fieldProvenance = cloneProvenance(current.field_provenance);
  const rejectedWithoutEdit = new Set(
    (patch.review_extraction ?? [])
      .filter((review) => review.action === "reject" && !Object.hasOwn(patch.data ?? {}, review.field))
      .map((review) => review.field),
  );
  for (const key of changedFields) {
    if (rejectedWithoutEdit.has(key)) continue;
    const prior = patch.prior_answer_sources?.[key];
    const intake = patch.referral_answer_sources?.[key];
    if (prior) appendProvenance(fieldProvenance, key, priorAnswerProvenance(key, prior));
    else if (intake) appendProvenance(fieldProvenance, key, intake);
    else if (key === "assessment_date" && interviewDateFromStart) {
      appendProvenance(fieldProvenance, key, {
        source_field_key: "assessment.started_at",
        source_file: null,
        confidence: 1,
        review_status: "accepted",
        source_page_no: null,
        evidence_url: null,
      });
    }
    else appendManualProvenance(fieldProvenance, key, patch.workbook_restore);
  }
  const acceptedFields = patch.accept_pending
    ? acceptPendingProvenance(fieldProvenance)
    : [];
  const individuallyReviewedFields = reviewPendingProvenance(
    fieldProvenance,
    patch.review_extraction ?? [],
  );
  const reviewedFields = Array.from(new Set([...acceptedFields, ...individuallyReviewedFields]));
  const noPendingEvidence = getPendingAssessmentFields(fieldProvenance).length === 0;
  const nextStatus = patch.signer ? "complete" : patch.status ?? (
    (patch.accept_pending || individuallyReviewedFields.length > 0)
      && current.status === "needs_review"
      && noPendingEvidence
      ? "draft"
      : current.status
  );
  const schedule = patch.schedule;
  const candidate: PipelineAssessmentRecord = {
    ...current,
    ...nextData,
    assessor_id: patch.assigned_assessor === undefined
      ? current.assessor_id
      : patch.assigned_assessor?.id ?? null,
    canonical_client_id: preserveCanonicalClientId(current.canonical_client_id, patch.canonical_client_id),
    resident_key: patch.resident_key === undefined
      ? current.resident_key
      : patch.resident_key?.trim() || null,
    status: nextStatus,
    completed_at: nextStatus === "complete" ? current.completed_at ?? now : null,
    scheduled_start_at: schedule === undefined ? current.scheduled_start_at ?? null : schedule.start_at,
    scheduled_duration_minutes: schedule === undefined
      ? current.scheduled_duration_minutes ?? null
      : schedule.duration_minutes,
    scheduled_method: schedule === undefined ? current.scheduled_method ?? null : schedule.method,
    scheduled_location: schedule === undefined ? current.scheduled_location ?? null : schedule.location,
    schedule_status: patch.signer
      ? "completed"
      : schedule?.status ?? current.schedule_status ?? "unscheduled",
    started_at: patch.mark_started
      ? current.started_at ?? now
      : current.started_at ?? null,
    signed_at: patch.signer ? now : current.signed_at ?? null,
    signed_by: patch.signer ?? current.signed_by ?? null,
    signature_version: current.signature_version ?? 1,
    version: current.version + 1,
    section_versions: incrementAssessmentSectionVersions(current.section_versions, [
      ...assessmentSectionsForFields(changedFields),
      ...assessmentSectionsForFields(reviewedFields),
    ]),
    updated_at: now,
    updated_by: actor,
    field_provenance: fieldProvenance,
    audit_events: current.audit_events,
    addenda: supplement ? [...(current.addenda ?? []), supplement] : current.addenda,
  };
  return {
    candidate,
    completesAssessment: nextStatus === "complete" && current.status !== "complete",
    changedFields: Array.from(new Set([...changedFields, ...reviewedFields])),
    action: assessmentWorkbookPatchAuditAction(current, patch, nextStatus, reviewedFields.length),
    supplement,
  };
}

const unresolvedReviewAnswers = new Set(["tbd", "pending", "see packet", "see referral packet", "same as above", "?", "n/a", "not reported"]);

function preparePostSendSupplement(
  current: PipelineAssessmentRecord,
  before: AssessmentToolData,
  after: AssessmentToolData,
  review: NonNullable<AssessmentPatchInput["post_send_review"]>,
  data: Partial<AssessmentToolData>,
  actor: AssessmentActor,
  now: string,
): AssessmentAddendum {
  const field = review.field;
  const definition = assessmentToolFieldDefinitions.find((item) => item.key === field);
  if (!definition || assessmentFieldOwner(field) === "system_provenance"
    || !review.source.trim() || review.source.length > 2000
    || Object.keys(data).some((key) => key !== field && key !== "unable_to_assess_reasons")
    || !Object.hasOwn(data, field) && !Object.hasOwn(data, "unable_to_assess_reasons")
    || data.unable_to_assess_reasons && Object.keys(data.unable_to_assess_reasons).some((key) => key !== field)) {
    throw new Error("Post-send review must add one assessment answer with its source.");
  }
  const prior = before[field];
  const priorReason = before.unable_to_assess_reasons?.[field]?.trim() ?? "";
  const gap = !hasValue(prior)
    || typeof prior === "string" && unresolvedReviewAnswers.has(prior.trim().toLowerCase())
    || prior === "unable_to_assess" && !priorReason;
  if (!gap) throw new Error("This answer is already recorded. Review the full assessment before changing it.");
  const next = after[field];
  const nextReason = after.unable_to_assess_reasons?.[field]?.trim() ?? "";
  const changed = !sameValue(prior, next) || priorReason !== nextReason;
  if (!changed || !hasValue(next)
    || typeof next === "string" && unresolvedReviewAnswers.has(next.trim().toLowerCase())
    || next === "unable_to_assess" && !nextReason) {
    throw new Error("Enter a new answer or a reason for Unable to assess.");
  }
  const priorText = JSON.stringify(prior ?? null);
  const nextText = JSON.stringify(next);
  const note = [
    `Assessment answer added after Meet the Client was sent: ${definition.label}`,
    `Prior answer: ${priorText}${priorReason ? ` (reason: ${priorReason})` : ""}`,
    `Added answer: ${nextText}${nextReason ? ` (reason: ${nextReason})` : ""}`,
    `Source: ${review.source.trim()}`,
  ].join("\n");
  if (note.length > 20000) throw new Error("The assessment addition is too long to record with its history.");
  return {
    addendum_id: randomUUID(), assessment_id: current.assessment_id, version: 1,
    note, reason_code: completionMemoAddendumReason(field),
    authored_by: actor.id, authored_by_name: actor.name, created_at: now,
  };
}

function assertAssessmentWorkbookRestoreAllowed(current: PipelineAssessmentRecord, patch: AssessmentPatchInput) {
  if (patch.workbook_restore && current.signed_at) throw new Error("Excel restore cannot change a signed assessment.");
}

function assessmentWorkbookPatchAuditAction(
  current: PipelineAssessmentRecord,
  patch: AssessmentPatchInput,
  nextStatus: PipelineAssessmentRecord["status"],
  acceptedFieldCount: number,
): AssessmentAuditAction {
  if (patch.workbook_restore) return "assessment_imported";
  return assessmentPatchAuditAction(current, patch, nextStatus, acceptedFieldCount);
}

function prepareAssessmentImport(
  input: AssessmentImportInput,
  current: PipelineAssessmentRecord | null,
) {
  const mapping = mapExtractedAssessmentFields(input.fields, input.context);
  const baseData = current
    ? pickAssessmentToolData(current)
    : pickAssessmentToolData({ ...createEmptyAssessmentToolData(), ...input.defaults });
  const merged = mergeImportedData(
    baseData,
    mapping.data,
    mapping.field_provenance,
    mapping.unmapped_fields,
  );
  merged.data.assessor = current?.assessor ?? input.assignedAssessor?.name ?? input.defaults.assessor ?? null;
  const issues = validateAssessmentToolData(merged.data);
  if (issues.length > 0) throw new Error(issues[0].message);

  const now = new Date().toISOString();
  const assessmentId = current?.assessment_id ?? `asm_${randomUUID()}`;
  const changedFields = assessmentToolFieldDefinitions
    .filter((definition) => !sameValue(baseData[definition.key], merged.data[definition.key]))
    .map((definition) => definition.key);
  const event = createAuditEvent(
    assessmentId,
    input.referralId,
    "assessment_imported",
    input.actor,
    changedFields,
  );
  const assessment: PipelineAssessmentRecord = {
    ...(current ?? {} as PipelineAssessmentRecord),
    ...merged.data,
    assessment_id: assessmentId,
    ...importedAssessmentIdentity(input, current, assessmentId),
    ...importedAssessmentLifecycle(current),
    ...importedAssessmentRevision(current, changedFields, input.actor, now),
    field_provenance: mergeProvenance(
      current?.field_provenance ?? {},
      merged.fieldProvenance,
    ),
    unmapped_fields: [
      ...(current?.unmapped_fields ?? []),
      ...merged.unmappedFields,
    ].slice(-1_000),
    audit_events: appendAuditEvent(current?.audit_events ?? [], event),
  };
  return {
    assessment,
    changedFields,
    newUnmappedFields: merged.unmappedFields,
  };
}

function importedAssessmentIdentity(input: AssessmentImportInput, current: PipelineAssessmentRecord | null, assessmentId: string) {
  return {
    revision_root_id: current?.revision_root_id ?? assessmentId,
    revision_number: current?.revision_number ?? 1,
    supersedes_assessment_id: current?.supersedes_assessment_id ?? null,
    referral_id: input.referralId,
    assessor_id: current?.assessor_id ?? input.assignedAssessor?.id ?? null,
    canonical_client_id: preserveCanonicalClientId(
      current?.canonical_client_id,
      input.canonicalClientId,
    ),
    resident_key: current?.resident_key ?? (input.residentKey?.trim() || null),
  };
}

function importedAssessmentLifecycle(current: PipelineAssessmentRecord | null): Pick<PipelineAssessmentRecord, "status" | "completed_at" | "schedule_status" | "started_at" | "signed_at" | "signed_by" | "signature_version" | "addenda"> {
  return {
    status: current?.signed_at ? "complete" : "needs_review",
    completed_at: current?.completed_at ?? null,
    schedule_status: current?.schedule_status ?? "unscheduled",
    started_at: current?.started_at ?? null,
    signed_at: current?.signed_at ?? null,
    signed_by: current?.signed_by ?? null,
    signature_version: current?.signature_version ?? 1,
    addenda: current?.addenda ?? [],
  };
}

function appendManualProvenance(
  provenance: PipelineAssessmentRecord["field_provenance"],
  key: AssessmentToolFieldKey,
  workbook?: AssessmentPatchInput["workbook_restore"],
) {
  appendProvenance(provenance, key, {
    source_field_key: `${workbook ? "workbook" : "manual"}.${key}`,
    source_file: workbook ? `Excel backup ${workbook.export_id}` : null,
    confidence: 1,
    review_status: "edited",
    source_page_no: null,
    evidence_url: workbook ? `workbook://${workbook.export_id}?exported=${encodeURIComponent(workbook.exported_at)}` : null,
  });
}

function acceptPendingProvenance(
  provenance: PipelineAssessmentRecord["field_provenance"],
) {
  const accepted: AssessmentToolFieldKey[] = [];
  for (const definition of assessmentToolFieldDefinitions) {
    const latest = provenance[definition.key]?.at(-1);
    if (latest?.review_status !== "pending") continue;
    appendProvenance(provenance, definition.key, { ...latest, review_status: "accepted" });
    accepted.push(definition.key);
  }
  return accepted;
}

function reviewPendingProvenance(
  provenance: PipelineAssessmentRecord["field_provenance"],
  reviews: NonNullable<AssessmentPatchInput["review_extraction"]>,
) {
  const reviewed: AssessmentToolFieldKey[] = [];
  for (const review of reviews) {
    const latest = provenance[review.field]?.at(-1);
    if (latest?.review_status !== "pending") continue;
    appendProvenance(provenance, review.field, {
      ...latest,
      review_status: review.action === "accept" ? "accepted" : "rejected",
    });
    reviewed.push(review.field);
  }
  return reviewed;
}

function assessmentSectionsForFields(fields: AssessmentToolFieldKey[]) {
  return fields
    .map(assessmentSectionForField)
    .filter((section): section is AssessmentToolSection => Boolean(section));
}

function assessmentPatchAuditAction(
  current: PipelineAssessmentRecord,
  patch: AssessmentPatchInput,
  nextStatus: PipelineAssessmentRecord["status"],
  acceptedFieldCount: number,
): AssessmentAuditAction {
  if (patch.post_send_review) return "assessment_supplemented";
  if (patch.signer) return "assessment_signed";
  if (patch.mark_started) return "assessment_started";
  if (patch.schedule) return assessmentScheduleAuditAction(patch.schedule);
  if (nextStatus !== "complete" && current.status === "complete") return "assessment_reopened";
  if (nextStatus === "complete" && current.status !== "complete") return "assessment_completed";
  if (acceptedFieldCount > 0) return "extraction_confirmed";
  if (patch.assigned_assessor !== undefined) return "assessment_assigned";
  return "assessment_updated";
}

function assessmentScheduleAuditAction(schedule: AssessmentScheduleUpdate): AssessmentAuditAction {
  if (schedule.status === "cancelled") return "assessment_cancelled";
  if (schedule.status === "no_show") return "assessment_no_show";
  if (schedule.status === "completed") return "assessment_interview_completed";
  if (schedule.status === "rescheduled") return "assessment_rescheduled";
  return "assessment_scheduled";
}

async function loadLocalAssessmentReferral(referralId: number) {
  const { getReferral } = await import("@/lib/pipeline/referral-store");
  return getReferral(referralId);
}

async function syncAssessmentReferralName(
  current: PipelineAssessmentRecord,
  candidate: PipelineAssessmentRecord,
  patch: AssessmentPatchInput,
  actor: AssessmentActor,
  options: AssessmentPatchOptions,
  transaction?: TransactionSql,
) {
  // Only an explicit correction writes through. Imports and unrelated answer
  // saves must never replace the workspace's identity with an old snapshot.
  if (patch.data?.resident_name === undefined || candidate.resident_name === current.resident_name) return;
  const { renameReferralFromAssessment } = await import("@/lib/pipeline/referral-store");
  const result = await renameReferralFromAssessment(
    current.referral_id, candidate.resident_name!, options.expectedReferralName ?? current.resident_name, actor, transaction,
  );
  if (!result) throw new Error("The client name could not be saved to the workspace.");
  return result;
}

async function syncLocalReferralWorkflow(
  assessment: PipelineAssessmentRecord,
  actor: AssessmentActor,
  action: AssessmentAuditAction,
) {
  if (action === "assessment_assigned") return;
  const referral = await loadLocalAssessmentReferral(assessment.referral_id);
  if (!referral) throw new Error("The assessment referral no longer exists.");
  if (referral.admissionDecision || ["approved_for_placement", "accepted", "admitted", "declined", "closed"].includes(referral.workflowStatus ?? "")) return;
  const { patchReferral } = await import("@/lib/pipeline/referral-store");
  const workflowStatus = getReferralWorkflowStatusAfterAssessment(assessment, action, referral.assessmentRecommendation?.assessmentId);
  if (referral.workflowStatus === workflowStatus) return;
  const result = await patchReferral(
    referral.id,
    { workflowStatus },
    referral.version,
    actor,
    { workflow: referral.sectionVersions?.workflow ?? 1 },
    { auditAction: action, auditReason: "Assessment lifecycle synchronized." },
  );
  if (!result?.ok) {
    throw new Error("The assessment was saved, but the referral workflow could not be updated.");
  }
}

async function syncPostgresReferralWorkflow(
  tx: TransactionSql,
  assessment: PipelineAssessmentRecord,
  actor: AssessmentActor,
  action: AssessmentAuditAction,
) {
  // Assessment mutations and recommendation saves hold the assessment row lock.
  // Read the recommendation inside that transaction before updating its projection.
  const recommendations = await tx<{ assessment_id: string }[]>`
    select assessment_id from pipeline.assessment_recommendations
    where referral_id = ${assessment.referral_id}
    order by recommended_at desc, recommendation_id desc limit 1
  `;
  const workflowStatus = getReferralWorkflowStatusAfterAssessment(assessment, action, recommendations[0]?.assessment_id);
  const rows = await tx<{ version: number; workflow_status: string }[]>`
    update pipeline.referrals
    set workflow_status = ${workflowStatus},
        version = version + 1,
        section_versions = jsonb_set(
          section_versions,
          '{workflow}',
          to_jsonb(coalesce((section_versions->>'workflow')::integer, 1) + 1)
        ),
        updated_by = ${actor.id},
        updated_by_name = ${actor.name},
        updated_at = now()
    where referral_id = ${assessment.referral_id}
      and workflow_status not in ('approved_for_placement', 'accepted', 'admitted', 'declined', 'closed')
      and not exists (select 1 from pipeline.admission_decisions where referral_id = ${assessment.referral_id})
      and workflow_status is distinct from ${workflowStatus}
    returning version, workflow_status
  `;
  if (!rows[0]) return;

  await tx`
    insert into pipeline.audit_events (
      entity_type, entity_id, action, actor_id, actor_name,
      from_version, to_version, changed_fields, metadata
    ) values (
      'referral', ${String(assessment.referral_id)}, ${action}, ${actor.id}, ${actor.name},
      ${rows[0].version - 1}, ${rows[0].version}, ${["workflowStatus"]},
      ${tx.json({ workflow_status: workflowStatus })}
    )
  `;
  await tx`
    update pipeline.store_revisions
    set revision = revision + 1, updated_at = now()
    where store_name in ('referrals', 'workflow')
  `;
}

async function importPostgresAssessmentExtraction(input: AssessmentImportInput): Promise<AssessmentMutation | null> {
  const fingerprint = mutationRequestFingerprint("assessment_import", `referral:${input.referralId}:assessment:${input.assessmentId ?? "new"}`, input.actor, input, input.replayRequest);
  const sql = getPipelineSql();
  return sql.begin(async (tx) => {
    if (input.mutationId) {
      await lockIdempotencyMutation(tx, "assessment_import", input.mutationId);
      const existing = await findIdempotentAssessment(tx, "assessment_import", input.mutationId, fingerprint);
      if (existing) return { ok: true, assessment: existing, revision: await getAssessmentRevisionInTransaction(tx) };
    }
    const current = input.assessmentId
      ? await getAssessmentInTransaction(tx, input.assessmentId, true)
      : null;
    if (input.assessmentId && !current) return null;
    if (current && current.referral_id !== input.referralId) return null;
    if (current && input.expectedVersion !== undefined && input.expectedVersion !== current.version) {
      return { ok: false, conflict: true, assessment: current };
    }
    if (isAssessmentFinalized(current)) throw new Error("This assessment was sent. Use Add note for later information.");

    const prepared = prepareAssessmentImport(input, current);
    const assessment = prepared.assessment;
    const assessmentId = assessment.assessment_id;

    if (current) {
      const updated = await updateAssessmentRow(tx, assessment, current.version);
      if (!updated) {
        const latest = await getAssessmentInTransaction(tx, assessmentId);
        return latest ? { ok: false, conflict: true, assessment: latest } : null;
      }
    } else {
      await insertAssessmentRow(tx, assessment);
    }
    await insertAssessmentProvenance(tx, assessmentId, assessment.field_provenance, current?.field_provenance);
    await insertAssessmentUnmapped(tx, assessmentId, prepared.newUnmappedFields);
    await writeAssessmentAudit(tx, assessment, "assessment_imported", input.actor, prepared.changedFields);
    await syncPostgresReferralWorkflow(tx, assessment, input.actor, "assessment_imported");
    if (input.mutationId) await saveAssessmentIdempotency(tx, "assessment_import", input.mutationId, assessmentId, fingerprint);
    const saved = await getAssessmentInTransaction(tx, assessmentId);
    if (!saved) throw new Error("The assessment could not be read after import.");
    return { ok: true, assessment: saved, revision: await bumpAssessmentRevision(tx) };
  });
}

async function addPostgresAssessmentAddendum(
  assessmentId: string,
  note: string,
  reasonCode: string,
  actor: AssessmentActor,
  expectedVersion: number,
  mutationId?: string,
  replayRequest?: MutationReplayRequest,
): Promise<AssessmentAddendumMutation | null> {
  const fingerprint = mutationRequestFingerprint("assessment_addendum", assessmentId, actor, { note, reasonCode, expectedVersion }, replayRequest);
  const sql = getPipelineSql();
  return sql.begin(async (tx) => {
    if (mutationId) {
      await lockIdempotencyMutation(tx, "assessment_addendum", mutationId);
      const rows = await tx<{ entity_id: string; request_fingerprint: string | null }[]>`
        select entity_id, request_fingerprint from pipeline.idempotency_keys
        where scope = 'assessment_addendum' and mutation_id = ${mutationId}
        limit 1
      `;
      if (rows[0]) {
        assertMutationReplayFingerprint(rows[0].request_fingerprint, fingerprint);
        const assessment = await getAssessmentInTransaction(tx, assessmentId);
        if (!assessment) return null;
        const addendum = assessment.addenda?.find((item) => item.addendum_id === rows[0].entity_id);
        return addendum
          ? { ok: true, assessment, addendum, revision: await getAssessmentRevisionInTransaction(tx) }
          : { ok: false, conflict: true, assessment };
      }
    }
    const current = await getAssessmentInTransaction(tx, assessmentId, true);
    if (!current) return null;
    if (current.version !== expectedVersion) return { ok: false, conflict: true, assessment: current };
    if (!isAssessmentFinalized(current)) {
      return {
        ok: false,
        blocked: true,
        assessment: current,
        blockers: [{ code: "assessment_packet_required", label: "Edit the assessment directly until it is signed and Meet the Client is sent." }],
      };
    }
    const rows = await tx<AssessmentAddendumRow[]>`
      insert into pipeline.assessment_addenda (
        assessment_id, note, reason_code, authored_by, authored_by_name
      ) values (
        ${assessmentId}, ${note}, ${reasonCode}, ${actor.id}, ${actor.name}
      )
      returning addendum_id, assessment_id, version, note, reason_code,
        authored_by, authored_by_name, created_at
    `;
    const updated = await tx<{ assessment_id: string }[]>`
      update pipeline.assessments
      set version = version + 1,
          updated_by = ${actor.id},
          updated_by_name = ${actor.name},
          updated_at = now()
      where assessment_id = ${assessmentId} and version = ${expectedVersion}
      returning assessment_id
    `;
    if (!updated[0]) throw new Error("The assessment changed while its addendum was being recorded.");
    await tx`
      insert into pipeline.audit_events (
        entity_type, entity_id, action, actor_id, actor_name,
        from_version, to_version, changed_fields, metadata
      ) values (
        'assessment', ${assessmentId}, 'assessment_addendum_added', ${actor.id}, ${actor.name},
        ${expectedVersion}, ${expectedVersion + 1}, ${[] as string[]},
        ${tx.json({ addendum_id: rows[0].addendum_id, reason_code: reasonCode })}
      )
    `;
    if (mutationId) await tx`
      insert into pipeline.idempotency_keys (scope, mutation_id, entity_type, entity_id, request_fingerprint)
      values ('assessment_addendum', ${mutationId}, 'addendum', ${rows[0].addendum_id}, ${fingerprint})
    `;
    const assessment = await getAssessmentInTransaction(tx, assessmentId);
    if (!assessment) throw new Error("The assessment could not be read after adding its addendum.");
    return {
      ok: true,
      assessment,
      addendum: mapAssessmentAddendumRow(rows[0]),
      revision: await bumpAssessmentRevision(tx),
    };
  });
}

async function getAssessmentInTransaction(
  tx: TransactionSql,
  assessmentId: string,
  forUpdate = false,
): Promise<PipelineAssessmentRecord | null> {
  const rows = forUpdate
    ? await tx<AssessmentRow[]>`
        select * from pipeline.assessments
        where assessment_id = ${assessmentId}
        for update
      `
    : await tx<AssessmentRow[]>`
        select * from pipeline.assessments
        where assessment_id = ${assessmentId}
        limit 1
      `;
  if (!rows[0]) return null;
  const assessmentIds = [assessmentId];
  const [provenance, unmapped, audits, addenda] = await Promise.all([
    tx<AssessmentProvenanceRow[]>`
      select assessment_id, field_key, source_field_key, source_file, source_page,
        confidence, evidence_blob_key, review_status
      from pipeline.assessment_field_provenance
      where assessment_id = any(${assessmentIds}::text[])
      order by created_at, provenance_id
    `,
    tx<AssessmentUnmappedRow[]>`
      select assessment_id, source_field_key, source_value, reason, source_file,
        source_page, confidence, evidence_blob_key, review_status
      from pipeline.assessment_unmapped_fields
      where assessment_id = any(${assessmentIds}::text[])
      order by created_at, unmapped_field_id
    `,
    tx<AssessmentAuditRow[]>`
      select audit_event_id, entity_id, action, actor_id, actor_name, changed_fields, created_at
      from pipeline.audit_events
      where entity_type = 'assessment' and entity_id = any(${assessmentIds}::text[])
      order by created_at, audit_event_id
    `,
    tx<AssessmentAddendumRow[]>`
      select addendum_id, assessment_id, version, note, reason_code,
        authored_by, authored_by_name, created_at
      from pipeline.assessment_addenda
      where assessment_id = any(${assessmentIds}::text[])
      order by created_at, addendum_id
    `,
  ]);
  return hydrateAssessmentRows(rows, { provenance, unmapped, audits, addenda })[0];
}

function assessmentRowSchedule(row: AssessmentRow) {
  return {
    scheduled_start_at: row.scheduled_start_at ? isoTimestamp(row.scheduled_start_at) : null,
    scheduled_duration_minutes: row.scheduled_duration_minutes === null ? null : Number(row.scheduled_duration_minutes),
    scheduled_method: normalizeScheduleMethod(row.scheduled_method),
    scheduled_location: row.scheduled_location,
    schedule_status: row.schedule_status ?? "unscheduled",
  };
}

function assessmentRowLifecycle(row: AssessmentRow) {
  return {
    completed_at: row.completed_at ? isoTimestamp(row.completed_at) : null,
    ...assessmentRowSchedule(row),
    started_at: row.started_at ? isoTimestamp(row.started_at) : null,
    signed_at: row.signed_at ? isoTimestamp(row.signed_at) : null,
    meet_client_sent_at: row.meet_client_sent_at ? isoTimestamp(row.meet_client_sent_at) : null,
    meet_client_sent_version: row.meet_client_sent_version ?? null,
    signed_by: row.signed_by && row.signed_by_name ? { id: row.signed_by, name: row.signed_by_name } : null,
    signature_version: Number(row.signature_version ?? 1),
  };
}

function hydrateAssessmentRows(rows: AssessmentRow[], relations: AssessmentRelations) {
  const indexed = indexAssessmentRelations(relations);
  return rows.map((row) => {
    const rawData = isPlainRecord(row.data) ? row.data as Partial<AssessmentToolData> : {};
    const data = pickAssessmentToolData({
      ...rawData,
      resident_number: row.resident_number ?? rawData.resident_number,
      assessment_date: sqlDate(row.assessment_date) ?? rawData.assessment_date,
      assessor: row.assessor_name ?? rawData.assessor,
    });
    const fieldProvenance: PipelineAssessmentRecord["field_provenance"] = {};
    for (const source of indexed.provenance.get(row.assessment_id) ?? []) {
      if (!knownAssessmentFieldKeys.has(source.field_key as AssessmentToolFieldKey)) continue;
      appendProvenance(fieldProvenance, source.field_key as AssessmentToolFieldKey, {
        source_field_key: source.source_field_key,
        source_file: source.source_file,
        confidence: Number(source.confidence ?? 0),
        review_status: source.review_status,
        source_page_no: source.source_page,
        evidence_url: source.evidence_blob_key,
      });
    }
    const unmappedFields = (indexed.unmapped.get(row.assessment_id) ?? [])
      .map(mapUnmappedAssessmentRow);
    const auditEvents = (indexed.audits.get(row.assessment_id) ?? [])
      .filter((item) => isAssessmentAuditAction(item.action))
      .map((item): AssessmentAuditEvent => ({
        event_id: item.audit_event_id,
        assessment_id: row.assessment_id,
        referral_id: Number(row.referral_id),
        action: item.action,
        actor_id: item.actor_id,
        actor_name: item.actor_name,
        changed_fields: item.changed_fields.filter((field) => knownAssessmentFieldKeys.has(field as AssessmentToolFieldKey)) as AssessmentToolFieldKey[],
        created_at: isoTimestamp(item.created_at),
      }))
      .slice(-maxAuditEventsPerAssessment);
    const addenda = (indexed.addenda.get(row.assessment_id) ?? []).map(mapAssessmentAddendumRow);
    return normalizeAssessmentRecord({
      ...data,
      assessment_id: row.assessment_id,
      revision_root_id: row.revision_root_id,
      revision_number: Number(row.revision_number),
      supersedes_assessment_id: row.supersedes_assessment_id,
      referral_id: Number(row.referral_id),
      assessor_id: row.assessor_id,
      canonical_client_id: row.canonical_client_id,
      resident_key: row.resident_key,
      status: row.status,
      ...assessmentRowLifecycle(row),
      addenda,
      version: Number(row.version),
      section_versions: normalizeAssessmentSectionVersions(row.section_versions),
      created_at: isoTimestamp(row.created_at),
      updated_at: isoTimestamp(row.updated_at),
      created_by: { id: row.created_by, name: row.created_by_name },
      updated_by: { id: row.updated_by, name: row.updated_by_name },
      field_provenance: fieldProvenance,
      unmapped_fields: unmappedFields,
      audit_events: auditEvents,
    });
  });
}

function indexAssessmentRelations(relations: AssessmentRelations): IndexedAssessmentRelations {
  return {
    provenance: groupRows(relations.provenance, (row) => row.assessment_id),
    unmapped: groupRows(relations.unmapped, (row) => row.assessment_id),
    audits: groupRows(relations.audits, (row) => row.entity_id),
    addenda: groupRows(relations.addenda, (row) => row.assessment_id),
  };
}

function mapAssessmentAddendumRow(row: AssessmentAddendumRow): AssessmentAddendum {
  return {
    addendum_id: row.addendum_id,
    assessment_id: row.assessment_id,
    version: Number(row.version),
    note: row.note,
    reason_code: row.reason_code,
    authored_by: row.authored_by,
    authored_by_name: row.authored_by_name,
    created_at: isoTimestamp(row.created_at),
  };
}

function groupRows<T>(rows: T[], keyFor: (row: T) => string) {
  const grouped = new Map<string, T[]>();
  for (const row of rows) {
    const key = keyFor(row);
    const group = grouped.get(key);
    if (group) group.push(row);
    else grouped.set(key, [row]);
  }
  return grouped;
}

async function insertAssessmentRow(tx: TransactionSql, assessment: PipelineAssessmentRecord) {
  await tx`
    insert into pipeline.assessments (
      assessment_id, revision_root_id, revision_number, supersedes_assessment_id,
      referral_id, canonical_client_id, resident_key, resident_number, assessment_date,
      assessor_id, assessor_name, status, data, version, completed_at,
      scheduled_start_at, scheduled_duration_minutes, scheduled_method, scheduled_location,
      schedule_status, started_at, signed_at, signed_by, signed_by_name, signature_version,
      section_versions, created_by, created_by_name, updated_by, updated_by_name, created_at, updated_at
    ) values (
      ${assessment.assessment_id}, ${assessment.revision_root_id ?? assessment.assessment_id},
      ${assessment.revision_number ?? 1}, ${assessment.supersedes_assessment_id ?? null},
      ${assessment.referral_id}, ${assessment.canonical_client_id}, ${assessment.resident_key},
      ${assessment.resident_number}, ${assessment.assessment_date}::date,
      ${assessment.assessor_id},
      ${assessment.assessor}, ${assessment.status},
      ${tx.json(pickAssessmentToolData(assessment))}, ${assessment.version}, ${assessment.completed_at}::timestamptz,
      ${assessment.scheduled_start_at ?? null}::timestamptz, ${assessment.scheduled_duration_minutes ?? null},
      ${assessment.scheduled_method ?? null}, ${assessment.scheduled_location ?? null},
      ${assessment.schedule_status ?? "unscheduled"}, ${assessment.started_at ?? null}::timestamptz,
      ${assessment.signed_at ?? null}::timestamptz, ${assessment.signed_by?.id ?? null},
      ${assessment.signed_by?.name ?? null}, ${assessment.signature_version ?? 1},
      ${tx.json(assessment.section_versions)},
      ${assessment.created_by.id}, ${assessment.created_by.name}, ${assessment.updated_by.id},
      ${assessment.updated_by.name}, ${assessment.created_at}::timestamptz, ${assessment.updated_at}::timestamptz
    )
  `;
}

async function updateAssessmentRow(
  tx: TransactionSql,
  assessment: PipelineAssessmentRecord,
  expectedVersion: number,
) {
  const rows = await tx<{ assessment_id: string }[]>`
    update pipeline.assessments
    set canonical_client_id = ${assessment.canonical_client_id},
        resident_key = ${assessment.resident_key},
        resident_number = ${assessment.resident_number},
        assessment_date = ${assessment.assessment_date}::date,
        assessor_id = ${assessment.assessor_id},
        assessor_name = ${assessment.assessor},
        status = ${assessment.status},
        data = ${tx.json(pickAssessmentToolData(assessment))},
        section_versions = ${tx.json(assessment.section_versions)},
        version = version + 1,
        completed_at = ${assessment.completed_at}::timestamptz,
        scheduled_start_at = ${assessment.scheduled_start_at ?? null}::timestamptz,
        scheduled_duration_minutes = ${assessment.scheduled_duration_minutes ?? null},
        scheduled_method = ${assessment.scheduled_method ?? null},
        scheduled_location = ${assessment.scheduled_location ?? null},
        schedule_status = ${assessment.schedule_status ?? "unscheduled"},
        started_at = ${assessment.started_at ?? null}::timestamptz,
        signed_at = ${assessment.signed_at ?? null}::timestamptz,
        signed_by = ${assessment.signed_by?.id ?? null},
        signed_by_name = ${assessment.signed_by?.name ?? null},
        signature_version = ${assessment.signature_version ?? 1},
        updated_by = ${assessment.updated_by.id},
        updated_by_name = ${assessment.updated_by.name},
        updated_at = ${assessment.updated_at}::timestamptz
    where assessment_id = ${assessment.assessment_id} and version = ${expectedVersion}
    returning assessment_id
  `;
  return Boolean(rows[0]);
}

async function insertAssessmentProvenance(
  tx: TransactionSql,
  assessmentId: string,
  next: PipelineAssessmentRecord["field_provenance"],
  previous: PipelineAssessmentRecord["field_provenance"] = {},
) {
  const rows = assessmentToolFieldDefinitions.flatMap((definition) => {
    const priorCount = previous[definition.key]?.length ?? 0;
    return (next[definition.key] ?? []).slice(priorCount).map((source) => ({
      assessment_id: assessmentId,
      field_key: definition.key,
      source_field_key: source.source_field_key,
      source_file: source.source_file,
      source_page: source.source_page_no,
      confidence: source.confidence,
      evidence_blob_key: source.evidence_url,
      review_status: source.review_status,
    }));
  });
  if (rows.length === 0) return;
  await tx`
    insert into pipeline.assessment_field_provenance ${tx(
      rows,
      "assessment_id",
      "field_key",
      "source_field_key",
      "source_file",
      "source_page",
      "confidence",
      "evidence_blob_key",
      "review_status",
    )}
  `;
}

async function insertAssessmentUnmapped(
  tx: TransactionSql,
  assessmentId: string,
  fields: UnmappedAssessmentField[],
) {
  if (fields.length === 0) return;
  const rows = fields.map((field) => ({
    assessment_id: assessmentId,
    source_field_key: field.source_field_key,
    source_value: JSON.stringify(field.value),
    reason: field.reason ?? "unmapped",
    source_file: field.source_file,
    source_page: field.source_page_no,
    confidence: field.confidence,
    evidence_blob_key: field.evidence_url,
    review_status: field.review_status,
  }));
  await tx`
    insert into pipeline.assessment_unmapped_fields ${tx(
      rows,
      "assessment_id",
      "source_field_key",
      "source_value",
      "reason",
      "source_file",
      "source_page",
      "confidence",
      "evidence_blob_key",
      "review_status",
    )}
  `;
}

async function writeAssessmentAudit(
  tx: TransactionSql,
  assessment: PipelineAssessmentRecord,
  action: AssessmentAuditAction,
  actor: AssessmentActor,
  changedFields: AssessmentToolFieldKey[],
) {
  await tx`
    insert into pipeline.audit_events (
      entity_type, entity_id, action, actor_id, actor_name,
      from_version, to_version, changed_fields, after_values
    ) values (
      'assessment', ${assessment.assessment_id}, ${action}, ${actor.id}, ${actor.name},
      ${assessment.version > 1 ? assessment.version - 1 : null}, ${assessment.version}, ${changedFields},
      ${tx.json({ status: assessment.status })}
    )
  `;
}

async function lockIdempotencyMutation(tx: TransactionSql, scope: string, mutationId: string) {
  await tx`select pg_advisory_xact_lock(hashtextextended(${`${scope}:${mutationId}`}, 0))`;
}

async function findIdempotentAssessment(tx: TransactionSql, scope: string, mutationId: string, fingerprint: string) {
  const rows = await tx<{ entity_id: string; request_fingerprint: string | null }[]>`
    select entity_id, request_fingerprint from pipeline.idempotency_keys
    where scope = ${scope} and mutation_id = ${mutationId}
    limit 1
  `;
  if (!rows[0]) return null;
  assertMutationReplayFingerprint(rows[0].request_fingerprint, fingerprint);
  const assessment = await getAssessmentInTransaction(tx, rows[0].entity_id);
  if (!assessment) throw new MutationReplayConflictError();
  return assessment;
}

async function saveAssessmentIdempotency(
  tx: TransactionSql,
  scope: string,
  mutationId: string,
  assessmentId: string,
  fingerprint: string,
) {
  await tx`
    insert into pipeline.idempotency_keys (scope, mutation_id, entity_type, entity_id, request_fingerprint)
    values (${scope}, ${mutationId}, 'assessment', ${assessmentId}, ${fingerprint})
    on conflict (scope, mutation_id) do nothing
  `;
}

async function getPostgresAssessmentRevision() {
  const sql = getPipelineSql();
  const rows = await sql<{ revision: number | string }[]>`
    select revision from pipeline.store_revisions where store_name = 'assessments'
  `;
  return Number(rows[0]?.revision ?? 0);
}

async function getAssessmentRevisionInTransaction(tx: TransactionSql) {
  const rows = await tx<{ revision: number | string }[]>`
    select revision from pipeline.store_revisions where store_name = 'assessments'
  `;
  return Number(rows[0]?.revision ?? 0);
}

async function bumpAssessmentRevision(tx: TransactionSql) {
  const rows = await tx<{ revision: number | string }[]>`
    update pipeline.store_revisions
    set revision = revision + 1, updated_at = now()
    where store_name = 'assessments'
    returning revision
  `;
  return Number(rows[0]?.revision ?? 0);
}

function mapUnmappedAssessmentRow(row: AssessmentUnmappedRow): UnmappedAssessmentField {
  const reason = ["conflict", "invalid", "rejected", "unmapped"].includes(row.reason)
    ? row.reason as NonNullable<UnmappedAssessmentField["reason"]>
    : "unmapped";
  return {
    source_field_key: row.source_field_key,
    source_file: row.source_file,
    confidence: Number(row.confidence ?? 0),
    review_status: row.review_status,
    source_page_no: row.source_page,
    evidence_url: row.evidence_blob_key,
    value: jsonScalarToString(row.source_value),
    reason,
  };
}

function jsonScalarToString(value: unknown) {
  if (value === null || value === undefined) return null;
  return typeof value === "string" ? value : JSON.stringify(value);
}

function isAssessmentAuditAction(value: string): value is AssessmentAuditAction {
  return [
    "assessment_created",
    "assessment_assigned",
    "assessment_imported",
    "assessment_updated",
    "extraction_confirmed",
    "assessment_completed",
    "assessment_reopened",
    "assessment_scheduled",
    "assessment_rescheduled",
    "assessment_cancelled",
    "assessment_no_show",
    "assessment_interview_completed",
    "assessment_started",
    "assessment_signed",
    "assessment_supplemented",
    "assessment_revision_created",
    "assessment_addendum_added",
  ].includes(value);
}

function sqlDate(value: Date | string | null) {
  if (!value) return null;
  // The PostgreSQL driver can return a Date from another JavaScript realm.
  return typeof value === "string" ? value.slice(0, 10) : value.toISOString().slice(0, 10);
}

function isoTimestamp(value: Date | string) {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toISOString();
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function mergeImportedData(
  base: AssessmentToolData,
  incoming: AssessmentToolData,
  incomingProvenance: Partial<Record<AssessmentToolFieldKey, AssessmentFieldProvenance[]>>,
  incomingUnmapped: UnmappedAssessmentField[],
) {
  const data = pickAssessmentToolData(base);
  const fieldProvenance: Partial<Record<AssessmentToolFieldKey, AssessmentFieldProvenance[]>> = {};
  const unmappedFields = incomingUnmapped.map((field) => ({ ...field, reason: field.reason ?? "unmapped" as const }));

  for (const definition of assessmentToolFieldDefinitions) {
    const key = definition.key;
    const value = incoming[key];
    const provenance = incomingProvenance[key] ?? [];
    if (!hasValue(value)) continue;
    if (key === "assessor") {
      for (const source of provenance) {
        unmappedFields.push({ ...source, value: serializeAssessmentValue(value), reason: "unmapped" });
      }
      continue;
    }
    if (!hasValue(base[key]) || sameValue(base[key], value)) {
      assignValue(data, key, value);
      if (provenance.length > 0) fieldProvenance[key] = provenance;
      continue;
    }

    for (const source of provenance) {
      unmappedFields.push({ ...source, value: serializeAssessmentValue(value), reason: "conflict" });
    }
  }

  for (const contextKey of ["source_file", "match_confidence", "extraction_date"] as const) {
    if (hasValue(incoming[contextKey])) assignValue(data, contextKey, incoming[contextKey]);
  }
  return { data, fieldProvenance, unmappedFields };
}

function normalizeAssessmentRecord(value: PipelineAssessmentRecord): PipelineAssessmentRecord {
  const data = pickAssessmentToolData(value);
  return {
    ...value,
    ...data,
    revision_root_id: value.revision_root_id?.trim() || value.assessment_id,
    revision_number: Number.isInteger(value.revision_number) && Number(value.revision_number) > 0
      ? Number(value.revision_number)
      : 1,
    supersedes_assessment_id: value.supersedes_assessment_id?.trim() || null,
    assessor_id: value.assessor_id?.trim() || null,
    version: Number.isInteger(value.version) && value.version > 0 ? value.version : 1,
    section_versions: normalizeAssessmentSectionVersions(value.section_versions),
    canonical_client_id: value.canonical_client_id?.trim() || null,
    resident_key: value.resident_key?.trim() || null,
    status: ["draft", "needs_review", "complete"].includes(value.status) ? value.status : "draft",
    completed_at: value.completed_at ?? null,
    scheduled_start_at: value.scheduled_start_at ?? null,
    scheduled_duration_minutes: value.scheduled_duration_minutes ?? null,
    scheduled_method: normalizeScheduleMethod(value.scheduled_method),
    scheduled_location: value.scheduled_location?.trim() || null,
    schedule_status: value.schedule_status ?? "unscheduled",
    started_at: value.started_at ?? null,
    signed_at: value.signed_at ?? null,
    signed_by: value.signed_by ?? null,
    signature_version: Number.isInteger(value.signature_version) && Number(value.signature_version) > 0
      ? Number(value.signature_version)
      : 1,
    addenda: Array.isArray(value.addenda) ? value.addenda : [],
    field_provenance: value.field_provenance ?? {},
    unmapped_fields: Array.isArray(value.unmapped_fields) ? value.unmapped_fields.slice(-1_000) : [],
    audit_events: Array.isArray(value.audit_events) ? value.audit_events.slice(-maxAuditEventsPerAssessment) : [],
  };
}

function normalizeScheduleMethod(method: unknown): PipelineAssessmentRecord["scheduled_method"] {
  if (method === "video" || method === "zoom") return "zoom";
  if (method === "in_person" || method === "phone" || method === "record_review") return method;
  return null;
}

function assessmentMonthRange(month: string) {
  const match = /^(\d{4})-(\d{2})$/.exec(month);
  const year = Number(match?.[1]);
  const monthIndex = Number(match?.[2]) - 1;
  if (!match || year < 2000 || year > 2200 || monthIndex < 0 || monthIndex > 11) {
    throw new Error("month must use YYYY-MM.");
  }
  return {
    start: new Date(Date.UTC(year, monthIndex, 1)).toISOString(),
    end: new Date(Date.UTC(year, monthIndex + 1, 1)).toISOString(),
  };
}

function assessmentCompletionReport(
  month: string,
  range: { start: string; end: string },
  rows: AssessmentCompletionReport["rows"],
): AssessmentCompletionReport {
  const sorted = [...rows].sort((left, right) =>
    right.completed_assessments - left.completed_assessments
      || left.assessor_name.localeCompare(right.assessor_name)
      || (left.assessor_id ?? "").localeCompare(right.assessor_id ?? ""));
  return {
    month,
    period_start: range.start,
    period_end: range.end,
    total_completed: sorted.reduce((total, row) => total + row.completed_assessments, 0),
    rows: sorted,
    generated_at: new Date().toISOString(),
  };
}

function elapsedMinutes(startedAt: string | null | undefined, signedAt: string) {
  if (!startedAt) return null;
  const elapsed = Date.parse(signedAt) - Date.parse(startedAt);
  return Number.isFinite(elapsed) && elapsed >= 0 ? Math.round(elapsed / 60_000) : null;
}

function isAssessmentRecord(value: unknown): value is PipelineAssessmentRecord {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<PipelineAssessmentRecord>;
  return typeof candidate.assessment_id === "string" && Number.isInteger(candidate.referral_id) && typeof candidate.created_at === "string";
}

function safeMutationMap(value: Record<string, string> | undefined) {
  return new Map(Object.entries(value ?? {}).filter(([key, id]) => Boolean(key) && typeof id === "string"));
}

function mergeProvenance(
  current: PipelineAssessmentRecord["field_provenance"],
  incoming: PipelineAssessmentRecord["field_provenance"],
) {
  const merged = cloneProvenance(current);
  for (const definition of assessmentToolFieldDefinitions) {
    const values = incoming[definition.key];
    if (values?.length) merged[definition.key] = [...(merged[definition.key] ?? []), ...values];
  }
  return merged;
}

function cloneProvenance(provenance: PipelineAssessmentRecord["field_provenance"]) {
  return Object.fromEntries(
    Object.entries(provenance).map(([key, values]) => [key, values?.map((value) => ({ ...value }))]),
  ) as PipelineAssessmentRecord["field_provenance"];
}

function appendProvenance(
  provenance: PipelineAssessmentRecord["field_provenance"],
  key: AssessmentToolFieldKey,
  value: AssessmentFieldProvenance,
) {
  provenance[key] = [...(provenance[key] ?? []), value];
}

function createAuditEvent(
  assessmentId: string,
  referralId: number,
  action: AssessmentAuditAction,
  actor: AssessmentActor,
  changedFields: AssessmentToolFieldKey[],
): AssessmentAuditEvent {
  return {
    event_id: `aud_${randomUUID()}`,
    assessment_id: assessmentId,
    referral_id: referralId,
    action,
    actor_id: actor.id,
    actor_name: actor.name,
    changed_fields: changedFields,
    created_at: new Date().toISOString(),
  };
}

function appendAuditEvent(events: AssessmentAuditEvent[], event: AssessmentAuditEvent) {
  return [...events, event].slice(-maxAuditEventsPerAssessment);
}

function assignValue(
  data: AssessmentToolData,
  key: AssessmentToolFieldKey,
  value: AssessmentToolData[AssessmentToolFieldKey],
) {
  assignAssessmentToolValue(data, key, value);
}

function sameValue(left: AssessmentToolData[AssessmentToolFieldKey], right: AssessmentToolData[AssessmentToolFieldKey]) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function hasValue(value: AssessmentToolData[AssessmentToolFieldKey]) {
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === "string") return value.trim().length > 0;
  if (value && typeof value === "object") return Object.keys(value).length > 0;
  return value !== null;
}

function serializeAssessmentValue(value: AssessmentToolData[AssessmentToolFieldKey]) {
  if (Array.isArray(value)) return JSON.stringify(value);
  if (value && typeof value === "object") return JSON.stringify(value);
  return value === null ? null : String(value);
}

function compareAssessments(left: PipelineAssessmentRecord, right: PipelineAssessmentRecord) {
  return right.updated_at.localeCompare(left.updated_at) ||
    right.assessment_id.localeCompare(left.assessment_id);
}

function normalize(value: string) {
  return value.trim().toLowerCase();
}

function clampPageSize(value: number | undefined) {
  if (!Number.isFinite(value)) return 100;
  return Math.min(maxPageSize, Math.max(1, Math.floor(value as number)));
}

function isMissingFile(error: unknown) {
  return Boolean(error && typeof error === "object" && "code" in error && (error as { code?: string }).code === "ENOENT");
}

function importedAssessmentRevision(current: PipelineAssessmentRecord | null, changedFields: AssessmentToolFieldKey[], actor: PipelineAssessmentRecord["created_by"], now: string) {
  return {
    version: current ? current.version + 1 : 1,
    section_versions: incrementAssessmentSectionVersions(
      current?.section_versions ?? defaultAssessmentSectionVersions(),
      assessmentSectionsForFields(changedFields),
    ),
    created_at: current?.created_at ?? now,
    updated_at: now,
    created_by: current?.created_by ?? actor,
    updated_by: actor,
  };
}
