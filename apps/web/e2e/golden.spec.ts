import { expect, type Page, test } from "@playwright/test";
import { expectAccessible, tabTo, waitForVerdict } from "./helpers";

/**
 * The golden path (plan P7): landing, the demo as Priya, the hero review streaming live, a finding,
 * its evidence. Each test is a new visitor with a demo workspace of their own.
 */
const HERO = /\/app\/changes\/K4DK900231\?target=K4P/;

async function expectHeroBlocked(page: Page) {
  const verdict = await waitForVerdict(page);
  await expect(verdict.getByRole("status", { name: "Decision: Block" })).toBeVisible();
  await expect(verdict).toContainText("Predicted import return code 8");
  // The injected instruction in the change is flagged, and treated as data.
  await expect(verdict).toContainText("tries to instruct the reviewer");
  const trace = page.getByRole("region", { name: "Live trace" });
  await expect(trace).toContainText("14 checks: BLOCK, predicted RC 8");
  await expect(trace).toContainText("Decision: BLOCK");
  return verdict;
}

test("landing → demo as Priya → the review streams → a finding → its evidence", async ({ page }) => {
  await page.goto("/");
  await expectAccessible(page);
  await page.getByRole("link", { name: /^Priya, Developer/ }).click();
  await expect(page).toHaveURL(HERO, { timeout: 60_000 });
  await expect(page.getByLabel("Acting as")).toHaveValue("priya");

  // A change nobody has reviewed yet is reviewed on opening, and the trace streams. The checks answer
  // first: their decision shows while the agent is still reading. The first test of a run meets a
  // freshly started API, whose first read of the landscape's code takes a while.
  await expect(page.getByRole("region", { name: "Live trace" })).toContainText("14 checks: BLOCK", {
    timeout: 90_000,
  });
  await expectHeroBlocked(page);

  const findings = page.getByRole("region", { name: "Findings" });
  await findings.getByRole("button", { name: /missing_dependency/ }).click();
  const drawer = page.getByRole("dialog", { name: /missing_dependency/ });
  await expect(drawer).toContainText("K4DK900224");
  await expect(drawer).toContainText("apply_campaign");
  await expectAccessible(page);
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();

  // The gutter of the diff opens the same evidence.
  await page.getByRole("button", { name: "BLOCK finding on line 14" }).first().click();
  await expect(page.getByRole("dialog", { name: /missing_dependency|syntax_target/ })).toContainText(
    "apply_campaign",
  );
});

test("the same path with the keyboard only", async ({ page }) => {
  await page.goto("/");
  await tabTo(page, page.getByRole("link", { name: /^Priya, Developer/ }));
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(HERO, { timeout: 60_000 });

  await expectHeroBlocked(page);

  const finding = page
    .getByRole("region", { name: "Findings" })
    .getByRole("button", { name: /missing_dependency/ });
  await tabTo(page, finding);
  await page.keyboard.press("Enter");
  const drawer = page.getByRole("dialog", { name: /missing_dependency/ });
  await expect(drawer).toContainText("apply_campaign");
  // Focus moves into the drawer, and Escape gives it back to the finding.
  await expect(drawer.getByRole("button", { name: "Close evidence" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();
  await expect(finding).toBeFocused();
});

test("production pages use fresh nonces and deny framing", async ({ request }) => {
  const read = async () => {
    const response = await request.get("/");
    expect(response.ok()).toBe(true);
    const headers = response.headers();
    expect(headers["strict-transport-security"]).toContain("max-age=31536000");
    const policy = headers["content-security-policy"] ?? "";
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).not.toContain("'unsafe-eval'");
    const nonce = /script-src [^;]*'nonce-([^']+)'/.exec(policy)?.[1];
    expect(nonce).toBeTruthy();
    expect(await response.text()).toContain('nonce="' + nonce + '"');
    return nonce;
  };
  expect(await read()).not.toEqual(await read());
});
