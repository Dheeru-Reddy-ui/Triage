import "@fontsource-variable/inter";
import "@fontsource-variable/roboto-mono";
import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: "TRiage: the agentic release gate for SAP",
  description:
    "Deterministic checks decide every SAP transport. AI explains, adds verified findings, and never lowers a decision.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-dvh bg-canvas font-sans text-ink antialiased">{children}</body>
    </html>
  );
}
