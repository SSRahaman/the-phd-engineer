import type { MetadataRoute } from "next";
import { THEME_COLOR } from "@/components/ui/tokens";

/**
 * The web app manifest — what lets the dashboard be added to a phone's home screen and open
 * without browser chrome.
 *
 * >>> The PNGs are full-bleed squares with the mark inside the middle 60%, so the SAME file serves
 * as a plain icon and as a "maskable" one (Android crops it to a circle or a squircle).
 * >>> Colours come from the tokens (`--bg`), through ui/tokens.ts — a manifest cannot read CSS.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "The PhD Engineer",
    short_name: "PhD",
    description: "Projects, boards and Claude Code sessions, kept in one place across your devices.",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: THEME_COLOR.light,
    theme_color: THEME_COLOR.light,
    icons: [
      { src: "/icon.svg", sizes: "any", type: "image/svg+xml" },
      { src: "/icon1.png", sizes: "192x192", type: "image/png" },
      { src: "/icon2.png", sizes: "512x512", type: "image/png" },
      { src: "/icon2.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
