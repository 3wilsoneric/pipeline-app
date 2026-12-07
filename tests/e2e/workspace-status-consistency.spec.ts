import { expect, test, type Page } from "@playwright/test";
import { openAssessmentFixture } from "./support/assessment-fixture";
import { recordOperationalAcceptance, signOperationalAssessment } from "./support/operational-api";

test.skip(process.env.PIPELINE_DESKTOP_E2E !== "true", "Uses isolated recent-workspace state and synthetic records.");

async function homeAndDirectory(page: Page, referral: { id: number; name?: string }, label: string) {
  await page.goto("/");
  const card = page.getByRole("region", { name: "Recent workspaces", exact: true }).locator(`[data-client-file="${referral.id}"]`);
  if (["Denied", "Admitted"].includes(label)) await expect(card).toHaveCount(0); // Completed work leaves the active Home board.
  else {
    await expect(card).toContainText(label);
    if (label !== "Assessment underway") await expect(card).not.toContainText("Assessment underway");
  }
  await page.goto("/?view=referrals");
  if (label === "Denied") await page.getByRole("button", { name: "Completed", exact: true }).click();
  const row = page.getByRole("button", { name: `Open ${referral.name} referral workspace`, exact: true });
  await expect(row.locator("[data-workspace-status] strong")).toHaveText(label);
}

for (const width of [1440, 390]) test(`Finished interviews, accepted and signed records agree across surfaces at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 900 });
  const { referral, assessment, read } = await openAssessmentFixture(page, { mode: "interview", name: `Synthetic Status ${width > 1000 ? "Desktop" : "Mobile"}` });
  const workspace = `/?view=referrals&screen=packet&referralId=${referral.id}`;
  await homeAndDirectory(page, referral, "Assessment underway");
  const finish = await page.request.post(`/api/assessments/${assessment.assessment_id}/schedule`, { data: {
    if_match: (await read()).version, client_mutation_id: crypto.randomUUID(),
    schedule: { status: "completed", start_at: new Date().toISOString(), duration_minutes: 60, method: "in_person", location: "Synthetic office" },
  } });
  expect(finish.status(), await finish.text()).toBe(200);
  expect((await read()).signed_at).toBeNull();
  await homeAndDirectory(page, referral, "Interview complete");
  await page.goto(`${workspace}&workspaceStage=chart`);
  const record = page.getByRole("article", { name: "Assessment record", exact: true });
  await expect(record.locator(":scope > details > summary")).toContainText("Interview complete");
  await expect(record.locator(":scope > details > summary")).not.toContainText("In progress");
  if (width > 1000) await expect(page.getByRole("navigation", { name: "Workspace stages" }).getByRole("button", { name: "Assessment", exact: true })).toContainText("Interview complete");
  await expect(page.getByRole("button", { name: "Continue interview", exact: true })).toBeHidden();
  await page.reload();
  await expect(record.locator(":scope > details > summary")).toContainText("Interview complete");

  const workflow = await (await page.request.get(`/api/referrals/${referral.id}/workflow`)).json();
  await recordOperationalAcceptance(page.request, workflow.referral);
  await homeAndDirectory(page, referral, "Accepted");
  await page.goto(`${workspace}&workspaceView=workflow`);
  await expect(page.getByRole("region", { name: "Admission decision", exact: true }).getByRole("heading", { name: "Accepted", exact: true })).toBeVisible();
  await signOperationalAssessment(page.request, await read());
  await homeAndDirectory(page, referral, "Accepted");
  await page.goto(`${workspace}&workspaceStage=chart`);
  await expect(record.locator(":scope > details > summary")).toContainText("Signed");
  await expect(record.locator(":scope > details > summary")).not.toContainText("In progress");
  expect((await read()).meet_client_sent_at).toBeFalsy();
});

test("denied workspace retains its outcome across Home, directory and client page", async ({ page }) => {
  const { referral } = await openAssessmentFixture(page, { mode: "interview", name: "Synthetic Denied Status" });
  const workflow = await (await page.request.get(`/api/referrals/${referral.id}/workflow`)).json();
  const denied = await page.request.put(`/api/referrals/${referral.id}/decision`, { data: {
    if_match: workflow.referral.version, if_match_section: workflow.referral.sectionVersions.decision,
    outcome: "declined", reason_code: "", reason_note: "Synthetic status check", client_mutation_id: crypto.randomUUID(),
  } });
  expect(denied.status(), await denied.text()).toBe(200);
  await homeAndDirectory(page, referral, "Denied");
  await page.goto(`/?view=referrals&screen=packet&referralId=${referral.id}&workspaceView=workflow`);
  await expect(page.getByRole("region", { name: "Admission decision", exact: true }).getByRole("heading", { name: "Denied", exact: true })).toBeVisible();
});
