import { useTranslations } from "next-intl";
import { ALT_SECTION, H2, WRAP } from "./styles";
import { cn } from "@/lib/utils";

const ITEMS = ["guard", "vocab", "marking", "bot"] as const;

export function Platform() {
  const t = useTranslations("home.platform");
  return (
    <section aria-labelledby="platform-title" className={ALT_SECTION}>
      <div className={cn(WRAP, "py-20 min-[860px]:py-24")}>
        <p className="lbl-landing mb-4">{t("label")}</p>
        <h2 id="platform-title" className={cn(H2, "mb-12 max-w-[760px]")}>{t("title")}</h2>
        <ul className="m-0 list-none border-t border-border-strong p-0">
          {ITEMS.map((k) => (
            <li key={k} className="flex flex-wrap items-baseline gap-x-6 gap-y-2 border-b border-border py-7">
              <h3 className="font-display m-0 flex-[1_1_280px] text-[26px] leading-[1.25] font-bold">{t(`${k}Title`)}</h3>
              <p className="m-0 flex-[2_1_420px] text-fg-muted">{t(`${k}Text`)}</p>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
