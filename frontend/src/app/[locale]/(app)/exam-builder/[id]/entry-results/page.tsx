import { setRequestLocale } from "next-intl/server";
import { getSessionRole } from "@/lib/auth";
import { Forbidden } from "@/components/exam-builder/Forbidden";
import { EntryExamResultsView } from "@/components/teacher/EntryExamResultsView";

export default async function EntryExamResultsPage({
  params,
}: {
  params: Promise<{ locale: string; id: string }>;
}) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  const role = await getSessionRole();
  if (role !== "teacher" && role !== "admin" && role !== "super_admin") {
    return <Forbidden />;
  }
  return <EntryExamResultsView examId={id} />;
}
