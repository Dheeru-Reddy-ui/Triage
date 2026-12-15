import type { GateContext } from "../gate/context";
import type { Finding, GateCheckId } from "../model/types";

/** A gate check: reads the context, returns findings. Pure and deterministic. */
export type Check = (ctx: GateContext) => Finding[];

export interface CheckDef {
  id: GateCheckId;
  run: Check;
}
