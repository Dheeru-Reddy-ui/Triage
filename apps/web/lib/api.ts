/** Server-side reads from the TRiage API, as the signed-in visitor. */
import { type ApiRead, apiJson, apiRead } from "./server-api";
import type { ChangeDetail, ChangeList } from "./types";

export { apiBase } from "./server-api";
export type { ChangeList } from "./types";

export function fetchChanges(target?: string): Promise<ChangeList | undefined> {
  return apiJson<ChangeList>(`/v1/changes${target ? `?target=${encodeURIComponent(target)}` : ""}`);
}

export function fetchChange(id: string, target?: string): Promise<ApiRead<ChangeDetail>> {
  // The API answers at once even while the target's code loads (the blast radius comes later), so a
  // read that fails says why: a 404 is an unknown change, anything else a busy or unreachable API.
  return apiRead<ChangeDetail>(
    `/v1/changes/${encodeURIComponent(id)}${target ? `?target=${encodeURIComponent(target)}` : ""}`,
  );
}
