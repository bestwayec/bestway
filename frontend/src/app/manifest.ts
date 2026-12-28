import type { MetadataRoute } from "next";
import { CENTER } from "@/lib/config";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: `${CENTER.name} — IELTS, Multi-Level (CEFR), SAT & General English CBT`,
    short_name: CENTER.name,
    description: CENTER.tagline,
    start_url: "/",
    display: "standalone",
    background_color: "#070c09",
    theme_color: "#15803d",
    icons: [
      {
        src: "/icon.svg",
        sizes: "any",
        type: "image/svg+xml",
      },
      {
        src: "/logo-800.png",
        sizes: "800x800",
        type: "image/png",
      },
      {
        src: "/logo.png",
        sizes: "512x512",
        type: "image/png",
      },
    ],
  };
}
