import { NextRequest, NextResponse } from "next/server";
import { API_URL, COOKIE } from "@/lib/config";
import { sessionCookieOptions } from "@/lib/auth";
import { applyClientIp } from "@/lib/client-ip";

/**
 * Backend uchun proxy.
 *
 * Nima uchun kerak: access token httpOnly cookie'da yotadi, ya'ni brauzerdagi JS
 * uni o'qiy olmaydi (XSS bo'lsa ham o'g'irlanmaydi). Demak `Authorization: Bearer`
 * sarlavhasini faqat server qo'sha oladi. Client `/api/backend/...` ga uradi,
 * shu handler cookie'ni olib, backendga Bearer bilan uzatadi.
 *
 * Bonus: access token eskirsa (15 daqiqa), bu yerda jimgina refresh qilinadi va
 * so'rov qayta yuboriladi — foydalanuvchi hech narsani sezmaydi.
 */

/** fetch javobni o'zi ochadi/yig'adi — bu sarlavhalarni uzatish javobni buzadi */
const STRIPPED_RESPONSE_HEADERS = new Set([
  "content-encoding",
  "content-length",
  "transfer-encoding",
  "connection",
]);

const STRIPPED_REQUEST_HEADERS = new Set([
  "host",
  "connection",
  "content-length",
  "transfer-encoding",
  "accept-encoding",
  "cookie",
]);

const ACCESS_MAX_AGE = 15 * 60;
const REFRESH_MAX_AGE = 60 * 60 * 24 * 30;
/**
 * Maximum request body size buffered in Node memory so a 401 can replay after
 * silent token refresh. Anything larger (or any multipart/binary upload up to
 * 500 MB) is streamed straight to the backend to prevent OOM in the 768 MB container.
 */
const MAX_BUFFERED_BODY_BYTES = 1 * 1024 * 1024;

type PreparedBody =
  | { body: Uint8Array | undefined; replayable: true }
  | { body: ReadableStream<Uint8Array>; replayable: false };

function concatChunks(chunks: Uint8Array[], totalLength: number): Uint8Array {
  const merged = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

async function prepareRequestBody(req: NextRequest, isUpload: boolean): Promise<PreparedBody> {
  const hasBody = req.method !== "GET" && req.method !== "HEAD";
  if (!hasBody || !req.body) {
    return { body: undefined, replayable: true };
  }

  const contentType = (req.headers.get("content-type") ?? "").toLowerCase();
  const isBinaryStream =
    contentType.startsWith("video/") ||
    contentType.startsWith("audio/") ||
    contentType.startsWith("application/octet-stream");
  const rawContentLength = req.headers.get("content-length");
  const declaredLength = rawContentLength !== null ? Number(rawContentLength) : Number.NaN;

  if (
    isUpload ||
    isBinaryStream ||
    (Number.isFinite(declaredLength) && declaredLength > MAX_BUFFERED_BODY_BYTES)
  ) {
    return { body: req.body, replayable: false };
  }

  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      return {
        body: total > 0 ? concatChunks(chunks, total) : undefined,
        replayable: true,
      };
    }
    if (!value || value.byteLength === 0) continue;
    chunks.push(value);
    total += value.byteLength;
    if (total > MAX_BUFFERED_BODY_BYTES) {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const buffered of chunks) {
            controller.enqueue(buffered);
          }
          chunks.length = 0;
        },
        async pull(controller) {
          const next = await reader.read();
          if (next.done) {
            controller.close();
          } else if (next.value && next.value.byteLength > 0) {
            controller.enqueue(next.value);
          }
        },
        async cancel(reason) {
          await reader.cancel(reason);
        },
      });
      return { body: stream, replayable: false };
    }
  }
}

function buildTargetUrl(path: string[], search: string): string {
  const normalized = path[0] === "v1" ? path.slice(1) : path;
  const suffix = normalized.map(encodeURIComponent).join("/");
  return `${API_URL}/${suffix}${search}`;
}

function isJwtExpiringSoon(token: string | undefined, skewSec = 10): boolean {
  if (!token) return true;
  const parts = token.split(".");
  if (parts.length !== 3) return false;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as { exp?: unknown };
    if (typeof payload.exp !== "number") return false;
    return payload.exp <= Math.floor(Date.now() / 1000) + skewSec;
  } catch {
    return false;
  }
}

function forwardHeaders(
  req: NextRequest,
  accessToken?: string,
  options?: { preserveContentLength?: boolean },
): Headers {
  const headers = new Headers();
  const hasContentEncoding = req.headers.has("content-encoding");
  req.headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (lower === "content-length" && options?.preserveContentLength) {
      const trimmed = value.trim();
      if (/^\d+$/.test(trimmed) && !hasContentEncoding) {
        headers.set("content-length", trimmed);
      }
      return;
    }
    if (!STRIPPED_REQUEST_HEADERS.has(lower)) headers.set(key, value);
  });
  if (accessToken) headers.set("authorization", `Bearer ${accessToken}`);
  return applyClientIp(headers, req.headers);
}

