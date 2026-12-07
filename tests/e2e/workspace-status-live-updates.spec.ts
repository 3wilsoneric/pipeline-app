import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { openAssessmentFixture } from "./support/assessment-fixture";
import { openHandoffConfirmation } from "./support/assessment-navigation";

test.skip(process.env.PIPELINE_DESKTOP_E2E !== "true", "Uses isolated workspace state and synthetic records.");

async function observer(context: BrowserContext, width: number, url: string) {
  const page = await context.newPage();
  await page.setViewportSize({ width, height: 900 });
  // Prove saved-data notifications update mounted views, independently of the
  // three/ten/thirty-second background polling fallback or a page refresh.
  await page.addInitScript(() => {
    const interval = window.setInterval.bind(window);
    window.setInterval = ((handler: TimerHandler, delay?: number, ...args: unknown[]) => interval(handler, delay && delay >= 3000 ? 3_600_000 : delay, ...args)) as typeof window.setInterval;
  });
  await page.goto(url);
  return page;
}

async function openStage(page: Page, name: "Chart" | "Decision" | "Handoff") {
  const button = page.getByRole("navigation", { name: "Workspace stages", exact: true }).getByRole("button", { name, exact: true });
  if (await button.isVisible()) await button.click();
  else await page.getByRole("combobox", { name: "Workspace view", exact: true }).selectOption({ label: name });
}

