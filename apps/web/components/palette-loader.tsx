"use client";

import dynamic from "next/dynamic";
import { useEffect, useState } from "react";

const CommandPalette = dynamic(() => import("./command-palette").then((m) => m.CommandPalette), {
  ssr: false,
});

/**
 * The command palette (cmdk) loads with the first Ctrl K or click on Search, not with the app: until
 * then this only listens. The palette opens as it arrives, then handles later requests itself.
 */
export function PaletteLoader() {
  const [wanted, setWanted] = useState(false);
  useEffect(() => {
    if (wanted) return;
    const on = () => setWanted(true);
    window.addEventListener("triage-palette", on);
    return () => window.removeEventListener("triage-palette", on);
  }, [wanted]);
  return wanted ? <CommandPalette initiallyOpen /> : null;
}
