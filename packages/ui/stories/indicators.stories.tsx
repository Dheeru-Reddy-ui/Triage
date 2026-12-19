import type { Meta, StoryObj } from "@storybook/react-vite";
import { ApprovalSignature, CleanCoreBadge, QuotaMeter, RiskBadge } from "../src";

const meta = { title: "Indicators" } satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

/** Until the risk model (P14) scores a change, the badge says so instead of showing a number. */
export const Risk: Story = {
  render: () => (
    <div className="flex flex-wrap gap-2">
      <RiskBadge />
      <RiskBadge risk={{ p: 0.06, lower: 0.02, upper: 0.12 }} />
      <RiskBadge risk={{ p: 0.31, lower: 0.2, upper: 0.44 }} />
      <RiskBadge risk={{ p: 0.81, lower: 0.7, upper: 0.9 }} />
    </div>
  ),
};

/** Clean-core levels arrive with the advisor (P10); until then a change is "not rated". */
export const CleanCore: Story = {
  render: () => (
    <div className="flex flex-wrap gap-2">
      <CleanCoreBadge />
      <CleanCoreBadge level="A" />
      <CleanCoreBadge level="B" />
      <CleanCoreBadge level="C" />
      <CleanCoreBadge level="D" />
      <CleanCoreBadge level="C" compact />
    </div>
  ),
};

export const Quota: Story = {
  render: () => (
    <div className="flex max-w-md flex-col gap-5">
      <QuotaMeter label="AI reviews today, shared key" used={1} limit={20} note="Resets at 00:00 UTC." />
      <QuotaMeter label="AI reviews today, shared key" used={18} limit={20} note="Resets at 00:00 UTC." />
      <QuotaMeter
        label="AI reviews today, shared key"
        used={20}
        limit={20}
        note="Past the limit, the rules still decide and the AI waits."
      />
      <QuotaMeter label="Your groq key, today" used={312} note="The provider doesn't report a daily limit." />
    </div>
  ),
};

export const Approvals: Story = {
  render: () => (
    <div className="flex max-w-md flex-col gap-2">
      <ApprovalSignature state="pending" signature={{ signer: "Sara", role: "QA", method: "passkey" }} />
      <ApprovalSignature
        state="signed"
        signature={{
          signer: "Arjun",
          role: "CAB approver",
          method: "passkey",
          at: "2026-12-17T09:40:00Z",
          manifestHash: "9f2c4e1ab07d5c3e88f1b2a6d4c9e0f7a1b3c5d7e9f0a2b4c6d8e0f1a3b5c7d9",
          verified: true,
        }}
      />
      <ApprovalSignature
        state="signed"
        signature={{ signer: "Meera", role: "Release manager", method: "slack", at: "2026-12-17T09:52:00Z" }}
      />
      <ApprovalSignature
        state="failed"
        signature={{ signer: "Arjun", role: "CAB approver", method: "passkey", verified: false }}
      />
      <ApprovalSignature
        state="signed"
        signature={{ signer: "Sara", role: "QA", method: "app", at: "2026-12-17T10:05:00Z" }}
      />
      <ApprovalSignature
        state="signed"
        signature={{ signer: "Arjun", role: "CAB approver", method: "link", at: "2026-12-17T10:12:00Z" }}
      />
      <ApprovalSignature
        state="rejected"
        signature={{ signer: "Arjun", role: "CAB approver", method: "slack", at: "2026-12-17T10:20:00Z" }}
      />
      <ApprovalSignature state="pending" signature={{ signer: "CAB", role: "CAB approver", method: "app" }} />
    </div>
  ),
};
