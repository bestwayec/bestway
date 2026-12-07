"use client";

import * as React from "react";
import { AlertTriangle, EyeOff, Lock, Maximize2, MonitorSmartphone, ShieldAlert, XCircle } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";

export interface StrictPreflightGateProps {
  open: boolean;
  fullscreenSupported: boolean;
  onEnterFullscreen: () => void;
}

export function StrictPreflightGate({
  open,
  fullscreenSupported,
  onEnterFullscreen,
}: StrictPreflightGateProps) {
  const t = useTranslations("mock.locker");
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[9997] flex items-center justify-center bg-black/85 p-4 backdrop-blur-md"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="strict-preflight-title"
      data-testid="strict-preflight-gate"
    >
      <div className="w-full max-w-lg rounded-2xl border border-border bg-surface p-6 text-center shadow-2xl">
        <div className="mx-auto mb-4 flex size-14 items-center justify-center rounded-2xl bg-brand-subtle text-brand-subtle-fg">
          <Maximize2 className="size-7" aria-hidden />
        </div>
        <h3 id="strict-preflight-title" className="text-xl font-bold text-fg">
          {t("strictPreflightTitle")}
        </h3>
        <p className="mt-2 text-sm leading-relaxed text-fg-muted">
          {t("strictPreflightBody")}
        </p>
        <div
          data-testid="desktop-kiosk-note"
          className="mt-4 flex items-start gap-2.5 rounded-xl border border-border bg-bg-subtle p-3 text-left text-xs text-fg-muted"
        >
          <MonitorSmartphone className="mt-0.5 size-4 shrink-0 text-brand" aria-hidden />
          <span>{t("desktopKioskNote")}</span>
        </div>
        <Button
          type="button"
          data-testid="strict-enter-fullscreen-btn"
          className="mt-5 min-h-[48px] w-full bg-brand font-semibold text-brand-fg touch-manipulation"
          onClick={onEnterFullscreen}
        >
          <Maximize2 className="mr-2 size-4" aria-hidden />
          {fullscreenSupported ? t("enterFullscreenStart") : t("startButton")}
        </Button>
      </div>
    </div>
  );
}

export interface BlurCurtainProps {
  visible: boolean;
  needsFullscreen: boolean;
  fullscreenSupported: boolean;
  strikeCount: number;
  maxStrikes: number;
  onRestore: () => void;
}

export function StrictBlurCurtain({
  visible,
  needsFullscreen,
  fullscreenSupported,
  strikeCount,
  maxStrikes,
  onRestore,
}: BlurCurtainProps) {
  const t = useTranslations("mock.locker");
  if (!visible) return null;

  return (
    <div
      data-testid="strict-blur-curtain"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="blur-curtain-title"
      className="fixed inset-0 z-[9998] flex items-center justify-center bg-bg/98 p-4 backdrop-blur-2xl"
    >
      <div className="w-full max-w-md rounded-2xl border border-warning-border bg-surface p-6 text-center shadow-2xl">
        <div className="mx-auto mb-3 flex size-14 items-center justify-center rounded-2xl bg-warning-bg text-warning">
          <EyeOff className="size-7" aria-hidden />
        </div>
        <h3 id="blur-curtain-title" className="text-lg font-bold text-fg">
          {t("blurCurtainTitle")}
        </h3>
        <p className="mt-2 text-sm leading-relaxed text-fg-muted">
          {needsFullscreen && fullscreenSupported ? t("blurCurtainFullscreenBody") : t("blurCurtainFocusBody")}
        </p>
        {strikeCount > 0 && (
          <p className="mt-3 inline-flex items-center gap-1.5 rounded-full border border-warning-border bg-warning-bg px-3 py-1 text-xs font-semibold text-warning">
            <ShieldAlert className="size-3.5" aria-hidden />
            {t("strikeCounter", { count: strikeCount, max: maxStrikes })}
          </p>
        )}
        <Button
          type="button"
          data-testid="blur-curtain-restore-btn"
          className="mt-5 min-h-[46px] w-full bg-brand font-semibold text-brand-fg"
          onClick={onRestore}
        >
          <Maximize2 className="mr-2 size-4" aria-hidden />
          {needsFullscreen && fullscreenSupported ? t("returnFullscreen") : t("resumeExam")}
        </Button>
      </div>
    </div>
  );
}

