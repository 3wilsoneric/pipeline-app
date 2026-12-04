"use client";

import { getPlannedAdmissionDate, plannedAdmissionDateError } from "@/lib/pipeline/admission-lifecycle";
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import HandoffDraftStatus, { HandoffDraftError } from "./HandoffDraftStatus";
import { ArrowRight, Check, FileText, LoaderCircle, Paperclip, RefreshCw, X } from "lucide-react";

import type {
  AssessmentSummaryItem,
  AssessmentSummaryReport,
} from "@/lib/assessment/assessment-summary";
import { fetchPipelineJson, PipelineApiError } from "@/lib/auth/authenticated-fetch";
import { normalizeReferralSectionVersions } from "@/lib/pipeline/referral-sections";
import type { Referral } from "@/lib/pipeline/referral-types";
import ReadableChartText from "@/components/pipeline/ReadableChartText";
import ReferralHandoffContacts from "./ReferralHandoffContacts";
import PipelineIllustration from "./PipelineIllustration";
import type { HandoffRecipients } from "./useHandoffRecipients";
import MeetClientMessageEditor from "./MeetClientMessageEditor";
import AdmissionPacketAccessControls from "./AdmissionPacketAccessControls";
import OutlookHandoffControls from "./OutlookHandoffControls";
import DirectHandoffPreview from "./DirectHandoffPreview";
import CommunicationHistory from "./CommunicationHistory";
import { useConfirmationDialog } from "./useConfirmationDialog";
import type { CommunicationView } from "@/lib/notifications/communication-contract";
import type { OutlookDraftView } from "@/lib/notifications/outlook-draft-contract";
import type { MeetClientMessage } from "@/lib/notifications/meet-client-message";
import { meetClientIdentityIssues } from "@/lib/notifications/meet-client-identity";
import { medicationAttachmentReference } from "@/lib/notifications/meet-client-medications";
import { reconcileMeetClientFileSelection, type MeetClientReviewDraft } from "@/lib/notifications/meet-client-review-draft";
import { formatClientIdentityTitle, resolveClientCommunity } from "@/lib/pipeline/client-identity-presentation.mjs";

import { toPipelinePath } from "@/lib/pipeline/base-path";
import styles from "./MeetClientEmailPage.module.css";

type ChartPayload = {
  referral: Referral;
  report: AssessmentSummaryReport | null;
  email: {
    example_only: boolean;
    outlook_draft?: OutlookDraftView | null;
    configured: boolean;
    sender: string;
    preview: { subject: string; html: string; text?: string } | null;
    prepared_by?: string;
    eligible: boolean;
    can_send: boolean;
    can_edit_recipients: boolean;
    ready: boolean;
    sent_at?: string | null;
    previously_sent?: boolean;
    blockers: string[];
    base_blockers: string[];
    admission_packet: {
      revision: string;
      default_selected_ids: string[];
      files: Array<{
        document_id: string;
        name: string;
        category: string;
        byte_size: number;
        ready: boolean;
        generated?: boolean;
      }>;
      total_bytes: number;
      ready: boolean;
      delivery_mode: "direct" | "draft_upload" | "secure_link" | null;
    };
  };
};

