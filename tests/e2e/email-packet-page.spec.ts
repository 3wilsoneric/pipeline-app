import { readPdfText } from "./support/pdf";
import { openAdmitDate, openSummary, openFiles, openRecipients, confirmRecipients } from "./support/handoff-review";
import { confirmReferralFileLabels } from "./support/referral-upload";
import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { createOperationalReferral, recordOperationalAcceptance } from "./support/operational-api";
import { renderMeetClientEmail } from "../../lib/notifications/meet-client-email-template";
import type { AxeResults } from "axe-core";

test.skip(process.env.PIPELINE_DESKTOP_E2E !== "true", "Recipient drafts require the isolated desktop workspace-state store.");

async function settleHandoff(page: Page) {
  const overview = page.getByRole("region", { name: "Email and referral packet", exact: true });
  await expect(overview).toBeVisible();
  await overview.evaluate(async (element) => {
    const surface = element.closest(".pipeline-step-enter") ?? element;
    for (const animation of surface.getAnimations({ subtree: true })) {
      if (animation.effect?.getComputedTiming().iterations !== Infinity) await animation.finished;
    }
  });
}

async function referralWithAssessment(page: Page, signed = true) {
  const referral = await createOperationalReferral(page.request, "assessmentCoordinator", {
    name: `Packet ${randomUUID().replaceAll(/[^a-z]/g, "")}`, community: "San Pablo", owner: "", tags: [], documentName: "", documentStatus: "Missing",
  });
  const created = await page.request.post(`/api/referrals/${referral.id}/assessments`, { data: {
    client_mutation_id: randomUUID(), data: {
      assessment_date: "2026-11-04",
      current_location: 'Synthetic facility <img src=x onerror="alert(1)">', family_involvement: "Sister helps with appointments.",
      medications_at_intake: ["Synthetic recorded medication"], im_injections: "yes", im_injections_details: "Synthetic injection and recorded dose",
      injection_frequency: "Synthetic injection - every 4 weeks", last_injection: "Synthetic injection - date unknown",
      assault_history: "yes", last_assault_details: "Historical incident; no current incident described", assaults_last_two_years_count: 0,
      current_safety_measures: "Recorded support plan",
    },
  } });
  expect(created.status()).toBe(201);
  const { assessment } = await created.json();
  if (signed) expect((await page.request.post(`/api/assessments/${assessment.assessment_id}/sign`, { data: { if_match: assessment.version, client_mutation_id: randomUUID() } })).status()).toBe(200);
  const { work_items: workItems } = await (await page.request.get(`/api/referrals/${referral.id}/work-items`)).json();
  const agreement = workItems.find((item: { type: string }) => item.type === "signed_admission_agreement");
  expect(agreement).toBeDefined();
  const received = await page.request.patch(`/api/referrals/${referral.id}/work-items/${agreement.id}`, { data: {
    if_match: agreement.version, client_mutation_id: randomUUID(), patch: { status: "received", evidenceDocumentName: "Synthetic admission agreement.pdf" },
  } });
  expect(received.status()).toBe(200);
  if (signed) {
    const current = (await (await page.request.get(`/api/referrals/${referral.id}`)).json()).referral;
    await recordOperationalAcceptance(page.request, current);
  }
  return { referral, assessment };
}

async function addRecipient(page: Page, address = "care@example.invalid") {
  const field = page.getByRole("combobox", { name: /^To/ });
  await field.fill(address); await field.press("Enter");
  await expect(page.getByRole("list", { name: "To recipients", exact: true })).toContainText(address);
}
async function openPreview(page: Page) {
  await openRecipients(page); await addRecipient(page); return confirmRecipients(page);
}
async function checkA11y(page: Page, selector: string) {
  await page.locator(selector).evaluate(async element => {
    for (const animation of element.getAnimations({ subtree: true })) {
      if (animation.effect?.getComputedTiming().iterations !== Infinity) await animation.finished;
    }
  });
  await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
  return page.evaluate(async scope => {
    const axe = (window as unknown as { axe: { run: (selector: string, options: object) => Promise<AxeResults> } }).axe;
    return (await axe.run(scope, { runOnly: ["wcag2a", "wcag2aa", "wcag21aa"] })).violations.map(({ id, nodes }) => ({ id, nodes: nodes.map(({ target, failureSummary }) => ({ target, failureSummary })) }));
  }, selector);
}

function reviewHandoff(page: Page) {
  return page.getByRole("region", { name: "Review client handoff", exact: true }).or(page.getByRole("dialog", { name: "Review handoff", exact: true }));
}

