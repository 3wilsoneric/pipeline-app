import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import type { AxeResults } from "axe-core";
import { openAssessmentFixture } from "./support/assessment-fixture";

test.use({ hasTouch: true });

async function checkVisibleControls(page: Page) {
  await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
  const violations = await page.evaluate(async () => {
    const { axe } = window as unknown as { axe: { run: (options: object) => Promise<AxeResults> } };
    return (await axe.run({ runOnly: ["button-name", "link-name", "select-name", "label"] })).violations;
  });
  expect(violations).toEqual([]);
  const blankControls = await page.locator('button:visible, [role="button"]:visible').evaluateAll(elements => elements
    .filter(element => {
      const button = element as HTMLElement;
      const bounds = button.getBoundingClientRect();
      // Large text actions must not become empty panels when a parent hides their label.
      return bounds.width > 120 && bounds.height >= 44 && !button.innerText.trim();
    }).map(element => ({ label: element.getAttribute("aria-label"), html: element.outerHTML.slice(0, 350) })));
  expect(blankControls).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}

async function checkUploadLabel(page: Page) {
  const upload = page.getByRole("button", { name: "Drop files or choose files", exact: true });
  await expect(upload).toBeVisible();
  await expect(upload.getByText("Drop files or choose files", { exact: true })).toBeVisible();
  expect((await upload.boundingBox())!.height).toBeGreaterThanOrEqual(48);
  const choosing = page.waitForEvent("filechooser");
  await upload.tap();
  await (await choosing).setFiles([]);
}

for (const width of [1440, 834, 390]) test(`touch cleanup preserves intake and assessment at ${width}px`, async ({ page }, info) => {
  await page.setViewportSize({ width, height: 900 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(`/?view=referrals&screen=packet&draftId=${randomUUID()}`);
  await expect(page.getByTestId("packet-workspace")).toHaveAttribute("aria-busy", "false");
  await expect(page.getByRole("progressbar", { name: "Intake details recorded", exact: true })).toBeVisible();
  await expect(page.getByText("Referral intake", { exact: true })).toHaveCount(0);
  await checkUploadLabel(page);
  const intakeName = page.locator('[data-workspace-field="name"] input');
  await intakeName.tap();
  await intakeName.fill("Synthetic Touch Review");
  await expect(intakeName).toHaveValue("Synthetic Touch Review");
  expect((await intakeName.boundingBox())!.height).toBeGreaterThanOrEqual(48);
  await page.screenshot({ path: info.outputPath(`intake-${width}.png`) });

  const { referral, read } = await openAssessmentFixture(page, { mode: "prepare", section: "diagnosis_clinical" });
  const assessment = page.locator("[data-assessment-view]");
  await expect(assessment).toBeVisible();
  await expect(page.getByText("Language Lab", { exact: true })).toHaveCount(0);
  await expect(page.locator('[data-guide-target="assessment-answer-help"]')).toHaveCount(0);
  await expect(assessment.getByText("Entered in Pipeline", { exact: true })).toHaveCount(0);
  const title = assessment.getByRole("heading", { name: "Clinical history & presentation", exact: true });
  await expect(title).toBeAttached();
  expect((await title.boundingBox())!.height).toBeLessThanOrEqual(1);
  const answer = page.locator("#assessment-secondary_diagnoses");
  await answer.tap();
  await answer.fill("Synthetic answer retained through touch cleanup");
  await answer.blur();
  await expect.poll(async () => (await read()).secondary_diagnoses).toEqual(["Synthetic answer retained through touch cleanup"]);
  await page.reload();
  await expect(answer).toHaveValue("Synthetic answer retained through touch cleanup");
  await answer.scrollIntoViewIfNeeded();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath(`preparation-${width}.png`) });

  await page.goto(`/?view=referrals&screen=packet&referralId=${referral.id}&workspaceView=files`);
  await checkUploadLabel(page);
  await page.screenshot({ path: info.outputPath(`files-${width}.png`) });

  for (const [name, url] of [
    ["home", "/"], ["workspaces", "/?view=referrals"],
    ["calendar", "/?screen=calendar"], ["reports", "/?screen=operations"],
    ["chart", `/?view=referrals&screen=packet&referralId=${referral.id}&workspaceStage=chart`],
    ["decision", `/?view=referrals&screen=packet&referralId=${referral.id}&workspaceView=workflow`],
    ["activity", `/?view=referrals&screen=packet&referralId=${referral.id}&workspaceView=activity`],
  ]) {
    await page.goto(url);
    await page.waitForLoadState("networkidle");
    await checkVisibleControls(page);
    await page.screenshot({ path: info.outputPath(`${name}-${width}.png`) });
  }

  const { read: readInterview } = await openAssessmentFixture(page, { mode: "interview", section: "functional_adl" });
  await expect(page.getByText("Language Lab", { exact: true })).toHaveCount(0);
  await expect(page.locator('[data-guide-target="assessment-answer-help"]')).toHaveCount(0);
  const response = page.getByRole("textbox", { name: "Bathing assistance needed", exact: false });
  await expect(response).toBeVisible();
  await response.tap();
  await response.fill("Synthetic help with shower setup");
  await response.blur();
  await expect.poll(async () => (await readInterview()).bathing_assistance_details).toBe("Synthetic help with shower setup");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath(`interview-${width}.png`) });
});
