import { BookOpen, ClipboardCheck, Radio, ShieldCheck } from "lucide-react";
import { useTranslations } from "next-intl";
import { Reveal, StaggerGroup, StaggerItem } from "@/components/motion";
import { ALT_SECTION, H2, WRAP } from "./styles";
import { cn } from "@/lib/utils";

const ITEMS = [
  { key: "guard", Icon: ShieldCheck },
  { key: "vocab", Icon: BookOpen },
  { key: "marking", Icon: ClipboardCheck },
  { key: "bot", Icon: Radio },
] as const;

export function Platform() {
  const t = useTranslations("home.platform");
  return (
    <section aria-labelledby="platform-title" className={ALT_SECTION}>
      <div className={cn(WRAP, "py-20 min-[860px]:py-24")}>
        <Reveal>
          <p className="lbl-landing mb-4">{t("label")}</p>
          <h2 id="platform-title" className={cn(H2, "mb-12 max-w-[760px]")}>{t("title")}</h2>
        </Reveal>
        <StaggerGroup className="border-t border-border-strong">
          {ITEMS.map(({ key: k, Icon }) => (
            <StaggerItem key={k}>
              <div className="flex flex-wrap items-baseline gap-x-6 gap-y-2 border-b border-border py-7">
                <h3 className="font-display m-0 flex flex-[1_1_280px] items-center gap-3 text-[26px] leading-[1.25] font-bold">
                  <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-control border border-border bg-brand-subtle text-brand">
                    <Icon className="size-4" aria-hidden />
                  </span>
                  <span>{t(`${k}Title`)}</span>
                </h3>
                <p className="m-0 flex-[2_1_420px] text-fg-muted">{t(`${k}Text`)}</p>
              </div>
            </StaggerItem>
          ))}
        </StaggerGroup>
      </div>
    </section>
  );
}
