import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import net from "node:net";
import { join } from "node:path";
import test from "node:test";
import postgres from "postgres";
import { loadTypeScriptModule } from "./ts-module-loader.mjs";

test("PostgreSQL autosave preserves review, including concurrent saves and a fresh assessment", async () => {
  // Disposable loopback database; never reads the application's database URL.
  const directory = mkdtempSync("/tmp/pipeline-review-status-pg-");
  const data = join(directory, "data"), socket = join(directory, "socket");
  mkdirSync(socket);
  const server = net.createServer();
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  let sql, started = false;
  try {
    execFileSync("initdb", ["-D", data, "-A", "trust", "--no-locale", "-E", "UTF8"], { stdio: "pipe" });
    execFileSync("pg_ctl", ["-D", data, "-l", join(directory, "postgres.log"), "-w", "start", "-o", `-p ${port} -h 127.0.0.1 -k ${socket} -F`], { stdio: "pipe" });
    started = true;
    sql = postgres({ host: "127.0.0.1", port, database: "postgres", username: process.env.USER, ssl: false, max: 4, prepare: false, onnotice: () => {} });
    const migration = await sql.reserve();
    try {
      for (const file of readdirSync("database/migrations").filter(name => name.endsWith(".sql")).sort()) {
        await migration.unsafe(readFileSync(join("database/migrations", file), "utf8"));
      }
    } finally { migration.release(); }
    const globals = { globalThis: { __pipelineSql: sql }, crypto: globalThis.crypto, process: { ...process, env: { ...process.env,
      NODE_ENV: "test", PIPELINE_DATABASE_MODE: "postgres", PIPELINE_DATABASE_URL: `postgres://${process.env.USER}@127.0.0.1:${port}/postgres`,
      PIPELINE_REFERRAL_STORE_MODE: "postgres", PIPELINE_ASSESSMENT_STORE_MODE: "postgres",
    } } };
    const load = file => loadTypeScriptModule(process.cwd(), file, globals);
    const referrals = load("lib/pipeline/referral-store.ts");
    const assessments = load("lib/assessment/assessment-store.ts");
    const workflow = load("lib/pipeline/workflow-store.ts");
    const { createEmptyAssessmentToolData } = load("lib/assessment/assessment-tool-schema.ts");
    const actor = { id: "synthetic-review-status", name: "Synthetic Assessor" };
    const { referral } = await referrals.createReferral({ name: "Synthetic Review", date: "2026-12-07", stage: "New", community: "San Pablo",
      owner: actor.name, ownerId: actor.id, priority: "standard", tags: [], dob: "1980-01-01", source: "Synthetic", note: "", createdAt: "2026-12-07T00:00:00Z" }, "review-referral", actor);
    const input = { referral_id: referral.id, assigned_assessor: actor, data: { ...createEmptyAssessmentToolData(), resident_name: referral.name } };
    let { assessment } = await assessments.createAssessment(input, actor, "review-assessment");
    async function recommend(note) {
      const current = await referrals.getReferral(referral.id);
      return workflow.recordAssessmentRecommendation(referral.id, { assessmentId: assessment.assessment_id, outcome: "needs_more_information", reasonNote: note },
        current.version, current.sectionVersions.decision, actor);
    }
    assert.equal((await recommend("Synthetic review")).ok, true);
    let saved = await assessments.patchAssessment(assessment.assessment_id, { data: { assessment_notes: "Saved after review" } }, actor, { expectedVersion: assessment.version, mutationId: "after-review" });
    assert.equal(saved.ok, true);
    assessment = saved.assessment;
    assert.equal((await referrals.getReferral(referral.id)).workflowStatus, "decision_pending");
    const simultaneous = await Promise.all([
      recommend("Concurrent review update"),
      assessments.patchAssessment(assessment.assessment_id, { data: { assessment_notes: "Concurrent final note" } }, actor, { expectedVersion: assessment.version, mutationId: "concurrent-review" }),
    ]);
    assert.ok(simultaneous.every(result => result.ok), "review and autosave must both finish without a deadlock or lost status");
    assert.equal((await referrals.getReferral(referral.id)).workflowStatus, "decision_pending");
    const reloaded = await assessments.getAssessment(assessment.assessment_id);
    assert.equal(reloaded.assessment_notes, "Concurrent final note");
    assert.equal(reloaded.signed_at, null);
    assert.equal((await workflow.getReferralWorkflowSnapshot(referral.id)).decision, null);
    await assessments.createAssessment(input, actor, "new-assessment");
    assert.equal((await referrals.getReferral(referral.id)).workflowStatus, "ready_to_schedule");
  } finally {
    if (sql) await sql.end({ timeout: 5 });
    if (started) execFileSync("pg_ctl", ["-D", data, "-m", "immediate", "-w", "stop"], { stdio: "pipe" });
    rmSync(directory, { recursive: true, force: true });
  }
});