export default function AssessmentChartWorkspace({ referralId, active = true, sourceVersion, embedded = false, emailPage = false, emailDraft, finishActions, fileUpload, fileUploadPending = false, onSendingChange, onReferralChange, onOpenFiles, onOpenIntake, onOpenAssessment, onOpenDecision }: {
  referralId?: number;
  active?: boolean;
  sourceVersion?: number;
  embedded?: boolean;
  emailPage?: boolean;
  emailDraft?: HandoffRecipients;
  finishActions?: React.ReactNode;
  fileUpload?: React.ReactNode;
  fileUploadPending?: boolean;
  onSendingChange?: (sending: boolean) => void;
  onReferralChange?: (referral: Referral) => void;
  onOpenFiles?: () => void;
  onOpenIntake?: () => void;
  onOpenAssessment?: () => void;
  onOpenDecision?: () => void;
}) {
  const [payload, setPayload] = useState<ChartPayload | null>(null);
  const [loading, setLoading] = useState(Boolean(referralId));
  const [sending, setSending] = useState(false);
  const [savingDate, setSavingDate] = useState(false);
  const [admissionDateDraft, setAdmissionDateDraft] = useState("");
  const [admissionDateError, setAdmissionDateError] = useState("");
  const [admissionDateConflict, setAdmissionDateConflict] = useState(false);
  const admissionDateDirty = useRef(false);
  const reviewDateEdited = useRef(false);
  const reviewFilesEdited = useRef(false);
  const fileSelection = useRef<MeetClientReviewDraft["selectedFiles"]>(null);
  const addedFileIds = useRef(new Set<string>());
  const [fileRefreshNeeded, setFileRefreshNeeded] = useState(false);
  const admissionDateMutation = useRef<{ key: string; id: string } | null>(null);
  const admissionDateInFlight = useRef(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const recipients = emailDraft?.fields.to.map((contact) => contact.email) ?? [];
  const ccRecipients = emailDraft?.fields.cc.map((contact) => contact.email) ?? [];
  const [confirmed, setConfirmed] = useState(false);
  const [selectedFileIds, setSelectedFileIds] = useState<string[]>([]);
  const storedReview = emailDraft?.fields.review;
  const draftLoading = emailDraft?.loading;
  const [existingDraft, setExistingDraft] = useState<OutlookDraftView | null>(null);
  const [reviewStep, setReviewStep] = useState<number | null>(null);
  const [reviewedCount, setReviewedCount] = useState(0);
  const composerOpen = reviewStep !== null;
  const [exampleReviewed, setExampleReviewed] = useState(false);
  const [acceptedReferralId, setAcceptedReferralId] = useState<number | null>(null);
  const [repeatSendConfirmed, setRepeatSendConfirmed] = useState(false);
  const { confirm: confirmRepeatSend, confirmationDialog } = useConfirmationDialog();
  const sendRequest = useRef<{ key: string; mutationId: string } | null>(null);
  const sendInFlight = useRef(false);
  const summaryRequestKey = useRef("");
  const summaryRequestSequence = useRef(0);
  const previewButtonRef = useRef<HTMLButtonElement>(null);
  const restorePreviewFocus = useRef(false);
  useEffect(() => {
    if (reviewStep !== null || !restorePreviewFocus.current) return;
    restorePreviewFocus.current = false;
    previewButtonRef.current?.focus({ preventScroll: true });
  }, [reviewStep]);

  const load = useCallback(async (preserveReview = false) => {
    if (!referralId) return;
    const requestSequence = ++summaryRequestSequence.current;
    const uploadedIds = [...addedFileIds.current];
    setLoading(true);
    setError("");
    setAdmissionDateError("");
    setAdmissionDateConflict(false);
    setConfirmed(false);
    setReviewedCount(0);
    setExampleReviewed(false);
    if (!preserveReview) { setReviewStep(null); setRepeatSendConfirmed(false); }
    try {
      const next = await fetchPipelineJson<ChartPayload>(
        `/api/referrals/${referralId}/admission-summary`,
        { cache: "no-store" },
      );
      if (requestSequence !== summaryRequestSequence.current) return;
      if (!admissionDateDirty.current) setAdmissionDateDraft(getPlannedAdmissionDate(next.referral));
      if (uploadedIds.some(id => !next.email.admission_packet.files.some(file => file.document_id === id))) {
        throw new Error("The uploaded files are saved, but the attachment list is not current. Refresh before previewing.");
      }
      setPayload(next);
      fileSelection.current = reconcileMeetClientFileSelection(next.email.admission_packet, fileSelection.current, uploadedIds);
      setSelectedFileIds(fileSelection.current.ids);
      if (uploadedIds.length) reviewFilesEdited.current = true;
      uploadedIds.forEach(id => addedFileIds.current.delete(id));
      setFileRefreshNeeded(addedFileIds.current.size > 0);
      summaryRequestKey.current = `${referralId}:${sourceVersion === undefined ? "entry" : next.referral.version}`;
      setExistingDraft(next.email.outlook_draft && !["sent", "discarded"].includes(next.email.outlook_draft.status) ? next.email.outlook_draft : null);
      return next;
    } catch (loadError) {
      if (requestSequence === summaryRequestSequence.current) setError(loadError instanceof Error ? loadError.message : "The assessment records could not be loaded.");
    } finally {
      if (requestSequence === summaryRequestSequence.current) setLoading(false);
    }
  }, [referralId, sourceVersion]);

  useEffect(() => {
    const documentsAdded = (event: Event) => {
      const detail = (event as CustomEvent<{ referralId?: number; addedDocumentIds?: string[] }>).detail;
      if (!active || detail?.referralId !== referralId || !detail.addedDocumentIds?.length) return;
      for (const id of detail.addedDocumentIds) addedFileIds.current.add(id);
      setFileRefreshNeeded(true);
      void load(true);
    };
    window.addEventListener("pipeline:documents-changed", documentsAdded);
    return () => window.removeEventListener("pipeline:documents-changed", documentsAdded);
  }, [active, referralId, load]);

  // The per-user draft may load after the summary. Keep explicit file choices
  // across inventory changes; the saved date still needs its original base.
  useEffect(() => {
    if (!payload || !storedReview || draftLoading) return;
    const savedDate = getPlannedAdmissionDate(payload.referral);
    if (!reviewDateEdited.current && !admissionDateDirty.current) {
      setAdmissionDateDraft(storedReview.plannedDate?.base === savedDate ? storedReview.plannedDate.value : savedDate);
    }
    if (!reviewFilesEdited.current) {
      fileSelection.current = reconcileMeetClientFileSelection(payload.email.admission_packet, storedReview.selectedFiles);
      setSelectedFileIds(fileSelection.current.ids);
    }
  }, [payload, storedReview, draftLoading]);
  useEffect(() => {
    if (!payload || !emailDraft?.editable || !fileSelection.current) return;
    if (JSON.stringify(storedReview?.selectedFiles) !== JSON.stringify(fileSelection.current)) {
      emailDraft.changeReview({ selectedFiles: fileSelection.current });
    }
  }, [payload, emailDraft, storedReview]);

  // Kept-mounted redesign steps must not show the summary fetched before the
  // Decision page saved its admit date. Don't reset an open review, or repeatedly
  // retry a failed version refresh; the existing Retry action owns that retry.
  useEffect(() => {
    if (!active) { summaryRequestKey.current = ""; return; }
    if (composerOpen || savingDate || sending || fileUploadPending || fileRefreshNeeded) return;
    const key = `${referralId}:${sourceVersion ?? "entry"}`;
    if (summaryRequestKey.current === key) return;
    summaryRequestKey.current = key;
    void load();
  }, [active, referralId, sourceVersion, composerOpen, savingDate, sending, fileUploadPending, fileRefreshNeeded, load]);
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (!admissionDateInFlight.current) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);
  const recipientKey = JSON.stringify([referralId, recipients, ccRecipients, emailDraft?.recipientInput]);
  useEffect(() => { setConfirmed(false); setReviewedCount((count) => Math.min(count, 1)); }, [recipientKey]);

  const emailMeetClient = async (outlookToken: string, delivery: "outlook" | "assessor" = "outlook") => {
    if (!canStartMeetClientSend(payload, selectedFileIds, confirmed, sendInFlight.current, repeatSendConfirmed)) return;
    if (!handoffDraftReady(emailDraft)) return;
    const recipientList = recipients;
    const requestKey = handoffRequestKey(payload, selectedFileIds, recipientList, ccRecipients, emailDraft.fields.message);
    if (sendRequest.current?.key !== requestKey) sendRequest.current = { key: requestKey, mutationId: crypto.randomUUID() };
    const mutationId = sendRequest.current.mutationId;
    sendInFlight.current = true;
    setSending(true);
    onSendingChange?.(true);
    setError("");
    setMessage("");
    const deliver = async () => {
      await emailDraft.flush();
      const result = await fetchPipelineJson<{ recipient_count: number; attachment_count: number; delivery_id: string; audit_pending?: boolean; draft?: OutlookDraftView }>(
        `/api/referrals/${payload.referral.id}/meet-client-email?delivery=${delivery}`,
        {
          method: "POST",
          headers: outlookToken ? { "x-pipeline-outlook-token": outlookToken } : undefined,
          body: JSON.stringify({
            recipients: recipientList,
            cc_recipients: ccRecipients,
            confirmed: true,
            repeat_send_confirmed: repeatSendConfirmed,
            if_match: payload.referral.version,
            assessment_id: payload.report?.assessmentId,
            if_match_assessment: payload.report?.assessmentVersion,
            client_mutation_id: mutationId,
            packet_revision: payload.email.admission_packet.revision,
            selected_file_ids: selectedFileIds,
            message: emailDraft.fields.message,
          }),
        },
        { timeoutMs: 300_000 },
      );
      setConfirmed(false);
      if (result.draft) return result.draft;
      setAcceptedReferralId(payload.referral.id);
      setRepeatSendConfirmed(false);
      setMessage(`Microsoft 365 accepted the summary and ${result.attachment_count} admission file${result.attachment_count === 1 ? "" : "s"} for ${result.recipient_count} recipient${result.recipient_count === 1 ? "" : "s"}.${result.audit_pending ? ` Send history is pending; do not resend. Reference: ${result.delivery_id}.` : ""}`);
    };
    const failed = (sendError: unknown) => {
      if (retryableSendError(sendError)) sendRequest.current = null;
      setError(sendError instanceof Error ? sendError.message : "Meet the Client could not be emailed.");
      throw sendError;
    };
    try {
      return await deliver();
    } catch (sendError) {
      failed(sendError);
    } finally {
      sendInFlight.current = false;
      setSending(false);
      onSendingChange?.(false);
    }
  };

  const prepareDirect = async (snapshotId?: string): Promise<CommunicationView> => {
    if (!payload || !handoffDraftReady(emailDraft) || !confirmed || sendInFlight.current) throw new Error("Finish reviewing the recipients before preparing this email.");
    if ((payload.email.previously_sent || payload.email.sent_at) && !repeatSendConfirmed) throw new Error("Confirm that you want to send another Meet the Client handoff before preparing it.");
    const key = handoffRequestKey(payload, selectedFileIds, recipients, ccRecipients, emailDraft.fields.message);
    if (sendRequest.current?.key !== key) sendRequest.current = { key, mutationId: crypto.randomUUID() };
    sendInFlight.current = true; setSending(true); onSendingChange?.(true); setError("");
    try {
      await emailDraft.flush();
      const result = await fetchPipelineJson<{ communication: CommunicationView }>(`/api/referrals/${payload.referral.id}/meet-client-email?delivery=direct`, {
        method: "POST", body: JSON.stringify({ recipients, cc_recipients: ccRecipients, confirmed: true,
          repeat_send_confirmed: repeatSendConfirmed,
          if_match: payload.referral.version, assessment_id: payload.report?.assessmentId, if_match_assessment: payload.report?.assessmentVersion,
          client_mutation_id: sendRequest.current.mutationId, packet_revision: payload.email.admission_packet.revision,
          selected_file_ids: selectedFileIds,
          message: emailDraft.fields.message, ...(snapshotId ? { snapshot_id: snapshotId } : {}) }),
      }, { timeoutMs: 300_000 });
      if (result.communication.status === "submitted") { setAcceptedReferralId(payload.referral.id); setRepeatSendConfirmed(false); }
      return result.communication;
    } catch (failure) {
      if (snapshotId) {
        const recovered = await fetchPipelineJson<{ communication: CommunicationView }>(`/api/communications?referral_id=${payload.referral.id}&packet_id=${snapshotId}`, { cache: "no-store" }).catch(() => null);
        if (recovered && recovered.communication.status !== "ready") {
          if (recovered.communication.status === "submitted") setAcceptedReferralId(payload.referral.id);
          return recovered.communication;
        }
      }
      throw failure;
    } finally { sendInFlight.current = false; setSending(false); onSendingChange?.(false); }
  };

  const unavailable = chartUnavailableState(referralId, loading, payload, error, load, embedded, emailPage);
  if (unavailable) return unavailable;
  const readyPayload = payload!;
  const sent = Boolean(readyPayload.email.sent_at) || acceptedReferralId === referralId;
  const previewAfterDate = async () => {
    if (admissionDateInFlight.current || admissionDateConflict || fileUploadPending || loading || fileRefreshNeeded) return;
    if (admissionDateDraft && plannedAdmissionDateError(admissionDateDraft)) {
      setAdmissionDateError(plannedAdmissionDateError(admissionDateDraft) ?? "");
      return;
    }
    if (admissionDateDraft === getPlannedAdmissionDate(readyPayload.referral)) {
      setReviewedCount(4);
      setReviewStep(4);
      return;
    }
    admissionDateInFlight.current = true;
    setSavingDate(true);
    onSendingChange?.(true);
    setAdmissionDateError("");
    let dateSaved = false;
    try {
      const referral = readyPayload.referral;
      const key = JSON.stringify([referral.id, referral.version, admissionDateDraft]);
      if (admissionDateMutation.current?.key !== key) admissionDateMutation.current = { key, id: crypto.randomUUID() };
      const { referral: saved } = await fetchPipelineJson<{ referral: Referral }>(`/api/referrals/${referral.id}`, {
        method: "PATCH",
        body: JSON.stringify({ if_match: referral.version, if_match_sections: { intake: normalizeReferralSectionVersions(referral.sectionVersions).intake },
          client_mutation_id: admissionDateMutation.current.id, patch: { plannedAdmissionDate: admissionDateDraft } }),
      });
      dateSaved = true;
      admissionDateDirty.current = false;
      reviewDateEdited.current = false;
      emailDraft?.changeReview({ plannedDate: null });
      onReferralChange?.(saved);
      setPayload((current) => current ? { ...current, referral: saved } : current);
      // Keep the saved-date failure visible if the follow-up summary fetch fails.
      // The parent version update must not trigger an automatic load that clears it.
      summaryRequestKey.current = `${saved.id}:${sourceVersion === undefined ? "entry" : saved.version}`;
      const next = await fetchPipelineJson<ChartPayload>(`/api/referrals/${saved.id}/admission-summary`, { cache: "no-store" });
      if (getPlannedAdmissionDate(next.referral) !== admissionDateDraft || !next.report?.signed || !next.email.eligible) {
        throw new PipelineApiError("The handoff changed. Reload and check the saved admit date before continuing.", 409);
      }
      setPayload(next);
      // The generated sheet gets a new ID when the referral version changes.
      fileSelection.current = reconcileMeetClientFileSelection(next.email.admission_packet, fileSelection.current);
      setSelectedFileIds(fileSelection.current.ids);
      emailDraft?.changeReview({ selectedFiles: fileSelection.current });
      summaryRequestKey.current = `${saved.id}:${sourceVersion === undefined ? "entry" : next.referral.version}`;
      setExampleReviewed(false);
      setReviewedCount(4);
      setReviewStep(4);
    } catch (failure) {
      setAdmissionDateConflict(dateSaved || failure instanceof PipelineApiError && failure.status === 409);
      setAdmissionDateError(dateSaved
        ? `The planned date was saved, but the handoff could not advance. ${failure instanceof Error ? failure.message : "Reload and try again."}`
        : failure instanceof Error ? failure.message : "The planned date could not be saved. Try again.");
    } finally {
      admissionDateInFlight.current = false;
      setSavingDate(false);
      onSendingChange?.(false);
    }
  };
  const prepareAnotherHandoff = async () => {
    if (sending || savingDate) return;
    const accepted = await confirmRepeatSend({
      title: "Send another Meet the Client handoff?",
      message: "A handoff was already sent. Another email may reach the same people. Review the latest client summary, files, recipients, and message before sending again. The earlier handoff stays in history.",
      confirmLabel: "Review another handoff",
    });
    if (!accepted) return;
    const next = await load();
    if (next) {
      setAcceptedReferralId(null);
      sendRequest.current = null;
      setRepeatSendConfirmed(true);
      setReviewStep(1);
    }
  };
  const deliveryStatus = meetClientDeliveryStatus(readyPayload.email, selectedFileIds, sent, sending, confirmed, recipients);
  const refresh = <button type="button" onClick={() => void load()} disabled={loading || sending} className={styles.textButton}>
    <RefreshCw size={15} className={loading ? "animate-spin" : ""} /> Refresh
  </button>;

  const renderReviewBody = (step: number, inline = false) => {
    return step < 4 ? <HandoffReviewStep payload={readyPayload} draft={emailDraft} confirmed={confirmed} onConfirmed={setConfirmed}
          previewButtonRef={previewButtonRef}
          selectedFileIds={selectedFileIds} onSelectedFileIdsChange={(ids) => {
            reviewFilesEdited.current = true;
            fileSelection.current = { revision: readyPayload.email.admission_packet.revision, ids, availableIds: readyPayload.email.admission_packet.files.map(file => file.document_id) };
            setSelectedFileIds(ids); emailDraft?.changeReview({ selectedFiles: fileSelection.current }); setConfirmed(false); sendRequest.current = null;
          }}
          admissionDate={admissionDateDraft} onAdmissionDateChange={(date) => { const base = getPlannedAdmissionDate(readyPayload.referral); admissionDateDirty.current = date !== base; reviewDateEdited.current = date !== base; setAdmissionDateDraft(date); emailDraft?.changeReview({ plannedDate: date === base ? null : { base, value: date } }); setAdmissionDateError(""); }}
          admissionDateError={admissionDateError} admissionDateConflict={admissionDateConflict} savingDate={savingDate}
          onReloadDate={() => { admissionDateDirty.current = false; setAdmissionDateConflict(false); setAdmissionDateError(""); void load(); }}
          onBack={inline ? undefined : () => setReviewStep(null)}
          fileUpload={fileUpload}
          filesPending={fileUploadPending || loading || fileRefreshNeeded}
          fileRefresh={fileRefreshNeeded && !loading ? <div role="alert"><p>{error}</p><button type="button" className={styles.textButton} onClick={() => void load(true)}>Refresh files</button></div> : null}
          onOpenFiles={onOpenFiles ? () => { setReviewStep(null); onOpenFiles(); } : undefined}
          onOpenAssessment={onOpenAssessment ? () => { setReviewStep(null); onOpenAssessment(); } : undefined}
          onContinue={() => void previewAfterDate()} />
          : <MeetClientEmailPreview email={readyPayload.email} report={readyPayload.report} emailDraft={emailDraft} referral={readyPayload.referral}
            selectedFileIds={selectedFileIds}
            confirmed={confirmed} sending={sending} sent={sent && !repeatSendConfirmed && !existingDraft} error={error} message={message} refresh={refresh}
            onBack={() => setReviewStep(1)} onReviewComplete={() => { setExampleReviewed(readyPayload.email.example_only); setReviewStep(null); if (!readyPayload.email.example_only) void load().then((next) => { if (next) onReferralChange?.(next.referral); }); }}
            preparedDraft={existingDraft} onExistingDraft={(draft) => { setExistingDraft(draft); if (!draft && existingDraft) { setConfirmed(false); setReviewedCount(0); setReviewStep(null); } }}
            onPrepareDirect={prepareDirect} onPrepareOutlook={emailMeetClient} onOutlookSent={() => { setAcceptedReferralId(readyPayload.referral.id); setRepeatSendConfirmed(false); }} />;
  };
  const renderReviewDialog = () => (active && reviewStep !== null ? <MeetClientComposeDialog key={reviewStep} step={reviewStep} compact={reviewStep === 4 && existingDraft?.delivery_method === "assessor_email"} sending={sending || savingDate} onClose={() => { restorePreviewFocus.current = reviewStep === 4; setReviewStep(null); }}>
    {renderReviewBody(reviewStep)}
  </MeetClientComposeDialog> : null);

  const inlineReview = !composerOpen && !sent && !existingDraft && !exampleReviewed && Boolean(readyPayload.report?.signed) && readyPayload.email.eligible;
  const renderEmailPage = () => (
    <section data-guide-target="workspace-packet-preview" className={styles.page} aria-label="Email and referral packet">
      {!embedded ? <header className={styles.pageHeader}>
        <div><h2>Meet the Client</h2><p>{formatClientIdentityTitle({ name: readyPayload.report ? readyPayload.report.meetClient.name : readyPayload.referral.name, referralId: readyPayload.referral.id })} · {(readyPayload.report ? resolveClientCommunity(readyPayload.report.meetClient.community) : resolveClientCommunity(readyPayload.referral.community)) || "Community not selected"}</p></div>
        <span data-guide-target="packet-delivery-status" role="status" aria-label="Email delivery status" className={sent ? styles.deliveryStatus : "sr-only"} data-sent={sent || undefined}>{deliveryStatus}</span>
      </header> : <span data-guide-target="packet-delivery-status" role="status" aria-label="Email delivery status" className="sr-only" data-sent={sent || undefined}>{deliveryStatus}</span>}
      {!composerOpen ? <ChartStatusMessage error={error} message={message} /> : null}
      {!composerOpen && !inlineReview ? <HandoffDraftError value={emailDraft} /> : null}
      {inlineReview
        ? <section className={styles.inlineHandoffReview} aria-label="Review client handoff">
            {renderReviewBody(1, true)}
          </section>
        : <HandoffOverview payload={readyPayload} sent={sent} exampleReviewed={exampleReviewed} finishActions={finishActions}
        existingDraft={existingDraft} composerOpen={composerOpen} reviewedCount={reviewedCount} onPreviewEmail={() => {
          if (readyPayload.email.previously_sent && !sent && !existingDraft && !repeatSendConfirmed) void prepareAnotherHandoff();
          else setReviewStep(sent || exampleReviewed || existingDraft ? 4 : 1);
        }}
        onPrepareAnother={readyPayload.email.can_send && sent && !existingDraft ? () => void prepareAnotherHandoff() : undefined}
        onOpenIntake={onOpenIntake} onOpenAssessment={onOpenAssessment} onOpenDecision={onOpenDecision} />}
      {!readyPayload.email.example_only ? <CommunicationHistory referralId={readyPayload.referral.id} refreshKey={`${sent}:${composerOpen}`}
        onPrepareUpdated={readyPayload.email.can_send ? () => { if (existingDraft) setReviewStep(4); else if (sent || readyPayload.email.previously_sent) void prepareAnotherHandoff(); else void load().then(next => { if (next) setReviewStep(1); }); } : undefined} /> : null}
      {renderReviewDialog()}
      {confirmationDialog}
    </section>
  );
  if (emailPage) return renderEmailPage();

  return (
    <div className="mx-auto w-full max-w-[1240px]">
      <div className={styles.chartActions}>
        {refresh}
      </div>
      <ChartStatusMessage error={error} message={message} />
      <AssessmentRecord report={readyPayload.report!} embedded={embedded} />
    </div>
  );
}

