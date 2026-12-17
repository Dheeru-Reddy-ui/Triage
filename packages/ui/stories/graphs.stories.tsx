import type { Meta, StoryObj } from "@storybook/react-vite";
import { FlowGraph, PlanGraph } from "../src/graph";

const meta = { title: "Graphs", parameters: { layout: "fullscreen" } } satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

/** The demo release: the method, the report that calls it, and an unrelated change. */
export const ReleasePlan: Story = {
  render: () => (
    <div className="max-w-3xl">
      <PlanGraph
        changes={[
          {
            id: "K4DK900224",
            description: "Pricing: campaign discount method",
            requested: true,
            latest: { decision: "PASS", needsHuman: false },
          },
          {
            id: "K4DK900231",
            description: "Pricing report: apply campaign discounts",
            requested: true,
            latest: { decision: "BLOCK", needsHuman: false },
          },
          { id: "K4DK900240", description: "Discount run: performance tuning", requested: true },
        ]}
        edges={[
          {
            from: "K4DK900224",
            to: "K4DK900231",
            reason: "dependency",
            object: "CLAS:ZCL_SD_PRICING",
            detail: "APPLY_CAMPAIGN ships with K4DK900224",
          },
        ]}
      />
    </div>
  ),
};

/** A change the release did not ask for, which the planner added because another one needs it. */
export const PlannerAddedAChange: Story = {
  render: () => (
    <div className="max-w-3xl">
      <PlanGraph
        changes={[
          { id: "K4DK900224", description: "Pricing: campaign discount method", requested: false },
          {
            id: "K4DK900231",
            description: "Pricing report: apply campaign discounts",
            requested: true,
            latest: { decision: "BLOCK", needsHuman: false },
          },
        ]}
        edges={[
          {
            from: "K4DK900224",
            to: "K4DK900231",
            reason: "dependency",
            object: "CLAS:ZCL_SD_PRICING",
            detail: "APPLY_CAMPAIGN ships with K4DK900224",
          },
        ]}
      />
    </div>
  ),
};

/** The blast radius of the hero change in production. */
export const BlastRadius: Story = {
  render: () => (
    <div className="max-w-2xl">
      <FlowGraph
        label="What uses the objects of this change in K4P: an arrow points from an object to what calls it"
        height={220}
        nodes={[
          {
            id: "PROG:ZR_SD_PRICING",
            title: "PROG:ZR_SD_PRICING",
            subtitle: "changed by this transport",
            tone: "accent",
          },
          {
            id: "TRAN:ZSD_PRICING",
            title: "TRAN:ZSD_PRICING",
            subtitle: "entry point: transaction",
            tone: "warn",
          },
        ]}
        edges={[{ from: "PROG:ZR_SD_PRICING", to: "TRAN:ZSD_PRICING" }]}
      />
    </div>
  ),
};
