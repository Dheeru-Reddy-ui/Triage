import localFont from "next/font/local";

/*
 * Inter and Roboto Mono (the Fontsource variable builds), declared through next/font so every page
 * preloads the two Latin files and the first layout already uses them. With the Fontsource CSS alone, a
 * fresh tab laid the page out in fallback fonts first, looking each fallback name up among the system's
 * fonts, then laid it out again when the fonts arrived: about 0.9 s of main-thread time at Lighthouse's
 * 4x mobile CPU on the Windows test machine (plan I.1's budgets). The family names are the ones
 * tokens.css uses. Latin and Latin Extended are declared; other scripts fall through to the system fonts
 * that follow in the stack. next/font needs literal options, hence the repetition.
 */

export const interLatin = localFont({
  src: "../node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2",
  weight: "100 900",
  style: "normal",
  variable: "--font-face-inter",
  adjustFontFallback: false,
  declarations: [
    { prop: "font-family", value: "'Inter Variable'" },
    {
      prop: "unicode-range",
      value:
        "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD",
    },
  ],
});

export const interLatinExt = localFont({
  src: "../node_modules/@fontsource-variable/inter/files/inter-latin-ext-wght-normal.woff2",
  weight: "100 900",
  style: "normal",
  preload: false,
  variable: "--font-face-inter-ext",
  adjustFontFallback: false,
  declarations: [
    { prop: "font-family", value: "'Inter Variable'" },
    {
      prop: "unicode-range",
      value:
        "U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C4,U+2113,U+2C60-2C7F,U+A720-A7FF",
    },
  ],
});

export const monoLatin = localFont({
  src: "../node_modules/@fontsource-variable/roboto-mono/files/roboto-mono-latin-wght-normal.woff2",
  weight: "100 700",
  style: "normal",
  variable: "--font-face-mono",
  adjustFontFallback: false,
  declarations: [
    { prop: "font-family", value: "'Roboto Mono Variable'" },
    {
      prop: "unicode-range",
      value:
        "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD",
    },
  ],
});

export const monoLatinExt = localFont({
  src: "../node_modules/@fontsource-variable/roboto-mono/files/roboto-mono-latin-ext-wght-normal.woff2",
  weight: "100 700",
  style: "normal",
  preload: false,
  variable: "--font-face-mono-ext",
  adjustFontFallback: false,
  declarations: [
    { prop: "font-family", value: "'Roboto Mono Variable'" },
    {
      prop: "unicode-range",
      value:
        "U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF",
    },
  ],
});

/** The faces' class names: on <html>, they put the @font-face rules and the preloads on every page. */
export const fontFaces = [interLatin, interLatinExt, monoLatin, monoLatinExt]
  .map((f) => f.variable)
  .join(" ");
