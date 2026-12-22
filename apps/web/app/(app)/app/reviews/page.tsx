import {
  Card,
  CardContent,
  StatusPill,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@triage/ui";
import type { Metadata } from "next";
import { connection } from "next/server";
import { LocalTime } from "@/components/local-time";
import { apiJson } from "@/lib/server-api";

export const metadata: Metadata = { title: "Reviews · TRiage" };

interface Summary {
  id: string;
  change: string;
  target: string;
  decision: "PASS" | "WARN" | "BLOCK";
  needsHuman: boolean;
  provider: string | null;
  model: string | null;
  via: string;
  createdAt: string;
}

export default async function ReviewsPage() {
  await connection();
  const r = await apiJson<{ reviews: Summary[] }>("/v1/reviews?limit=100");
  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-4 py-6 md:px-6 md:py-8">
      <h1 className="text-2xl font-semibold tracking-tight">Reviews</h1>
      <Card>
        <CardContent className="px-0">
          {!r ? (
            <p className="px-6 py-4 text-sm text-ink-muted">Reviews can't be loaded right now.</p>
          ) : r.reviews.length === 0 ? (
            <p className="px-6 py-4 text-sm text-ink-muted">
              No reviews yet.{" "}
              <a className="text-accent-text underline" href="/app/changes">
                Pick a change
              </a>{" "}
              to run the first one.
            </p>
          ) : (
            <Table label="Reviews">
              <TableHeader>
                <TableRow>
                  <TableHead>When</TableHead>
                  <TableHead>Change</TableHead>
                  <TableHead>Decision</TableHead>
                  <TableHead>Explained by</TableHead>
                  <TableHead>From</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {r.reviews.map((x) => (
                  <TableRow key={x.id}>
                    <TableCell className="whitespace-nowrap text-xs">
                      <LocalTime iso={x.createdAt} />
                    </TableCell>
                    <TableCell className="font-mono">
                      <a
                        data-nav-item
                        className="rounded-sm text-accent-text hover:underline"
                        href={
                          x.via === "bridge"
                            ? `/app/evals?review=${x.id}#bridge`
                            : `/app/changes/${x.change}?target=${x.target}&review=${x.id}`
                        }
                      >
                        {x.change}
                      </a>{" "}
                      <span className="text-xs text-ink-subtle">to {x.target}</span>
                    </TableCell>
                    <TableCell>
                      <StatusPill decision={x.decision} needsHuman={x.needsHuman} />
                    </TableCell>
                    <TableCell className="text-xs">
                      {x.model ? `${x.model} (${x.provider})` : "rules only"}
                    </TableCell>
                    <TableCell className="text-xs">{x.via}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
