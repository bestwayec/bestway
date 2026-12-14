"use client";

import * as React from "react";
import { Award, BookOpenCheck, Share2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { ApiError, api, isAbortError } from "@/lib/api-client";
import type {
  ChatShareableAssignment,
  ChatShareableResult,
  ChatShareables,
} from "@/lib/chat-types";
import { cn } from "@/lib/utils";

interface ShareCardDialogProps {
  open: boolean;
  threadId: string | null;
  onOpenChange: (open: boolean) => void;
  onShareAssignment: (item: ChatShareableAssignment, note: string) => Promise<void>;
  onShareResult: (item: ChatShareableResult, note: string) => Promise<void>;
}

export function ShareCardDialog({
  open,
  threadId,
  onOpenChange,
  onShareAssignment,
  onShareResult,
}: ShareCardDialogProps) {
  const t = useTranslations("chat");
  const [tab, setTab] = React.useState<"assignments" | "results">("assignments");
  const [data, setData] = React.useState<ChatShareables>({ assignments: [], results: [] });
  const [loading, setLoading] = React.useState(false);
  const [note, setNote] = React.useState("");
  const [sendingId, setSendingId] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!open || !threadId) return;
    const controller = new AbortController();
    const load = async () => {
      await Promise.resolve();
      if (controller.signal.aborted) return;
      setLoading(true);
      try {
        const res = await api.get<ChatShareables>(
          "/chat/shareables",
          { threadId },
          { signal: controller.signal },
        );
        if (controller.signal.aborted || !res) return;
        const assignments = Array.isArray(res.assignments) ? res.assignments : [];
        const results = Array.isArray(res.results) ? res.results : [];
        setData({ assignments, results });
        if (assignments.length === 0 && results.length > 0) {
          setTab("results");
        }
      } catch (err) {
        if (isAbortError(err) || controller.signal.aborted) return;
        toast.error(err instanceof ApiError && err.message ? err.message : t("loadShareablesFailed"));
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    };
    void load();
    return () => {
      controller.abort();
    };
  }, [open, threadId, t]);

  const handleAssignment = async (item: ChatShareableAssignment) => {
    if (sendingId) return;
    setSendingId(item.assignmentId);
    try {
      await onShareAssignment(item, note.trim());
      setNote("");
      onOpenChange(false);
    } catch {
      toast.error(t("sendFailed"));
    } finally {
      setSendingId(null);
    }
  };

  const handleResult = async (item: ChatShareableResult) => {
    if (sendingId) return;
    setSendingId(item.attemptId);
    try {
      await onShareResult(item, note.trim());
      setNote("");
      onOpenChange(false);
    } catch {
      toast.error(t("sendFailed"));
    } finally {
      setSendingId(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base font-semibold text-fg">
            <Share2 className="size-4 text-brand" />
            <span>{t("shareCardTitle")}</span>
          </DialogTitle>
        </DialogHeader>
        <DialogBody className="space-y-3 pb-5">
          <div className="flex gap-1 rounded-field border border-border bg-bg-subtle p-1">
            <button
              type="button"
              onClick={() => setTab("assignments")}
              className={cn(
                "flex-1 rounded-control px-3 py-1.5 text-xs font-semibold transition-colors",
                tab === "assignments"
                  ? "bg-surface text-fg"
                  : "text-fg-muted hover:text-fg",
              )}
            >
              {t("tabAssignments")} ({data.assignments.length})
            </button>
            <button
              type="button"
              onClick={() => setTab("results")}
              className={cn(
                "flex-1 rounded-control px-3 py-1.5 text-xs font-semibold transition-colors",
                tab === "results"
                  ? "bg-surface text-fg"
                  : "text-fg-muted hover:text-fg",
              )}
            >
              {t("tabResults")} ({data.results.length})
            </button>
          </div>

          <Input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={t("optionalNotePlaceholder")}
            maxLength={300}
          />

          <div className="max-h-72 space-y-1.5 overflow-y-auto">
            {loading ? (
              <p className="py-6 text-center text-sm text-fg-muted">{t("loading")}</p>
            ) : tab === "assignments" ? (
              data.assignments.length === 0 ? (
                <p className="py-6 text-center text-sm text-fg-muted">{t("noShareableAssignments")}</p>
              ) : (
                data.assignments.map((item) => (
                  <button
                    key={item.assignmentId}
                    type="button"
                    disabled={sendingId !== null}
                    onClick={() => void handleAssignment(item)}
                    className="flex w-full items-center gap-3 rounded-card border border-border bg-bg-subtle px-3 py-2.5 text-left transition-colors hover:bg-surface-hover disabled:opacity-60"
                  >
                    <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-field bg-brand-subtle text-brand">
                      <BookOpenCheck className="size-4" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-fg">{item.title}</p>
                      <p className="truncate text-xs text-fg-muted">
                        {item.assignmentType === "vocabulary"
                          ? t("vocabAssignmentCard")
                          : t("homeworkAssignmentCard")}
                      </p>
                    </div>
                  </button>
                ))
              )
            ) : data.results.length === 0 ? (
              <p className="py-6 text-center text-sm text-fg-muted">{t("noShareableResults")}</p>
            ) : (
              data.results.map((item) => (
                <button
                  key={item.attemptId}
                  type="button"
                  disabled={sendingId !== null}
                  onClick={() => void handleResult(item)}
                  className="flex w-full items-center gap-3 rounded-card border border-border bg-bg-subtle px-3 py-2.5 text-left transition-colors hover:bg-surface-hover disabled:opacity-60"
                >
                  <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-field bg-brand-subtle text-brand">
                    <Award className="size-4" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-fg">{item.title}</p>
                    <p className="truncate text-xs text-fg-muted">{item.studentName}</p>
                  </div>
                  {item.scoreLabel && (
                    <Badge variant="success" className="shrink-0 text-xs">
                      {item.scoreLabel}
                    </Badge>
                  )}
                </button>
              ))
            )}
          </div>
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
