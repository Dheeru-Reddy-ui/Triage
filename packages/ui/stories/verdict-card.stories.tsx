import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button, VerdictCard } from "../src";
import { HERO_REVIEW, NEEDS_HUMAN_REVIEW, OFFLINE_REVIEW, PASS_REVIEW } from "./review-data";

const meta = {
  title: "Review/VerdictCard",
  component: VerdictCard,
  decorators: [
    (Story) => (
      <div className="max-w-2xl">
        <Story />
      </div>
    ),
  ],
  args: { state: "done", outcome: HERO_REVIEW, onSelect: () => {} },
} satisfies Meta<typeof VerdictCard>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Empty: Story = {
  args: { state: "empty", outcome: undefined, action: <Button>Review against K4P</Button> },
};
export const Loading: Story = { args: { state: "loading", outcome: undefined } };
/** The checks have answered; the agent is still reading. Their decision is the floor. */
export const Streaming: Story = {
  args: { state: "streaming", outcome: undefined, preliminary: { decision: "BLOCK", rc: 8 } },
};
export const Blocked: Story = {};
export const NeedsAHuman: Story = { args: { outcome: NEEDS_HUMAN_REVIEW } };
/** With a risk score, as the risk model (P14) will give it. */
export const PassedWithRisk: Story = {
  args: { outcome: PASS_REVIEW, risk: { p: 0.08, lower: 0.03, upper: 0.15 } },
};
export const AiUnavailable: Story = { args: { outcome: OFFLINE_REVIEW } };
export const Failed: Story = {
  args: { state: "error", outcome: undefined, failure: "the review stream closed before a result" },
};
