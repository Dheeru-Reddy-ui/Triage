import type { Meta, StoryObj } from "@storybook/react-vite";
import { Play, ShieldCheck } from "lucide-react";
import { Button } from "../src";

const meta = {
  title: "Primitives/Button",
  component: Button,
  args: { children: "Approve release", variant: "primary", size: "md" },
  argTypes: {
    variant: { control: "inline-radio", options: ["primary", "secondary", "ghost", "danger"] },
    size: { control: "inline-radio", options: ["sm", "md", "lg"] },
  },
} satisfies Meta<typeof Button>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Playground: Story = {};

export const Variants: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-3">
      <Button>
        <ShieldCheck aria-hidden="true" />
        Approve with passkey
      </Button>
      <Button variant="secondary">
        <Play aria-hidden="true" />
        Run what-if
      </Button>
      <Button variant="ghost">Show evidence</Button>
      <Button variant="danger">Roll back to version 2</Button>
      <Button disabled>Deploying…</Button>
    </div>
  ),
};

export const Sizes: Story = {
  render: () => (
    <div className="flex items-center gap-3">
      <Button size="sm">Small</Button>
      <Button size="md">Medium</Button>
      <Button size="lg">Try the live demo</Button>
    </div>
  ),
};