test("admit date retries a lost save response without duplicating the change", async ({ page }) => {
  const { referral } = await referralWithAssessment(page);
  const url = `/?view=referrals&screen=packet&referralId=${referral.id}&workspaceView=email`;
  const mutationIds: string[] = [];
  let savedVersion = 0;
  await page.route(`**/api/referrals/${referral.id}`, async route => {
    if (route.request().method() !== "PATCH") return route.continue();
    mutationIds.push(route.request().postDataJSON().client_mutation_id);
    if (mutationIds.length > 1) return route.continue();
    const response = await route.fetch();
    expect(response.status()).toBe(200);
    savedVersion = (await response.json()).referral.version;
    await route.abort("failed");
  });
  await page.goto(url);
  const review = page.getByRole("region", { name: "Review client handoff", exact: true });
  await expect(review).toBeVisible();
  await expect(review.getByLabel("Planned admit date", { exact: true })).toHaveCount(1);
  await review.getByLabel("Planned admit date", { exact: true }).fill("2026-10-02");
  await addRecipient(page);
  await review.getByRole("checkbox", { name: /I verified/ }).check();
  await review.getByRole("button", { name: "Preview email", exact: true }).click();
  await expect(review.getByRole("alert")).toBeVisible();
  await expect(page.getByRole("dialog", { name: "Meet the Client email", exact: true })).toHaveCount(0);
  await review.getByRole("button", { name: "Preview email", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Meet the Client email", exact: true })).toBeVisible();
  expect(mutationIds).toHaveLength(2); expect(mutationIds[1]).toBe(mutationIds[0]);
  const saved = (await (await page.request.get(`/api/referrals/${referral.id}`)).json()).referral;
  expect(saved.version).toBe(savedVersion); expect(saved.plannedAdmissionDate).toBe("2026-10-02");
  await page.reload();
  await expect(page.getByRole("region", { name: "Review client handoff", exact: true }).getByLabel("Planned admit date", { exact: true })).toHaveValue("2026-10-02");
});

test("a saved admit date can continue after the handoff summary refresh fails", async ({ page }) => {
  const { referral } = await referralWithAssessment(page);
  let dateSaved = false;
  let patchCount = 0;
  let blockSummary = true;
  await page.route(`**/api/referrals/${referral.id}`, async route => {
    if (route.request().method() !== "PATCH") return route.continue();
    patchCount += 1;
    const response = await route.fetch();
    dateSaved = response.ok();
    return route.fulfill({ response });
  });
  await page.route(`**/api/referrals/${referral.id}/admission-summary`, route => {
    if (dateSaved && blockSummary) {
      return route.fulfill({ status: 503, json: { error: "Synthetic summary refresh unavailable" } });
    }
    return route.continue();
  });

  await page.goto(`/?view=referrals&screen=packet&referralId=${referral.id}&workspaceView=email`);
  const review = page.getByRole("region", { name: "Review client handoff", exact: true });
  await review.getByLabel("Planned admit date", { exact: true }).fill("2026-10-12");
  await addRecipient(page);
  await review.getByRole("checkbox", { name: /I verified/ }).check();
  await review.getByRole("button", { name: "Preview email", exact: true }).click();
  await expect(review.getByRole("alert")).toContainText("planned date was saved");
  expect((await (await page.request.get(`/api/referrals/${referral.id}`)).json()).referral.plannedAdmissionDate).toBe("2026-10-12");
  blockSummary = false;
  await review.getByRole("button", { name: "Reload saved date", exact: true }).click();
  await expect(review.getByLabel("Planned admit date", { exact: true })).toHaveValue("2026-10-12");
  if (!await review.getByRole("list", { name: "To recipients", exact: true }).count()) await addRecipient(page);
  await review.getByRole("checkbox", { name: /I verified/ }).check();
  await review.getByRole("button", { name: "Preview email", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Meet the Client email", exact: true })).toBeVisible();
  expect(patchCount).toBe(1);
});

test("a changed admit date must be reloaded and the confirmed date populates the email", async ({ page }) => {
  const { referral } = await referralWithAssessment(page);
  await page.goto(`/?view=referrals&screen=packet&referralId=${referral.id}&workspaceView=email`);
  const review = page.getByRole("region", { name: "Review client handoff", exact: true });
  await review.getByLabel("Planned admit date", { exact: true }).fill("2026-10-03");
  const current = (await (await page.request.get(`/api/referrals/${referral.id}`)).json()).referral;
  const externalSave = await page.request.patch(`/api/referrals/${referral.id}`, { data: {
    if_match: current.version, if_match_sections: { intake: current.sectionVersions.intake }, client_mutation_id: randomUUID(), patch: { plannedAdmissionDate: "2026-10-04" },
  } });
  expect(externalSave.status()).toBe(200);
  await addRecipient(page);
  await review.getByRole("checkbox", { name: /I verified/ }).check();
  await review.getByRole("button", { name: "Preview email", exact: true }).click();
  await expect(review.getByRole("alert")).toBeVisible();
  await expect(review.getByRole("button", { name: "Preview email", exact: true })).toBeDisabled();
  await review.getByRole("button", { name: "Reload saved date", exact: true }).click();
  await expect(review.getByLabel("Planned admit date", { exact: true })).toHaveValue("2026-10-04");
  await review.getByLabel("Planned admit date", { exact: true }).fill("2026-10-05");
  if (!await review.getByRole("list", { name: "To recipients", exact: true }).count()) await addRecipient(page);
  await review.getByRole("checkbox", { name: /I verified/ }).check();
  await review.getByRole("button", { name: "Preview email", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Meet the Client email", exact: true })).toBeVisible();
  const email = page.frameLocator('iframe[title="Meet the Client email preview"]').locator("body");
  await expect(email).toContainText("10/05/2026"); await expect(email).not.toContainText("10/04/2026");
});

for (const reopened of [false, true]) test(`summary proceeds to the medication file without list selection${reopened ? " after reopening" : ""}`, async ({ page }) => {
  const { referral } = await referralWithAssessment(page);
  await page.goto(`/?view=referrals&screen=packet&referralId=${referral.id}&workspaceView=email`);
  if (reopened) await page.reload();
  const summary = await openSummary(page);
  await expect(summary.getByRole("group", { name: "Which medications are current for this handoff?" })).toHaveCount(0);
  await expect(summary).toContainText("Refer to the medication list in the admission packet if attached; otherwise confirm the current list with the referring team.");
  await expect(summary).not.toContainText("Synthetic recorded medication");
  await expect(summary.getByRole("button", { name: "Preview email", exact: true })).toBeDisabled();
  const files = reviewHandoff(page);
  await expect(files).toBeVisible();
  await expect(files).toContainText("Client data sheet · always included");
  await expect(files.getByRole("checkbox", { name: "Include Client data sheet.pdf", exact: true })).toBeChecked();
  await expect(files.getByRole("checkbox", { name: "Include Client data sheet.pdf", exact: true })).toBeDisabled();
});

test("Decision continues to Placement, where the first handoff review owns the planned date", async ({ page }) => {
  const { referral } = await referralWithAssessment(page);
  let mailPosts = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && /meet-client-email|outlook-draft/.test(request.url())) mailPosts++;
  });
  const decisionUrl = `/?view=referrals&screen=packet&referralId=${referral.id}&workspaceView=workflow`;
  await page.goto(decisionUrl);
  const button = page.getByRole("button", { name: "Continue to Handoff", exact: true });
  await expect(button).toBeEnabled();
  await button.click();
  await expect(page.getByRole("region", { name: "Email and referral packet", exact: true })).toBeVisible();
  const before = await (await page.request.get(`/api/referrals/${referral.id}/admission-summary`)).json();
  expect(before.email.blockers.join(" ")).toContain("planned admit date");
  const review = await openAdmitDate(page);
  await expect(review.getByLabel("Planned admit date", { exact: true })).toBeEmpty();
  await addRecipient(page);
  await confirmRecipients(page);
  await expect(page.getByRole("dialog", { name: "Meet the Client email", exact: true })).toBeVisible();
  expect((await (await page.request.get(`/api/referrals/${referral.id}`)).json()).referral.plannedAdmissionDate).toBeFalsy();
  expect(mailPosts).toBe(0);
  await page.goto(decisionUrl);
  await button.click();
  const reopened = await openAdmitDate(page);
  await reopened.getByLabel("Planned admit date", { exact: true }).fill("2026-10-06");
  await addRecipient(page);
  await confirmRecipients(page);
  expect((await (await page.request.get(`/api/referrals/${referral.id}`)).json()).referral.plannedAdmissionDate).toBe("2026-10-06");
});

test("Placement does not claim an intake save and routes incomplete identity back to the chart", async ({ page }, info) => {
  const { referral } = await referralWithAssessment(page);
  await page.route(`**/api/referrals/${referral.id}/admission-summary`, async route => {
    const response = await route.fetch();
    const payload = await response.json();
    payload.report.meetClient.name = "Name not recorded";
    payload.report.meetClient.community = "Unassigned";
    payload.email.outlook_draft = { status: "draft", delivery_method: "assessor_email" };
    await route.fulfill({ response, json: payload });
  });
  await page.goto(`/?view=referrals&screen=packet&referralId=${referral.id}&workspaceView=email`);
  const readiness = page.getByRole("region", { name: "Handoff readiness", exact: true });
  await expect(readiness.getByRole("heading", { name: "Complete client details" })).toBeVisible();
  await expect(readiness).toContainText("Record the client's name");
  await expect(readiness).toContainText("Select the receiving community");
  await expect(readiness).toContainText("existing email copy is kept");
  await expect(page.getByTestId("workspace-save-status")).not.toContainText("Intake saved");
  await expect(readiness.getByRole("button", { name: "Continue inbox handoff" })).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("incomplete-handoff.png"), animations: "disabled" });
  await readiness.getByRole("button", { name: "Edit referral details" }).click();
  await expect(page).toHaveURL(/workspaceField=name/);
  await expect(page.getByTestId("intake-client-folder").getByRole("heading", { name: "Referral details", exact: true })).toBeVisible();
});

for (const width of [1440, 1280, 834, 390, 320]) test(`guided checks lead to the branded email at ${width}px`, async ({ page }, info) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width, height: 900 });
  const { referral } = await referralWithAssessment(page);
  const url = `/?view=referrals&screen=packet&referralId=${referral.id}&workspaceView=email`;
  let writes = 0;
  page.on("request", request => { if (request.method() === "POST" && /outlook-draft|meet-client-email/.test(request.url())) writes++; });
  await page.goto(url); await settleHandoff(page);
  const review = page.getByRole("region", { name: "Review client handoff", exact: true });
  await expect(review).toBeVisible();
  const workingLogo = review.getByRole("img", { name: "Alamo Health Management", exact: true });
  await expect(workingLogo).toBeVisible();
  await expect.poll(() => workingLogo.evaluate((node: HTMLImageElement) => node.complete && node.naturalWidth > 0)).toBe(true);
  await expect(page.locator("iframe")).toHaveCount(0);
  await expect(review.getByRole("button", { name: "Preview email", exact: true })).toBeDisabled();
  await page.screenshot({ path: info.outputPath(`guided-start-${width}.png`), animations: "disabled" });
  await review.getByLabel("Planned admit date", { exact: true }).fill("2026-10-01");
  expect(await checkA11y(page, '[aria-label="Review client handoff"]')).toEqual([]);
  expect(await review.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath(`guided-date-${width}.png`), animations: "disabled" });
  const summary = await openSummary(page);
  await expect(summary).toContainText("Refer to the medication list in the admission packet if attached; otherwise confirm the current list with the referring team.");
  await expect(summary).not.toContainText("Synthetic recorded medication");
  await expect(summary.getByRole("region", { name: "Injection & med-room notes" })).toContainText("Synthetic injection and recorded dose");
  await expect(summary.getByRole("region", { name: "Behavior & safety" })).toContainText("Historical incident");
  await expect(summary.getByRole("button", { name: "Preview email", exact: true })).toBeInViewport();
  expect(await checkA11y(page, '[aria-label="Review client handoff"]')).toEqual([]);
  await summary.screenshot({ path: info.outputPath(`guided-summary-${width}.png`), animations: "disabled" });
  await page.reload(); await settleHandoff(page);
  const files = await openFiles(page);
  await expect(files.getByRole("link", { name: "Open Client data sheet.pdf", exact: true })).toHaveAttribute("href", `/api/referrals/${referral.id}/admission-summary?download=chart`);
  await expect(page.locator("iframe")).toHaveCount(0);
  await expect(files.getByRole("button", { name: "Preview email", exact: true })).toBeInViewport();
  const recipients = reviewHandoff(page);
  await expect(recipients.getByRole("button", { name: "Preview email", exact: true })).toBeDisabled();
  await addRecipient(page);
  await expect(recipients.getByRole("button", { name: "Preview email", exact: true })).toBeDisabled();
  const composer = await confirmRecipients(page);
  await expect(composer.getByRole("combobox")).toHaveCount(0);
  await expect(composer.getByRole("region", { name: "Referral packet attachments" })).toHaveCount(0);
  await expect(composer.getByRole("button", { name: "Finish demo review", exact: true })).toBeInViewport();
  await expect(composer.getByRole("button", { name: "Save to Outlook Drafts", exact: true })).toHaveCount(0);
  await expect(composer.locator("iframe")).toHaveAttribute("sandbox", "");
  const preview = page.frameLocator('iframe[title="Meet the Client email preview"]');
  await expect(preview.getByRole("img", { name: "Alamo Health Management", exact: true })).toBeVisible();
  await expect.poll(() => preview.getByRole("img", { name: "Alamo Health Management", exact: true }).evaluate((node: HTMLImageElement) => node.complete && node.naturalWidth > 0)).toBe(true);
  await expect(preview.locator("body")).not.toContainText("Pipeline");
  await expect(preview.locator("body")).not.toContainText("one-time code");
  await expect(preview.locator("body")).not.toContainText("secure packet");
  await expect(preview.locator("body")).toContainText("Client data sheet.pdf");
  await expect(preview.locator("body")).toContainText("Refer to the medication list in the admission packet if attached; otherwise confirm the current list with the referring team.");
  await expect(preview.locator("body")).not.toContainText("Synthetic recorded medication");
  await expect(preview.locator("body")).toContainText("10/01/2026");
  await expect(preview.locator("body")).toContainText('Synthetic facility <img src=x onerror="alert(1)">');
  await expect(preview.locator("body")).toContainText("Received; signatures still need review.");
  await expect(preview.locator("img")).toHaveCount(1);
  await expect(preview.locator("script, [onerror]")).toHaveCount(0);
  expect(await composer.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  expect(await checkA11y(page, 'dialog[aria-label="Meet the Client email"]')).toEqual([]);
  await page.screenshot({ path: info.outputPath(`guided-email-${width}.png`), animations: "disabled" });
  await page.keyboard.press("Escape");
  await expect(composer).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Demo review complete", exact: true })).toHaveCount(0);
  await reviewHandoff(page).getByRole("button", { name: "Preview email", exact: true }).click();
  await composer.getByRole("button", { name: "Finish demo review", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Demo review complete", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Close workspace", exact: true })).toBeFocused();
  expect(writes).toBe(0);
});

