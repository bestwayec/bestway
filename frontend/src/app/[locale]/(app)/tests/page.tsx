import { setRequestLocale } from "next-intl/server";
import { redirect } from "@/i18n/navigation";
import { getSessionRole } from "@/lib/auth";
import { StudentTestsView } from "@/components/tests/student-tests-view";
import { StaffTestsView } from "@/components/tests/staff-tests-view";

export default async function TestsPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams?: Promise<{ tab?: string; examId?: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);
  const query = searchParams ? await searchParams : undefined;
  const examId = query?.examId?.trim();
  if (query?.tab === "ge_exam" && examId) {
    redirect({ href: `/mock/general-english/${encodeURIComponent(examId)}`, locale });
  }
  const role = await getSessionRole();

  if (role === "student") return <StudentTestsView />;
  return <StaffTestsView />;
}
