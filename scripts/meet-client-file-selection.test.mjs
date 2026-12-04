import assert from "node:assert/strict";
import test from "node:test";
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