/** Backenddan yangi tokenlar so'rash. Muvaffaqiyatsiz bo'lsa — null. */
type ProxyFailure = "timeout" | "network" | "refresh_unavailable" | "retry_failed";

/**
 * One structured line per proxy failure, so a 502 can be traced in the Next
 * container logs. Never logs tokens, cookies, bodies or query strings.
 */
function proxyFailure(req: NextRequest, reason: ProxyFailure, startedAt: number, timeoutMs: number) {
  console.error(JSON.stringify({
    event: "backend_proxy_error",
    reason,
    method: req.method,
    path: req.nextUrl.pathname,
    elapsedMs: Date.now() - startedAt,
    timeoutMs,
    at: new Date().toISOString(),
  }));
  return { "x-bw-proxy-error": reason, "cache-control": "no-store" };
}

function failureReason(error: unknown): ProxyFailure {
  return error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError") ? "timeout" : "network";
}

async function refreshSession(
  refreshToken: string,
): Promise<{ accessToken: string; refreshToken?: string } | "pending" | "unavailable" | null> {
  try {
    const res = await fetch(`${API_URL}/auth/refresh`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ refreshToken }),
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
    });
    if (res.status === 409) return "pending";
    if (res.status === 401 || res.status === 403) return null;
    if (!res.ok) return "unavailable";
    const json = (await res.json()) as {
      success: boolean;
      data?: { accessToken?: string; refreshToken?: string };
    };
    if (!json.success || !json.data?.accessToken || !json.data.refreshToken) return "unavailable";
    return { accessToken: json.data.accessToken, refreshToken: json.data.refreshToken };
  } catch {
    return "unavailable";
  }
}

