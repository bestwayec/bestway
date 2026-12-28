import Image from "next/image";
import { useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import { CENTER } from "@/lib/config";
import { formatPhone } from "@/lib/utils";

/** Marketing footer + contact block (design/bestway-home.html), ending in the "BEST WAY" wordmark. */
export function SiteFooter() {
  const t = useTranslations("home.footer");
  const year = new Date().getFullYear();
  const link = "inline-flex min-h-11 items-center hover:text-brand-hover";

  return (
    <footer id="contact" className="scroll-mt-4 overflow-hidden border-t border-border">
      <div className="mx-auto max-w-[1200px] px-5 pt-20 min-[860px]:px-8 min-[860px]:pt-24">
        <div className="flex flex-wrap justify-between gap-12">
          <div className="min-w-0 flex-[1_1_420px]">
            <Image
              src="/logo-transparent.png"
              alt="BestWay"
              width={1024}
              height={367}
              sizes="179px"
              className="mb-8 block h-16 w-auto"
            />
            <p className="lbl-landing mb-4">{t("contactLabel")}</p>
            <p className="font-display mb-2 text-[clamp(32px,4vw,48px)] leading-[1.1] font-bold">
              <a href={`tel:${CENTER.phone.replace(/\s/g, "")}`} className="hover:text-brand-hover">
                {formatPhone(CENTER.phone)}
              </a>
            </p>
            <p className="mb-1 text-xl">
              <a href={`mailto:${CENTER.email}`} className={link}>
                {CENTER.email}
              </a>
            </p>
            <p className="text-fg-muted">
              <a href={CENTER.mapUrl} target="_blank" rel="noopener noreferrer" className={link}>
                {CENTER.address}
              </a>
            </p>
          </div>

          <div className="flex flex-[1_1_420px] flex-wrap gap-x-12 gap-y-8">
            <FooterColumn label={t("coursesLabel")}>
              <Link href="/#courses" className={link}>IELTS</Link>
              <Link href="/#courses" className={link}>Multi-Level (CEFR)</Link>
              <Link href="/#courses" className={link}>Digital SAT</Link>
              <Link href="/#courses" className={link}>General English</Link>
            </FooterColumn>
            <FooterColumn label={t("platformLabel")}>
              <Link href="/login" className={link}>{t("signIn")}</Link>
              <Link href="/desktop" className={link}>{t("desktopApp")}</Link>
              <Link href="/#test" className={link}>{t("freeTest")}</Link>
              <Link href="/news" className={link}>{t("news")}</Link>
            </FooterColumn>
            <FooterColumn label={t("brandLabel")}>
              <span className="text-fg-muted">{t("founder", { name: CENTER.founder })}</span>
              <span className="text-fg-muted">{t("established", { year: CENTER.established })}</span>
            </FooterColumn>
          </div>
        </div>

        <div className="mt-[72px] flex flex-wrap justify-between gap-4 border-t border-border py-6 text-sm text-fg-subtle">
          <span>{t("rights", { year })}</span>
          <span>{t("slogan")}</span>
        </div>
      </div>

      {/* Sized in vw so the whole word always fits the viewport; capped at 280px. */}
      <p
        aria-hidden
        className="font-display m-0 pt-2 pb-8 text-center text-[min(19vw,280px)] leading-[0.9] font-extrabold tracking-[-0.03em] whitespace-nowrap text-fg select-none"
      >
        Best<span className="text-brand">Way</span>
      </p>
    </footer>
  );
}

function FooterColumn({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-[140px] flex-[1_1_140px] flex-col">
      <p className="lbl-landing mb-3">{label}</p>
      {children}
    </div>
  );
}
