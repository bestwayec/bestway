import { publishAuthContextChange } from "./auth-context";
import type { ApiResponse, PageMeta } from "./types";

/** Backend qaytargan xatolik — `code` bo'yicha UI qaror qabul qiladi */
export class ApiError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status: number,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/**
 * Brauzerdan API chaqirish. Har doim Next proxy orqali —
 * token cookie'da qoladi, JS uni ko'rmaydi (`/api/backend/[...path]`).
 */
const BASE = "/api/backend";

/**
 * Exam session signature issued by the server when an attempt starts/resumes.
 * Echoed back on answer/submit calls so forged or replayed requests are rejected.
 */
const attemptSignatures = new Map<string, string>();
const ATTEMPT_MUTATION = /^\/mock\/attempts\/([^/]+)\/(?:answers?|submit|advance|writing)(?:\/|$)/;

function normalizePath(path: string): string {
  if (path.startsWith("/api/backend/")) return path.slice("/api/backend".length);
  if (path.startsWith("/api/v1/")) return path.slice("/api/v1".length);
  if (path.startsWith("/v1/")) return path.slice("/v1".length);
  return path.startsWith("/") ? path : `/${path}`;
}

function rememberAttemptSignature(data: unknown): void {
  if (!data || typeof data !== "object") return;
  const { attemptId, sessionSignature, attemptToken } = data as {
    attemptId?: unknown;
    sessionSignature?: unknown;
    attemptToken?: unknown;
  };
  const sig =
    typeof sessionSignature === "string"
      ? sessionSignature
      : typeof attemptToken === "string"
        ? attemptToken
        : undefined;
  if (typeof attemptId === "string" && sig) {
    attemptSignatures.set(attemptId, sig);
    if (typeof window !== "undefined") {
      try {
        sessionStorage.setItem(`bw_attempt_token_${attemptId}`, sig);
      } catch {
        // ignore storage quota errors
      }
    }
  }
}

function signatureHeader(path: string): Record<string, string> {
  const normalized = normalizePath(path);
  const id = ATTEMPT_MUTATION.exec(normalized)?.[1];
  let signature = id ? attemptSignatures.get(id) : undefined;
  if (!signature && id && typeof window !== "undefined") {
    try {
      signature = sessionStorage.getItem(`bw_attempt_token_${id}`) ?? undefined;
    } catch {
      // ignore storage errors
    }
  }
  return signature ? { "x-attempt-signature": signature } : {};
}

export function getAttemptSignature(attemptId: string): string | undefined {
  const fromMap = attemptSignatures.get(attemptId);
  if (fromMap) return fromMap;
  if (typeof window !== "undefined") {
    try {
      return sessionStorage.getItem(`bw_attempt_token_${attemptId}`) ?? undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/**
 * One active exam session per attempt: the tab that holds it sends its session id on every
 * change, and the server refuses changes from another tab or device (409
 * EXAM_SESSION_ELSEWHERE). Set by the exam runner; requests of other pages carry nothing.
 */
const examSessions = new Map<string, string>();
const ATTEMPT_CHANGE = /^\/mock\/attempts\/([^/]+)\/(?!session(?:\/|$))[^?]+/;
export const EXAM_SESSION_ELSEWHERE_EVENT = "bw-exam-session-elsewhere";
export const PROCTOR_LOCKED_EVENT = "bw-proctor-locked";

export function setExamSession(attemptId: string, sessionId: string | null): void {
  if (sessionId) examSessions.set(attemptId, sessionId);
  else examSessions.delete(attemptId);
}

function examSessionHeader(path: string, method: string | undefined): Record<string, string> {
  if (!method || method.toUpperCase() === "GET") return {};
  const id = ATTEMPT_CHANGE.exec(normalizePath(path))?.[1];
  const session = id ? examSessions.get(id) : undefined;
  return session ? { "x-exam-session": session } : {};
}

function reportSessionElsewhere(path: string, code: string | undefined, details: unknown): void {
  if (typeof window === "undefined") return;
  const id = /^\/mock\/attempts\/([^/]+)/.exec(normalizePath(path))?.[1];
  if (code === "EXAM_SESSION_ELSEWHERE") {
    const claimedAt = (details as { claimedAt?: number } | undefined)?.claimedAt ?? null;
    window.dispatchEvent(new CustomEvent(EXAM_SESSION_ELSEWHERE_EVENT, { detail: { attemptId: id, claimedAt } }));
    return;
  }
  if (code === "PROCTOR_LOCKED") {
    const info = (details as { lockReason?: string; strikeCount?: number; maxStrikes?: number } | undefined) ?? {};
    window.dispatchEvent(new CustomEvent(PROCTOR_LOCKED_EVENT, { detail: { attemptId: id, ...info } }));
  }
}

interface RequestOptions extends Omit<RequestInit, "body"> {
  body?: unknown;
  /** Query parametrlari — undefined/null qiymatlar tashlab yuboriladi */
  query?: Record<string, string | number | boolean | undefined | null>;
}

function buildQuery(query?: RequestOptions["query"]): string {
  if (!query) return "";
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null && value !== "") {
      params.set(key, String(value));
    }
  }
  const s = params.toString();
  return s ? `?${s}` : "";
}

const REFRESH_RETRIES = 3;

/**
 * When the access token expires, several parallel requests reach the proxy at
 * once; one rotates the refresh token and the others get 409 REFRESH_IN_PROGRESS
 * with Retry-After. The backend rejected those requests with 401 before doing
 * anything, so retrying them after the rotation is safe and recovers the session
 * instead of surfacing an error (e.g. a failed exam autosave).
 */
export function isAbortError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const name = (error as { name?: unknown }).name;
  return name === "AbortError";
}

