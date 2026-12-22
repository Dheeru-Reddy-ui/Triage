import { apiBase } from "@/lib/server-api";
import { Guide } from "../guide";

type Spec = {
  paths: Record<
    string,
    Record<string, { summary?: string; description?: string; responses?: Record<string, unknown> }>
  >;
};
export default async function Reference() {
  const spec = await fetch(apiBase() + "/openapi.json", {
    cache: "no-store",
    signal: AbortSignal.timeout(5000),
  })
    .then(async (r) => (r.ok ? ((await r.json()) as Spec) : null))
    .catch(() => null);
  return (
    <Guide title="API reference">
      <p>
        Create a scoped API token in Settings. Send it in the Authorization header using the Bearer scheme.
        Never put credentials in a URL.
      </p>
      <p>
        <a href="/openapi.json">Download the OpenAPI 3.1 schema</a> for request fields, response bodies and
        client generation.
      </p>
      {spec ? (
        Object.entries(spec.paths)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([path, methods]) => (
            <section key={path} className="border-t border-border pt-4">
              {Object.entries(methods)
                .filter(([, m]) => m.responses)
                .map(([method, m]) => (
                  <details key={method} className="py-2">
                    <summary className="cursor-pointer break-all font-mono text-sm">
                      <strong>{method.toUpperCase()}</strong> {path}
                    </summary>
                    <p>{m.summary}</p>
                    <p>{m.description}</p>
                    <p>Response codes {Object.keys(m.responses ?? {}).join(", ")}</p>
                  </details>
                ))}
            </section>
          ))
      ) : (
        <p>
          Schema unavailable. Check <a href="/status">service status</a>.
        </p>
      )}
    </Guide>
  );
}
