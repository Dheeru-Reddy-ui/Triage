import { z } from "zod";
export const sid = z.string().regex(/^[A-Z][A-Z0-9]{2}$/);
export const transport = z.string().regex(/^[A-Z][A-Z0-9]{2}K[A-Z0-9]{6}$/);
export const devPackage = z.string().regex(/^[ZY][A-Z0-9_]{1,29}$/);
export const key = z.string().regex(/^(PROG|CLAS|INTF):[ZY][A-Z0-9_]{1,29}$/);
const source = z.string().min(1).max(250000);
export const snapshot = z.strictObject({
  capturedAt: z.iso.datetime(),
  components: z.record(z.string().regex(/^[A-Z][A-Z0-9_]{0,29}$/), z.string().max(40)),
  objects: z.record(key, source),
});
export const scope = z
  .strictObject({ system: sid, package: devPackage, transports: z.array(transport).min(1).max(100) })
  .refine(
    (s) =>
      new Set(s.transports).size === s.transports.length && s.transports.every((t) => t.startsWith(s.system)),
  );
export const report = z.strictObject({
  type: z.literal("review"),
  system: sid,
  package: devPackage,
  transport,
  observedAt: z.iso.datetime(),
  changedAt: z.iso.datetime().nullable(),
  owner: z.string().min(1).max(40),
  released: z.boolean(),
  tasks: z
    .array(z.strictObject({ id: transport, owner: z.string().min(1).max(40), released: z.boolean() }))
    .max(100),
  sources: z.record(key, source).refine((x) => Object.keys(x).length > 0 && Object.keys(x).length <= 50),
  qa: snapshot,
  prod: snapshot,
  checks: z.strictObject({
    atc: z.int().nonnegative(),
    critical: z.int().nonnegative(),
    tests: z.int().nonnegative(),
    alerts: z.int().nonnegative(),
  }),
});
export type Report = z.infer<typeof report>;
export type Scope = z.infer<typeof scope>;
export const maxFrame = 2 * 1024 * 1024;
