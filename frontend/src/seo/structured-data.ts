import type { Metadata } from "next";
import { CENTER } from "@/lib/config";

export const SITE_URL = "https://bestwayec.uz";
export const BRAND_NAME = "BestWay";

export const PRIVATE_ROBOTS: NonNullable<Metadata["robots"]> = {
  index: false,
  follow: false,
  googleBot: {
    index: false,
    follow: false,
  },
};

export function buildLocaleAlternates(path: string, locale: string) {
  const normalized = path === "/" ? "" : path.startsWith("/") ? path : `/${path}`;
  const uzUrl = `${SITE_URL}${normalized}`;
  const enUrl = `${SITE_URL}/en${normalized}`;
  return {
    canonical: locale === "en" ? enUrl : uzUrl,
    languages: {
      uz: uzUrl,
      en: enUrl,
      "x-default": uzUrl,
    },
  };
}

export function buildOrganizationGraph(locale: string) {
  const isEn = locale === "en";
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "WebSite",
        "@id": `${SITE_URL}/#website`,
        url: SITE_URL,
        name: BRAND_NAME,
        alternateName: ["BestWay EC", "bestwayec.uz"],
        description: isEn
          ? "Computer-based IELTS, Multi-Level (CEFR), Digital SAT, and General English mock exams with proctoring and analytics."
          : "Kompyuterda IELTS, Multi-Level (CEFR), Digital SAT va General English mock imtihonlar va natijalar tahlili platformasi.",
        inLanguage: ["uz", "en"],
        publisher: {
          "@id": `${SITE_URL}/#organization`,
        },
      },
      {
        "@type": "EducationalOrganization",
        "@id": `${SITE_URL}/#organization`,
        name: BRAND_NAME,
        alternateName: ["BestWay", "bestwayec", "BestWay EC"],
        url: SITE_URL,
        logo: `${SITE_URL}/logo-800.png`,
        slogan: "Do your best, forget the rest.",
        description: isEn
          ? "English language & international CBT exam preparation platform for IELTS, Multi-Level (CEFR), Digital SAT, and General English in Shofirkon, Bukhara."
          : "Shofirkon, Buxoroda IELTS, Multi-Level (CEFR), Digital SAT va General English xalqaro imtihonlariga tayyorlov CBT platformasi.",
        founder: {
          "@type": "Person",
          name: CENTER.founder,
        },
        foundingDate: String(CENTER.established),
        address: {
          "@type": "PostalAddress",
          streetAddress: CENTER.address,
          addressLocality: "Shofirkon",
          addressRegion: "Buxoro viloyati",
          addressCountry: "UZ",
        },
        telephone: CENTER.phone,
        email: CENTER.email,
        sameAs: [CENTER.telegram, CENTER.instagram],
      },
    ],
  };
}

export interface FaqJsonLdItem {
  question: string;
  answer: string;
}

export function buildFaqJsonLd(items: FaqJsonLdItem[]) {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: items.map((item) => ({
      "@type": "Question",
      name: item.question,
      acceptedAnswer: {
        "@type": "Answer",
        text: item.answer,
      },
    })),
  };
}

export function serializeJsonLd(payload: unknown): string {
  return JSON.stringify(payload).replace(/</g, "\\u003c");
}
