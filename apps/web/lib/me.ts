/** The shapes /v1/me returns (apps/api/src/account.ts). */
export interface Workspace {
  id: string;
  name: string;
  slug: string;
  organizationId: string;
  organizationName: string;
  plan: "free" | "team" | "enterprise";
  demo: boolean;
  dataMode: "public" | "trusted" | "local";
  expiresAt: string | null;
}

export interface Persona {
  id: string;
  name: string;
  role: string;
  title: string;
  does: string;
}

export interface Me {
  kind: "user" | "token";
  user?: { id: string; name: string; email: string; anonymous: boolean };
  workspace?: Workspace;
  role?: string;
  persona?: Persona;
  permissions: string[];
  workspaces?: Array<Workspace & { role: string }>;
}

export const can = (me: Me | undefined, permission: string) => Boolean(me?.permissions.includes(permission));

/** Only same-site paths: `next` comes from the URL, so it must not send people elsewhere. */
export function safeNext(next: string | null | undefined, fallback = "/app/changes"): string {
  return next?.startsWith("/") && !next.startsWith("//") && !next.startsWith("/\\") ? next : fallback;
}
