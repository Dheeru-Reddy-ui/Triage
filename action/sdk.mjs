export class ApiError extends Error {
    status;
    code;
    constructor(status, code) {
        super("TRiage API returned " + status + " (" + code + ")");
        this.status = status;
        this.code = code;
    }
}
export class Triage {
    token;
    send;
    base;
    constructor(url, token, send = fetch) {
        this.token = token;
        this.send = send;
        this.base = new URL(url);
        if (this.base.username ||
            this.base.password ||
            !token ||
            !(this.base.protocol === "https:" ||
                (this.base.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(this.base.hostname))))
            throw new Error("A token and secure API origin are required");
    }
    async request(path, body, key) {
        const url = new URL("/v1/" + path, this.base);
        if (url.origin !== this.base.origin || !url.pathname.startsWith("/v1/"))
            throw new Error("Invalid API path");
        const res = await this.send(url, {
            method: body === undefined ? "GET" : "POST",
            signal: AbortSignal.timeout(180000),
            redirect: "error",
            headers: {
                authorization: "Bearer " + this.token,
                ...(body !== undefined ? { "content-type": "application/json" } : {}),
                ...(key ? { "idempotency-key": key } : {}),
            },
            body: body === undefined ? undefined : JSON.stringify(body),
        });
        if (!res.ok)
            throw new ApiError(res.status, (await res.json().catch(() => null))?.code ?? "request_failed");
        return (res.status === 204 ? undefined : await res.json());
    }
    review(change, target, key) {
        return this.request("reviews", { change, target }, key);
    }
    plan(bundle, target) {
        return this.request("plans", { target, bundle });
    }
    risk(change, target) {
        return this.request("changes/" + encodeURIComponent(change) + "/risk?target=" + encodeURIComponent(target));
    }
    incidents(query) {
        return this.request("incidents?search=" + encodeURIComponent(query));
    }
    evidence(release) {
        return this.request("releases/" + encodeURIComponent(release) + "/evidence");
    }
}
export function abapPath(key) {
    const [kind, name] = key.toLowerCase().split(":");
    return name ? "src/" + name.replaceAll("/", "#") + "." + kind + ".abap" : "change";
}
export function sarif(review) {
    return {
        $schema: "https://json.schemastore.org/sarif-2.1.0.json",
        version: "2.1.0",
        runs: [
            {
                tool: { driver: { name: "TRiage" } },
                results: review.gate.findings.map((f) => ({
                    ruleId: f.check,
                    level: f.severity === "BLOCK" ? "error" : f.severity === "WARN" ? "warning" : "note",
                    message: { text: f.message },
                    partialFingerprints: { triage: f.fingerprint },
                    ...(f.object
                        ? {
                            locations: [
                                {
                                    physicalLocation: {
                                        artifactLocation: { uri: abapPath(f.object) },
                                        ...(f.line ? { region: { startLine: f.line } } : {}),
                                    },
                                },
                            ],
                        }
                        : {}),
                })),
            },
        ],
    };
}
