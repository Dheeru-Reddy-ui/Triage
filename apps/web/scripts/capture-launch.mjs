import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const dir = fileURLToPath(new URL("../../../.turbo/launch-media/", import.meta.url));
mkdirSync(dir, { recursive: true });
const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({
    baseURL: "http://localhost:3040",
    viewport: { width: 1440, height: 900 },
    reducedMotion: "reduce",
    colorScheme: "dark",
  });
  page.setDefaultTimeout(90000);
  const capture = async (name) => {
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(dir, name + ".png"), animations: "disabled" });
    console.log(name);
  };
  await page.goto("/demo?persona=priya&next=%2Fapp");
  await page.waitForURL(/\/app$/);
  await page.getByRole("heading", { name: "Ready for K4P?" }).waitFor();
  await capture("dashboard-dark");
  await page.goto("/app/changes/K4DK900231?target=K4P");
  await page.getByRole("link", { name: "Export evidence pack" }).waitFor();
  await capture("change-dark");
  await page
    .getByRole("region", { name: "Findings" })
    .getByRole("button", { name: /missing_dependency/ })
    .first()
    .click();
  await page.getByRole("dialog", { name: /missing_dependency/ }).waitFor();
  await capture("change-evidence-dark");
  await page.keyboard.press("Escape");
  await page.goto("/app/integration/iflows/Pricing_Replication?target=K4P");
  await page.getByRole("status", { name: "Decision: Block" }).waitFor();
  await capture("iflow-dark");
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/app/changes/K4DK900231?target=K4P");
  await page.getByRole("link", { name: "Export evidence pack" }).waitFor();
  await capture("change-light");
  await page.goto("/app/releases/next?changes=K4DK900224,K4DK900231,K4DK900240");
  await page.getByRole("heading", { name: /Plan a release/ }).waitFor();
  await capture("release-light");
  await page.goto("/app/landscape");
  await page.locator(".react-flow__node").first().waitFor();
  await capture("landscape-light");
} finally {
  await browser.close();
}
