"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NuqsAdapter } from "nuqs/adapters/next/app";
import { type ReactNode, useState } from "react";
import { Toaster } from "sonner";

/** The signed-in app's client state: server data (TanStack Query), URL state (nuqs) and toasts. */
export function Providers({ children }: { children: ReactNode }) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: { staleTime: 15_000, refetchOnWindowFocus: false, retry: 1 },
        },
      }),
  );
  return (
    <QueryClientProvider client={client}>
      <NuqsAdapter>{children}</NuqsAdapter>
      <Toaster
        position="bottom-right"
        closeButton
        // Sonner's colours, from TRiage's tokens, so toasts follow the theme.
        style={
          {
            "--normal-bg": "var(--tr-surface)",
            "--normal-text": "var(--tr-ink)",
            "--normal-border": "var(--tr-border)",
          } as React.CSSProperties
        }
      />
    </QueryClientProvider>
  );
}
