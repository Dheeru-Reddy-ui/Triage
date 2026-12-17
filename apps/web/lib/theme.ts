/**
 * Light, dark or the OS setting (I.5). The choice lives in localStorage; an inline script in the root
 * layout applies it to <html data-theme> before the first paint (no flash), and the tokens' light-dark()
 * colours follow it.
 */
export const THEME_KEY = "triage-theme";
export type ThemeChoice = "system" | "light" | "dark";

export const themeScript = `(function(){try{var t=localStorage.getItem("${THEME_KEY}");if(t==="light"||t==="dark")document.documentElement.setAttribute("data-theme",t)}catch(e){}})()`;

export function readTheme(): ThemeChoice {
  try {
    const t = localStorage.getItem(THEME_KEY);
    return t === "light" || t === "dark" ? t : "system";
  } catch {
    return "system";
  }
}

export function applyTheme(choice: ThemeChoice) {
  const root = document.documentElement;
  // One restyle of the page. The two or three controls with a colour transition fade into the new
  // theme; turning transitions off for the switch would cost a second full restyle two frames later
  // (about 18 ms here, 100 ms on a CPU four times slower), for no visible gain.
  if (choice === "system") root.removeAttribute("data-theme");
  else root.setAttribute("data-theme", choice);
  try {
    if (choice === "system") localStorage.removeItem(THEME_KEY);
    else localStorage.setItem(THEME_KEY, choice);
  } catch {
    // Private mode: the choice lasts for this page only.
  }
  window.dispatchEvent(new CustomEvent("triage-theme", { detail: choice }));
}

/** The theme in effect: the choice, or the OS setting. */
export function resolvedTheme(): "light" | "dark" {
  const set = document.documentElement.getAttribute("data-theme");
  if (set === "light" || set === "dark") return set;
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}