async function proxy(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  const { path } = await ctx.params;
  const target = buildTargetUrl(path, req.nextUrl.search);

  const accessToken = req.cookies.get(COOKIE.access)?.value;
  const refreshToken = req.cookies.get(COOKIE.refresh)?.value;

  // Video uploadlar 500MB gacha bo'ladi va 2 hop'dan o'tadi
  // (brauzer→Next→backend) — 8s default ularga yetmaydi.
  // 500MB sekin tarmoqda bir necha daqiqa olishi mumkin.
  const isUpload = (req.headers.get("content-type") ?? "").toLowerCase().includes("multipart/form-data");
  const isAudioMedia =
    /\/(audio|listening-audio)(\/|$)/.test(req.nextUrl.pathname) ||
    req.nextUrl.pathname.includes("/review/audio/");
  const isStream = req.nextUrl.pathname.includes("/stream") || isAudioMedia || req.headers.has("range");
  // AI JSON import (max 200 savol) validatsiyasi 8s dan oshishi mumkin —
  // faqat shu route uchun 60s (boshqa route'lar o'zgarmaydi).
  const isExamImport =
    req.nextUrl.pathname.includes("/mock/exam-imports") &&
    req.method !== "GET";
  // Finish (and the answer flush right before it) must not be cut off at 8 s while
  // the backend is still committing the hand-in: a 502 there tells the student nothing.
  const isHandIn =
    req.method === "POST" &&
    /\/(mock\/)?attempts\/[^/]+\/(submit|answers|advance)\/?$/.test(req.nextUrl.pathname);
  // General English evaluate-exam (batched AI translations with ~18s backend budget)
  // and Entry Exam submit need extra headroom above the 8 s default while staying
  // well below Gunicorn (90 s) and Nginx (600 s).
  const isExamEvalSubmit =
    req.method === "POST" &&
    (/\/general-english\/evaluate-exam\/?$/.test(req.nextUrl.pathname) ||
      /\/exams\/[^/]+\/entry-submit\/?$/.test(req.nextUrl.pathname));
  const isBinaryExport = /\/export\/?$/.test(req.nextUrl.pathname);
  const timeoutMs =
    isUpload || isStream
      ? 600_000
      : isExamImport
        ? 60_000
        : isExamEvalSubmit
          ? 45_000
          : isHandIn || isBinaryExport
            ? 30_000
            : 8_000;

  const prepared = await prepareRequestBody(req, isUpload);
  const startedAt = Date.now();

  let renewed: { accessToken: string; refreshToken?: string } | null = null;
  let sessionExpired = false;
  let effectiveAccessToken = accessToken;

  // Streamed uploads cannot be replayed after a 401, so refresh proactively if the
  // short-lived access cookie is missing or about to expire while the refresh cookie is present.
  if (!prepared.replayable && isJwtExpiringSoon(effectiveAccessToken) && refreshToken) {
    const preRefresh = await refreshSession(refreshToken);
    if (preRefresh === "pending") {
      return NextResponse.json(
        { success: false, error: { code: "REFRESH_IN_PROGRESS", message: "Sessiya yangilanmoqda; qayta urinib ko'ring" } },
        { status: 409, headers: { "retry-after": "1", "cache-control": "no-store" } },
      );
    }
    if (preRefresh === "unavailable") {
      return NextResponse.json(
        { success: false, error: { code: "BACKEND_UNREACHABLE", message: "Server bilan aloqa yo'q" } },
        { status: 502, headers: proxyFailure(req, "refresh_unavailable", startedAt, timeoutMs) },
      );
    }
    if (preRefresh) {
      renewed = preRefresh;
      effectiveAccessToken = preRefresh.accessToken;
    }
  }

  const send = (token?: string) =>
    fetch(target, {
      method: req.method,
      headers: forwardHeaders(req, token, { preserveContentLength: !prepared.replayable }),
      body: prepared.body as BodyInit | undefined,
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
      ...(!prepared.replayable && prepared.body !== undefined ? { duplex: "half" as const } : {}),
    } as RequestInit & { duplex?: "half"; signal?: AbortSignal });

  let upstream: Response;
  try {
    upstream = await send(effectiveAccessToken);
  } catch (error) {
    const response = NextResponse.json(
      { success: false, error: { code: "BACKEND_UNREACHABLE", message: "Server bilan aloqa yo'q" } },
      { status: 502, headers: proxyFailure(req, failureReason(error), startedAt, timeoutMs) },
    );
    if (renewed) {
      response.cookies.set(COOKIE.access, renewed.accessToken, sessionCookieOptions(req, ACCESS_MAX_AGE));
      if (renewed.refreshToken) response.cookies.set(COOKIE.refresh, renewed.refreshToken, sessionCookieOptions(req, REFRESH_MAX_AGE));
    }
    return response;
  }

  if (upstream.status === 401) {
    if (!renewed) {
      const result = refreshToken ? await refreshSession(refreshToken) : null;
      if (result === "pending") {
        // Another request is rotating this cookie. Do not clear or replace it.
        return NextResponse.json(
          { success: false, error: { code: "REFRESH_IN_PROGRESS", message: "Sessiya yangilanmoqda; qayta urinib ko'ring" } },
          { status: 409, headers: { "retry-after": "1", "cache-control": "no-store" } },
        );
      }
      if (result === "unavailable") {
        return NextResponse.json(
          { success: false, error: { code: "BACKEND_UNREACHABLE", message: "Server bilan aloqa yo'q" } },
          { status: 502, headers: proxyFailure(req, "refresh_unavailable", startedAt, timeoutMs) },
        );
      }
      renewed = result;
    }
    if (renewed && prepared.replayable) {
      try {
        upstream = await send(renewed.accessToken);
      } catch {
        // Rotation consumed the old token. Keep the replacement on an outage.
        const response = NextResponse.json(
          { success: false, error: { code: "BACKEND_UNREACHABLE", message: "Server bilan aloqa yo'q" } },
          { status: 502, headers: proxyFailure(req, "retry_failed", startedAt, timeoutMs) },
        );
        response.cookies.set(COOKIE.access, renewed.accessToken, sessionCookieOptions(req, ACCESS_MAX_AGE));
        if (renewed.refreshToken) response.cookies.set(COOKIE.refresh, renewed.refreshToken, sessionCookieOptions(req, REFRESH_MAX_AGE));
        return response;
      }
    }
    if (upstream.status === 401 && (!renewed || prepared.replayable)) {
      sessionExpired = true;
    }
  }

  const headers = new Headers();
  const hasUpstreamContentEncoding = upstream.headers.has("content-encoding");
  upstream.headers.forEach((value, key) => {
    const lowerKey = key.toLowerCase();
    // Do not strip content-length on video streams, range responses, or uncompressed binary exports
    if ((isStream || (isBinaryExport && !hasUpstreamContentEncoding)) && lowerKey === "content-length") {
      headers.set(key, value);
    } else if (!STRIPPED_RESPONSE_HEADERS.has(lowerKey)) {
      headers.set(key, value);
    }
  });

  const response = new NextResponse(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers,
  });

  if (renewed) {
    response.cookies.set(
      COOKIE.access,
      renewed.accessToken,
      sessionCookieOptions(req, ACCESS_MAX_AGE),
    );
    if (renewed.refreshToken) {
      response.cookies.set(
        COOKIE.refresh,
        renewed.refreshToken,
        sessionCookieOptions(req, REFRESH_MAX_AGE),
      );
    }
  }

  // Refresh ham o'lgan — sessiya tugagan, cookie'larni tozalaymiz.
  // Client `SESSION_EXPIRED` ni ko'rib login sahifasiga o'tadi.
  // O'chirishda yaratishdagi atributlar (secure/path) takrorlanadi,
  // aks holda brauzer Secure cookie'ni o'chirmaydi.
  if (sessionExpired) {
    response.cookies.set(COOKIE.access, "", sessionCookieOptions(req, 0));
    response.cookies.set(COOKIE.refresh, "", sessionCookieOptions(req, 0));
    response.cookies.set(COOKIE.role, "", sessionCookieOptions(req, 0));
  }

  return response;
}

export const GET = proxy;
export const HEAD = proxy;
export const POST = proxy;
export const PUT = proxy;
export const PATCH = proxy;
export const DELETE = proxy;

export const dynamic = "force-dynamic";
