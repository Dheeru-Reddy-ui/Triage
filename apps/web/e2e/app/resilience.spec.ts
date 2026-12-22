import { expect, test } from "@playwright/test";
import { firstChange } from "../helpers";

test("an interrupted change list recovers without a reload", async ({ page }) => {
  let requests = 0;
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await page.route("**/v1/changes", async (route) => {
    requests++;
    if (requests === 1)
      return route.fulfill({ status: 200, contentType: "application/json", body: '{"changes":[' });
    if (requests === 2) return route.continue();
    return route.abort();
  });
  await page.goto("/app/changes");
  await expect(firstChange(page)).toBeVisible();
  expect(requests).toBe(2);
  expect(errors).toEqual([]);
});
