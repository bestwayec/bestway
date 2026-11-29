import localFont from "next/font/local";

/**
 * Marketing-page fonts (OFL), self-hosted from @fontsource like Inter so builds need no network.
 * Only the marketing layout and its portalled overlays use them, so app routes never preload them.
 */
const display = localFont({
  src: "../../node_modules/@fontsource-variable/bricolage-grotesque/files/bricolage-grotesque-latin-wght-normal.woff2",
  weight: "200 800",
  variable: "--font-landing-display",
  display: "swap",
  fallback: ["system-ui", "sans-serif"],
  adjustFontFallback: "Arial",
});

const body = localFont({
  src: "../../node_modules/@fontsource-variable/manrope/files/manrope-latin-wght-normal.woff2",
  weight: "200 800",
  variable: "--font-landing-body",
  display: "swap",
  fallback: ["system-ui", "sans-serif"],
  adjustFontFallback: "Arial",
});

/** Classes that put a subtree on the always-dark landing theme (tokens + font variables). */
export const LANDING_THEME_CLASS = `dark bw-landing ${display.variable} ${body.variable}`;
