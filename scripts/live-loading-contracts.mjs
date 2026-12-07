#!/usr/bin/env node

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import vm from "node:vm";
import ts from "typescript";
import { loadTypeScriptModule } from "./ts-module-loader.mjs";

const root = process.cwd();
const require = createRequire(import.meta.url);
const checks = [];
let now = Date.now();
class Clock extends Date { static now() { return now; } }

function load(file, stubs, extra = {}) {
  const output = ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  const loaded = { exports: {} };
  vm.runInNewContext(output, {
    module: loaded, exports: loaded.exports,
    require: (id) => id === "server-only" ? {} : stubs[id] ?? require(id),
    Headers, Request, Response, URL, URLSearchParams, TextEncoder, TextDecoder,
    AbortController, AbortSignal, DOMException, Date: Clock, setTimeout, clearTimeout, console,
    ...extra,
  }, { filename: file });
  return loaded.exports;
}

let calls = 0;
let respond = async () => Response.json({ version: ++calls });
const browser = load("lib/auth/authenticated-fetch.ts", {
  "@/lib/auth/entra-client": { pipelineAuthRequired: false },
  "@/lib/auth/browser-session": { clearPipelineBrowserSessionCache() {}, pipelinePageHeaders: () => ({}), acceptWorkshopResetResponse() {} },
  "@/lib/auth/post-login-path": {},
  "@/lib/pipeline/base-path": { toPipelinePath: (path) => path },
}, { fetch: (...args) => respond(...args), window: { setTimeout, clearTimeout } });
const path = "/api/profiles/synthetic-client";
await browser.fetchPipelineJson(path, {}, { cacheTtlMs: 60_000 });
const cached = browser.readPipelineJsonCache(path);
assert.equal(cached.version, 1);
for (const endpoint of ["/api/me/recents", "/api/me/work-continuity", "/api/referrals/42/presence"]) {
  await browser.fetchPipelineJson(endpoint, { method: "POST" });
  assert.equal(browser.readPipelineJsonCache(path).version, 1);
}
checks.push("recents, resume locations and presence preserve loaded chart data");
for (const method of ["PUT", "DELETE"]) {
  respond = async () => Response.json({ version: 1 });
  await browser.fetchPipelineJson("/api/me/referral-drafts", {}, { cacheTtlMs: 60_000 });
  await browser.fetchPipelineJson("/api/me/referral-drafts/42", {}, { cacheTtlMs: 60_000 });
  await browser.fetchPipelineJson("/api/me/referral-drafts/42", { method });
  assert.equal(browser.readPipelineJsonCache(path).version, 1);
  assert.equal(browser.readPipelineJsonCache("/api/me/referral-drafts"), undefined);
  assert.equal(browser.readPipelineJsonCache("/api/me/referral-drafts/42"), undefined);
}
checks.push("private recovery saves and deletes evict draft reads, not saved charts or directories");
await browser.fetchPipelineJson("/api/referrals/42", { method: "PATCH" });
assert.equal(browser.readPipelineJsonCache(path), undefined);
checks.push("real data edits still invalidate cached projections");

