import { setRequestLocale } from "next-intl/server";
import { getSessionRole } from "@/lib/auth";
import { Forbidden } from "@/components/exam-builder/Forbidden";
import { EntryExamResultsView } from "@/components/teacher/EntryExamResultsView";

export default async function EntryExamResultsPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string; id: string }>;
  searchParams?: Promise<{ room?: string; roomId?: string }>;
}) {
  const { locale, id } = await params;
  const sp = searchParams ? await searchParams : undefined;
  const rawRoom = sp?.room ?? sp?.roomId;
  const initialRoomId = typeof rawRoom === "string" && rawRoom.trim() ? rawRoom.trim() : null;
  setRequestLocale(locale);
  const role = await getSessionRole();
  if (role !== "teacher" && role !== "admin" && role !== "super_admin") {
    return <Forbidden />;
  }
  return <EntryExamResultsView examId={id} initialRoomId={initialRoomId} />;
}
