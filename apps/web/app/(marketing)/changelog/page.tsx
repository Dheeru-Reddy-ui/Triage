import { Guide } from "../guide";
export default function Changes() {
  return (
    <Guide title="Changelog">
      <h2>Phase 19 · Launch</h2>
      <p>
        Download signed evidence from a completed review, follow the Groq setup guide and check API readiness.
        Operators can monitor errors, quota exhaustion and workflow failures.
      </p>
      <h2>Phase 18 · Hardening</h2>
      <p>
        Batch up to 100 local transport reviews. Each job has a workspace-scoped status. The web app now uses
        a fresh script nonce for each page.
      </p>
      <h2>Phase 17 · SAP Bridge</h2>
      <p>
        Connect a landscape through a bridge agent and track live cases separately from sample evaluations.
      </p>
    </Guide>
  );
}
