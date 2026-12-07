import { normalizeCalendarDate } from "@/lib/pipeline/calendar-date";

export type MeetClientReviewDraft = {
  plannedDate: { value: string; base: string } | null;
  selectedFiles: { revision: string; ids: string[]; availableIds?: string[] } | null;
};

export function parseMeetClientReviewDraft(value: unknown): MeetClientReviewDraft | null {
  if (value == null) return { plannedDate: null, selectedFiles: null };
  if (typeof value !== "object" || Array.isArray(value)) return null;
  const draft = value as Record<string, unknown>;
  const date = draft.plannedDate;
  const files = draft.selectedFiles;
  if (date != null && (typeof date !== "object" || Array.isArray(date)
    || !validDate((date as Record<string, unknown>).value)
    || !validDate((date as Record<string, unknown>).base))) return null;
  if (files != null && (typeof files !== "object" || Array.isArray(files))) return null;
  const selection = files as Record<string, unknown> | null;
  if (selection && (typeof selection.revision !== "string" || !selection.revision || selection.revision.length > 200
    || !validIds(selection.ids)
    || selection.availableIds !== undefined && (!validIds(selection.availableIds)
      || !(selection.ids as string[]).every(id => (selection.availableIds as string[]).includes(id))))) return null;
  return {
    plannedDate: date as MeetClientReviewDraft["plannedDate"] ?? null,
    selectedFiles: selection as MeetClientReviewDraft["selectedFiles"] ?? null,
  };
}

function validIds(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= 500
    && value.every(id => typeof id === "string" && id.length > 0 && id.length <= 200)
    && new Set(value).size === value.length;
}

type ReviewPacket = {
  revision: string;
  default_selected_ids: string[];
  files: { document_id: string; generated?: boolean }[];
};

// Remember the inventory as well as the checked files: an unchecked old file
// must not become checked just because a new file or regenerated sheet arrives.
export function reconcileMeetClientFileSelection(packet: ReviewPacket, previous: MeetClientReviewDraft["selectedFiles"], addedIds: string[] = []) {
  const known = new Set(previous?.availableIds);
  const defaults = new Set(packet.default_selected_ids);
  const selected = new Set(previous?.ids);
  const added = new Set(addedIds);
  // Drafts written before inventory tracking retain the former revision rule.
  // Once edited/saved, they use the same reconciliation as new drafts.
  const canRestore = previous && (previous.revision === packet.revision || previous.availableIds);
  const ids = packet.files.filter(file => file.generated || added.has(file.document_id)
    || (canRestore
      ? selected.has(file.document_id) || !known.has(file.document_id) && previous.revision !== packet.revision && defaults.has(file.document_id)
      : defaults.has(file.document_id)))
    .map(file => file.document_id);
  return { revision: packet.revision, ids, availableIds: packet.files.map(file => file.document_id) };
}

function validDate(value: unknown) {
  return typeof value === "string" && (!value || value.length === 10 && normalizeCalendarDate(value) === value);
}
