import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@triage/ui";
import type { Metadata } from "next";
import { connection } from "next/server";
import { fetchChanges } from "@/lib/api";

export const metadata: Metadata = { title: "Changes · TRiage" };

export default async function ChangesPage() {
  await connection();
  const list = await fetchChanges();
  const prd = list?.systems.find((s) => s.role === "PRD");
  return (
    <main className="mx-auto flex max-w-5xl flex-col gap-6 px-6 py-10">
      <h1 className="text-2xl font-semibold tracking-tight">Changes</h1>
      <Card>
        <CardHeader>
          <CardTitle>Demo landscape{prd ? ` · reviews run against ${prd.sid} (production)` : ""}</CardTitle>
        </CardHeader>
        <CardContent className="px-0">
          {list ? (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Change</TableHead>
                  <TableHead>Description</TableHead>
                  <TableHead>Author</TableHead>
                  <TableHead>Objects</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {list.changes.map((c) => (
                  <TableRow key={c.id}>
                    <TableCell className="font-mono">
                      <a
                        className="text-accent-text hover:underline"
                        href={`/app/changes/${c.id}${prd ? `?target=${prd.sid}` : ""}`}
                      >
                        {c.id}
                      </a>
                    </TableCell>
                    <TableCell>{c.description}</TableCell>
                    <TableCell>{c.author}</TableCell>
                    <TableCell className="font-mono text-xs">{c.objects.join(", ")}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <p className="px-5 text-sm text-ink-muted">The TRiage API is not reachable.</p>
          )}
        </CardContent>
      </Card>
    </main>
  );
}
