import type { Meta, StoryObj } from "@storybook/react-vite";
import { Logo, LogoMark } from "../src";

const meta = { title: "Foundations/Tokens", parameters: { layout: "fullscreen" } } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

const GROUPS: Array<{ name: string; tokens: string[] }> = [
  {
    name: "Neutrals",
    tokens: [
      "canvas",
      "surface",
      "surface-muted",
      "border",
      "control-border",
      "ink",
      "ink-muted",
      "ink-subtle",
    ],
  },
  { name: "Accent", tokens: ["accent", "accent-contrast", "accent-text", "accent-soft", "focus"] },
  { name: "Pass", tokens: ["pass", "pass-soft", "pass-solid", "pass-contrast"] },
  { name: "Warn", tokens: ["warn", "warn-soft", "warn-solid", "warn-contrast"] },
  { name: "Block", tokens: ["block", "block-soft", "block-solid", "block-contrast"] },
];

export const Colours: Story = {
  render: () => (
    <div className="flex flex-col gap-6">
      {GROUPS.map((g) => (
        <section key={g.name} className="flex flex-col gap-2">
          <h2 className="text-sm font-semibold">{g.name}</h2>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-8">
            {g.tokens.map((t) => (
              <figure key={t} className="flex flex-col gap-1">
                <div
                  className="h-12 rounded-md border border-border"
                  style={{ background: `var(--tr-${t})` }}
                  aria-hidden="true"
                />
                <figcaption className="font-mono text-xs text-ink-muted">{t}</figcaption>
              </figure>
            ))}
          </div>
        </section>
      ))}
    </div>
  ),
};

export const Type: Story = {
  render: () => (
    <div className="flex flex-col gap-3">
      <p className="text-2xl font-semibold tracking-tight">32 · The agentic release gate for SAP</p>
      <p className="text-xl font-semibold">24 · Release R-2026.12</p>
      <p className="text-lg font-medium">20 · K4DK900231 is blocked</p>
      <p className="text-base">16 · Line 14 calls a method that ships in an unimported transport.</p>
      <p className="text-sm text-ink-muted">14 · Priya · SD-1182 · 4 objects</p>
      <p className="text-xs text-ink-subtle">12 · Reviewed by the rules engine in 41 ms</p>
      <pre className="rounded-md bg-surface-muted p-3 font-mono text-sm">
        {"lv_rate = zcl_sd_pricing=>get_discount_rate( iv_kunnr = ls_order-kunnr )."}
      </pre>
    </div>
  ),
};

export const Spacing: Story = {
  render: () => (
    <div className="flex flex-col gap-2">
      {[1, 2, 3, 4, 6, 8, 12, 16].map((n) => (
        <div key={n} className="flex items-center gap-3">
          <span className="w-16 font-mono text-xs text-ink-muted">{n * 4}px</span>
          <div className="h-3 rounded-sm bg-accent" style={{ width: `${n * 4}px` }} />
        </div>
      ))}
    </div>
  ),
};

export const Brand: Story = {
  render: () => (
    <div className="flex items-center gap-8">
      <LogoMark className="size-16" />
      <Logo />
    </div>
  ),
};
