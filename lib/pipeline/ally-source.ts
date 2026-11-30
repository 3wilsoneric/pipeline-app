import "server-only";

import { buildAssessmentContext, assessmentContextDefinitions, pipelineAssessmentDefinition } from "@/lib/assessment/assessment-context";
import { getAssessment, getAssessmentStoreRevision, listAssessments } from "@/lib/assessment/assessment-store";
import { readPacketFields } from "@/lib/extraction/extraction-service";
import { readReferralDocumentPage } from "@/lib/extraction/document-text";
import { listCommunicationPackets } from "@/lib/notifications/admission-packet-store";
import { listClientNotes } from "./client-notes-store";
import { listReferralContacts } from "./contact-store";
import { getHistoricalProfile } from "./historical-profile-store";
import { getReferralActivitySnapshot } from "./referral-activity";
import { getReferral, getReferralStoreRevision, listReferralFiles, listReferrals, type ReferralListOptions } from "./referral-store";
import { getReferralWorkflowSnapshot } from "./workflow-store";
import { assumedAdmissionDate, getPlannedAdmissionDate } from "./admission-lifecycle";
import { admissionConfirmationBlocker, DUE_AWAITING_CENSUS_LABEL, type AdmissionConfirmationBlocker } from "./admission-confirmation";
import { loadAdmissionConfirmationBlockers } from "./admission-confirmation-blockers";
import { listResidentLinks } from "./resident-link-store";
import type { Referral } from "./referral-types";

const views = {
  catalog: "Available source-owned reads. These operations cannot edit, sign, send or admit.",
  directory: "Workspace search across all active, historical and archived referrals, excluding trash. Active is a workspace storage state, not awaiting admission. Admission definition: an admission is actualAdmissionDate only (ElderMark census match or explicit staff confirmation). assumedAdmissionDate is a due accepted plan and plannedAdmissionDate (legacy admissionDate) is a plan; neither is ever an admission. An assumed referral has admissionStatus 'Due — awaiting census confirmation' and confirmationBlocker {code,label}: the daily census check's first unmet rule (read-time, not persisted). placementCancelled excludes the move-in from all three. For current accepted or declined cohorts, use workspaceStatus active and decisionOutcome accepted or declined; these filters apply before totals and pagination. decisionAt is the current recorded decision timestamp, not workspace age; null means unrecorded. workspacePath opens the existing referral. query searches the native directory; community, owner and month are optional filters. Follow next_cursor with the same filters and sourceRevision; one person may have several referral episodes.",
  workspace: "Current full workflow: referral, requirements, decisions, reviews, recommendation and linked assessment ID. Separate source reads are not an atomic historical snapshot.",
  "workspace-review": "Review one to six explicit referralIds together. Returns identity, full requirements, decision/recommendation/reviews, assessment state, referral note, assessment note fields and all persisted note blocks without duplicate checklist copies. Current records, not an atomic historical cohort. This does not read clinical answers, documents, communications or imported ALLO history; use those readers when relevant. Follow response-size paging before treating all requested records as inspected.",
  assessments: "Assessment records for one referral, including drafts and revisions. Follow next_cursor with sourceRevision. Use assessment to open a returned assessmentId with question definitions and answer provenance.",
  "assessment-review": "Review assessment answers across workspaces in batches. fields selects exact question keys; query searches question labels/keys, not people. Optional community and owner filter the linked referral. Optional from/through are inclusive ISO timestamps on dateField (created_at, completed_at or scheduled_start_at). Follow next_cursor with sourceRevision and referralRevision until complete; scanned counts are not matching-population totals. Trash is excluded. Missing answers and drafts remain explicit.",
  assessment: "Full assessment, source-owned question definitions, visibility, required fields, unanswered values, provenance, schedule, signature, addenda and audit.",
  notes: "All persisted note blocks for this referral. Older topic blocks may be archived; the unified block is the current editor. Preserve block keys, versions and authorship.",
  files: "Native file metadata for this referral, including category, processing status and source IDs. Follow next_cursor. File presence is not proof that its content was read.",
  document: "Read one actual document page by documentId from files. Supply page (default 1), then documentHash and nextPage for continuation. PDF text or local OCR; source errors are explicit. This is page evidence, not a whole-document summary.",
  communications: "Retained Meet the Client communications, including draft/submitted state, message, selected attachment metadata and delivery audit. Follow next_cursor. Submitted is not proof of recipient delivery. Legacy Outlook/link packets are outside this owner.",
  extraction: "The referral packet's retained extracted fields, candidates, reviewed values and bounded review history. This is not the full original document text.",
  imported: "Retained imported ALLO canvas text and historical assessment candidates. Imported values are source observations, not automatically verified current answers.",
  contacts: "Contacts linked to this referral, with relationship and source information.",
  "resident-links": "Identity links from Pipeline clients and referrals to the Platform resident key <ElderMark facility>:<ElderMark resident number>. Default status confirmed (census-reconciled or staff-reviewed); candidate and rejected links are not identity. Keys and match provenance only, never names. Filter by residentKey, referralId or clientId; follow next_cursor. A client without a link is unlinked, not absent from the census.",
  activity: "Native recent workspace activity, at most 100 events; this is partial history, never a whole-population activity count.",
} as const;
type View = keyof typeof views;
type Input = { view: View; referralId?: number; referralIds?: number[]; assessmentId?: string; query?: string; community?: string; owner?: string;
  month?: string; workspaceStatus?: ReferralListOptions["workspaceStatus"]; decisionOutcome?: ReferralListOptions["decisionOutcome"]; cursor?: string; sourceRevision?: number;
  documentId?: string; page?: number; documentHash?: string; fields?: string[];
  from?: string; through?: string; dateField?: "created_at" | "completed_at" | "scheduled_start_at"; referralRevision?: number;
  status?: "confirmed" | "candidate" | "rejected"; residentKey?: string; clientId?: string };

