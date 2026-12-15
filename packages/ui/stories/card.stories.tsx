import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  StatusPill,
} from "../src";

const meta = { title: "Primitives/Card", component: Card } satisfies Meta<typeof Card>;
export default meta;
type Story = StoryObj<typeof meta>;

/** A first sketch of the verdict card on the hero screen (P4 builds the real one). */
export const VerdictSketch: Story = {
  render: () => (
    <Card className="max-w-xl">
      <CardHeader>
        <div className="flex items-center justify-between gap-3">
          <CardTitle>K4DK900231 into K4P</CardTitle>
          <StatusPill decision="BLOCK" />
        </div>
        <CardDescription>
          Pricing: apply customer discount in ZCL_SD_PRICING · Priya · SD-1182
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3 text-sm">
        <p>
          Line 14 calls <code className="font-mono text-xs">ZCL_SD_PRICING=&gt;GET_DISCOUNT_RATE</code>, which
          only exists in K4DK900224. That transport isn't imported into K4P yet.
        </p>
        <div className="flex flex-wrap gap-2">
          <Badge tone="block">Missing dependency</Badge>
          <Badge tone="accent">Rule: deterministic</Badge>
          <Badge tone="outline">Risk 0.81 (0.72–0.88)</Badge>
        </div>
      </CardContent>
      <CardFooter>
        <Button size="sm">Move K4DK900224 ahead</Button>
        <Button size="sm" variant="ghost">
          Show evidence
        </Button>
      </CardFooter>
    </Card>
  ),
};
