import type { ReactNode } from "react";
export function Guide({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="mx-auto max-w-4xl px-6 py-12 leading-7">
      <nav
        aria-label="Public pages"
        className="flex flex-wrap gap-5 border-b border-border pb-6 text-sm font-medium"
      >
        {[
          ["/", "TRiage"],
          ["/docs", "Docs"],
          ["/reference", "API reference"],
          ["/evals", "Evaluations"],
          ["/changelog", "Changelog"],
          ["/status", "Status"],
        ].map(([href, name]) => (
          <a key={href} href={href} className="hover:underline">
            {name}
          </a>
        ))}
      </nav>
      <h1 className="mt-10 mb-8 text-3xl font-semibold tracking-tight">{title}</h1>
      <div className="space-y-5 [&_h2]:pt-3 [&_h2]:text-xl [&_h2]:font-semibold [&_a]:underline [&_a]:underline-offset-4 [&_code]:break-words">
        {children}
      </div>
    </main>
  );
}
