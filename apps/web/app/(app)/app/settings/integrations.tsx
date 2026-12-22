import { Badge, Card, CardContent, CardHeader, CardTitle } from "@triage/ui";
import type { Workspace } from "@/lib/me";

type Plan = Workspace["plan"];

/** `phase`: the build plan phase that delivers it, or "live"; none for what the plan names but doesn't schedule. */
const ITEMS: Array<{ name: string; what: string; plan: Plan; phase?: string }> = [
  {
    name: "Email approvals",
    what: "Approve or reject a release from a signed email link",
    plan: "free",
    phase: "live",
  },
  {
    name: "Slack",
    what: "Approvals as buttons in a channel; review results as messages arrive in P15",
    plan: "team",
    phase: "live",
  },
  {
    name: "Microsoft Teams",
    what: "Approvals as adaptive cards with a signed link",
    plan: "team",
    phase: "live",
  },
  {
    name: "Webhooks",
    what: "Signed events with retries, a delivery log and replay",
    plan: "team",
    phase: "P15",
  },
  {
    name: "GitHub",
    what: "Checks with line annotations on abapGit pull requests",
    plan: "free",
    phase: "P15",
  },
  {
    name: "Jira and ServiceNow",
    what: "Link tickets, sync status, require a ticket",
    plan: "team",
    phase: "P15",
  },
  { name: "Single sign-on", what: "SAML or OIDC for your identity provider", plan: "enterprise" },
  {
    name: "TRiage Bridge",
    what: "Review against a live SAP system through an on-prem agent",
    plan: "enterprise",
    phase: "live",
  },
];

const RANK: Record<Plan, number> = { free: 0, team: 1, enterprise: 2 };

/** What TRiage connects to (I.4 screen 9), by plan, and when each arrives. Approval channels are live (P8). */
export function IntegrationsSection({ plan, demo }: { plan: Plan; demo: boolean }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2">Integrations</CardTitle>
      </CardHeader>
      <CardContent>
        <ul className="flex flex-col divide-y divide-border text-sm">
          {ITEMS.map((i) => {
            const included = RANK[plan] >= RANK[i.plan] || demo;
            return (
              <li key={i.name} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5">
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="font-medium">{i.name}</span>
                  <span className="text-xs text-ink-muted">{i.what}</span>
                </span>
                {included ? null : (
                  <Badge tone="outline">{i.plan === "team" ? "Team" : "Enterprise"} plan</Badge>
                )}
                {i.name === "TRiage Bridge" && (demo || !included) ? (
                  <Badge tone="neutral">Enterprise workspace required</Badge>
                ) : i.phase === "live" ? (
                  <Badge tone="pass">Set up above</Badge>
                ) : (
                  <Badge tone="neutral">{i.phase ? `Arrives in ${i.phase}` : "Not scheduled yet"}</Badge>
                )}
              </li>
            );
          })}
        </ul>
      </CardContent>
    </Card>
  );
}