// Match the existing operations snapshot without changing any admission record.
// Assumed arrival and confirmed arrival must remain separate source facts.
// confirmationBlocker explains, with the daily census check's own rules, why an
// assumed arrival is still unconfirmed; it is null for every other referral.
type Blockers = Map<number, AdmissionConfirmationBlocker>;
function admissionProjection(referral: Referral, now: Date, blockers: Blockers) {
  const assumed = assumedAdmissionDate(referral,now);
  return {plannedAdmissionDate:getPlannedAdmissionDate(referral) || null,
    actualAdmissionDate:referral.actualAdmissionDate ?? null,
    assumedAdmissionDate:assumed,
    admissionStatus:assumed ? DUE_AWAITING_CENSUS_LABEL : null,
    confirmationBlocker:assumed ? blockers.get(referral.id) ?? admissionConfirmationBlocker("census_unavailable") : null,
    decisionOutcome:referral.admissionDecision?.outcome ?? null,
    decisionAt:referral.admissionDecision?.decidedAt ?? null,
    placementCancelled:Boolean(referral.placementCancellation),
    placementCancelledAt:referral.placementCancellation?.cancelledAt ?? null};
}

export class AllySourceError extends Error {
  constructor(message: string, public readonly status = 400) { super(message); }
}

export function parseAllySourceInput(value: unknown): Input {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new AllySourceError("Choose a source read.");
  const input = value as Record<string, unknown>;
  const view = input.view ?? "catalog";
  if (typeof view !== "string" || !Object.hasOwn(views, view)) throw new AllySourceError("Choose a catalog view.");
  const allowed = view === "catalog" ? ["view"] : view === "resident-links" ? ["view", "status", "residentKey", "referralId", "clientId", "cursor"] : view === "workspace-review" ? ["view", "referralIds"] : view === "assessment-review"
    ? ["view", "fields", "query", "community", "owner", "from", "through", "dateField", "cursor", "sourceRevision", "referralRevision"] : view === "directory"
    ? ["view", "query", "community", "owner", "month", "workspaceStatus", "decisionOutcome", "cursor", "sourceRevision"]
    : view === "assessment" ? ["view", "referralId", "assessmentId"]
    : view === "document" ? ["view", "referralId", "documentId", "page", "documentHash"]
    : ["view", "referralId", ...(["files", "assessments", "communications"].includes(view) ? ["cursor"] : []), ...(view === "assessments" ? ["sourceRevision"] : [])];
  if (Object.keys(input).some(key => !allowed.includes(key))) throw new AllySourceError("Unsupported source parameter.");
  if (input.decisionOutcome !== undefined && !["accepted", "declined"].includes(String(input.decisionOutcome))) throw new AllySourceError("Choose an accepted or declined decision.");
  if (view === "resident-links") {
    if (input.status !== undefined && !["confirmed", "candidate", "rejected"].includes(String(input.status))) throw new AllySourceError("Choose a link status: confirmed, candidate or rejected.");
    if (input.residentKey !== undefined && (typeof input.residentKey !== "string" || !/^\d{1,6}:[A-Za-z0-9_-]{1,40}$/.test(input.residentKey))) throw new AllySourceError("residentKey is <facility>:<resident number>.");
    if (input.clientId !== undefined && (typeof input.clientId !== "string" || !/^[A-Za-z0-9_.:-]{1,120}$/.test(input.clientId))) throw new AllySourceError("Choose a Pipeline clientId.");
    if (input.referralId !== undefined && (!Number.isSafeInteger(input.referralId) || Number(input.referralId) < 1)) throw new AllySourceError("Choose a referralId.");
    if (input.cursor !== undefined && (typeof input.cursor !== "string" || input.cursor.length > 500)) throw new AllySourceError("Continue with next_cursor.");
  }
  if (!["catalog", "directory", "assessment-review", "workspace-review", "resident-links"].includes(view) && (!Number.isSafeInteger(input.referralId) || Number(input.referralId) < 1)) {
    throw new AllySourceError("Choose a valid referralId from the directory.");
  }
  if (view === "workspace-review" && (!Array.isArray(input.referralIds) || !input.referralIds.length || input.referralIds.length > 6 || new Set(input.referralIds).size !== input.referralIds.length || input.referralIds.some(id => !Number.isSafeInteger(id) || id < 1))) throw new AllySourceError("Choose one to six distinct referralIds from the cohort.");
  for (const key of ["query", "community", "owner", "month", "workspaceStatus", "cursor", "assessmentId"]) {
    if (input[key] !== undefined && (typeof input[key] !== "string" || !input[key].trim() || input[key].length > (key === "cursor" ? 2048 : 200) || input[key].includes("\0"))) {
      throw new AllySourceError(`Invalid ${key}.`);
    }
  }
  if (view === "assessment-review") {
    const keys = new Set(assessmentContextDefinitions().fields.map(field => String(field.key)));
    if (input.fields !== undefined && (!Array.isArray(input.fields) || !input.fields.length || input.fields.length > 12 || new Set(input.fields).size !== input.fields.length || input.fields.some(key => typeof key !== "string" || !keys.has(key)))) throw new AllySourceError("Choose up to twelve question keys from the assessment catalog.");
    if (input.dateField !== undefined && !["created_at", "completed_at", "scheduled_start_at"].includes(String(input.dateField))) throw new AllySourceError("Choose an assessment date field.");
    for (const key of ["from", "through"]) if (input[key] !== undefined && (typeof input[key] !== "string" || !/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(input[key]) || !Number.isFinite(Date.parse(input[key])))) throw new AllySourceError("Use an ISO timestamp with timezone for the date range.");
    if ((input.from || input.through) && !input.dateField) throw new AllySourceError("Choose the date field for the cohort.");
    if (input.from && input.through && Date.parse(String(input.from)) > Date.parse(String(input.through))) throw new AllySourceError("Choose an ordered date range.");
    if (input.referralRevision !== undefined && (!Number.isSafeInteger(input.referralRevision) || Number(input.referralRevision)<0)) throw new AllySourceError("Invalid referralRevision.");
    if (input.cursor && (input.sourceRevision === undefined || input.referralRevision === undefined)) throw new AllySourceError("Continue with both sourceRevision and referralRevision.");
  }
  if (view === "assessment" && (typeof input.assessmentId !== "string" || !/^[a-zA-Z0-9_-]{1,100}$/.test(input.assessmentId))) throw new AllySourceError("Choose an assessmentId from this referral.");
  if (view === "document") {
    if (typeof input.documentId !== "string" || !/^[a-zA-Z0-9_-]{1,100}$/.test(input.documentId)) throw new AllySourceError("Choose a documentId from files.");
    if (input.page !== undefined && (!Number.isSafeInteger(input.page) || Number(input.page) < 1)) throw new AllySourceError("Choose a positive page number.");
    if (input.documentHash !== undefined && (typeof input.documentHash !== "string" || !/^[a-f0-9]{64}$/.test(input.documentHash))) throw new AllySourceError("Invalid documentHash.");
    if (Number(input.page ?? 1) > 1 && !input.documentHash) throw new AllySourceError("Continue with the documentHash from page one.");
  }
  if (input.workspaceStatus !== undefined && !["active", "historical", "archived", "all"].includes(String(input.workspaceStatus))) throw new AllySourceError("Invalid workspaceStatus.");
  if (input.month !== undefined && !/^\d{4}-(0[1-9]|1[0-2])$/.test(String(input.month))) throw new AllySourceError("Choose a YYYY-MM month.");
  if (input.sourceRevision !== undefined && (!Number.isSafeInteger(input.sourceRevision) || Number(input.sourceRevision) < 0)) throw new AllySourceError("Invalid sourceRevision.");
  if (["directory", "assessments"].includes(view) && input.cursor && input.sourceRevision === undefined) throw new AllySourceError("Continue with the sourceRevision from the first page.");
  return { ...input, view } as Input;
}

