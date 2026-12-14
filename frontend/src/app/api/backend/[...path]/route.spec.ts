import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

vi.mock("server-only", () => ({}));

import { POST } from "./route";
import { COOKIE } from "@/lib/config";

describe("backend proxy streaming & bounded buffering", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("streams multipart uploads directly without buffering into an ArrayBuffer", async () => {
    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      expect(init?.body).toBeInstanceOf(ReadableStream);
      expect((init as RequestInit & { duplex?: string })?.duplex).toBe("half");
      return new Response(JSON.stringify({ success: true, data: { uploaded: true } }), {
        status: 201,
        headers: { "content-type": "application/json" },
      });
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("--boundary\r\nContent-Disposition: form-data; name=\"file\"\r\n\r\ndata\r\n--boundary--"));
        controller.close();
      },
    });

    const req = new NextRequest("http://localhost:3000/api/backend/v1/videos", {
      method: "POST",
      headers: {
        "content-type": "multipart/form-data; boundary=boundary",
        cookie: `${COOKIE.access}=valid-access`,
      },
      body: stream,
      duplex: "half",
    } as ConstructorParameters<typeof NextRequest>[1]);

    const arrayBufferSpy = vi.spyOn(req, "arrayBuffer");
    const res = await POST(req, { params: Promise.resolve({ path: ["v1", "videos"] }) });

    expect(res.status).toBe(201);
    expect(arrayBufferSpy).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("proactively refreshes expired access cookie before streaming multipart upload", async () => {
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const target = String(url);
      if (target.endsWith("/auth/refresh")) {
        return new Response(
          JSON.stringify({ success: true, data: { accessToken: "fresh-access", refreshToken: "fresh-refresh" } }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      const headers = new Headers(init?.headers);
      expect(headers.get("authorization")).toBe("Bearer fresh-access");
      expect(init?.body).toBeInstanceOf(ReadableStream);
      return new Response(JSON.stringify({ success: true }), {
        status: 201,
        headers: { "content-type": "application/json" },
      });
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const req = new NextRequest("http://localhost:3000/api/backend/v1/videos", {
      method: "POST",
      headers: {
        "content-type": "multipart/form-data; boundary=abc",
        cookie: `${COOKIE.refresh}=valid-refresh`,
      },
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array([1, 2, 3]));
          controller.close();
        },
      }),
      duplex: "half",
    } as ConstructorParameters<typeof NextRequest>[1]);

    const res = await POST(req, { params: Promise.resolve({ path: ["v1", "videos"] }) });
    expect(res.status).toBe(201);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(res.cookies.get(COOKIE.access)?.value).toBe("fresh-access");
  });

  it("buffers small JSON requests and replays with refreshed token on 401", async () => {
    let attempts = 0;
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const target = String(url);
      if (target.endsWith("/auth/refresh")) {
        return new Response(
          JSON.stringify({ success: true, data: { accessToken: "new-token", refreshToken: "new-refresh" } }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      attempts += 1;
      const headers = new Headers(init?.headers);
      expect(init?.body).toBeInstanceOf(Uint8Array);
      if (attempts === 1) {
        expect(headers.get("authorization")).toBe("Bearer stale-token");
        return new Response(JSON.stringify({ success: false }), { status: 401 });
      }
      expect(headers.get("authorization")).toBe("Bearer new-token");
      return new Response(JSON.stringify({ success: true, data: { saved: true } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const req = new NextRequest("http://localhost:3000/api/backend/v1/mock/attempts/1/answer", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: `${COOKIE.access}=stale-token; ${COOKIE.refresh}=valid-refresh`,
      },
      body: JSON.stringify({ questionId: "q1", response: "hello" }),
    });

    const res = await POST(req, { params: Promise.resolve({ path: ["v1", "mock", "attempts", "1", "answer"] }) });
    expect(res.status).toBe(200);
    expect(attempts).toBe(2);
    expect(res.cookies.get(COOKIE.access)?.value).toBe("new-token");
  });

  it("preserves content-length and multipart boundary while stripping transfer-encoding on streamed uploads", async () => {
    const payload = new TextEncoder().encode(
      "--my-boundary\r\nContent-Disposition: form-data; name=\"image\"; filename=\"chart.png\"\r\nContent-Type: image/png\r\n\r\nPNGDATA\r\n--my-boundary--\r\n",
    );
    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      expect(headers.get("content-type")).toBe("multipart/form-data; boundary=my-boundary");
      expect(headers.get("content-length")).toBe(String(payload.byteLength));
      expect(headers.get("transfer-encoding")).toBeNull();
      expect(init?.body).toBeInstanceOf(ReadableStream);
      expect((init as RequestInit & { duplex?: string })?.duplex).toBe("half");
      return new Response(JSON.stringify({ success: true, data: { id: "g1" } }), {
        status: 201,
        headers: { "content-type": "application/json" },
      });
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const req = new NextRequest("http://localhost:3000/api/backend/v1/mock/groups/g1/media", {
      method: "POST",
      headers: {
        "content-type": "multipart/form-data; boundary=my-boundary",
        "content-length": String(payload.byteLength),
        "transfer-encoding": "chunked",
        cookie: `${COOKIE.access}=valid-access`,
      },
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(payload);
          controller.close();
        },
      }),
      duplex: "half",
    } as ConstructorParameters<typeof NextRequest>[1]);

    const res = await POST(req, { params: Promise.resolve({ path: ["v1", "mock", "groups", "g1", "media"] }) });
    expect(res.status).toBe(201);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("proactively refreshes an expired JWT access cookie before streaming multipart upload", async () => {
    const expiredPayload = Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) - 60 })).toString("base64url");
    const expiredJwt = `eyJhbGciOiJIUzI1NiJ9.${expiredPayload}.sig`;

    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).endsWith("/auth/refresh")) {
        return new Response(
          JSON.stringify({ success: true, data: { accessToken: "refreshed-access", refreshToken: "refreshed-rt" } }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      const headers = new Headers(init?.headers);
      expect(headers.get("authorization")).toBe("Bearer refreshed-access");
      expect(headers.get("content-length")).toBe("5");
      return new Response(JSON.stringify({ success: true }), { status: 201 });
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const req = new NextRequest("http://localhost:3000/api/backend/v1/mock/groups/g1/media", {
      method: "POST",
      headers: {
        "content-type": "multipart/form-data; boundary=abc",
        "content-length": "5",
        cookie: `${COOKIE.access}=${expiredJwt}; ${COOKIE.refresh}=valid-rt`,
      },
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array([1, 2, 3, 4, 5]));
          controller.close();
        },
      }),
      duplex: "half",
    } as ConstructorParameters<typeof NextRequest>[1]);

    const res = await POST(req, { params: Promise.resolve({ path: ["v1", "mock", "groups", "g1", "media"] }) });
    expect(res.status).toBe(201);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(res.cookies.get(COOKIE.access)?.value).toBe("refreshed-access");
  });
});
