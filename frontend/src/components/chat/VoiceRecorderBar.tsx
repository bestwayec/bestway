"use client";

import * as React from "react";
import { Mic, Send, Square, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  formatVoiceDuration,
  MAX_VOICE_DURATION_SECONDS,
  validateVoiceBlobSize,
} from "@/lib/chat-types";

interface VoiceRecorderBarProps {
  disabled?: boolean;
  onSendVoice: (blob: Blob, durationSec: number, ext: string) => Promise<void>;
  onCancel: () => void;
}

function pickRecorderMime(): { mimeType: string; ext: string } {
  if (typeof window === "undefined" || typeof MediaRecorder === "undefined") {
    return { mimeType: "", ext: "webm" };
  }
  const candidates: Array<{ mimeType: string; ext: string }> = [
    { mimeType: "audio/webm;codecs=opus", ext: "webm" },
    { mimeType: "audio/webm", ext: "webm" },
    { mimeType: "audio/ogg;codecs=opus", ext: "ogg" },
    { mimeType: "audio/mp4", ext: "m4a" },
  ];
  for (const item of candidates) {
    if (typeof MediaRecorder.isTypeSupported === "function" && MediaRecorder.isTypeSupported(item.mimeType)) {
      return item;
    }
  }
  return { mimeType: "", ext: "webm" };
}

