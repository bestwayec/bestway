import type { Metadata } from "next";
import DesktopPage from "../desktop/page";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const isEn = locale === "en";
  const title = isEn
    ? "Download BestWay App (Windows, macOS, Linux, Android APK)"
    : "BestWay Ilovasini Yuklab Olish (Windows, macOS, Linux, Android APK)";
  const description = isEn
    ? "Download the BestWay exam and learning app for Windows 10/11, macOS, Linux, and Android APK. Kiosk mode, offline auto-save, and vocabulary practice."
    : "BestWay imtihon va o'quv ilovasini Windows, macOS, Linux va Android smartfoningizga bepul yuklab oling. Kiosk rejim va avtosaqlash bilan.";

  return {
    title,
    description,
    keywords: [
      "BestWay download",
      "BestWay yuklab olish",
      "BestWay app",
      "BestWay APK",
      "BestWay Android",
      "BestWay Windows",
      "BestWay desktop",
    ],
    alternates: {
      canonical: isEn ? "https://bestwayec.uz/en/download" : "https://bestwayec.uz/download",
      languages: {
        uz: "https://bestwayec.uz/download",
        en: "https://bestwayec.uz/en/download",
        "x-default": "https://bestwayec.uz/download",
      },
    },
    openGraph: {
      title: `${title} | BestWay`,
      description,
      url: isEn ? "https://bestwayec.uz/en/download" : "https://bestwayec.uz/download",
      siteName: "BestWay",
      locale: isEn ? "en_US" : "uz_UZ",
      type: "website",
    },
  };
}

export default DesktopPage;
