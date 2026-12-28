"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import dynamic from "next/dynamic";
import { Reveal } from "@/components/motion";
import { cn } from "@/lib/utils";
import { WRAP } from "./styles";

// Loaded only when the visitor starts the test, so it costs nothing on first paint.
const ExpressPlacementTest = dynamic(
  () => import("@/components/placement/ExpressPlacementTest").then((m) => m.ExpressPlacementTest),
  { ssr: false },
);

/**
 * Green placement-test banner. It is the test's intro: "Start the free test" mounts the real
 * ExpressPlacementTest right below (autoStart), scrolls to it and moves focus there.
 */
export function TestCta({ isAuthenticated }: { isAuthenticated: boolean }) {
  const t = useTranslations("home.test");
  const [started, setStarted] = React.useState(false);
  const testRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    if (!started) return;
    const el = testRef.current;
    if (!el) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
    el.focus({ preventScroll: true });
  }, [started]);

  return (
    <section id="test" aria-labelledby="test-title" className={cn(WRAP, "scroll-mt-4 pb-20 min-[860px]:pb-28")}>
      <Reveal>
        <div className="rounded-[28px] bg-brand p-[clamp(28px,6vw,72px)] text-bw-on-green">
          <div className="flex flex-wrap items-end justify-between gap-10">
            <div className="min-w-0 flex-[1_1_520px]">
              <p className="m-0 mb-4 text-[13px] font-bold tracking-[0.12em] uppercase">{t("label")}</p>
              <h2 id="test-title" className="font-display m-0 text-[clamp(40px,6vw,76px)] leading-[0.98] font-extrabold">
                {t("titleLine1")}
                <br />
                {t("titleLine2")}
                <br />
                {t("titleLine3")}
              </h2>
              <p className="m-0 mt-6 max-w-[520px] text-lg">{t("lead")}</p>
            </div>
            <div className="w-full flex-[0_1_320px] max-[859px]:flex-auto">
              <button
                type="button"
                onClick={() => setStarted(true)}
                aria-expanded={started}
                aria-controls="placement-test"
                className="block w-full rounded-2xl bg-bg px-5 py-[22px] min-[480px]:px-7 text-center text-lg font-bold text-fg transition-all duration-150 hover:bg-surface active:scale-[0.98] focus-visible:outline-bg"
              >
                {t("cta")}&nbsp;<span aria-hidden>→</span>
              </button>
              <p className="m-0 mt-3.5 text-center text-[13px]">{t("note")}</p>
            </div>
          </div>
        </div>
      </Reveal>
      <div id="placement-test" ref={testRef} tabIndex={-1} className="scroll-mt-4 outline-none">
        {started && <ExpressPlacementTest autoStart isAuthenticated={isAuthenticated} className="mt-10" />}
      </div>
    </section>
  );
}