const channels = [];
const messages = [];
class RefreshChannel {
  constructor(name) { this.name = name; channels.push(this); }
  postMessage(value) {
    messages.push(value);
    for (const channel of channels) if (channel !== this && channel.name === this.name) channel.onmessage?.({ data: value });
  }
}
function refreshTab() {
  let subscribe;
  let snapshot;
  let notifications = 0;
  let status = 200;
  const api = load("lib/auth/authenticated-fetch.ts", {
    "react": { useSyncExternalStore: (listen, read) => { subscribe = listen; snapshot = read; return read(); } },
    "@/lib/auth/entra-client": { pipelineAuthRequired: false },
    "@/lib/auth/browser-session": { clearPipelineBrowserSessionCache() {}, pipelinePageHeaders: () => ({}), acceptWorkshopResetResponse() {} },
    "@/lib/auth/post-login-path": {},
    "@/lib/pipeline/base-path": { toPipelinePath: (path) => path },
  }, { fetch: async () => Response.json({ fixture: true }, { status }), window: { setTimeout, clearTimeout }, BroadcastChannel: RefreshChannel });
  api.usePipelineDataGeneration();
  const unsubscribe = subscribe(() => { notifications += 1; });
  return { api, snapshot, notifications: () => notifications, setStatus: (value) => { status = value; }, unsubscribe };
}
const writer = refreshTab();
const reader = refreshTab();
await reader.api.fetchPipelineJson(path, {}, { cacheTtlMs: 60_000 });
await writer.api.fetchPipelineJson("/api/assessments/synthetic", { method: "PATCH" });
assert.equal(writer.notifications(), 1);
assert.equal(reader.notifications(), 1);
assert.equal(reader.api.readPipelineJsonCache(path), undefined);
assert.equal(writer.snapshot(), 1);
assert.equal(reader.snapshot(), 1);
assert.deepEqual(messages, ["changed"], "tab signals contain no patient details and never echo");
for (const endpoint of ["/api/me/recents", "/api/me/work-continuity", "/api/referrals/42/presence", "/api/operations/reports"]) {
  await writer.api.fetchPipelineJson(endpoint, { method: "POST" });
}
for (const type of ["referral", "assessment"]) {
  await writer.api.fetchPipelineJson(`/api/me/${type}-drafts/synthetic`, { method: "PUT" });
  await writer.api.fetchPipelineJson(`/api/me/${type}-drafts/synthetic`, { method: "DELETE" });
}
writer.setStatus(409);
await assert.rejects(writer.api.fetchPipelineJson("/api/referrals/42", { method: "PATCH" }));
assert.equal(writer.notifications(), 1);
assert.equal(reader.notifications(), 1);
assert.deepEqual(messages, ["changed"]);
writer.api.clearPipelineClientSessionCache();
assert.equal(writer.notifications(), 1, "session invalidation must not cancel its own renewal through reader cleanup");
writer.unsubscribe(); reader.unsubscribe();
checks.push("successful saves refresh local and other-tab readers without PHI, echoes, draft/export chatter or failed-save publication");

