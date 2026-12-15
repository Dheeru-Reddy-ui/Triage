# ADR-009: TRiage Bridge connects out from the customer's network

- Status: accepted
- Date: 2026-12-15

## Decision

- `apps/bridge` runs next to the SAP system, talks to it through ADT REST (`abap-adt-api`), and opens
  an outbound WebSocket to TRiage authenticated with an agent token. No inbound firewall rule is needed.
- TRiage sends typed, read-only requests (object source, transport contents, component levels, import
  history). The bridge validates each request against an allow-list before it calls SAP.
- SAP credentials stay in the customer's network. Agent tokens are stored hashed and can be revoked.
