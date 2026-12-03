// BESTWAY CBT 3.1 geometry audit & before/after evidence capture (local synthetic data only).
// Usage: OUT=docs/screenshots/cbt31/before NODE_PATH=... node scripts/browser-acceptance-51/cbt31-audit.js
const { chromium } = require("playwright");
const fs = require("fs");
const path = require("path");

const BASE = process.env.BASE || "http://localhost:3300";
const OUT = process.env.OUT || path.resolve("docs/screenshots/cbt31/before");
const PHONE = process.env.PHONE || "+998900000010";
const EXAM = process.env.EXAM || "ielts-academic-mock-01";
const EXEC = process.env.CHROMIUM_EXEC || "/opt/ms-playwright/chromium-1255/chrome-linux64/chrome";
const ASSERT_MODE = process.env.ASSERT === "1";

fs.mkdirSync(OUT, { recursive: true });

function intersects(a, b) {
  if (!a || !b) return false;
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

async function launchBrowser() {
  const opts = {
    args: [
      "--use-fake-ui-for-media-stream",
      "--use-fake-device-for-media-stream",
      "--autoplay-policy=no-user-gesture-required",
    ],
  };
  if (fs.existsSync(EXEC)) opts.executablePath = EXEC;
  return chromium.launch(opts);
}

async function loginSession(b, { width = 1366, height = 768, theme = "light", locale = "en" } = {}) {
  const ctx = await b.newContext({
    viewport: { width, height },
    colorScheme: theme,
    permissions: ["microphone"],
    deviceScaleFactor: 1,
  });
  await ctx.addInitScript((t) => {
    try { localStorage.setItem("theme", t); } catch {}
  }, theme);
  await ctx.addInitScript(() => {
    let fs = null;
    Element.prototype.requestFullscreen = function () {
      fs = this;
      document.dispatchEvent(new Event("fullscreenchange"));
      return Promise.resolve();
    };
    Object.defineProperty(Document.prototype, "fullscreenElement", {
      get() { return fs; },
      configurable: true,
    });
    Document.prototype.exitFullscreen = function () {
      fs = null;
      document.dispatchEvent(new Event("fullscreenchange"));
      return Promise.resolve();
    };
  });
  const p = await ctx.newPage();
  p.on("dialog", (d) => d.accept());
  const loginPath = locale === "uz" ? "/login" : `/${locale}/login`;
  await p.goto(`${BASE}${loginPath}`, { waitUntil: "networkidle" });
  await p.fill("#phone", PHONE);
  await p.fill("#password", "LocalDev-2026!");
  await p.locator('button[type="submit"]').click();
  await p.waitForURL((u) => !u.pathname.endsWith("/login"), { timeout: 30000 });
  return { ctx, p };
}

async function api(p, method, url, body) {
  return p.evaluate(
    async ([m, u, b]) => {
      const r = await fetch(`/api/backend${u}`, {
        method: m,
        headers: { "content-type": "application/json" },
        body: b ? JSON.stringify(b) : undefined,
      });
      let j = null;
      try { j = await r.json(); } catch {}
      return { status: r.status, body: j };
    },
    [method, url, body]
  );
}

async function dismissModals(p) {
  for (let i = 0; i < 4; i++) {
    let acted = false;
    for (const sel of [
      '[data-testid="exam-session-elsewhere"] button',
      '[data-testid="fullscreen-notice"] button',
    ]) {
      const el = p.locator(sel).last();
      if (await el.isVisible().catch(() => false)) {
        await el.click({ timeout: 3000 }).catch(() => {});
        acted = true;
        await p.waitForTimeout(500);
      }
    }
    if (!acted) break;
  }
}

async function closeOpenAttempts(p) {
  const mine = await api(p, "GET", "/mock/attempts/mine?limit=50");
  for (const a of (mine.body?.data ?? []).filter((x) => x.status === "in_progress")) {
    await api(p, "POST", `/mock/attempts/${a.id}/submit`, { confirm: true });
  }
}

async function advanceTo(p) {
  await p.locator('[data-runner-header] button:has-text("Next section")').click({ timeout: 10000 });
  await p.waitForTimeout(500);
  await p.locator('[role="dialog"] button:has-text("Yes, next section")').click({ timeout: 8000 });
  await p.waitForTimeout(1000);
  const go = p.locator("button", { hasText: /^Start .* now/ }).first();
  if (await go.isVisible().catch(() => false)) {
    await go.click();
    await p.waitForTimeout(800);
  }
  await dismissModals(p);
  await p.waitForTimeout(500);
}

async function measureShell(p) {
  return p.evaluate(() => {
    const rect = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return {
        top: Math.round(r.top),
        bottom: Math.round(r.bottom),
        left: Math.round(r.left),
        right: Math.round(r.right),
        width: Math.round(r.width),
        height: Math.round(r.height),
      };
    };
    const header = document.querySelector("[data-runner-header]");
    const timer = document.querySelector('[role="timer"]');
    const footer = document.querySelector("[data-runner-bottom]");
    const main = document.querySelector("main");
    const notice = document.querySelector('[data-testid="exam-integrity-notice"]');
    const palette = document.querySelector('[data-testid="part-palette"]');
    const paletteButtons = palette
      ? [...palette.querySelectorAll("button[data-qid]")].map((b) => {
          const br = b.getBoundingClientRect();
          const pr = palette.getBoundingClientRect();
          return {
            text: (b.textContent || "").trim(),
            rect: rect(b),
            clippedRight: br.right > pr.right + 1 || br.right > window.innerWidth + 1,
            clippedLeft: br.left < pr.left - 1 || br.left < -1,
            inViewport: br.left >= 0 && br.right <= window.innerWidth && br.top >= 0 && br.bottom <= window.innerHeight,
          };
        })
      : [];
    const partTabs = [...document.querySelectorAll('[data-runner-bottom] [role="tab"]')].map((t) =>
      (t.textContent || "").replace(/\s+/g, " ").trim()
    );
    return {
      viewport: { w: window.innerWidth, h: window.innerHeight },
      docOverflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      docOverflowY: document.documentElement.scrollHeight - window.innerHeight,
      mainOverflowY: main ? main.scrollHeight - main.clientHeight : null,
      mainOverflowX: main ? main.scrollWidth - main.clientWidth : null,
      header: rect(header),
      timer: rect(timer),
      footer: rect(footer),
      notice: rect(notice),
      paletteRect: rect(palette),
      paletteScrollOverflowX: palette ? palette.scrollWidth - palette.clientWidth : null,
      partTabs,
      paletteButtons,
    };
  });
}

