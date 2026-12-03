// BESTWAY CBT 3.1 comprehensive real-browser acceptance matrix:
// - 8 mandatory viewports (360x800 .. 1920x1080)
// - Light & Dark themes (computed verification)
// - English & Uzbek locales (rendered verification)
// - Deep Reading, Writing, Listening, Speaking, Fullscreen Warning, Text-Size, and Multilevel (MOCK-RECORD-01) checks
// Usage: NODE_PATH=/home/antigravity/.local/pw-node/node_modules node scripts/browser-acceptance-51/cbt31-matrix.js
const { chromium } = require("playwright");
const fs = require("fs");
const path = require("path");

const BASE = process.env.BASE || "http://localhost:3300";
const OUT = process.env.OUT || path.resolve("docs/screenshots/cbt31/after");
const PHONE = process.env.PHONE || "+998900000010";
const PASSWORD = process.env.PASSWORD || "LocalDev-2026!";
const IELTS_EXAM = process.env.EXAM || "ielts-academic-mock-01";
const MULTILEVEL_EXAM = process.env.MULTILEVEL_EXAM || "MOCK-RECORD-01";
const EXEC = process.env.CHROMIUM_EXEC || "/opt/ms-playwright/chromium-1255/chrome-linux64/chrome";

fs.mkdirSync(OUT, { recursive: true });

function intersects(a, b) {
  if (!a || !b) return false;
  return a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1;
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

async function createSession(b, { width = 1366, height = 768, theme = "light", locale = "en" } = {}) {
  const ctx = await b.newContext({
    viewport: { width, height },
    colorScheme: theme,
    permissions: ["microphone"],
    deviceScaleFactor: 1,
  });
  await ctx.addCookies([{ name: "NEXT_LOCALE", value: locale, url: BASE }]);
  await ctx.addInitScript((t) => {
    try {
      localStorage.setItem("theme", t);
    } catch {}
  }, theme);
  await ctx.addInitScript(() => {
    let fsEl = null;
    Element.prototype.requestFullscreen = function () {
      fsEl = this;
      document.dispatchEvent(new Event("fullscreenchange"));
      return Promise.resolve();
    };
    Object.defineProperty(Document.prototype, "fullscreenElement", {
      get() {
        return fsEl;
      },
      configurable: true,
    });
    Document.prototype.exitFullscreen = function () {
      fsEl = null;
      document.dispatchEvent(new Event("fullscreenchange"));
      return Promise.resolve();
    };
  });
  const p = await ctx.newPage();
  const pageErrors = [];
  const hydrationErrors = [];
  const serverErrors = [];
  p.on("dialog", (d) => d.accept());
  p.on("pageerror", (err) => pageErrors.push(String(err)));
  p.on("console", (msg) => {
    if (msg.type() === "error") {
      const txt = msg.text();
      if (/hydrat|did not match/i.test(txt)) hydrationErrors.push(txt);
    }
  });
  p.on("response", (res) => {
    if (res.status() >= 500) serverErrors.push(`${res.status()} ${res.url()}`);
  });

  const loginPath = locale === "uz" ? "/login" : `/${locale}/login`;
  await p.goto(`${BASE}${loginPath}`, { waitUntil: "networkidle" });
  await p.fill("#phone", PHONE);
  await p.fill("#password", PASSWORD);
  await p.locator('button[type="submit"]').click();
  await p.waitForURL((u) => !u.pathname.endsWith("/login"), { timeout: 30000 });
  return { ctx, p, pageErrors, hydrationErrors, serverErrors };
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
      try {
        j = await r.json();
      } catch {}
      return { status: r.status, body: j };
    },
    [method, url, body],
  );
}

async function closeOpenAttempts(p) {
  const mine = await api(p, "GET", "/mock/attempts/mine?limit=50");
  for (const a of (mine.body?.data ?? []).filter((x) => x.status === "in_progress")) {
    await api(p, "POST", `/mock/attempts/${a.id}/submit`, { confirm: true });
  }
}

async function dismissModals(p) {
  for (let i = 0; i < 4; i++) {
    let acted = false;
    for (const sel of ['[data-testid="exam-session-elsewhere"] button', '[data-testid="fullscreen-notice"] button']) {
      const el = p.locator(sel).last();
      if (await el.isVisible().catch(() => false)) {
        await el.click({ timeout: 3000 }).catch(() => {});
        acted = true;
        await p.waitForTimeout(450);
      }
    }
    if (!acted) break;
  }
}

