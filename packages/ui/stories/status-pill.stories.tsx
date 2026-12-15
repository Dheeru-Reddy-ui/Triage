import type { Meta, StoryObj } from "@storybook/react-vite";
import { StatusPill } from "../src";

const meta = {
  title: "TRiage/StatusPill",
  component: StatusPill,
  args: { decision: "BLOCK", variant: "soft", size: "md", needsHuman: false },
  argTypes: { decision: { control: "inline-radio", options: ["PASS", "WARN", "BLOCK"] } },
} satisfies Meta<typeof StatusPill>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Playground: Story = {};

export const AllDecisions: Story = {
  render: () => (
    <div className="flex flex-col gap-4">
      {(["soft", "solid"] as const).map((variant) => (
        <div key={variant} className="flex flex-wrap items-center gap-3">
          <span className="w-12 text-xs text-ink-subtle">{variant}</span>
          <StatusPill decision="PASS" variant={variant} />
          <StatusPill decision="WARN" variant={variant} />
          <StatusPill decision="BLOCK" variant={variant} />
          <StatusPill decision="WARN" variant={variant} needsHuman />
          <StatusPill decision="BLOCK" variant={variant} size="sm" />
        </div>
      ))}
    </div>
  ),
};