function HandoffOverview({ existingDraft, payload, sent, exampleReviewed, finishActions, composerOpen, reviewedCount, onPreviewEmail, onPrepareAnother, onOpenIntake, onOpenAssessment, onOpenDecision }: {
  existingDraft: OutlookDraftView | null; payload: ChartPayload; sent: boolean; exampleReviewed: boolean; composerOpen: boolean; reviewedCount: number;
  finishActions?: React.ReactNode;
  onPreviewEmail: () => void;
  onPrepareAnother?: () => void;
  onOpenIntake?: () => void;
  onOpenAssessment?: () => void; onOpenDecision?: () => void;
}) {
  const { report, email } = payload;
  const complete = sent || (email.example_only && exampleReviewed);
  const finishRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (complete && !composerOpen) finishRef.current?.querySelector("button")?.focus();
  }, [complete, composerOpen]);
  const previewButton = <button type="button" data-guide-target={composerOpen ? undefined : ["chart-email-handoff", "packet-open-email"].join(" ")} className={`${styles.sendButton}${complete ? ` ${styles.repeatHandoffButton}` : ""}`}
    onClick={(event) => { event.currentTarget.focus(); onPreviewEmail(); }}>
    {handoffReviewLabel(complete, reviewedCount, existingDraft)}<ArrowRight size={18} aria-hidden="true" />
  </button>;

  if (complete) return <section className={styles.completedHandoff} aria-label="Handoff readiness">
    <div className={styles.completedHeading}>
      <Check className={styles.completedIcon} size={28} aria-hidden="true" />
      <div>
        <h3>{sent ? "Handoff sent" : "Demo review complete"}</h3>
        <p>{sent ? "The handoff is recorded as sent. Recipient delivery is not tracked." : "No email was sent."}</p>
      </div>
    </div>
    <footer ref={finishRef} aria-label="Handoff actions" className={styles.completedActions}>
      {finishActions}
      {existingDraft ? previewButton : sent && onPrepareAnother ? <button type="button" className={`${styles.sendButton} ${styles.repeatHandoffButton}`} onClick={onPrepareAnother}>Send another handoff<ArrowRight size={18} aria-hidden="true" /></button> : null}
    </footer>
    {email.example_only ? <details className={styles.completedDetails}><summary>Review email again</summary>{previewButton}</details> : null}
  </section>;

  const identityIssues = meetClientIdentityIssues(report?.meetClient ?? null);
  if (identityIssues.length) return <section className={styles.guidedTask} aria-label="Handoff readiness">
    <FileText className={styles.taskIcon} size={32} aria-hidden="true" />
    <h3>Complete client details</h3>
    <p>Check the chart before preparing or forwarding Meet the Client.</p>
    <ul className={styles.identityIssues}>{identityIssues.map((issue) => <li key={issue}>{issue}</li>)}</ul>
    {existingDraft ? <p className={styles.draftWarning}>The existing email copy is kept, but it will not update automatically. Review and replace it after correcting the chart.</p> : null}
    {onOpenIntake ? <footer aria-label="Handoff actions" className={styles.taskActions}><button type="button" className={styles.sendButton} onClick={onOpenIntake}>Edit referral details<ArrowRight size={18} aria-hidden="true" /></button></footer> : null}
  </section>;

  if (existingDraft) return <section aria-label="Handoff readiness" className={styles.reviewLanding}>
    <h3>{existingDraft.delivery_method === "assessor_email" ? "Email copy prepared" : "Outlook draft saved"}</h3>
    <p>{existingDraft.delivery_method === "assessor_email" ? "Forward the email with its attachments, then confirm here when sent." : "Continue with the message and files you already reviewed."}</p>
    <div aria-label="Handoff actions" className={styles.taskActions}>{previewButton}</div>
  </section>;

  if (!report?.signed || !email.eligible) return <HandoffPendingTask signed={Boolean(report?.signed)} decisionNeeded={payload.referral.admissionDecision?.outcome !== "accepted"} onOpenAssessment={onOpenAssessment} onOpenDecision={onOpenDecision} />;

  return <section aria-label="Handoff readiness" className={styles.reviewLanding}>
    <h3>Ready to prepare the handoff</h3>
    <p>Confirm the admit date, review the summary, files and recipients together, then preview the email.</p>
    <div aria-label="Handoff actions" className={styles.taskActions}>{previewButton}</div>
    <p className={styles.reviewNext}>{reviewedCount === 0 ? "Next: planned admit date" : reviewedCount < 4 ? "Next: review handoff" : "Next: preview email"}</p>
  </section>;
}