export interface ProctorFrozenOverlayProps {
  locked: boolean;
  invalidated: boolean;
  lockReason: string;
  strikeCount: number;
  maxStrikes: number;
  onLeaveInvalidated?: () => void;
}

export function ProctorFrozenOverlay({
  locked,
  invalidated,
  lockReason,
  strikeCount,
  maxStrikes,
  onLeaveInvalidated,
}: ProctorFrozenOverlayProps) {
  const t = useTranslations("mock.locker");
  if (!locked && !invalidated) return null;

  return (
    <div
      data-testid={invalidated ? "proctor-invalidated-overlay" : "proctor-frozen-overlay"}
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="proctor-frozen-title"
      className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/92 p-4 backdrop-blur-2xl"
    >
      <div className="w-full max-w-md rounded-2xl border border-danger-border bg-surface p-6 text-center shadow-2xl">
        <div className="mx-auto mb-4 flex size-16 items-center justify-center rounded-2xl bg-danger-bg text-danger">
          {invalidated ? <XCircle className="size-8" aria-hidden /> : <Lock className="size-8" aria-hidden />}
        </div>
        <h2 id="proctor-frozen-title" className="text-xl font-bold text-fg">
          {invalidated ? t("invalidatedTitle") : t("frozenTitle")}
        </h2>
        <p className="mt-2 text-sm leading-relaxed text-fg-muted">
          {invalidated ? t("invalidatedBody") : t("frozenBody")}
        </p>
        {lockReason && (
          <div className="mt-3 rounded-xl border border-danger-border/60 bg-danger-bg/60 px-3 py-2 text-xs font-medium text-danger">
            {lockReason}
          </div>
        )}
        <div className="mt-4 flex items-center justify-center gap-2 text-xs font-semibold text-fg-muted">
          <span>{t("strikeCounter", { count: strikeCount, max: maxStrikes })}</span>
        </div>
        {!invalidated ? (
          <div className="mt-5 inline-flex items-center gap-2 rounded-full border border-border bg-bg-subtle px-3.5 py-1.5 text-xs text-fg-muted">
            <span className="size-2 animate-pulse rounded-full bg-danger" aria-hidden />
            {t("waitingTeacherUnlock")}
          </div>
        ) : (
          onLeaveInvalidated && (
            <Button
              type="button"
              variant="outline"
              className="mt-5 w-full"
              onClick={onLeaveInvalidated}
            >
              {t("exitInvalidated")}
            </Button>
          )
        )}
      </div>
    </div>
  );
}

export interface TeacherWarningBannerProps {
  warning: string;
  onAcknowledge: () => void;
}

export function TeacherWarningBanner({ warning, onAcknowledge }: TeacherWarningBannerProps) {
  const t = useTranslations("mock.locker");
  if (!warning) return null;

  return (
    <div
      data-testid="teacher-warning-banner"
      role="alert"
      className="fixed inset-x-4 top-4 z-[9996] mx-auto flex max-w-2xl items-start gap-3 rounded-xl border-2 border-danger-border bg-surface p-4 shadow-2xl"
    >
      <AlertTriangle className="mt-0.5 size-5 shrink-0 text-danger" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="text-xs font-bold uppercase tracking-wide text-danger">{t("teacherWarningLabel")}</p>
        <p className="mt-1 text-sm font-medium text-fg">{warning}</p>
      </div>
      <Button type="button" size="sm" variant="outline" onClick={onAcknowledge}>
        {t("acknowledgeWarning")}
      </Button>
    </div>
  );
}
