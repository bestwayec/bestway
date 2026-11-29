import { useTranslations } from "next-intl";
import { H2, WRAP } from "./styles";
import { cn } from "@/lib/utils";

const GROUPS = [
  { key: "students", gold: false },
  { key: "teachers", gold: false },
  { key: "parents", gold: true },
] as const;

export function Audiences() {
  const t = useTranslations("home.audiences");
  return (
    <section id="parents" aria-labelledby="audiences-title" className={cn(WRAP, "scroll-mt-4 py-20 min-[860px]:py-28")}>
      <h2 id="audiences-title" className={cn(H2, "mb-14 max-w-[760px]")}>{t("title")}</h2>
      <div className="flex flex-wrap gap-5">
        {GROUPS.map(({ key, gold }) => (
          <div
            key={key}
            className={cn(
              "flex-[1_1_300px] rounded-bw-card border p-8",
              gold ? "border-bw-gold-border bg-bw-gold-surface" : "border-border bg-surface",
            )}
          >
            <h3 className={cn("lbl-landing mb-5", gold ? "text-bw-gold" : "text-brand-hover")}>{t(`${key}Label`)}</h3>
            <ul className="m-0 list-none space-y-3 p-0">
              {([1, 2, 3] as const).map((n) => (
                <li key={n} className={n === 1 ? "text-fg" : gold ? "text-bw-gold-text" : "text-fg-muted"}>
                  {t(`${key}${n}`)}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </section>
  );
}
