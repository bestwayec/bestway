import { useTranslations } from "next-intl";
import { BTN_OUTLINE, BTN_PRIMARY, WRAP } from "./styles";
import { HeroExamPreview } from "./hero-exam-preview";
import { cn } from "@/lib/utils";

export function Hero() {
  const t = useTranslations("home.hero");
  const stats = [
    { value: t("stat1Value"), label: t("stat1Label") },
    { value: t("stat2Value"), label: t("stat2Label") },
    { value: t("stat3Value"), label: t("stat3Label") },
  ];

  return (
    <section id="top" className="bw-ambient-surface">
      <div className={cn(WRAP, "pt-14 pb-20 min-[860px]:pt-[88px] min-[860px]:pb-24")}>
        <p className="lbl-landing mb-7">{t("eyebrow")}</p>
        <h1 className="font-display m-0 text-[clamp(48px,10.5vw,156px)] leading-[0.92] font-extrabold">
          {t("sloganLead")} <span className="text-brand">{t("sloganAccent")}</span>
          <br />
          <span className="text-bw-dim">{t("sloganRest")}</span>
        </h1>

        <div className="mt-12 flex flex-wrap items-start gap-14 min-[860px]:mt-16">
          <div className="min-w-0 flex-[1_1_420px]">
            <p className="m-0 max-w-[520px] text-[19px] leading-[1.55] text-fg-muted min-[860px]:text-[21px]">
              {t("lead")}
            </p>
            <div className="mt-9 flex flex-wrap gap-3">
              <a
                href="#test"
                className={cn(
                  BTN_PRIMARY,
                  "px-[26px] py-[18px] text-[17px] active:scale-[0.98] max-[479px]:w-full",
                )}
              >
                {t("ctaTest")} <span aria-hidden>&nbsp;→</span>
              </a>
              <a
                href="#exams"
                className={cn(
                  BTN_OUTLINE,
                  "px-[26px] py-[18px] text-[17px] active:scale-[0.98] max-[479px]:w-full",
                )}
              >
                {t("ctaDemo")}
              </a>
            </div>
            <div className="mt-12 flex flex-wrap border-t border-border">
              {stats.map((s, i) => (
                <div key={s.label} className={cn("flex-[1_1_140px] pt-5", i < 2 && "pr-5")}>
                  <p className="font-display m-0 text-[34px] leading-[1.3] font-bold tabular-nums">{s.value}</p>
                  <p className="m-0 text-sm text-fg-subtle">{s.label}</p>
                </div>
              ))}
            </div>
          </div>
          <HeroExamPreview
            header={t("preview.header")}
            timer={t("preview.timer")}
            passageTitle={t("preview.passageTitle")}
            passageBefore={t("preview.passageBefore")}
            passageHighlight={t("preview.passageHighlight")}
            passageAfter={t("preview.passageAfter")}
            question={t("preview.question")}
            options={[
              t("preview.optionTrue"),
              t("preview.optionFalse"),
              t("preview.optionNotGiven"),
            ]}
            footer={t("preview.footer")}
          />
        </div>
      </div>
    </section>
  );
}