(async () => {
  const b = await launchBrowser();
  const report = {};
  const failures = [];
  const check = (name, cond, detail) => {
    if (!cond) failures.push({ name, detail });
  };

  try {
    const { ctx, p } = await loginSession(b, { width: 1366, height: 768, theme: "light", locale: "en" });
    await closeOpenAttempts(p);

    const startRes = await api(p, "POST", `/mock/exams/${EXAM}/start`, {
      mode: "timed",
      flow: "full_test",
    });
    const attemptId = startRes.body?.data?.attemptId;
    if (!attemptId) throw new Error("Failed to start full_test attempt: " + JSON.stringify(startRes));

    // 1. LISTENING (1366x768)
    await p.goto(`${BASE}/en/mock/attempt/${attemptId}`, { waitUntil: "networkidle" });
    await p.locator("[data-runner-header]").waitFor({ timeout: 20000 });
    await p.waitForTimeout(500);
    await dismissModals(p);
    await p.waitForTimeout(500);

    const listeningMetrics = await measureShell(p);
    const listeningExtra = await p.evaluate(() => {
      const audio = document.querySelector('[data-testid="listening-sticky-audio"]');
      const instr = document.querySelector('[data-testid="group-instructions"]');
      const ar = audio ? audio.getBoundingClientRect() : null;
      const ir = instr ? instr.getBoundingClientRect() : null;
      return {
        audioRect: ar ? { top: Math.round(ar.top), bottom: Math.round(ar.bottom), height: Math.round(ar.height) } : null,
        instrRect: ir ? { top: Math.round(ir.top), bottom: Math.round(ir.bottom) } : null,
        instrClippedByAudio: ar && ir ? ir.top < ar.bottom - 1 : false,
      };
    });
    report.listening1366 = {
      partTabs: listeningMetrics.partTabs,
      docOverflowX: listeningMetrics.docOverflowX,
      mainOverflowY: listeningMetrics.mainOverflowY,
      header: listeningMetrics.header,
      footer: listeningMetrics.footer,
      paletteScrollOverflowX: listeningMetrics.paletteScrollOverflowX,
      ...listeningExtra,
    };
    await p.screenshot({ path: path.join(OUT, "listening-1366-light.png") });

    // 2. READING (1366x768) — Advance from Listening to Reading, switch to Passage 3!
    await advanceTo(p, attemptId, "listening");
    const p3Tab = p.locator('[data-runner-bottom] [role="tab"]').nth(2);
    await p3Tab.waitFor({ timeout: 10000 });
    await p3Tab.click();
    await p.waitForTimeout(600);

    const readingMetrics = await measureShell(p);
    const readingPanels = await p.evaluate(() => {
      const passage = document.querySelector('[role="region"][aria-label*="Passage"], [role="region"][aria-label*="passage"]');
      const questions = document.querySelector('[data-testid="reading-task-groups"]');
      const rect = (el) => {
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { top: Math.round(r.top), bottom: Math.round(r.bottom), height: Math.round(r.height), scrollHeight: el.scrollHeight, clientHeight: el.clientHeight };
      };
      return {
        passage: rect(passage),
        questions: rect(questions),
        passageFontWeight: passage ? getComputedStyle(passage).fontWeight : null,
      };
    });
    const q39 = readingMetrics.paletteButtons.find((x) => x.text === "39") || null;
    const q40 = readingMetrics.paletteButtons.find((x) => x.text === "40") || null;
    report.reading1366 = {
      viewport: readingMetrics.viewport,
      docOverflowX: readingMetrics.docOverflowX,
      docOverflowY: readingMetrics.docOverflowY,
      mainOverflowY: readingMetrics.mainOverflowY,
      header: readingMetrics.header,
      timer: readingMetrics.timer,
      footer: readingMetrics.footer,
      partTabs: readingMetrics.partTabs,
      paletteRect: readingMetrics.paletteRect,
      paletteScrollOverflowX: readingMetrics.paletteScrollOverflowX,
      paletteCount: readingMetrics.paletteButtons.length,
      q39,
      q40,
      panels: readingPanels,
    };
    await p.screenshot({ path: path.join(OUT, "reading-p3-1366-light.png") });

    // Trigger fullscreen exit warning on Reading Passage 3
    await p.evaluate(() => document.exitFullscreen());
    await p.waitForTimeout(600);
    const fsMetrics = await measureShell(p);
    report.fullscreenWarning1366 = {
      notice: fsMetrics.notice,
      header: fsMetrics.header,
      timer: fsMetrics.timer,
      footer: fsMetrics.footer,
      overlapsHeader: intersects(fsMetrics.notice, fsMetrics.header),
      overlapsTimer: intersects(fsMetrics.notice, fsMetrics.timer),
      overlapsFooter: intersects(fsMetrics.notice, fsMetrics.footer),
    };
    await p.screenshot({ path: path.join(OUT, "fullscreen-warning-1366-light.png") });

    // Return to fullscreen
    const retBtn = p.locator('[data-testid="exam-integrity-notice"] button').first();
    if (await retBtn.isVisible().catch(() => false)) {
      await retBtn.click();
      await p.waitForTimeout(400);
    }

    // 3. WRITING (1366x768) — Task 1 (chart image) & Task 2
    await advanceTo(p, attemptId, "reading");
    const writingT1Metrics = await measureShell(p);
    const writingT1Details = await p.evaluate(() => {
      const img = document.querySelector('[data-testid="exam-group-image"]');
      const panel = document.querySelector('[data-testid="writing-task-panel"]');
      const stats = document.querySelector('[data-testid="writing-stats"]');
      const imgRect = img ? img.getBoundingClientRect() : null;
      const panelRect = panel ? panel.getBoundingClientRect() : null;
      const statsRect = stats ? stats.getBoundingClientRect() : null;
      return {
        imgPresent: Boolean(img),
        imgLoaded: img ? img.complete && img.naturalWidth > 0 : false,
        imgNatural: img ? { w: img.naturalWidth, h: img.naturalHeight } : null,
        imgRendered: imgRect ? { w: Math.round(imgRect.width), h: Math.round(imgRect.height), top: Math.round(imgRect.top), bottom: Math.round(imgRect.bottom) } : null,
        imgObjectFit: img ? getComputedStyle(img).objectFit : null,
        panelRect: panelRect ? { top: Math.round(panelRect.top), bottom: Math.round(panelRect.bottom), scrollHeight: panel.scrollHeight, clientHeight: panel.clientHeight } : null,
        statsRect: statsRect ? { top: Math.round(statsRect.top), bottom: Math.round(statsRect.bottom), inViewport: statsRect.bottom <= window.innerHeight } : null,
        taskPanelTextPreview: panel ? panel.innerText.slice(0, 600) : "",
      };
    });
    report.writingTask1_1366 = {
      partTabs: writingT1Metrics.partTabs,
      docOverflowX: writingT1Metrics.docOverflowX,
      mainOverflowY: writingT1Metrics.mainOverflowY,
      header: writingT1Metrics.header,
      footer: writingT1Metrics.footer,
      ...writingT1Details,
    };
    await p.screenshot({ path: path.join(OUT, "writing-task1-1366-light.png") });

    // Switch to Task 2
    const w2Tab = p.locator('[data-runner-bottom] [role="tab"]').nth(1);
    await w2Tab.click();
    await p.waitForTimeout(600);
    const writingT2Metrics = await measureShell(p);
    report.writingTask2_1366 = {
      partTabs: writingT2Metrics.partTabs,
      footer: writingT2Metrics.footer,
      mainOverflowY: writingT2Metrics.mainOverflowY,
    };
    await p.screenshot({ path: path.join(OUT, "writing-task2-1366-light.png") });

    // 4. SPEAKING (1366x768) — Part 2 cue card
    await advanceTo(p, attemptId, "writing");
    const startTest = p.locator('button:has-text("Start the test")');
    if (await startTest.isVisible().catch(() => false)) {
      await startTest.click();
      await p.waitForTimeout(6500);
      await p.locator('[role="dialog"] button:has-text("I can hear it")').click({ timeout: 5000 }).catch(() => {});
      await p.waitForTimeout(700);
    }
    const sp2Tab = p.locator('[data-runner-bottom] [role="tab"]').nth(1);
    if (await sp2Tab.isVisible().catch(() => false)) {
      await sp2Tab.click();
      await p.waitForTimeout(600);
    }
    const speakingMetrics = await measureShell(p);
    report.speaking1366 = {
      partTabs: speakingMetrics.partTabs,
      docOverflowX: speakingMetrics.docOverflowX,
      mainOverflowY: speakingMetrics.mainOverflowY,
      header: speakingMetrics.header,
      footer: speakingMetrics.footer,
    };
    await p.screenshot({ path: path.join(OUT, "speaking-1366-light.png") });

    await api(p, "POST", `/mock/attempts/${attemptId}/submit`, { confirm: true });
    await ctx.close();

    // 5. MOBILE READING (390x844)
    const mob = await loginSession(b, { width: 390, height: 844, theme: "light", locale: "en" });
    const mobStart = await api(mob.p, "POST", `/mock/exams/${EXAM}/start`, {
      mode: "timed",
      flow: "full_test",
    });
    const mobAttemptId = mobStart.body?.data?.attemptId;
    await mob.p.goto(`${BASE}/en/mock/attempt/${mobAttemptId}`, { waitUntil: "networkidle" });
    await mob.p.locator("[data-runner-header]").waitFor({ timeout: 20000 });
    await mob.p.waitForTimeout(500);
    await dismissModals(mob.p);
    // Advance from Listening to Reading using the bottom Next section button (or header on wider screens)
    const mobNextBtn = mob.p.locator('[data-runner-bottom] button:has-text("Next section")').first();
    // On mobile Listening, click Part 4 tab first so onLastPart reveals Next section, or call API /section/advance
    await mob.p.locator('[data-runner-bottom] [role="tab"]').last().click();
    await mob.p.waitForTimeout(400);
    await mobNextBtn.click({ timeout: 8000 });
    await mob.p.waitForTimeout(500);
    await mob.p.locator('[role="dialog"] button:has-text("Yes, next section")').click({ timeout: 8000 });
    await mob.p.waitForTimeout(1000);
    const mobGo = mob.p.locator("button", { hasText: /^Start .* now/ }).first();
    if (await mobGo.isVisible().catch(() => false)) {
      await mobGo.click();
      await mob.p.waitForTimeout(700);
    }
    await dismissModals(mob.p);
    await mob.p.waitForTimeout(500);
    const mobMetrics = await measureShell(mob.p);
    report.mobileReading390 = {
      viewport: mobMetrics.viewport,
      docOverflowX: mobMetrics.docOverflowX,
      header: mobMetrics.header,
      footer: mobMetrics.footer,
      partTabs: mobMetrics.partTabs,
    };
    await mob.p.screenshot({ path: path.join(OUT, "mobile-reading-390-light.png") });
    await api(mob.p, "POST", `/mock/attempts/${mobAttemptId}/submit`, { confirm: true });
    await mob.ctx.close();

    check("reading_no_doc_overflow_x", readingMetrics.docOverflowX <= 1, readingMetrics.docOverflowX);
    check("reading_header_visible", Boolean(readingMetrics.header && readingMetrics.header.top >= 0 && readingMetrics.header.bottom <= 768), readingMetrics.header);
    check("reading_footer_visible", Boolean(readingMetrics.footer && readingMetrics.footer.top >= 0 && readingMetrics.footer.bottom <= 768), readingMetrics.footer);
    check("reading_q39_visible", Boolean(q39 && !q39.clippedRight && q39.inViewport), q39);
    check("reading_q40_visible", Boolean(q40 && !q40.clippedRight && q40.inViewport), q40);
    check("fs_warning_no_header_overlap", !report.fullscreenWarning1366.overlapsHeader && !report.fullscreenWarning1366.overlapsTimer, report.fullscreenWarning1366);
    check("writing_labels_task1_task2", writingT1Metrics.partTabs.some((t) => /Task 1/i.test(t)) && writingT1Metrics.partTabs.some((t) => /Task 2/i.test(t)), writingT1Metrics.partTabs);
    check("writing_image_loaded", writingT1Details.imgLoaded && writingT1Details.imgObjectFit === "contain", writingT1Details);

    console.log(JSON.stringify(report, null, 2));
    if (ASSERT_MODE && failures.length > 0) {
      console.error("ASSERTION FAILURES:", JSON.stringify(failures, null, 2));
      process.exit(1);
    }
  } finally {
    await b.close();
  }
})();