function handoffReviewLabel(complete: boolean, reviewedCount: number, existingDraft: OutlookDraftView | null) {
  if (existingDraft) return existingDraft.delivery_method === "assessor_email" ? "Continue inbox handoff" : "Continue with Outlook draft";
  if (complete) return "View email";
  if (reviewedCount === 4) return "Preview email";
  return reviewedCount ? "Continue review" : "Review handoff";
}

function HandoffPendingTask({ signed, decisionNeeded, onOpenAssessment, onOpenDecision }: { signed: boolean; decisionNeeded: boolean; onOpenAssessment?: () => void; onOpenDecision?: () => void }) {
  const needsAssessment = !signed;
  const onContinue = needsAssessment ? onOpenAssessment : onOpenDecision;
  return <section className={styles.pendingTask} aria-label="Handoff readiness">
    <div className={styles.pendingStep}>
      <PipelineIllustration kind={needsAssessment ? "assessment" : "decision"} size={72} />
      <div>
        <h3>{needsAssessment ? "Sign the assessment" : "Record the admission decision"}</h3>
        <p>{needsAssessment ? "The signed assessment becomes the email summary." : "An accepted decision is required to send this handoff."}</p>
      </div>
    </div>
    <footer aria-label="Handoff actions" className={styles.pendingActions}>
      {needsAssessment && decisionNeeded && onOpenDecision ? <button type="button" className={styles.textButton} onClick={onOpenDecision}>Open decision<ArrowRight size={18} aria-hidden="true" /></button> : null}
      {onContinue ? <button type="button" className={styles.sendButton} onClick={onContinue}>{needsAssessment ? "Review & sign assessment" : "Open decision"}<ArrowRight size={18} aria-hidden="true" /></button> : null}
    </footer>
  </section>;
}