for (const width of [1440, 390]) test(`saved decisions and chart confirmation update every open surface without reload at ${width}px`, async ({ page, context }) => {
  await page.setViewportSize({ width, height: 900 });
  const { referral, read } = await openAssessmentFixture(page, { mode: "interview", name: `Synthetic Live ${width > 1000 ? "Desktop" : "Mobile"}` });
  const workspace = `/?view=referrals&screen=packet&referralId=${referral.id}`;
  await openStage(page, "Decision");
  const home = await observer(context, width, "/");
  const directory = await observer(context, width, "/?view=referrals");
  const chart = await observer(context, width, `${workspace}&workspaceStage=chart`);
  const recent = home.getByRole("region", { name: "Recent workspaces", exact: true }).locator(`[data-client-file="${referral.id}"]`);
  const row = directory.getByRole("button", { name: `Open ${referral.name} referral workspace`, exact: true });
  const record = chart.getByRole("article", { name: "Assessment record", exact: true }).locator(":scope > details > summary");
  await expect(recent).toContainText("Assessment underway");
  await expect(row).toContainText("Assessment underway");
  await expect(record).toContainText("In progress");
  const navigations: string[] = [];
  for (const view of [home, directory, chart]) view.on("framenavigated", frame => { if (frame === view.mainFrame()) navigations.push(frame.url()); });
  const decision = page.getByRole("region", { name: "Admission decision", exact: true });
  await decision.getByRole("radio", { name: "Under review", exact: true }).check();
  await decision.getByRole("button", { name: "Save under review", exact: true }).click();
  await page.getByRole("dialog", { name: "Under Review email" }).getByRole("button", { name: "Not now", exact: true }).click();
  await expect(recent).toContainText("Under review");
  await expect(row).toContainText("Under review");
  await expect(record).toContainText("Under review");
  if (width > 1000) await expect(chart.getByRole("navigation", { name: "Workspace stages" }).getByRole("button", { name: "Assessment", exact: true })).toContainText("Under review");

  await decision.getByRole("radio", { name: "Accept", exact: true }).check();
  await decision.getByRole("button", { name: "Record decision", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Record acceptance", exact: true }).click();
  await expect(page).toHaveURL(/workspaceView=email/);
  await expect(recent).toContainText("Accepted");
  await expect(row).toContainText("Accepted");
  await expect(chart.getByRole("region", { name: "Decision", exact: true })).toContainText("Accepted");
  if (width > 1000) await expect(chart.getByRole("navigation", { name: "Workspace stages" }).getByRole("button", { name: "Decision", exact: true })).toContainText("Accepted");

  await page.getByRole("button", { name: "Confirm chart", exact: true }).click();
  await page.getByRole("alertdialog", { name: "Everything correct and included?", exact: true }).getByRole("button", { name: "Confirm & continue", exact: true }).click();
  await expect(record).toContainText("Signed");
  await expect(record).not.toContainText("In progress");
  expect((await read()).signed_at).toBeTruthy();
  expect((await read()).meet_client_sent_at).toBeFalsy();
  expect(navigations).toEqual([]);
  await Promise.all([home.close(), directory.close(), chart.close()]);
});

test("late assessment reads cannot restore an underway status after chart confirmation", async ({ page, context }) => {
  const { referral, assessment } = await openAssessmentFixture(page, { mode: "interview", name: "Synthetic Late Status" });
  await openHandoffConfirmation(page);
  const chart = await observer(context, 1440, `/?view=referrals&screen=packet&referralId=${referral.id}&workspaceStage=chart`);
  const record = chart.getByRole("article", { name: "Assessment record", exact: true }).locator(":scope > details > summary");
  await expect(record).toContainText("In progress");
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let held = false;
  let delivered = false;
  await chart.route(`**/api/assessments/${assessment.assessment_id}`, async route => {
    if (held) return route.continue();
    const old = await route.fetch();
    held = true;
    await gate;
    await route.fulfill({ response: old }).catch(() => undefined);
    delivered = true;
  });
  try {
    await chart.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect.poll(() => held).toBe(true);
    await page.getByRole("button", { name: "Confirm chart", exact: true }).click();
    await page.getByRole("alertdialog", { name: "Everything correct and included?", exact: true }).getByRole("button", { name: "Confirm & continue", exact: true }).click();
    await expect(record).toContainText("Signed");
    release();
    await expect.poll(() => delivered).toBe(true);
    await expect(record).toContainText("Signed");
    await expect(record).not.toContainText("In progress");
  } finally { release(); await chart.close(); }
});

test("denial and reopening update open workspaces without a reload", async ({ page, context }) => {
  const { referral } = await openAssessmentFixture(page, { mode: "interview", name: "Synthetic Reopened Live" });
  await openStage(page, "Decision");
  const home = await observer(context, 1440, "/");
  const directory = await observer(context, 1440, "/?view=referrals");
  const client = await observer(context, 1440, `/?view=referrals&screen=packet&referralId=${referral.id}&workspaceView=workflow`);
  const recent = home.getByRole("region", { name: "Recent workspaces", exact: true }).locator(`[data-client-file="${referral.id}"]`);
  const row = directory.getByRole("button", { name: `Open ${referral.name} referral workspace`, exact: true });
  await expect(recent).toBeVisible();
  await expect(row).toBeVisible();
  const decision = page.getByRole("region", { name: "Admission decision", exact: true });
  const savedDecision = client.getByRole("region", { name: "Admission decision", exact: true });
  await decision.getByRole("radio", { name: "Deny", exact: true }).check();
  await decision.getByRole("button", { name: "Record decision", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Record denial", exact: true }).click();
  await expect(savedDecision.getByRole("heading", { name: "Denied", exact: true })).toBeVisible();
  await expect(recent).toHaveCount(0);
  await expect(row).toHaveCount(0);
  await page.getByRole("button", { name: "Decision settings", exact: true }).click();
  await page.getByRole("button", { name: "Reopen decision", exact: true }).click();
  await page.getByRole("alertdialog", { name: "Reopen decision?", exact: true }).getByRole("button", { name: "Reopen decision", exact: true }).click();
  await expect(savedDecision.getByRole("heading", { name: "Denied", exact: true })).toHaveCount(0);
  await expect(recent).toBeVisible();
  await expect(row).toBeVisible();
  await Promise.all([home.close(), directory.close(), client.close()]);
});
