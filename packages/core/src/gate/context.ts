import { preExistingIssues } from "../abap/issues";
import { MemberResolver, type MemberResolver as MR, warmMembers } from "../abap/members";
import { normLine } from "../abap/parse";
import { type AbapRef, extractFacts, type SourceFacts } from "../abap/refs";
import { isCodeKey, sourceOf } from "../abap/source";
import {
  type AbapIssue,
  abapVersion,
  compareStates,
  errorNamespaceFor,
  nextTurn,
  stateFiles,
  workspaceForAsync,
} from "../abap/workspace";
import { buildWhereUsed, objectRefs, type UseSite } from "../graph/where-used";
import { type ResolvedConfig, resolveConfig } from "../model/config";
import { applyChange, LandscapeIndex } from "../model/landscape";
import type {
  ChangeSet,
  CheckId,
  Finding,
  Landscape,
  ObjectVersion,
  ReviewRequest,
  Severity,
  SystemInfo,
} from "../model/types";

export type { UseSite };

/**
 * Everything a check needs about one review: the change, the target as it is now (`before`), the
 * target after importing only this change (`after`), the planned import order, and lazily computed
 * ABAP analysis of both states.
 */
export class GateContext {
  readonly idx: LandscapeIndex;
  readonly cfg: ResolvedConfig;
  readonly change: ChangeSet;
  readonly target: SystemInfo;
  readonly prd: boolean;
  readonly before: Map<string, number>;
  readonly after: Map<string, number>;
  readonly plannedOrder: string[];
  readonly changeIndex: number;
  /** Findings of checks that already ran (parallel_collision reads sequence and downgrade). */
  readonly prior: Finding[] = [];

  private abapComparison?: { before: AbapIssue[]; after: AbapIssue[] };
  private abapOld?: Set<AbapIssue>;
  private membersBeforeR?: MR;
  private membersAfterR?: MR;
  private usesAfter?: Map<string, UseSite[]>;

  constructor(
    landscape: Landscape | LandscapeIndex,
    readonly request: ReviewRequest,
  ) {
    this.idx = landscape instanceof LandscapeIndex ? landscape : new LandscapeIndex(landscape);
    this.cfg = resolveConfig(this.idx.landscape.config);
    this.change = this.idx.transport(request.change);
    this.target = this.idx.system(request.target);
    this.prd = this.target.role === "PRD";
    this.before = this.idx.active(this.target.sid);
    this.after = applyChange(this.before, this.change);
    this.plannedOrder = plannedOrder(this.idx, request);
    this.changeIndex = this.plannedOrder.indexOf(this.change.id);
  }

  /** PRD severity or the severity for every other role. */
  sev(prd: Severity, other: Severity): Severity {
    return this.prd ? prd : other;
  }

  version(key: string, state: "before" | "after"): ObjectVersion | undefined {
    const map = state === "before" ? this.before : this.after;
    return this.idx.version(key, map.get(key));
  }

  /** Version the change carries for an object (modify items only). */
  changeVersion(key: string): ObjectVersion | undefined {
    const item = this.change.items.find((i) => i.key === key && i.op === "modify");
    return this.idx.version(key, item?.v);
  }

  /** The version a finding on this object refers to: the change's version, else the target's. */
  reviewedVersion(key: string): ObjectVersion | undefined {
    return this.changeVersion(key) ?? this.version(key, "after") ?? this.version(key, "before");
  }

  isCustomer(name: string): boolean {
    return this.cfg.customerNamespace.test(name);
  }

  get abapOptions() {
    return {
      version: abapVersion(this.target.components),
      errorNamespace: errorNamespaceFor(this.cfg.customerNamespace),
    };
  }

  /**
   * abaplint errors in the target before and after the import, for every object whose analysis the
   * change can alter (the changed objects and what depends on them). Other objects have the same
   * errors in both states, so `after` minus `before` is what the change introduces. The target's
   * parsed state is shared between reviews (`compareStates`), so a review costs what its change touches.
   */
  /** abaplint issues of the after state that the target already had (see preExistingIssues). */
  preExistingAbapIssues(): Set<AbapIssue> {
    this.abapOld ??= preExistingIssues(this.abapIssues("before"), this.abapIssues("after"));
    return this.abapOld;
  }

