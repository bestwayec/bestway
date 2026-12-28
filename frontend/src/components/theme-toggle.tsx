"use client";

import * as React from "react";
import { AnimatePresence, m, useReducedMotion } from "motion/react";
import { Moon, Sun } from "lucide-react";
import { useTheme } from "@/components/theme-provider";
import { MOTION_DURATION, MOTION_EASE } from "@/components/motion";
import { cn } from "@/lib/utils";

export function ThemeToggle({ className }: { className?: string }) {
  const { theme, setTheme } = useTheme();
  const prefersReduced = useReducedMotion();
  const [mounted, setMounted] = React.useState(false);

  React.useEffect(() => {
    setMounted(true);
  }, []);

  if (!mounted) {
    return (
      <div className="size-9 rounded-control border border-border bg-surface" aria-hidden="true" />
    );
  }

  const isDark = theme === "dark";

  return (
    <button
      type="button"
      onClick={() => setTheme(isDark ? "light" : "dark")}
      aria-label={isDark ? "Switch to light mode" : "Switch to dark mode"}
      title={isDark ? "Light mode" : "Dark mode"}
      className={cn(
        "inline-flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-control border border-border bg-surface text-fg-muted transition-colors hover:border-border-strong hover:bg-surface-hover hover:text-fg active:scale-95 focus-visible:outline-2 focus-visible:outline-brand",
        className,
      )}
    >
      <AnimatePresence mode="wait" initial={false}>
        <m.span
          key={isDark ? "sun" : "moon"}
          initial={prefersReduced ? false : { opacity: 0, rotate: -35, scale: 0.75 }}
          animate={{ opacity: 1, rotate: 0, scale: 1 }}
          exit={prefersReduced ? undefined : { opacity: 0, rotate: 35, scale: 0.75 }}
          transition={{ duration: MOTION_DURATION.fast, ease: MOTION_EASE.out }}
          className="inline-flex items-center justify-center"
        >
          {isDark ? <Sun className="size-4" aria-hidden /> : <Moon className="size-4" aria-hidden />}
        </m.span>
      </AnimatePresence>
    </button>
  );
}
