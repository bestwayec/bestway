import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import { THEME_INIT_SCRIPT } from "@/lib/theme-init";
import { notFound } from "next/navigation";
import { hasLocale, NextIntlClientProvider } from "next-intl";
import { getMessages, setRequestLocale } from "next-intl/server";
import { Providers } from "@/components/providers";
import { CENTER } from "@/lib/config";
import { routing } from "@/i18n/routing";
import { buildOrganizationGraph, serializeJsonLd } from "@/seo/structured-data";
import "../globals.css";

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1.0,
  maximumScale: 5.0,
  userScalable: true,
  viewportFit: "cover",
};

// Inter & JetBrains Mono — 100% self-hosted locally in src/app/fonts (Latin + Uzbek oʻ/gʻ + Cyrillic via fontsource).
const inter = localFont({
  src: "../fonts/inter-latin-wght-normal.woff2",
  weight: "400 700",
  variable: "--font-inter",
  display: "swap",
  preload: true,
  fallback: ["system-ui", "sans-serif"],
  adjustFontFallback: "Arial",
});

const jetbrainsMono = localFont({
  src: "../fonts/jetbrains-mono-latin-wght-normal.woff2",
  weight: "400 700",
  variable: "--font-jetbrains-mono",
  display: "swap",
  preload: true,
  fallback: ["ui-monospace", "SFMono-Regular", "Menlo", "monospace"],
});

// Qo'llab-quvvatlanadigan tillarni build vaqtida oldindan render qilamiz.
export function generateStaticParams() {
  return routing.locales.map((locale) => ({ locale }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;

  const title =
    locale === "en"
      ? "BestWay — IELTS, Multilevel (CEFR), SAT & General English CBT Exams"
      : "BestWay — IELTS, Multilevel (CEFR), SAT va General English CBT Mock Imtihonlar";
  const description =
    locale === "en"
      ? "BestWay — computer-delivered IELTS, Multi-Level (CEFR), Digital SAT, and General English mock exams with proctoring, teacher grading, and progress analytics in Uzbekistan."
      : "BestWay (Shofirkon, Buxoro) — kompyuterda IELTS, Multilevel (CEFR), Digital SAT va General English mock imtihonlar, onlayn nazorat, o'qituvchi tekshiruvi va natijalar tahlili.";

  const baseUrl = "https://bestwayec.uz";
  const canonicalUrl = locale === "uz" ? baseUrl : `${baseUrl}/${locale}`;

  return {
    metadataBase: new URL(baseUrl),
    title: {
      default: title,
      template: "%s | BestWay",
    },
    description,
    applicationName: "BestWay",
    keywords: [
      "BestWay",
      "bestwayec",
      "bestwayec.uz",
      "BestWay Shofirkon",
      "BestWay Buxoro",
      "IELTS mock test Uzbekistan",
      "IELTS CBT mock exam",
      "Multilevel CEFR mock test",
      "Digital SAT mock exam",
      "General English CBT test",
      "DTM milliy sertifikat",
      "BMB milliy sertifikat",
      "Shofirkon ingliz tili",
      "Buxoro IELTS",
    ],
    authors: [{ name: CENTER.founder }],
    creator: "BestWay",
    publisher: "BestWay",
    alternates: {
      canonical: canonicalUrl,
      languages: {
        uz: baseUrl,
        en: `${baseUrl}/en`,
        "x-default": baseUrl,
      },
    },
    openGraph: {
      title,
      description,
      url: canonicalUrl,
      siteName: "BestWay",
      locale: locale === "uz" ? "uz_UZ" : "en_US",
      type: "website",
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
    },
    robots: {
      index: true,
      follow: true,
      googleBot: {
        index: true,
        follow: true,
        "max-video-preview": -1,
        "max-image-preview": "large",
        "max-snippet": -1,
      },
    },
  };
}

export default async function LocaleLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;

  // Noma'lum til — 404 (middleware odatda bunga yo'l qo'ymaydi, lekin himoya sifatida)
  if (!hasLocale(routing.locales, locale)) {
    notFound();
  }

  // Statik render uchun tilni so'rov kontekstiga bog'laymiz
  setRequestLocale(locale);

  const messages = await getMessages();
  const safeJsonLd = serializeJsonLd(buildOrganizationGraph(locale));

  return (
    // Light by default; THEME_INIT_SCRIPT applies a remembered dark choice before the first paint.
    <html
      lang={locale}
      data-scroll-behavior="smooth"
      className={`${inter.variable} ${jetbrainsMono.variable} h-full`}
      suppressHydrationWarning
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: safeJsonLd }}
        />
      </head>
      <body className="flex min-h-full flex-col antialiased">
        <NextIntlClientProvider messages={messages}>
          <Providers>{children}</Providers>
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
