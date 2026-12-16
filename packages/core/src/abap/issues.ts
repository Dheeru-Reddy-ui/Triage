/** What an issue needs for matching across the before and after states. */
export interface Matchable {
  key: string;
  rule: string;
  message: string;
  /** Object, rule, message and the line's normalized code. */
  fingerprint: string;
}

/**
 * The issues of the after state that the target already had. One for one: each issue before the
 * change accounts for one identical issue after it. Issues left over are then matched on object,
 * rule and message alone, so a problem the target already had stays pre-existing when the change
 * edits its line (a renamed variable on it, say). Found by set M (M-H1-036).
 */
export function preExistingIssues<T extends Matchable>(before: readonly T[], after: readonly T[]): Set<T> {
  const loose = (i: Matchable) => `${i.key}|${i.rule}|${i.message.toLowerCase()}`;
  const exact = new Map<string, number>();
  const looseOf = new Map<string, string>();
  for (const i of before) {
    exact.set(i.fingerprint, (exact.get(i.fingerprint) ?? 0) + 1);
    looseOf.set(i.fingerprint, loose(i));
  }
  const old = new Set<T>();
  const pending: T[] = [];
  for (const i of after) {
    const n = exact.get(i.fingerprint) ?? 0;
    if (n > 0) {
      exact.set(i.fingerprint, n - 1);
      old.add(i);
    } else pending.push(i);
  }
  const rest = new Map<string, number>();
  for (const [fp, n] of exact) {
    const l = looseOf.get(fp);
    if (n > 0 && l) rest.set(l, (rest.get(l) ?? 0) + n);
  }
  for (const i of pending) {
    const n = rest.get(loose(i)) ?? 0;
    if (n > 0) {
      rest.set(loose(i), n - 1);
      old.add(i);
    }
  }
  return old;
}
