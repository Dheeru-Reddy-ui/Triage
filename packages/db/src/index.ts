export {
  type AuditInput,
  type AuditVerification,
  appendAudit,
  canonical,
  eventHash,
  GENESIS,
  verifyAudit,
} from "./audit";
export {
  APP_ROLE,
  assertAppRole,
  type Database,
  type Db,
  ensurePartitions,
  MIGRATIONS_DIR,
  type OpenOptions,
  openDatabase,
  type Schema,
} from "./client";
export * as schema from "./schema/index";
export { COPILOT_ROLE, rowsOf, type Tx, withCopilot, withWorkspace } from "./workspace";
