import { Guide } from "../guide";
export default function Docs() {
  return (
    <Guide title="Run your first SAP review">
      <p>
        Use the included Kestrel landscape to review a sample transport. You can try the{" "}
        <a href="/demo?persona=priya&next=%2Fapp">live demo</a> without a key. For a private workspace, follow
        the steps below.
      </p>
      <h2>1. Create a workspace</h2>
      <p>
        <a href="/sign-up?next=%2Fapp%2Fsettings">Create an account</a> with a work email and a password of at
        least 12 characters. Enter your team name. If email verification is enabled, follow the link in your
        inbox.
      </p>
      <h2>2. Connect Groq</h2>
      <p>
        Create a key in the{" "}
        <a href="https://console.groq.com/keys" rel="noreferrer" target="_blank">
          Groq console
        </a>
        . In <a href="/app/settings">Settings</a>, find Model keys, choose Groq, paste the key into API key
        and select Add key. Confirm that the saved key ends in the expected four characters.
      </p>
      <p>
        Review content can go to the selected provider. Check your organization’s data policy before using
        real code. A local-only workspace prevents hosted calls. If the provider is unavailable, the
        deterministic checks still run.
      </p>
      <h2>3. Inspect a transport</h2>
      <p>
        Open <a href="/app/changes/K4DK900231?target=K4P">K4DK900231 for K4P</a>. If the review was saved
        before you added your key, select Run again. Look for the missing dependency in Findings and open it
        to inspect the evidence. The sample should be blocked.
      </p>
      <h2>4. Keep the evidence</h2>
      <p>
        Select Export evidence pack after the verdict appears. Store the downloaded JSON with your change
        record. It contains a signed review, which can include sensitive code. For a complete release archive
        with approvals, use the release page.
      </p>
      <p>
        For independent verification, retrieve the signing key from <a href="/v1/audit/keys">audit keys</a>{" "}
        over a trusted connection and match its ID. Verify the Ed25519 signature against the decoded payload.
        Both fields are base64. The repository includes{" "}
        <code>node scripts/verify-review.mjs review.json keys.json</code>.
      </p>
      <h2>Having trouble?</h2>
      <p>
        Only workspace administrators can manage keys. Check your Groq quota and model access if the trace
        shows an offline review. Revoke any exposed key in Groq before replacing it here. Check{" "}
        <a href="/status">service status</a> if the API is unavailable.
      </p>
    </Guide>
  );
}
