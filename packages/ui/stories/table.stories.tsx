import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  StatusPill,
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../src";
import { DEMO_CHANGES } from "./demo-data";

const meta = { title: "Primitives/Table", component: Table } satisfies Meta<typeof Table>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Changes: Story = {
  render: () => (
    <Table>
      <TableCaption>Release R-2026.12 · 5 of 12 changes</TableCaption>
      <TableHeader>
        <TableRow>
          <TableHead>Transport</TableHead>
          <TableHead>Change</TableHead>
          <TableHead>Owner</TableHead>
          <TableHead className="text-right">Risk</TableHead>
          <TableHead>Decision</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {DEMO_CHANGES.map((c) => (
          <TableRow key={c.id} aria-selected={c.id === "K4DK900231"}>
            <TableCell className="font-mono text-xs">{c.id}</TableCell>
            <TableCell>{c.title}</TableCell>
            <TableCell className="text-ink-muted">{c.owner}</TableCell>
            <TableCell className="text-right tabular-nums">{c.risk.toFixed(2)}</TableCell>
            <TableCell>
              <StatusPill decision={c.decision} needsHuman={c.needsHuman ?? false} size="sm" />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  ),
};

export const Empty: Story = {
  render: () => (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Transport</TableHead>
          <TableHead>Decision</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        <TableRow>
          <TableCell colSpan={2} className="py-8 text-center text-ink-muted">
            No changes match these filters.
          </TableCell>
        </TableRow>
      </TableBody>
    </Table>
  ),
};
