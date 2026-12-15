import type { Meta, StoryObj } from "@storybook/react-vite";
import { Badge } from "../src";

const meta = {
  title: "Primitives/Badge",
  component: Badge,
  args: { children: "Clean core C", tone: "warn" },
  argTypes: {
    tone: { control: "inline-radio", options: ["neutral", "accent", "pass", "warn", "block", "outline"] },
  },
} satisfies Meta<typeof Badge>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Playground: Story = {};

export const Tones: Story = {
  render: () => (
    <div className="flex flex-wrap gap-2">
      <Badge>transport</Badge>
      <Badge tone="accent">AI: verified</Badge>
      <Badge tone="pass">Clean core A</Badge>
      <Badge tone="warn">Clean core C</Badge>
      <Badge tone="block">Missing dependency</Badge>
      <Badge tone="outline">K4Q</Badge>
    </div>
  ),
};