export async function readAllyPipelineSource(value: unknown) {
  const input = parseAllySourceInput(value);
  const readAt = new Date();
  // Census inputs are read only when a returned referral is actually assumed.
  const blockersFor = async (referrals: Referral[]): Promise<Blockers> =>
    referrals.some(referral => assumedAdmissionDate(referral,readAt)) ? loadAdmissionConfirmationBlockers(readAt) : new Map();
  let data: unknown;
  let complete = true;
  if (input.view === "catalog") {
    data = { views: Object.entries(views).map(([view, description]) => ({ view, description })), assessmentDefinition: pipelineAssessmentDefinition,
      assessmentQuestions: assessmentContextDefinitions().fields.map(field => ({key:field.key, label:field.label, section:field.section})),
      limits: { workspaceReviewBatch:6, assessmentReviewPage:20, directoryPage: 20, assessmentsPage: 20, filesPage: 20, activityEvents: 100 },
      gaps: ["original-document-bytes-not-returned", "complete-activity-history", "legacy-outlook-link-communications", "deleted-workspaces"],
      parameters: { residentLinks:["status","residentKey","referralId","clientId","cursor"], workspaceReview:["referralIds"], directory: ["query", "community", "owner", "month", "workspaceStatus", "decisionOutcome", "cursor", "sourceRevision"],
        perReferral: "referralId required; assessment also requires assessmentId; files and assessments accept cursor" } };
  } else if (input.view === "workspace-review") {
    const records = [];
    for (let start=0;start<input.referralIds!.length;start+=3) {
      records.push(...await Promise.all(input.referralIds!.slice(start,start+3).map(async referralId => {
        const referral=await getReferral(referralId);
        if(!referral)throw new AllySourceError("A requested workspace is unavailable. Refresh the cohort.",404);
        const workflow=await getReferralWorkflowSnapshot(referralId);
        if(!workflow || workflow.referral.id!==referralId)throw new AllySourceError("Workspace changed during this read.",409);
        const {assessmentData}=workflow.context;
        const assessment=Object.fromEntries(Object.entries(workflow.context).filter(([key])=>
          !["assessmentData","requirements","decision","recommendation","review"].includes(key)));
        const identityKeys=["id","version","clientId","name","community","owner","ownerId","stage","workflowStatus","workspaceStatus","date","createdAt","updatedAt","plannedAdmissionDate","actualAdmissionDate","admissionDate"] as const;
        return {referralId,referral:{...Object.fromEntries(identityKeys.map(key=>[key,workflow.referral[key] ?? null])),...admissionProjection(workflow.referral,readAt,await blockersFor([workflow.referral]))},
          requirements:workflow.work_items,decision:workflow.decision,recommendation:workflow.recommendation,review:workflow.review,reviews:workflow.reviews,assessment,
          notes:{referral:workflow.referral.note ?? null,
            assessment:assessmentData ? Object.fromEntries(Object.entries(assessmentData).filter(([key])=>key.endsWith("_notes"))) : null,
            blocks:await listClientNotes(referralId)}};
      })));
    }
    data={requestedReferralIds:input.referralIds,records,
      coverage:"All requested workspace projections. Notes retain original field/block identities and versions. Checklist gaps are recorded workflow states, not documented causes of delay. Source responses are current reads, not an atomic historical snapshot. Clinical answers, documents, communications and imported history require their corresponding reads."};
  } else if (input.view === "assessment-review") {
    const referralRevision = await getReferralStoreRevision();
    if (input.referralRevision !== undefined && input.referralRevision !== referralRevision) throw new AllySourceError("Workspaces changed. Restart this review.",409);
    const assessmentRevision = await getAssessmentStoreRevision();
    if (input.sourceRevision !== undefined && input.sourceRevision !== assessmentRevision) throw new AllySourceError("Assessments changed. Restart this review.",409);
    const page = await listAssessments({limit:20,cursor:input.cursor,dateField:input.dateField,from:input.from,through:input.through});
    if (assessmentRevision !== page.revision) throw new AllySourceError("Assessments changed. Restart this review.",409);
    const records = [];
    for (let start=0; start<page.assessments.length; start+=3) {
      const batch = await Promise.all(page.assessments.slice(start,start+3).map(async assessment => {
        const referral = await getReferral(assessment.referral_id);
        if (!referral || input.community && referral.community !== input.community || input.owner && referral.owner !== input.owner) return null;
        const when = input.dateField ? assessment[input.dateField] : null;
        if ((input.from || input.through) && (!when || !Number.isFinite(Date.parse(when)) || input.from && Date.parse(when)<Date.parse(input.from) || input.through && Date.parse(when)>Date.parse(input.through))) return null;
        const context = buildAssessmentContext(assessment);
        const fields = context.fields.filter(field => (!input.fields || input.fields.includes(field.definition.key)) &&
          (!input.query || `${field.definition.key} ${field.definition.label}`.toLowerCase().includes(input.query.toLowerCase())));
        return {referralId:referral.id, name:referral.name, community:referral.community, owner:referral.owner,
          assessmentId:assessment.assessment_id, version:assessment.version, status:assessment.status,
          assessmentType:pipelineAssessmentDefinition.type, plannedInterviewMethod:assessment.scheduled_method ?? null,
          createdAt:assessment.created_at, completedAt:assessment.completed_at, scheduledStartAt:assessment.scheduled_start_at,
          definitionHash:context.definitionHash, answers:fields.map(field => ({key:field.definition.key,label:field.definition.label,...field.answer,evidence:field.evidence}))};
      }));
      records.push(...batch.filter(record => record !== null));
    }
    // Both owners must retain their revision through a page. Continuation never
    // silently mixes an amended assessment or a changed referral assignment.
    if (await getAssessmentStoreRevision() !== page.revision || await getReferralStoreRevision() !== referralRevision) throw new AllySourceError("Source changed during review. Restart.",409);
    data = {sourceRevision:page.revision,referralRevision, assessmentDefinition:pipelineAssessmentDefinition, scanned:page.assessments.length, next_cursor:page.next_cursor,
      dateField:input.dateField ?? null, from:input.from ?? null, through:input.through ?? null, records,
      coverage:"Answers selected from this page of assessment records. Follow every page for the complete cohort; records are assessments, not unique people. Historical versions and unanswered values remain distinct."};
    complete = !page.next_cursor;
  } else if (input.view === "resident-links") {
    const page = await listResidentLinks({ status: input.status ?? "confirmed", residentKey: input.residentKey, referralId: input.referralId,
      pipelineClientId: input.clientId, cursor: input.cursor, limit: 100 });
    // Keys and provenance only: names, birth dates and audit actors stay in Pipeline.
    data = { total: page.total, next_cursor: page.next_cursor ?? null, status: input.status ?? "confirmed",
      records: page.links.map(link => ({ referralId: link.referral_id, clientId: link.pipeline_client_id, residentKey: link.resident_key,
        residentNumber: link.resident_number, communityId: link.community_id, status: link.status, matchMethod: link.match_method,
        matchConfidence: link.match_confidence, reviewedAt: link.reviewed_at, updatedAt: link.updated_at })) };
    complete = !page.next_cursor;
  } else if (input.view === "directory") {
    const before = await getReferralStoreRevision();
    if (input.sourceRevision !== undefined && input.sourceRevision !== before) throw new AllySourceError("Workspace directory changed. Restart from its first page.", 409);
    const page = await listReferrals({ scope: "team", query: input.query, community: input.community, owner: input.owner,
      month: input.month, workspaceStatus: input.workspaceStatus ?? "all", decisionOutcome: input.decisionOutcome, cursor: input.cursor, limit: 20, sort: "created_asc", includeTotal: true });
    if (before !== page.revision || before !== await getReferralStoreRevision()) throw new AllySourceError("Workspace directory changed during this read. Retry it.", 409);
    const blockers = await blockersFor(page.referrals);
    data = { sourceRevision: page.revision, total: page.total, next_cursor: page.next_cursor ?? null,
      records: page.referrals.map(r => ({ referralId: r.id, clientId: r.clientId ?? null, name: r.name ?? null, community: r.community ?? null,
        owner: r.owner ?? null, stage: r.stage ?? null, workflowStatus: r.workflowStatus ?? null, workspaceStatus: r.workspaceStatus ?? null,
        workspaceOrigin: r.workspaceOrigin ?? null, received: r.date ?? null, createdAt: r.createdAt ?? null, updatedAt: r.updatedAt ?? null,
        county: r.county ?? null, referralSource: r.source ?? null, ...admissionProjection(r,readAt,blockers), admissionDate: r.admissionDate ?? null,
        workspacePath: `/?view=referrals&screen=packet&referralId=${r.id}&workspaceStage=chart` })) };
    complete = !page.next_cursor;
  } else {
    const referral = await getReferral(input.referralId!);
    if (!referral) throw new AllySourceError("Workspace not found.", 404);
    switch (input.view) {
      case "workspace": {
        const workflow=await getReferralWorkflowSnapshot(referral.id);
        if (!workflow) throw new AllySourceError("Workspace changed during this read.", 409);
        data = {...workflow,admission:admissionProjection(workflow.referral,readAt,await blockersFor([workflow.referral]))};
        break;
      }
      case "assessments": {
        const before = await getAssessmentStoreRevision();
        if (input.sourceRevision !== undefined && input.sourceRevision !== before) throw new AllySourceError("Assessments changed. Restart from the first page.",409);
        const page = await listAssessments({ referralId: referral.id, limit: 20, cursor: input.cursor });
        if (page.revision !== before || await getAssessmentStoreRevision() !== before) throw new AllySourceError("Assessments changed during this read. Retry it.",409);
        data = { total: page.total, sourceRevision: page.revision, next_cursor: page.next_cursor,
          records: page.assessments.map(a => ({ assessmentId: a.assessment_id, referralId: a.referral_id, version: a.version,
            status: a.status, assessorId: a.assessor_id, createdAt: a.created_at, updatedAt: a.updated_at,
            scheduledStartAt: a.scheduled_start_at, scheduleStatus: a.schedule_status, startedAt: a.started_at,
            completedAt: a.completed_at, signedAt: a.signed_at, sentAt: a.meet_client_sent_at })) };
        complete = !page.next_cursor;
        break;
      }
      case "assessment": {
        const assessment = await getAssessment(input.assessmentId!);
        if (!assessment || assessment.referral_id !== referral.id) throw new AllySourceError("Assessment not found in this workspace.", 404);
        data = buildAssessmentContext(assessment);
        break;
      }
      case "notes": data = { blocks: await listClientNotes(referral.id) }; break;
      case "files": {
        const page = await listReferralFiles({ referralId: referral.id, limit: 20, cursor: input.cursor });
        data = { total: page.total, sourceRevision: page.revision, next_cursor: page.next_cursor ?? null,
          files: page.files.map(({ previewUrl, downloadUrl, thumbnailUrl, ...metadata }) => {
            // Transport URLs are not evidence or model capabilities; retain source IDs.
            void previewUrl; void downloadUrl; void thumbnailUrl; return metadata;
          }) };
        complete = !page.next_cursor;
        break;
      }
      case "extraction": data = { packetId: referral.packetId ?? null, fields: referral.packetId ? await readPacketFields(referral.packetId) : null }; complete = false; break;
      case "document": data = await readReferralDocumentPage(referral.id, input.documentId!, input.page ?? 1, input.documentHash); complete = false; break;
      case "communications": {
        const page = await listCommunicationPackets({ referralId: referral.id, cursor: input.cursor });
        data = { next_cursor: page.nextCursor ?? null, records: page.items.map(packet => ({
          id: packet.id, createdAt: packet.createdAt, assessmentId: packet.assessmentId, assessmentVersion: packet.assessmentVersion,
          message: packet.message, status: packet.communication!.status, submittedAt: packet.communication!.submittedAt ?? null,
          community: packet.communication!.community, admissionDate: packet.communication!.admissionDate,
          assessorName: packet.communication!.assessorName, from: packet.communication!.from, to: packet.communication!.to, cc: packet.communication!.cc,
          audit: packet.communication!.audit, note: packet.communication!.note,
          files: packet.files.map(({ id, name, contentType, byteSize, archived }) => ({ id, name, contentType, byteSize, archived })),
        })) };
        complete = !page.nextCursor; break;
      }
      case "imported": data = ["allo", "import"].includes(referral.workspaceOrigin ?? "") ? await getHistoricalProfile(referral) : { available: false, reason: "This workspace is not imported." }; break;
      case "contacts": data = { contacts: await listReferralContacts(referral.id) }; break;
      case "activity": {
        const snapshot = await getReferralActivitySnapshot(referral.id);
        data = { events: snapshot?.events.map(({ undo, ...event }) => { void undo; return event; }) ?? [], history: "partial", maximumEvents: 100 };
        complete = false;
        break;
      }
    }
  }
  return { schemaVersion: 1, owner: "pipeline", view: input.view, referralId: input.referralId ?? null,
    description: views[input.view], data, complete, readAt: new Date().toISOString(),
    authority: { access: "authenticated-organization-reader", canExecute: false, scope: "native-query-not-report-page-dates" } };
}
