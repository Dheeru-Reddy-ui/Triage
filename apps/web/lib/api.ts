/** Server-side reads from the TRiage API, as the signed-in visitor. */
import { apiJson } from "./server-api";
import type { ChangeDetail, ChangeList } from "./types";

export { apiBase } from "./server-api";
export type { ChangeList } from "./types";

export function fetchChanges(target?: string): Promise<ChangeList | undefined> {
  return apiJson<ChangeList>(`/v1/changes${target ? `?target=${encodeURIComponent(target)}` : ""}`);
}

export function fetchChange(id: string, target?: string): Promise<ChangeDetail | undefined> {
  // The blast radius needs the target's code loaded: up to ~15 s for the first read after the API starts.
  return apiJson<ChangeDetail>(
    `/v1/changes/${encodeURIComponent(id)}${target ? `?target=${encodeURIComponent(target)}` : ""}`,
    20_000,
  );
}
