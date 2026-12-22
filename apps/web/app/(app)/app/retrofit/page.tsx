import type { Metadata } from "next";
import { Studio } from "./studio";
export const metadata: Metadata = { title: "Retrofit Studio · TRiage" };
export default function RetrofitPage() {
  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-5 px-4 py-6 md:px-6 md:py-8">
      <header className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">Retrofit Studio</h1>
        <p className="max-w-3xl text-sm text-ink-muted">
          Bring maintenance fixes from QA or production into the next release. Merges update this workspace’s
          simulated project only.
        </p>
      </header>
      <Studio />
    </div>
  );
}
