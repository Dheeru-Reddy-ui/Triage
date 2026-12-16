import type { ProviderDef } from "./roles";

/**
 * Data-handling modes (plan D.7). Each workspace chooses where its code may go; the router checks
 * the mode before every call, and the trace records which provider saw the request.
 *
 * - public: any provider (the seeded demo, open-source code)
 * - trusted: providers whose terms don't allow training on requests, optionally only an approved list
 * - local: nothing leaves the machine (Ollama)
 */
export type DataMode = "public" | "trusted" | "local";

export const DATA_MODES: readonly DataMode[] = ["public", "trusted", "local"];

/** Why a provider may not see this workspace's data, or undefined when it may. */
export function modeBlocks(
  p: ProviderDef,
  mode: DataMode,
  approved?: ReadonlySet<string>,
): string | undefined {
  if (mode === "local") return p.local ? undefined : "local-only mode: code stays on this machine";
  if (mode === "trusted") {
    if (p.trains !== false) return `trusted mode: ${p.name} may train on requests (${String(p.trains)})`;
    if (approved && !approved.has(p.name)) return `trusted mode: ${p.name} is not on the approved list`;
  }
  return undefined;
}