function waitWithSignal(delayMs: number, signal?: AbortSignal | null): Promise<void> {
  if (!signal) {
    return new Promise((resolve) => setTimeout(resolve, delayMs));
  }
  if (signal.aborted) {
    return Promise.reject(
      signal.reason instanceof Error ? signal.reason : new DOMException("Aborted", "AbortError"),
    );
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(
        signal.reason instanceof Error ? signal.reason : new DOMException("Aborted", "AbortError"),
      );
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, delayMs);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

async function fetchWithRefreshRetry(url: string, init: RequestInit): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, init);
    if (res.status !== 409 || attempt >= REFRESH_RETRIES) return res;
    let code: string | undefined;
    try {
      code = ((await res.clone().json()) as { error?: { code?: string } }).error?.code;
    } catch {
      return res;
    }
    if (code !== "REFRESH_IN_PROGRESS") return res;
    const seconds = Number(res.headers.get("retry-after"));
    const delayMs = Math.min(Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 500, 2000);
    await waitWithSignal(delayMs, init.signal);
  }
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { body, query, headers, ...rest } = options;
  const isFormData = body instanceof FormData;
  const cleanPath = normalizePath(path);

  const res = await fetchWithRefreshRetry(`${BASE}${cleanPath}${buildQuery(query)}`, {
    ...rest,
    headers: {
      ...(isFormData ? {} : body !== undefined ? { "content-type": "application/json" } : {}),
      ...signatureHeader(cleanPath),
      ...examSessionHeader(cleanPath, rest.method),
      ...headers,
    },
    body: body === undefined ? undefined : isFormData ? body : JSON.stringify(body),
  });

  // Uploadlar (audio/rasm) katta bo'lganda oraliq server JSON emas, oddiy
  // xatolik qaytarishi mumkin — res.json() crash bo'lmasligi uchun.
  let json: ApiResponse<T>;
  try {
    json = (await res.json()) as ApiResponse<T>;
  } catch {
    throw new ApiError(
      res.status === 413 ? "FILE_TOO_LARGE" : "UPSTREAM",
      res.statusText ? `${res.statusText} (${res.status})` : `Server error (${res.status})`,
      res.status,
    );
  }

  if (!res.ok || !json.success) {
    const error = "error" in json ? json.error : undefined;
    reportSessionElsewhere(cleanPath, error?.code, (error as { details?: unknown } | undefined)?.details);
    throw new ApiError(
      error?.code ?? "UNKNOWN",
      error?.message ?? "Kutilmagan xatolik yuz berdi",
      res.status,
    );
  }

  rememberAttemptSignature(json.data);
  return json.data;
}

