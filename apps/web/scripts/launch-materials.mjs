// Local-only static HTML presentation, print assets and narrated demo source.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const out = resolve(root, "docs/launch");
const temp = resolve(root, ".turbo/launch-media");
for (const dir of [out, temp]) mkdirSync(dir, { recursive: true });
const slides = [
  [
    "TRiage",
    "SAP release reviews",
    "A walkthrough for release managers",
    "dashboard-dark",
    "A pricing change is ready in development. Could the production system run it today? Follow a release manager using Triage to check that decision before importing any code.",
  ],
  [
    "The change",
    "A pricing report needs a missing method",
    "Transport K4DK900231 calls code that K4P has yet to receive.",
    "change-light",
    "The developer selects transport K four D K nine hundred two thirty one and target K four P. Fourteen checks compare the change with the actual state of the target. The gate blocks this import.",
  ],
  [
    "The evidence",
    "Where does the call fail?",
    "Open the finding to see the code reference. Transport K4DK900224 supplies the missing dependency.",
    "change-evidence-dark",
    "The reviewer opens the missing dependency finding. The evidence points to the call and identifies the earlier transport that supplies the method. The team now knows which change must arrive first.",
  ],
  [
    "AI review",
    "The model cannot clear a block",
    "TRiage checks citations and requires a second model to confirm a new AI block.",
    "review-light",
    "A workspace owner can add a Groq key under Model keys. The assistant investigates with read only tools. It cannot weaken the decision, even when a comment in the code tells it to ignore a finding.",
  ],
  [
    "Release planning",
    "The team can test the import order",
    "Include the prerequisite and simulate the bundle before requesting approval.",
    "release-light",
    "The release manager adds the prerequisite and simulates the proposed sequence. Quality assurance can attach the affected test results before the change advisory board signs the release.",
  ],
  [
    "Integration",
    "An iFlow can stop the same release",
    "Review deployment parameters alongside the ABAP change.",
    "iflow-dark",
    "A business change can also include an integration flow. The release team checks its target parameters and reviews failures before deploying the bundle. An ABAP approval alone cannot settle that question.",
  ],
  [
    "Audit",
    "A signed file preserves the decision",
    "Select Export evidence pack on the review. Verify the signature with a trusted audit key.",
    "change-dark",
    "The reviewer downloads the evidence pack. An auditor can verify the signed payload against a trusted public key. An altered file fails verification. The application records the export in the workspace audit log.",
  ],
  [
    "Evaluation",
    "One blocker escaped detection",
    "TRiage caught 71 of 72 blockers in 120 sealed cases. The 98.6% recall falls short of the 99.5% launch target.",
    "",
    "The team sealed the evaluation labels before building the engine. Triage matched one hundred and nineteen decisions out of one hundred and twenty. It missed one data dictionary blocker. That miss keeps production promotion on hold.",
  ],
  [
    "Pilot proposal",
    "Start with a read-only pilot",
    "Compare decisions with your team’s judgments on past releases. Keep humans responsible for every approval.",
    "landscape-light",
    "For a pilot, select historical transports and have a second reviewer label them independently. Compare missed blockers and unnecessary holds. Keep production approval with the release team until independent evidence supports a wider rollout.",
  ],
];
const shot = (id) =>
  "data:image/png;base64," +
  readFileSync(
    ["review-light", "release-dark"].includes(id)
      ? join(root, "docs/images", id + ".png")
      : join(temp, id + ".png"),
  ).toString("base64");
const style = `<meta charset="utf-8"><title>TRiage • SAP release reviews</title><style>
@page{size:1440px 810px;margin:0}*{box-sizing:border-box}body{margin:0;background:#101824;font-family:Arial,sans-serif;color:#0c2434}section{width:1440px;height:810px;background:#f4f6f5;position:relative;padding:66px 76px;break-after:page;overflow:hidden}
section:first-child,section:last-child,.result{background:#0b2636;color:white}
h1{font-size:50px;letter-spacing:-1.8px;line-height:1.09;margin:17px 0 32px}
small{font-size:19px;font-weight:bold;color:#00795f;letter-spacing:.4px}
section:first-child small,section:last-child small,.result small{color:#74e5c1}
.screen{width:875px;height:547px;object-fit:contain;background:#fff;border:9px solid #18232a;border-radius:18px;box-shadow:0 18px 42px #09233425}
.row{display:flex;align-items:center;gap:48px}p{font-size:30px;line-height:1.38;margin:0}
footer{position:absolute;bottom:30px;left:76px;font-size:15px}
section:first-child h1{font-size:112px;margin-top:160px}
section:first-child .screen{position:absolute;right:-130px;top:99px;width:970px;height:608px}
section:first-child p{max-width:440px;font-size:42px}
section:first-child small{position:absolute;top:495px;width:410px;font-size:22px}
.result strong{display:block;font-size:174px;color:#74e5c1;margin:90px 0 35px}.result p{max-width:960px}
@media screen{html{scroll-snap-type:y mandatory}section{scroll-snap-align:start;zoom:var(--scale,1);margin:0 auto}}
</style>`;
const markup = slides
  .map(([label, title, detail, img], i) =>
    i === 0
      ? `<section><h1>TRiage</h1><p>${title}</p><small>${detail}</small><img class="screen" src="${shot(img)}" alt="Release dashboard"></section>`
      : `<section class="${img ? "" : "result"}"><small>${label}</small><h1>${title}</h1>${img ? `<div class="row"><img class="screen" src="${shot(img)}" alt="${label} in the sample workspace"><p>${detail}</p></div>` : `<strong>71 / 72</strong><p>${detail}</p>`}<footer>${i + 1} &nbsp; &nbsp; ${img ? "TRiage sample workspace" : "TRiage held-out evaluation, 22 December 2026, commit fb3f71d"}</footer></section>`,
  )
  .join("");
