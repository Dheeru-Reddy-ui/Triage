import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button, EmptyState, ErrorState, Panel, PanelBoundary, Skeleton, SkeletonLines } from "../src";

const meta = { title: "States" } satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

export const Loading: Story = {
  render: () => (
    <div className="flex max-w-xl flex-col gap-4">
      <Skeleton className="h-8 w-48" label="Loading the title" />
      <SkeletonLines lines={4} label="Loading the review" />
    </div>
  ),
};

export const Empty: Story = {
  render: () => (
    <div className="max-w-xl">
      <EmptyState title="No drift" action={<Button variant="secondary">Open the landscape</Button>}>
        Every system holds what its route says it should.
      </EmptyState>
    </div>
  ),
};

export const Failed: Story = {
  render: () => (
    <div className="max-w-xl">
      <ErrorState message="the API answered 503" onRetry={() => {}} />
    </div>
  ),
};

function Broken(): never {
  throw new Error("the chart's data had no weeks");
}

/** A render error stays in its panel, with a retry; the rest of the page keeps working. */
export const PanelWithAnError: Story = {
  render: () => (
    <div className="grid max-w-3xl gap-4 md:grid-cols-2">
      <Panel id="ok" title="Delivery">
        <p className="text-sm">Deployments, lead time and failed imports.</p>
      </Panel>
      <Panel id="broken" title="Deployments per week">
        <PanelBoundary title="Deployments per week">
          <Broken />
        </PanelBoundary>
      </Panel>
    </div>
  ),
};

export const PanelRefreshing: Story = {
  render: () => (
    <div className="max-w-xl">
      <Panel id="busy" title="Ready for K4P?" busy>
        <p className="text-sm">The previous numbers stay while new ones load.</p>
      </Panel>
    </div>
  ),
};
