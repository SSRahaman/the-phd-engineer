/*
  The few token values that have to exist OUTSIDE CSS: the web manifest and the `theme-color`
  meta are read by the browser before (or without) the stylesheet, so they cannot say `var(--bg)`.

  >>> RULE: these mirror `--bg` and `--ink` in app/globals.css. Change them there and here together —
  nowhere else in TypeScript may carry a colour literal.
*/
export const THEME_COLOR = { light: "#fafaf9", dark: "#111112" } as const;
export const INK_COLOR = "#1b1b19";

/** localStorage key holding the person's choice: "light" | "dark". Absent = follow the OS. */
export const THEME_KEY = "phd-theme";
