import type { MetadataRoute } from "next";
import { SITE_URL } from "@/seo/structured-data";

const PRIVATE_PREFIXES = [
  "/api/",
  "/admin/",
  "/super-admin/",
  "/teacher/",
  "/dashboard/",
  "/mock/",
  "/exam-builder/",
  "/results/",
  "/profile/",
  "/messages/",
  "/groups/",
  "/students/",
  "/staff/",
  "/payments/",
  "/attendance/",
  "/homework/",
  "/audit/",
  "/settings/",
  "/vocabulary/",
  "/bamboozle/",
  "/videos/",
  "/tests/",
  "/simulator/",
  "/notifications/",
  "/leaderboard/",
  "/children/",
  "/articles/",
  "/gallery/",
  "/exam-track/",
  "/login",
  "/register",
  "/dev/",
] as const;

const DISALLOW = [
  ...PRIVATE_PREFIXES,
  ...PRIVATE_PREFIXES.filter((p) => p !== "/api/").map((p) => `/en${p}`),
];

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: "*",
        allow: "/",
        disallow: DISALLOW,
      },
    ],
    sitemap: `${SITE_URL}/sitemap.xml`,
    host: SITE_URL,
  };
}
