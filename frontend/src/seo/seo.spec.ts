import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import sitemap, { PUBLIC_SITEMAP_ROUTES } from "@/app/sitemap";
import robots from "@/app/robots";
import {
  BRAND_NAME,
  PRIVATE_ROBOTS,
  SITE_URL,
  buildFaqJsonLd,
  buildLocaleAlternates,
  buildOrganizationGraph,
  serializeJsonLd,
} from "./structured-data";

const FRONTEND_ROOT = path.resolve(__dirname, "../..");

function walkFiles(dir: string, exts = /\.(tsx?|css|mjs|json)$/): string[] {
  const out: string[] = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === ".next") continue;
      out.push(...walkFiles(full, exts));
    } else if (exts.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

describe("Technical SEO — sitemap, robots, metadata, JSON-LD, and offline fonts", () => {
  it("sitemap lists ONLY clean public EN & UZ routes with x-default alternates", () => {
    const entries = sitemap();
    expect(entries.length).toBe(PUBLIC_SITEMAP_ROUTES.length * 2);

    const urls = entries.map((e) => e.url);
    expect(urls).toContain(SITE_URL);
    expect(urls).toContain(`${SITE_URL}/en`);
    expect(urls).toContain(`${SITE_URL}/demo`);
    expect(urls).toContain(`${SITE_URL}/en/demo`);

    // Private / authenticated routes must never be listed in the sitemap
    const forbidden = [
      "/dashboard",
      "/mock",
      "/exam-builder",
      "/results",
      "/profile",
      "/teacher",
      "/admin",
      "/messages",
      "/login",
      "/register",
    ];
    for (const bad of forbidden) {
      expect(urls.some((u) => u.includes(bad)), `unexpected private url containing ${bad}`).toBe(false);
    }

    for (const entry of entries) {
      expect(entry.alternates?.languages).toHaveProperty("uz");
      expect(entry.alternates?.languages).toHaveProperty("en");
      expect(entry.alternates?.languages).toHaveProperty("x-default");
    }
  });

  it("robots.ts disallows authenticated, API, and exam-attempt routes and links to sitemap.xml", () => {
    const config = robots();
    expect(config.sitemap).toBe(`${SITE_URL}/sitemap.xml`);
    expect(config.host).toBe(SITE_URL);

    const rules = Array.isArray(config.rules) ? config.rules : [config.rules];
    const wildcard = rules.find((r) => r.userAgent === "*");
    expect(wildcard).toBeDefined();
    expect(wildcard?.allow).toBe("/");

    const disallow = Array.isArray(wildcard?.disallow) ? wildcard.disallow : [];
    for (const required of [
      "/api/",
      "/dashboard/",
      "/mock/",
      "/exam-builder/",
      "/results/",
      "/profile/",
      "/teacher/",
      "/admin/",
      "/messages/",
      "/en/mock/",
      "/en/exam-builder/",
    ]) {
      expect(disallow).toContain(required);
    }
  });

  it("uses concise BestWay brand (never BestWay Education) in metadata, JSON-LD, and alternates", () => {
    const graph = buildOrganizationGraph("en");
    const serialized = serializeJsonLd(graph);
    expect(serialized).toContain(`"name":"${BRAND_NAME}"`);
    expect(serialized.toLowerCase()).not.toContain("bestway education");

    const faq = buildFaqJsonLd([
      { question: "How does BestWay work?", answer: "Computer-based mock exams with <script> safe escaping." },
    ]);
    const serializedFaq = serializeJsonLd(faq);
    expect(serializedFaq).toContain('"@type":"FAQPage"');
    expect(serializedFaq).not.toContain("<script>");
    expect(serializedFaq).toContain("\\u003cscript>");

    const altEn = buildLocaleAlternates("/demo", "en");
    expect(altEn.canonical).toBe(`${SITE_URL}/en/demo`);
    expect(altEn.languages["x-default"]).toBe(`${SITE_URL}/demo`);
  });

  it("marks private/authenticated layouts with noindex/nofollow and uses %s | BestWay template", () => {
    expect(PRIVATE_ROBOTS).toMatchObject({ index: false, follow: false });

    const rootLayout = fs.readFileSync(path.join(FRONTEND_ROOT, "src/app/[locale]/layout.tsx"), "utf8");
    expect(rootLayout).toContain('template: "%s | BestWay"');
    expect(rootLayout).toContain('siteName: "BestWay"');
    expect(rootLayout.toLowerCase()).not.toContain("bestway education");

    for (const layoutRel of [
      "src/app/[locale]/(app)/layout.tsx",
      "src/app/[locale]/(auth)/layout.tsx",
      "src/app/[locale]/(fullscreen)/layout.tsx",
    ]) {
      const src = fs.readFileSync(path.join(FRONTEND_ROOT, layoutRel), "utf8");
      expect(src, `${layoutRel} must apply PRIVATE_ROBOTS`).toContain("PRIVATE_ROBOTS");
    }
  });

  it("enforces 100% offline/local fonts with zero Google Fonts CDN references in frontend/", () => {
    const fontFiles = [
      "src/app/fonts/inter-latin-wght-normal.woff2",
      "src/app/fonts/jetbrains-mono-latin-wght-normal.woff2",
      "src/app/fonts/bricolage-grotesque-latin-wght-normal.woff2",
      "src/app/fonts/manrope-latin-wght-normal.woff2",
    ];
    for (const rel of fontFiles) {
      const full = path.join(FRONTEND_ROOT, rel);
      expect(fs.existsSync(full), `missing local font ${rel}`).toBe(true);
      expect(fs.statSync(full).size).toBeGreaterThan(10_000);
    }

    const forbiddenPattern = /fonts\.googleapis\.com|fonts\.gstatic\.com|next\/font\/google/;
    const files = [
      ...walkFiles(path.join(FRONTEND_ROOT, "src")),
      ...walkFiles(path.join(FRONTEND_ROOT, "messages")),
    ].filter((f) => !f.endsWith("seo.spec.ts"));

    const offenders = files
      .filter((f) => forbiddenPattern.test(fs.readFileSync(f, "utf8")))
      .map((f) => path.relative(FRONTEND_ROOT, f));

    expect(offenders).toEqual([]);
  });
});
