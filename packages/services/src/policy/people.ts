/**
 * People as the release policy sees them (ADR-025): a key that tells them apart, a name, the role
 * they act with and the SAP user they work as. Every persona of a demo visitor shares the visitor's
 * user id, so in a demo workspace a persona is the person (`persona:priya`), working as the SAP
 * user the demo's transports name (PRIYA). Elsewhere the policy's data.json maps a TRiage user to
 * their SAP users (`people`).
 */
import type { PolicyPerson } from "@triage/policies";
import { PERSONAS } from "../demo";

export interface PersonSource {
  type: "user" | "token" | "demo" | "system";
  id: string;
  name?: string | null | undefined;
  role?: string | null | undefined;
}

export function personOf(a: PersonSource): PolicyPerson {
  if (a.type === "demo") {
    const p = PERSONAS.find((x) => x.name === a.name);
    if (p) return { key: `persona:${p.id}`, name: p.name, role: p.role, sap: p.id.toUpperCase() };
    return { key: `demo:${a.id}`, name: a.name ?? "visitor", role: a.role ?? null };
  }
  return { key: `${a.type}:${a.id}`, name: a.name ?? a.id, role: a.role ?? null };
}
