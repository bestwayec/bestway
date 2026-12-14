import { setRequestLocale } from "next-intl/server";
import { MessengerView } from "@/components/chat/MessengerView";

export default async function MessagesPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <MessengerView />;
}
