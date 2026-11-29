import { useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import { BTN_OUTLINE, BTN_PRIMARY, H2, WRAP } from "./styles";
import { cn } from "@/lib/utils";

const BANDS = [
  { key: "listening", score: "9.0", width: "100%", tone: "bg-brand" },
  { key: "reading", score: "9.0", width: "100%", tone: "bg-brand" },
  { key: "writing", score: "6.5", width: "72%", tone: "bg-bw-gold" },
  { key: "speaking", score: "7.0", width: "78%", tone: "bg-bw-gold" },
] as const;

export function MockExams({ isAuthenticated }: { isAuthenticated: boolean }) {
  const t = useTranslations("home.exams");
  return (
    <section id="exams" aria-labelledby="exams-title" className={cn(WRAP, "scroll-mt-4 py-20 min-[860px]:py-28")}>
      <div className="flex flex-wrap items-center gap-16">
        <div className="min-w-0 flex-[1_1_460px]">
          <p className="lbl-landing mb-4">{t("label")}</p>
          <h2 id="exams-title" className={cn(H2, "mb-5")}>{t("title")}</h2>
          <p className="m-0 mb-8 max-w-[500px] text-fg-muted">{t("lead")}</p>
          <ul className="m-0 list-none border-t border-border p-0">
            {(["point1", "point2", "point3", "point4"] as const).map((k) => (
              <li key={k} className="flex gap-3 border-b border-border py-4">
                <span aria-hidden className="font-bold text-brand-hover">✓</span>
                <span>{t(k)}</span>
              </li>
            ))}
          </ul>
          <div className="mt-8 flex flex-wrap gap-3">
            <Link href="/demo" className={cn(BTN_PRIMARY, "max-[479px]:w-full")}>{t("demoCta")}</Link>
            <Link href={isAuthenticated ? "/mock" : "/login"} className={cn(BTN_OUTLINE, "max-[479px]:w-full")}>
              {t("fullCta")}
            </Link>
          </div>
        </div>

        <figure className="m-0 min-w-0 flex-[1_1_420px] rounded-[22px] border border-border bg-surface p-6 min-[480px]:p-9">
          <div className="mb-7 flex flex-wrap items-start justify-between gap-4">
            <div>
              <p className="lbl-landing">{t("overall")}</p>
              <p className="font-display m-0 mt-1 text-[72px] leading-none font-extrabold min-[480px]:text-[88px]">
                {t("overallValue")}
              </p>
            </div>
            <span className="rounded-full bg-brand-subtle px-3.5 py-2 text-sm font-bold text-brand-hover">{t("cefr")}</span>
          </div>
          <ul className="m-0 flex list-none flex-col gap-[18px] p-0" aria-label={t("sampleLabel")}>
            {BANDS.map((b) => (
              <li key={b.key}>
                <div className="flex justify-between text-[15px] font-semibold">
                  <span>{t(b.key)}</span>
                  <span>{b.score}</span>
                </div>
                <div aria-hidden className="mt-2 h-2 rounded-full bg-border">
                  <div className={cn("h-2 rounded-full", b.tone)} style={{ width: b.width }} />
                </div>
              </li>
            ))}
          </ul>
          <figcaption className="mt-7 border-t border-border pt-5 text-sm text-fg-subtle">
            {t("nextStep")}
            <br />
            {t("sampleNote")}
          </figcaption>
        </figure>
      </div>
    </section>
  );
}
