import { setRequestLocale } from "next-intl/server";
import { GeneralEnglishExamPageView } from "@/components/general-english/GeneralEnglishExamPageView";

export default async function GeneralEnglishExamPage({
  params,
}: {
  params: Promise<{ locale: string; id: string }>;
}) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  const examId = decodeURIComponent(id);
  return <GeneralEnglishExamPageView examId={examId} />;
}