// Separate devices have no shared BroadcastChannel. The server revision alone
// must refresh readers, without polling hidden/offline pages or overlapping reads.
const watchTimers = new Map();
let watchTimerId = 0;
const watchWindow = Object.assign(new EventTarget(), {
  setTimeout: (callback, delay) => { watchTimers.set(++watchTimerId, { callback, delay }); return watchTimerId; },
  clearTimeout: id => watchTimers.delete(id),
});
const watchDocument = Object.assign(new EventTarget(), { visibilityState: "visible" });
const watchNavigator = { onLine: true };
let subscribeWatch;
let watchNotifications = 0;
let sequence = 1;
let assessmentSequence = 1;
let revisionReads = 0;
let revisionResponse;
let responseStatus = 200;
const watchApi = load("lib/auth/authenticated-fetch.ts", {
  react: { useSyncExternalStore: subscribe => { subscribeWatch = subscribe; } },
  "@/lib/auth/entra-client": { pipelineAuthRequired: false },
  "@/lib/auth/browser-session": { clearPipelineBrowserSessionCache() {}, pipelinePageHeaders: () => ({}), acceptWorkshopResetResponse() {} },
  "@/lib/auth/post-login-path": {},
  "@/lib/pipeline/base-path": { toPipelinePath: path => path },
}, {
  window: watchWindow, document: watchDocument, navigator: watchNavigator,
  fetch: async (url, init) => {
    assert.equal(init.credentials, "same-origin");
    assert.equal(init.cache, "no-store");
    assert.match(url, /^\/api\/referrals\/changes\?after=\d+$/);
    revisionReads += 1;
    return revisionResponse ? await revisionResponse : Response.json({ sequence, assessment_sequence: assessmentSequence }, { status: responseStatus });
  },
});
const settleWatch = () => new Promise(resolve => setImmediate(resolve));
const tickWatch = async () => {
  const [id, timer] = [...watchTimers].find(([, timer]) => timer.delay === 3_000) ?? [];
  assert.ok(timer, "the visible reader schedules a bounded revision check");
  watchTimers.delete(id);
  await timer.callback();
};
watchApi.usePipelineDataGeneration();
const stopWatchOne = subscribeWatch(() => { watchNotifications += 1; });
const stopWatchTwo = subscribeWatch(() => {});
await settleWatch();
assert.equal(revisionReads, 1, "all consumers share one revision watcher");
assert.equal(watchNotifications, 1, "first read covers a save racing page load");
await tickWatch();
assert.equal(watchNotifications, 1, "unchanged revisions do not reload data");
sequence = 2;
await tickWatch();
assert.equal(watchNotifications, 2, "a save on another device refreshes readers");
assessmentSequence += 1;
await tickWatch();
assert.equal(watchNotifications, 3, "assessment-only saves refresh even when referral workflow is unchanged");
watchDocument.visibilityState = "hidden";
watchDocument.dispatchEvent(new Event("visibilitychange"));
assert.equal(watchTimers.size, 0, "background pages do not poll");
sequence = 3;
watchDocument.visibilityState = "visible";
watchDocument.dispatchEvent(new Event("visibilitychange"));
await settleWatch();
assert.equal(watchNotifications, 4, "unlocking catches up immediately");
watchNavigator.onLine = false;
watchWindow.dispatchEvent(new Event("offline"));
assert.equal(watchTimers.size, 0);
sequence = 4;
watchNavigator.onLine = true;
watchWindow.dispatchEvent(new Event("online"));
await settleWatch();
assert.equal(watchNotifications, 5, "reconnecting catches up immediately");
responseStatus = 403;
await tickWatch();
assert.equal(watchNotifications, 5, "failed reads leave the displayed data alone");
responseStatus = 200;
sequence = "5";
await tickWatch();
assert.equal(watchNotifications, 5, "invalid revisions cannot trigger a refresh");
sequence = 0;
await tickWatch();
assert.equal(watchNotifications, 6, "store restoration also invalidates the old projection");
watchApi.clearPipelineClientSessionCache();
await tickWatch();
assert.equal(watchNotifications, 7, "account changes establish a new baseline");
let releaseRevision;
revisionResponse = new Promise(resolve => { releaseRevision = resolve; });
watchWindow.dispatchEvent(new Event("focus"));
const readsBeforeFocus = revisionReads;
watchWindow.dispatchEvent(new Event("focus"));
assert.equal(revisionReads, readsBeforeFocus, "focus never starts an overlapping request");
stopWatchOne();
stopWatchTwo();
releaseRevision(Response.json({ sequence: 20 }));
await settleWatch();
assert.equal(watchNotifications, 7, "unmounted readers ignore late responses");
assert.equal(watchTimers.size, 0, "last unsubscribe releases the timer and pending read");
checks.push("cross-device refresh shares one protected revision watcher, pauses in background/offline, catches up on return, and rejects late/invalid reads");

let finish;
respond = () => new Promise((resolve) => { calls += 1; finish = resolve; });
const before = calls;
const firstController = new AbortController();
const first = browser.fetchPipelineJson(path, { signal: firstController.signal }, { cacheTtlMs: 60_000 });
const firstCancelled = assert.rejects(first, (error) => error.status === 499);
const second = browser.fetchPipelineJson(path, {}, { cacheTtlMs: 60_000 });
firstController.abort();
finish(Response.json({ version: 7 }));
await firstCancelled;
assert.equal((await second).version, 7);
assert.equal(calls - before, 1);
checks.push("prefetch and navigation share one request; cancelling one reader preserves the other");

