# TRiage MCP

Build @triage/sdk and @triage/mcp, then run pnpm --filter @triage/mcp start. The default endpoint is http://127.0.0.1:8041/mcp. Configure HOST, MCP_PORT, MCP_ORIGIN and TRIAGE_API_URL explicitly behind a trusted TLS proxy. Preserve the Host header and restrict browser origins. Streamable HTTP uses stateless POST requests. Supply Authorization with a Bearer TRiage token on every request. No server-wide token is used.

review_transport requires reviews:write. plan_release and explain_risk require changes:read. search_incidents and get_evidence require releases:read. There is no approval or deployment tool.
