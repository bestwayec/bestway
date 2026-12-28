import type { Metadata } from "next";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { Hero } from "@/components/marketing/home/hero";
import { Courses } from "@/components/marketing/home/courses";
import { MockExams } from "@/components/marketing/home/mock-exams";
import { Platform } from "@/components/marketing/home/platform";
import { Audiences } from "@/components/marketing/home/audiences";
import { Teachers, type TeacherProfile } from "@/components/marketing/home/teachers";
import { TestCta } from "@/components/marketing/home/test-cta";
import { Faq } from "@/components/marketing/home/faq";
import { ContactMap } from "@/components/marketing/home/contact-map";
import { getSessionRole } from "@/lib/auth";
import { MobileLandingGate } from "@/components/mobile/mobile-landing-gate";
import { getGalleryImages, getTeachersPublic } from "@/lib/public-api";
import { CENTER } from "@/lib/config";
import { formatPhone } from "@/lib/utils";
import { buildFaqJsonLd, serializeJsonLd } from "@/seo/structured-data";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const isEn = locale === "en";
  const tm = await getTranslations({ locale, namespace: "marketing" });
  const title = tm("metaTitle");
  const description = tm("metaDescription");

  return {
    title: { absolute: title },
    description,
    keywords: [
      "BestWay",
      "bestwayec",
      "bestwayec.uz",
      "IELTS mock test",
      "Multilevel CEFR mock test",
      "Digital SAT mock exam",
      "General English CBT",
      "DTM milliy sertifikat",
      "BMB milliy sertifikat",
      "Shofirkon IELTS",
      "Buxoro IELTS",
    ],
    alternates: {
      canonical: isEn ? "https://bestwayec.uz/en" : "https://bestwayec.uz",
      languages: {
        uz: "https://bestwayec.uz",
        en: "https://bestwayec.uz/en",
        "x-default": "https://bestwayec.uz",
      },
    },
    openGraph: {
      title,
      description,
      url: isEn ? "https://bestwayec.uz/en" : "https://bestwayec.uz",
      siteName: "BestWay",
      locale: isEn ? "en_US" : "uz_UZ",
      type: "website",
    },
  };
}

/** Home page — BestWay landing. Header and footer (#contact) come from the marketing layout. */
export default async function HomePage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);

  const [t, tFaq, galleryImages, role] = await Promise.all([
    getTranslations("home.teachers"),
    getTranslations("home.faq"),
    getGalleryImages(),
    getSessionRole(),
  ]);
  const isAuthenticated = !!role;
  const teachersFallback = galleryImages.length === 0 ? await getTeachersPublic() : [];
  // Teacher cards render from real CMS data: gallery labels ("Name — IELTS 8.5")
  // or `/teachers` records (name / specialty / achievement / photo).
  const teachers: TeacherProfile[] =
    galleryImages.length > 0
      ? galleryImages.map((g) => {
          const { name, achievement } = splitGalleryLabel(g.label);
          return {
            id: g.id,
            name: name || t("defaultName"),
            achievement,
            photoUrl: g.image,
            profileUrl: g.link,
          };
        })
      : teachersFallback.map((teacher) => ({
          id: teacher.id,
          name: teacher.name,
          title: teacher.specialty,
          achievement: teacher.achievement,
          photoUrl: teacher.photoUrl,
          profileUrl: teacher.socialUrl,
        }));

  const faqJsonLd = serializeJsonLd(
    buildFaqJsonLd([
      { question: tFaq("q1"), answer: tFaq("a1") },
      { question: tFaq("q2"), answer: tFaq("a2") },
      { question: tFaq("q3"), answer: tFaq("a3") },
      { question: tFaq("q4"), answer: tFaq("a4", { phone: formatPhone(CENTER.phone) }) },
    ]),
  );

  return (
    <MobileLandingGate locale={locale} isAuthenticated={isAuthenticated}>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: faqJsonLd }}
      />
      <Hero />
      <Courses />
      <MockExams isAuthenticated={isAuthenticated} />
      <Platform />
      <Audiences />
      {/* Shown only when real teacher profiles exist (no "coming soon" placeholder). */}
      {teachers.length > 0 && <Teachers teachers={teachers} />}
      <div className={teachers.length > 0 ? "pt-20 min-[860px]:pt-28" : undefined}>
        <TestCta isAuthenticated={isAuthenticated} />
      </div>
      <Faq />
      <ContactMap />
    </MobileLandingGate>
  );
}

/** Gallery labels look like "Sardor Karimov — IELTS 8.5": name + proof. */
function splitGalleryLabel(label?: string): { name: string; achievement?: string } {
  if (!label) return { name: "" };
  const parts = label.split(/\s+[—–-]\s+/).map((p) => p.trim());
  const [name, ...rest] = parts;
  const achievement = rest.join(" — ").trim();
  return { name: name ?? "", achievement: achievement || undefined };
}
