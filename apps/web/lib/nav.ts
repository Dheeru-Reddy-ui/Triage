import {
  Activity,
  FlaskConical,
  GitMerge,
  History,
  LayoutDashboard,
  Leaf,
  ListChecks,
  Network,
  Rocket,
  Scale,
  Settings,
  ShieldCheck,
  Workflow,
} from "lucide-react";

/** The app's screens (I.4), with the key that follows "g" to jump to each. */
export const NAV = [
  { href: "/app", label: "Dashboard", key: "d", icon: LayoutDashboard },
  { href: "/app/changes", label: "Changes", key: "c", icon: ListChecks },
  { href: "/app/releases", label: "Releases", key: "r", icon: Rocket },
  { href: "/app/landscape", label: "Landscape", key: "l", icon: Network },
  { href: "/app/clean-core", label: "Clean core", key: "o", icon: Leaf },
  { href: "/app/integration", label: "Integration", key: "i", icon: Workflow },
  { href: "/app/retrofit", label: "Retrofit", key: "f", icon: GitMerge },
  { href: "/app/reviews", label: "Reviews", key: "v", icon: History },
  { href: "/app/policies", label: "Policies", key: "p", icon: Scale },
  { href: "/app/audit", label: "Audit", key: "a", icon: ShieldCheck },
  { href: "/app/evals", label: "Evals", key: "e", icon: FlaskConical },
  { href: "/app/settings", label: "Settings", key: "s", icon: Settings },
  { href: "/app/incidents", label: "Incidents", key: "n", icon: Activity },
] as const;

export const isActive = (pathname: string, href: string) =>
  href === "/app" ? pathname === "/app" : pathname === href || pathname.startsWith(`${href}/`);

/** The hero change of the demo story (B.2): Priya's transport, reviewed into production. */
export const HERO = { change: "K4DK900231", target: "K4P" } as const;

/** The demo story's release (B.2): Priya's transport and the two it travels with. */
export const DEMO_RELEASE = ["K4DK900224", "K4DK900231", "K4DK900240"] as const;
