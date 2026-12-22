import { expect, test } from "@playwright/test";
import { clearParameters, expectAccessible, waitForVerdict } from "../helpers";

/**
 * Integration Suite and BTP (plan P11), the demo's 1:15 beat: Priya's business change also ships an
 * iFlow whose PRD values point at the QA host with payload logging on. Two CPI rules block it, and
 * the fix goes through the parameter manager. Each test leaves the values as the tenant holds them.
 */

const IFLOW = "Pricing_Replication";
const KEYS = ["PricingEndpoint", "EnablePayloadLogging"];

test.beforeEach(async ({ page }) => {
  await page.goto("/app/integration?target=K4P");
  await clearParameters(page, IFLOW, "K4P", KEYS);
});
test.afterEach(async ({ page }) => {
  await clearParameters(page, IFLOW, "K4P", KEYS);
});

test("the hero's business change ships an iFlow two CPI rules block, fixed in the parameter manager", async ({
  page,
}) => {
  await page.goto("/app/changes/K4DK900231?target=K4P");
  // The initial review inserts the verdict and diff above the link as it streams.
  await waitForVerdict(page);
  const bc = page.getByRole("region", { name: "Business change" });
  await expect(bc).toContainText("SD-1057");
  await expect(bc).toContainText("non_production_endpoint");
  await expect(bc).toContainText("payload_logging");
  await bc.getByRole("link", { name: "com.kestrel.pricing" }).click();

  await expect(page).toHaveURL(/\/app\/integration\/iflows\/Pricing_Replication\?target=K4P/);
  const review = page.getByRole("region", { name: "Review for K4P" });
  await expect(review.getByRole("status", { name: "Decision: Block" })).toBeVisible();
  await expect(review).toContainText("pricing-qa.kestrel.internal, a non-production host");
  await expect(review).toContainText("EnablePayloadLogging is true for K4P");

  const params = page.getByRole("region", { name: "Parameters" });
  await params.getByRole("button", { name: "Edit PricingEndpoint for K4P" }).click();
  const endpoint = params.getByRole("textbox", { name: "PricingEndpoint for K4P" });
  // A value the property can't take is refused where it was typed.
  await endpoint.fill("not a url");
  await endpoint.press("Enter");
  await expect(params.getByRole("alert")).toContainText("PricingEndpoint expects a URL");
  await endpoint.fill("https://pricing.kestrel.internal/api/prices");
  await endpoint.press("Enter");
  await expect(params.getByRole("status")).toContainText("PricingEndpoint for K4P is saved");
  await expect(review.getByRole("status", { name: "Decision: Block" })).toBeVisible();

  await params.getByRole("button", { name: "Edit EnablePayloadLogging for K4P" }).click();
  await params.getByRole("combobox", { name: "EnablePayloadLogging for K4P" }).selectOption("false");
  await params.getByRole("button", { name: "Save" }).click();
  await expect(params.getByRole("status")).toContainText("The review for K4P: pass");
  await expect(review.getByRole("status", { name: "Decision: Pass" })).toBeVisible();
  await expect(params.getByText("Set here by Priya")).toHaveCount(2);
  await expectAccessible(page);

  // The business change now waits only on the hero transport itself.
  await page.goto("/app/changes/K4DK900231?target=K4P");
  const after = page.getByRole("region", { name: "Business change" });
  await expect(after).toContainText("Not ready for K4P: 1 of 3 block");
  await expect(after).not.toContainText("payload_logging");
});

test("a secret is refused: credential parameters hold an alias", async ({ page }) => {
  await page.goto(`/app/integration/iflows/${IFLOW}?target=K4P`);
  const params = page.getByRole("region", { name: "Parameters" });
  await params.getByRole("button", { name: "Edit PricingCredential for K4P" }).click();
  await params.getByRole("textbox", { name: "PricingCredential for K4P" }).fill("test-kestrel secret-0000!");
  await params.getByRole("button", { name: "Save" }).click();
  await expect(params.getByRole("alert")).toContainText("never the secret itself");
  await params.getByRole("button", { name: "Cancel" }).click();
  await expect(params.getByText("PRICING_PRD")).toBeVisible();
});

test("the integration screen lists the business change and what each stage runs", async ({ page }) => {
  await page.goto("/app/integration?target=K4P");
  const bcs = page.getByRole("region", { name: "Business changes" });
  await expect(bcs.getByRole("heading", { name: /SD-1057/ })).toBeVisible();
  await expect(bcs.getByRole("status", { name: "Decision: Block" }).first()).toBeVisible();
  const table = page.getByRole("region", { name: "iFlows, MTAs and OData contracts" });
  const iflow = table.getByRole("row").filter({ hasText: "IFLW:Pricing_Replication" });
  await expect(iflow).toContainText("2.0.3");
  await expect(iflow).toContainText("to 2.1.0 · SD-1057");
  const mta = table.getByRole("row").filter({ hasText: "MTAR:kestrel.pricing" });
  await expect(mta.getByRole("status", { name: "Decision: Pass" })).toBeVisible();
  await expectAccessible(page);
});
