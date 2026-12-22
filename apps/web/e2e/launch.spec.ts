import { randomUUID, verify } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { expectAccessible } from "./helpers";

test("public launch pages and live API schema", async ({ page }) => {
  for (const [path, title] of [
    ["/docs", "Run your first SAP review"],
    ["/reference", "API reference"],
    ["/changelog", "Changelog"],
    ["/status", "Service status"],
  ] as const) {
    await page.goto(path);
    await expect(page.getByRole("heading", { name: title, level: 1 })).toBeVisible();
    if (path === "/status") await expect(page.getByText("API and database responding")).toBeVisible();
    if (path === "/reference")
      await expect(page.getByText("GET /v1/reviews/{id}/evidence", { exact: true })).toBeVisible();
    await expectAccessible(page);
  }
});
test("new owner uses a loopback Groq key, exports and verifies a signed review", async ({ page }) => {
  test.skip(process.env.TRIAGE_LAUNCH_FIXTURE !== "1", "Requires local provider server");
  test.setTimeout(180000);
  await page.goto("/sign-up?next=%2Fapp%2Fsettings");
  await page.getByLabel("Your name").fill("Case Owner");
  await page.getByLabel("Work email").fill(randomUUID() + "@example.test");
  await page.locator("input[name=password]").fill(randomUUID());
  await page.getByRole("button", { name: "Create account" }).click();
  await page.locator("select[name=provider]").selectOption("groq", { timeout: 60000 });
  await page.locator("input[name=apiKey]").fill("local-fixture-1927");
  await page.getByRole("button", { name: "Add key" }).click();
  await expect(page.getByText(/…1927/)).toBeVisible();
  await page.goto("/app/changes/K4DK900231?target=K4P");
  const button = page.getByRole("link", { name: "Export evidence pack" });
  // The initial history index may still be loading. Require an early deterministic decision
  // before waiting for the completed agent review and its persisted evidence.
  await expect(page.getByRole("status", { name: "Decision: Block" }).first()).toBeVisible({ timeout: 30000 });
  await expect(button).toBeVisible({ timeout: 120000 });
  const [file] = await Promise.all([page.waitForEvent("download"), button.click()]);
  const pack = JSON.parse(await readFile(await file.path(), "utf8"));
  const keys = await (await page.request.get("/v1/audit/keys")).json();
  const key = keys.keys.find((k: { id: string }) => k.id === pack.keyId);
  const bytes = Buffer.from(pack.payload, "base64");
  const signature = Buffer.from(pack.signature, "base64");
  expect(verify(null, bytes, key.publicKeyPem, signature)).toBe(true);
  expect(verify(null, Buffer.concat([bytes, Buffer.from("x")]), key.publicKeyPem, signature)).toBe(false);
  const result = JSON.parse(bytes.toString()).review.result;
  expect(result.change).toBe("K4DK900231");
  expect(result.ai.source).toBe("agent");
  expect(bytes.toString()).not.toContain("local-fixture-1927");
});
