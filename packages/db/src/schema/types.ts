import { customType, timestamp, uuid } from "drizzle-orm/pg-core";

/** Raw bytes (ciphertext, wrapped keys). */
export const bytea = customType<{ data: Buffer; driverData: Buffer | Uint8Array }>({
  dataType: () => "bytea",
  fromDriver: (v) => (Buffer.isBuffer(v) ? v : Buffer.from(v)),
  toDriver: (v) => v,
});

export const at = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
export const pk = () => uuid("id").primaryKey().defaultRandom();
