"use client";

/* eslint-disable @next/next/no-img-element -- Private no-store thumbnails require the signed-in browser request. */

import { useEffect, useMemo, useState, type ReactNode } from "react";
import dynamic from "next/dynamic";
import { ArrowLeft, ArrowRight, CircleAlert, FileText, ImageOff, LoaderCircle, Search, X } from "lucide-react";

import type {
  ClinicalClientRecord,
  ClinicalClientDocumentSearchResponse,
  ClinicalClientFact,
  ClinicalClientFactEvidenceResponse,
  ClinicalClientSourceDocument,
} from "@/lib/clinical/clinical-contracts";
import {
  hasReadableClinicalValue,
  humanizeClinicalField,
} from "@/lib/clinical/clinical-value-presentation";
import { fetchPipelineJson, readPipelineJsonCache, PipelineApiError, usePipelineDataGeneration } from "@/lib/auth/authenticated-fetch";
import type { ClientHistoryProjection } from "@/lib/pipeline/client-history-contracts";
import {
  buildClientEpisodeSummaries,
  buildClientProfileSections,
  describeClientStayCount,
  type ClientEpisodeSummary,
  type ClientProfileFact,
  type ClientProfileSection,
} from "@/lib/pipeline/client-profile-presentation";
import {
  buildClientMedicalChart,
  removePromotedClientProfileFacts,
} from "@/lib/pipeline/client-medical-chart";
import {
  formatClientIdentityTitle,
  resolveClientCommunity,
  resolveClientGender,
} from "@/lib/pipeline/client-identity-presentation.mjs";
import { recordRecentDestination } from "@/lib/pipeline/recent-destinations";
import type { Referral, ReferralFile } from "@/lib/pipeline/referral-types";
import type { UnifiedClientProfileResponse } from "@/lib/pipeline/unified-profile-contracts";
import type { PipelineAssessmentRecord } from "@/lib/assessment/assessment-records";
import type { AssessmentToolFieldKey } from "@/lib/assessment/assessment-tool-schema";
import ClientAssessmentSummary from "@/components/pipeline/ClientAssessmentSummary";
import {
  IdentityReviewControls,
  IdentitySuggestionControls,
} from "@/components/pipeline/ClientIdentityReview";
import ClientMedicalChart, { ChartFacts, type ChartEditActions } from "@/components/pipeline/ClientMedicalChart";
import { ClientAssessmentRecords } from "@/components/pipeline/ClientAssessmentRecord";
import folderStyles from "./ClientFolder.module.css";
import StartReferralFromChart from "@/components/pipeline/StartReferralFromChart";
import { clientChartRecord, clientChartAssessments, clientReferralSections, clientSourceSections, referralChartEditFields, type ReferralChartEditField } from "@/lib/pipeline/client-chart-context";
import { useDesignV2 } from "@/components/design/DesignSwitch";

const ReferralFilePreviewDialog = dynamic(() => import("./ReferralFilePreviewDialog"), { ssr: false });

export default function ClientProfileView({
  residentKey,
  onBack,
  onOpenWorkspace,
}: {
  residentKey: string;
  onBack: () => void;
  onOpenWorkspace: (referral: Pick<Referral, "id" | "name" | "community">) => void;
}) {
  return <ClientProfileLoader key={residentKey} residentKey={residentKey} onBack={onBack} onOpenWorkspace={onOpenWorkspace} />;
}