browser.clearPipelineClientSessionCache();
const oldRequest = browser.fetchPipelineJson(path, {}, { cacheTtlMs: 60_000 });
browser.clearPipelineClientSessionCache();
finish(Response.json({ version: 8 }));
await oldRequest;
assert.equal(browser.readPipelineJsonCache(path), undefined);
checks.push("an old-session response cannot repopulate a cleared cache");
respond = async () => Response.json({ version: ++calls });
await browser.fetchPipelineJson(path, {}, { cacheTtlMs: 10 });
now += 11;
assert.equal(browser.readPipelineJsonCache(path), undefined);
checks.push("synchronous page restoration never returns expired entries");
respond = async () => Response.json({ version: 20 });
await browser.fetchPipelineJson(path, {}, { cacheTtlMs: 60_000, bypassCache: true });
assert.equal(browser.readPipelineJsonCache(path).version, 20);
checks.push("explicit refresh replaces the cached copy used on the next visit");
browser.clearPipelineClientSessionCache();
respond = () => new Promise((resolve) => { finish = resolve; });
const staleRead = browser.fetchPipelineJson(path, {}, { cacheTtlMs: 60_000 });
const finishStale = finish;
const freshRead = browser.fetchPipelineJson(path, {}, { cacheTtlMs: 60_000, bypassCache: true });
finish(Response.json({ version: 22 }));
await freshRead;
finishStale(Response.json({ version: 21 }));
await staleRead;
assert.equal(browser.readPipelineJsonCache(path).version, 22);
checks.push("an earlier pending read cannot overwrite a completed explicit refresh");

let timerId = 0;
const timers = new Map();
const warmedPaths = [];
const finishWarmups = [];
const navigation = load("lib/pipeline/client-navigation.ts", {
  "@/lib/observability/browser-performance": { beginPipelineNavigation() {} },
  react: {},
  "@/lib/pipeline/base-path": {},
  "@/lib/pipeline/workspace-presentation": { isImportedWorkspace: (referral) => referral.workspaceOrigin === "allo" },
  "@/lib/auth/authenticated-fetch": {
    fetchPipelineJson: (url, init, options) => {
      assert.equal(init.method ?? "GET", "GET");
      assert.ok(options.cacheTtlMs > 0 && options.cacheTtlMs <= 60_000);
      warmedPaths.push(url);
      return new Promise((resolve) => finishWarmups.push(resolve));
    },
  },
}, {
  setTimeout: (fn, delay) => { assert.equal(delay, 120); timers.set(++timerId, fn); return timerId; },
  clearTimeout: (id) => timers.delete(id),
});
const runWarmup = () => { const callbacks = [...timers.values()]; timers.clear(); callbacks.forEach((fn) => fn()); };
navigation.prefetchPipelineWorkspace({ id: 41, clientId: "ignored" });
navigation.prefetchPipelineWorkspace({ id: 42, clientId: "fixture", workspaceOrigin: "allo" });
assert.equal(timers.size, 1);
runWarmup();
assert.deepEqual(warmedPaths, ["/api/referrals/42/canvas", "/api/profiles/pipeline%3Afixture"]);
navigation.prefetchPipelineWorkspace({ id: 42 }); runWarmup();
assert.equal(warmedPaths.length, 2);
navigation.prefetchPipelineWorkspace({ id: 43 }); runWarmup();
navigation.prefetchPipelineWorkspace({ id: 44 }); runWarmup();
assert.equal(warmedPaths.length, 3);
finishWarmups.forEach((resolve) => resolve({}));
await new Promise((resolve) => setTimeout(resolve, 0));
navigation.prefetchPipelineWorkspace({ id: 44 }); runWarmup();
assert.equal(warmedPaths.at(-1), "/api/referrals/44/canvas");
finishWarmups.at(-1)({});
checks.push("workspace intent ignores drive-bys, deduplicates and caps concurrent warmups, without writes or file downloads");

