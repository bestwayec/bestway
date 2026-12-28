import localFont from "next/font/local";

/**
 * Marketing-page fonts (OFL), self-hosted from @fontsource like Inter so builds need no network.
 * Only the marketing layout and its portalled overlays use them, so app routes never preload them.
 */
const display = localFont({
  src: "../app/fonts/bricolage-grotesque-latin-wght-normal.woff2",
  weight: "200 800",
  variable: "--font-landing-display",
  display: "swap",
  preload: true,
  fallback: ["system-ui", "sans-serif"],
  adjustFontFallback: "Arial",
});

const body = localFont({
  src: "../app/fonts/manrope-latin-wght-normal.woff2",
  weight: "200 800",
  variable: "--font-landing-body",
  display: "swap",
  preload: true,
  fallback: ["system-ui", "sans-serif"],
  adjustFontFallback: "Arial",
});

/** Classes that put a subtree on the always-dark landing theme (tokens + font variables). */
export const LANDING_THEME_CLASS = `dark bw-landing ${display.variable} ${body.variable}`;