const html =
  style +
  markup +
  `<script>function fit(){document.documentElement.style.setProperty('--scale',Math.min(innerWidth/1440,innerHeight/810))}onresize=fit;fit();onkeydown=e=>{if(['ArrowRight','ArrowLeft'].includes(e.key))scrollBy(0,(e.key==='ArrowRight'?1:-1)*810*parseFloat(document.documentElement.style.getPropertyValue('--scale')))}</script>`;
writeFileSync(join(out, "pitch.html"), html);
writeFileSync(join(temp, "voice.json"), JSON.stringify(slides.map((s) => s[4])));
const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 810 } });
  await page.setContent(html);
  await page.pdf({ path: join(out, "pitch.pdf"), printBackground: true, preferCSSPageSize: true });
  for (const [i, section] of (await page.locator("section").all()).entries()) {
    const fits = await section.evaluate((el) =>
      [...el.querySelectorAll("h1,p,.screen")].every(
        (x) => x.getBoundingClientRect().bottom - el.getBoundingClientRect().top < 775,
      ),
    );
    if (!fits) throw Error("Slide exceeds canvas " + i);
    await section.screenshot({ path: join(temp, i + ".png") });
  }
  const rows = [
    [
      "Transport risk",
      "Early warnings and impact analysis",
      "Target checks show affected code and predict import return codes.",
    ],
    [
      "Release drift",
      "Retrofit and template protection",
      "Compare three ABAP versions and syntax-check merge suggestions.",
    ],
    [
      "Deployment",
      "Pipelines across SAP technologies",
      "Simulate the import order and recover interrupted workflows.",
    ],
    [
      "Audit",
      "Change controls and signatures",
      "Test policies and verify signed evidence with an audit key.",
    ],
    [
      "Testing",
      "Regression tests and tool integration",
      "Select affected tests and check the generated cases.",
    ],
    ["Integration", "CPI rules and recovery", "Compare iFlows and check OData and MTA compatibility."],
    ["Visibility", "Release dashboards", "Track drift and deployment outcomes by system."],
    ["ChaRM transition", "Cloud ALM integration", "Map an exported change file and preview the import."],
    ["Clean core", "ATC integration", "Grade objects against SAP’s catalog and check suggested edits."],
    ["Incidents", "Backup and rollback", "Trace dump spikes to a change and review its risk score."],
    ["AI review", "Agentic DevOps", "Inspect tool calls and citations behind each finding."],
  ];
  await page.setContent(
    style +
      `<style>@page{size:A4;margin:0}body{background:white;padding:46px;font-size:14px;line-height:1.32}h1{font-size:33px;margin:14px 0}p{font-size:16px;margin-bottom:18px}table{border-collapse:collapse;width:100%}td,th{padding:10px 6px;border-bottom:1px solid #a5b4b8;text-align:left;vertical-align:top}th{color:#006b55}td:first-child{font-weight:bold;width:21%}td:nth-child(2){width:30%}aside{margin-top:20px;font-size:12px}</style><small>TRiage for ReleaseOwl</small><h1>Evidence for SAP release decisions</h1><p>In a read-only pilot, compare the checks below with a release manager’s assessment of historical changes. Keep production approval with the customer.</p><table><thead><tr><th>Risk or task</th><th>ReleaseOwl focus</th><th>What to test in TRiage</th></tr></thead><tbody>${rows.map((r) => "<tr>" + r.map((c) => "<td>" + c + "</td>").join("") + "</tr>").join("")}</tbody></table><aside>Scope comes from the TRiage build plan, Part A. This independent proposal does not imply a partnership. On the sealed benchmark TRiage missed one of 72 blockers. Production promotion remains on hold.</aside>`,
  );
  await page.pdf({ path: join(out, "releaseowl.pdf"), preferCSSPageSize: true, printBackground: true });
  await page.setViewportSize({ width: 1200, height: 630 });
  for (const [id, caption] of [
    ["change-light", "Why did this SAP transport fail?"],
    ["release-light", "Which transport should go first?"],
    ["release-dark", "Can the release move forward?"],
  ]) {
    await page.setContent(
      style +
        `<style>body{background:#0b2636;color:white;padding:105px 58px;width:1200px;height:630px;overflow:hidden}h1{max-width:395px;margin-top:55px;font-size:56px}img{position:absolute;left:484px;top:102px;width:664px;border:9px solid #253f53;border-radius:14px}small{color:#74e5c1}</style><small>TRiage</small><h1>${caption}</h1><img src="${shot(id)}" alt="TRiage demo">`,
    );
    await page.screenshot({ path: join(out, id + ".png") });
  }
} finally {
  await browser.close();
}
