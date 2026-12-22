import { expect, type Page, test } from "@playwright/test";
import { expectAccessible } from "../helpers";

/**
 * A release from plan to production (plan P8, B.2), with the demo's personas: Meera builds it, Sara
 * signs off as QA with test evidence, Arjun approves as the CAB with his passkey, the release policy
 * allows production, Meera deploys it outside the window with a reason, the evidence downloads, and
 * she rolls it back. v1 couldn't act as Sara before QA's approval; this can.
 *
 * The passkey is Chrome's virtual authenticator (DevTools' WebAuthn domain): it registers and signs
 * like a platform authenticator with the person verified, without a device.
 */

const actAs = async (page: Page, persona: string) => {
  await page.getByLabel("Acting as").selectOption(persona);
  await expect(page.getByLabel("Acting as")).toHaveValue(persona);
};
const stage = (page: Page, title: string) =>
  page.getByRole("region", { name: "Stages" }).getByRole("listitem").filter({ hasText: title });

test("a release goes from plan to production and back", async ({ page }) => {
  test.setTimeout(300_000);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  await page.goto("/app/releases/next?changes=K4DK900224,K4DK900231,K4DK900240");
  await actAs(page, "meera");
  await page.getByLabel("Name").fill("Campaign pricing (e2e)");
  await page.getByRole("button", { name: "Create the release" }).click();
  await expect(page).toHaveURL(/\/app\/releases\/[0-9a-f-]{36}$/, { timeout: 30_000 });
  await expect(page.getByRole("heading", { level: 1, name: "Campaign pricing (e2e)" })).toBeVisible();

  // The workflow reviews, plans, simulates and deploys to QA, then waits for QA's sign-off.
  await expect(stage(page, "QA approval")).toContainText("Waiting", { timeout: 120_000 });
  await expect(stage(page, "Deploy to K4Q")).toContainText("Passed");
  await expectAccessible(page);
  // Meera builds releases; she can't sign off for QA.
  await expect(page.getByRole("button", { name: "Approve" })).toHaveCount(0);

  await actAs(page, "sara");
  await expect(page.getByRole("heading", { name: /Your decision as QA/ })).toBeVisible();
  // QA approvals attach test evidence: the release policy refuses one without it, and says why.
  await page.getByRole("button", { name: "Approve" }).click();
  await expect(
    page.getByRole("alert").filter({ hasText: "The release policy refused this approval" }),
  ).toContainText("qa approvals attach test evidence");
  await page.getByLabel("Link to the test run").fill("https://ci.acme.test/runs/4711");
  const ids = ["SD-PRICE", "SD-CAMPAIGN", "SD-ORDER", "SD-REPORT", "SD-AUTH", "SD-DISCOUNT", "SD-LIMIT"];
  await page.getByLabel("Import test results").setInputFiles({
    name: "qa.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("test,result\n" + ids.map((id) => id + ",passed").join("\n")),
  });
  await expect(page.getByText("7 of 7 required tests passed")).toBeVisible();
  await page.getByRole("button", { name: "Approve" }).click();
  await expect(stage(page, "QA approval")).toContainText("Passed", { timeout: 60_000 });
  await expect(stage(page, "CAB approval")).toContainText("Waiting", { timeout: 60_000 });

  // CAB approvals are signed: Arjun has no passkey yet, adds one, and signs the manifest with it.
  await actAs(page, "arjun");
  await page.getByRole("button", { name: "Approve with passkey" }).click();
  await page.getByRole("button", { name: "Add a passkey and sign" }).click();
  await expect(stage(page, "CAB approval")).toContainText("Passed", { timeout: 60_000 });
  const approvals = page.getByRole("region", { name: "Approvals" });
  await expect(approvals).toContainText("Sara");
  await expect(approvals).toContainText("https://ci.acme.test/runs/4711");
  await expect(approvals).toContainText(/Arjun.*Approved by passkey.*signature verified/s);
  // With the approvals in, the release policy decides on production before the window.
  await expect(stage(page, "Policy for K4P")).toContainText("Passed", { timeout: 120_000 });

  // Production's window: open now, or deploy outside it with a reason.
  await actAs(page, "meera");
  const status = page.getByText(/^(Waiting|Done|Running)$/).first();
  await expect(status).toBeVisible();
  const deployNow = page.getByRole("button", { name: "Deploy now" });
  // The production simulation runs first: decide once the window stage has an answer.
  const window = stage(page, "Window in K4P");
  await expect(window).toContainText(/Waiting|Passed/, { timeout: 120_000 });
  if (await window.filter({ hasText: "Waiting" }).count()) {
    await deployNow.click();
    await page
      .getByLabel("Why deploy outside the change window?")
      .fill("Stores need the campaign before the weekend");
    await page.getByRole("button", { name: "Deploy now" }).click();
  }
  await expect(stage(page, "Check K4P")).toContainText("Passed", { timeout: 120_000 });
  await expect(page.getByRole("region", { name: "Deploys" }).getByText("Deployed").first()).toBeVisible();

  const download = page.waitForEvent("download");
  await page.getByRole("link", { name: "Evidence (JSON)" }).click();
  expect((await download).suggestedFilename()).toMatch(/^release-[0-9a-f-]{36}-evidence\.json$/);
  // The auditor's bundle: TRiage signs a pack of the evidence, and the browser downloads it.
  const bundle = page.waitForEvent("download");
  await page.getByRole("button", { name: "Auditor bundle (ZIP)" }).click();
  expect((await bundle).suggestedFilename()).toMatch(/^triage-evidence-[0-9a-f]{8}-[0-9a-f]{12}\.zip$/);
  await expect(page.getByRole("status").filter({ hasText: "Signed pack" })).toContainText("node verify.mjs");

  let incident: string | undefined;
  if (process.env.TRIAGE_INCIDENT_TESTS === "1") {
    await page.goto("/app/incidents");
    await page.getByRole("button", { name: "Simulate pricing spike" }).click();
    await expect(page.getByText(/PROG:ZR_SD_PRICING · line 14/)).toBeVisible();
    await expectAccessible(page);
    incident = page.url();
    await page.goto("/app/changes/K4DK900231?target=K4P");
    await page.getByRole("button", { name: "Estimate risk" }).click();
    await expect(page.getByText(/estimated defect probability/)).toBeVisible();
    await expect(page.getByRole("link", { name: /INC-.*ZR_SD_PRICING/ })).toBeVisible();
    await page.goto(incident);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "Roll back entire release" }).click();
    await expect(page).toHaveURL(/\/app\/releases\//);
    await page.setViewportSize({ width: 1280, height: 800 });
  } else {
    await page.getByRole("button", { name: /^Roll back/ }).click();
    await page.getByLabel("Why roll this release back?").fill("Pricing errors reported by two stores");
    await page.getByRole("button", { name: "Roll back", exact: true }).click();
  }
  await expect(page.getByText("Rolled back").first()).toBeVisible({ timeout: 120_000 });

  // The same production rollback must feed the workspace's recovery metric.
  const report = await page.request.get("/v1/analytics?days=7");
  expect(report.ok()).toBe(true);
  const { rows } = (await report.json()) as {
    rows: { system: string; team: string | null; recovered: number; restoreHours: number | null }[];
  };
  const production = rows.find((row) => row.system === "K4P" && row.team === null);
  expect(production?.recovered).toBeGreaterThan(0);
  expect(production?.restoreHours).toBeGreaterThanOrEqual(0);

  // The finished release in dark mode: the theme follows the OS until someone picks one.
  await page.emulateMedia({ colorScheme: "dark" });
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: "Campaign pricing (e2e)" })).toBeVisible();
  await expectAccessible(page);
  if (incident) {
    await page.goto(incident);
    await expect(page.getByText(/Prepare a hotfix/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Roll back entire release" })).toHaveCount(0);
  }
});

for (const scheme of ["light", "dark"] as const) {
  test.describe(`${scheme} mode`, () => {
    test.use({ colorScheme: scheme });

    test("the release list shows the autopilot's proposal and the releases", async ({ page }) => {
      await page.goto("/app/releases");
      await expect(page.getByRole("region", { name: "Autopilot: the next window" })).toBeVisible();
      await expect(page.getByRole("region", { name: "All releases" })).toBeVisible();
      await expectAccessible(page);
    });

    test("an approval link that doesn't verify says so", async ({ page }) => {
      await page.goto("/approve/eyJ3IjoieCJ9.bm90LWEtc2lnbmF0dXJl");
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expectAccessible(page);
    });
  });
}
