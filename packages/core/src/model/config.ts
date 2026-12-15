import type { GateConfig, Severity } from "./types";

/** Gate policy v1 defaults (docs/gate-policy.md). */
export const DEFAULT_CUSTOMER_NAMESPACE = "^(Z|Y)";
export const DEFAULT_TICKET_PATTERN = "^[A-Z][A-Z0-9]+-\\d+$";
export const DEFAULT_MIN_DESCRIPTION = 10;
export const DEFAULT_CRITICAL_TABLES = ["T000", "T001", "T001W", "TCURR", "USR02", "AGR_1251", "TSTC"];

export interface ResolvedConfig {
  customerNamespace: RegExp;
  ticketPattern: RegExp;
  minDescriptionLength: number;
  criticalTables: Set<string>;
  criticalObjects: Array<{ pattern: string; severity: Severity }>;
  protectedPackages: Array<{ pattern: string; owners: string[] }>;
  teams: Record<string, string[]>;
}

export function resolveConfig(c: GateConfig = {}): ResolvedConfig {
  return {
    customerNamespace: new RegExp(c.customerNamespace ?? DEFAULT_CUSTOMER_NAMESPACE, "i"),
    ticketPattern: new RegExp(c.ticketPattern ?? DEFAULT_TICKET_PATTERN),
    minDescriptionLength: c.minDescriptionLength ?? DEFAULT_MIN_DESCRIPTION,
    criticalTables: new Set((c.criticalTables ?? DEFAULT_CRITICAL_TABLES).map((t) => t.toUpperCase())),
    criticalObjects: c.criticalObjects ?? [],
    protectedPackages: c.protectedPackages ?? [],
    teams: c.teams ?? {},
  };
}

/**
 * Matches a package or object pattern. A pattern that starts with ^ or ends with $ is a regular
 * expression; anything else is a glob where * matches any run of characters. Case-insensitive.
 */
export function matchPattern(pattern: string, value: string): boolean {
  if (pattern.startsWith("^") || pattern.endsWith("$")) return new RegExp(pattern, "i").test(value);
  const re = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${re}$`, "i").test(value);
}

/** Expands team names to their members; plain user names pass through. Upper-cased. */
export function expandOwners(owners: readonly string[], teams: Record<string, string[]>): Set<string> {
  const out = new Set<string>();
  for (const o of owners) {
    const team =
      teams[o] ?? Object.entries(teams).find(([name]) => name.toUpperCase() === o.toUpperCase())?.[1];
    if (team) for (const m of team) out.add(m.toUpperCase());
    else out.add(o.toUpperCase());
  }
  return out;
}
