/**
 * Local port map. Chosen to avoid other projects on this machine
 * (3000/3001/3005/3010, 8000-8003, 8010, 8020, 9090 are taken).
 */
export const PORTS = {
  web: 3040,
  grafana: 3042,
  litellm: 4041,
  otlpGrpc: 4327,
  otlpHttp: 4328,
  postgres: 5440,
  valkey: 6391,
  temporal: 7240,
  api: 8040,
  mcp: 8041,
  ml: 8042,
  bridgeMockAdt: 8043,
  prismCloudAlm: 8044,
  temporalUi: 8240,
  storybook: 6040,
} as const;