function ClientProfileLoader({
  residentKey,
  onBack,
  onOpenWorkspace,
}: {
  residentKey: string;
  onBack: () => void;
  onOpenWorkspace: (referral: Pick<Referral, "id" | "name" | "community">) => void;
}) {
  const [profile, setProfile] = useState<UnifiedClientProfileResponse | null>(() =>
    readPipelineJsonCache<UnifiedClientProfileResponse>(`/api/profiles/${encodeURIComponent(residentKey)}`) ?? null,
  );
  const [isLoading, setIsLoading] = useState(!profile);
  const [error, setError] = useState("");
  const [reloadKey, setReloadKey] = useState(0);
  const dataGeneration = usePipelineDataGeneration();

  useEffect(() => {
    const controller = new AbortController();

    fetchPipelineJson<UnifiedClientProfileResponse>(
      `/api/profiles/${encodeURIComponent(residentKey)}`,
      { cache: "no-store", signal: controller.signal, ...(reloadKey || dataGeneration ? { headers: { "x-pipeline-refresh": "1" } } : {}) },
      { cacheTtlMs: 60_000, bypassCache: reloadKey > 0 },
    )
      .then((payload) => {
        if (controller.signal.aborted) return;
        setError("");
        const identity = profileIdentity(payload);
        recordRecentDestination({
          id: `profile:${payload.client.canonical_client_id || residentKey}`,
          kind: "profile",
          screen: "profile",
          title: identity.title.slice(0, 200),
          detail: identity.community || "Client profile",
          clientId: payload.client.canonical_client_id || residentKey,
        });
        setProfile(payload);
      })
      .catch((loadError) => {
        if (!controller.signal.aborted) {
          setError(profileLoadMessage(loadError));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setIsLoading(false);
      });

    return () => controller.abort();
  }, [residentKey, reloadKey, dataGeneration]);

  if (isLoading) {
    return <ProfileShell><ProfileSkeleton onBack={onBack} /></ProfileShell>;
  }

  if (error || !profile) {
    return (
      <ProfileShell>
        <div className="border-l-2 border-[#a63d2f] bg-[#fff7f5] px-4 py-3 text-[13px] text-[#59332d]" role="alert">
          <div className="font-black">This client profile could not be loaded.</div>
          <div className="mt-1">{error || "The admitted-client profile is unavailable."}</div>
        </div>
        <div className="mt-3 flex items-center gap-5">
          <button
            type="button"
            className="h-8 text-[12px] font-black text-[#a63d2f] hover:text-[#7d2d23]"
            onClick={() => {
              setError("");
              setIsLoading(true);
              setReloadKey((value) => value + 1);
            }}
          >
            Retry
          </button>
          <BackButton onClick={onBack} />
        </div>
      </ProfileShell>
    );
  }

  return (
    <ResidentProfile
      profile={profile}
      onBack={onBack}
      onOpenWorkspace={onOpenWorkspace}
      onConnectionChanged={() => setReloadKey((value) => value + 1)}
    />
  );
}

function profileLoadMessage(error: unknown) {
  if (error instanceof PipelineApiError && error.status >= 500) {
    return "Referral information is temporarily unavailable. Retry, or return to clients; the current census is unchanged.";
  }
  return error instanceof Error ? error.message : "The admitted-client profile is unavailable.";
}

export function ClientChartRecord({ profile, sourceReferralId, headerActions, children, assessment, onEditReferralField, onEditAssessmentField, intakeReferral, excludeReferralAssessments = false }: {
  profile: UnifiedClientProfileResponse;
  sourceReferralId: number;
  headerActions?: ReactNode;
  children?: ReactNode;
  assessment?: PipelineAssessmentRecord;
  /** Redesign Chart home: this referral's assessments live in the Assessment tab; earlier ones stay. */
  excludeReferralAssessments?: boolean;
  onEditReferralField?: (field: ReferralChartEditField) => void;
  onEditAssessmentField?: (field: AssessmentToolFieldKey) => void;
  intakeReferral?: Referral;
}) {
  return <ResidentProfile profile={profile} onBack={() => {}} onOpenWorkspace={() => {}} onConnectionChanged={() => {}}
    assessmentRecords={excludeReferralAssessments ? profile.pipeline.assessments.filter((record) => record.referral_id !== sourceReferralId) : clientChartAssessments(profile, sourceReferralId, assessment)}
    embedded sourceReferralId={sourceReferralId} headerActions={headerActions} additionalContent={children} onEditReferralField={onEditReferralField}
    editableAssessmentId={assessment?.assessment_id} onEditAssessmentField={onEditAssessmentField} intakeReferral={intakeReferral} />;
}

function ResidentProfile({
  profile,
  onBack,
  onOpenWorkspace,
  onConnectionChanged,
  embedded = false,
  additionalContent,
  sourceReferralId,
  headerActions,
  assessmentRecords = profile.pipeline.assessments,
  onEditReferralField,
  editableAssessmentId,
  onEditAssessmentField,
  intakeReferral,
}: {
  profile: UnifiedClientProfileResponse;
  onBack: () => void;
  onOpenWorkspace: (referral: Pick<Referral, "id" | "name" | "community">) => void;
  onConnectionChanged: () => void;
  embedded?: boolean;
  additionalContent?: ReactNode;
  sourceReferralId?: number;
  headerActions?: ReactNode;
  assessmentRecords?: PipelineAssessmentRecord[];
  onEditReferralField?: (field: ReferralChartEditField) => void;
  editableAssessmentId?: string;
  onEditAssessmentField?: (field: AssessmentToolFieldKey) => void;
  intakeReferral?: Referral;
}) {
  const client = profile.client;
  const resident = profile.resident;
  const pipelineOnly = profile.profile_origin === "pipeline";
  const history = profile.history ?? UNAVAILABLE_CLIENT_HISTORY;
  const completeness = useMemo(() => getCompleteness(profile), [profile]);
  const identity = profileIdentity(profile);
  const chart = useMemo(() => {
    const record: ClinicalClientRecord = {
      ...clientChartRecord(profile),
      display_name: identity.title,
      resident_name: identity.title,
      gender: identity.gender,
      episode_count: client.episode_count,
    };
    const sections = buildClientProfileSections(record);
    return {
      sections,
      detailSections: removePromotedClientProfileFacts(sections),
      episodes: buildClientEpisodeSummaries(client.resident_episode_history),
    };
  }, [client, identity.gender, identity.title, profile]);
  const medicalChart = buildClientMedicalChart(
    {
      name: identity.title,
      gender: identity.gender,
      community: identity.community || "Not documented",
    },
    resident,
    chart.sections,
    profile.pipeline.assessments,
  );
  // Redesign Chart home: this referral's files and signed assessment already show above
  // (Documents, Assessment summary, Assessment), so only other episodes' records repeat here.
  const homeChart = useDesignV2() && Boolean(intakeReferral);
  const completedAssessments = profile.pipeline.assessments.filter((assessment) => assessment.status === "complete" && assessment.signed_at && !(homeChart && assessment.referral_id === sourceReferralId));
  const otherDocuments = homeChart ? profile.pipeline.documents.filter((document) => document.referralId !== sourceReferralId) : profile.pipeline.documents;
  const referralEditActions: ChartEditActions | undefined = onEditReferralField
    ? Object.fromEntries(Object.entries(referralChartEditFields).map(([label, field]) => [label, () => onEditReferralField(field)])) : undefined;
  // The summary may belong to a connected census record or another episode.
  // Only expose intake edits when this workspace owns the displayed values.
  const summaryEditActions = pipelineOnly && profile.pipeline.referrals[0]?.id === sourceReferralId ? { ...referralEditActions } : undefined;
  if (summaryEditActions && completedAssessments.length) {
    delete summaryEditActions["Medications on record"];
    delete summaryEditActions["Conserved status"];
  }

  const newIntakeSource = profile.pipeline.referrals.find((referral) => referral.id === sourceReferralId)
    ?? profile.pipeline.referrals[0];
  const renderChartHeading = () => <>
        {!embedded ? <StartReferralFromChart sourceReferralId={newIntakeSource?.id}
          allowed={Boolean(newIntakeSource?.clientId && !newIntakeSource.chartSource)} /> : null}

        {profile.freshness.status === "stale" || profile.freshness.warning ? (
          <div className="mt-4 border-l-2 border-[#b07b21] bg-[#fffaf0] px-4 py-3 text-[12px] text-[#5d4925]" role="status">
            {profile.freshness.warning || "This resident profile is older than its target freshness window."}
          </div>
        ) : null}

        {!intakeReferral ? <div className={folderStyles.chartSummary}>
          <ClientMedicalChart
            chart={medicalChart}
            dataAsOf={profile.data_as_of}
            sourceLabel={clientProfileSourceLabel(pipelineOnly)}
            headerActions={headerActions}
            editActions={summaryEditActions}
          />
        </div> : null}
  </>;

  const renderIdentityConnection = () => (
    <>{profile.pipeline.connection.status === "candidate" ? (
            <ProfileSection title="Identity review" detail="Confirm the client before records are joined">
              <IdentityReviewControls
                profile={profile}
                residentDisplayName={identity.title}
                formatDate={formatDate}
                onConnectionChanged={onConnectionChanged}
              />
            </ProfileSection>
          ) : null}

          {profile.pipeline.connection.status === "unlinked" && profile.pipeline.connection.suggestions.length > 0 ? (
            <ProfileSection title="Identity connection" detail="Create a review candidate before records are joined">
              <IdentitySuggestionControls profile={profile} onConnectionChanged={onConnectionChanged} />
            </ProfileSection>
          ) : null}</>
  );

  return (
    <ClientChartContainer embedded={embedded} title={identity.title} onBack={onBack}>
        {renderChartHeading()}

        <div className="mt-5 min-w-0 space-y-5">
          {renderIdentityConnection()}

          <ClientAssessmentRecords assessments={assessmentRecords} referrals={profile.pipeline.referrals} editableAssessmentId={editableAssessmentId} onEditField={onEditAssessmentField} />

          {completedAssessments.length > 0 ? (
            <ProfileSection title="Assessments">
              <ClientAssessmentSummary
                assessments={completedAssessments}
                connection={profile.pipeline.connection}
              />
            </ProfileSection>
          ) : null}

          <ClientWorkspaceHistorySection
            embedded={embedded}
            referrals={profile.pipeline.referrals}
            onOpenWorkspace={onOpenWorkspace}
          />

          {!intakeReferral ? <ProfileSection title="Client information" detail="Clinical, support, and stay details">
            <CuratedClientRecord sections={chart.detailSections} editActions={summaryEditActions} />
            {!pipelineOnly ? (
              <ClientStayHistory episodes={chart.episodes} history={history} />
            ) : null}
          </ProfileSection> : null}

          {!homeChart || client.source_documents.length || otherDocuments.length ? <ClientFilesSection
            canonicalClientId={client.canonical_client_id}
            sourceDocuments={client.source_documents}
            referralDocuments={otherDocuments}
          /> : null}
          <ClientRecordedInformation profile={profile} sourceReferralId={sourceReferralId} editActions={referralEditActions} intakeReferral={intakeReferral} />

          {!intakeReferral && !pipelineOnly && client.canonical_client_id ? (
            <ProfileSection title="Record quality" detail={`${completeness.complete} of ${completeness.total} tracked fields`}>
              <RecordQualitySummary completeness={completeness} historyDataAsOf={history.data_as_of} />
            </ProfileSection>
          ) : null}
          {additionalContent}
        </div>
    </ClientChartContainer>
  );
}

function ClientRecordedInformation({ profile, sourceReferralId, editActions, intakeReferral }: { profile: UnifiedClientProfileResponse; sourceReferralId?: number; editActions?: ChartEditActions; intakeReferral?: Referral }) {
  const client = profile.client;
  // The redesign's Chart already names the referral and shows its summary near the top; don't repeat them here.
  const quiet = useDesignV2() && Boolean(intakeReferral);
  const referralSections = clientReferralSections(profile, intakeReferral, quiet ? ["summary", "decision"] : []);
  return <>
    {referralSections.length > 0 ? <ProfileSection title="Referral information" detail={intakeReferral && !quiet ? "Other recorded referral details" : undefined}>
      <CuratedClientRecord sections={referralSections} editActions={editActions} editableSectionKey={`referral:${sourceReferralId}`} hideSingleLabel={quiet} />
    </ProfileSection> : null}
    <ClientSourceNotes sections={clientSourceSections(profile)} />
    {profile.pipeline.source_warnings?.map((warning) => <p key={warning} role="alert" className="text-[13px] text-[#a4473c]">{warning}</p>)}
    {client.facts.length > 0 ? <ProfileSection title="Source-backed information" detail="Extracted packet facts">
      <ClientFactReview canonicalClientId={client.canonical_client_id} facts={client.facts} documents={client.source_documents} />
    </ProfileSection> : null}
  </>;
}

function ClientChartContainer({ embedded, title, onBack, children }: { embedded: boolean; title: string; onBack: () => void; children: ReactNode }) {
  const designV2 = useDesignV2();
  // Redesign: the client's chart reads like an open record: name as the page title, the Chart's
  // blue wash, and white cards on it, instead of a manila folder (docs/design/DECISIONS.md, "Client profile").
  if (!embedded && designV2) return <main aria-label={`Client profile for ${title}`} className="h-full min-h-0 overflow-y-auto overscroll-y-contain bg-page text-ink [scrollbar-gutter:stable]">
    <div data-testid="profile-workspace" data-performance-ready="profile" className="mx-auto w-full max-w-[1640px] px-4 pb-[calc(3rem+env(safe-area-inset-bottom))] pt-4 sm:px-6 lg:px-8">
      <BackButton onClick={onBack} />
      <h1 className="mt-2 mb-4 text-title text-ink">{title}</h1>
      <div data-testid="client-profile-folder" data-client-profile-sheet className="rounded-sheet border border-stage-blue-border bg-(image:--stage-blue-column) p-3 sm:p-4">
        <div className="flex flex-col gap-4">{children}</div>
      </div>
    </div>
  </main>;
  if (embedded) return <div data-testid="profile-workspace" data-performance-ready="profile" className={`${folderStyles.embeddedRecord} bg-white pb-6 text-[#111111]`}>{children}</div>;
  return <main aria-label={`Client profile for ${title}`} className="h-full min-h-0 overflow-y-auto overscroll-y-contain pipeline-page-surface text-[#111111] [scrollbar-gutter:stable]">
    <div data-testid="profile-workspace" data-performance-ready="profile" className="mx-auto w-full max-w-[1800px] px-4 pb-[calc(3rem+env(safe-area-inset-bottom))] pt-4 sm:px-6 sm:pb-[calc(4rem+env(safe-area-inset-bottom))] lg:px-8">
      <BackButton onClick={onBack} />
      <div data-testid="client-profile-folder" className={folderStyles.recordFolder}>
        <strong className={folderStyles.tab}><span className={folderStyles.tabLabel}>{title}</span></strong>
        <div className={folderStyles.body}>
          <div className={`${folderStyles.paper} ${folderStyles.recordPaper}`}>{children}</div>
        </div>
      </div>
    </div>
  </main>;
}

function ClientSourceNotes({ sections }: { sections?: ClientProfileSection[] }) {
  if (!sections?.length) return null;
  return <ProfileSection title="Source notes"><details><summary className="cursor-pointer text-[12px] font-bold text-[#0f8b73]">Show original notes and sources</summary>
    <div className="mt-4"><CuratedClientRecord sections={sections} /></div>
  </details></ProfileSection>;
}

function ClientWorkspaceHistory({
  referrals,
  onOpenWorkspace,
}: {
  referrals: Referral[];
  onOpenWorkspace: (referral: Pick<Referral, "id" | "name" | "community">) => void;
}) {
  return (
    <div className="divide-y divide-[#d9dfdc] border-y border-[#d9dfdc]" role="list" aria-label="Client workspace history">
      {referrals.map((referral) => (
          <button
            key={referral.id}
            type="button"
            role="listitem"
            onClick={() => onOpenWorkspace(referral)}
            className="group grid w-full gap-2 px-4 py-3 text-left hover:bg-[#f4f8f6] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#0f8b73] sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center"
          >
            <span className="min-w-0">
              <strong className="block truncate text-[13px] text-[#17231e]">{referral.community}</strong>
              <span className="mt-1 block text-[10px] text-[#69726e]">{referral.owner ? `Source owner: ${referral.owner}` : "Source owner not recorded"}</span>
            </span>
            <span className="flex items-center gap-2 text-[10px] font-black text-[#0f8b73]">
              Open
              <ArrowRight size={14} className="transition-transform group-hover:translate-x-0.5" aria-hidden="true" />
            </span>
          </button>
      ))}
    </div>
  );
}

function ClientWorkspaceHistorySection({
  embedded = false,
  referrals,
  onOpenWorkspace,
}: {
  embedded?: boolean;
  referrals: Referral[];
  onOpenWorkspace: (referral: Pick<Referral, "id" | "name" | "community">) => void;
}) {
  if (embedded || referrals.length === 0) return null;
  return (
    <ProfileSection title="Workspaces" detail={formatCount(referrals.length, "workspace")}>
      <ClientWorkspaceHistory referrals={referrals} onOpenWorkspace={onOpenWorkspace} />
    </ProfileSection>
  );
}

const UNAVAILABLE_CLIENT_HISTORY: ClientHistoryProjection = {
  status: "unavailable",
  source: null,
  data_as_of: null,
  imported_at: null,
  warning: "Placement history is temporarily unavailable. The current governed resident profile is still shown.",
  episode_count: 0,
  current_episode_count: 0,
  discharged_episode_count: 0,
  first_admit_date: null,
  latest_admit_date: null,
  quality_flags: [],
  episodes: [],
};

function CuratedClientRecord({ sections, editActions, editableSectionKey, hideSingleLabel }: { sections: ClientProfileSection[]; editActions?: ChartEditActions; editableSectionKey?: string; hideSingleLabel?: boolean }) {
  if (sections.length === 0) {
    return <EmptyChartMessage>No additional client information is available in the current clinical record.</EmptyChartMessage>;
  }

  return (
    <div className="border-y border-[#d9dfdc]">
      {sections.map((section) => (
        <section key={section.key} className="border-b border-[#d9dfdc] last:border-b-0">
          <h3 className={hideSingleLabel && sections.length === 1 ? "sr-only" : "bg-[#f5f7f6] px-4 py-3 text-[16px] font-bold text-[#244b41] lg:px-5"}>
            {section.label}
          </h3>
          <ChartFacts facts={section.facts} className="px-4 py-4 lg:px-6" editActions={!editableSectionKey || section.key === editableSectionKey ? editActions : undefined} editHint="Edit in intake" />
        </section>
      ))}
    </div>
  );
}

function ClientStayHistory({
  episodes,
  history,
}: {
  episodes: ClientEpisodeSummary[];
  history: UnifiedClientProfileResponse["history"];
}) {
  // Without governed stays, the history projection explains itself, including
  // an unavailable or conflicting read, rather than an empty-looking list.
  const useProjectedHistory = episodes.length === 0;
  const stays = describeClientStayCount(episodes, history);

  return (
    <section aria-labelledby="client-stay-history" className="mt-6 border-t-2 border-[#b8c4be] pt-4">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h3 id="client-stay-history" className="text-[13px] font-black tracking-[-0.01em] text-[#17231e]">
          Stay history
        </h3>
        <span data-testid="client-stay-count" className="text-[12px] font-bold text-[#59645e]">{stays.label}</span>
      </div>
      {stays.note ? <p className="mt-2 text-[12px] leading-5 text-[#59645e]">{stays.note}</p> : null}
      <div className="mt-3">
        {useProjectedHistory
          ? <ClientHistorySummary history={history} />
          : <GovernedEpisodeHistory episodes={episodes} />}
      </div>
    </section>
  );
}

function ClientFilesSection({
  canonicalClientId,
  sourceDocuments,
  referralDocuments,
}: {
  canonicalClientId: string;
  sourceDocuments: ClinicalClientSourceDocument[];
  referralDocuments: ReferralFile[];
}) {
  const total = sourceDocuments.length + referralDocuments.length;

  return (
    <section aria-labelledby="client-files-heading" className="border-2 border-[#aebbb5] bg-white">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#bfcac5] bg-[#f3f7f5] px-5 py-3.5 md:px-6">
        <h2 id="client-files-heading" className="flex items-center gap-2 text-[16px] font-black tracking-[-0.01em] text-[#17231e]">
          <FileText size={17} className="text-[#2f8475]" aria-hidden="true" />
          Client files
        </h2>
        <span className="text-[11px] font-black text-[#52605a]">{formatCount(total, "file")}</span>
      </div>
      <div className="space-y-7 px-5 py-5 md:px-6">
        {sourceDocuments.length > 0 ? (
          <FileCollection title="Clinical source files" count={sourceDocuments.length}>
            <ClientDocumentSearch canonicalClientId={canonicalClientId} documents={sourceDocuments} />
            <ClinicalSourceDocumentGallery canonicalClientId={canonicalClientId} documents={sourceDocuments} />
          </FileCollection>
        ) : null}
        {referralDocuments.length > 0 ? (
          <FileCollection title="Referral files" count={referralDocuments.length}>
            <ClientDocumentGallery documents={referralDocuments} />
          </FileCollection>
        ) : null}
        {total === 0 ? <EmptyChartMessage>No files are attached to this client.</EmptyChartMessage> : null}
      </div>
    </section>
  );
}

function FileCollection({
  title,
  count,
  children,
}: {
  title: string;
  count: number;
  children: ReactNode;
}) {
  const id = `client-files-${title === "Clinical source files" ? "clinical-source" : "referral"}`;
  return (
    <section aria-labelledby={id}>
      <div className="mb-4 flex items-baseline justify-between gap-3 border-b border-[#d9dfdc] pb-2.5">
        <h3 id={id} className="text-[12px] font-black text-[#222b27]">{title}</h3>
        <span className="text-[10px] font-bold text-[#737b77]">{count}</span>
      </div>
      {children}
    </section>
  );
}

function GovernedEpisodeHistory({ episodes }: { episodes: ClientEpisodeSummary[] }) {
  if (episodes.length === 0) {
    return <EmptyChartMessage>No stay history is available for this client.</EmptyChartMessage>;
  }

  return (
    <div className="space-y-3" aria-label="Referral episodes">
      {episodes.map((episode, index) => episode.facts.length > 0 ? (
          <details key={episode.key} open={index === 0} className="border-b border-[#d9d9d9]">
            <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-3 py-3">
              {episode.community ? <span className="text-[13px] font-black text-[#111111]">{episode.community}</span> : null}
              {episode.period ? <span className="text-[11px] text-[#737373]">{episode.period}</span> : null}
            </summary>
            <FactGrid facts={episode.facts} className="pb-5" />
          </details>
        ) : (
          <div key={episode.key} className="flex flex-wrap items-center justify-between gap-3 border-b border-[#d9d9d9] py-3">
            {episode.community ? <span className="text-[13px] font-black text-[#111111]">{episode.community}</span> : null}
            {episode.period ? <span className="text-[11px] text-[#737373]">{episode.period}</span> : null}
          </div>
        ))}
    </div>
  );
}

function ClientHistorySummary({ history }: { history: UnifiedClientProfileResponse["history"] }) {
  if (history.status !== "available") {
    const alert = history.status === "identity_conflict";
    return (
      <div
        className={`border-l-2 px-4 py-3 text-[12px] leading-5 ${
          alert
            ? "border-[#a63d2f] bg-[#fff7f5] text-[#59332d]"
            : "border-[#d9d9d9] bg-[#f8f8f8] text-[#595959]"
        }`}
        role={alert ? "alert" : "status"}
      >
        {history.warning}
      </div>
    );
  }

  return (
    <div>
      <div className="border-l-2 border-[#b07b21] bg-[#fffaf0] px-4 py-3 text-[11px] leading-5 text-[#5d4925]" role="status">
        {history.warning}
      </div>
      <div className="mt-4 text-[12px] leading-6 text-[#4f5753]" aria-label="Placement history summary">
        {formatCount(history.episode_count, "placement episode")} recorded from {formatDate(history.first_admit_date)} through {formatDate(history.latest_admit_date)}.
        <span className="ml-1 text-[#737b77]">History data through {formatDate(history.data_as_of)}.</span>
      </div>
      {history.quality_flags.length > 0 ? (
        <div className="mt-3 flex items-start gap-2 text-[11px] text-[#8a5a10]">
          <CircleAlert size={14} className="mt-0.5 shrink-0" />
          <span>Source rows overlap for this resident. Both versions remain visible for review.</span>
        </div>
      ) : null}
      <div className="mt-5 overflow-x-auto">
        <table className="w-full min-w-[820px] border-collapse text-left">
          <thead>
            <tr className="border-y border-[#d9d9d9] text-[9px] font-black uppercase tracking-[0.1em] text-[#737373]">
              <th className="px-2 py-3">Admission</th>
              <th className="px-2 py-3">Community</th>
              <th className="px-2 py-3">Outcome</th>
              <th className="px-2 py-3">Prior setting</th>
              <th className="px-2 py-3">Clinical context</th>
            </tr>
          </thead>
          <tbody>
            {history.episodes.map((episode, index) => (
              <tr key={`${episode.admit_date}-${episode.community}-${index}`} className="border-b border-[#e5e5e5] align-top text-[11px] text-[#404040]">
                <td className="px-2 py-3.5">
                  <div className="font-black text-[#111111]">{formatDate(episode.admit_date)}</div>
                  <div className="mt-1 text-[#737373]">{episode.episode_days} days</div>
                </td>
                <td className="px-2 py-3.5">
                  <div className="font-semibold text-[#111111]">{episode.community}</div>
                  <div className="mt-1 text-[#737373]">{episode.county || "County not reported"}</div>
                </td>
                <td className="px-2 py-3.5">
                  <div className={`font-black ${episode.resident_status === "Current" ? "text-[#0f8b73]" : "text-[#595959]"}`}>
                    {episode.resident_status}
                  </div>
                  <div className="mt-1 max-w-[180px] text-[#737373]">
                    {episode.discharge_date ? formatDate(episode.discharge_date) : episode.discharge_reason || "No discharge recorded"}
                  </div>
                  {episode.quality_flags.length > 0 ? (
                    <div className="mt-2 text-[9px] font-black uppercase text-[#8a5a10]">Source conflict</div>
                  ) : null}
                </td>
                <td className="px-2 py-3.5">
                  <div className="max-w-[200px] font-semibold text-[#111111]">
                    {episode.prior_setting_bucket || "Not classified"}
                  </div>
                  <div className="mt-1 max-w-[200px] text-[#737373]">
                    {episode.facility_canonical || episode.referring_facility || "Referring facility not reported"}
                  </div>
                </td>
                <td className="px-2 py-3.5">
                  <div className="max-w-[260px] font-semibold text-[#111111]">
                    {episode.primary_diagnosis || "Primary diagnosis not reported"}
                  </div>
                  {episode.secondary_diagnoses.length > 0 ? (
                    <div className="mt-1 max-w-[260px] text-[#737373]">{episode.secondary_diagnoses.join(" · ")}</div>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function ClientDocumentGallery({ documents }: { documents: ReferralFile[] }) {
  const [preview, setPreview] = useState<ReferralFile | null>(null);
  if (documents.length === 0) {
    return (
      <div className="border-l-2 border-[#d9d9d9] bg-[#f8f8f8] px-4 py-3 text-[12px] leading-5 text-[#595959]">
        No files are attached to this client workspace.
      </div>
    );
  }

  return <>
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
      {documents.map((document) => (
        <article key={document.id} className="min-w-0 overflow-hidden border border-[#d9d9d9] bg-white">
          <DocumentThumbnail document={document} onOpen={() => setPreview(document)} />
          <div className="p-3.5">
            <div className="flex items-center justify-between gap-3">
              <span className="text-[9px] font-black uppercase tracking-[0.1em] text-[#0f8b73]">{document.category}</span>
              <span className="text-[9px] font-black uppercase text-[#737373]">{formatWorkflowStatus(document.status)}</span>
            </div>
            <div className="mt-2 break-words text-[12px] font-black leading-5 text-[#111111]">{document.name}</div>
            <div className="mt-2 text-[10px] leading-4 text-[#737373]">
              {document.referralId ? "Referral file" : "Client file"}{document.community ? ` · ${document.community}` : ""}
              {document.pageCount ? ` · ${document.pageCount} page${document.pageCount === 1 ? "" : "s"}` : ""}
            </div>
            <div className="mt-1 text-[10px] text-[#737373]">Uploaded {formatDate(document.uploadedAt)}</div>
            {document.previewUrl || document.downloadUrl ? (
              <button
                type="button"
                onClick={() => setPreview(document)}
                className="mt-3 inline-flex items-center gap-1.5 text-[10px] font-black text-[#0f8b73] hover:text-[#0a6a58]"
              >
                {document.previewUrl ? "Open file" : "Download file"} <ArrowRight size={12} />
              </button>
            ) : (
              <div className="mt-3 text-[10px] font-semibold text-[#8a6118]">Preview is still processing</div>
            )}
          </div>
        </article>
      ))}
    </div>
    {preview ? <ReferralFilePreviewDialog key={preview.id} file={preview} onClose={() => setPreview(null)} /> : null}
  </>;
}

function ClientFactReview({
  canonicalClientId,
  facts,
  documents,
}: {
  canonicalClientId: string;
  facts: ClinicalClientFact[];
  documents: ClinicalClientSourceDocument[];
}) {
  const [selectedFact, setSelectedFact] = useState<ClinicalClientFact | null>(null);

  return (
    <>
      <div className="divide-y divide-[#e5e5e5] border-y border-[#d9d9d9]">
        {facts.map((fact) => (
          <div key={fact.field_name} className="grid gap-2 py-3 sm:grid-cols-[180px_minmax(0,1fr)_auto] sm:items-start sm:gap-5">
            <div>
              <div className="text-[10px] font-black uppercase tracking-[0.08em] text-[#737373]">
                {humanizeClinicalField(fact.field_name)}
              </div>
              <div className={`mt-1 text-[9px] font-black uppercase ${factStatusClass(fact.completion_status)}`}>
                {factStatusLabel(fact.completion_status)}
              </div>
            </div>
            <div className="min-w-0 whitespace-pre-wrap text-[12px] leading-5 text-[#222222]">{formatClientFactValue(fact.value)}</div>
            {fact.evidence_count > 0 ? (
              <button
                type="button"
                className="inline-flex h-8 items-center gap-1.5 text-[10px] font-black text-[#0f8b73] hover:text-[#0a6a58] focus:outline-none focus:ring-2 focus:ring-[#0f8b73]"
                onClick={() => setSelectedFact(fact)}
              >
                {fact.evidence_count} source{fact.evidence_count === 1 ? "" : "s"}
              </button>
            ) : (
              <span className="text-[10px] text-[#8a8a8a]">No source citation</span>
            )}
          </div>
        ))}
      </div>
      {selectedFact ? (
        <ClientFactEvidenceDialog
          canonicalClientId={canonicalClientId}
          fact={selectedFact}
          documents={documents}
          onClose={() => setSelectedFact(null)}
        />
      ) : null}
    </>
  );
}

function ClientFactEvidenceDialog({
  canonicalClientId,
  fact,
  documents,
  onClose,
}: {
  canonicalClientId: string;
  fact: ClinicalClientFact;
  documents: ClinicalClientSourceDocument[];
  onClose: () => void;
}) {
  const [payload, setPayload] = useState<ClinicalClientFactEvidenceResponse | null>(null);
  const [error, setError] = useState("");
  const [isLoading, setIsLoading] = useState(true);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const documentById = useMemo(
    () => new Map(documents.map((document) => [document.document_id, document])),
    [documents],
  );

  useEffect(() => {
    const controller = new AbortController();
    setIsLoading(true);
    fetchPipelineJson<ClinicalClientFactEvidenceResponse>(
      factEvidencePath(canonicalClientId, fact.field_name),
      { cache: "no-store", signal: controller.signal },
    )
      .then(setPayload)
      .catch((loadError) => {
        if (!controller.signal.aborted) setError(loadError instanceof Error ? loadError.message : "Sources could not be loaded.");
      })
      .finally(() => {
        if (!controller.signal.aborted) setIsLoading(false);
      });
    return () => controller.abort();
  }, [canonicalClientId, fact.field_name]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  const loadMore = async () => {
    if (!payload?.next_cursor || isLoadingMore) return;
    setIsLoadingMore(true);
    setError("");
    try {
      const next = await fetchPipelineJson<ClinicalClientFactEvidenceResponse>(
        `${factEvidencePath(canonicalClientId, fact.field_name)}&cursor=${encodeURIComponent(payload.next_cursor)}`,
        { cache: "no-store" },
      );
      setPayload({ ...next, evidence: [...payload.evidence, ...next.evidence] });
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "More sources could not be loaded.");
    } finally {
      setIsLoadingMore(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/25 p-4" role="presentation" onMouseDown={onClose}>
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="client-fact-evidence-title"
        className="max-h-[86vh] w-full max-w-3xl overflow-hidden border border-[#cfcfcf] bg-white shadow-2xl"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="flex items-start justify-between gap-5 border-b border-[#d9d9d9] px-5 py-4">
          <div className="min-w-0">
            <div className="text-[9px] font-black uppercase tracking-[0.1em] text-[#0f8b73]">Source evidence</div>
            <h3 id="client-fact-evidence-title" className="mt-1 text-[18px] font-black text-[#111111]">
              {humanizeClinicalField(fact.field_name)}
            </h3>
            <p className="mt-1 text-[11px] leading-5 text-[#595959]">{formatClientFactValue(fact.value)}</p>
          </div>
          <button type="button" aria-label="Close source evidence" className="shrink-0 p-2 text-[#595959] hover:text-[#111111]" onClick={onClose}>
            <X size={18} />
          </button>
        </header>
        <div className="max-h-[calc(86vh-92px)] overflow-y-auto px-5 py-4">
          {isLoading ? <LoadingLine label="Loading source pages" /> : null}
          {error ? <InlineError>{error}</InlineError> : null}
          {!isLoading && payload?.evidence.length === 0 ? (
            <EmptyChartMessage>No page-level source evidence is available for this fact.</EmptyChartMessage>
          ) : null}
          <div className="divide-y divide-[#e5e5e5]">
            {payload?.evidence.map((item, index) => {
              const document = documentById.get(item.document_id);
              const previewPath = document?.preview_available
                ? sourceDocumentPagePath(canonicalClientId, item.document_id, item.page_number)
                : null;
              return (
                <article key={`${item.document_id}:${item.page_number}:${index}`} className="py-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-[11px] font-black text-[#111111]">{item.document_name} · Page {item.page_number}</div>
                    {previewPath ? (
                      <a href={previewPath} className="inline-flex items-center gap-1 text-[10px] font-black text-[#0f8b73] hover:text-[#0a6a58]">
                        Open page <ArrowRight size={11} />
                      </a>
                    ) : null}
                  </div>
                  <blockquote className="mt-2 border-l-2 border-[#b8dacf] pl-3 text-[12px] leading-5 text-[#404040]">
                    {item.excerpt}
                  </blockquote>
                  <div className="mt-2 text-[9px] font-black uppercase text-[#737373]">
                    {factEvidenceStatusLabel(item.status)} · {Math.round(item.confidence * 100)}% confidence
                  </div>
                </article>
              );
            })}
          </div>
          {payload?.next_cursor ? (
            <button type="button" className="mt-4 text-[10px] font-black text-[#0f8b73] hover:text-[#0a6a58]" onClick={loadMore} disabled={isLoadingMore}>
              {isLoadingMore ? "Loading..." : "Show more sources"}
            </button>
          ) : null}
        </div>
      </section>
    </div>
  );
}

function ClientDocumentSearch({
  canonicalClientId,
  documents,
}: {
  canonicalClientId: string;
  documents: ClinicalClientSourceDocument[];
}) {
  const [query, setQuery] = useState("");
  const [documentId, setDocumentId] = useState("");
  const [payload, setPayload] = useState<ClinicalClientDocumentSearchResponse | null>(null);
  const [error, setError] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const previewableDocumentIds = useMemo(
    () => new Set(documents.filter((document) => document.preview_available).map((document) => document.document_id)),
    [documents],
  );

  const runSearch = async (cursor = "", append = false) => {
    const normalized = query.trim();
    if (normalized.length < 2 || isLoading) return;
    setIsLoading(true);
    setError("");
    try {
      const params = new URLSearchParams({ q: normalized, limit: "20" });
      if (documentId) params.set("document_id", documentId);
      if (cursor) params.set("cursor", cursor);
      const next = await fetchPipelineJson<ClinicalClientDocumentSearchResponse>(
        `/api/clinical/clients/${encodeURIComponent(canonicalClientId)}/search?${params}`,
        { cache: "no-store" },
      );
      setPayload(append && payload ? { ...next, results: [...payload.results, ...next.results] } : next);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Document search could not be completed.");
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="mb-5 border-b border-[#d9d9d9] pb-5">
      <form
        className="grid gap-2 md:grid-cols-[minmax(0,1fr)_260px_auto]"
        onSubmit={(event) => {
          event.preventDefault();
          void runSearch();
        }}
      >
        <label className="flex h-10 min-w-0 items-center gap-2 border border-[#cfcfcf] bg-white px-3 focus-within:border-[#0f8b73]">
          <Search size={15} className="shrink-0 text-[#0f8b73]" />
          <span className="sr-only">Search text inside this client&apos;s documents</span>
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search text inside these documents"
            className="min-w-0 flex-1 bg-transparent text-[12px] text-[#111111] outline-none placeholder:text-[#8a8a8a]"
          />
        </label>
        <label className="sr-only" htmlFor="client-document-filter">Limit search to one document</label>
        <select
          id="client-document-filter"
          value={documentId}
          onChange={(event) => setDocumentId(event.target.value)}
          className="h-10 min-w-0 border border-[#cfcfcf] bg-white px-3 text-[11px] text-[#404040] outline-none focus:border-[#0f8b73]"
        >
          <option value="">All source documents</option>
          {documents.map((document) => <option key={document.document_id} value={document.document_id}>{document.display_name}</option>)}
        </select>
        <button
          type="submit"
          disabled={query.trim().length < 2 || isLoading}
          className="inline-flex h-10 items-center justify-center gap-2 bg-[#0f8b73] px-4 text-[10px] font-black uppercase text-white disabled:bg-[#cfcfcf]"
        >
          {isLoading ? <LoaderCircle size={14} className="animate-spin" /> : <Search size={14} />}
          Search
        </button>
      </form>
      {error ? <div className="mt-3"><InlineError>{error}</InlineError></div> : null}
      {payload ? (
        <div className="mt-4">
          <div className="text-[10px] font-black uppercase text-[#737373]">
            {payload.total} page{payload.total === 1 ? "" : "s"} matched
          </div>
          {payload.results.length === 0 ? (
            <div className="mt-3 text-[12px] text-[#595959]">No matching text was found in this client&apos;s indexed pages.</div>
          ) : (
            <div className="mt-2 divide-y divide-[#e5e5e5]">
              {payload.results.map((result) => {
                const content = (
                  <>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-black text-[#111111]">
                    <span>{result.document_name} · Page {result.page_number}</span>
                    {previewableDocumentIds.has(result.document_id) ? (
                      <ArrowRight size={11} className="text-[#0f8b73]" />
                    ) : (
                      <span className="text-[9px] uppercase text-[#737373]">Preview unavailable</span>
                    )}
                  </div>
                  <p className="mt-1 text-[11px] leading-5 text-[#595959]">{result.snippet}</p>
                  </>
                );
                return previewableDocumentIds.has(result.document_id) ? (
                  <a
                    key={`${result.document_id}:${result.page_number}`}
                    href={sourceDocumentPagePath(canonicalClientId, result.document_id, result.page_number)}
                    className="block py-3 hover:bg-[#f7faf8]"
                  >
                    {content}
                  </a>
                ) : (
                  <div key={`${result.document_id}:${result.page_number}`} className="py-3">
                    {content}
                  </div>
                );
              })}
            </div>
          )}
          {payload.next_cursor ? (
            <button type="button" className="mt-3 text-[10px] font-black text-[#0f8b73]" disabled={isLoading} onClick={() => void runSearch(payload.next_cursor ?? "", true)}>
              {isLoading ? "Loading..." : "Show more matches"}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function factEvidencePath(canonicalClientId: string, fieldName: string) {
  return `/api/clinical/clients/${encodeURIComponent(canonicalClientId)}/facts/${encodeURIComponent(fieldName)}/evidence?limit=20`;
}

function sourceDocumentPagePath(canonicalClientId: string, documentId: string, pageNumber: number) {
  return `/api/profiles/${encodeURIComponent(canonicalClientId)}/source-documents/${encodeURIComponent(documentId)}/preview#page=${pageNumber}`;
}

function factStatusLabel(status: ClinicalClientFact["completion_status"]) {
  if (status === "verified") return "Verified";
  if (status === "needs_review") return "Review needed";
  if (status === "not_documented") return "Not documented";
  return "No source documents";
}

function factStatusClass(status: ClinicalClientFact["completion_status"]) {
  if (status === "verified") return "text-[#0f8b73]";
  if (status === "needs_review") return "text-[#a66412]";
  return "text-[#737373]";
}

function factEvidenceStatusLabel(status: "accepted" | "needs_review" | "candidate") {
  if (status === "accepted") return "Accepted source";
  if (status === "needs_review") return "Review needed";
  return "Candidate source";
}

function LoadingLine({ label }: { label: string }) {
  return <div className="flex items-center gap-2 py-4 text-[11px] text-[#595959]"><LoaderCircle size={14} className="animate-spin text-[#0f8b73]" /> {label}</div>;
}

function InlineError({ children }: { children: ReactNode }) {
  return <div className="border-l-2 border-[#a63d2f] bg-[#fff7f5] px-3 py-2 text-[11px] text-[#59332d]" role="alert">{children}</div>;
}

function ClinicalSourceDocumentGallery({
  canonicalClientId,
  documents,
}: {
  canonicalClientId: string;
  documents: ClinicalClientSourceDocument[];
}) {
  return (
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
      {documents.map((document) => {
        const basePath = `/api/profiles/${encodeURIComponent(canonicalClientId)}/source-documents/${encodeURIComponent(document.document_id)}`;
        const thumbnailUrl = document.thumbnail_available ? `${basePath}/thumbnail` : null;
        const previewUrl = document.preview_available ? `${basePath}/preview` : null;
        return (
          <article key={document.document_id} className="min-w-0 overflow-hidden border border-[#d9d9d9] bg-white">
            <ClinicalSourceThumbnail
              document={document}
              thumbnailUrl={thumbnailUrl}
              previewUrl={previewUrl}
            />
            <div className="p-3.5">
              <div className="flex items-center justify-between gap-3">
                <span className="text-[9px] font-black uppercase tracking-[0.1em] text-[#0f8b73]">Alamo source</span>
                <span className="text-[9px] font-black uppercase text-[#737373]">
                  {document.content_type.includes("pdf") ? "PDF" : "Image"}
                </span>
              </div>
              <div className="mt-2 break-words text-[12px] font-black leading-5 text-[#111111]">{document.display_name}</div>
              <div className="mt-2 text-[10px] leading-4 text-[#737373]">
                {document.page_count ? `${document.page_count} page${document.page_count === 1 ? "" : "s"}` : "Page count not reported"}
                {document.link_source ? ` · ${humanizeClinicalField(document.link_source)}` : ""}
              </div>
              {document.linked_at ? <div className="mt-1 text-[10px] text-[#737373]">Linked {formatDate(document.linked_at)}</div> : null}
              {previewUrl ? (
                <a
                  href={previewUrl}
                  className="mt-3 inline-flex items-center gap-1.5 text-[10px] font-black text-[#0f8b73] hover:text-[#0a6a58]"
                >
                  Open file <ArrowRight size={12} />
                </a>
              ) : (
                <div className="mt-3 text-[10px] font-semibold text-[#737373]">Thumbnail only</div>
              )}
            </div>
          </article>
        );
      })}
    </div>
  );
}

function ClinicalSourceThumbnail({
  document,
  thumbnailUrl,
  previewUrl,
}: {
  document: ClinicalClientSourceDocument;
  thumbnailUrl: string | null;
  previewUrl: string | null;
}) {
  const [failed, setFailed] = useState(false);
  const content = thumbnailUrl && !failed ? (
    <img
      src={thumbnailUrl}
      alt={`First-page thumbnail for ${document.display_name}`}
      loading="lazy"
      className="h-full w-full object-cover object-top"
      onError={() => setFailed(true)}
    />
  ) : (
    <div className="flex h-full flex-col items-center justify-center gap-2 bg-[#f2f5f3] text-[#737373]">
      {failed ? <ImageOff size={24} strokeWidth={1.5} /> : <FileText size={28} strokeWidth={1.5} />}
      <span className="text-[9px] font-black uppercase tracking-[0.1em]">
        {failed ? "Thumbnail unavailable" : "No thumbnail published"}
      </span>
    </div>
  );

  return previewUrl ? (
    <a
      href={previewUrl}
      className="block h-40 border-b border-[#d9d9d9] bg-[#f2f5f3] focus:outline-none focus:ring-2 focus:ring-inset focus:ring-[#0f8b73]"
      aria-label={`Open ${document.display_name}`}
    >
      {content}
    </a>
  ) : (
    <div className="h-40 border-b border-[#d9d9d9] bg-[#f2f5f3]">{content}</div>
  );
}

export function DocumentThumbnail({ document, onOpen }: { document: ReferralFile; onOpen?: () => void }) {
  const [failed, setFailed] = useState(false);
  const available = Boolean(document.thumbnailUrl) && !failed;
  const content = available ? (
    <img
      src={document.thumbnailUrl}
      alt={`First-page thumbnail for ${document.name}`}
      loading="lazy"
      className="h-full w-full object-cover object-top"
      onError={() => setFailed(true)}
    />
  ) : (
    <div className="flex h-full flex-col items-center justify-center gap-2 bg-[#f2f5f3] text-[#737373]">
      {failed ? <ImageOff size={24} strokeWidth={1.5} /> : <FileText size={28} strokeWidth={1.5} />}
      <span className="text-[9px] font-black uppercase tracking-[0.1em]">
        {failed ? "Thumbnail unavailable" : document.previewStatus === "ready" ? "File preview" : "Processing"}
      </span>
    </div>
  );

  const openUrl = document.previewUrl ?? document.downloadUrl;
  if (openUrl && onOpen) return (
    <button
      type="button"
      onClick={onOpen}
      className="block h-40 w-full border-b border-[#d9d9d9] bg-[#f2f5f3] text-left focus:outline-none focus:ring-2 focus:ring-inset focus:ring-[#0f8b73]"
      aria-label={`Open ${document.name}`}
    >
      {content}
    </button>
  );
  return openUrl ? (
    <a
      href={openUrl}
      className="block h-40 border-b border-[#d9d9d9] bg-[#f2f5f3] focus:outline-none focus:ring-2 focus:ring-inset focus:ring-[#0f8b73]"
      aria-label={`Open ${document.name}`}
    >
      {content}
    </a>
  ) : (
    <div className="h-40 border-b border-[#d9d9d9] bg-[#f2f5f3]">{content}</div>
  );
}

function formatCount(count: number, noun: string) {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function clientProfileSourceLabel(pipelineOnly: boolean) {
  return pipelineOnly ? "Pipeline" : "Alamo Platform";
}


function formatWorkflowStatus(value: string | null | undefined) {
  if (!value) return null;
  return value
    .replaceAll("_", " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function formatClientFactValue(value: string) {
  const trimmed = value.trim();
  if (!trimmed) return "Not documented";

  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        const items = parsed
          .map((item) => typeof item === "string" || typeof item === "number" ? String(item).trim() : "")
          .filter(Boolean);
        return items.length > 0 ? items.join("; ") : "Not documented";
      }
      if (parsed && typeof parsed === "object") {
        const items = Object.values(parsed)
          .map((item) => typeof item === "string" || typeof item === "number" ? String(item).trim() : "")
          .filter(Boolean);
        return items.length > 0 ? items.join("; ") : "Not documented";
      }
    } catch {
      // Keep non-JSON narrative text exactly as extracted.
    }
  }

  return trimmed;
}

function getCompleteness(profile: UnifiedClientProfileResponse) {
  const total = profile.client_database.fields.length;
  const complete = profile.client_database.fields.filter((field) =>
    hasReadableClinicalValue(profile.client.enrichment[field], field),
  ).length;
  return {
    complete,
    total,
    percent: total === 0 ? 0 : Math.round((complete / total) * 100),
  };
}

function ProfileShell({ children }: { children: React.ReactNode }) {
  return <main className="h-full overflow-y-auto bg-white text-[#111111]"><div className={`${folderStyles.transitionSurface} mx-auto w-full max-w-[1800px] px-4 py-4 sm:px-6 lg:px-8`}>{children}</div></main>;
}

function ProfileSkeleton({ onBack }: { onBack: () => void }) {
  return (
    <div aria-label="Loading admitted-client profile" aria-busy="true">
      <BackButton onClick={onBack} />
      <div className="mt-4 animate-pulse border-b border-[#d9d9d9] px-2 pb-5 pt-2 md:px-3">
        <div className="min-w-0 flex-1">
          <div className="h-8 w-full max-w-[360px] bg-[#e8ebe9]" />
          <div className="mt-3 h-3 w-full max-w-[220px] bg-[#f0f2f1]" />
        </div>
      </div>
      <div className="mt-4 animate-pulse space-y-4">
        <div className="min-h-[230px] border-b border-[#d9dfdc] bg-[#fafbfa]" />
        <div className="min-h-[190px] border-b border-[#d9dfdc] bg-[#fafbfa]" />
      </div>
    </div>
  );
}

function BackButton({ onClick }: { onClick: () => void }) {
  return <button type="button" onClick={onClick} className="inline-flex min-h-11 items-center gap-2 text-label font-semibold text-link hover:underline focus-visible:outline-2 focus-visible:outline-focus"><ArrowLeft size={15} /> Back to profiles</button>;
}

function ProfileSection({ title, detail, children }: { title: string; detail?: string; children: React.ReactNode }) {
  const designV2 = useDesignV2();
  return (
    <section className={designV2 ? "rounded-paper border border-card-border bg-paper px-5 py-5 shadow-card md:px-6" : "border border-[#cfd7d2] bg-white px-5 py-5 md:px-6"}>
      <div className="flex flex-wrap items-baseline justify-between gap-3 border-b border-[#d9dfdc] pb-3">
        <h2 className="text-[19px] font-bold tracking-[-0.01em]">{title}</h2>
        {detail ? <span className="text-[13px] text-[#59675f]">{detail}</span> : null}
      </div>
      <div className="pt-5">{children}</div>
    </section>
  );
}

function profileIdentity(profile: UnifiedClientProfileResponse) {
  const client = profile.client;
  const enrichment = clientChartRecord(profile);
  const gender = resolveClientGender(
    client.gender,
    enrichment.gender_values_json,
    enrichment.gender_identity,
    enrichment.gender,
    enrichment.sex,
    client.resident_profile?.gender_values_json,
    client.resident_profile?.gender_identity,
    client.resident_profile?.gender,
    client.resident_profile?.sex,
    ...client.resident_profiles.flatMap((record) => [
      record.gender_values_json,
      record.gender_identity,
      record.gender,
      record.sex,
    ]),
  );
  const community = resolveClientCommunity(
    client.current_community
      || profile.resident?.community_name
      || client.community_names[0],
  );
  return {
    gender,
    community,
    title: formatClientIdentityTitle({
      name: client.display_name,
      gender,
      community,
    }),
  };
}

function FactGrid({ facts, className = "" }: { facts: ClientProfileFact[]; className?: string }) {
  return <ChartFacts facts={facts} className={className} />;
}

function EmptyChartMessage({ children }: { children: React.ReactNode }) {
  return <div className="border-l-2 border-[#d9d9d9] bg-[#f8f8f8] px-4 py-3 text-[12px] text-[#595959]">{children}</div>;
}


function RecordQualitySummary({
  completeness,
  historyDataAsOf,
}: {
  completeness: ReturnType<typeof getCompleteness>;
  historyDataAsOf: string | null;
}) {
  const missing = completeness.total - completeness.complete;
  return (
    <div className="grid items-center gap-5 md:grid-cols-[140px_minmax(0,1fr)_minmax(220px,auto)]">
      <div>
        <div className="text-[24px] font-black text-[#111111]">{completeness.percent}%</div>
        <div className="mt-1 text-[10px] text-[#737373]">Fields available</div>
      </div>
      <div>
        <div className="h-2 bg-[#e8eeeb]"><div className="h-full bg-[#0f8b73]" style={{ width: `${completeness.percent}%` }} /></div>
        <div className="mt-2 text-[10px] text-[#737373]">{missing > 0 ? `${missing} tracked fields are not available.` : "All tracked profile fields are available."}</div>
      </div>
      <div className="text-[10px] leading-5 text-[#737b77] md:text-right">
        {historyDataAsOf ? `Stay history updated through ${formatDate(historyDataAsOf)}` : "Profile quality reflects the latest available record."}
      </div>
    </div>
  );
}

function formatDate(value: string | null) {
  if (!value) return "Not reported";
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? new Date(`${value}T12:00:00`)
    : new Date(value);
  return Number.isNaN(parsed.getTime())
    ? value
    : parsed.toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" });
}
