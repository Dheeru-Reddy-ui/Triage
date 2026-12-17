import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { DiffWithFindings, EvidenceDrawer, FindingList, type ReviewOutcome, type Selected } from "../src";
import { HERO_REVIEW, NEEDS_HUMAN_REVIEW, OFFLINE_REVIEW, PASS_REVIEW } from "./review-data";

const meta = {
  title: "Review/Findings",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

/** The diff, the findings list and the evidence drawer, wired the way the review screen wires them. */
function Review({ outcome, open }: { outcome: ReviewOutcome; open?: Selected }) {
  const [selected, setSelected] = useState<Selected | undefined>(open);
  const diff = outcome.diffs[0];
  return (
    <div className="grid max-w-5xl gap-4 md:grid-cols-[minmax(0,1fr)_18rem]">
      {diff ? <DiffWithFindings outcome={outcome} diff={diff} onSelect={setSelected} /> : null}
      <FindingList outcome={outcome} selected={selected} onSelect={setSelected} />
      <EvidenceDrawer outcome={outcome} selected={selected} onClose={() => setSelected(undefined)} />
    </div>
  );
}

export const Blocked: Story = { render: () => <Review outcome={HERO_REVIEW} /> };
export const NeedsAHuman: Story = { render: () => <Review outcome={NEEDS_HUMAN_REVIEW} /> };
export const NoFindings: Story = {
  render: () => <Review outcome={{ ...PASS_REVIEW, ai: OFFLINE_REVIEW.ai, flags: [] }} />,
};
export const AiUnavailable: Story = { render: () => <Review outcome={OFFLINE_REVIEW} /> };
/** The drawer open on a deterministic finding: the cited line in its code. */
export const EvidenceForACheck: Story = {
  render: () => <Review outcome={HERO_REVIEW} open={{ kind: "gate", index: 0 }} />,
};
/** The drawer open on an AI finding: the citation the validator re-read. */
export const EvidenceForTheAgent: Story = {
  render: () => <Review outcome={HERO_REVIEW} open={{ kind: "ai", index: 0 }} />,
};