for (const width of [1440, 1280, 834, 390, 320]) test(`handoff draft survives reload and returns to the chart at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 900 });
  const { referral } = await referralWithAssessment(page);
  await page.goto(`/?view=referrals&screen=packet&referralId=${referral.id}&workspaceView=email`);
  await openRecipients(page);
  await addRecipient(page);
  await page.getByRole("checkbox", { name: /I verified/ }).check();
  await page.reload();
  await openRecipients(page);
  await expect(page.getByRole("list", { name: "To recipients", exact: true })).toContainText("care@example.invalid");
  await expect(page.getByRole("checkbox", { name: /I verified/ })).not.toBeChecked();
  await page.keyboard.press("Escape");
  const stages = page.getByRole("navigation", { name: "Workspace stages" });
  if (width < 640) await stages.getByRole("combobox", { name: "Workspace view" }).selectOption({ label: "Chart" });
  else await stages.getByRole("button", { name: /Chart/ }).click();
  await expect(page).toHaveURL(/workspaceStage=chart/);
  await expect(page.getByRole("article", { name: "Referral chart", exact: true })).toBeVisible();
  const response = await page.request.get(`/api/referrals/${referral.id}/admission-summary`);
  expect(response.headers()["cache-control"]).toContain("no-store");
  const payload = await response.json();
  const { user } = await (await page.request.get("/api/auth/me")).json();
  expect(payload.email.preview).toEqual(renderMeetClientEmail({ ...payload.report.meetClient, medications: [] }, user.name, "Preview — assigned when sent", payload.email.admission_packet.files.map((file: { name: string }) => file.name), undefined, { demo: payload.email.example_only }));
  const dataSheet = await page.request.get(`/api/referrals/${referral.id}/admission-summary?download=chart`);
  expect(dataSheet.status()).toBe(200);
  expect(dataSheet.headers()["content-type"]).toBe("application/pdf");
  expect(await readPdfText(await dataSheet.body())).toContain("Received; signatures still need review.");
});

test("unfinished planned date and file choices resume after closing the workspace", async ({ page }) => {
  const { referral } = await referralWithAssessment(page);
  const url = `/?view=referrals&screen=packet&referralId=${referral.id}&workspaceView=email`;
  await page.goto(`/?view=referrals&screen=packet&referralId=${referral.id}&workspaceView=files`);
  await page.getByLabel("Choose referral documents", { exact: true }).setInputFiles({ name: "Optional referral note.txt", mimeType: "text/plain", buffer: Buffer.from("Synthetic optional note") });
  await confirmReferralFileLabels(page, { "Optional referral note.txt": "referral_packet" });
  await expect.poll(async () => (await (await page.request.get(`/api/referrals/${referral.id}/admission-summary`)).json()).email.admission_packet.files.length).toBe(2);
  await page.route(`**/api/referrals/${referral.id}/admission-summary`, async route => {
    const response = await route.fetch();
    const payload = await response.json();
    payload.email.admission_packet.files = payload.email.admission_packet.files.map((file: { ready: boolean }) => ({ ...file, ready: true }));
    await route.fulfill({ response, json: payload });
  });
  await page.goto(url);
  const review = await openRecipients(page);
  await review.getByLabel("Planned admit date", { exact: true }).fill("2026-10-25");
  await review.getByRole("checkbox", { name: "Include Optional referral note.txt" }).check();
  await addRecipient(page);
  await review.getByRole("checkbox", { name: /I verified/ }).check();
  const endpoint = `/api/referrals/${referral.id}/handoff-recipients`;
  await expect.poll(async () => (await (await page.request.get(endpoint)).json()).draft?.review?.plannedDate?.value).toBe("2026-10-25");
  await expect.poll(async () => (await (await page.request.get(endpoint)).json()).draft?.review?.selectedFiles?.ids?.length).toBe(2);
  await page.goto("/");
  await page.goto(url);
  const resumed = await openAdmitDate(page);
  await expect(resumed.getByLabel("Planned admit date", { exact: true })).toHaveValue("2026-10-25");
  await expect(resumed.getByRole("checkbox", { name: "Include Optional referral note.txt" })).toBeChecked();
  await expect(resumed.getByRole("checkbox", { name: /I verified/ })).not.toBeChecked();
  await page.goto(`/?view=referrals&screen=packet&referralId=${referral.id}&workspaceView=files`);
  await page.getByLabel("Choose referral documents", { exact: true }).setInputFiles({ name: "scan-followup.txt", mimeType: "text/plain", buffer: Buffer.from("Synthetic TB result") });
  await confirmReferralFileLabels(page, { "scan-followup.txt": "tb_test" });
  await expect.poll(async () => (await (await page.request.get(`/api/referrals/${referral.id}/admission-summary`)).json()).email.admission_packet.files.length).toBe(3);
  await page.goto(url);
  const refreshed = await openAdmitDate(page);
  await expect(refreshed.getByRole("checkbox", { name: "Include Optional referral note.txt" })).toBeChecked();
  await expect(refreshed.getByRole("checkbox", { name: "Include scan-followup.txt" })).toBeChecked();
  await expect(refreshed.getByLabel("Planned admit date", { exact: true })).toHaveValue("2026-10-25");
});

for (const width of [1440, 834, 390]) test(`unsigned and undecided records retain one next action at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 900 });
  const { referral, assessment } = await referralWithAssessment(page, false);
  const url = `/?view=referrals&screen=packet&referralId=${referral.id}&workspaceView=email`;
  await page.goto(url);
  const readiness = page.getByRole("region", { name: "Handoff readiness", exact: true });
  await expect(readiness.locator('button[class*="sendButton"]')).toHaveCount(1);
  await expect(readiness.getByRole("button", { name: "Open decision", exact: true })).toBeVisible();
  await expect(readiness.getByRole("button", { name: "Review & sign assessment", exact: true })).toBeInViewport();
  await expect(page.getByRole("button", { name: "Preview email", exact: true })).toHaveCount(0);
  await readiness.getByRole("button", { name: "Review & sign assessment", exact: true }).click();
  await expect(page).toHaveURL(/assessmentMode=review/);
  const current = (await (await page.request.get(`/api/assessments/${assessment.assessment_id}`)).json()).assessment;
  expect(current.signed_at).toBeNull();
  expect((await page.request.post(`/api/assessments/${assessment.assessment_id}/sign`, { data: { if_match: current.version, client_mutation_id: randomUUID() } })).status()).toBe(200);
  await page.goto(url);
  await expect(readiness.getByRole("button")).toHaveCount(1);
  await expect(readiness.getByRole("button", { name: "Open decision", exact: true })).toBeInViewport();
  await readiness.getByRole("button", { name: "Open decision", exact: true }).click();
  await expect(page.getByRole("region", { name: "Admission decision", exact: true })).toBeVisible();
});

