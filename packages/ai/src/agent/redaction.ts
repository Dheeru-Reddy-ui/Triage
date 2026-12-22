/** Review telemetry is JSON. Keep the original evidence intact for the decision. */
export function redactTrace<T>(value: T): T {
  if (typeof value === "string")
    return value
      .replace(/\b(?:Bearer|Basic)\s+[^\s,;"']+/gi, "[redacted]")
      .replace(/\b(?:sk-|nvapi-|gh[pousr]_|github_pat_|xox[baprs]-)[\w.-]{8,}/gi, "[redacted]")
      .replace(
        /(\b(?:password|passwd|api[_-]?key|secret|access_token|token|signature)\b["']?\s*[:=]\s*["']?)[^"'\s&,;]+/gi,
        "$1[redacted]",
      )
      .replace(/(\w+:\/\/)[^\s/@]+@/g, "$1[redacted]@") as T;
  if (Array.isArray(value)) return value.map(redactTrace) as T;
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, v]) => [
        key,
        /^(?:authorization|cookie|set-cookie|.*(?:password|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|private[_-]?key)|token)$/i.test(
          key,
        )
          ? "[redacted]"
          : redactTrace(v),
      ]),
    ) as T;
  return value;
}
