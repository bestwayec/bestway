"use client";

import * as React from "react";
import { AnimatePresence, m, useReducedMotion } from "motion/react";
import { ChevronDown } from "lucide-react";
import { useTranslations } from "next-intl";
import { MOTION_DURATION, MOTION_EASE, Reveal } from "@/components/motion";
import { CENTER } from "@/lib/config";
import { cn, formatPhone } from "@/lib/utils";
import { H2, WRAP } from "./styles";

const ITEMS = ["1", "2", "3", "4"] as const;

/**
 * Accordion (WAI-ARIA disclosure pattern): real buttons with aria-expanded/aria-controls, first item open.
 * Smooth height & opacity transition respecting prefers-reduced-motion.
 */
export function Faq() {
  const t = useTranslations("home.faq");
  const baseId = React.useId();
  const prefersReduced = useReducedMotion();
  const [open, setOpen] = React.useState<Set<string>>(() => new Set(["1"]));

  const toggle = (id: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <section id="faq" aria-labelledby="faq-title" className="scroll-mt-4 border-t border-border bg-bg-subtle">
      <div className={cn(WRAP, "flex flex-wrap items-start gap-14 py-20 min-[860px]:py-24")}>
        <Reveal className="flex-[1_1_300px]">
          <h2 id="faq-title" className={H2}>{t("title")}</h2>
        </Reveal>
        <div className="min-w-0 flex-[2_1_520px] border-t border-border-strong">
          {ITEMS.map((n) => {
            const isOpen = open.has(n);
            const btnId = `${baseId}-q${n}`;
            const panelId = `${baseId}-a${n}`;
            return (
              <div key={n} className="border-b border-border py-5">
                <h3 className="m-0 text-[19px] leading-snug font-bold tracking-normal">
                  <button
                    type="button"
                    id={btnId}
                    aria-expanded={isOpen}
                    aria-controls={panelId}
                    onClick={() => toggle(n)}
                    className="flex min-h-11 w-full items-center justify-between gap-4 rounded-md text-left transition-colors hover:text-brand-hover"
                  >
                    <span>{t(`q${n}`)}</span>
                    <ChevronDown
                      aria-hidden
                      className={cn(
                        "size-5 shrink-0 transition-transform duration-200",
                        isOpen ? "rotate-180 text-brand-hover" : "text-fg-subtle",
                      )}
                    />
                  </button>
                </h3>
                <AnimatePresence initial={false}>
                  {isOpen ? (
                    <m.div
                      key={panelId}
                      id={panelId}
                      role="region"
                      aria-labelledby={btnId}
                      initial={prefersReduced ? false : { opacity: 0, height: 0 }}
                      animate={{ opacity: 1, height: "auto" }}
                      exit={prefersReduced ? undefined : { opacity: 0, height: 0 }}
                      transition={{ duration: MOTION_DURATION.base, ease: MOTION_EASE.out }}
                      className="overflow-hidden"
                    >
                      <p className="m-0 pt-3 pb-1 text-fg-muted">
                        {n === "4" ? t("a4", { phone: formatPhone(CENTER.phone) }) : t(`a${n}`)}
                      </p>
                    </m.div>
                  ) : null}
                </AnimatePresence>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
