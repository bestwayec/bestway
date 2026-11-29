import { useTranslations } from "next-intl";
import { BTN_OUTLINE, BTN_PRIMARY, WRAP } from "./styles";
import { cn } from "@/lib/utils";

export function Hero() {
  const t = useTranslations("home.hero");
  const stats = [
    { value: t("stat1Value"), label: t("stat1Label") },
    { value: t("stat2Value"), label: t("stat2Label") },
    { value: t("stat3Value"), label: t("stat3Label") },
  ];

  return (
    <section id="top" className={cn(WRAP, "pt-14 pb-20 min-[860px]:pt-[88px] min-[860px]:pb-24")}>
      <p className="lbl-landing mb-7">{t("eyebrow")}</p>
      <h1 className="font-display m-0 text-[clamp(48px,10.5vw,156px)] leading-[0.92] font-extrabold">
        {t("sloganLead")} <span className="text-brand">{t("sloganAccent")}</span>
        <br />
        <span className="text-bw-dim">{t("sloganRest")}</span>
      </h1>

      <div className="mt-12 flex flex-wrap items-start gap-14 min-[860px]:mt-16">
        <div className="min-w-0 flex-[1_1_420px]">
          <p className="m-0 max-w-[520px] text-[19px] leading-[1.55] text-fg-muted min-[860px]:text-[21px]">{t("lead")}</p>
          <div className="mt-9 flex flex-wrap gap-3">
            <a href="#test" className={cn(BTN_PRIMARY, "px-[26px] py-[18px] text-[17px] max-[479px]:w-full")}>
              {t("ctaTest")} <span aria-hidden>&nbsp;→</span>
            </a>
            <a href="#exams" className={cn(BTN_OUTLINE, "px-[26px] py-[18px] text-[17px] max-[479px]:w-full")}>
              {t("ctaDemo")}
            </a>
          </div>
          <div className="mt-12 flex flex-wrap border-t border-border">
            {stats.map((s, i) => (
              <div key={s.label} className={cn("flex-[1_1_140px] pt-5", i < 2 && "pr-5")}>
                <p className="font-display m-0 text-[34px] leading-[1.3] font-bold">{s.value}</p>
                <p className="m-0 text-sm text-fg-subtle">{s.label}</p>
              </div>
            ))}
          </div>
        </div>
        <ExamPreview />
      </div>
    </section>
  );
}

/** Decorative sample of the exam window — not interactive, hidden from assistive tech. */
function ExamPreview() {
  const t = useTranslations("home.hero.preview");
  const option = "rounded-control border px-3.5 py-[11px] text-[13px]";
  return (
    <div aria-hidden className="min-w-0 flex-[1_1_440px] overflow-hidden rounded-[22px] border border-border bg-surface select-none">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-5 py-3.5 text-[13px] text-fg-subtle">
        <span>{t("header")}</span>
        <span className="font-bold text-brand-hover tabular-nums">{t("timer")}</span>
      </div>
      <div className="flex flex-wrap">
        <div className="flex-[1_1_220px] border-border p-[22px] text-sm leading-[1.7] text-fg-muted min-[700px]:border-r">
          <p className="m-0 mb-2.5 font-bold text-fg">{t("passageTitle")}</p>
          <p className="m-0">
            {t("passageBefore")}{" "}
            <mark className="rounded-[3px] bg-[#1f4a2e] px-[3px] py-px text-fg">{t("passageHighlight")}</mark>
            {t("passageAfter")}
          </p>
        </div>
        <div className="flex-[1_1_200px] p-[22px]">
          <p className="m-0 mb-3 text-sm font-bold">{t("question")}</p>
          <div className="flex flex-col gap-2">
            <span className={cn(option, "border-brand bg-brand-subtle font-bold text-fg")}>{t("optionTrue")}</span>
            <span className={cn(option, "border-border-strong font-semibold text-fg-muted")}>{t("optionFalse")}</span>
            <span className={cn(option, "border-border-strong font-semibold text-fg-muted")}>{t("optionNotGiven")}</span>
          </div>
        </div>
      </div>
      <div className="border-t border-border px-5 py-3 text-[13px] text-fg-subtle">{t("footer")}</div>
    </div>
  );
}
