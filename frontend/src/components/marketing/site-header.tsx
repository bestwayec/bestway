"use client";

import * as React from "react";
import Image from "next/image";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { Menu, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import { LanguageSwitcher } from "@/components/language-switcher";
import { useMe } from "@/hooks/use-me";
import { homePathForRole } from "@/lib/role-routing";
import { cn } from "@/lib/utils";

const NAV = [
  { hash: "courses", key: "courses" },
  { hash: "exams", key: "exams" },
  { hash: "parents", key: "parents" },
  { hash: "faq", key: "faq" },
  { hash: "contact", key: "contact" },
] as const;

const pill =
  "inline-flex min-h-11 items-center justify-center rounded-full px-5 text-[15px] font-bold transition-colors";
const greenPill = cn(pill, "bg-brand text-bw-on-green hover:bg-brand-hover hover:text-bw-on-green");

/**
 * Marketing header (design/bestway-home.html). Below 860px the inline links and "Sign in" move into an
 * accessible full-screen menu (Radix Dialog: focus trap, Esc closes, body scroll locked).
 * `themeClass` is the landing theme, re-applied to the portalled menu so it renders dark too.
 */
export function SiteHeader({ themeClass }: { themeClass: string }) {
  const t = useTranslations("home.nav");
  const { data: me } = useMe();
  const [open, setOpen] = React.useState(false);
  const triggerRef = React.useRef<HTMLButtonElement>(null);
  // Section to scroll to once the menu has closed: while it is open the scroll lock swallows the jump,
  // and returning focus to the burger would scroll back up.
  const [pendingHash, setPendingHash] = React.useState<string | null>(null);

  function onMenuLink(e: React.MouseEvent, hash: string) {
    setOpen(false);
    if (!document.getElementById(hash)) return; // another page: the link navigates to /#hash
    e.preventDefault();
    setPendingHash(hash);
  }

  React.useEffect(() => {
    if (open || !pendingHash) return;
    // Two frames: the dialog's scroll lock is released only after it unmounts.
    let raf = requestAnimationFrame(() => {
      raf = requestAnimationFrame(() => {
        document.getElementById(pendingHash)?.scrollIntoView({ block: "start" });
        window.history.pushState(null, "", `#${pendingHash}`);
        setPendingHash(null);
      });
    });
    return () => cancelAnimationFrame(raf);
  }, [open, pendingHash]);

  const account = me?.user
    ? { href: homePathForRole(me.user.role), label: t("dashboard") }
    : { href: "/login", label: t("signIn") };

  return (
    <header className="sticky top-0 z-40 border-b border-border bg-bg/90 backdrop-blur-md">
      <nav
        aria-label={t("main")}
        className="mx-auto flex max-w-[1200px] items-center justify-between gap-4 px-5 py-3.5 min-[860px]:px-8"
      >
        <Link href="/" aria-label={t("home")} className="shrink-0 rounded-md transition-opacity hover:opacity-90">
          <Image
            src="/logo-transparent.png"
            alt="BestWay"
            width={1024}
            height={367}
            priority
            sizes="134px"
            className="block h-10 w-auto min-[400px]:h-11"
          />
        </Link>

        <ul className="hidden items-center gap-8 text-[15px] font-semibold min-[860px]:flex">
          {NAV.map((item) => (
            <li key={item.hash}>
              <Link href={`/#${item.hash}`} className="inline-flex min-h-11 items-center hover:text-brand-hover">
                {t(item.key)}
              </Link>
            </li>
          ))}
        </ul>

        <div className="flex items-center gap-3">
          <div className="hidden min-[480px]:block">
            <LanguageSwitcher variant="landing" contentClassName={themeClass} />
          </div>
          <Link
            href={account.href}
            className="hidden min-h-11 items-center px-3.5 text-[15px] font-semibold hover:text-brand-hover min-[860px]:inline-flex"
          >
            {account.label}
          </Link>

          <DialogPrimitive.Root open={open} onOpenChange={setOpen}>
            <DialogPrimitive.Trigger
              ref={triggerRef}
              aria-label={t("openMenu")}
              className="inline-flex size-11 items-center justify-center rounded-xl border border-border-strong text-fg min-[860px]:hidden"
            >
              <Menu className="size-5" aria-hidden />
            </DialogPrimitive.Trigger>
            <DialogPrimitive.Portal>
              <DialogPrimitive.Overlay className="anim-fade fixed inset-0 z-50 bg-black/60" />
              <DialogPrimitive.Content
                aria-describedby={undefined}
                onCloseAutoFocus={(e) => {
                  // Return focus to the burger without scrolling: the default focus() jumps the page back
                  // to the header and cancels the scroll to the section the visitor just picked.
                  e.preventDefault();
                  triggerRef.current?.focus({ preventScroll: true });
                }}
                className={cn(
                  themeClass,
                  "anim-fade fixed inset-y-0 right-0 z-50 flex w-full max-w-sm flex-col overflow-y-auto overscroll-contain border-l border-border px-5 pt-[18px] pb-8",
                )}
              >
                <div className="flex items-center justify-between">
                  <DialogPrimitive.Title className="lbl-landing">{t("menuTitle")}</DialogPrimitive.Title>
                  <DialogPrimitive.Close
                    aria-label={t("closeMenu")}
                    className="inline-flex size-11 items-center justify-center rounded-xl border border-border-strong"
                  >
                    <X className="size-5" aria-hidden />
                  </DialogPrimitive.Close>
                </div>
                <ul className="mt-6 border-t border-border">
                  {NAV.map((item) => (
                    <li key={item.hash} className="border-b border-border">
                      <Link
                        href={`/#${item.hash}`}
                        onClick={(e) => onMenuLink(e, item.hash)}
                        className="font-display flex min-h-14 items-center text-2xl font-bold hover:text-brand-hover"
                      >
                        {t(item.key)}
                      </Link>
                    </li>
                  ))}
                </ul>
                <div className="mt-8 flex flex-col gap-3">
                  <LanguageSwitcher variant="landing" contentClassName={themeClass} />
                  <Link
                    href={account.href}
                    onClick={() => setOpen(false)}
                    className={cn(pill, "border border-bw-line-strong")}
                  >
                    {account.label}
                  </Link>
                  <Link href="/#test" onClick={(e) => onMenuLink(e, "test")} className={greenPill}>
                    {t("freeTest")}
                  </Link>
                </div>
              </DialogPrimitive.Content>
            </DialogPrimitive.Portal>
          </DialogPrimitive.Root>

          <Link href="/#test" className={cn(greenPill, "hidden min-[400px]:inline-flex")}>
            {t("freeTest")}
          </Link>
        </div>
      </nav>
    </header>
  );
}
