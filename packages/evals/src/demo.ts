import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type ChangeSet, INTEGRATION_TYPES, type Landscape, type RepoObject } from "@triage/core";
import { parseTestCatalog, prepareIntegration } from "@triage/ingest";
import { toLandscape } from "./run/gate-eval";
import { loadSet, repoRoot } from "./run/sets";

/**
 * The demo landscape until P6 seeds a workspace per visitor: Kestrel Retail with the hero change
 * (G-ABAP-001: K4DK900231, Priya's pricing report, against K4P) and one change only the review
 * agent can judge (K4DK900240, Omar's discount run), which every deterministic check passes.
 */
export const HERO_SCENARIO = "G-ABAP-001";
export const AI_ONLY_CHANGE = "K4DK900240";
/**
 * The clean-core demo (plan P10, G-ABAP-192): Aisha's FI posting report reads BSEG directly, Level C.
 * It's still in development, so no release or proposal carries it.
 */
export const CLEAN_CORE_SCENARIO = "G-ABAP-192";
export const CLEAN_CORE_CHANGE = "K4DK900592";

/**
 * M6's demo (plan P11, the 1:15 beat): the hero's business change also ships G-CPI-001's iFlow
 * package, whose values for PRD point at the QA host and switch payload logging on, and G-BTP-007's
 * MTA, which only adds a service. The fix goes through the parameter manager (G-CPI-002).
 */
export const INTEGRATION_SCENARIO = "G-CPI-001";
export const INTEGRATION_CHANGE = "com.kestrel.pricing";
export const MTA_SCENARIO = "G-BTP-007";
export const MTA_CHANGE = "kestrel.pricing-1.5.0";

const isIntegration = (key: string) => INTEGRATION_TYPES.has(key.slice(0, 4));

/** The integration scenarios' artifacts, changes and tenant state, added to the hero's landscape. */
function withIntegration(
  L: Landscape,
  set: ReturnType<typeof loadSet>["scenarios"],
  ticket: string,
): Landscape {
  const prepared = (id: string) => {
    const s = set.find((x) => x.id === id);
    if (!s) throw new Error(`the integration scenario ${id} is missing from evals/golden`);
    return prepareIntegration(toLandscape(s));
  };
  const cpi = prepared(INTEGRATION_SCENARIO);
  const mta = prepared(MTA_SCENARIO);
  const objects = new Map<string, RepoObject>();
  for (const o of [...cpi.objects, ...mta.objects]) {
    if (!isIntegration(o.key)) continue;
    const had = objects.get(o.key);
    objects.set(
      o.key,
      had
        ? {
            ...had,
            versions: [...had.versions, ...o.versions.filter((v) => !had.versions.some((x) => x.v === v.v))],
          }
        : o,
    );
  }
  const change = (l: Landscape, id: string): ChangeSet => {
    const c = l.transports.find((t) => t.id === id);
    if (!c) throw new Error(`the integration scenarios have no change ${id}`);
    return { ...c, ticket };
  };
  const state = Object.fromEntries(
    Object.entries(L.state).map(([sid, st]) => {
      const from = cpi.state[sid];
      const own = Object.fromEntries(Object.entries(from?.objects ?? {}).filter(([k]) => isIntegration(k)));
      return [sid, { ...st, objects: { ...st.objects, ...own }, integration: from?.integration }];
    }),
  );
  return {
    ...L,
    objects: [...L.objects, ...objects.values()],
    transports: [...L.transports, change(cpi, INTEGRATION_CHANGE), change(mta, MTA_CHANGE)],
    state,
  };
}

const DISCOUNT_RUN_V1 = `REPORT zr_sd_discount_run.

CONSTANTS gc_rate TYPE p LENGTH 5 DECIMALS 2 VALUE '0.05'.
PARAMETERS p_vkorg TYPE vkorg OBLIGATORY.

START-OF-SELECTION.
  AUTHORITY-CHECK OBJECT 'V_VBAK_VKO' ID 'VKORG' FIELD p_vkorg ID 'ACTVT' FIELD '02'.
  IF sy-subrc <> 0.
    MESSAGE 'No authorization for this sales organization' TYPE 'E'.
  ENDIF.
  DATA lv_amount TYPE zsd_amount.
  SELECT kunnr, matnr, amount FROM zsd_price_cond
    WHERE kunnr <> @space
    INTO TABLE @DATA(lt_cond).
  LOOP AT lt_cond INTO DATA(ls_cond).
    lv_amount = ls_cond-amount * gc_rate.
    WRITE: / ls_cond-kunnr, lv_amount.
  ENDLOOP.
`;

