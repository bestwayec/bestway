import type { MetadataRoute } from "next";
import { SITE_URL } from "@/seo/structured-data";

export const PUBLIC_SITEMAP_ROUTES = [
  { path: "", priority: 1.0, changeFrequency: "daily" as const },
  { path: "/demo", priority: 0.9, changeFrequency: "weekly" as const },
  { path: "/desktop", priority: 0.8, changeFrequency: "weekly" as const },
  { path: "/download", priority: 0.8, changeFrequency: "weekly" as const },
  { path: "/news", priority: 0.7, changeFrequency: "weekly" as const },
] as const;

/**
 * Clean sitemap listing ONLY indexable public EN & UZ marketing routes.
 * Private / authenticated / exam-attempt routes are intentionally excluded.
 */
export default function sitemap(): MetadataRoute.Sitemap {
  const now = new Date();
  const entries: MetadataRoute.Sitemap = [];

  for (const { path, priority, changeFrequency } of PUBLIC_SITEMAP_ROUTES) {
    const uzUrl = `${SITE_URL}${path}`;
    const enUrl = `${SITE_URL}/en${path}`;
    const alternates = {
      languages: {
        uz: uzUrl,
        en: enUrl,
        "x-default": uzUrl,
      },
    };

    entries.push({
      url: uzUrl,
      lastModified: now,
      changeFrequency,
      priority,
      alternates,
    });

    entries.push({
      url: enUrl,
      lastModified: now,
      changeFrequency,
      priority: Math.max(0.6, Number((priority - 0.1).toFixed(1))),
      alternates,
    });
  }

  return entries;
}