export function HandoffClinicalSummary({ report, showMedicationHistory = true }: { report: AssessmentSummaryReport; showMedicationHistory?: boolean }) {
  const summary = report.meetClient;
  return <div className={styles.handoffReading}>
        <HandoffSection title={showMedicationHistory ? "Medications & injections" : "Injection & med-room notes"} items={summary.medicationNotes}>
          {showMedicationHistory && (summary.medications.length
            ? <ul className={styles.medicationList}>{summary.medications.map((medication, index) => <li key={index}><ReadableChartText value={medication} /></li>)}</ul>
            : <p className={styles.missing}>No medication history recorded in the assessment.</p>)}
        </HandoffSection>
        <HandoffSection title="Behavior & safety" items={summary.safetyNotes ?? []} />
        <HandoffSection title="Arrival & admission" items={summary.admissionNotes ?? []} />
        <HandoffSection title="Daily support & diet" items={Array.from(new Map([...summary.supportSnapshot, ...(summary.dietaryNotes ?? [])].map((item) => [item.label, item])).values())} />
        <HandoffSection title="Billing & benefits" items={summary.billingNotes ?? []} />
        {summary.bio.length ? <HandoffSection title="Getting to know the client" items={[]}><ul className={styles.medicationList}>{summary.bio.map((line, index) => <li key={index}><ReadableChartText value={line} /></li>)}</ul></HandoffSection> : null}
        <p className={styles.sourceNote}>From signed assessment version {report.assessmentVersion}. Correct the chart there; current medications are selected separately for the email.</p>
    </div>;
}

function HandoffSection({ title, items, children }: { title: string; items: AssessmentSummaryItem[]; children?: React.ReactNode }) {
  return <section className={styles.handoffSection} aria-label={title}><h3>{title}</h3>{children}<dl>{items.map((item, index) => <div key={`${item.label}-${index}`} data-handoff-field={item.label}><dt>{item.label}</dt><dd><ReadableChartText value={item.value} /></dd></div>)}</dl></section>;
}

const handoffStepTitles: Record<number, string> = { 1: "Review handoff", 4: "Preview email" };

function MeetClientComposeDialog({ step, compact, sending, onClose, children }: { step: number; compact: boolean; sending: boolean; onClose: () => void; children: React.ReactNode }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    const previousFocus = document.activeElement;
    const dialog = dialogRef.current;
    dialog?.showModal();
    titleRef.current?.focus();
    return () => { dialog?.close(); if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus(); };
  }, []);
  return <dialog ref={dialogRef} className={`${styles.composeDialog} ${step < 4 ? styles.reviewDialog : ""} ${compact ? styles.inboxReadyDialog : ""}`} aria-label={step === 4 ? "Meet the Client email" : handoffStepTitles[step]} aria-busy={sending}
    onCancel={(event) => { event.preventDefault(); if (!sending) onClose(); }}>
    <header className={styles.dialogHeader}><div><span className={styles.stepNumber}>{step === 1 ? 1 : 2} / 2</span><h2 ref={titleRef} tabIndex={-1}>{handoffStepTitles[step]}</h2></div><button type="button" aria-label={step === 4 ? "Close email preview" : "Close handoff review"} onClick={onClose} disabled={sending}><X size={22} aria-hidden="true" /></button></header>
    {children}
  </dialog>;
}

function handoffRequestKey(payload: ChartPayload, selectedFileIds: string[], recipientList: string[], ccRecipients: string[], message: MeetClientMessage) {
  return JSON.stringify([
      payload.referral.id, payload.referral.version, payload.report?.assessmentId, payload.report?.assessmentVersion,
      [...new Set(recipientList.map((recipient) => recipient.toLowerCase()))].sort(),
      [...ccRecipients].sort(),
      [...selectedFileIds].sort(), payload.email.admission_packet.revision,
      message,
    ]);
}

function handoffDraftReady(draft?: HandoffRecipients): draft is HandoffRecipients {
  return Boolean(draft && !draft.error && !draft.loading && !draft.hasPendingRecipients);
}

function selectedPacketFiles(email: ChartPayload["email"], selectedFileIds: string[]) {
  const selected = new Set(selectedFileIds);
  return email.admission_packet.files.filter((file) => selected.has(file.document_id));
}

function packetSelectionIssue(email: ChartPayload["email"], selectedFileIds: string[]) {
  const files = selectedPacketFiles(email, selectedFileIds);
  if (files.length !== new Set(selectedFileIds).size || !files.some((file) => file.generated)) return "Select the client data sheet before continuing.";
  if (files.some((file) => !file.ready)) return "A selected file needs a safety review. Deselect it or wait until it is ready.";
  return "";
}

function canStartMeetClientSend(payload: ChartPayload | null, selectedFileIds: string[], confirmed: boolean, inFlight: boolean, repeatSendConfirmed: boolean): payload is ChartPayload {
  return Boolean(payload && !payload.referral.placementCancellation && payload.email.base_blockers.length === 0 && !packetSelectionIssue(payload.email, selectedFileIds)
    && !plannedAdmissionDateError(getPlannedAdmissionDate(payload.referral)) && !payload.email.example_only && (!(payload.email.previously_sent || payload.email.sent_at) || repeatSendConfirmed) && confirmed && !inFlight);
}

function meetClientDeliveryStatus(email: ChartPayload["email"], selectedFileIds: string[], sent: boolean, sending: boolean, confirmed: boolean, recipients: string[]) {
  if (sent) return "Sent";
  if (sending) return "Sending";
  return !email.example_only && email.base_blockers.length === 0 && !packetSelectionIssue(email, selectedFileIds) && confirmed && recipients.length ? "Ready to preview email" : "Preview";
}

function chartUnavailableState(
  referralId: number | undefined,
  loading: boolean,
  payload: ChartPayload | null,
  error: string,
  load: () => Promise<unknown>,
  embedded: boolean,
  emailPage: boolean,
) {
  if (!referralId) return <EmptyState text="Save the referral before opening its assessment records." />;
  if (loading && !payload) return <div className="flex min-h-56 items-center justify-center gap-2 text-[12px] text-[#66706b]"><LoaderCircle size={16} className="animate-spin" /> Loading assessment records...</div>;
  if (!payload) return <EmptyState text={error || "The assessment records are unavailable."} onRetry={() => void load()} />;
  if (!payload.report && !emailPage) return embedded ? <></> : <EmptyState text="Complete and sign the assessment to generate the client charts." onRetry={() => void load()} />;
  return null;
}