export function VoiceRecorderBar({ disabled, onSendVoice, onCancel }: VoiceRecorderBarProps) {
  const t = useTranslations("chat");
  const [phase, setPhase] = React.useState<"recording" | "preview" | "error">("recording");
  const [elapsedSec, setElapsedSec] = React.useState(0);
  const [sending, setSending] = React.useState(false);
  const [previewUrl, setPreviewUrl] = React.useState<string | null>(null);
  const [errorText, setErrorText] = React.useState<string | null>(null);

  const recorderRef = React.useRef<MediaRecorder | null>(null);
  const streamRef = React.useRef<MediaStream | null>(null);
  const chunksRef = React.useRef<Blob[]>([]);
  const blobRef = React.useRef<Blob | null>(null);
  const extRef = React.useRef<string>("webm");
  const elapsedRef = React.useRef(0);
  const timerRef = React.useRef<number | null>(null);
  const cancelledRef = React.useRef(false);

  const stopTracks = React.useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
  }, []);

  const stopRecording = React.useCallback(() => {
    const rec = recorderRef.current;
    if (rec && rec.state !== "inactive") {
      try {
        rec.stop();
      } catch {
        // ignore double stop
      }
    }
    stopTracks();
  }, [stopTracks]);

  React.useEffect(() => {
    let active = true;
    cancelledRef.current = false;

    const start = async () => {
      if (
        typeof navigator === "undefined" ||
        !navigator.mediaDevices?.getUserMedia ||
        typeof MediaRecorder === "undefined"
      ) {
        if (!active) return;
        setErrorText(t("voiceUnsupported"));
        setPhase("error");
        return;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        if (!active) {
          stream.getTracks().forEach((tr) => tr.stop());
          return;
        }
        streamRef.current = stream;
        const { mimeType, ext } = pickRecorderMime();
        extRef.current = ext;
        const recorder = mimeType
          ? new MediaRecorder(stream, { mimeType })
          : new MediaRecorder(stream);
        recorderRef.current = recorder;
        chunksRef.current = [];
        elapsedRef.current = 0;
        setElapsedSec(0);

        recorder.ondataavailable = (event) => {
          if (event.data && event.data.size > 0) {
            chunksRef.current.push(event.data);
          }
        };

        recorder.onstop = () => {
          stopTracks();
          if (cancelledRef.current || !active) return;
          const finalType = mimeType ? mimeType.split(";")[0] : recorder.mimeType || "audio/webm";
          const blob = new Blob(chunksRef.current, { type: finalType });
          const check = validateVoiceBlobSize(blob.size);
          if (check === "empty") {
            setErrorText(t("voiceEmpty"));
            setPhase("error");
            return;
          }
          if (check === "too_large") {
            setErrorText(t("voiceTooLarge"));
            setPhase("error");
            return;
          }
          blobRef.current = blob;
          const url = URL.createObjectURL(blob);
          setPreviewUrl(url);
          setPhase("preview");
        };

        recorder.start(250);
        timerRef.current = window.setInterval(() => {
          elapsedRef.current += 1;
          setElapsedSec(elapsedRef.current);
          if (elapsedRef.current >= MAX_VOICE_DURATION_SECONDS) {
            stopRecording();
          }
        }, 1000);
      } catch {
        if (!active) return;
        setErrorText(t("voicePermissionDenied"));
        setPhase("error");
      }
    };

    void start();

    return () => {
      active = false;
      cancelledRef.current = true;
      stopRecording();
    };
  }, [stopRecording, stopTracks, t]);

  React.useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  const handleCancel = () => {
    cancelledRef.current = true;
    stopRecording();
    onCancel();
  };

  const handleSend = async () => {
    const blob = blobRef.current;
    if (!blob || sending) return;
    setSending(true);
    try {
      const duration = Math.max(1, Math.min(MAX_VOICE_DURATION_SECONDS, elapsedRef.current || 1));
      await onSendVoice(blob, duration, extRef.current);
    } catch {
      toast.error(t("voiceSendFailed"));
    } finally {
      setSending(false);
    }
  };

  if (phase === "error") {
    return (
      <div className="flex items-center justify-between gap-3 rounded-card border border-danger-border bg-danger-bg px-3 py-2 text-sm text-danger">
        <span className="min-w-0 truncate">{errorText || t("voiceUnsupported")}</span>
        <Button type="button" variant="ghost" size="sm" onClick={handleCancel}>
          {t("cancel")}
        </Button>
      </div>
    );
  }

  if (phase === "preview" && previewUrl) {
    return (
      <div className="flex flex-wrap items-center gap-2 rounded-card border border-border bg-bg-subtle px-3 py-2">
        <audio controls src={previewUrl} className="h-9 min-w-0 flex-1" />
        <span className="text-xs font-medium text-fg-muted tabular-nums">
          {formatVoiceDuration(elapsedSec)}
        </span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={handleCancel}
          disabled={sending}
          aria-label={t("cancelVoice")}
        >
          <Trash2 className="size-4" />
        </Button>
        <Button
          type="button"
          size="sm"
          onClick={() => void handleSend()}
          disabled={disabled || sending}
        >
          <Send className="size-4" />
          <span>{sending ? t("sending") : t("sendVoice")}</span>
        </Button>
      </div>
    );
  }

  return (
    <div className="flex items-center justify-between gap-3 rounded-card border border-brand bg-brand-subtle px-3 py-2">
      <div className="flex min-w-0 items-center gap-2.5">
        <span className="inline-flex size-7 items-center justify-center rounded-full bg-danger text-white">
          <Mic className="size-3.5 animate-pulse" />
        </span>
        <div className="min-w-0">
          <p className="text-xs font-semibold text-brand-subtle-fg">{t("recordingVoice")}</p>
          <p className="text-xs text-fg-muted tabular-nums">
            {formatVoiceDuration(elapsedSec)} / {formatVoiceDuration(MAX_VOICE_DURATION_SECONDS)}
          </p>
        </div>
      </div>

      <div className="flex items-center gap-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={handleCancel}
          aria-label={t("cancelVoice")}
        >
          <Trash2 className="size-4" />
          <span className="hidden sm:inline">{t("cancel")}</span>
        </Button>
        <Button type="button" size="sm" onClick={stopRecording}>
          <Square className="size-3.5" />
          <span>{t("stopRecording")}</span>
        </Button>
      </div>
    </div>
  );
}
