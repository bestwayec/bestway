import * as React from "react";
import { setRequestLocale } from "next-intl/server";
import { MessengerView } from "@/components/chat/MessengerView";

export default async function MessagesPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);
  return (
    <React.Suspense fallback={null}>
      <MessengerView />
    </React.Suspense>
  );
}
