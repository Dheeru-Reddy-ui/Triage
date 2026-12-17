import type { Metadata } from "next";
import { Suspense } from "react";
import { ChangesTable } from "./changes-table";

export const metadata: Metadata = { title: "Changes · TRiage" };

export default function ChangesPage() {
  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-4 px-4 py-6 md:px-6 md:py-8">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">Changes</h1>
        <p className="text-sm text-ink-muted">
          Every transport in the landscape and what its last review decided. Open one to review it against the
          system it is about to land in.
        </p>
      </div>
      <Suspense>
        <ChangesTable />
      </Suspense>
    </div>
  );
}
