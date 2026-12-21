/**
 * Safe browser pronunciation helper using Web Speech API with optional stored audio URL fallback.
 * Never throws in SSR, jsdom, or browsers lacking SpeechSynthesis.
 */

export type SpeechAccent = "en-GB" | "en-US";

export interface SpeakWordOptions {
  accent?: SpeechAccent;
  slow?: boolean;
  audioUrl?: string | null;
}

export function isSpeechSupported(): boolean {
  if (typeof window === "undefined") return false;
  return (
    typeof window.speechSynthesis !== "undefined" &&
    typeof window.SpeechSynthesisUtterance !== "undefined"
  );
}

export function stopSpeech(): void {
  if (typeof window === "undefined") return;
  try {
    window.speechSynthesis?.cancel();
  } catch {
    // Ignore browser speech cancel failures.
  }
}

export function speakWord(text: string, options: SpeakWordOptions = {}): boolean {
  const clean = text.trim();
  if (!clean || typeof window === "undefined") return false;

  const { accent = "en-GB", slow = false, audioUrl = null } = options;

  // Prefer stored teacher-provided HTTPS audio when normal speed is requested and available.
  if (audioUrl && !slow && typeof Audio !== "undefined") {
    try {
      stopSpeech();
      const audio = new Audio(audioUrl);
      const promise = audio.play();
      if (promise && typeof promise.catch === "function") {
        promise.catch(() => {
          speakWithWebSpeech(clean, accent, slow);
        });
      }
      return true;
    } catch {
      // Fall through to Web Speech API.
    }
  }

  return speakWithWebSpeech(clean, accent, slow);
}

function speakWithWebSpeech(text: string, accent: SpeechAccent, slow: boolean): boolean {
  if (!isSpeechSupported()) return false;
  try {
    const synth = window.speechSynthesis;
    synth.cancel();
    const utterance = new window.SpeechSynthesisUtterance(text);
    utterance.lang = accent;
    utterance.rate = slow ? 0.7 : 0.98;

    const voices = typeof synth.getVoices === "function" ? synth.getVoices() : [];
    const targetPrefix = accent.toLowerCase();
    const matchedVoice =
      voices.find((v) => v.lang.toLowerCase() === targetPrefix) ??
      voices.find((v) => v.lang.toLowerCase().startsWith(targetPrefix.slice(0, 2)));
    if (matchedVoice) {
      utterance.voice = matchedVoice;
    }
    synth.speak(utterance);
    return true;
  } catch {
    return false;
  }
}
