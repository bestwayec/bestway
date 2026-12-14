"use client";

import * as React from "react";
import {
  AlertCircle,
  ArrowUpRight,
  Award,
  BookOpenCheck,
  Check,
  Loader2,
  Mic,
  RotateCcw,
  Send,
  X,
} from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import { Badge } from "@/components/ui/badge";
import {
  formatMessageTimestamp,
  formatVoiceDuration,
  resolveChatAudioSrc,
  resolveSafeCardHref,
  type ChatAssignmentCardMeta,
  type ChatMessage,
  type ChatResultCardMeta,
} from "@/lib/chat-types";
import { cn } from "@/lib/utils";

interface MessageBubbleProps {
  message: ChatMessage;
  isGroupThread: boolean;
  canForwardToTelegram: boolean;
  forwarding?: boolean;
  onForwardTelegram?: (messageId: string) => void;
  onRetryMessage?: (message: ChatMessage) => void;
  onDismissMessage?: (messageId: string) => void;
}

export function MessageBubble({
  message,
  isGroupThread,
  canForwardToTelegram,
  forwarding,
  onForwardTelegram,
  onRetryMessage,
  onDismissMessage,
}: MessageBubbleProps) {
  const t = useTranslations("chat");
  const tr = useTranslations("roles");
  const locale = useLocale();

  if (message.kind === "system") {
    return (
      <div className="flex justify-center py-1">
        <span className="rounded-full border border-border bg-bg-subtle px-3 py-1 text-xs text-fg-muted">
          {message.body}
        </span>
      </div>
    );
  }

  const isOwn = message.isOwn;
  const timeLabel = formatMessageTimestamp(message.createdAt, locale);
  const roleLabel =
    message.senderRole && tr.has(message.senderRole) ? tr(message.senderRole) : message.senderRole;

  const renderAssignmentCard = () => {
    const meta = message.metadata as ChatAssignmentCardMeta;
    const href = resolveSafeCardHref(meta.href, "/homework");
    const isVocab = meta.assignmentType === "vocabulary";
    return (
      <Link
        href={href}
        className={cn(
          "group block rounded-field border p-3 transition-colors",
          isOwn
            ? "border-border/40 bg-surface/95 text-fg hover:bg-surface"
            : "border-border bg-bg-subtle text-fg hover:bg-surface-hover",
        )}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-field bg-brand-subtle text-brand">
              <BookOpenCheck className="size-4" />
            </span>
            <div className="min-w-0">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-brand">
                {isVocab ? t("vocabAssignmentCard") : t("homeworkAssignmentCard")}
              </p>
              <p className="truncate text-sm font-semibold text-fg">
                {meta.title || t("untitledAssignment")}
              </p>
            </div>
          </div>
          <ArrowUpRight className="size-4 shrink-0 text-fg-muted transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
        </div>
        {meta.dueDate && (
          <p className="mt-2 text-xs text-fg-muted">
            {t("dueDate", { date: formatMessageTimestamp(meta.dueDate, locale) || meta.dueDate.slice(0, 10) })}
          </p>
        )}
      </Link>
    );
  };

  const renderResultCard = () => {
    const meta = message.metadata as ChatResultCardMeta;
    const href = resolveSafeCardHref(meta.href, "/profile");
    return (
      <Link
        href={href}
        className={cn(
          "group block rounded-field border p-3 transition-colors",
          isOwn
            ? "border-border/40 bg-surface/95 text-fg hover:bg-surface"
            : "border-border bg-bg-subtle text-fg hover:bg-surface-hover",
        )}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-field bg-brand-subtle text-brand">
              <Award className="size-4" />
            </span>
            <div className="min-w-0">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-brand">
                {t("examResultCard")}
              </p>
              <p className="truncate text-sm font-semibold text-fg">
                {meta.title || t("untitledResult")}
              </p>
            </div>
          </div>
          <ArrowUpRight className="size-4 shrink-0 text-fg-muted transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          {meta.scoreLabel && (
            <Badge variant="success" className="text-xs font-semibold">
              {meta.scoreLabel}
            </Badge>
          )}
          {meta.cefrLevel && (
            <Badge variant="outline" className="text-xs">
              {meta.cefrLevel}
            </Badge>
          )}
          {meta.studentName && (
            <span className="text-xs text-fg-muted">{meta.studentName}</span>
          )}
        </div>
      </Link>
    );
  };

  const renderVoice = () => {
    const src = resolveChatAudioSrc(message.audioUrl);
    return (
      <div className="space-y-1.5">
        <div className="flex items-center gap-2">
          <span
            className={cn(
              "inline-flex size-6 shrink-0 items-center justify-center rounded-full",
              isOwn ? "bg-surface/20 text-brand-fg" : "bg-brand-subtle text-brand",
            )}
          >
            <Mic className="size-3.5" />
          </span>
          <span className={cn("text-xs font-medium", isOwn ? "text-brand-fg" : "text-fg")}>
            {t("voiceNoteLabel")}
          </span>
          {message.audioDurationSec ? (
            <span
              className={cn(
                "text-xs tabular-nums",
                isOwn ? "text-brand-fg/80" : "text-fg-muted",
              )}
            >
              {formatVoiceDuration(message.audioDurationSec)}
            </span>
          ) : null}
        </div>
        {src && (
          <audio
            controls
            preload="metadata"
            src={src}
            className="h-9 w-full min-w-[210px] max-w-[300px]"
          />
        )}
      </div>
    );
  };

  const alreadyForwarded = Boolean(message.telegramForwardedAt);
  const isSending = message.deliveryStatus === "sending";
  const isFailed = message.deliveryStatus === "failed";

  return (
    <div className={cn("flex flex-col gap-1", isOwn ? "items-end" : "items-start")}>
      {isGroupThread && !isOwn && (
        <div className="flex items-center gap-1.5 px-1">
          <span className="text-xs font-semibold text-fg">{message.senderName}</span>
          {message.senderRole === "teacher" && (
            <span className="rounded-full bg-brand-subtle px-1.5 py-0.5 text-[10px] font-semibold text-brand-subtle-fg">
              {roleLabel}
            </span>
          )}
        </div>
      )}

      <div
        data-delivery-status={message.deliveryStatus ?? "sent"}
        className={cn(
          "max-w-[85%] rounded-card px-3.5 py-2.5 sm:max-w-[75%] transition-opacity",
          isOwn
            ? "bg-brand text-brand-fg"
            : "border border-border bg-surface text-fg",
          isSending && "opacity-75",
          isFailed && "border border-danger-border bg-danger-bg text-danger",
        )}
      >
        {message.kind === "voice" && renderVoice()}
        {message.kind === "assignment_card" && renderAssignmentCard()}
        {message.kind === "result_card" && renderResultCard()}

        {message.body && (
          <p
            className={cn(
              "whitespace-pre-wrap break-words text-sm leading-relaxed",
              message.kind !== "text" && "mt-2",
            )}
          >
            {message.body}
          </p>
        )}

        <div
          className={cn(
            "mt-1.5 flex items-center justify-end gap-1.5 text-[11px]",
            isFailed
              ? "text-danger"
              : isOwn
                ? "text-brand-fg/75"
                : "text-fg-subtle",
          )}
        >
          {isSending && (
            <span className="inline-flex items-center gap-1">
              <Loader2 className="size-3 animate-spin" aria-hidden />
              <span>{t("sending")}</span>
            </span>
          )}
          {isFailed && (
            <span className="inline-flex items-center gap-1 font-medium">
              <AlertCircle className="size-3" aria-hidden />
              <span>{t("failedToSend")}</span>
            </span>
          )}
          <span className="tabular-nums">{timeLabel}</span>
        </div>
      </div>

      {isFailed && (
        <div className="flex items-center gap-2 px-1">
          <button
            type="button"
            onClick={() => onRetryMessage?.(message)}
            className="inline-flex items-center gap-1 rounded-control px-2 py-0.5 text-[11px] font-semibold text-brand transition-colors hover:bg-surface-hover"
          >
            <RotateCcw className="size-3" aria-hidden />
            <span>{t("retrySend")}</span>
          </button>
          <button
            type="button"
            onClick={() => onDismissMessage?.(message.id)}
            className="inline-flex items-center gap-1 rounded-control px-2 py-0.5 text-[11px] font-medium text-fg-muted transition-colors hover:bg-surface-hover hover:text-danger"
          >
            <X className="size-3" aria-hidden />
            <span>{t("dismissFailed")}</span>
          </button>
        </div>
      )}

      {!isSending && !isFailed && canForwardToTelegram && isGroupThread && (
        <div className="flex items-center gap-1 px-1">
          {alreadyForwarded ? (
            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-brand">
              <Check className="size-3" />
              {t("forwardedToTelegram")}
            </span>
          ) : (
            <button
              type="button"
              disabled={forwarding}
              onClick={() => onForwardTelegram?.(message.id)}
              className="inline-flex items-center gap-1 rounded-control px-2 py-0.5 text-[11px] font-medium text-fg-muted transition-colors hover:bg-surface-hover hover:text-brand disabled:opacity-50"
            >
              <Send className="size-3" />
              <span>{forwarding ? t("forwardingTelegram") : t("sendToTelegram")}</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
