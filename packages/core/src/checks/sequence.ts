import type { GateContext } from "../gate/context";
import type { ChangeSet, Finding } from "../model/types";

/**
 * Checks 2, 3 and 10: sequence, downgrade and parallel_collision. All three compare the versions
 * the change carries with versions elsewhere: in the planned queue, in the target, in flight.
 */

function carried(change: ChangeSet, key: string): number | undefined {
  return change.items.find((i) => i.key === key && i.op === "modify")?.v;
}

/** Check 2: the planned import order would overwrite a newer version with an older one. */
export function sequence(ctx: GateContext): Finding[] {
  const out: Finding[] = [];
  if (ctx.changeIndex < 0) return out;
  for (const item of ctx.change.items) {
    const mine = item.v;
    if (item.op !== "modify" || mine === undefined) continue;
    ctx.plannedOrder.forEach((id, pos) => {
      if (id === ctx.change.id) return;
      const other = ctx.idx.transports.get(id);
      const v = other ? carried(other, item.key) : undefined;
      if (v === undefined) return;
      if (pos < ctx.changeIndex && v > mine) {
        out.push(
          ctx.finding({
            check: "sequence",
            severity: "BLOCK",
            object: item.key,
            ref: id,
            message: `Wrong sequence: ${id} is imported first with the newer version ${v} of ${item.key}, then this change overwrites it with version ${item.v}`,
            fingerprint: `sequence|${item.key}|${id}`,
          }),
        );
      } else if (pos > ctx.changeIndex && v < mine) {
        out.push(
          ctx.finding({
            check: "sequence",
            severity: "BLOCK",
            object: item.key,
            ref: id,
            message: `Overtaker: this change brings version ${item.v} of ${item.key} ahead of ${id}, which is imported later and overwrites it with the older version ${v}`,
            fingerprint: `sequence|${item.key}|${id}`,
          }),
        );
      }
    });
  }
  return out;
}

/** Who brought a version into the target: the last imported transport carrying it. */
function sourceOfActive(ctx: GateContext, key: string, v: number): string | undefined {
  const sid = ctx.target.sid;
  const imported = ctx.idx
    .carriers(key)
    .filter((c) => c.v === v && c.transport.imported[sid] !== undefined)
    .map((c) => c.transport.id);
  return imported.at(-1) ?? ctx.idx.version(key, v)?.transport;
}

/** Check 3: the change carries an older version than the one active in the target. */
export function downgrade(ctx: GateContext): Finding[] {
  const out: Finding[] = [];
  for (const item of ctx.change.items) {
    if (item.op !== "modify" || item.v === undefined) continue;
    const active = ctx.before.get(item.key);
    if (active === undefined || item.v >= active) continue;
    const ref = sourceOfActive(ctx, item.key, active);
    out.push(
      ctx.finding({
        check: "downgrade",
        severity: "BLOCK",
        object: item.key,
        ref,
        message: `Downgrade: ${ctx.target.sid} has version ${active} of ${item.key}${ref ? ` (from ${ref})` : ""}; this change carries the older version ${item.v}`,
        fingerprint: `downgrade|${item.key}`,
      }),
    );
  }
  return out;
}

/** Check 10: another in-flight transport outside the planned queue carries the same object. */
export function parallelCollision(ctx: GateContext): Finding[] {
  const out: Finding[] = [];
  const planned = new Set(ctx.plannedOrder);
  const covered = new Set(
    ctx.prior
      .filter((f) => f.check === "sequence" || f.check === "downgrade")
      .map((f) => `${f.object}|${f.ref ?? ""}`),
  );
  for (const other of ctx.inFlight()) {
    const outsideQueue = other.status === "modifiable" || !planned.has(other.id);
    if (!outsideQueue) continue;
    for (const item of ctx.change.items) {
      const theirs = other.items.find((i) => i.key === item.key);
      if (!theirs) continue;
      if (covered.has(`${item.key}|${other.id}`)) continue;
      const state =
        other.status === "modifiable"
          ? "still open (modifiable)"
          : "released but not in the planned import queue";
      out.push(
        ctx.finding({
          check: "parallel_collision",
          severity: "WARN",
          object: item.key,
          ref: other.id,
          message: `${other.id} (${other.author}) also carries ${item.key} and is ${state}; whichever is imported last wins`,
          fingerprint: `parallel_collision|${item.key}|${other.id}`,
        }),
      );
    }
  }
  return out;
}