const beforeProfiles = warmedPaths.length;
navigation.prefetchPipelineProfile("drive-by");
navigation.cancelPipelineWarmup();
runWarmup();
assert.equal(warmedPaths.length, beforeProfiles);
navigation.prefetchPipelineProfile("earlier");
navigation.prefetchPipelineProfile("client:chosen");
runWarmup();
assert.equal(warmedPaths.at(-1), "/api/profiles/client%3Achosen");
navigation.prefetchPipelineProfile("another"); runWarmup();
assert.equal(warmedPaths.length, beforeProfiles + 1);
finishWarmups.at(-1)({});
await new Promise((resolve) => setTimeout(resolve, 0));
navigation.prefetchPipelineProfile("another"); runWarmup();
assert.equal(warmedPaths.at(-1), "/api/profiles/another");
finishWarmups.at(-1)({});
checks.push("client-card warmups wait for intent, cancel drive-bys, retain opaque keys and cap concurrent profile reads");

const fixture = JSON.parse(readFileSync("scripts/fixtures/alamo-pipeline-clinical.sanitized.json", "utf8"));
const contracts = loadTypeScriptModule(root, "lib/clinical/clinical-contracts.ts");
let clinicalCalls = 0;
let payload = fixture.clients;
const clinicalEnv = { NODE_ENV: "test", PIPELINE_CLINICAL_DATA_MODE: "alamo_api", PIPELINE_ALAMO_API_BASE_URL: "https://alamo.invalid", PIPELINE_ALAMO_AUTH_MODE: "bearer", PIPELINE_ALAMO_API_TOKEN: "synthetic-token" };
const clinical = load("lib/clinical/clinical-data.ts", {
  "./clinical-contracts": contracts,
  "./demo-clinical-data": { demoClinicalSnapshotExists: () => false },
}, {
  process: { env: clinicalEnv },
  fetch: async () => { clinicalCalls += 1; return Response.json(payload); },
});
const operator = new Request("https://pipeline.invalid", { headers: { cookie: "session=operator-a" } });
await Promise.all([clinical.getClinicalClients(operator, { limit: 200 }), clinical.getClinicalClients(operator, { limit: 200 })]);
assert.equal(clinicalCalls, 1);
await clinical.getClinicalClients(operator, { limit: 200 });
assert.equal(clinicalCalls, 1);
checks.push("concurrent and repeated clinical pages reuse one validated upstream read");
await clinical.getClinicalClients(new Request("https://pipeline.invalid", { headers: { cookie: "session=operator-b" } }), { limit: 200 });
assert.equal(clinicalCalls, 2);
await clinical.getClinicalClients(new Request("https://pipeline.invalid", { headers: { cookie: "session=operator-a; delegation=assessor" } }), { limit: 200 });
assert.equal(clinicalCalls, 3);
checks.push("operator and God-mode sessions never share clinical entries");
now += 60_001;
await clinical.getClinicalClients(operator, { limit: 200 });
assert.equal(clinicalCalls, 4);
await clinical.getClinicalClients(new Request(operator, { headers: { cookie: "session=operator-a", "x-pipeline-refresh": "1" } }), { limit: 200 });
assert.equal(clinicalCalls, 5);
checks.push("clinical cache expiry and explicit refresh perform real upstream reads");
payload = { invalid: true };
const broken = new Request("https://pipeline.invalid", { headers: { cookie: "session=broken" } });
await assert.rejects(clinical.getClinicalClients(broken, { limit: 200 }));
payload = fixture.clients;
await clinical.getClinicalClients(broken, { limit: 200 });
assert.equal(clinicalCalls, 7);
checks.push("invalid upstream payloads are rejected and never cached");
clinicalEnv.PIPELINE_ALAMO_API_TOKEN = "synthetic-rotated-token";
await clinical.getClinicalClients(broken, { limit: 200 });
assert.equal(clinicalCalls, 8);
checks.push("rotating upstream authority invalidates prior clinical projections");

