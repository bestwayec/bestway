import { useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import { Reveal, StaggerGroup, StaggerItem } from "@/components/motion";
import { ALT_SECTION, H2, WRAP } from "./styles";
import { cn } from "@/lib/utils";

const COURSES = [
  { key: "ielts", href: "/demo", link: "tryFormat" },
  { key: "multilevel", href: "/demo", link: "tryFormat" },
  { key: "sat", href: "/#contact", link: "askCourse" },
  { key: "generalEnglish", href: "/#test", link: "tryFormat" },
] as const;

export function Courses() {
  const t = useTranslations("home.courses");
  return (
    <section id="courses" aria-labelledby="courses-title" className={cn(ALT_SECTION, "scroll-mt-4")}>
      <div className={cn(WRAP, "py-20 min-[860px]:py-24")}>
        <Reveal className="mb-12 flex flex-wrap items-end justify-between gap-6">
          <h2 id="courses-title" className={cn(H2, "max-w-[640px]")}>
            {t("titleLine1")}
            <br />
            {t("titleLine2")}
          </h2>
          <p className="m-0 max-w-[380px] text-fg-subtle">{t("lead")}</p>
        </Reveal>
        <StaggerGroup className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {COURSES.map((c, i) => (
            <StaggerItem key={c.key} className="flex">
              <article className="bw-card-interactive flex w-full flex-col justify-between rounded-dialog border border-border bg-surface p-6">
                <div>
                  <p aria-hidden className="font-mono m-0 text-sm font-bold text-brand">
                    0{i + 1}
                  </p>
                  <h3 className="font-display mt-3.5 mb-2.5 text-[28px] leading-[1.15] font-bold">
                    {t(`${c.key}Name`)}
                  </h3>
                  <p className="m-0 mb-5 text-sm leading-relaxed text-fg-muted">{t(`${c.key}Text`)}</p>
                </div>
                <div>
                  <p className="m-0 mb-5">
                    <span className="inline-block rounded-full border border-bw-line-strong bg-bg-subtle px-3.5 py-1 text-xs font-bold text-fg">
                      {t(`${c.key}Target`)}
                    </span>
                  </p>
                  <Link
                    href={c.href}
                    className="inline-flex min-h-11 items-center font-bold text-brand-hover hover:underline"
                  >
                    {t(c.link)} <span aria-hidden>&nbsp;→</span>
                  </Link>
                </div>
              </article>
            </StaggerItem>
          ))}
        </StaggerGroup>
      </div>
    </section>
  );
}