test("recipient changes clear authorization and preview edits persist without changing recipients", async ({ page }) => {
  const { referral } = await referralWithAssessment(page);
  await page.goto(`/?view=referrals&screen=packet&referralId=${referral.id}&workspaceView=email`);
  await openRecipients(page); await addRecipient(page);
  const verified = page.getByRole("checkbox", { name: /I verified/ });
  await verified.check(); await addRecipient(page, "other@example.invalid");
  await expect(verified).not.toBeChecked();
  await expect(page.getByRole("button", { name: "Preview email", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "Remove other@example.invalid from To", exact: true }).click();
  const composer = await confirmRecipients(page);
  await composer.getByRole("button", { name: "Edit message", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "Edit Meet the Client", exact: true });
  await editor.getByRole("textbox", { name: "Subject", exact: true }).fill("Demo arrival coordination");
  await editor.getByRole("textbox", { name: "Edit Meet the client", exact: true }).fill("Hello team,\nPlease prepare a quiet welcome. Synthetic example only.");
  await editor.getByRole("button", { name: "Done", exact: true }).click();
  await expect(page.frameLocator('iframe[title="Meet the Client email preview"]').locator("body")).toContainText("Please prepare a quiet welcome.");
  await composer.getByRole("button", { name: "Back", exact: true }).click();
  await expect(verified).toBeChecked();
  await expect(page.getByRole("list", { name: "To recipients", exact: true })).toContainText("care@example.invalid");
  await page.keyboard.press("Escape"); await page.reload();
  await openRecipients(page); await expect(verified).not.toBeChecked();
  const reopened = await confirmRecipients(page);
  await expect(reopened.getByRole("textbox", { name: "Subject", exact: true })).toHaveValue("Demo arrival coordination");
  await expect(page.frameLocator('iframe[title="Meet the Client email preview"]').locator("body")).toContainText("Please prepare a quiet welcome.");
});

for (const width of [1440, 390]) test(`handoff uploads keep selections and recover a partial batch at ${width}px`, async ({ page }, info) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width, height: 900 });
  const { referral } = await referralWithAssessment(page);
  const url = `/?view=referrals&screen=packet&referralId=${referral.id}&workspaceView=email`;
  let sendRequests = 0;
  page.on("request", request => {
    if (request.method() === "POST" && /\/(?:meet-client-email|communications\/[^/]+\/send)(?:\?|$)/.test(request.url())) sendRequests++;
  });
  await page.goto(url);
  const review = await openFiles(page);
  const uploader = review.getByRole("region", { name: "Add handoff files", exact: true });
  await expect(uploader.getByRole("button", { name: "Add files", exact: true })).toBeVisible();
  const picker = page.waitForEvent("filechooser");
  await uploader.getByRole("button", { name: "Add files", exact: true }).focus();
  await uploader.getByRole("button", { name: "Add files", exact: true }).press("Enter");
  await (await picker).setFiles([
    { name: "Optional care note.txt", mimeType: "text/plain", buffer: Buffer.from("Synthetic optional note") },
    { name: "TB test.txt", mimeType: "text/plain", buffer: Buffer.from("Synthetic TB result") },
  ]);
  await confirmReferralFileLabels(page, { "Optional care note.txt": "assessment", "TB test.txt": "tb_test" });
  const note = review.getByRole("checkbox", { name: "Include Optional care note.txt", exact: true });
  const tb = review.getByRole("checkbox", { name: "Include TB test.txt", exact: true });
  await expect(note).toBeChecked();
  await expect(tb).toBeChecked();
  await expect(tb).toBeEnabled();
  await tb.uncheck();

  let failPhysician = true;
  await page.route("**/api/uploads/local", async route => {
    if (failPhysician && route.request().postDataBuffer()?.includes(Buffer.from("Physician report.docx"))) {
      await route.fulfill({ status: 503, json: { error: "Synthetic interrupted physician upload. Retry upload." } });
    } else await route.continue();
  });
  await uploader.getByLabel("Choose referral documents", { exact: true }).setInputFiles([
    { name: "Additional notes.txt", mimeType: "text/plain", buffer: Buffer.from("Synthetic additional note") },
    { name: "scanner-087.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", buffer: Buffer.from("Synthetic physician report") },
  ]);
  const labelDialog = page.getByRole("dialog", { name: "Label your files", exact: true });
  const documentType = labelDialog.getByRole("combobox", { name: "Document type for scanner-087.docx", exact: true });
  await expect(documentType).toHaveValue("");
  await expect(documentType).toHaveAttribute("required", "");
  await labelDialog.getByRole("combobox", { name: "Document type for Additional notes.txt", exact: true }).selectOption("other");
  const title = labelDialog.getByRole("textbox", { name: "Title for scanner-087.docx", exact: true });
  await title.fill("Physician report");
  await expect(labelDialog.getByRole("button", { name: "Add files", exact: true })).toBeDisabled();
  await documentType.selectOption("provider_form");
  await title.fill("Invalid/title");
  await expect(title).toHaveAttribute("aria-invalid", "true");
  await expect(labelDialog.getByRole("button", { name: "Add files", exact: true })).toBeDisabled();
  await title.fill("Physician report");
  await expect.poll(() => title.evaluate(element => {
    const field = element.getBoundingClientRect();
    const row = element.closest("label")!.parentElement!.parentElement!.parentElement!.getBoundingClientRect();
    return field.top >= row.top && field.bottom <= row.bottom;
  })).toBe(true);
  expect(await checkA11y(page, 'dialog[open]')).toEqual([]);
  expect(await labelDialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath(`handoff-titles-${width}.png`) });
  await confirmReferralFileLabels(page, { "Additional notes.txt": "other", "scanner-087.docx": "provider_form" });
  await expect(uploader.getByRole("button", { name: "Retry upload", exact: true })).toBeVisible();
  await expect(review.getByRole("checkbox", { name: "Include Additional notes.txt", exact: true })).toBeChecked();
  await expect(note).toBeChecked();
  await expect(tb).not.toBeChecked();
  await expect(review.getByRole("button", { name: "Preview email", exact: true })).toBeDisabled();
  await expect(uploader.getByRole("list", { name: "Queued referral files" })).toContainText("Physician report.docx");
  failPhysician = false;
  await uploader.getByRole("button", { name: "Retry upload", exact: true }).click();
  const physician = review.getByRole("checkbox", { name: "Include Physician report.docx", exact: true });
  await expect(physician).toBeChecked();
  await expect(physician).toBeEnabled();
  await expect(uploader.getByRole("list", { name: "Queued referral files" })).toHaveCount(0);
  await expect(page).toHaveURL(url);
  await expect(note).toBeChecked();
  await expect(tb).not.toBeChecked();
  const inventory = (await (await page.request.get(`/api/files?referral_id=${referral.id}`)).json()).files;
  expect(inventory.map((file: { name: string }) => file.name).sort()).toEqual(["Additional notes.txt", "Optional care note.txt", "Physician report.docx", "TB test.txt"]);
  const savedPhysician = inventory.find((file: { name: string }) => file.name === "Physician report.docx");
  expect(savedPhysician.category).toBe("Provider form");
  expect((await (await page.request.get(`/api/files/${savedPhysician.id}`)).json()).file.original_file_name).toBe("scanner-087.docx");
  expect(await (await page.request.get(savedPhysician.downloadUrl)).text()).toBe("Synthetic physician report");
  const draftEndpoint = `/api/referrals/${referral.id}/handoff-recipients`;
  await expect.poll(async () => (await (await page.request.get(draftEndpoint)).json()).draft?.review?.selectedFiles?.ids).toContain(savedPhysician.id);
  await page.reload();
  await openFiles(page);
  await expect(physician).toBeChecked();
  await expect(note).toBeChecked();
  await expect(tb).not.toBeChecked();
  // The real local documents still await scanning. Adding them must not bypass it.
  await expect(review).toContainText("A selected file needs a safety review");
  expect(sendRequests).toBe(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expect(await checkA11y(page, '[aria-label="Add handoff files"]')).toEqual([]);
  await uploader.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath(`handoff-files-${width}.png`) });
});