payload = fixture.roster;
const beforeRoster = clinicalCalls;
await Promise.all([clinical.getClinicalRoster(operator, { limit: 200 }), clinical.getClinicalRoster(operator, { limit: 200 })]);
await clinical.getClinicalRoster(operator, { limit: 200 });
assert.equal(clinicalCalls, beforeRoster + 1);
await clinical.getClinicalRoster(new Request(operator, { headers: { cookie: "session=operator-a", "x-pipeline-refresh": "1" } }), { limit: 200 });
assert.equal(clinicalCalls, beforeRoster + 2);
await clinical.getClinicalRoster(new Request("https://pipeline.invalid", { headers: { cookie: "session=operator-b" } }), { limit: 200 });
await clinical.getClinicalRoster(new Request("https://pipeline.invalid", { headers: { cookie: "session=operator-a; delegation=assessor" } }), { limit: 200 });
assert.equal(clinicalCalls, beforeRoster + 4);
now += 60_001;
await clinical.getClinicalRoster(operator, { limit: 200 });
assert.equal(clinicalCalls, beforeRoster + 5);
payload = { invalid: true };
await assert.rejects(clinical.getClinicalRoster(new Request(operator, { headers: { cookie: "session=operator-a", "x-pipeline-refresh": "1" } }), { limit: 200 }));
await assert.rejects(clinical.getClinicalRoster(operator, { limit: 200 }));
assert.equal(clinicalCalls, beforeRoster + 7);
checks.push("current census pages deduplicate, expire, refresh, isolate God mode and never reuse invalid source data");

payload = fixture.resident;
await clinical.getClinicalResident(operator, "337:R-100");
payload = structuredClone(fixture.resident);
payload.resident.date_of_birth = "1999-12-31";
for (const method of ["POST", "PATCH"]) {
  const resident = await clinical.getClinicalResident(new Request(operator, { method }), "337:R-100");
  assert.equal(resident.resident.date_of_birth, "1999-12-31");
}
payload = { invalid: true };
await assert.rejects(clinical.getClinicalResident(new Request(operator, { method: "PATCH" }), "337:R-100"));
checks.push("mutation identity validation stays fresh and rejects bad evidence despite warmed display caches");

let releaseReferrals, releaseDocuments;
let referralsStarted = false, documentsStarted = false;
let visible = true;
const unified = load("lib/pipeline/unified-profile.ts", {
  "@/lib/clinical/clinical-resident-demographics": { supplementResidentBirthDate: () => assert.fail("Pipeline-only charts must not start census DOB matching") },
  "./referral-ownership": loadTypeScriptModule(root, "lib/pipeline/referral-ownership.ts"),
  "@/lib/assessment/assessment-store": { getAssessmentStoreReadiness: () => ({ ready: false }) },
  "@/lib/assessment/assessment-tool-schema": {},
  "@/lib/clinical/clinical-data": {},
  "@/lib/observability/api-logging": {},
  "@/lib/observability/pipeline-metrics": {},
  "./client-history-store": {},
  "./historical-profile-store": { getHistoricalProfile: () => { throw new Error("An active fixture must not load imported notes."); } },
  "./workspace-presentation": { isImportedWorkspace: (referral) => referral.workspaceOrigin === "allo" },
  "./community-config": {},
  "./referral-clinical-reconciliation": {},
  "./resident-link-store": { getResidentLinkStoreReadiness: () => ({ ready: false }) },
  "./client-identity-presentation.mjs": { normalizeClientName: (name) => name, resolveClientGender: () => null },
  "./referral-access": { isAssessorUser: () => true, canAccessReferral: () => visible },
  "./referral-store": {
    getReferralStoreReadiness: () => ({ ready: true }),
    listReferralsByClient: () => { referralsStarted = true; return new Promise((resolve) => { releaseReferrals = resolve; }); },
    listReferralFilesByClient: () => { documentsStarted = true; return new Promise((resolve) => { releaseDocuments = resolve; }); },
  },
});
const profileRead = unified.getUnifiedClientProfile(operator, "pipeline:fixture", undefined, { id: "fixture-reader", roles: [] });
assert.ok(referralsStarted && documentsStarted);
const referral = { id: 42, name: "Fixture Person", community: "Fixture", createdAt: "2026-09-12T00:00:00Z", stage: "Intake", workspaceStatus: "historical", requirements: [] };
releaseReferrals([referral]);
releaseDocuments([{ id: "allowed", referralId: 42 }, { id: "hidden", referralId: 43 }]);
const profile = await profileRead;
assert.equal(profile.pipeline.documents.length, 1);
assert.equal(profile.pipeline.documents[0].id, "allowed");
visible = false;
const rejectedProfile = unified.getUnifiedClientProfile(operator, "pipeline:fixture", undefined, { id: "unaffiliated-reader", roles: [] });
releaseReferrals([referral]); releaseDocuments([{ id: "allowed", referralId: 42 }]);
await assert.rejects(rejectedProfile, (error) => error.status === 404);
checks.push("parallel chart reads start together while restricted-reader chart and document visibility remain enforced");

