import { setRequestLocale } from "next-intl/server";
import { GeneralEnglishExamPageView } from "@/components/general-english/GeneralEnglishExamPageView";

export default async function GeneralEnglishExamPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string; id: string }>;
  searchParams?: Promise<{ preview?: string; room?: string; pin?: string }>;
}) {
  const { locale, id } = await params;
  const sp = searchParams ? await searchParams : {};
  setRequestLocale(locale);
  const examId = decodeURIComponent(id);
  const previewRequested = sp?.preview === "1" || sp?.preview === "true";
  return (
    <GeneralEnglishExamPageView
      examId={examId}
      previewRequested={previewRequested}
      liveRoomId={sp?.room || null}
      liveRoomPin={sp?.pin || null}
    />
  );
}
