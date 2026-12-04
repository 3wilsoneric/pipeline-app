import { documentCategories, type DocumentCategory, maxUploadFileBytes } from "@/lib/extraction/contracts";
import type { ReferralFile } from "./referral-types";

export type LabeledReferralFile = { file: File; category: DocumentCategory };

// Keep provenance with the queued File so the same upload/recovery path handles
// both primary packets and supporting documents without a second title store.
export type TitledReferralFile = File & { originalFilename?: string };

export function referralFileTitleError(title: string) {
  return title.trim().length > 160 || /[\u0000-\u001f\u007f/\\]/u.test(title)
    ? "Use a title of up to 160 characters without slashes or line breaks." : "";
}

export function titleReferralFile(file: File, title: string): TitledReferralFile {
  if (referralFileTitleError(title)) throw new Error(referralFileTitleError(title));
  const value = title.trim();
  if (!value) return file;
  const originalFilename = (file as TitledReferralFile).originalFilename ?? file.name;
  const extension = originalFilename.match(/\.[a-z0-9]{1,15}$/iu)?.[0] ?? "";
  const name = extension && !value.toLowerCase().endsWith(extension.toLowerCase()) ? value + extension : value;
  if (name === file.name) return file;
  return Object.assign(new File([file], name, { type: file.type, lastModified: file.lastModified }), { originalFilename });
}

export const referralDocumentLabels: Record<DocumentCategory, string> = {
  referral_packet: "Combined referral packet",
  face_sheet: "Face sheet",
  assessment: "Assessment / clinical notes",
  medication_list: "Medication list",
  tb_test: "TB test results",
  signed_admission_agreement: "Signed admission agreement",
  conservatorship_document: "Conservatorship documents",
  lic_602: "LIC 602",
  lic_601_603: "LIC 601 / LIC 603",
  provider_form: "Provider form",
  payer_verification: "Payer verification",
  responsible_party: "Responsible party",
  other: "Other document",
};

export function suggestReferralDocumentLabel(name: string): DocumentCategory | "" {
  const words = name.toLowerCase().replace(/[_-]/g, " ");
  if (/face\s*sheet/.test(words)) return "face_sheet";
  if (/\b(referral|combined)\s*packet\b/.test(words)) return "referral_packet";
  if (/\b(medication|meds|mar)\b/.test(words)) return "medication_list";
  if (/\blic\s*602\b/.test(words)) return "lic_602";
  if (/\blic\s*(601|603)\b/.test(words)) return "lic_601_603";
  if (/\btb\b|tuberculosis/.test(words)) return "tb_test";
  if (/conservator/.test(words)) return "conservatorship_document";
  if (/\bprovider\s*form\b/.test(words)) return "provider_form";
  if (/\b(assessment|psych|clinical)\b/.test(words)) return "assessment";
  // A filename cannot establish that an admission agreement has been signed.
  return "";
}

const updatedDocumentCategories: Record<ReferralFile["category"], DocumentCategory | ""> = {
  "Referral packet": "referral_packet",
  "Face sheet": "face_sheet",
  Assessment: "assessment",
  "Medication list": "medication_list",
  "TB test": "tb_test",
  "Admission agreement": "",
  Conservatorship: "conservatorship_document",
  "LIC 602": "lic_602",
  "LIC 601/603": "lic_601_603",
  "Provider form": "provider_form",
  "Payer verification": "payer_verification",
  "Responsible party": "responsible_party",
  Other: "other",
};

export function suggestUpdatedReferralDocumentLabel(category: ReferralFile["category"]): DocumentCategory | "" {
  return updatedDocumentCategories[category];
}

export function validateReferralDocumentFiles(files: readonly File[]) {
  const invalid = files.find((file) => !file.size || file.size > maxUploadFileBytes);
  return invalid ? `${invalid.name}: choose a nonempty file, up to 100 MB.` : "";
}

export function isReferralDocumentCategory(value: unknown): value is DocumentCategory {
  return documentCategories.some((category) => category === value);
}
