/** Seeded demo data from the hero release (plan B.2), so stories never show lorem ipsum. */
import type { Decision } from "../src";

export interface DemoChange {
  id: string;
  title: string;
  owner: string;
  ticket: string;
  decision: Decision;
  needsHuman?: boolean;
  risk: number;
  objects: number;
}

export const DEMO_CHANGES: DemoChange[] = [
  {
    id: "K4DK900231",
    title: "Pricing: apply customer discount in ZCL_SD_PRICING",
    owner: "Priya",
    ticket: "SD-1182",
    decision: "BLOCK",
    risk: 0.81,
    objects: 4,
  },
  {
    id: "K4DK900224",
    title: "Pricing: add GET_DISCOUNT_RATE helper",
    owner: "Priya",
    ticket: "SD-1182",
    decision: "PASS",
    risk: 0.12,
    objects: 2,
  },
  {
    id: "K4DK900238",
    title: "Customizing: discount condition 0.05 to 0.50",
    owner: "Marco",
    ticket: "SD-1190",
    decision: "WARN",
    risk: 0.47,
    objects: 1,
  },
  {
    id: "K4DK900241",
    title: "Reporting: open items read from BSEG",
    owner: "Lena",
    ticket: "FI-402",
    decision: "WARN",
    needsHuman: true,
    risk: 0.39,
    objects: 3,
  },
  {
    id: "K4DK900245",
    title: "Order import: tidy log messages",
    owner: "Tom",
    ticket: "SD-1201",
    decision: "PASS",
    risk: 0.05,
    objects: 1,
  },
];
