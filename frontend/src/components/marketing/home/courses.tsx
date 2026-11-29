import { useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import { ALT_SECTION, H2, WRAP } from "./styles";
import { cn } from "@/lib/utils";

const COURSES = [
  { key: "ielts", href: "/demo", link: "tryFormat" },
  { key: "multilevel", href: "/demo", link: "tryFormat" },
  { key: "sat", href: "/#contact", link: "askCourse" },
] as const;

export function Courses() {
  const t = useTranslations("home.courses");
  return (
    <section id="courses" aria-labelledby="courses-title" className={cn(ALT_SECTION, "scroll-mt-4")}>
      <div className={cn(WRAP, "py-20 min-[860px]:py-24")}>
        <div className="mb-12 flex flex-wrap items-end justify-between gap-6">
          <h2 id="courses-title" className={cn(H2, "max-w-[640px]")}>
            {t("titleLine1")}
            <br />
            {t("titleLine2")}
          </h2>
          <p className="m-0 max-w-[360px] text-fg-subtle">{t("lead")}</p>
        </div>
        <ol className="m-0 grid list-none border-t border-border-strong p-0 min-[860px]:grid-cols-3">
          {COURSES.map((c, i) => (
            <li
              key={c.key}
              className={cn(
                "border-border py-8 max-[859px]:border-b max-[859px]:last:border-b-0",
                i === 0 && "min-[860px]:pr-8",
                i === 1 && "min-[860px]:px-8",
                i === 2 && "min-[860px]:pl-8",
                i < 2 && "min-[860px]:border-r",
              )}
            >
              <p aria-hidden className="font-display m-0 font-bold text-bw-gold">0{i + 1}</p>
              <h3 className="font-display mt-4 mb-2 text-[34px] leading-[1.2] font-bold">{t(`${c.key}Name`)}</h3>
              <p className="m-0 mb-5 text-fg-muted">{t(`${c.key}Text`)}</p>
              <p className="m-0 mb-6">
                <span className="inline-block rounded-full border border-bw-line-strong px-3.5 py-1.5 text-sm font-bold">
                  {t(`${c.key}Target`)}
                </span>
              </p>
              <Link href={c.href} className="inline-flex min-h-11 items-center font-bold text-brand-hover hover:underline">
                {t(c.link)} <span aria-hidden>&nbsp;→</span>
              </Link>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}
