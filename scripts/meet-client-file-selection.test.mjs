import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { loadEntry } from "./contact-import-fixtures.mjs";
import { loadTypeScriptModule } from "./ts-module-loader.mjs";

const { reconcileMeetClientFileSelection: reconcile, parseMeetClientReviewDraft: parse } = loadTypeScriptModule(process.cwd(), "lib/notifications/meet-client-review-draft.ts");
const plain = value => JSON.parse(JSON.stringify(value));
const packet = (revision, ids, defaults) => ({ revision, files: [{ document_id: `chart:${revision}`, generated: true }, ...ids.map(document_id => ({ document_id }))], default_selected_ids: [`chart:${revision}`, ...defaults] });

test("adding a physician report preserves optional selections and explicit exclusions", () => {
  const before = packet("one", ["med", "tb", "note"], ["med", "tb"]);
  const previous = { ...reconcile(before, null), ids: ["chart:one", "med", "note"] };
  const after = packet("two", ["med", "tb", "note", "physician"], ["med", "tb"]);
  const result = plain(reconcile(after, previous, ["physician"]));
  assert.deepEqual(result.ids, ["chart:two", "med", "note", "physician"]);
  assert.deepEqual(plain(reconcile(after, result)), result);
  assert.deepEqual(plain(parse({ selectedFiles: result })).selectedFiles, result);
});

test("refresh keeps choices, includes new default files, and removes deleted IDs", () => {
  const previous = { revision: "one", ids: ["chart:one", "deleted", "note"], availableIds: ["chart:one", "deleted", "tb", "note"] };
  const result = plain(reconcile(packet("two", ["tb", "note", "med", "other"], ["tb", "med"]), previous));
  assert.deepEqual(result.ids, ["chart:two", "note", "med"]);
  assert.ok(!result.availableIds.includes("deleted"));
});

test("generated sheet is mandatory and unknown added IDs cannot enter selection", () => {
  assert.deepEqual(plain(reconcile(packet("one", ["note"], []), { revision: "one", ids: [], availableIds: ["chart:one", "note"] }, ["wrong-workspace"])).ids, ["chart:one"]);
});

test("legacy drafts restore on their original revision and reset on a changed inventory", () => {
  const legacy = { revision: "one", ids: ["chart:one", "note"] };
  assert.deepEqual(plain(reconcile(packet("one", ["note", "med"], ["med"]), legacy)).ids, legacy.ids);
  assert.deepEqual(plain(reconcile(packet("two", ["note", "med"], ["med"]), legacy)).ids, ["chart:two", "med"]);
});

test("review parser rejects malformed, duplicate, oversized, or inconsistent inventory IDs", () => {
  const selection = { revision: "one", ids: ["a"], availableIds: ["a"] };
  for (const availableIds of ["a", ["a", "a"], [2], [""], ["x".repeat(201)], Array.from({ length: 501 }, (_, i) => String(i)), ["b"]]) {
    assert.equal(parse({ selectedFiles: { ...selection, availableIds } }), null);
  }
  assert.notEqual(parse({ selectedFiles: { revision: "one", ids: ["a"] } }), null);
});


test("every document type and filename stays selectable across inventory pages; unavailable originals stay visible", async () => {
  const categories = ["Referral packet", "Face sheet", "Assessment", "Medication list", "TB test", "Admission agreement", "Conservatorship", "LIC 602", "LIC 601/603", "Provider form", "Payer verification", "Responsible party", "Other"];
  const types = ["application/pdf", "text/plain", "application/octet-stream", "application/zip", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "image/heic"];
  const originals = Array.from({ length: 207 }, (_, i) => ({ id: randomUUID(), referralId: 42, name: `scan-${i}.unfamiliar`, category: categories[i % categories.length], contentType: types[i % types.length], sizeBytes: 4 }));
  const byId = new Map(originals.map((file, i) => [file.id, { document_id: file.id, file_name: file.name, content_type: file.contentType, byte_size: 4, malware_scan_status: i === 204 ? "pending" : i === 205 ? "infected" : "clean" }]));
  const pages = [];
  const owner = loadEntry("lib/notifications/meet-client-attachments.ts", {
    "@/lib/pipeline/referral-store": { listReferralFiles: async ({ referralId, limit, cursor }) => {
      assert.equal(referralId, 42); assert.equal(limit, 200); pages.push(cursor);
      return cursor ? { files: [...originals.slice(200), originals[0], { ...originals[1], id: randomUUID(), referralId: 99 }] } : { files: originals.slice(0, 200), next_cursor: "next" };
    } },
    "@/lib/extraction/document-assets": {
      getDocumentFileMetadata: async id => id === originals[206].id ? null : byId.get(id),
      getDocumentOriginalAsset: async id => ({ byteSize: 4, contentType: byId.get(id).content_type, container: "synthetic", blobKey: id }),
    },
    "@/lib/extraction/azure-blob": { getAzureBlobUploadSigner: () => ({ createReadUrl: async (_container, key) => `https://synthetic.invalid/${key}` }) },
    "./client-data-sheet": { clientDataSheetName: "Client data sheet.pdf", renderClientDataSheet: async () => Buffer.from("chart") },
  });
  const inventory = await owner.getMeetClientAttachmentInventory({ id: 42, version: 1 }, { largeAttachmentDeliveryConfigured: true });
  assert.deepEqual(pages, [undefined, "next"]);
  assert.equal(inventory.files.length, originals.length + 1);
  assert.deepEqual(Array.from(inventory.files.slice(1), file => file.documentId), originals.map(file => file.id));
  const chart = inventory.files[0].documentId;
  for (const file of originals.slice(0, 204)) {
    const selected = owner.selectMeetClientAttachmentInventory(inventory, [chart, file.id]);
    assert.equal(selected.ready, true);
    const prepared = await owner.prepareMeetClientMailAttachments(selected);
    assert.equal(prepared.length, 2);
    assert.equal(prepared[1].documentId, file.id);
    assert.equal(prepared[1].name, file.name);
  }
  for (const [index, issue] of [[204, "scan_pending"], [205, "infected"], [206, "missing_source"]]) {
    const file = inventory.files.find(file => file.documentId === originals[index].id);
    assert.equal(file.issue, issue); assert.equal(file.ready, false);
    const selected = owner.selectMeetClientAttachmentInventory(inventory, [chart, file.documentId]);
    assert.equal(selected.files.length, 2); assert.equal(selected.ready, false);
    await assert.rejects(() => owner.prepareMeetClientMailAttachments(selected));
  }
});