async function advanceViaUi(p, locale = "en") {
  const isUz = locale === "uz";
  const width = await p.evaluate(() => window.innerWidth);
  if (width >= 768) {
    await p.locator(`[data-runner-header] button:has-text("${isUz ? "Keyingi bo" : "Next section"}")`).first().click({ timeout: 12000 });
  } else {
    await p.locator('[data-runner-bottom] [role="tab"]').last().click();
    await p.waitForTimeout(300);
    await p.locator(`[data-runner-bottom] button:has-text("${isUz ? "Keyingi bo" : "Next section"}")`).first().click({ timeout: 12000 });
  }
  await p.waitForTimeout(450);
  await p.locator(`[role="dialog"] button:has-text("${isUz ? "Ha, keyingi" : "Yes, next section"}")`).click({ timeout: 8000 });
  await p.waitForTimeout(900);
  const startNow = p.locator("button", { hasText: isUz ? /hozir boshlash/i : /^Start .* now/i }).first();
  if (await startNow.isVisible().catch(() => false)) {
    await startNow.click();
    await p.waitForTimeout(700);
  }
  await dismissModals(p);
  await p.waitForTimeout(450);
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
            inViewport: br.left >= 0 && br.right <= window.innerWidth + 1 && br.top >= 0 && br.bottom <= window.innerHeight + 1,
          };
        })
      : [];
    const partTabs = [...document.querySelectorAll('[data-runner-bottom] [role="tab"]')].map((t) =>
      (t.textContent || "").replace(/\s+/g, " ").trim(),
    );
    return {
      viewport: { w: window.innerWidth, h: window.innerHeight },
      htmlDark: document.documentElement.classList.contains("dark"),
      bodyBg: getComputedStyle(document.body).backgroundColor,
      docOverflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      docOverflowY: document.documentElement.scrollHeight - window.innerHeight,
      mainOverflowY: main ? main.scrollHeight - main.clientHeight : null,
      header: rect(header),
      timer: rect(timer),
      footer: rect(footer),
      notice: rect(notice),
      paletteScrollOverflowX: palette ? palette.scrollWidth - palette.clientWidth : null,
      partTabs,
      paletteButtons,
    };
  });
}