/** Pagination bilan keladigan ro'yxatlar uchun — `meta` ham kerak bo'lganda */
async function requestPaged<T>(
  path: string,
  options: RequestOptions = {},
): Promise<{ data: T; meta?: PageMeta }> {
  const { body, query, headers, ...rest } = options;
  const cleanPath = normalizePath(path);
  const res = await fetchWithRefreshRetry(`${BASE}${cleanPath}${buildQuery(query)}`, {
    ...rest,
    headers: {
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  const json = (await res.json()) as ApiResponse<T>;
  if (!res.ok || !json.success) {
    const error = "error" in json ? json.error : undefined;
    throw new ApiError(
      error?.code ?? "UNKNOWN",
      error?.message ?? "Kutilmagan xatolik yuz berdi",
      res.status,
    );
  }
  return { data: json.data, meta: json.meta };
}

type CallOptions = { signal?: AbortSignal; keepalive?: boolean };

export const api = {

  get: <T>(path: string, query?: RequestOptions["query"], options?: CallOptions) =>
    request<T>(path, { method: "GET", query, signal: options?.signal }),

  getPaged: <T>(path: string, query?: RequestOptions["query"], options?: CallOptions) =>
    requestPaged<T>(path, { method: "GET", query, signal: options?.signal }),

  post: <T>(path: string, body?: unknown, options?: CallOptions) =>
    request<T>(path, { method: "POST", body, signal: options?.signal, keepalive: options?.keepalive }),

  put: <T>(path: string, body?: unknown, options?: CallOptions) =>
    request<T>(path, { method: "PUT", body, signal: options?.signal, keepalive: options?.keepalive }),

  patch: <T>(path: string, body?: unknown, options?: CallOptions) =>
    request<T>(path, { method: "PATCH", body, signal: options?.signal, keepalive: options?.keepalive }),

  delete: <T>(path: string, options?: CallOptions) =>
    request<T>(path, { method: "DELETE", signal: options?.signal }),

  downloadBlob: async (
    path: string,
    query?: RequestOptions["query"],
  ): Promise<{ blob: Blob; filename?: string }> => {
    const cleanPath = normalizePath(path);
    const res = await fetch(`${BASE}${cleanPath}${buildQuery(query)}`, {
      method: "GET",
      headers: {
        ...signatureHeader(cleanPath),
      },
    });
    if (!res.ok) {
      let errMsg = `Yuklab olishda xatolik (${res.status})`;
      let errCode = "EXPORT_FAILED";
      try {
        const json = (await res.json()) as { error?: { code?: string; message?: string } };
        if (json?.error?.message) errMsg = json.error.message;
        if (json?.error?.code) errCode = json.error.code;
      } catch {
        // non-json error response
      }
      throw new ApiError(errCode, errMsg, res.status);
    }
    const cd = res.headers.get("content-disposition") ?? "";
    const match = /filename\*?=(?:UTF-8'')?["']?([^"';\n]+)["']?/i.exec(cd);
    const filename = match?.[1] ? decodeURIComponent(match[1]) : undefined;
    const blob = await res.blob();
    return { blob, filename };
  },
};

export const apiClient = api;

/** Auth route'lari proxy orqali emas, alohida handler'lar orqali ketadi */
export const authApi = {
  async login(phone: string, password: string) {
    const res = await fetch("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ phone, password }),
    });
    let json: ApiResponse<{ user: import("./types").PublicUser }> | undefined;
    try {
      json = (await res.json()) as ApiResponse<{ user: import("./types").PublicUser }>;
    } catch {
      throw new ApiError("SERVER_ERROR", "Serverdan noto'g'ri javob keldi", res.status);
    }
    if (!res.ok || !json?.success) {
      const error = json && "error" in json ? json.error : undefined;
      throw new ApiError(error?.code ?? "UNKNOWN", error?.message ?? "Telefon raqam yoki parol noto'g'ri", res.status);
    }
    publishAuthContextChange();
    return json.data.user;
  },

  async telegramLogin(data: Record<string, unknown>): Promise<import("./types").PublicUser & { deepLink?: string }> {
    const res = await fetch("/api/auth/telegram-login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(data),
    });
    let json: ApiResponse<{ user: import("./types").PublicUser; deepLink?: string }> | undefined;
    try {
      json = (await res.json()) as ApiResponse<{ user: import("./types").PublicUser; deepLink?: string }>;
    } catch {
      throw new ApiError("SERVER_ERROR", "Serverdan noto'g'ri javob keldi", res.status);
    }
    if (!res.ok || !json?.success) {
      const error = json && "error" in json ? json.error : undefined;
      throw new ApiError(error?.code ?? "UNKNOWN", error?.message ?? "Telegram orqali kirishda xatolik", res.status);
    }
    if (!json.data.deepLink) publishAuthContextChange();
    return json.data.deepLink ? { ...json.data.user, deepLink: json.data.deepLink } : json.data.user;
  },

  async telegramOtpLogin(code: string) {
    const res = await fetch("/api/auth/telegram-otp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code }),
    });
    let json: ApiResponse<{ user: import("./types").PublicUser }> | undefined;
    try {
      json = (await res.json()) as ApiResponse<{ user: import("./types").PublicUser }>;
    } catch {
      throw new ApiError("SERVER_ERROR", "Serverdan noto'g'ri javob keldi", res.status);
    }
    if (!res.ok || !json?.success) {
      const error = json && "error" in json ? json.error : undefined;
      throw new ApiError(error?.code ?? "UNKNOWN", error?.message ?? "Telegram kod noto'g'ri yoki eskirgan", res.status);
    }
    publishAuthContextChange();
    return json.data.user;
  },

  async googleAuth(credential: string, role: "student" | "parent" = "student") {
    const res = await fetch("/api/auth/google", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ credential, role }),
    });
    const json = (await res.json()) as ApiResponse<{ user: import("./types").PublicUser }>;
    if (!res.ok || !json.success) {
      const error = "error" in json ? json.error : undefined;
      throw new ApiError(error?.code ?? "UNKNOWN", error?.message ?? "Google orqali kirishda xatolik", res.status);
    }
    publishAuthContextChange();
    return json.data.user;
  },

  async register(input: { name: string; phone: string; password: string; role: "student" | "parent" }) {
    const res = await fetch("/api/auth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    });
    const json = (await res.json()) as ApiResponse<{ user: import("./types").PublicUser }>;
    if (!res.ok || !json.success) {
      const error = "error" in json ? json.error : undefined;
      throw new ApiError(
        error?.code ?? "UNKNOWN",
        error?.message ?? "Ro'yxatdan o'tishda xatolik",
        res.status,
      );
    }
    publishAuthContextChange();
    return json.data.user;
  },

  async logout() {
    const response = await fetch("/api/auth/logout", { method: "POST" });
    publishAuthContextChange();
    if (!response.ok) {
      throw new ApiError("LOGOUT_UNCONFIRMED", "Server-side logout could not be confirmed", response.status);
    }
  },
};
