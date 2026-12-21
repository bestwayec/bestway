"use client";

import * as React from "react";
import {
  Calculator,
  ExternalLink,
  Maximize2,
  Minimize2,
  Minus,
  PanelRight,
  PictureInPicture2,
  X,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export const DESMOS_SAT_URL = "https://www.desmos.com/testing/cb-digital-sat/graphing";

export interface DesmosCalculatorDrawerProps {
  open: boolean;
  onClose: () => void;
}

/**
 * Non-blocking Desmos Graphing Calculator drawer/floating window for Digital SAT Math.
 * Students can calculate while viewing and answering the active Math question, resize or
 * minimize without losing equations, or open Desmos in a new tab if an iframe is blocked.
 */
export function DesmosCalculatorDrawer({ open, onClose }: DesmosCalculatorDrawerProps) {
  const t = useTranslations("mock.satRunner");
  const [expanded, setExpanded] = React.useState(false);
  const [docked, setDocked] = React.useState(false);
  const [minimized, setMinimized] = React.useState(false);
  const [loaded, setLoaded] = React.useState(false);

  React.useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <aside
      data-testid="desmos-calculator-drawer"
      data-docked={docked ? "true" : "false"}
      data-expanded={expanded ? "true" : "false"}
      data-minimized={minimized ? "true" : "false"}
      aria-label={t("calculatorTitle")}
      className={cn(
        "fixed z-40 flex flex-col overflow-hidden border border-border-strong bg-surface shadow-e3 transition-all duration-fast",
        minimized
          ? "bottom-16 right-3 w-72 rounded-card sm:right-4"
          : docked
            ? cn(
                "bottom-14 right-0 top-12 rounded-l-card border-r-0",
                expanded ? "w-full sm:w-[640px] max-w-[92vw]" : "w-full sm:w-[440px] max-w-[92vw]",
              )
            : cn(
                "bottom-16 right-2 left-2 rounded-card sm:left-auto sm:right-4",
                expanded
                  ? "h-[74dvh] sm:h-[600px] sm:w-[660px] max-w-[96vw]"
                  : "h-[60dvh] sm:h-[490px] sm:w-[440px] max-w-[96vw]",
              ),
      )}
    >
      {/* Header bar */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-bg-subtle px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <Calculator className="size-4 shrink-0 text-brand" aria-hidden />
          <span className="truncate text-xs font-semibold text-fg sm:text-sm">
            {t("calculatorTitle")}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <a
            href={DESMOS_SAT_URL}
            target="_blank"
            rel="noopener noreferrer"
            data-testid="desmos-open-new-tab"
            className="inline-flex h-7 items-center gap-1 rounded-field border border-border bg-surface px-2 text-xs font-medium text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
            title={t("calculatorOpenNewTab")}
          >
            <ExternalLink className="size-3.5 shrink-0" aria-hidden />
            <span className="hidden sm:inline">{t("calculatorOpenNewTab")}</span>
          </a>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="hidden h-7 w-7 px-0 sm:inline-flex"
            onClick={() => {
              setMinimized(false);
              setDocked((d) => !d);
            }}
            aria-label={docked ? t("calculatorFloat") : t("calculatorDock")}
            title={docked ? t("calculatorFloat") : t("calculatorDock")}
            data-testid="desmos-dock-toggle"
          >
            {docked ? <PictureInPicture2 className="size-3.5" aria-hidden /> : <PanelRight className="size-3.5" aria-hidden />}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="hidden h-7 w-7 px-0 sm:inline-flex"
            onClick={() => {
              setMinimized(false);
              setExpanded((e) => !e);
            }}
            aria-label={expanded ? t("calculatorCompact") : t("calculatorExpand")}
            title={expanded ? t("calculatorCompact") : t("calculatorExpand")}
            data-testid="desmos-expand-toggle"
          >
            {expanded ? <Minimize2 className="size-3.5" aria-hidden /> : <Maximize2 className="size-3.5" aria-hidden />}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-7 w-7 px-0"
            onClick={() => setMinimized((m) => !m)}
            aria-label={minimized ? t("calculatorRestore") : t("calculatorMinimize")}
            title={minimized ? t("calculatorRestore") : t("calculatorMinimize")}
            data-testid="desmos-minimize-toggle"
          >
            <Minus className="size-3.5" aria-hidden />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-7 w-7 px-0"
            onClick={onClose}
            aria-label={t("calculatorClose")}
            title={t("calculatorClose")}
            data-testid="desmos-close-btn"
          >
            <X className="size-3.5" aria-hidden />
          </Button>
        </div>
      </div>

      {/* Calculator iframe body (kept mounted while minimized so student equations persist) */}
      <div className={cn("relative min-h-0 flex-1 bg-surface", minimized && "hidden")}>
        {!loaded && (
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 bg-bg-subtle/60 p-4 text-center">
            <Calculator className="size-6 animate-pulse text-brand" aria-hidden />
            <p className="text-xs font-medium text-fg-muted">{t("calculatorLoading")}</p>
          </div>
        )}
        <iframe
          src={DESMOS_SAT_URL}
          title={t("calculatorTitle")}
          data-testid="desmos-iframe"
          className="h-full w-full border-0"
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
          referrerPolicy="no-referrer"
          onLoad={() => setLoaded(true)}
        />
      </div>

      {/* Safe fallback notice strip */}
      {!minimized && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-border bg-bg-subtle px-3 py-1.5 text-[11px] text-fg-muted">
          <span className="truncate">{t("calculatorFallbackHint")}</span>
          <a
            href={DESMOS_SAT_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="shrink-0 font-semibold text-brand underline-offset-2 hover:underline"
          >
            {t("calculatorOpenNewTab")}
          </a>
        </div>
      )}
    </aside>
  );
}