function AssessmentRecord({ report, embedded }: { report: AssessmentSummaryReport; embedded: boolean }) {
  const record = <CompleteAssessmentChart report={report} />;
  if (!embedded) return record;
  return <details><summary className="cursor-pointer text-[12px] font-bold text-[#0f8b73]">Signed assessment record</summary><div className="mt-4">{record}</div></details>;
}

function ChartStatusMessage({ error, message }: { error: string; message: string }) {
  const text = error || message;
  if (!text) return null;
  return <div role={error ? "alert" : "status"} className={styles.notice}>{text}</div>;
}

export function CompleteAssessmentChart({ report }: { report: AssessmentSummaryReport }) {
  return (
    <article data-guide-target="chart-complete-record" aria-label="Complete assessment chart" className="border border-[#cfd7d2] bg-white">
      <ChartHeader report={report} title="Comprehensive Assessment Record" />
      <ChartSection title="Client and referral" items={report.identity} />
      {report.sections.map((section) => <ChartSection key={section.id} title={section.title} items={section.items} />)}
      <ChartSourceFooter report={report} />
    </article>
  );
}

function ChartHeader({ report, title }: { report: AssessmentSummaryReport; title: string }) {
  const name = report.identity.find((item) => item.label === "Name")?.value ?? "Client";
  const dob = report.identity.find((item) => item.label === "Date of birth")?.value ?? "Not recorded";
  const community = report.identity.find((item) => item.label === "Community")?.value ?? "Not assigned";
  return (
    <header>
      <div className="flex flex-wrap items-center justify-between gap-3 bg-[#183f37] px-5 py-4 text-white sm:px-7">
        <div><div className="text-[9px] font-black uppercase tracking-[0.12em] text-[#aad0c5]">Pipeline clinical record</div><h2 className="mt-1 text-[18px] font-black tracking-[-0.02em]">{title}</h2></div>
        <div className="border border-white/25 px-3 py-1 text-[9px] font-black uppercase tracking-[0.08em]">{report.signed ? "Signed assessment" : "Saved, unsigned"}</div>
      </div>
      <div className="grid gap-px border-b border-[#cfd7d2] bg-[#cfd7d2] sm:grid-cols-2 lg:grid-cols-4">
        <HeaderFact label="Client" value={name} />
        <HeaderFact label="Date of birth" value={formatDate(dob)} />
        <HeaderFact label="Community" value={community} />
        <HeaderFact label="Assessment date" value={formatDate(report.assessmentDate)} />
      </div>
    </header>
  );
}

function HeaderFact({ label, value }: { label: string; value: string }) {
  return <div className="bg-[#f7faf8] px-5 py-3"><div className="text-[8px] font-black uppercase tracking-[0.08em] text-[#6a746f]">{label}</div><div className="mt-1 text-[12px] font-black text-[#202824]">{value}</div></div>;
}