let warmed = 0;
const identity = load("lib/pipeline/referral-clinical-identity.ts", {
  "@/lib/clinical/clinical-client-directory-index": {
    getCachedClinicalClientDirectoryIndex: () => null,
    getClinicalClientDirectoryIndex: () => { warmed += 1; return new Promise(() => {}); },
  },
  "./client-workspace-store": { getConfirmedReferralClinicalIdentities: async () => new Map([[42, {}]]) },
});
const rows = [{ id: 42, name: "Synthetic Person" }];
assert.equal(await identity.applyReviewedClinicalIdentity(operator, "operator-a", rows), rows);
assert.equal(warmed, 1);
checks.push("workspace lists return recorded identity without waiting for the full upstream roster");

let binaryFetch;
const assets = load("lib/clinical/clinical-data.ts", {
  "./clinical-contracts": contracts,
  "./demo-clinical-data": { demoClinicalSnapshotExists: () => false },
}, { process: { env: clinicalEnv }, fetch: (...args) => binaryFetch(...args) });
let assetSignal;
let assetStarted;
const started = new Promise((resolve) => { assetStarted = resolve; });
binaryFetch = (url, init) => new Promise((resolve, reject) => {
  assert.ok(url.endsWith("/clients/client%3Aone/documents/doc%3Aone/thumbnail"));
  assert.equal(init.cache, "no-store");
  assetSignal = init.signal;
  assetSignal.addEventListener("abort", () => reject(new DOMException("Cancelled", "AbortError")), { once: true });
  assetStarted();
});
const assetController = new AbortController();
const cancelledAsset = assets.getClinicalClientDocumentAsset(new Request("https://pipeline.invalid", {
  signal: assetController.signal,
}), "client:one", "doc:one", "thumbnail");
const cancellation = assert.rejects(cancelledAsset, (error) => error.code === "client_document_timeout");
await started;
assetController.abort();
await cancellation;
assert.equal(assetSignal.aborted, true);
binaryFetch = async () => new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/png" } });
const image = await assets.getClinicalClientDocumentAsset(operator, "client:one", "doc:one", "thumbnail");
assert.equal((await image.arrayBuffer()).byteLength, 3);
assert.match(image.headers.get("cache-control"), /private, no-store/);
assert.equal(image.headers.get("x-content-type-options"), "nosniff");
binaryFetch = async () => new Response("not an image", { headers: { "content-type": "application/json" } });
await assert.rejects(assets.getClinicalClientDocumentAsset(operator, "client:one", "doc:one", "thumbnail"),
  (error) => error.code === "client_document_type_invalid");
binaryFetch = async () => new Response("small", { headers: { "content-type": "image/png", "content-length": "99999999" } });
await assert.rejects(assets.getClinicalClientDocumentAsset(operator, "client:one", "doc:one", "thumbnail"),
  (error) => error.code === "client_document_too_large");
checks.push("leaving a chart aborts unshared binary work; healthy files remain private and invalid/oversized files fail closed");

console.log(JSON.stringify({ ok: true, checks }, null, 2));
