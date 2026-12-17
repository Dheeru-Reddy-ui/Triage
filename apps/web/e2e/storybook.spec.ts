import { expect, test } from "@playwright/test";
import { expectAccessible } from "./helpers";

/**
 * Every Storybook story through axe, in light and in dark (plan P7): each TRiage component in its
 * empty, loading, streaming, error and AI-unavailable states. Reads the built Storybook's index.
 */
interface Entry {
  id: string;
  title: string;
  name: string;
  type: string;
}

test("every story in light and dark has no serious accessibility violation", async ({ page, request }) => {
  test.setTimeout(600_000);
  const index = (await (await request.get("/index.json")).json()) as { entries: Record<string, Entry> };
  const stories = Object.values(index.entries).filter((e) => e.type === "story");
  expect(stories.length).toBeGreaterThan(40);
  const failures: string[] = [];
  for (const theme of ["light", "dark"]) {
    for (const s of stories) {
      await page.goto(`/iframe.html?id=${s.id}&viewMode=story&globals=theme:${theme}`);
      await page.locator("#storybook-root > *").first().waitFor();
      // Graph layouts and the evidence drawer settle after the first frame.
      await page.waitForLoadState("networkidle");
      try {
        await expectAccessible(page);
      } catch (e) {
        failures.push(
          `${theme} ${s.title} / ${s.name}\n${(e as Error).message.split("\n").slice(0, 12).join("\n")}`,
        );
      }
    }
  }
  expect(failures, failures.join("\n\n")).toEqual([]);
});