function ChartSection({ title, items }: { title: string; items: AssessmentSummaryItem[] }) {
  if (items.length === 0) return null;
  return (
    <section className="grid border-b border-[#dfe4e1] px-5 py-5 sm:px-7 lg:grid-cols-[190px_minmax(0,1fr)] lg:gap-8">
      <h3 className="mb-4 text-[11px] font-black uppercase tracking-[0.04em] text-[#234c42] lg:mb-0">{title}</h3>
      <dl className="grid gap-x-8 gap-y-4 sm:grid-cols-2">
        {items.map((item, index) => (
          <div key={`${title}:${index}:${item.label}`} className="min-w-0">
            <dt className="text-[8px] font-black uppercase tracking-[0.06em] text-[#737d78]">{item.label}</dt>
            <dd className="mt-1 whitespace-pre-line text-[11px] leading-5 text-[#222a26]"><ReadableChartText value={item.value} /></dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function ChartSourceFooter({ report }: { report: AssessmentSummaryReport }) {
  return (
    <footer className="flex flex-wrap justify-between gap-3 bg-[#f7faf8] px-5 py-4 text-[9px] leading-4 text-[#69736e] sm:px-7">
      <span>Assessment {report.assessmentId} | Version {report.assessmentVersion}</span>
      <span>{report.signed ? `Signed ${report.signedAt ? formatTimestamp(report.signedAt) : ""}${report.signedBy ? ` by ${report.signedBy}` : ""}` : "Saved, unsigned"}</span>
    </footer>
  );
}

function HandoffReviewStep({ payload, draft, confirmed, onConfirmed, selectedFileIds, onSelectedFileIdsChange, admissionDate, onAdmissionDateChange, admissionDateError, admissionDateConflict, savingDate, onReloadDate, onBack, onContinue, onOpenFiles, onOpenAssessment, previewButtonRef, fileUpload, filesPending, fileRefresh }: {
  payload: ChartPayload; draft?: HandoffRecipients; confirmed: boolean;
  onConfirmed: (value: boolean) => void; onBack?: () => void; onContinue: () => void;
  admissionDate: string; onAdmissionDateChange: (value: string) => void; admissionDateError: string;
  admissionDateConflict: boolean; savingDate: boolean; onReloadDate: () => void;
  selectedFileIds: string[]; onSelectedFileIdsChange: (ids: string[]) => void;
  onOpenFiles?: () => void; onOpenAssessment?: () => void;
  previewButtonRef?: RefObject<HTMLButtonElement | null>;
  fileUpload?: React.ReactNode; filesPending?: boolean; fileRefresh?: React.ReactNode;
}) {
  const recipientCheckReady = confirmed && handoffDraftReady(draft) && Boolean(draft.fields.to.length);
  return <div className={styles.composer}>
    <div className={styles.composeScroll}>
      {payload.email.example_only ? <p role="status" className={styles.demoNotice}>Demo only — no email will be sent.</p> : null}
      <div className={styles.composeEnvelope}>
        <HandoffRecipientReview draft={draft} community={payload.referral.community} editable={payload.email.can_edit_recipients} />
        <div className={`${styles.reviewContent} ${styles.handoffDate}`}>
          <label className={styles.admissionDateField}>Planned admit date
            <input type="date" value={admissionDate} readOnly={!payload.email.can_edit_recipients} disabled={savingDate || admissionDateConflict || !handoffDraftReady(draft)}
              onChange={(event) => onAdmissionDateChange(event.target.value)} aria-describedby="handoff-admit-date-help" />
          </label>
          <p id="handoff-admit-date-help" className={styles.sourceNote}>Required before sending.</p>
          {admissionDateError ? <p role="alert" className={styles.notice}>{admissionDateError}</p> : null}
          {admissionDateConflict ? <button type="button" className={styles.textButton} onClick={onReloadDate}>Reload saved date</button> : null}
        </div>
      </div>
      <div className={styles.handoffWorkspace}>
        <div className={styles.handoffDocument}>
          <MeetClientMessageEditor workspace summary={payload.report ? { ...payload.report.meetClient, admissionDate } : undefined}
            preview={payload.email.preview} preparedBy={payload.email.prepared_by ?? ""}
            attachments={selectedPacketFiles(payload.email, selectedFileIds).map((file) => file.name)}
            draft={draft} admissionDate={admissionDate} disabled={!payload.email.can_edit_recipients || savingDate} demo={payload.email.example_only} />
        </div>
        <aside className={styles.handoffTools}>
          <AdmissionPacketReview email={payload.email} referral={payload.referral} selectedFileIds={selectedFileIds} onSelectedFileIdsChange={onSelectedFileIdsChange} onOpenFiles={onOpenFiles} editable={handoffDraftReady(draft) && !filesPending} fileUpload={fileUpload} fileRefresh={fileRefresh} />
          <details className={styles.reviewDisclosure}>
            <summary>Client summary <span>View the signed assessment details</span></summary>
            <HandoffSummaryReview report={payload.report} onOpenAssessment={onOpenAssessment} />
          </details>
        </aside>
      </div>
    </div>
    <footer className={`${styles.toolbar} ${styles.reviewToolbar}`}>
      {onBack ? <button type="button" className={styles.textButton} onClick={onBack}>Back</button> : null}
        <label className={styles.confirmation}>
          <input type="checkbox" checked={confirmed} onChange={(event) => onConfirmed(event.target.checked)} disabled={!draft?.fields.to.length || !handoffDraftReady(draft)}
            aria-label="I verified that each recipient is authorized to receive this summary and the packet files." />
          <span><strong>These recipients are authorized</strong><span>I checked every address. Each person may receive this client’s summary and files.</span></span>
        </label>
      <button ref={previewButtonRef} type="button" className={styles.sendButton} disabled={filesPending || !recipientCheckReady || Boolean(packetSelectionIssue(payload.email, selectedFileIds)) || savingDate || admissionDateConflict || Boolean(admissionDate && plannedAdmissionDateError(admissionDate))} onClick={onContinue}>
        {savingDate ? "Saving planned date…" : "Preview email"}<ArrowRight size={18} aria-hidden="true" />
      </button>
    </footer>
  </div>;
}

function HandoffSummaryReview({ report, onOpenAssessment }: { report: AssessmentSummaryReport | null; onOpenAssessment?: () => void }) {
  return <div className={styles.reviewContent}>
        <p className={styles.reviewInstruction}>{medicationAttachmentReference}</p>
        {report ? <HandoffClinicalSummary report={report} showMedicationHistory={false} /> : null}
        {onOpenAssessment ? <button type="button" className={styles.textButton} onClick={onOpenAssessment}>Correct the assessment</button> : null}
      </div>;
}

function HandoffRecipientReview({ draft, community, editable }: {
  draft?: HandoffRecipients; community: string; editable: boolean;
}) {
  return <div className={`${styles.reviewContent} ${styles.envelopeRecipients}`}>
        <h3 className="sr-only">Recipients</h3>
        <p className="sr-only">Who should receive this client’s information?</p>
        {draft ? <div data-guide-target="packet-recipients"><ReferralHandoffContacts key={community} composer value={draft} community={community} disabled={!editable} /></div> : <p role="status">Recipient settings are not available yet.</p>}

      </div>;
}

function AdmissionPacketReview({ email, referral, selectedFileIds, onSelectedFileIdsChange, onOpenFiles, editable, fileUpload, fileRefresh }: {
  email: ChartPayload["email"]; referral: Referral; selectedFileIds: string[]; onSelectedFileIdsChange: (ids: string[]) => void; onOpenFiles?: () => void; editable: boolean;
  fileUpload?: React.ReactNode; fileRefresh?: React.ReactNode;
}) {
  const files = email.admission_packet.files;
  const isLicForm = (file: (typeof files)[number]) => file.category === "LIC 602" || file.category === "LIC 601/603";
  const licForms = files.filter(isLicForm);
  const rows = files.filter((file) => !isLicForm(file) || file === licForms[0]);
  const selected = selectedPacketFiles(email, selectedFileIds);
  const bytes = selected.reduce((total, file) => total + file.byte_size, 0);
  const issue = packetSelectionIssue(email, selectedFileIds);
  return <section data-guide-target="packet-attachments" className={`${styles.attachments} ${styles.packetReview}`} aria-label="Referral packet attachments">
    <div className={styles.attachmentHeading}><h3>Community files</h3><span><Paperclip size={15} aria-hidden="true" />{selected.length} selected · {formatBytes(bytes)}</span></div>
    {fileUpload}
    {fileRefresh}
    <ul className={styles.attachmentList}>{rows.map((file) => {
      const groupedLicForms = isLicForm(file);
      const rowFiles = groupedLicForms ? licForms : [file];
      const selectedCount = rowFiles.filter((item) => selectedFileIds.includes(item.document_id)).length;
      return <li key={groupedLicForms ? "lic-forms" : file.document_id}>
        <div className={styles.packetFile}>
          <label className={styles.packetSelect}>
          <input type="checkbox" aria-label={groupedLicForms ? "Include LIC 601, LIC 602, LIC 603 files" : `Include ${file.name}`}
            checked={selectedCount === rowFiles.length} ref={groupedLicForms ? (input) => { if (input) input.indeterminate = selectedCount > 0 && selectedCount < rowFiles.length; } : undefined}
            disabled={file.generated || !editable} onChange={(event) => {
              const next = new Set(selectedFileIds);
              for (const item of rowFiles) { if (event.target.checked) next.add(item.document_id); else next.delete(item.document_id); }
              onSelectedFileIdsChange(files.filter((item) => next.has(item.document_id)).map((item) => item.document_id));
            }} />
          </label>
          {groupedLicForms ? <div className={styles.packetGroup}><strong>LIC 601, LIC 602, LIC 603</strong><small>{licForms.length} {licForms.length === 1 ? "file" : "files"} available · selected together</small>
            <ul>{licForms.map((item) => <li key={item.document_id}>
              <a className="block break-all text-[var(--color-link)] underline" href={toPipelinePath(`/api/files/${encodeURIComponent(item.document_id)}/download`)} target="_blank" rel="noopener noreferrer" aria-label={`Open ${item.name}`}>{item.name}</a>
              {!item.ready ? <small className="block">Safety review needed before live delivery</small> : null}
            </li>)}</ul>
          </div> : <a className={styles.attachment} href={toPipelinePath(file.generated ? `/api/referrals/${referral.id}/admission-summary?download=chart` : `/api/files/${encodeURIComponent(file.document_id)}/download`)} target="_blank" rel="noopener noreferrer" aria-label={`Open ${file.name}`}>
            <FileText size={23} aria-hidden="true" /><span><strong>{file.name}</strong><small>{file.generated ? "Client data sheet · always included" : file.ready ? `${file.category} · ${formatBytes(file.byte_size)}` : "Safety review needed before live delivery"}</small>{file.category === "Medication list" && selectedCount > 0 ? <small>Use a current, signed list.</small> : null}</span>
          </a>}
        </div>
      </li>;
    })}</ul>
    {issue ? <p role="alert">{issue}</p> : null}
    {!fileUpload && onOpenFiles ? <button type="button" className={styles.textButton} onClick={onOpenFiles}>Change packet files</button> : null}
  </section>;
}

function MeetClientEmailPreview({ preparedDraft, onExistingDraft, email, report, emailDraft, referral, selectedFileIds, confirmed, sending, sent, error, message, refresh, onBack, onReviewComplete, onPrepareDirect, onPrepareOutlook, onOutlookSent }: {
  preparedDraft: OutlookDraftView | null; onExistingDraft: (draft: OutlookDraftView | null) => void;
  email: ChartPayload["email"]; report: AssessmentSummaryReport | null; emailDraft?: HandoffRecipients; referral: Referral;
  selectedFileIds: string[];
  confirmed: boolean; sending: boolean; sent: boolean; error: string; message: string; refresh: React.ReactNode;
  onBack: () => void; onReviewComplete: () => void;
  onPrepareDirect: (snapshotId?: string) => Promise<CommunicationView>;
  onPrepareOutlook: (token: string, delivery?: "outlook" | "assessor") => Promise<OutlookDraftView | undefined>; onOutlookSent: () => void;
}) {
  const selectedNames = selectedPacketFiles(email, selectedFileIds).map((file) => file.name);
  const readinessReasons = handoffReadinessReasons(email, referral, selectedFileIds, emailDraft, confirmed, sending);
  if (!preparedDraft && !email.example_only) return <div className={styles.composeScroll} style={{ padding: "20px 24px" }}>
    <DirectHandoffPreview refresh={refresh} prepare={onPrepareDirect} onBack={onBack} onDone={onReviewComplete} ready={readinessReasons.length === 0} sending={sending} readinessReasons={readinessReasons}
      editor={done => <MeetClientMessageEditor initialEditing onEditComplete={done} summary={report?.meetClient} preview={email.preview} preparedBy={email.prepared_by ?? ""}
        attachments={selectedNames} draft={emailDraft} admissionDate={getPlannedAdmissionDate(referral)} disabled={sending} />} />
  </div>;
  const composerReadOnly = [!email.can_edit_recipients, sending, sent, Boolean(preparedDraft)].some(Boolean);
  const renderMessagePreview = () => (preparedDraft ? <PreparedDraftDetails draft={preparedDraft} /> : <>
        <div className={styles.addressRow}><span>Final sender</span><strong>You, from your own email</strong></div>
        <div className={styles.addressRow}><span>To</span><span>{emailDraft?.fields.to.map((contact) => contact.email).join("; ") || "No recipients"}</span></div>
        {emailDraft?.fields.cc.length ? <div className={styles.addressRow}><span>Cc</span><span>{emailDraft.fields.cc.map((contact) => contact.email).join("; ")}</span></div> : null}
        <MeetClientMessageEditor demo={email.example_only} summary={report?.meetClient} preview={email.preview} preparedBy={email.prepared_by ?? ""}
          attachments={selectedNames} draft={emailDraft} admissionDate={getPlannedAdmissionDate(referral)} disabled={composerReadOnly} />
        {!email.example_only ? <details className={styles.deliveryDetails}><summary>Delivery details</summary>
          {readinessReasons.length ? <ul>{readinessReasons.map((blocker) => <li key={blocker}>{blocker}</li>)}</ul> : null}
          {refresh}{renderPacketAccess(email, sent, referral.id)}
        </details> : null}
      </>);
  const renderCompletion = () => <footer className={styles.toolbar}>
    <button type="button" className={styles.textButton} onClick={onBack}>Back</button>
    <button type="button" className={styles.sendButton} disabled={!sent && !handoffDraftReady(emailDraft)} onClick={onReviewComplete}>{email.example_only ? "Finish demo review" : "Done"}<Check size={18} aria-hidden="true" /></button>
  </footer>;
  return <div className={styles.composer} data-guide-target="chart-email-handoff">
    <div className={styles.composeScroll}>
      {email.example_only ? <p role="status" className={styles.demoNotice}>Not production yet — no draft will be created and no email will be sent.</p> : null}
      {renderMessagePreview()}
    </div>
    <ChartStatusMessage error={error} message={message} />
    {emailDraft && !preparedDraft ? <HandoffDraftStatus value={emailDraft} /> : null}
    {sent || email.example_only ? renderCompletion() : <footer className={`${styles.toolbar} ${styles.outlookToolbar}`}>
      {!preparedDraft ? <button type="button" className={styles.textButton} disabled={sending} onClick={onBack}>Back to recipients</button> : null}
      <OutlookHandoffControls selected referralId={referral.id} demo={false} ready={canSendHandoff(email, referral, selectedFileIds, emailDraft, confirmed, sending)} readinessReasons={readinessReasons} sending={sending}
        onPrepare={onPrepareOutlook} onEmail={() => onPrepareOutlook("", "assessor")} onSent={onOutlookSent} onExistingDraft={onExistingDraft} />
    </footer>}
  </div>;
}

function handoffReadinessReasons(email: ChartPayload["email"], referral: Referral, selectedFileIds: string[], draft: HandoffRecipients | undefined, confirmed: boolean, sending: boolean): string[] {
  if (sending) return ["Preparing your handoff. Please wait."];
  const reasons = [...email.base_blockers];
  const dateIssue = plannedAdmissionDateError(getPlannedAdmissionDate(referral));
  if (dateIssue) reasons.push(dateIssue);
  const selectionIssue = packetSelectionIssue(email, selectedFileIds);
  if (selectionIssue) reasons.push(selectionIssue);
  if (!email.can_send) reasons.push("This workspace cannot prepare a handoff with your current access. Ask an administrator to check your access.");
  if (!draft || draft.loading) reasons.push("Loading the saved recipients and message. Please wait.");
  else if (draft.error) reasons.push(draft.error);
  else if (draft.hasPendingRecipients) reasons.push("Go back to recipients and press Enter or + to add the unfinished address.");
  else if (!draft.fields.to.length) reasons.push("Go back to recipients and add at least one authorized recipient to the To list.");
  else if (!confirmed) reasons.push("Go back to recipients and confirm that each person is authorized to receive this client's information.");
  return reasons;
}

function canSendHandoff(email: ChartPayload["email"], referral: Referral, selectedFileIds: string[], draft: HandoffRecipients | undefined, confirmed: boolean, sending: boolean) {
  return !sending && handoffReadinessReasons(email, referral, selectedFileIds, draft, confirmed, sending).length === 0;
}


function EmptyState({ text, onRetry }: { text: string; onRetry?: () => void }) {
  return <div className="flex min-h-52 flex-col items-center justify-center border border-dashed border-[#cfd7d2] bg-[#fafcfb] px-6 text-center text-[12px] text-[#66706b]"><p>{text}</p>{onRetry ? <button type="button" onClick={onRetry} className="mt-3 flex items-center gap-2 font-black text-[#0f8b73]"><RefreshCw size={13} /> Retry</button> : null}</div>;
}

function formatDate(value: string) {
  if (!value) return "Not recorded";
  const parsed = new Date(`${value}T12:00:00`);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" });
}

function formatTimestamp(value: string) {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleString([], { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
}

function formatBytes(value: number) {
  if (!Number.isFinite(value) || value <= 0) return "0 KB";
  if (value < 1024 * 1024) return `${Math.max(1, Math.round(value / 1024))} KB`;
  return `${(value / (1024 * 1024)).toFixed(value < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}

function retryableSendError(error: unknown) {
  return error instanceof PipelineApiError && (error.payload as { retryable?: boolean } | undefined)?.retryable === true;
}

function renderPacketAccess(email: ChartPayload["email"], sent: boolean, referralId: number) {
  return email.can_edit_recipients && !email.example_only ? <AdmissionPacketAccessControls key={sent ? "sent" : "pending"} referralId={referralId} /> : null;
}

function PreparedDraftDetails({ draft }: { draft: OutlookDraftView }) {
  const [copyStatus, setCopyStatus] = useState("");
  const copyAddresses = async (label: "To" | "Cc", addresses: string[]) => {
    try {
      await navigator.clipboard.writeText(addresses.join("; "));
      setCopyStatus(`${label} addresses copied`);
    } catch {
      setCopyStatus("Could not copy automatically. Select the addresses above and copy them.");
    }
  };
  const addressRow = (label: "To" | "Cc", addresses: string[]) => <div className={styles.addressRow}>
    <span>{label}</span>
    <div className={styles.preparedAddresses}>
      <span>{addresses.join("; ") || "None"}</span>
      {draft.delivery_method === "assessor_email" && addresses.length ? <button type="button" className={styles.copyAddresses} aria-label={`Copy ${label} addresses`} onClick={() => void copyAddresses(label, addresses)}>Copy</button> : null}
    </div>
  </div>;
  return <section className={styles.recipientSection} style={{ overflowWrap: "anywhere" }} aria-label="Prepared handoff details">
    <h3>{draft.delivery_method === "assessor_email" ? "Recipients for your forward" : "Prepared handoff"}</h3>
    <p>{draft.delivery_method === "assessor_email" ? `Forward the Alamo Admissions email in ${draft.mailbox} with every attachment. Copy the reviewed addresses below.` : `Use the prepared message in ${draft.mailbox}. To change the message, recipients or files, prepare a replacement below.`}</p>
    <p>Check the current-medication list in this prepared copy before sending. Later changes in Pipeline do not update an email already prepared.</p>
    {draft.to_recipients ? <>
      {addressRow("To", draft.to_recipients)}
      {addressRow("Cc", draft.cc_recipients ?? [])}
    </> : null}
    {copyStatus ? <p className={styles.copyStatus} role="status">{copyStatus}</p> : null}
    <p>Assessment version {draft.assessment_version} · {draft.file_count} files in the prepared packet.</p>
  </section>;
}