for (const width of [1440, 834, 390]) test(`titled Other upload persists into the final handoff email preview without sending at ${width}px`, async ({ page }, info) => {
  await page.setViewportSize({ width, height: 900 });
  const { referral } = await referralWithAssessment(page);
  const originalName = "scanner-other-001.txt";
  const title = "Additional admission information";
  const savedName = `${title}.txt`;
  const content = "Synthetic attachment for an isolated preview-only check. No client information.";
  let sendRequests = 0;
  await page.route(/\/(?:meet-client-email|communications\/[^/]+\/send)(?:\?|$)/, async route => {
    if (route.request().method() === "POST") {
      sendRequests++;
      return route.abort("blockedbyclient");
    }
    await route.continue();
  });
  await page.goto(`/?view=referrals&screen=packet&referralId=${referral.id}&workspaceView=email`);
  const review = await openFiles(page);
  const uploader = review.getByRole("region", { name: "Add handoff files", exact: true });
  const attachments = review.getByRole("region", { name: "Referral packet attachments", exact: true });
  await expect(uploader.getByRole("button", { name: "Add files", exact: true })).toBeInViewport();
  expect(await attachments.evaluate(element => Boolean(element.closest("details")))).toBe(false);
  expect((await attachments.boundingBox())!.y).toBeLessThan((await review.getByRole("button", { name: "Edit message", exact: true }).boundingBox())!.y);
  const picker = page.waitForEvent("filechooser");
  await uploader.getByRole("button", { name: "Add files", exact: true }).click();
  await (await picker).setFiles({ name: originalName, mimeType: "text/plain", buffer: Buffer.from(content) });
  const labels = page.getByRole("dialog", { name: "Label your files", exact: true });
  await labels.getByRole("combobox", { name: `Document type for ${originalName}`, exact: true }).selectOption({ label: "Other document" });
  await labels.getByRole("textbox", { name: `Title for ${originalName}`, exact: true }).fill(title);
  await labels.getByRole("button", { name: "Add files", exact: true }).click();
  await expect(labels).toBeHidden();
  const selected = review.getByRole("checkbox", { name: `Include ${savedName}`, exact: true });
  await expect(selected).toBeChecked();
  await expect(uploader.getByRole("list", { name: "Queued referral files" })).toHaveCount(0);
  const files = (await (await page.request.get(`/api/files?referral_id=${referral.id}`)).json()).files;
  expect(files).toHaveLength(1);
  const saved = files[0];
  expect(saved).toMatchObject({ name: savedName, category: "Other" });
  expect((await (await page.request.get(`/api/files/${saved.id}`)).json()).file.original_file_name).toBe(originalName);
  expect(await (await page.request.get(saved.downloadUrl)).text()).toBe(content);
  const fileLabel = selected.locator("..");
  expect((await fileLabel.boundingBox())!.height).toBeGreaterThanOrEqual(48);
  await fileLabel.getByText(savedName, { exact: true }).click();
  await expect(selected).not.toBeChecked();
  await selected.check();
  await expect.poll(async () => (await (await page.request.get(`/api/referrals/${referral.id}/handoff-recipients`)).json()).draft?.review?.selectedFiles?.ids).toContain(saved.id);

  // The local upload adapter has no PostgreSQL asset metadata. Verify the real
  // stored name, category and bytes above, then supply only this file's readiness
  // for the isolated UI preview. This does not test production delivery readiness.
  await page.route(`**/api/referrals/${referral.id}/admission-summary`, async route => {
    const response = await route.fetch(); const payload = await response.json();
    const attachment = payload.email.admission_packet.files.find((file: { document_id: string }) => file.document_id === saved.id);
    expect(attachment).toMatchObject({ name: savedName, category: "Other" });
    attachment.ready = true;
    await route.fulfill({ response, json: payload });
  });
  await page.reload();
  await openFiles(page);
  await expect(selected).toBeChecked();
  await review.getByRole("button", { name: "Edit message", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "Edit Meet the Client", exact: true });
  await editor.getByRole("button", { name: "Preview email", exact: true }).click();
  const editorFiles = editor.getByRole("region", { name: "Selected attachments", exact: true });
  await expect(editorFiles.getByRole("listitem").filter({ hasText: savedName })).toBeVisible();
  await expect(editorFiles.locator("summary")).toHaveCount(0);
  expect(await editor.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await editor.screenshot({ path: info.outputPath(`other-attachments-preview-${width}.png`) });
  await editor.getByRole("button", { name: "Done", exact: true }).click();
  await expect(editor).toBeHidden();
  await attachments.scrollIntoViewIfNeeded();
  expect(await checkA11y(page, '[aria-label="Review client handoff"]')).toEqual([]);
  await page.screenshot({ path: info.outputPath(`handoff-attachments-${width}.png`) });
  await addRecipient(page, "preview-only@example.invalid");
  const preview = await confirmRecipients(page);
  const body = page.frameLocator('iframe[title="Meet the Client email preview"]').locator("body");
  await expect(body).toContainText(savedName);
  await expect(body).toContainText("Client data sheet.pdf");
  await expect(body).not.toContainText(originalName);
  await expect(body).toContainText("Not production yet — no email will be sent.");
  const attachmentName = body.getByText(savedName, { exact: true });
  await attachmentName.scrollIntoViewIfNeeded();
  await expect(attachmentName).toBeVisible();
  expect(sendRequests).toBe(0);
  await preview.screenshot({ path: info.outputPath("titled-other-final-preview.png"), animations: "disabled" });
});

test("another handoff keeps its review open and recovers a failed file-list refresh", async ({ page }) => {
  const { referral } = await referralWithAssessment(page);
  let rejectSummary = false;
  await page.route(`**/api/referrals/${referral.id}/admission-summary`, async route => {
    if (rejectSummary) return route.fulfill({ status: 503, json: { error: "Synthetic attachment list interruption" } });
    const response = await route.fetch();
    const payload = await response.json();
    payload.email = { ...payload.email, example_only: false, can_send: true, sent_at: "2026-12-01T12:00:00Z" };
    await route.fulfill({ response, json: payload });
  });
  await page.goto(`/?view=referrals&screen=packet&referralId=${referral.id}&workspaceView=email`);
  await page.getByRole("button", { name: "Send another handoff", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Review another handoff" }).click();
  const review = page.getByRole("dialog", { name: "Review handoff", exact: true });
  const uploader = review.getByRole("region", { name: "Add handoff files", exact: true });
  const file = { name: "Physician follow-up.txt", mimeType: "text/plain", buffer: Buffer.from("Synthetic physician follow-up") };
  await uploader.getByLabel("Choose referral documents", { exact: true }).setInputFiles(file);
  await expect(page.getByRole("dialog", { name: "Label your files" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Label your files" })).toHaveCount(0);
  await expect(review).toBeVisible();
  rejectSummary = true;
  await uploader.getByLabel("Choose referral documents", { exact: true }).setInputFiles(file);
  await confirmReferralFileLabels(page, { "Physician follow-up.txt": "provider_form" });
  await expect(review.getByRole("button", { name: "Refresh files", exact: true })).toBeVisible();
  await expect(review.getByRole("button", { name: "Preview email", exact: true })).toBeDisabled();
  expect((await (await page.request.get(`/api/files?referral_id=${referral.id}`)).json()).files).toHaveLength(1);
  rejectSummary = false;
  await review.getByRole("button", { name: "Refresh files", exact: true }).click();
  await expect(review.getByRole("checkbox", { name: "Include Physician follow-up.txt", exact: true })).toBeChecked();
  await expect(review.getByRole("button", { name: "Refresh files", exact: true })).toHaveCount(0);
  await expect(review).toBeVisible();
});

test("packet changes and assessment corrections return to their existing workspace views", async ({ page }) => {
  test.setTimeout(60_000);
  const { referral } = await referralWithAssessment(page);
  const url = `/?view=referrals&screen=packet&referralId=${referral.id}&workspaceView=email`;
  await page.goto(url); const files = await openFiles(page);
  await expect(files.getByRole("link", { name: "Open Client data sheet.pdf", exact: true })).toBeVisible();
  await expect(files.getByRole("button", { name: "Add files", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Workspace files", exact: true }).click();
  await expect(page).toHaveURL(/workspaceView=files/); await expect(files).toHaveCount(0);
  await page.goto(url); const summary = await openSummary(page);
  await summary.getByRole("button", { name: "Correct the assessment", exact: true }).click();
  await expect(page).toHaveURL(/assessmentMode=review/); await expect(summary).toHaveCount(0);
});

test("a recorded send remains read-only and distinct from a demo review after reopening", async ({ page }) => {
  const { referral } = await referralWithAssessment(page);
  await page.route(`**/api/referrals/${referral.id}/admission-summary`, async route => {
    const response = await route.fetch(); const payload = await response.json();
    payload.email = { ...payload.email, example_only: false, sent_at: "2026-09-19T12:00:00.000Z" };
    await route.fulfill({ response, json: payload });
  });
  await page.goto(`/?view=referrals&screen=packet&referralId=${referral.id}&workspaceView=email`);
  await expect(page.getByRole("status", { name: "Email delivery status", exact: true })).toHaveText("Sent");
  await page.reload(); await expect(page.getByRole("heading", { name: "Handoff sent", exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Email history", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Send email & packet", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Edit message", exact: true })).toHaveCount(0);
  await expect(page.getByRole("dialog", { name: "Meet the Client email", exact: true })).toHaveCount(0);
});

test("closing Placement saves a changed planned date after a handoff", async ({ page }) => {
  const { referral } = await referralWithAssessment(page);
  await page.route(`**/api/referrals/${referral.id}/workflow`, async route => {
    const response = await route.fetch();
    const payload = await response.json();
    payload.context.packetSentAt = "2026-10-18T12:00:00.000Z";
    await route.fulfill({ response, json: payload });
  });
  await page.route(`**/api/referrals/${referral.id}/admission-summary`, async route => {
    const response = await route.fetch();
    const payload = await response.json();
    payload.email = { ...payload.email, example_only: false, sent_at: "2026-10-18T12:00:00.000Z" };
    await route.fulfill({ response, json: payload });
  });
  await page.goto(`/?view=referrals&screen=packet&referralId=${referral.id}&workspaceView=email`);
  const placement = page.getByRole("region", { name: "Handoff follow-through" });
  await placement.getByLabel("Planned admission date", { exact: true }).fill("2026-10-19");
  await placement.getByRole("button", { name: "Close workspace", exact: true }).click();
  await expect(page.getByTestId("packet-workspace")).toHaveCount(0);
  const saved = (await (await page.request.get(`/api/referrals/${referral.id}`)).json()).referral;
  expect(saved.plannedAdmissionDate).toBe("2026-10-19");
});

for (const width of [1440, 390]) test(`recipient check remains readable with a full list at ${width}px`, async ({ page }, info) => {
  await page.setViewportSize({ width, height: 850 });
  const { referral } = await referralWithAssessment(page);
  const to = Array.from({ length: 18 }, (_, index) => ({ name: `Example staff ${index + 1}`, email: `staff${index + 1}@example.invalid` }));
  await page.route("**/api/community-recipient-lists", route => route.fulfill({ json: { lists: [{ community: "San Pablo", to, cc: [], version: 1, sourceDates: [], updatedAt: null }] } }));
  await page.goto(`/?view=referrals&screen=packet&referralId=${referral.id}&workspaceView=email`);
  const dialog = await openRecipients(page);
  await expect(dialog.getByRole("list", { name: "To recipients", exact: true }).locator("li")).toHaveCount(18);
  await expect(dialog.getByRole("button", { name: "Preview email", exact: true })).toBeInViewport();
  await expect(dialog.getByRole("button", { name: "Close handoff review", exact: true })).toHaveCount(0);
  expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  expect(await checkA11y(page, '[aria-label="Review client handoff"]')).toEqual([]);
  await page.screenshot({ path: info.outputPath(`guided-recipients-${width}.png`), animations: "disabled" });
});
for (const width of [1440, 390]) test(`review shows the record and opens an unresolved section at ${width}px`, async ({ page }, info) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width, height: 900 });
  const { referral, assessment } = await referralWithAssessment(page, false);
  await recordOperationalAcceptance(page.request, (await (await page.request.get(`/api/referrals/${referral.id}`)).json()).referral);
  await page.goto(`/?view=referrals&screen=packet&referralId=${referral.id}&workspaceView=email`);
  const review = page.getByRole("region", { name: "Assessment chart review", exact: true });
  await expect(review.getByRole("heading", { name: "Confirm chart", exact: true })).toBeVisible();
  await expect(review).toContainText("Recorded answers");
  await expect(page.getByRole("button", { name: "Confirm chart", exact: true })).toBeInViewport();
  await expect(review).toContainText("They do not prevent confirmation");
  await review.locator("details > summary").filter({ hasText: "Answers by section" }).click();
  const gaps = review.getByRole("list", { name: /^Answers by section/ });
  await page.screenshot({ path: info.outputPath(`review-gaps-${width}.png`), animations: "disabled" });
  await gaps.getByRole("button").first().click();
  await expect(page).not.toHaveURL(/assessmentMode=review/);
  const saved = (await (await page.request.get(`/api/assessments/${assessment.assessment_id}`)).json()).assessment;
  expect(saved.signed_at).toBeNull();
  expect(saved.medications_at_intake).toEqual(["Synthetic recorded medication"]);
});

for (const width of [390, 834]) test(`packet check selects admission files and excludes referral files at ${width}px`, async ({ page }, info) => {
  await page.setViewportSize({ width, height: 900 });
  const { referral } = await referralWithAssessment(page);
  // Generic scanner filenames must not prevent category-based defaults.
  const otherDefaults = { "scan-01.txt": "signed_admission_agreement", "scan-02.txt": "tb_test", "scan-03.txt": "conservatorship_document" } as const;
  const licNames = ["LIC 601.txt", "LIC 602.txt", "scan-04.txt"];
  const uploaded = ["Admission note.txt", "Assessment notes.txt", "Discharge Medication list.txt", "MAR.txt", "Provider form.txt", "Face sheet.txt", ...licNames, ...Object.keys(otherDefaults)];
  await page.goto(`/?view=referrals&screen=packet&referralId=${referral.id}&workspaceView=files`);
  await page.getByLabel("Choose referral documents", { exact: true }).setInputFiles(uploaded.map(name => ({ name, mimeType: "text/plain", buffer: Buffer.from(`Synthetic ${name}`) })));
  await confirmReferralFileLabels(page, { "Admission note.txt": "referral_packet", "Assessment notes.txt": "assessment", "Discharge Medication list.txt": "medication_list", "MAR.txt": "other", "Provider form.txt": "provider_form", "Face sheet.txt": "face_sheet", "LIC 601.txt": "lic_601_603", "LIC 602.txt": "lic_602", "scan-04.txt": "lic_601_603", ...otherDefaults });
  await expect.poll(async () => (await (await page.request.get(`/api/referrals/${referral.id}/admission-summary`)).json()).email.admission_packet.files.filter((file: { generated: boolean }) => !file.generated).map((file: { name: string }) => file.name).sort()).toEqual([...uploaded].sort());
  await expect(page.getByTestId("workspace-save-status")).toHaveAttribute("title", "Files uploaded");
  const packet = (await (await page.request.get(`/api/referrals/${referral.id}/admission-summary`)).json()).email.admission_packet;
  expect(packet.default_selected_ids).toContain(packet.files.find((file: { generated: boolean }) => file.generated).document_id);
  expect(packet.files.filter((file: { document_id: string }) => packet.default_selected_ids.includes(file.document_id)).map((file: { name: string }) => file.name).sort())
    .toEqual(["Client data sheet.pdf", "Discharge Medication list.txt", ...licNames, ...Object.keys(otherDefaults)].sort());
  // Local uploads await malware scanning; mark only the browser fixture's
  // presentation ready so the packet review can continue without sending mail.
  await page.route(`**/api/referrals/${referral.id}/admission-summary`, async route => {
    const response = await route.fetch(); const payload = await response.json();
    payload.email.admission_packet.files = payload.email.admission_packet.files.map((file: { ready: boolean }) => ({ ...file, ready: true }));
    await route.fulfill({ response, json: payload });
  });
  await page.goto(`/?view=referrals&screen=packet&referralId=${referral.id}&workspaceView=email`);
  const dialog = await openFiles(page);
  await expect(page.getByRole("region", { name: "Restored edits", exact: true })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Remote changes", exact: true })).toHaveCount(0);
  for (const name of uploaded) await expect(dialog.getByRole("link", { name: `Open ${name}`, exact: true })).toBeVisible();
  await expect(dialog.getByRole("link")).toHaveCount(uploaded.length + 1);
  await expect(dialog.getByRole("checkbox", { name: "Include Client data sheet.pdf" })).toBeChecked();
  await expect(dialog.getByRole("checkbox", { name: "Include Admission note.txt" })).not.toBeChecked();
  await expect(dialog.getByRole("checkbox", { name: "Include Assessment notes.txt" })).not.toBeChecked();
  await expect(dialog.getByRole("checkbox", { name: "Include Discharge Medication list.txt" })).toBeChecked();
  for (const name of Object.keys(otherDefaults)) await expect(dialog.getByRole("checkbox", { name: `Include ${name}` })).toBeChecked();
  await expect(dialog.getByRole("checkbox", { name: "Include MAR.txt" })).not.toBeChecked();
  await expect(dialog.getByRole("checkbox", { name: "Include Provider form.txt" })).not.toBeChecked();
  await expect(dialog.getByRole("checkbox", { name: "Include Face sheet.txt" })).not.toBeChecked();
  const licForms = dialog.getByRole("checkbox", { name: "Include LIC 601, LIC 602, LIC 603 files" });
  await expect(licForms).toBeChecked();
  for (const name of licNames) await expect(dialog.getByRole("checkbox", { name: `Include ${name}` })).toHaveCount(0);
  if (width === 834) {
    await dialog.getByRole("checkbox", { name: "Include Admission note.txt" }).check();
    await dialog.getByRole("checkbox", { name: "Include Discharge Medication list.txt" }).uncheck();
    await licForms.uncheck();
  }
  await expect(page.locator("iframe")).toHaveCount(0);
  expect(await checkA11y(page, '[aria-label="Review client handoff"]')).toEqual([]);
  expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath(`guided-packet-${width}.png`), animations: "disabled" });
  await addRecipient(page); await confirmRecipients(page);
  const body = page.frameLocator('iframe[title="Meet the Client email preview"]').locator("body");
  await expect(body).toContainText("Client data sheet.pdf");
  for (const name of Object.keys(otherDefaults)) await expect(body).toContainText(name);
  await expect(body).toContainText(width === 834 ? "Admission note.txt" : "Discharge Medication list.txt");
  await expect(body).not.toContainText("Assessment notes.txt");
  await expect(body).not.toContainText("MAR.txt");
  await expect(body).not.toContainText("Provider form.txt");
  await expect(body).not.toContainText("Face sheet.txt");
  for (const name of licNames) {
    if (width === 834) await expect(body).not.toContainText(name);
    else await expect(body).toContainText(name);
  }
  await expect(body).not.toContainText(width === 834 ? "Discharge Medication list.txt" : "Admission note.txt");
  await expect(body).not.toContainText("one-time code");
  await expect(body).not.toContainText("secure packet");
  await expect(body).toContainText("Not production yet — no email will be sent.");
});

for (const width of [834, 390]) test(`saved Outlook draft retains its frozen audience and recovery at ${width}px`, async ({ page }, info) => {
  await page.setViewportSize({ width, height: 900 });
  const { referral } = await referralWithAssessment(page);
  const draft = { packet_id: randomUUID(), status: "draft", mailbox: "assessor@example.invalid", web_link: "https://outlook.office.com/mail/drafts/fixture",
    prepared_at: "2026-09-21T00:00:00Z", assessment_version: 2, file_count: 1, to_recipients: ["reviewed@example.invalid"], cc_recipients: [] };
  await page.route(`**/api/referrals/${referral.id}/admission-summary`, async route => {
    const response = await route.fetch(); const payload = await response.json();
    payload.email = { ...payload.email, example_only: false, can_send: true, outlook_draft: draft };
    await route.fulfill({ response, json: payload });
  });
  await page.route(`**/api/referrals/${referral.id}/outlook-draft`, route => route.fulfill({ json: { occupied: false, outlook_client_id: "00000000-0000-4000-8000-000000000001", draft } }));
  let sent = 0;
  page.on("request", request => { if (request.method() === "POST" && request.url().includes("meet-client-email")) sent++; });
  await page.goto(`/?view=referrals&screen=packet&referralId=${referral.id}&workspaceView=email`);
  await page.getByRole("button", { name: "Continue with Outlook draft", exact: true }).click();
  const composer = page.getByRole("dialog", { name: "Meet the Client email", exact: true });
  await expect(composer).toBeVisible();
  await expect(page.getByRole("dialog", { name: "Plan arrival date", exact: true })).toHaveCount(0);
  await expect(composer.getByRole("button", { name: "Use Outlook Drafts instead", exact: true })).toHaveCount(0);
  const outlook = composer.getByRole("region", { name: "Outlook handoff" });
  await expect(outlook.getByRole("heading", { name: "Your Outlook draft" })).toBeVisible();
  await expect(composer.getByRole("region", { name: "Prepared handoff details" })).toContainText("reviewed@example.invalid");
  await expect(composer.getByRole("button", { name: "Save to Outlook Drafts", exact: true })).toHaveCount(0);
  await expect(outlook.getByRole("link", { name: "Reopen draft" })).toHaveAttribute("href", "https://outlook.office.com/mail/drafts/fixture");
  await outlook.getByRole("button", { name: "Remove draft", exact: true }).click();
  const confirmation = page.getByRole("alertdialog", { name: "Remove this Outlook draft?" });
  await expect(confirmation).toBeVisible();
  const bounds = (await confirmation.boundingBox())!;
  expect(Math.abs(bounds.x + bounds.width / 2 - width / 2)).toBeLessThan(3);
  await page.screenshot({ path: info.outputPath(`outlook-existing-draft-${width}.png`), animations: "disabled" });
  await confirmation.getByRole("button", { name: "Cancel", exact: true }).click(); expect(sent).toBe(0);
  await page.reload();
  await page.getByRole("button", { name: "Continue with Outlook draft", exact: true }).click();
  await expect(page.getByRole("region", { name: "Prepared handoff details" })).toContainText("reviewed@example.invalid");
  expect(sent).toBe(0);
});

test("chart load failure leaves the finish tab and its next action reachable", async ({ page }) => {
  const { referral } = await referralWithAssessment(page, false);
  await page.route(`**/api/referrals/${referral.id}/assessments*`, route => route.fulfill({ status: 503, json: { error: "Synthetic unavailable chart" } }));
  const failure = page.waitForResponse(response => response.url().endsWith(`/api/referrals/${referral.id}/assessments`) && response.status() === 503);
  await page.goto(`/?view=referrals&screen=packet&referralId=${referral.id}&workspaceStage=chart`); await failure;
  await page.getByRole("navigation", { name: "Workspace stages" }).getByRole("button", { name: /Handoff/ }).click();
  await expect(page.getByRole("heading", { name: "Sign the assessment", exact: true })).toBeVisible();
});

test("workspace recovery blocks entry and refreshing requires checks without losing recipients", async ({ page }) => {
  const { referral } = await referralWithAssessment(page);
  await page.route(`**/api/referrals/${referral.id}/admission-summary`, async route => {
    const response = await route.fetch(); const payload = await response.json();
    payload.email = { ...payload.email, example_only: false, can_send: true };
    await route.fulfill({ response, json: payload });
  });
  let release = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route(`**/api/referrals/${referral.id}/canvas`, async route => { await gate; await route.continue(); });
  await page.goto(`/?view=referrals&screen=packet&referralId=${referral.id}&workspaceView=email`);
  try { await expect(page.getByTestId("packet-workspace")).toHaveAttribute("inert", ""); } finally { release(); }
  await expect(page.getByTestId("packet-workspace")).not.toHaveAttribute("inert", "");
  const composer = await openPreview(page);
  const refreshed = page.waitForResponse(response => response.url().endsWith(`/api/referrals/${referral.id}/admission-summary`));
  await composer.getByRole("button", { name: "Refresh", exact: true }).click(); await refreshed;
  await expect(composer).toHaveCount(0);
  await openRecipients(page);
  await expect(page.getByRole("list", { name: "To recipients", exact: true })).toContainText("care@example.invalid");
  await expect(page.getByRole("checkbox", { name: /I verified/ })).not.toBeChecked();
});

for (const width of [1440, 390]) test(`the client data sheet can be the only selected file at ${width}px`, async ({ page }, info) => {
  await page.setViewportSize({ width, height: 900 });
  const { referral } = await referralWithAssessment(page);
  // Exercise real attachment readiness, with only the demo presentation flag overridden.
  await page.route(`**/api/referrals/${referral.id}/admission-summary`, async route => {
    const response = await route.fetch(); const payload = await response.json();
    payload.email = { ...payload.email, example_only: false, can_send: true };
    await route.fulfill({ response, json: payload });
  });
  await page.route(`**/api/referrals/${referral.id}/outlook-draft`, route => route.fulfill({ json: { occupied: false, draft: null } }));
  await page.goto(`/?view=referrals&screen=packet&referralId=${referral.id}&workspaceView=email`);
  const files = await openFiles(page);
  await expect(files.getByRole("checkbox", { name: "Include Client data sheet.pdf" })).toBeChecked();
  await expect(files.getByRole("region", { name: "Referral packet attachments" }).getByRole("checkbox")).toHaveCount(1);
  await expect(files.getByRole("button", { name: "Preview email" })).toBeDisabled();
  await addRecipient(page);
  const composer = await confirmRecipients(page);
  const outlook = composer;
  await expect(outlook).not.toContainText("Upload at least one file to this workspace before sending the admission packet.");
  await expect(outlook).toContainText("Alamo Admissions email is not configured yet.");
  await expect(outlook).not.toContainText("Finish the email review and verify recipients");
  await expect(outlook).not.toContainText("Go back to recipients");
  expect(await outlook.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  expect(await checkA11y(page, 'dialog[open]')).toEqual([]);
  await page.screenshot({ path: info.outputPath(`outlook-readiness-${width}.png`), animations: "disabled" });
});

test.describe("assessor inbox delivery", () => {
  // Network responses below are synthetic; service workers must not bypass the route fixtures.
  test.use({ serviceWorkers: "block" });
for (const width of [1440, 834, 390]) test(`existing inbox packet: reload and forwarding confirmation at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 1000 });
  const { referral, assessment } = await referralWithAssessment(page);
  let draft: Record<string, unknown> | null = { packet_id: "00000000-0000-4000-8000-000000000001", status: "draft", delivery_method: "assessor_email", mailbox: "assessor@example.invalid", prepared_at: new Date().toISOString(), assessment_version: assessment.version + 1, file_count: 1, to_recipients: ["care@example.invalid"], cc_recipients: [] };
  let sends = 0;
  let outlookConnects = 0;
  await page.route(`**/api/referrals/${referral.id}/admission-summary`, async route => {
    const response = await route.fetch(); const payload = await response.json();
    payload.email = { ...payload.email, example_only: false, can_send: true, ready: true, blockers: [], base_blockers: [], outlook_draft: draft };
    await route.fulfill({ json: payload });
  });
  await page.route(`**/api/referrals/${referral.id}/outlook-draft`, async route => {
    if (route.request().method() === "POST") {
      const body = route.request().postDataJSON();
      if (body.action === "connect") outlookConnects++;
      expect(body.action).toBe("forwarded"); expect(body.confirmed).toBe(true);
      draft = { ...draft, status: "sent" };
    }
    await route.fulfill({ json: { draft, occupied: false, account_email: "assessor@example.invalid", email_configured: true, email_sender: "admissions@alamo-pipeline.com" } });
  });
  await page.route(`**/api/referrals/${referral.id}/meet-client-email?delivery=assessor`, async route => {
    sends++;
    expect(route.request().headers()["x-pipeline-outlook-token"]).toBeUndefined();
    const body = route.request().postDataJSON();
    expect(body.recipients).toContain("care@example.invalid"); expect(body.confirmed).toBe(true);
    draft = { packet_id: "00000000-0000-4000-8000-000000000001", status: "draft", delivery_method: "assessor_email", mailbox: "assessor@example.invalid", prepared_at: new Date().toISOString(), assessment_version: assessment.version + 1, file_count: 1, to_recipients: body.recipients, cc_recipients: body.cc_recipients };
    await route.fulfill({ json: { draft } });
  });
  const url = `/?view=referrals&screen=packet&referralId=${referral.id}&workspaceView=email`;
  await page.goto(url); await settleHandoff(page); await page.getByRole("button", { name: "Continue inbox handoff" }).click();
  const inbox = page.getByRole("region", { name: "Email packet to assessor" });
  await expect(inbox.getByText("assessor@example.invalid", { exact: true })).toBeVisible();
  await expect(inbox.getByRole("button", { name: "Email packet to me", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Connect Outlook", exact: true })).toHaveCount(0);
  expect(await checkA11y(page, 'dialog[open]')).toEqual([]);
  await inbox.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `output/assessor-email-${width}.png`, fullPage: true });
  await expect(inbox.getByRole("button", { name: "I forwarded the handoff" })).toBeVisible();
  await page.reload(); await settleHandoff(page);
  await page.getByRole("button", { name: "Continue inbox handoff" }).click();
  await expect(inbox.getByRole("button", { name: "Email packet to me", exact: true })).toHaveCount(0);
  await inbox.getByRole("button", { name: "I forwarded the handoff" }).click();
  await expect(page.getByRole("alertdialog", { name: "Did you forward the complete handoff?" })).toBeVisible();
  await page.getByRole("button", { name: "Yes, I sent it", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Handoff sent" })).toBeVisible();
  expect(sends).toBe(0); expect(outlookConnects).toBe(0);
});

test.describe("direct email history", () => {
  test.use({ serviceWorkers: "block" });
  for (const width of [1440, 834, 390, 320]) test(`exact preview, direct send and saved history at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 1000 });
    const { referral } = await referralWithAssessment(page);
    type RecordView = import("../../lib/notifications/communication-contract").CommunicationView;
    let record: RecordView | null = null;
    let sends = 0, preparations = 0;
    let summary: Parameters<typeof renderMeetClientEmail>[0];
    const selectedUploads = [
      "Current signed medication list – discharge instructions and medication reconciliation.pdf",
      "Admission agreement.pdf", "TB test.pdf", "LIC 601.pdf", "LIC 602.pdf", "LIC 603.pdf", "Conservatorship document.pdf",
    ].map((name, index) => ({ document_id: `selected-${index}`, name, category: "Other", byte_size: 12345, generated: false, ready: true }));
    let packetFiles: Array<{ document_id: string; name: string; byte_size: number }> = [];
    await page.route(`**/api/referrals/${referral.id}/admission-summary`, async route => {
      const response = await route.fetch(); const payload = await response.json(); summary = payload.report.meetClient;
      payload.email = { ...payload.email, example_only: false, can_send: true, ready: true, blockers: [], base_blockers: [], outlook_draft: null, sent_at: record?.submittedAt ?? null };
      packetFiles = [...payload.email.admission_packet.files, ...selectedUploads];
      payload.email.admission_packet.files = [...packetFiles, { document_id: "not-selected", name: "Unselected referral packet.pdf", category: "Referral packet", byte_size: 1024, generated: false, ready: true }];
      payload.email.admission_packet.default_selected_ids = packetFiles.map(file => file.document_id);
      await route.fulfill({ json: payload });
    });
    await page.route("**/api/communications?**", async route => {
      const params = new URL(route.request().url()).searchParams;
      if (params.get("file_id")) { const response = await page.request.get(`/api/referrals/${referral.id}/admission-summary?download=chart`); return route.fulfill({ status: 200, contentType: "application/pdf", body: await response.body() }); }
      return route.fulfill({ json: params.get("packet_id") ? { communication: record } : { items: record ? [{ ...record, html: undefined }] : [], can_view_team: true } });
    });
    await page.route(`**/api/referrals/${referral.id}/meet-client-email?delivery=direct`, async route => {
      const body = route.request().postDataJSON(); expect(body.confirmed).toBe(true);
      expect(route.request().headers()["x-pipeline-outlook-token"]).toBeUndefined();
      if (body.snapshot_id) {
        expect(body.snapshot_id).toBe(record!.id); sends++;
        record = { ...record!, status: "submitted", submittedAt: new Date().toISOString() };
      } else {
        preparations++;
        expect([...body.selected_file_ids].sort()).toEqual(packetFiles.map(file => file.document_id).sort());
        const content = renderMeetClientEmail(summary, "Synthetic Assessor", "preview", packetFiles.map(file => file.name), body.message);
        record = { id: randomUUID(), referralId: referral.id, clientName: summary.name, community: summary.community,
          admissionDate: summary.admissionDate, createdAt: new Date().toISOString(), status: "ready", from: "admissions@alamo-pipeline.com",
          to: body.recipients, cc: [...body.cc_recipients, "assessor@outlook.com"], replyTo: "assessor@outlook.com", assessorName: "Synthetic Assessor", preparedBy: "Synthetic Assessor",
          assessmentVersion: body.if_match_assessment, subject: content.subject, html: content.html,
          files: packetFiles.map(file => ({ id: file.document_id, name: file.name, contentType: "application/pdf", byteSize: file.byte_size })) };
      }
      await route.fulfill({ json: { communication: record } });
    });
    const url = `/?view=referrals&screen=packet&referralId=${referral.id}&workspaceView=email`;
    await page.goto(url); await settleHandoff(page); const composer = await openPreview(page);
    const send = composer.getByRole("button", { name: "Send email & packet", exact: true });
    await expect(send).toBeEnabled(); expect(sends).toBe(0); expect(preparations).toBe(1);
    const selectedFiles = composer.getByRole("region", { name: "Selected files", exact: true });
    await expect(selectedFiles.getByRole("heading", { name: "8 files selected" })).toBeVisible();
    await expect(selectedFiles.getByRole("listitem")).toHaveCount(8);
    await expect(selectedFiles.locator("summary")).toHaveCount(0);
    await expect(selectedFiles).not.toContainText("Unselected referral packet.pdf");
    for (const file of packetFiles) await expect(selectedFiles.getByRole("button", { name: new RegExp(file.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")) })).toBeVisible();
    await expect(send).toHaveAccessibleDescription("8 files selected");
    await expect(send).toContainText("8 files");
    await expect(composer).toContainText("admissions@alamo-pipeline.com");
    await expect(composer).toContainText("assessor@outlook.com");
    await expect(page.getByRole("button", { name: "Connect Outlook", exact: true })).toHaveCount(0);
    if (width === 1440) {
      await composer.getByRole("button", { name: "Edit message", exact: true }).click();
      const editor = page.getByRole("dialog", { name: "Edit Meet the Client", exact: true });
      await editor.getByRole("textbox", { name: "Edit Meet the client", exact: true }).fill("A revised message reviewed before sending.");
      await editor.getByRole("button", { name: "Done", exact: true }).click();
      await expect(page.frameLocator('iframe[title="Exact email preview"]').locator("body")).toContainText("A revised message reviewed before sending.");
      expect(preparations).toBe(2);
    }
    await expect.poll(() => page.frameLocator('iframe[title="Exact email preview"]').locator('img[alt="Alamo Health Management"]').evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
    const approvedHtml = await composer.locator('iframe[title="Exact email preview"]').getAttribute("srcdoc");
    await composer.getByRole("button", { name: /Client data sheet.pdf/ }).click();
    const file = page.getByRole("dialog", { name: "Client data sheet.pdf", exact: true }); await expect(file).toBeVisible();
    await file.getByRole("button", { name: "Close Client data sheet.pdf" }).click();
    expect(await checkA11y(page, 'dialog[open]')).toEqual([]);
    expect(await composer.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    for (const button of await selectedFiles.getByRole("button").all()) {
      const bounds = (await button.boundingBox())!;
      expect(bounds.height).toBeGreaterThanOrEqual(44);
      expect(await button.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    }
    await send.scrollIntoViewIfNeeded(); await page.screenshot({ path: info.outputPath(`exact-email-${width}.png`) });
    await send.click();
    await expect(composer).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Handoff sent", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Close workspace", exact: true })).toBeFocused();
    expect(sends).toBe(1);
    await page.reload(); await settleHandoff(page);
    const history = page.getByRole("region", { name: "Email history", exact: true });
    await history.getByRole("button", { name: /Submitted for delivery/ }).click();
    const saved = page.getByRole("dialog", { name: `${referral.name} · Email history`, exact: true });
    await expect(saved).toBeVisible(); expect(await saved.locator('iframe[title="Saved handoff email"]').getAttribute("srcdoc")).toBe(approvedHtml);
    await expect(saved.getByRole("button", { name: "Send email & packet" })).toHaveCount(0);
    expect(await checkA11y(page, 'dialog[open]')).toEqual([]);
    await page.screenshot({ path: info.outputPath(`saved-email-${width}.png`) });
    await page.keyboard.press("Escape"); await expect(saved).toHaveCount(0);
    if (width === 1440) {
      const another = page.getByRole("button", { name: "Send another handoff", exact: true });
      await expect(another).toBeVisible();
      await another.click();
      const warning = page.getByRole("alertdialog", { name: "Send another Meet the Client handoff?" });
      await expect(warning).toContainText("Another email may reach the same people");
      await warning.getByRole("button", { name: "Cancel" }).click();
      expect(sends).toBe(1);
      await another.click();
      await warning.getByRole("button", { name: "Review another handoff" }).click();
      const recipients = reviewHandoff(page);
      await expect(recipients).toBeVisible();
      if (!await recipients.getByRole("list", { name: "To recipients", exact: true }).count()) await addRecipient(page);
      const second = await confirmRecipients(page);
      await expect(second.getByRole("button", { name: "Send email & packet", exact: true })).toBeEnabled();
      await second.getByRole("button", { name: "Send email & packet", exact: true }).click();
      await expect(second).toHaveCount(0);
      await expect(page.getByRole("heading", { name: "Handoff sent", exact: true })).toBeVisible();
      expect(sends).toBe(2);
    }
    await page.goto("/communications"); await expect(page.getByRole("heading", { name: "Communications", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: new RegExp(referral.name!) })).toBeVisible(); expect(sends).toBe(width === 1440 ? 2 : 1);
    await page.screenshot({ path: info.outputPath(`communications-${width}.png`) });
  });
});

});
