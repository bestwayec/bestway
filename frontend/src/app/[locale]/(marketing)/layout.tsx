import { setRequestLocale } from "next-intl/server";
import { SiteHeader } from "@/components/marketing/site-header";
import { SiteFooter } from "@/components/marketing/site-footer";
import { LANDING_THEME_CLASS } from "@/lib/landing-fonts";

/**
 * Marketing pages (home, /news, /demo, /desktop, /download) always render on the dark landing theme,
 * whatever the visitor chose for the app: `.dark` + `.bw-landing` scope the tokens to this subtree.
 */
export default async function MarketingLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);

  return (
    <div className={`${LANDING_THEME_CLASS} flex min-h-dvh flex-col overflow-x-clip`}>
      <div className="mobile-app-hide">
        <SiteHeader themeClass={LANDING_THEME_CLASS} />
      </div>
      <main className="flex-1 overflow-x-clip">{children}</main>
      <div className="mobile-app-hide">
        <SiteFooter />
      </div>
    </div>
  );
}
