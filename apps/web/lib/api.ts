/** Server-side reads from the TRiage API, as the signed-in visitor. */
import { apiJson } from "./server-api";

export { apiBase } from "./server-api";

export interface ChangeList {
  systems: Array<{ sid: string; role: string; client: string }>;
  changes: Array<{
    id: string;
    kind: string;
    author: string;
    ticket?: string;
    description: string;
    status: string;
    exportedAt?: string;
    objects: string[];
  }>;
}

export function fetchChanges(): Promise<ChangeList | undefined> {
  return apiJson<ChangeList>("/v1/changes");
}
