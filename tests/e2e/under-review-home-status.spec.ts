import { expect, test } from "@playwright/test";
import { openAssessmentFixture } from "./support/assessment-fixture";

test.skip(process.env.PIPELINE_DESKTOP_E2E !== "true", "Requires isolated recent-workspace state.");

for (const width of [1440, 390]) test(`Under review survives an answer save and Home reload at ${width}px`, async ({ page }, info) => {
  await page.setViewportSize({ width, height: 900 });
  const { referral, assessment, read } = await openAssessmentFixture(page, { mode: "interview", section: "diagnosis_clinical", name: `Synthetic Review ${width > 1000 ? "Desktop" : "Mobile"}` });
  const workspace = `/?view=referrals&screen=packet&referralId=${referral.id}`;
  await page.goto(`${workspace}&workspaceView=workflow`);
  const decision = page.getByRole("region", { name: "Admission decision", exact: true });
  await decision.getByRole("radio", { name: "Under review", exact: true }).check();
  await decision.getByRole("button", { name: "Save under review", exact: true }).click();
  await page.getByRole("dialog", { name: "Under Review email" }).getByRole("button", { name: "Not now", exact: true }).click();
  const saved = await page.request.patch(`/api/assessments/${assessment.assessment_id}`, { data: {
    if_match: (await read()).version, client_mutation_id: crypto.randomUUID(),
    patch: { data: { assessment_notes: "Synthetic final answer saved after the review decision" } },
  } });
  expect(saved.status(), await saved.text()).toBe(200);
  const workflow = await (await page.request.get(`/api/referrals/${referral.id}/workflow`)).json();
  expect(workflow.referral.workflowStatus).toBe("decision_pending");
  expect(workflow.recommendation.outcome).toBe("needs_more_information");
  expect(workflow.decision).toBeNull();
  expect((await read()).signed_at).toBeNull();
  await page.goto("/");
  const recent = page.getByRole("region", { name: "Recent workspaces", exact: true });
  const card = recent.locator(`[data-client-file="${referral.id}"]`);
  await expect(card).toContainText("Under review");
  await expect(card).not.toContainText("Assessment underway");
  await page.reload();
  await expect(card).toContainText("Under review");
  await page.goto("/?view=referrals");
  await expect(page.getByRole("button", { name: `Open ${referral.name} referral workspace`, exact: true })).toContainText("Under review");
  await page.goto(`${workspace}&workspaceView=workflow`);
  await expect(decision.getByRole("region", { name: "Recommendation on file" })).toContainText("Under review");
  if (width > 1000) {
    const stage = page.getByRole("navigation", { name: "Workspace stages" }).getByRole("button", { name: "Assessment", exact: true });
    await expect(stage).toContainText("Under review");
    await expect(stage).not.toContainText("In progress");
  }
  await page.goto(`${workspace}&workspaceStage=chart`);
  const heading = page.getByRole("article", { name: "Assessment record", exact: true }).locator(":scope > details > summary");
  await expect(heading).toContainText("Under review");
  await expect(heading).not.toContainText("In progress");
  await page.reload();
  await expect(heading).toContainText("Under review");
  await page.screenshot({ path: info.outputPath(`under-review-${width}.png`) });
});
