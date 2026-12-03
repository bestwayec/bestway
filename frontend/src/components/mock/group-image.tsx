"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { Maximize2, RotateCcw, X, ZoomIn, ZoomOut } from "lucide-react";
import { cn } from "@/lib/utils";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";

const media = (path: string) => `/api/backend${path}`;
const MIN_ZOOM = 1;
const MAX_ZOOM = 3;
const ZOOM_STEP = 0.25;

/**
 * Exam pictures and maps are protected: always load them through the same-origin
 * /api/backend proxy, which carries the httpOnly session. The absolute API URL
 * from the payload is cross-origin and is refused without credentials.
 */
export function GroupImage({
  groupId,
  alt,
  compact = false,
  uncropped = false,
}: {
  groupId: string;
  alt: string;
  compact?: boolean;
  /** Writing Task 1 charts/diagrams render at full natural aspect ratio inside their own scroll pane. */
  uncropped?: boolean;
}) {
  const t = useTranslations("mock.runnerUx");
  const [failed, setFailed] = React.useState(false);
  const [attempt, setAttempt] = React.useState(0);
  const [enlarged, setEnlarged] = React.useState(false);
  const [zoom, setZoom] = React.useState(1);
  const panRef = React.useRef<HTMLDivElement | null>(null);
  const dragRef = React.useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const [dragging, setDragging] = React.useState(false);

  const src = `${media(`/mock/groups/${groupId}/image`)}${attempt ? `?retry=${attempt}` : ""}`;

  const clampZoom = (v: number) => Math.round(Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, v)) * 100) / 100;
  const openModal = () => {
    setZoom(1);
    setEnlarged(true);
  };

  React.useEffect(() => {
    if (!enlarged) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "+" || event.key === "=") {
        event.preventDefault();
        setZoom((z) => clampZoom(z + ZOOM_STEP));
      } else if (event.key === "-") {
        event.preventDefault();
        setZoom((z) => clampZoom(z - ZOOM_STEP));
      } else if (event.key === "0") {
        event.preventDefault();
        setZoom(1);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [enlarged]);

  if (failed) {
    return (
      <div role="alert" className="flex w-full flex-col items-center gap-2 rounded-lg border border-dashed border-border p-4 text-center text-sm text-fg-muted">
        <span>{t("pictureLoadError")}</span>
        <button
          type="button"
          onClick={() => { setFailed(false); setAttempt((n) => n + 1); }}
          className="min-h-[40px] rounded-lg border border-border px-3 font-semibold text-fg hover:bg-surface-hover"
        >
          {t("pictureRetry")}
        </button>
      </div>
    );
  }
  return (
    <figure className="w-full overflow-hidden rounded-card border border-border bg-surface">
      <div className="flex items-center justify-between gap-2 border-b border-border/70 bg-bg-subtle/70 px-2.5 py-1">
        <figcaption className="min-w-0 truncate text-xs font-medium text-fg-muted">{alt}</figcaption>
        <button
          type="button"
          onClick={openModal}
          className="inline-flex min-h-8 shrink-0 items-center gap-1 rounded-control border border-border bg-surface px-2 py-0.5 text-xs font-semibold text-fg shadow-xs transition-colors hover:bg-surface-hover"
          aria-label={t("pictureEnlarge", { name: alt })}
          data-testid="exam-image-enlarge"
        >
          <Maximize2 className="size-3.5" aria-hidden />
          <span>{t("pictureEnlargeShort")}</span>
        </button>
      </div>
      <div className="p-2">
        <button
          type="button"
          onClick={openModal}
          className="block w-full cursor-zoom-in rounded-field focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
          aria-label={t("pictureEnlarge", { name: alt })}
        >
          {/* eslint-disable-next-line @next/next/no-img-element -- authenticated proxy media; next/image cannot forward the session */}
          <img
            src={src}
            alt={alt}
            decoding="async"
            data-testid="exam-group-image"
            onError={() => setFailed(true)}
            className={cn(
              "mx-auto block h-auto w-auto max-w-full rounded-field object-contain",
              compact ? "max-h-[min(36dvh,20rem)]" : uncropped ? "max-h-none" : "max-h-[65vh]",
            )}
          />
        </button>
      </div>
      <Dialog open={enlarged} onOpenChange={(open) => { setEnlarged(open); if (!open) setZoom(1); }}>
        <DialogContent
          className="flex max-h-[94dvh] w-[96vw] max-w-[96vw] flex-col gap-0 overflow-hidden p-0"
          data-testid="exam-image-lightbox"
        >
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-surface px-3 py-2">
            <DialogTitle className="min-w-0 flex-1 truncate text-sm font-semibold text-fg">{alt}</DialogTitle>
            <div className="flex items-center gap-1" role="toolbar" aria-label={alt}>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-8 min-w-8 px-2"
                disabled={zoom <= MIN_ZOOM}
                onClick={() => setZoom((z) => clampZoom(z - ZOOM_STEP))}
                aria-label={t("zoomOut")}
                title={t("zoomOut")}
                data-testid="exam-image-zoom-out"
              >
                <ZoomOut className="size-4" aria-hidden />
              </Button>
              <span className="min-w-12 text-center text-xs font-semibold tabular-nums text-fg-muted" data-testid="exam-image-zoom-level">
                {Math.round(zoom * 100)}%
              </span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-8 min-w-8 px-2"
                disabled={zoom >= MAX_ZOOM}
                onClick={() => setZoom((z) => clampZoom(z + ZOOM_STEP))}
                aria-label={t("zoomIn")}
                title={t("zoomIn")}
                data-testid="exam-image-zoom-in"
              >
                <ZoomIn className="size-4" aria-hidden />
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-8 min-w-8 px-2"
                disabled={zoom === 1}
                onClick={() => setZoom(1)}
                aria-label={t("zoomReset")}
                title={t("zoomReset")}
                data-testid="exam-image-zoom-reset"
              >
                <RotateCcw className="size-3.5" aria-hidden />
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="ml-1 h-8 min-w-8 px-2"
                onClick={() => setEnlarged(false)}
                aria-label={t("pictureClose")}
                title={t("pictureClose")}
                data-testid="exam-image-close"
              >
                <X className="size-4" aria-hidden />
              </Button>
            </div>
          </div>
          <div
            ref={panRef}
            className={cn(
              "min-h-0 flex-1 overflow-auto bg-bg-subtle p-3 sm:p-4",
              zoom > 1 ? (dragging ? "cursor-grabbing select-none" : "cursor-grab") : "",
            )}
            onPointerDown={(event) => {
              if (zoom <= 1 || !panRef.current) return;
              dragRef.current = {
                x: event.clientX,
                y: event.clientY,
                left: panRef.current.scrollLeft,
                top: panRef.current.scrollTop,
              };
              setDragging(true);
            }}
            onPointerMove={(event) => {
              if (!dragRef.current || !panRef.current) return;
              panRef.current.scrollLeft = dragRef.current.left - (event.clientX - dragRef.current.x);
              panRef.current.scrollTop = dragRef.current.top - (event.clientY - dragRef.current.y);
            }}
            onPointerUp={() => { dragRef.current = null; setDragging(false); }}
            onPointerCancel={() => { dragRef.current = null; setDragging(false); }}
            onPointerLeave={() => { dragRef.current = null; setDragging(false); }}
          >
            {/* eslint-disable-next-line @next/next/no-img-element -- same authenticated proxy media */}
            <img
              src={src}
              alt={alt}
              draggable={false}
              data-testid="exam-group-image-enlarged"
              style={zoom === 1 ? undefined : { width: `${Math.round(zoom * 100)}%`, maxWidth: "none" }}
              className={cn(
                "mx-auto block h-auto object-contain",
                zoom === 1 ? "max-h-[82dvh] w-auto max-w-full" : "",
              )}
            />
          </div>
        </DialogContent>
      </Dialog>
    </figure>
  );
}
