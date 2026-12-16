"use client";

import { useEffect, useState } from "react";

type Style = "date" | "time" | "datetime";

const LOCAL: Record<Style, Intl.DateTimeFormatOptions> = {
  date: { dateStyle: "medium" },
  time: { hour: "2-digit", minute: "2-digit" },
  datetime: { dateStyle: "medium", timeStyle: "short" },
};

/** Server and first client render agree on this (UTC, no locale), so hydration never mismatches. */
function utc(iso: string, style: Style): string {
  const d = new Date(iso).toISOString();
  if (style === "date") return d.slice(0, 10);
  if (style === "time") return `${d.slice(11, 16)} UTC`;
  return `${d.slice(0, 10)} ${d.slice(11, 16)} UTC`;
}

/** A timestamp in the visitor's own time zone and locale, once the page is in their browser. */
export function LocalTime({
  iso,
  style = "datetime",
  className,
}: {
  iso: string;
  style?: Style;
  className?: string;
}) {
  const [text, setText] = useState(() => utc(iso, style));
  useEffect(() => setText(new Date(iso).toLocaleString(undefined, LOCAL[style])), [iso, style]);
  return (
    <time dateTime={iso} className={className}>
      {text}
    </time>
  );
}
