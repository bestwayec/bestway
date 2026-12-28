import type { Metadata } from "next";
import { setRequestLocale } from "next-intl/server";
import { PRIVATE_ROBOTS } from "@/seo/structured-data";

export const metadata: Metadata = {
  robots: PRIVATE_ROBOTS,
};

/**
 * Chromeless group for full-screen experiences (demo exam runner).
 * No SiteHeader / SiteFooter — the page provides its own chrome.
 */
export default async function FullscreenLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);

  return <div className="min-h-dvh overflow-x-clip">{children}</div>;
}
