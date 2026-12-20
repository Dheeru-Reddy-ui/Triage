/**
 * A change's id from the address. A transport's is upper case (K4DK900231) and may be typed in any
 * case; an iFlow package's or an MTA's (com.kestrel.pricing, kestrel.pricing-1.5.0) is exactly as
 * its owner wrote it.
 */
export function changeId(raw: string): string {
  let id = raw.trim();
  try {
    id = decodeURIComponent(id);
  } catch {
    // Not percent-encoded after all: keep it as it is.
  }
  return /^[A-Z0-9]{3}K\d{6}$/i.test(id) ? id.toUpperCase() : id;
}

/** Where a business change's member opens: an iFlow on its own page, anything else as a change. */
export function memberHref(m: { change: string; kind: string; objects: string[] }, target: string): string {
  const iflow = m.kind === "iflow" ? m.objects.find((o) => o.startsWith("IFLW:")) : undefined;
  const q = `?target=${encodeURIComponent(target)}`;
  return iflow
    ? `/app/integration/iflows/${encodeURIComponent(iflow.slice(5))}${q}`
    : `/app/changes/${encodeURIComponent(m.change)}${q}`;
}

export const KIND_WORDS = { transport: "Transport", iflow: "iFlow package", mta: "MTA" } as const;
export const TYPE_WORDS = { IFLW: "iFlow", MTAR: "MTA", EDMX: "OData contract" } as const;