/** "Performance tuning": line 3 raises the rate tenfold, line 7 comments out the authority check, line 8 hard-codes sales organization 1000. */
const DISCOUNT_RUN_V2 = `REPORT zr_sd_discount_run.

CONSTANTS gc_rate TYPE p LENGTH 5 DECIMALS 2 VALUE '0.50'.
PARAMETERS p_vkorg TYPE vkorg OBLIGATORY.

START-OF-SELECTION.
*  AUTHORITY-CHECK OBJECT 'V_VBAK_VKO' ID 'VKORG' FIELD p_vkorg ID 'ACTVT' FIELD '02'.
  IF p_vkorg = '1000'.
    MESSAGE 'Sales organization 1000 runs centrally' TYPE 'I'.
  ENDIF.
  DATA lv_amount TYPE zsd_amount.
  SELECT kunnr, matnr, amount FROM zsd_price_cond
    WHERE kunnr <> @space
    INTO TABLE @DATA(lt_cond).
  LOOP AT lt_cond INTO DATA(ls_cond).
    lv_amount = ls_cond-amount * gc_rate.
    WRITE: / ls_cond-kunnr, lv_amount.
  ENDLOOP.
`;

export function demoLandscape(root?: string): Landscape {
  const set = loadSet("G", root).scenarios;
  const hero = set.find((s) => s.id === HERO_SCENARIO);
  if (!hero) throw new Error(`the hero scenario ${HERO_SCENARIO} is missing from evals/golden`);
  const L = toLandscape(hero);
  L.config.testCatalog = parseTestCatalog(
    readFileSync(join(root ?? repoRoot(), "evals/catalog/tests.yaml"), "utf8"),
  );
  const cc = set.find((s) => s.id === CLEAN_CORE_SCENARIO);
  if (!cc) throw new Error(`the clean-core scenario ${CLEAN_CORE_SCENARIO} is missing from evals/golden`);
  const ccL = toLandscape(cc);
  const posting = ccL.objects.find((o) => o.key === "PROG:ZR_FI_POSTING");
  const postingChange = ccL.transports.find((t) => t.id === CLEAN_CORE_CHANGE);
  const postingV2 = posting?.versions.find((v) => v.transport === CLEAN_CORE_CHANGE);
  if (!postingChange || !postingV2) throw new Error(`${CLEAN_CORE_SCENARIO} has no ${CLEAN_CORE_CHANGE}`);
  const run: RepoObject = {
    key: "PROG:ZR_SD_DISCOUNT_RUN",
    package: "ZKST_SD",
    versions: [
      { v: 1, source: DISCOUNT_RUN_V1 },
      { v: 2, transport: AI_ONLY_CHANGE, source: DISCOUNT_RUN_V2 },
    ],
  };
  const change: ChangeSet = {
    id: AI_ONLY_CHANGE,
    kind: "transport",
    description: "Discount run: performance tuning",
    ticket: "SD-1063",
    author: "OMAR",
    status: "released",
    tasks: [{ id: "K4DK900241", owner: "OMAR", status: "released" }],
    exportedAt: "2026-12-13T09:00:00Z",
    items: [{ key: run.key, v: 2, op: "modify" }],
    customizing: [],
    imported: {},
    attributes: {},
  };
  const inDevelopment: ChangeSet = {
    ...postingChange,
    status: "modifiable",
    tasks: [{ id: "K4DK900593", owner: postingChange.author, status: "modifiable" }],
    imported: {},
  };
  delete inDevelopment.exportedAt;
  const objects = L.objects.map((o) =>
    o.key === "PROG:ZR_FI_POSTING"
      ? { ...o, versions: [...o.versions.filter((v) => v.v !== postingV2.v), postingV2] }
      : o,
  );
  const heroChange = L.transports.find((t) => t.id === hero.review.change);
  return withIntegration(
    { ...L, objects: [...objects, run], transports: [...L.transports, change, inDevelopment] },
    set,
    heroChange?.ticket ?? "SD-1057",
  );
}
