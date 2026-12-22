import { apiBase } from "@/lib/server-api";
import { Guide } from "../guide";
export default async function Status() {
  const probe = () =>
    fetch(apiBase() + "/readyz", { cache: "no-store", signal: AbortSignal.timeout(5000) })
      .then((r) => r.ok)
      .catch(() => false);
  const ready = (await probe()) || (await probe());
  return (
    <Guide title="Service status">
      <h2>{ready ? "API and database responding" : "API or database unavailable"}</h2>
      <p>
        Checked at {new Date().toISOString()}. This check tests access to the review queue schema. Model
        providers and connected SAP systems are outside this check.
      </p>
      <a href="/status">Check again</a>
    </Guide>
  );
}
