// preinstall guard: this monorepo uses pnpm workspaces. npm or yarn would create a second,
// inconsistent lockfile and hoisting layout. No download needed, unlike `npx only-allow pnpm`.
// biome-ignore lint/suspicious/noUndeclaredEnvVars: set by the package manager, not by us
const ua = process.env.npm_config_user_agent ?? "";
if (!ua.startsWith("pnpm/")) {
  console.error(
    "\n  TRiage uses pnpm. Run `pnpm install` instead (detected: " + (ua.split(" ")[0] || "unknown") + ").\n",
  );
  process.exit(1);
}
