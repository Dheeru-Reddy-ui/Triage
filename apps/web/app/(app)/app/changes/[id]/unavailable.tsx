import { RetryingNotice } from "@/components/retrying-notice";

const SAYS = {
  busy: (id: string) => `TRiage is busy and didn't read ${id} in time.`,
  unreachable: () => "The TRiage API isn't answering right now.",
  failed: (id: string) => `${id} didn't load.`,
} as const;

/** A change that didn't load because the API was busy or away, not because it doesn't exist. */
export function ChangeUnavailable({ id, reason }: { id: string; reason: keyof typeof SAYS }) {
  return <RetryingNotice>{SAYS[reason](id)}</RetryingNotice>;
}
