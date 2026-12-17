import type { Meta, StoryObj } from "@storybook/react-vite";
import { TraceFeed } from "../src";
import { ERROR_TRACE, HERO_TRACE, OFFLINE_TRACE, STREAMING_TRACE } from "./review-data";

const meta = {
  title: "Review/TraceFeed",
  component: TraceFeed,
  decorators: [
    (Story) => (
      <div className="max-w-sm">
        <Story />
      </div>
    ),
  ],
  args: { items: HERO_TRACE, state: "done" },
} satisfies Meta<typeof TraceFeed>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Empty: Story = { args: { items: [], state: "empty" } };
export const Loading: Story = { args: { items: [], state: "loading" } };
export const Streaming: Story = { args: { items: STREAMING_TRACE, state: "streaming" } };
export const Done: Story = {};
export const AiUnavailable: Story = { args: { items: OFFLINE_TRACE } };
export const Failed: Story = { args: { items: ERROR_TRACE, state: "error" } };
