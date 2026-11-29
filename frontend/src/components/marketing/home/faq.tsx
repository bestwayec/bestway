"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { CENTER } from "@/lib/config";
import { cn, formatPhone } from "@/lib/utils";
import { H2, WRAP } from "./styles";

const ITEMS = ["1", "2", "3", "4"] as const;

/**
 * Accordion (WAI-ARIA disclosure pattern): real buttons with aria-expanded/aria-controls, first item open.
 * Closed answers stay in the DOM with `hidden`.
 */
export function Faq() {
  const t = useTranslations("home.faq");
  const baseId = React.useId();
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
        <h2 id="faq-title" className={cn(H2, "flex-[1_1_300px]")}>{t("title")}</h2>
        <div className="min-w-0 flex-[2_1_520px] border-t border-border-strong">
          {ITEMS.map((n) => {
            const isOpen = open.has(n);
            const btnId = `${baseId}-q${n}`;
            const panelId = `${baseId}-a${n}`;
            return (
              <div key={n} className="border-b border-border py-6">
                <h3 className="m-0 text-[19px] leading-snug font-bold tracking-normal">
                  <button
                    type="button"
                    id={btnId}
                    aria-expanded={isOpen}
                    aria-controls={panelId}
                    onClick={() => toggle(n)}
                    className="flex min-h-11 w-full items-center justify-between gap-4 rounded-md text-left"
                  >
                    <span>{t(`q${n}`)}</span>
                    <span aria-hidden className={cn("text-2xl leading-none", isOpen ? "text-brand-hover" : "text-fg-subtle")}>
                      {isOpen ? "−" : "+"}
                    </span>
                  </button>
                </h3>
                <div id={panelId} role="region" aria-labelledby={btnId} hidden={!isOpen}>
                  <p className="m-0 mt-3 text-fg-muted">
                    {n === "4" ? t("a4", { phone: formatPhone(CENTER.phone) }) : t(`a${n}`)}
                  </p>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
