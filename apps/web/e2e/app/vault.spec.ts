import { expect, type Page, test } from "@playwright/test";
import { asPersona, expectAccessible } from "../helpers";

/**
 * The compliance vault (plan P9): the auditor's copilot answers from the trail and cites its rows,
 * an admin anchors the day's events and an event's inclusion proof leads to the signed root, and the
 * release policy changes only through a tested, backtested, audited draft. The demo visitor lasts a
 * day and is reused, so each step allows for what earlier runs left.
 */

const copilot = (page: Page) => page.getByRole("region", { name: "Ask the audit trail" });

test("the auditor's copilot cites the trail, and an anchored event's proof holds", async ({ page }) => {
  test.setTimeout(120_000);
  await asPersona(page, "daniel");
  await page.goto("/app/audit");
  await expect(page.getByRole("heading", { level: 1, name: "Audit trail" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Verification" }).getByText("Intact")).toBeVisible();

  // A question from a template is answered without a model, and is itself recorded.
  await copilot(page).getByRole("button", { name: "Which approvals weren't signed with a passkey?" }).click();
  await expect(copilot(page).getByText("Answered from a template")).toBeVisible({ timeout: 30_000 });

  // So the trail has at least that question in the last 7 days, and the answer cites it.
  await copilot(page).getByRole("button", { name: "What happened in the last 7 days?" }).click();
  await expect(copilot(page).getByText("Answered from a template")).toBeVisible({ timeout: 30_000 });
  const cite = copilot(page).getByRole("link", { name: "[1]" }).first();
  await expect(cite).toBeVisible();
  await cite.click();
  await expect(page.locator("#copilot-row-1")).toBeVisible();
  await expect(copilot(page).getByRole("table")).toContainText("copilot.asked");

  // A question in the copilot's own words, about something it can't read, is refused with a reason.
  await copilot(page).getByLabel("Question").fill("What is the CFO's home address?");
  await copilot(page).getByRole("button", { name: "Ask", exact: true }).click();
  await expect(copilot(page).getByText("The copilot can't answer that.")).toBeVisible({ timeout: 30_000 });

  // An admin anchors what isn't anchored yet (or today's anchor is already made by an earlier run).
  await asPersona(page, "kiran");
  await page.goto("/app/audit");
  await page.getByRole("button", { name: "Anchor now" }).click();
  await expect(
    page.getByText(/^Anchored events \d+–\d+ for \d{4}-\d{2}-\d{2}\.$|^Nothing to anchor/),
  ).toBeVisible({
    timeout: 30_000,
  });

  // The first event is in the first anchor: its path of hashes leads to the signed root.
  await page.goto("/app/audit?before=2");
  await page.getByRole("button", { name: "Proof of event 1" }).click();
  await expect(page.getByText("The path leads to the signed root.")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("button", { name: "Hide proof of event 1" })).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await expectAccessible(page);

  // The anchors panel shows the signature verifies.
  await expect(
    page
      .getByRole("region", { name: /Daily anchors/ })
      .getByText("Verifies")
      .first(),
  ).toBeVisible();
});

test("the release policy changes only through a tested draft", async ({ page }) => {
  test.setTimeout(120_000);
  await asPersona(page, "kiran");
  await page.goto("/app/policies");
  await expect(page.getByRole("heading", { level: 1, name: "Release policy" })).toBeVisible();
  await page
    .getByRole("navigation", { name: "Policy files" })
    .getByRole("button", { name: /^controls\/sod\.rego\b/ })
    .click();
  const editor = page.getByRole("region", { name: "triage/controls/sod.rego" });
  const lines = editor.locator(".monaco-editor .view-lines");
  await expect(lines).toContainText("package triage.controls.sod", { timeout: 30_000 });
  const save = editor.getByRole("button", { name: "Save draft and test" });
  await expect(save).toBeDisabled();

  // A comment changes nothing the policy decides: its tests pass, the backtest replays, it activates.
  await lines.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("\n# Checked by the end-to-end run.");
  await expect(
    page
      .getByRole("navigation", { name: "Policy files" })
      .getByRole("button", { name: /^controls\/sod\.rego.*edited$/ }),
  ).toBeVisible();
  await editor
    .getByLabel("What changes, and why (recorded with the version)")
    .fill("A note for the auditors");
  await save.click();
  await expect(editor.getByText(/^Saved as draft version \d+\.$/)).toBeVisible({ timeout: 30_000 });
  const tests = page.getByRole("region", { name: /^Tests with draft version \d+$/ });
  await expect(tests.getByText("Tests pass")).toBeVisible();

  await editor.getByRole("button", { name: "Backtest 90 days" }).click();
  await expect(
    page.getByRole("region", { name: "Backtest" }).getByText(/^Replayed \d+ decisions? from/),
  ).toBeVisible({
    timeout: 30_000,
  });

  await editor.getByRole("button", { name: "Activate" }).click();
  await expect(
    editor.getByText(/^Version \d+ is active: the release policy runs pack [0-9a-f]{12}… now\.$/),
  ).toBeVisible({
    timeout: 30_000,
  });

  // Broken Rego is kept as a draft, with its problem at its line in the editor, and can't be activated.
  await lines.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("\nthis is not rego {");
  await save.click();
  await expect(editor.getByText(/^Saved as draft version \d+\.$/)).toBeVisible({ timeout: 30_000 });
  const failed = page.getByRole("region", { name: /^Tests with draft version \d+$/ });
  await expect(failed.getByText("Tests fail")).toBeVisible();
  await expect(failed.getByRole("listitem").first()).toContainText("sod.rego:");
  await expect(editor.locator(".monaco-editor .squiggly-error").first()).toBeAttached();
  await editor.getByRole("button", { name: "Activate" }).click();
  await expect(editor.getByRole("alert")).toContainText("can't be activated", { timeout: 30_000 });

  // Every step is in the audit trail.
  await page.goto("/app/audit?action=policy.activated");
  await expect(
    page
      .getByRole("region", { name: "Events: policy.activated" })
      .getByRole("row")
      .filter({ hasText: "Kiran" })
      .first(),
  ).toBeVisible();
});