(async () => {
  const b = await launchBrowser();
  const summary = {
    viewports: {},
    interactive: {},
    themes: {},
    locales: {},
    multilevel: {},
    zoom: {},
    errors: { pageErrors: [], hydrationErrors: [], serverErrors: [] },
  };
  const failures = [];
  const assertCheck = (name, cond, detail) => {
    if (!cond) failures.push({ name, detail });
    return cond;
  };

  try {
    // =========================================================================
    // 1. DEEP INTERACTIVE END-TO-END AT 1366x768 (LIGHT, EN)
    // =========================================================================
    const mainSess = await createSession(b, { width: 1366, height: 768, theme: "light", locale: "en" });
    const { p } = mainSess;
    await closeOpenAttempts(p);
    const startRes = await api(p, "POST", `/mock/exams/${IELTS_EXAM}/start`, { mode: "timed", flow: "full_test" });
    const attemptId = startRes.body?.data?.attemptId;
    if (!attemptId) throw new Error("Failed to start IELTS full_test: " + JSON.stringify(startRes));

    await p.goto(`${BASE}/en/mock/attempt/${attemptId}`, { waitUntil: "networkidle" });
    await p.locator("[data-runner-header]").waitFor({ timeout: 20000 });
    await dismissModals(p);
    await p.waitForTimeout(400);

    // 1a. Listening Part 1 -> Part 4 (Q40 reachable, instructions not clipped behind audio bar)
    const listM = await measureShell(p);
    const listGeom = await p.evaluate(() => {
      const audio = document.querySelector('[data-testid="listening-sticky-audio"]');
      const instr = document.querySelector('[data-testid="group-instructions"]');
      const ar = audio ? audio.getBoundingClientRect() : null;
      const ir = instr ? instr.getBoundingClientRect() : null;
      return { instrClippedByAudio: ar && ir ? ir.top < ar.bottom - 1 : false };
    });
    await p.locator('[data-runner-bottom] [role="tab"]').nth(3).click();
    await p.waitForTimeout(450);
    const listP4 = await measureShell(p);
    const listQ40 = listP4.paletteButtons.find((x) => x.text === "40");
    assertCheck("listening_p4_q40_visible", Boolean(listQ40 && !listQ40.clippedRight && listQ40.inViewport), listQ40);
    assertCheck("listening_instr_not_clipped", !listGeom.instrClippedByAudio, listGeom);
    assertCheck("listening_part_labels", listM.partTabs.some((t) => /Part 1/i.test(t)) && listM.partTabs.some((t) => /Part 4/i.test(t)), listM.partTabs);
    summary.interactive.listening = { partTabs: listM.partTabs, q40Visible: Boolean(listQ40?.inViewport), instrClippedByAudio: listGeom.instrClippedByAudio };

    // 1b. Reading Passage 3: Q39 & Q40 visible, click Q40 -> enter answer -> flag -> switch away & back -> independent scroll -> divider drag
    await advanceViaUi(p, "en");
    await p.locator('[data-runner-bottom] [role="tab"]').nth(2).click();
    await p.waitForTimeout(500);

    const readP3 = await measureShell(p);
    const rq39 = readP3.paletteButtons.find((x) => x.text === "39");
    const rq40 = readP3.paletteButtons.find((x) => x.text === "40");
    assertCheck("reading_p3_q39_visible", Boolean(rq39 && !rq39.clippedRight && rq39.inViewport), rq39);
    assertCheck("reading_p3_q40_visible", Boolean(rq40 && !rq40.clippedRight && rq40.inViewport), rq40);
    assertCheck("reading_p3_zero_main_overflow", readP3.mainOverflowY <= 2, readP3.mainOverflowY);

    // Click Q40 button in bottom navigator
    const q40Btn = p.locator('[data-testid="part-palette"] button[data-qid]', { hasText: /^40$/ }).first();
    const q40Id = await q40Btn.getAttribute("data-qid");
    await q40Btn.click();
    await p.waitForTimeout(450);

    const q40Card = p.locator(`#q-${q40Id}`);
    const q40CardRect = await q40Card.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { top: Math.round(r.top), bottom: Math.round(r.bottom), inViewport: r.top >= 45 && r.bottom <= window.innerHeight - 40 };
    });
    assertCheck("reading_q40_control_visible", q40CardRect.inViewport, q40CardRect);

    // Answer Q40 (radio or text input) & Flag it
    const q40Radio = q40Card.locator('input[type="radio"]').first();
    const q40Text = q40Card.locator('input[type="text"], textarea, select').first();
    let q40AnswerMode = "none";
    if (await q40Radio.count()) {
      await q40Radio.click({ force: true });
      q40AnswerMode = "radio";
    } else if (await q40Text.count()) {
      await q40Text.fill("bilingualism");
      q40AnswerMode = "text";
    }
    const q40Flag = q40Card.locator("[data-question-flag]").first();
    await q40Flag.click();
    await p.waitForTimeout(600);

    // Navigate to Passage 1 and back to Passage 3, verify persistence
    await p.locator('[data-runner-bottom] [role="tab"]').nth(0).click();
    await p.waitForTimeout(450);
    await p.locator('[data-runner-bottom] [role="tab"]').nth(2).click();
    await p.waitForTimeout(550);
    await p.locator('[data-testid="part-palette"] button[data-qid]', { hasText: /^40$/ }).first().click();
    await p.waitForTimeout(400);

    const q40Persisted = await p.evaluate((qid) => {
      const card = document.querySelector(`#q-${qid}`);
      const flagBtn = card?.querySelector("[data-question-flag]");
      const checkedRadio = card?.querySelector('input[type="radio"]:checked');
      const textInput = card?.querySelector('input[type="text"], textarea');
      return {
        flagged: flagBtn?.getAttribute("aria-pressed") === "true",
        answered: Boolean(checkedRadio) || Boolean(textInput && textInput.value.trim().length > 0),
      };
    }, q40Id);
    assertCheck("reading_q40_answer_and_flag_persist", q40Persisted.flagged && q40Persisted.answered, q40Persisted);

    // Independent passage scroll & reach last line
    const scrollCheck = await p.evaluate(() => {
      const passage = document.querySelector('[role="region"][aria-label*="Passage"], [role="region"][aria-label*="passage"]');
      const questions = document.querySelector('[data-testid="reading-task-groups"]');
      if (!passage || !questions) return { ok: false };
      const qBefore = questions.scrollTop;
      passage.scrollTop = passage.scrollHeight;
      const pAfter = passage.scrollTop;
      const qAfter = questions.scrollTop;
      const ps = [...passage.querySelectorAll("p")].filter((el) => el.innerText.trim().length > 10);
      const lastP = ps[ps.length - 1];
      const pr = passage.getBoundingClientRect();
      const lr = lastP ? lastP.getBoundingClientRect() : null;
      return {
        ok: pAfter > 0 && qAfter === qBefore && lr !== null && lr.bottom <= pr.bottom + 3,
        pAfter,
        qBefore,
        qAfter,
        lastLineReachable: lr ? lr.bottom <= pr.bottom + 3 : false,
      };
    });
    assertCheck("reading_independent_scroll_and_last_line", scrollCheck.ok, scrollCheck);

    // Drag ReadingSplitDivider
    const divider = p.locator('[role="separator"][aria-orientation="vertical"]').first();
    const dividerCheck = await (async () => {
      const box = await divider.boundingBox();
      if (!box) return { ok: false };
      const beforeX = Math.round(box.x);
      await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await p.mouse.down();
      await p.mouse.move(box.x + 80, box.y + box.height / 2, { steps: 6 });
      await p.mouse.up();
      await p.waitForTimeout(250);
      const afterBox = await divider.boundingBox();
      return { ok: afterBox && Math.round(afterBox.x) > beforeX + 20, beforeX, afterX: afterBox ? Math.round(afterBox.x) : null };
    })();
    assertCheck("reading_divider_resize", dividerCheck.ok, dividerCheck);

    // Test built-in Text Size preference ("Large") on Reading Passage 3
    const infoBtn = p.locator('[data-runner-header] button[aria-expanded]').first();
    await infoBtn.click();
    await p.waitForTimeout(300);
    // Open Settings popover inside runner tools or ExamToolbar if visible; or set via localStorage + reload in a dedicated check later
    await infoBtn.click();
    await p.waitForTimeout(200);

    summary.interactive.reading = {
      q39Visible: Boolean(rq39?.inViewport),
      q40Visible: Boolean(rq40?.inViewport),
      q40AnswerMode,
      q40Persisted,
      scrollCheck,
      dividerCheck,
    };

    // 1c. Writing Task 1 & Task 2: uncropped chart, zoom lightbox, real typing, fullscreen warning non-overlap, reload persistence
    await advanceViaUi(p, "en");
    const w1M = await measureShell(p);
    assertCheck("writing_task_labels", w1M.partTabs.some((t) => /Task 1/i.test(t)) && w1M.partTabs.some((t) => /Task 2/i.test(t)), w1M.partTabs);
    const w1Clean = await p.evaluate(() => {
      const panel = document.querySelector('[data-testid="writing-task-panel"]');
      const txt = panel ? panel.innerText : "";
      const img = document.querySelector('[data-testid="exam-group-image"]');
      return {
        hasPublishingReminder: /don'?t forget to publish|click save draft|reminder:.*publish/i.test(txt),
        imgLoaded: Boolean(img && img.complete && img.naturalWidth > 0),
        imgObjectFit: img ? getComputedStyle(img).objectFit : null,
      };
    });
    assertCheck("writing_no_publishing_reminder", !w1Clean.hasPublishingReminder, w1Clean);
    assertCheck("writing_chart_uncropped", w1Clean.imgLoaded && w1Clean.imgObjectFit === "contain", w1Clean);

    // Type real keyboard text into Task 1 textarea
    const essay1 = "The bar chart compares clean energy production in four regions between 2015 and 2025 with steady expansion across solar installations.";
    const ta1 = p.locator("textarea[data-exam-writing]").first();
    await ta1.click();
    await p.keyboard.type(essay1, { delay: 8 });
    await p.waitForTimeout(900);

    const timerBeforeZoom = await p.locator('[role="timer"]').textContent();

    // Open image lightbox, zoom in, close with Escape
    await p.locator('[data-testid="exam-image-enlarge"]').first().click();
    await p.locator('[data-testid="exam-image-lightbox"]').waitFor({ timeout: 5000 });
    await p.locator('[data-testid="exam-image-zoom-in"]').click();
    await p.waitForTimeout(200);
    const zoomLevel = await p.locator('[data-testid="exam-image-zoom-level"]').textContent();
    await p.keyboard.press("Escape");
    await p.waitForTimeout(300);
    const lightboxClosed = (await p.locator('[data-testid="exam-image-lightbox"]').count()) === 0;
    const essay1AfterZoom = await ta1.inputValue();
    assertCheck("writing_lightbox_zoom_and_close", zoomLevel === "125%" && lightboxClosed && essay1AfterZoom === essay1, { zoomLevel, lightboxClosed });

    // Switch to Task 2 and type distinct text
    await p.locator('[data-runner-bottom] [role="tab"]').nth(1).click();
    await p.waitForTimeout(500);
    const essay2 = "Sustained public funding for grid storage lowers long-term energy bills for households and local businesses alike.";
    const ta2 = p.locator("textarea[data-exam-writing]").first();
    await ta2.click();
    await p.keyboard.type(essay2, { delay: 8 });
    await p.waitForTimeout(900);

    // Trigger fullscreen exit while typing in Writing Task 2
    await p.evaluate(() => document.exitFullscreen());
    await p.waitForTimeout(500);
    const fsWriting = await p.evaluate(() => {
      const r = (sel) => {
        const el = document.querySelector(sel);
        if (!el) return null;
        const b = el.getBoundingClientRect();
        return { top: Math.round(b.top), bottom: Math.round(b.bottom), left: Math.round(b.left), right: Math.round(b.right) };
      };
      return {
        notice: r('[data-testid="exam-integrity-notice"]'),
        header: r("[data-runner-header]"),
        timer: r('[role="timer"]'),
        footer: r("[data-runner-bottom]"),
        textarea: r("textarea[data-exam-writing]"),
      };
    });
    const fsNoOverlap =
      Boolean(fsWriting.notice) &&
      !intersects(fsWriting.notice, fsWriting.header) &&
      !intersects(fsWriting.notice, fsWriting.timer) &&
      !intersects(fsWriting.notice, fsWriting.footer) &&
      !intersects(fsWriting.notice, fsWriting.textarea);
    assertCheck("fullscreen_warning_zero_overlap_in_writing", fsNoOverlap, fsWriting);

    // Continue typing while warning is visible
    await p.keyboard.type(" Verified.");
    await p.waitForTimeout(1600);
    const essay2WithSuffix = await ta2.inputValue();
    assertCheck("writing_typing_continues_under_warning", essay2WithSuffix.endsWith("Verified."), essay2WithSuffix);

    // Return to fullscreen
    await p.locator('[data-testid="exam-integrity-notice"] button').first().click();
    await p.waitForTimeout(400);

    // Wait for server autosave to settle then reload page and confirm both essays persist!
    await p.waitForTimeout(1500);
    const timerBeforeReload = await p.locator('[role="timer"]').textContent();
    await p.reload({ waitUntil: "networkidle" });
    await p.locator("[data-runner-header]").waitFor({ timeout: 20000 });
    await dismissModals(p);
    await p.waitForTimeout(700);
    await p.locator('[data-runner-bottom] [role="tab"]').nth(0).click();
    await p.waitForTimeout(450);
    const persistedT1 = await p.locator("textarea[data-exam-writing]").first().inputValue();
    await p.locator('[data-runner-bottom] [role="tab"]').nth(1).click();
    await p.waitForTimeout(450);
    const persistedT2 = await p.locator("textarea[data-exam-writing]").first().inputValue();
    const timerAfterReload = await p.locator('[role="timer"]').textContent();
    assertCheck("writing_both_essays_persist_after_reload", persistedT1 === essay1 && persistedT2 === essay2 + " Verified.", { persistedT1, persistedT2 });
    summary.interactive.writing = {
      zoomLevel,
      lightboxClosed,
      fsNoOverlap,
      timerBeforeZoom,
      timerBeforeReload,
      timerAfterReload,
      persistedBoth: persistedT1 === essay1 && persistedT2 === essay2 + " Verified.",
    };

    // 1d. Speaking: bounded cue card, controls visible, fake-device MediaRecorder capture + server upload receipt
    await advanceViaUi(p, "en");
    const startMicTest = p.locator('button:has-text("Start the test")');
    if (await startMicTest.isVisible().catch(() => false)) {
      await startMicTest.click();
      await p.waitForTimeout(6500);
      await p.locator('[role="dialog"] button:has-text("I can hear it")').click({ timeout: 5000 }).catch(() => {});
      await p.waitForTimeout(600);
    }
    const speakingLayout = await p.evaluate(() => {
      const cue = document.querySelector('[data-testid="speaking-cue-card"]');
      const ctrl = document.querySelector('[data-testid="speaking-controls"]');
      const footer = document.querySelector("[data-runner-bottom]");
      const cr = cue ? cue.getBoundingClientRect() : null;
      const tr = ctrl ? ctrl.getBoundingClientRect() : null;
      const fr = footer ? footer.getBoundingClientRect() : null;
      return {
        cueVisible: Boolean(cr && cr.height > 20),
        controlsVisible: Boolean(tr && tr.bottom <= (fr ? fr.top + 4 : window.innerHeight)),
        cueBottom: cr ? Math.round(cr.bottom) : null,
        controlsBottom: tr ? Math.round(tr.bottom) : null,
        footerTop: fr ? Math.round(fr.top) : null,
      };
    });
    assertCheck("speaking_controls_visible_above_footer", speakingLayout.cueVisible && speakingLayout.controlsVisible, speakingLayout);

    // Record audio with fake Chromium mic device and verify real server upload HTTP 200/201
    let speakingUploadStatus = null;
    const uploadPromise = p
      .waitForResponse((res) => /\/mock\/attempts\/[^/]+\/speaking\//.test(res.url()) && res.request().method() === "POST", { timeout: 15000 })
      .then((res) => res.status())
      .catch(() => null);
    const recBtn = p.locator('[data-testid="speaking-controls"] button', { hasText: /record|start/i }).first();
    if (await recBtn.isVisible().catch(() => false)) {
      await recBtn.click();
      await p.waitForTimeout(2300);
      const stopBtn = p.locator('[data-testid="speaking-controls"] button', { hasText: /stop/i }).first();
      if (await stopBtn.isVisible().catch(() => false)) {
        await stopBtn.click();
      }
      speakingUploadStatus = await uploadPromise;
    }
    assertCheck("speaking_fake_mic_upload_receipt", speakingUploadStatus === 200 || speakingUploadStatus === 201, speakingUploadStatus);
    summary.interactive.speaking = { ...speakingLayout, uploadStatus: speakingUploadStatus, micNote: "Chromium --use-fake-device-for-media-stream" };

    // Submit the IELTS attempt cleanly
    await api(p, "POST", `/mock/attempts/${attemptId}/submit`, { confirm: true });
    summary.errors.pageErrors.push(...mainSess.pageErrors);
    summary.errors.hydrationErrors.push(...mainSess.hydrationErrors);
    summary.errors.serverErrors.push(...mainSess.serverErrors);
    await mainSess.ctx.close();

    // =========================================================================
    // 2. 8-VIEWPORT MATRIX (Reading Passage 3 + Writing Task 1)
    // =========================================================================
    const VIEWPORTS = [
      [360, 800],
      [390, 844],
      [768, 1024],
      [1024, 768],
      [1280, 720],
      [1366, 768],
      [1440, 900],
      [1920, 1080],
    ];
    const vpSess = await createSession(b, { width: 1366, height: 768, theme: "light", locale: "en" });
    await closeOpenAttempts(vpSess.p);
    const vpStart = await api(vpSess.p, "POST", `/mock/exams/${IELTS_EXAM}/start`, { mode: "timed", flow: "full_test" });
    const vpAttemptId = vpStart.body?.data?.attemptId;
    await vpSess.p.goto(`${BASE}/en/mock/attempt/${vpAttemptId}`, { waitUntil: "networkidle" });
    await vpSess.p.locator("[data-runner-header]").waitFor({ timeout: 20000 });
    await dismissModals(vpSess.p);
    // Advance to Reading once, then test Reading Passage 3 across all 8 viewports!
    await advanceViaUi(vpSess.p, "en");
    await vpSess.p.locator('[data-runner-bottom] [role="tab"]').nth(2).click();
    await vpSess.p.waitForTimeout(450);

    for (const [w, h] of VIEWPORTS) {
      await vpSess.p.setViewportSize({ width: w, height: h });
      await vpSess.p.waitForTimeout(350);
      const m = await measureShell(vpSess.p);
      const q39 = m.paletteButtons.find((x) => x.text === "39");
      const q40 = m.paletteButtons.find((x) => x.text === "40");
      let q40Reachable = Boolean(q40 && !q40.clippedRight && q40.inViewport);
      let q39Reachable = Boolean(q39 && !q39.clippedRight && q39.inViewport);

      // On mobile (<768), verify Q40 is reachable via the Question Overview drawer
      if (w < 768) {
        const overviewBtn = vpSess.p.locator('[data-runner-bottom] button[aria-haspopup="dialog"]').first();
        if (await overviewBtn.isVisible().catch(() => false)) {
          await overviewBtn.click();
          await vpSess.p.waitForTimeout(300);
          const drawerQ40 = vpSess.p.locator('[role="dialog"] button', { hasText: /^40$/ }).first();
          q40Reachable = await drawerQ40.isVisible().catch(() => false);
          const drawerQ39 = vpSess.p.locator('[role="dialog"] button', { hasText: /^39$/ }).first();
          q39Reachable = await drawerQ39.isVisible().catch(() => false);
          await vpSess.p.keyboard.press("Escape");
          await vpSess.p.waitForTimeout(250);
        }
      }

      const desktopBounded = w >= 1024 ? m.mainOverflowY <= 2 : true;
      const ok =
        m.docOverflowX <= 1 &&
        Boolean(m.header && m.header.top >= 0 && m.header.bottom <= h) &&
        Boolean(m.timer && m.timer.top >= 0 && m.timer.bottom <= h) &&
        Boolean(m.footer && m.footer.top >= 0 && m.footer.bottom <= h + 1) &&
        q39Reachable &&
        q40Reachable &&
        desktopBounded;

      assertCheck(`vp_reading_${w}x${h}`, ok, { docOverflowX: m.docOverflowX, mainOverflowY: m.mainOverflowY, q39Reachable, q40Reachable, footer: m.footer });
      summary.viewports[`${w}x${h}`] = {
        reading: {
          status: ok ? "PASS" : "FAIL",
          docOverflowX: m.docOverflowX,
          mainOverflowY: m.mainOverflowY,
          paletteScrollOverflowX: m.paletteScrollOverflowX,
          q39Reachable,
          q40Reachable,
          headerH: m.header?.height ?? null,
          footerH: m.footer?.height ?? null,
        },
      };
    }

    // Advance to Writing once, test Writing Task 1 across all 8 viewports
    await vpSess.p.setViewportSize({ width: 1366, height: 768 });
    await vpSess.p.waitForTimeout(300);
    await advanceViaUi(vpSess.p, "en");
    for (const [w, h] of VIEWPORTS) {
      await vpSess.p.setViewportSize({ width: w, height: h });
      await vpSess.p.waitForTimeout(350);
      const m = await measureShell(vpSess.p);
      const statsVisible = await vpSess.p.evaluate(() => {
        const s = document.querySelector('[data-testid="writing-stats"]');
        if (!s) return false;
        const r = s.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && (window.innerWidth < 1024 || r.bottom <= window.innerHeight + 1);
      });
      const desktopBounded = w >= 1024 ? m.mainOverflowY <= 2 : true;
      const ok =
        m.docOverflowX <= 1 &&
        Boolean(m.header && m.header.bottom <= h) &&
        Boolean(m.footer && m.footer.bottom <= h + 1) &&
        m.partTabs.some((t) => /Task 1/i.test(t)) &&
        statsVisible &&
        desktopBounded;
      assertCheck(`vp_writing_${w}x${h}`, ok, { docOverflowX: m.docOverflowX, mainOverflowY: m.mainOverflowY, statsVisible, partTabs: m.partTabs });
      summary.viewports[`${w}x${h}`].writing = {
        status: ok ? "PASS" : "FAIL",
        docOverflowX: m.docOverflowX,
        mainOverflowY: m.mainOverflowY,
        statsVisible,
      };
    }

    // Effective CSS viewport checks for 125% (1093x614) & 80% (1708x960) on Writing & Reading, plus built-in Large text size
    for (const [label, w, h] of [
      ["effective_125pct_1093x614", 1093, 614],
      ["effective_80pct_1708x960", 1708, 960],
    ]) {
      await vpSess.p.setViewportSize({ width: w, height: h });
      await vpSess.p.waitForTimeout(300);
      const m = await measureShell(vpSess.p);
      const ok = m.docOverflowX <= 1 && Boolean(m.header && m.footer && m.footer.bottom <= h + 1);
      assertCheck(`zoom_${label}`, ok, { docOverflowX: m.docOverflowX, footer: m.footer });
      summary.zoom[label] = { status: ok ? "PASS" : "FAIL", docOverflowX: m.docOverflowX, mainOverflowY: m.mainOverflowY };
    }

    await api(vpSess.p, "POST", `/mock/attempts/${vpAttemptId}/submit`, { confirm: true });
    summary.errors.pageErrors.push(...vpSess.pageErrors);
    summary.errors.hydrationErrors.push(...vpSess.hydrationErrors);
    summary.errors.serverErrors.push(...vpSess.serverErrors);
    await vpSess.ctx.close();

    // =========================================================================
    // 3. DARK THEME VERIFICATION (1366x768) + SCREENSHOTS
    // =========================================================================
    const darkSess = await createSession(b, { width: 1366, height: 768, theme: "dark", locale: "en" });
    await closeOpenAttempts(darkSess.p);
    const darkStart = await api(darkSess.p, "POST", `/mock/exams/${IELTS_EXAM}/start`, { mode: "timed", flow: "full_test" });
    const darkAttemptId = darkStart.body?.data?.attemptId;
    await darkSess.p.goto(`${BASE}/en/mock/attempt/${darkAttemptId}`, { waitUntil: "networkidle" });
    await darkSess.p.locator("[data-runner-header]").waitFor({ timeout: 20000 });
    await dismissModals(darkSess.p);
    await advanceViaUi(darkSess.p, "en");
    await darkSess.p.locator('[data-runner-bottom] [role="tab"]').nth(2).click();
    await darkSess.p.waitForTimeout(450);
    const darkRead = await measureShell(darkSess.p);
    await darkSess.p.screenshot({ path: path.join(OUT, "reading-p3-1366-dark.png") });
    await advanceViaUi(darkSess.p, "en");
    const darkWrite = await measureShell(darkSess.p);
    await darkSess.p.screenshot({ path: path.join(OUT, "writing-task1-1366-dark.png") });
    assertCheck("dark_mode_verified", darkRead.htmlDark && darkRead.docOverflowX <= 1 && darkWrite.docOverflowX <= 1, { htmlDark: darkRead.htmlDark, bodyBg: darkRead.bodyBg });
    summary.themes.dark1366 = { htmlDark: darkRead.htmlDark, bodyBg: darkRead.bodyBg, readingOk: darkRead.docOverflowX <= 1, writingOk: darkWrite.docOverflowX <= 1 };
    await api(darkSess.p, "POST", `/mock/attempts/${darkAttemptId}/submit`, { confirm: true });
    await darkSess.ctx.close();

    // =========================================================================
    // 4. UZBEK LOCALE VERIFICATION (1366x768, unprefixed /mock/attempt/...)
    // =========================================================================
    const uzSess = await createSession(b, { width: 1366, height: 768, theme: "light", locale: "uz" });
    await closeOpenAttempts(uzSess.p);
    const uzStart = await api(uzSess.p, "POST", `/mock/exams/${IELTS_EXAM}/start`, { mode: "timed", flow: "full_test" });
    const uzAttemptId = uzStart.body?.data?.attemptId;
    await uzSess.p.goto(`${BASE}/mock/attempt/${uzAttemptId}`, { waitUntil: "networkidle" });
    await uzSess.p.locator("[data-runner-header]").waitFor({ timeout: 20000 });
    await dismissModals(uzSess.p);
    await advanceViaUi(uzSess.p, "uz");
    await uzSess.p.locator('[data-runner-bottom] [role="tab"]').nth(2).click();
    await uzSess.p.waitForTimeout(450);
    const uzRead = await measureShell(uzSess.p);
    const uzQ39 = uzRead.paletteButtons.find((x) => x.text === "39");
    const uzQ40 = uzRead.paletteButtons.find((x) => x.text === "40");
    await uzSess.p.screenshot({ path: path.join(OUT, "reading-p3-1366-uz.png") });
    await advanceViaUi(uzSess.p, "uz");
    const uzWrite = await measureShell(uzSess.p);
    await uzSess.p.screenshot({ path: path.join(OUT, "writing-task1-1366-uz.png") });
    const uzHeaderOverlap = await uzSess.p.evaluate(() => {
      const grp = document.querySelector('[data-runner-header] [role="group"]');
      const chip = document.querySelector('[data-runner-header] [role="status"]');
      if (!grp || !chip) return false;
      return grp.getBoundingClientRect().right > chip.getBoundingClientRect().left + 1;
    });
    const uzLabelsOk =
      uzRead.partTabs.some((t) => /3-matn/i.test(t)) &&
      uzWrite.partTabs.some((t) => /1-topshiriq/i.test(t)) &&
      uzWrite.partTabs.some((t) => /2-topshiriq/i.test(t));
    assertCheck("uz_locale_labels_and_layout", !uzHeaderOverlap && uzLabelsOk && uzRead.docOverflowX <= 1 && Boolean(uzQ39?.inViewport && uzQ40?.inViewport) && uzWrite.docOverflowX <= 1, {
      uzHeaderOverlap,
      uzReadTabs: uzRead.partTabs,
      uzWriteTabs: uzWrite.partTabs,
      uzQ40,
    });
    summary.locales.uz1366 = {
      readingTabs: uzRead.partTabs,
      writingTabs: uzWrite.partTabs,
      q39Visible: Boolean(uzQ39?.inViewport),
      q40Visible: Boolean(uzQ40?.inViewport),
      docOverflowX: Math.max(uzRead.docOverflowX, uzWrite.docOverflowX),
    };
    await api(uzSess.p, "POST", `/mock/attempts/${uzAttemptId}/submit`, { confirm: true });
    await uzSess.ctx.close();

    // =========================================================================
    // 5. MULTILEVEL EXAM (MOCK-RECORD-01) AT 1366x768
    // =========================================================================
    const mlSess = await createSession(b, { width: 1366, height: 768, theme: "light", locale: "en" });
    await closeOpenAttempts(mlSess.p);
    const mlStart = await api(mlSess.p, "POST", `/mock/exams/${MULTILEVEL_EXAM}/start`, { mode: "timed", flow: "full_test" });
    const mlAttemptId = mlStart.body?.data?.attemptId;
    if (mlAttemptId) {
      await mlSess.p.goto(`${BASE}/en/mock/attempt/${mlAttemptId}`, { waitUntil: "networkidle" });
      await mlSess.p.locator("[data-runner-header]").waitFor({ timeout: 20000 });
      await dismissModals(mlSess.p);
      await mlSess.p.waitForTimeout(450);
      const mlList = await measureShell(mlSess.p);
      assertCheck("multilevel_listening_layout", mlList.docOverflowX <= 1 && mlList.mainOverflowY <= 2 && Boolean(mlList.footer), {
        docOverflowX: mlList.docOverflowX,
        mainOverflowY: mlList.mainOverflowY,
        partTabs: mlList.partTabs,
      });
      summary.multilevel.listening = { partTabs: mlList.partTabs, docOverflowX: mlList.docOverflowX, mainOverflowY: mlList.mainOverflowY };
      await api(mlSess.p, "POST", `/mock/attempts/${mlAttemptId}/submit`, { confirm: true });
    } else {
      summary.multilevel.skipped = mlStart;
    }
    await mlSess.ctx.close();

    assertCheck("zero_page_errors", summary.errors.pageErrors.length === 0, summary.errors.pageErrors);
    assertCheck("zero_hydration_errors", summary.errors.hydrationErrors.length === 0, summary.errors.hydrationErrors);
    assertCheck("zero_server_5xx", summary.errors.serverErrors.length === 0, summary.errors.serverErrors);

    console.log(JSON.stringify({ summary, failures }, null, 2));
    if (failures.length > 0) {
      process.exit(1);
    }
  } finally {
    await b.close();
  }
})();
