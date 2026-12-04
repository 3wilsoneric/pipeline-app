import assert from "node:assert/strict";
import test from "node:test";
import { loadEntry } from "./contact-import-fixtures.mjs";

const labels = loadEntry("lib/pipeline/referral-document-labels.ts", {}, { File });
const contracts = loadEntry("lib/extraction/contracts.ts");

test("optional titles preserve original filenames, extensions and exact file contents", async () => {
  for (const name of ["scan.pdf", "scanner.DOCX", "upload.xlsx", "photo.heic", "scan.txt", "unknown"]) {
    const file = new File(["Original bytes"], name, { type: "application/octet-stream", lastModified: 42 });
    assert.equal(labels.titleReferralFile(file, "   "), file);
    const renamed = labels.titleReferralFile(file, "Physician report");
    assert.equal(renamed.name, "Physician report" + (name.match(/\.[^.]+$/)?.[0] ?? ""));
    assert.equal(renamed.originalFilename, name);
    assert.equal(await renamed.text(), await file.text());
    assert.equal(renamed.type, file.type);
    assert.equal(renamed.lastModified, 42);
    assert.equal(labels.titleReferralFile(renamed, "Latest report").originalFilename, name);
  }
  assert.equal(labels.titleReferralFile(new File(["a"], "scan.PDF"), "Report.pdf").name, "Report.pdf");
  for (const value of ["a/b", "a\\b", "a\nb", "a\u0000b", "x".repeat(161)]) assert.throws(() => labels.titleReferralFile(new File(["a"], "scan.pdf"), value));
});

test("upload contract validates original filename provenance", () => {
  const base = { referral_id: "42", submitting_facility: "Synthetic", source_type: "manual", processing_intent: "preview_only", files: [{ file_id: "one", filename: "Physician report.docx", original_filename: "scan.docx", size: 1, content_type: "application/octet-stream", category: "provider_form" }] };
  assert.equal(contracts.validateCreateUploadUrlRequest(base).ok, true);
  for (const original_filename of [17, "", "a\nb", "a/b", "x".repeat(241)]) {
    assert.equal(contracts.validateCreateUploadUrlRequest({ ...base, files: [{ ...base.files[0], original_filename }] }).ok, false);
  }
});

test("encrypted recovery framing retains titles and original names for every queued upload path", async () => {
  const types = loadEntry("lib/pipeline/user-workspace-state-types.ts");
  const recovery = loadEntry("lib/pipeline/referral-local-recovery.ts", {
    "@/lib/auth/authenticated-fetch": {}, "@/lib/offline/offline-assessment-store": {},
    "@/lib/pipeline/user-workspace-state-types": types,
  }, { File, Blob });
  const fields = Object.fromEntries(loadEntry("lib/pipeline/referral-types.ts").referralCanvasFieldKeys.map(key => [key, { value: "" }]));
  const titled = labels.titleReferralFile(new File(["original"], "scan.pdf", { type: "application/pdf" }), "Physician report");
  const input = { draft: { schema: 1, savedAt: "2026-12-03T12:00:00Z", dirtyKeys: ["documents"], fields, conserved: "", tagsInput: "", documents: {} }, ownerPrincipalId: "synthetic", initialPacket: titled, pendingDocuments: { provider: titled }, additionalFiles: [{ file: titled, category: "provider_form" }] };
  const restored = recovery.decodeReferralRecovery(await recovery.encodeReferralRecovery(42, input).arrayBuffer());
  for (const file of [restored.initialPacket, restored.pendingDocuments.provider, restored.additionalFiles[0].file]) {
    assert.equal(file.name, "Physician report.pdf"); assert.equal(file.originalFilename, "scan.pdf"); assert.equal(await file.text(), "original");
  }
  assert.equal(restored.additionalFiles[0].category, "provider_form");
});