  abapIssues(state: "before" | "after"): AbapIssue[] {
    this.abapComparison ??= compareStates(
      stateFiles(this.idx, this.before),
      stateFiles(this.idx, this.after),
      this.abapOptions,
    );
    return this.abapComparison[state];
  }

  members(state: "before" | "after"): MR {
    if (state === "before") {
      this.membersBeforeR ??= new MemberResolver(this.idx, this.before);
      return this.membersBeforeR;
    }
    this.membersAfterR ??= new MemberResolver(this.idx, this.after);
    return this.membersAfterR;
  }

  /** Facts of an object version's source; undefined for objects without ABAP source. */
  facts(key: string, ver: ObjectVersion | undefined): SourceFacts | undefined {
    if (!ver || !isCodeKey(key)) return undefined;
    const src = sourceOf(ver);
    return src === undefined ? undefined : extractFacts(src);
  }

  /** References an object version makes: code references plus structural ones (see graph/where-used). */
  refsOf(key: string, ver: ObjectVersion | undefined): AbapRef[] {
    return objectRefs(key, ver);
  }

  /** Where-used in the after state: referenced name -> use sites. */
  usesAfterIndex(): Map<string, UseSite[]> {
    this.usesAfter ??= buildWhereUsed(this.idx, this.after);
    return this.usesAfter;
  }

  /** Source line text of the reviewed version of an object. */
  lineText(key: string | undefined, line: number | undefined): string | undefined {
    if (!key || !line) return undefined;
    const src = sourceOf(this.reviewedVersion(key));
    return src?.split(/\r?\n/)[line - 1]?.trim();
  }

  finding(f: {
    check: CheckId;
    rule?: string | undefined;
    severity: Severity;
    object?: string | undefined;
    line?: number | undefined;
    ref?: string | undefined;
    message: string;
    fingerprint: string;
    preExisting?: boolean | undefined;
  }): Finding {
    const excerpt = this.lineText(f.object, f.line);
    return {
      check: f.check,
      ...(f.rule ? { rule: f.rule } : {}),
      severity: f.preExisting ? "INFO" : f.severity,
      ...(f.object ? { object: f.object } : {}),
      ...(f.line ? { line: f.line } : {}),
      ...(f.ref ? { ref: f.ref } : {}),
      message: f.preExisting ? `${f.message} (already in the target before this change)` : f.message,
      ...(f.preExisting ? { preExisting: true } : {}),
      fingerprint: f.fingerprint,
      ...(excerpt ? { excerpt } : {}),
    };
  }

  /** Transports other than the change that are not imported into the target. */
  inFlight(): ChangeSet[] {
    return this.idx.landscape.transports.filter(
      (t) => t.id !== this.change.id && t.imported[this.target.sid] === undefined,
    );
  }
}

/** Planned import order: the given pipeline or the default queue, with the change placed by export time. */
export function plannedOrder(idx: LandscapeIndex, req: ReviewRequest): string[] {
  const base = [...(req.pipeline ?? idx.defaultQueue(req.target))];
  if (base.includes(req.change)) return base;
  const at = base.findIndex((id) => idx.compareExport(req.change, id) < 0);
  if (at < 0) base.push(req.change);
  else base.splice(at, 0, req.change);
  return base;
}

export { normLine };

/**
 * Parses a system's code into the workspace reviews share, ahead of the first review against it, and
 * without holding the event loop. On real code that is seconds of work, better spent at start-up than
 * on the first visitor. Resolves to the number of files parsed.
 */
export async function warmTarget(landscape: Landscape | LandscapeIndex, sid: string): Promise<number> {
  const idx = landscape instanceof LandscapeIndex ? landscape : new LandscapeIndex(landscape);
  const system = idx.system(sid);
  const active = idx.active(system.sid);
  const files = stateFiles(idx, active);
  await workspaceForAsync(files, {
    version: abapVersion(system.components),
    errorNamespace: errorNamespaceFor(resolveConfig(idx.landscape.config).customerNamespace),
  });
  // A review's where-used index reads every object's references, and resolving a call reads the
  // class's members; both are cached by source.
  let n = 0;
  for (const [key, v] of active) {
    const ver = idx.version(key, v);
    objectRefs(key, ver);
    warmMembers(key, ver);
    if (++n % 10 === 0) await nextTurn();
  }
  return files.length;
}
