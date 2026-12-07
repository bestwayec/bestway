"use client";

import { useCallback, useEffect, useRef, useState } from 'react';
import { Clock, Keyboard, Mic, RotateCcw, Square } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/input';
import { AudioWaveform } from './audio-waveform';
import { useUploadMockSpeaking } from '@/hooks/use-mock';
import { assertMicrophoneAvailable, createAudioRecorder, microphoneProblem, OPTIMAL_AUDIO_CONSTRAINTS, recordedAudioBlob, recordingFileName } from '@/lib/microphone';
import { ReadPromptButton } from './speaking-visuals';
import { markActiveRecording, recordingKey, recoverRecording, releaseRecording, retainRecording } from '@/lib/durable-recordings';
import { AttemptRecordingPlayer } from './attempt-recording-player';

const PART2_PREP_SECONDS = 60;
const PART2_TALK_SECONDS = 120;

function formatTimer(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

function resolveSpeakingPartMeta(partNumber?: number | null, groupTitle?: string | null): {
  part: 1 | 2 | 3 | null;
  label: string | null;
  isCueCard: boolean;
} {
  if (partNumber === 2 || (groupTitle && /\b(?:part\s*2|cue\s*card)\b/i.test(groupTitle))) {
    return { part: 2, label: 'Part 2 · Cue Card (1 min prep · 2 min talk)', isCueCard: true };
  }
  if (partNumber === 1 || (groupTitle && /\bpart\s*1\b/i.test(groupTitle))) {
    return { part: 1, label: 'Part 1 · Interview', isCueCard: false };
  }
  if (partNumber === 3 || (groupTitle && /\bpart\s*3\b/i.test(groupTitle))) {
    return { part: 3, label: 'Part 3 · Discussion', isCueCard: false };
  }
  return { part: null, label: null, isCueCard: false };
}

export function SpeakingRecorder({
  attemptId,
  questionId,
  initialHasAudio,
  prompt,
  partNumber,
  groupTitle,
  fallbackResponse,
  onFallbackResponse,
}: {
  attemptId: string;
  questionId: string;
  initialHasAudio: boolean;
  /** The question text, read aloud on request with the browser's voice (never while recording). */
  prompt?: string;
  /** IELTS Speaking Part (1 = Interview, 2 = Cue Card with 1m prep + 2m talk, 3 = Discussion). */
  partNumber?: number | null;
  groupTitle?: string | null;
  /** Optional text fallback when microphone hardware/permission is unavailable. */
  fallbackResponse?: string;
  onFallbackResponse?: (val: string) => void;
}) {
  const t = useTranslations('mock');
  const tx = useTranslations('mock.runnerUx');
  const tm = useTranslations('mock.mic');
  const micMessage = (error: unknown) => tm(`help.${microphoneProblem(error)}`);
  const tc = useTranslations('common');
  const upload = useUploadMockSpeaking(attemptId);
  const key = recordingKey(attemptId, questionId);
  const partMeta = resolveSpeakingPartMeta(partNumber, groupTitle);

  const [recording, setRecording] = useState(false);
  const [starting, setStarting] = useState(false);
  const [sending, setSending] = useState(false);
  const [hasAudio, setHasAudio] = useState(initialHasAudio);
  const [audioVersion, setAudioVersion] = useState(0);
  const [pending, setPending] = useState<Blob | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [micUnavailable, setMicUnavailable] = useState(false);
  const [showTextFallback, setShowTextFallback] = useState(() => Boolean((fallbackResponse ?? '').trim()));
  const [prepSecondsLeft, setPrepSecondsLeft] = useState<number | null>(null);
  const [elapsedSec, setElapsedSec] = useState(0);

  const recorder = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const [liveStream, setLiveStream] = useState<MediaStream | null>(null);
  const busy = useRef(false);
  const uploading = useRef(false);
  const alive = useRef(true);
  const generation = useRef(0);
  const retained = useRef<Blob | null>(null);
  const uploadRef = useRef(upload.mutateAsync);
  useEffect(() => { uploadRef.current = upload.mutateAsync; }, [upload.mutateAsync]);
  const invalidateCapture = useCallback(() => { generation.current++; }, []);

  const closeMicrophone = useCallback(() => {
    try {
      stream.current?.getTracks().forEach((track) => {
        try { track.stop(); } catch {}
      });
    } catch {}
    stream.current = null;
    setLiveStream(null);
  }, []);

  async function send(blob: Blob) {
    if (uploading.current) return;
    uploading.current = true; busy.current = true; markActiveRecording(key, true);
    if (alive.current) { setSending(true); setError(null); }
    try {
      const form = new FormData(); form.append('audio', blob, recordingFileName(blob));
      const receipt = await uploadRef.current({ questionId, form });
      if (receipt?.saved !== true) throw new Error('Missing recording acknowledgment');
      await releaseRecording(key); retained.current = null;
      if (alive.current) { setPending(null); setHasAudio(true); setAudioVersion((version) => version + 1); toast.success(tc('saved')); }
      window.dispatchEvent(new CustomEvent('multilevel:recording-uploaded', { detail: { attemptId, questionId } }));
    } catch {
      if (alive.current) setError(tx('recUploadFailedRetry'));
    } finally {
      uploading.current = false; busy.current = false; markActiveRecording(key, false);
      if (alive.current) setSending(false);
    }
  }
  const sendRef = useRef(send);
  useEffect(() => { sendRef.current = send; });

  const halt = useCallback(() => {
    try {
      if (recorder.current && recorder.current.state !== 'inactive') {
        recorder.current.stop();
      }
    } catch {
      closeMicrophone();
      busy.current = false;
      markActiveRecording(key, false);
      if (alive.current) setRecording(false);
    }
  }, [closeMicrophone, key]);

  async function discardPending() {
    if (uploading.current) return;
    retained.current = null;
    setPending(null);
    setError(null);
    try { await releaseRecording(key); } catch {}
  }

  const txRef = useRef(tx);
  txRef.current = tx;

  useEffect(() => {
    alive.current = true;
    const current = generation.current;
    void recoverRecording(key).then((blob) => {
      if (alive.current && generation.current === current && blob) { retained.current = blob; setPending(blob); }
    }).catch(() => { if (alive.current && generation.current === current) setError(txRef.current('recRecoveryUnavailable')); });
    const retry = () => { if (retained.current) void sendRef.current(retained.current); };
    window.addEventListener('mock-stop-recordings', halt);
    window.addEventListener('online', retry);
    return () => {
      alive.current = false; invalidateCapture();
      window.removeEventListener('mock-stop-recordings', halt);
      window.removeEventListener('online', retry);
      halt(); closeMicrophone();
      if (!recorder.current) markActiveRecording(key, false);
    };
  }, [key, halt, closeMicrophone, invalidateCapture]);

  // Live recording timer (and automatic 2-minute stop for IELTS Part 2 Cue Card)
  useEffect(() => {
    if (!recording) {
      setElapsedSec(0);
      return;
    }
    const id = window.setInterval(() => {
      setElapsedSec((prev) => prev + 1);
    }, 1000);
    return () => window.clearInterval(id);
  }, [recording]);

  useEffect(() => {
    if (recording && partMeta.isCueCard && elapsedSec >= PART2_TALK_SECONDS) {
      halt();
    }
  }, [recording, partMeta.isCueCard, elapsedSec, halt]);

  const startRef = useRef<() => Promise<void>>(async () => {});

  // IELTS Part 2 1-minute preparation countdown
  const prepActive = prepSecondsLeft != null;
  useEffect(() => {
    if (!prepActive) return;
    const id = window.setInterval(() => {
      setPrepSecondsLeft((prev) => {
        if (prev == null) return null;
        return prev <= 1 ? 0 : prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [prepActive]);

  useEffect(() => {
    if (prepSecondsLeft === 0) {
      setPrepSecondsLeft(null);
      void startRef.current();
    }
  }, [prepSecondsLeft]);

  async function start() {
    if (busy.current || retained.current) return;
    setPrepSecondsLeft(null);
    busy.current = true; markActiveRecording(key, true); setStarting(true); setError(null); setMicUnavailable(false);
    const current = generation.current;
    try {
      assertMicrophoneAvailable();
      const input = await navigator.mediaDevices.getUserMedia({ audio: OPTIMAL_AUDIO_CONSTRAINTS });
      if (!alive.current || generation.current !== current) {
        input.getTracks().forEach((track) => { try { track.stop(); } catch {} });
        return;
      }
      stream.current = input; setLiveStream(input);
      const mr = createAudioRecorder(input, { audioBitsPerSecond: 28000 }); recorder.current = mr;
      const chunks: Blob[] = [];
      mr.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
      mr.onerror = () => {
        if (alive.current) setError(tx('recFailed'));
        try {
          if (mr.state !== 'inactive') mr.stop();
          else { closeMicrophone(); busy.current = false; markActiveRecording(key, false); if (alive.current) setRecording(false); }
        } catch {
          closeMicrophone(); busy.current = false; markActiveRecording(key, false); if (alive.current) setRecording(false);
        }
      };
      mr.onstop = () => {
        closeMicrophone();
        if (alive.current) setRecording(false);
        let blob: Blob;
        try { blob = recordedAudioBlob(mr, chunks); }
        catch (failure) {
          busy.current = false; markActiveRecording(key, false);
          if (alive.current) setError(micMessage(failure));
          return;
        }
        retained.current = blob; if (alive.current) setPending(blob);
        void retainRecording(key, blob).then(() => sendRef.current(blob)).catch(() => {
          busy.current = false; markActiveRecording(key, false);
          if (alive.current) setError(tx('recPersistFailed'));
        });
      };
      mr.start(1000); setRecording(true);
    } catch (failure) {
      closeMicrophone(); busy.current = false; markActiveRecording(key, false);
      if (alive.current) {
        const problem = microphoneProblem(failure);
        if (problem === 'denied' || problem === 'notFound' || problem === 'unsupported' || problem === 'insecure' || problem === 'busy') {
          setMicUnavailable(true);
        }
        const message = micMessage(failure);
        setError(message);
        toast.error(message);
      }
    } finally {
      if (alive.current && generation.current === current) setStarting(false);
    }
  }
  startRef.current = start;

  const timerDisplay = partMeta.isCueCard
    ? formatTimer(Math.max(0, PART2_TALK_SECONDS - elapsedSec))
    : formatTimer(elapsedSec);

  return <div className="flex flex-wrap items-center gap-3 rounded-field border border-border bg-bg-subtle p-3">
    {partMeta.label && (
      <div className="flex w-full flex-wrap items-center justify-between gap-2">
        <span
          data-testid="speaking-part-badge"
          className="inline-flex items-center gap-1.5 rounded-chip border border-brand/25 bg-brand-subtle px-2.5 py-0.5 text-xs font-semibold text-brand-subtle-fg"
        >
          {partMeta.label}
        </span>
        {prepSecondsLeft != null && (
          <span
            data-testid="speaking-prep-timer"
            className="inline-flex items-center gap-1.5 rounded-chip border border-warning-border bg-warning-bg px-2.5 py-0.5 text-xs font-semibold text-warning tabular-nums"
          >
            <Clock className="size-3.5" aria-hidden />
            Prep: {formatTimer(prepSecondsLeft)}
          </span>
        )}
      </div>
    )}
    {prompt && <div className="w-full"><ReadPromptButton text={prompt} silence={recording} /></div>}
    <p role="status" className="w-full text-xs text-fg-muted">{tx(recording ? 'recordingHint' : sending || pending ? 'uploadHint' : hasAudio ? 'uploadedHint' : 'microphoneHint')}</p>

    {recording ? (
      <Button size="sm" variant="danger" className="min-h-[44px] min-w-[44px] px-4 touch-manipulation" onClick={halt}>
        <Square className="fill-current" />{t('stopRecording')}
      </Button>
    ) : prepSecondsLeft != null ? (
      <Button
        size="sm"
        data-testid="speaking-skip-prep-btn"
        className="min-h-[44px] min-w-[44px] px-4 touch-manipulation"
        onClick={() => void start()}
      >
        <Mic />Skip Prep & Record
      </Button>
    ) : pending ? (
      <>
        <Button size="sm" variant="outline" className="min-h-[44px] min-w-[44px] px-4 touch-manipulation" loading={sending} onClick={() => void send(pending)}>
          {tx('recRetrySaved')}
        </Button>
        <Button size="sm" variant="ghost" className="min-h-[44px] px-3 text-xs text-fg-muted" disabled={sending} onClick={() => void discardPending()}>
          <RotateCcw className="size-3.5" aria-hidden />Discard
        </Button>
      </>
    ) : (
      <>
        {partMeta.isCueCard && !hasAudio && (
          <Button
            size="sm"
            variant="subtle"
            data-testid="speaking-part2-prep-btn"
            className="min-h-[44px] px-4 touch-manipulation"
            disabled={starting || sending}
            onClick={() => setPrepSecondsLeft(PART2_PREP_SECONDS)}
          >
            <Clock className="size-4" aria-hidden />1-min Prep
          </Button>
        )}
        <Button size="sm" variant="outline" className="min-h-[44px] min-w-[44px] px-4 touch-manipulation" loading={starting || sending || upload.isPending} onClick={() => void start()}>
          <Mic />{hasAudio ? t('reRecord') : t('record')}
        </Button>
      </>
    )}

    {hasAudio && !recording && <AttemptRecordingPlayer key={audioVersion} src={`/api/backend/mock/attempts/${attemptId}/answers/${questionId}/audio?v=${audioVersion}`} className="h-11 min-h-[44px]" />}
    {recording && <AudioWaveform stream={liveStream} active={recording} />}
    {recording && (
      <span className="flex items-center gap-1.5 text-sm font-medium text-danger tabular-nums" data-testid="speaking-timer">
        <span className="size-2 animate-pulse rounded-full bg-danger" />
        {t('recording')} · {timerDisplay}
      </span>
    )}
    {error && <p role="alert" className="w-full text-sm text-danger">{error}</p>}

    {onFallbackResponse && (micUnavailable || showTextFallback) && !recording && (
      <div className="w-full space-y-2 border-t border-border/70 pt-2.5">
        {!showTextFallback ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            data-testid="speaking-mic-fallback-toggle"
            className="h-9 px-2.5 text-xs text-fg-muted hover:text-fg"
            onClick={() => setShowTextFallback(true)}
          >
            <Keyboard className="size-3.5" aria-hidden />
            Microphone unavailable? Write response notes instead
          </Button>
        ) : (
          <div className="space-y-1.5">
            <p className="text-xs font-medium text-fg-muted">
              Written fallback response (submitted for teacher review if microphone is unavailable):
            </p>
            <Textarea
              data-testid="speaking-mic-fallback-input"
              value={fallbackResponse ?? ''}
              onChange={(e) => onFallbackResponse(e.target.value)}
              rows={3}
              placeholder="Type your spoken response here as a fallback..."
              className="text-sm"
            />
          </div>
        )}
      </div>
    )}
  </div>;
}
