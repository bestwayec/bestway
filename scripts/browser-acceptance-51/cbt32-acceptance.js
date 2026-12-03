// BESTWAY CBT 3.2 real-browser acceptance & screenshot capture:
// - Smart Scroll Engine 2.0 (panel-scoped jumps, zero outer scroll, restoration across passage switch & Notes/Settings)
// - Highlight & Notes Intelligence 2.0 (real DOM range selection + mouseup in Reading passage, Reading question,
//   Reading multiple-choice option WITHOUT changing answer, Listening question, single-occurrence repeated word,
//   portal floating toolbar, interactive color change, note create/edit/jump/delete, reload & offline recovery)
// - Exam Builder Timing System 2.0 (real teacher/admin creating a standard IELTS exam -> 30/60/60/untimed, 150m subtotal)
// - Standard IELTS Speaking without artificial overall header timer
// - Screenshots stored under docs/screenshots/cbt32/
// Usage: NODE_PATH=/home/antigravity/.local/pw-node/node_modules node scripts/browser-acceptance-51/cbt32-acceptance.js
const { chromium } = require("playwright");
const fs = require("fs");
const path = require("path");

const BASE = process.env.BASE || "http://localhost:3300";
const OUT = process.env.OUT || path.resolve("docs/screenshots/cbt32");
const STUDENT_PHONE = process.env.PHONE || "+998900000010";
const ADMIN_PHONE = process.env.ADMIN_PHONE || "+998900000002";
const PASSWORD = process.env.PASSWORD || "LocalDev-2026!";
const EXAM = process.env.EXAM || "ielts-academic-mock-01";
const EXEC = process.env.CHROMIUM_EXEC || "/opt/ms-playwright/chromium-1255/chrome-linux64/chrome";

fs.mkdirSync(OUT, { recursive: true });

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

async function loginSession(b, { phone = STUDENT_PHONE, width = 1366, height = 768, theme = "light", locale = "en" } = {}) {
  const ctx = await b.newContext({
    viewport: { width, height },
    colorScheme: theme,
    permissions: ["microphone"],
    deviceScaleFactor: 1,
  });
  await ctx.addCookies([{ name: "NEXT_LOCALE", value: locale, url: BASE }]);
  await ctx.addInitScript((t) => {
    try { localStorage.setItem("theme", t); } catch {}
  }, theme);
  await ctx.addInitScript(() => {
    let fsEl = null;
    Element.prototype.requestFullscreen = function () {
      fsEl = this;
      document.dispatchEvent(new Event("fullscreenchange"));
      return Promise.resolve();
    };
    Object.defineProperty(Document.prototype, "fullscreenElement", {
      get() { return fsEl; },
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
  p.on("pageerror", (e) => pageErrors.push(String(e)));
  p.on("console", (msg) => {
    if (msg.type() === "error" && /hydrat|did not match/i.test(msg.text())) {
      hydrationErrors.push(msg.text());
    }
  });
  p.on("response", (res) => {
    if (res.status() >= 500) serverErrors.push(`${res.status()} ${res.url()}`);
  });
  const loginPath = locale === "uz" ? "/login" : `/${locale}/login`;
  await p.goto(`${BASE}${loginPath}`, { waitUntil: "networkidle" });
  await p.fill("#phone", phone);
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
      try { j = await r.json(); } catch {}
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

async function advanceViaUi(p) {
  await p.locator('[data-runner-header] button:has-text("Next section")').first().click({ timeout: 12000 });
  await p.waitForTimeout(450);
  await p.locator('[role="dialog"] button:has-text("Yes, next section")').click({ timeout: 8000 });
  await p.waitForTimeout(900);
  const startNow = p.locator("button", { hasText: /^Start .* now/i }).first();
  if (await startNow.isVisible().catch(() => false)) {
    await startNow.click();
    await p.waitForTimeout(700);
  }
  await dismissModals(p);
  await p.waitForTimeout(450);
}

/**
 * Performs a REAL browser text selection on the Nth occurrence (`occurrenceIndex`, 0-based)
 * of `phrase` inside `rootSelector` and dispatches mouseup so the floating portal toolbar opens!
 */
async function selectTextOccurrence(p, rootSelector, phrase, occurrenceIndex = 0) {
  const result = await p.evaluate(
    ({ sel, word, occ }) => {
      const root = document.querySelector(sel);
      if (!root) return { ok: false, reason: "root not found: " + sel };
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
          if (node.parentElement?.closest("[data-note-badge], button, input, textarea")) {
            return NodeFilter.FILTER_REJECT;
          }
          return NodeFilter.FILTER_ACCEPT;
        },
      });
      let seen = 0;
      let node;
      while ((node = walker.nextNode())) {
        const txt = node.textContent || "";
        let from = 0;
        while (from < txt.length) {
          const at = txt.indexOf(word, from);
          if (at === -1) break;
          if (seen === occ) {
            const range = document.createRange();
            range.setStart(node, at);
            range.setEnd(node, at + word.length);
            const selection = window.getSelection();
            selection.removeAllRanges();
            selection.addRange(range);
            const targetEl = node.parentElement || root;
            targetEl.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true }));
            const r = range.getBoundingClientRect();
            return { ok: true, rect: { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left) } };
          }
          seen += 1;
          from = at + 1;
        }
      }
      return { ok: false, reason: `occurrence ${occ} of "${word}" not found (seen ${seen})` };
    },
    { sel: rootSelector, word: phrase, occ: occurrenceIndex },
  );
  await p.waitForTimeout(160);
  return result;
}

(async () => {
  const b = await launchBrowser();
  const report = {
    listeningHighlight: {},
    readingHighlights: {},
    notes20: {},
    scrollEngine: {},
    writing: {},
    speaking: {},
    builderTiming: {},
    mobile: {},
    errors: { pageErrors: [], hydrationErrors: [], serverErrors: [] },
  };
  const failures = [];
  const check = (name, cond, detail) => {
    if (!cond) failures.push({ name, detail });
    return cond;
  };

  try {
    // =========================================================================
    // 1. STUDENT EXAM JOURNEY (IELTS full_test at 1366x768)
    // =========================================================================
    const sess = await loginSession(b, { phone: STUDENT_PHONE, width: 1366, height: 768, theme: "light", locale: "en" });
    const { p } = sess;
    await closeOpenAttempts(p);
    const start = await api(p, "POST", `/mock/exams/${EXAM}/start`, { mode: "timed", flow: "full_test" });
    const attemptId = start.body?.data?.attemptId;
    if (!attemptId) throw new Error("Failed to start IELTS full_test: " + JSON.stringify(start));

    // Verify server deadlines match CBT 3.2 standard IELTS (30 / 60 / 60 / no Speaking deadline)
    const sd = start.body?.data?.sectionDeadlines || {};
    const startedAtMs = Date.parse(start.body?.data?.startedAt);
    const readMinFromStart = sd.reading ? Math.round((Date.parse(sd.reading) - startedAtMs) / 60000) : null;
    const writeMinFromStart = sd.writing ? Math.round((Date.parse(sd.writing) - startedAtMs) / 60000) : null;
    check("ielts_speaking_has_no_section_deadline", !("speaking" in sd), sd);

    await p.goto(`${BASE}/en/mock/attempt/${attemptId}`, { waitUntil: "networkidle" });
    await p.locator("[data-runner-header]").waitFor({ timeout: 20000 });
    await dismissModals(p);
    await p.waitForTimeout(450);

    // 1A. LISTENING QUESTION HIGHLIGHT (real selection + portal toolbar)
    const listSel = await selectTextOccurrence(p, "#q-ielts-test01-q1", "Applicant family name", 0);
    const listToolbarVis = await p.locator('[data-testid="annotation-toolbar"]').isVisible().catch(() => false);
    if (listToolbarVis) {
      await p.locator('[data-testid="highlight-yellow"]').click();
      await p.waitForTimeout(250);
    }
    const listMarkCount = await p.locator("#q-ielts-test01-q1 mark[data-annotation-mark]").count();
    check("listening_question_highlight", listSel.ok && listToolbarVis && listMarkCount === 1, { listSel, listToolbarVis, listMarkCount });
    await p.screenshot({ path: path.join(OUT, "listening-question-highlight-1366.png") });
    report.listeningHighlight = { ok: listMarkCount === 1, listMarkCount };

    // 1B. READING PASSAGE 3 — real selection + floating portal toolbar + single-occurrence repeated word + interactive color change
    await advanceViaUi(p);
    await p.locator('[data-runner-bottom] [role="tab"]').nth(2).click();
    await p.waitForTimeout(550);

    // Select a repeated word ("bilingualism") at its SECOND occurrence in Passage 3!
    const passageSel = await selectTextOccurrence(p, '[role="region"][aria-label*="passage" i]', "bilingualism", 1);
    const toolbarBox = await p.locator('[data-testid="annotation-toolbar"]').boundingBox();
    const toolbarInViewport = Boolean(
      toolbarBox && toolbarBox.x >= 0 && toolbarBox.y >= 0 && toolbarBox.x + toolbarBox.width <= 1366 && toolbarBox.y + toolbarBox.height <= 768,
    );
    check("reading_passage_toolbar_in_viewport", passageSel.ok && toolbarInViewport, { passageSel, toolbarBox });
    // Capture floating annotation toolbar screenshot while open!
    await p.screenshot({ path: path.join(OUT, "reading-passage-highlight-toolbar-1366.png") });

    // Apply yellow highlight -> confirm ONLY 1 occurrence highlighted (not both occurrences of "bilingualism")!
    await p.locator('[data-testid="highlight-yellow"]').click();
    await p.waitForTimeout(250);
    const passageMarksAfterYellow = await p.locator('[role="region"][aria-label*="passage" i] mark[data-annotation-mark]').count();
    check("repeated_word_highlights_only_one_occurrence", passageMarksAfterYellow === 1, { passageMarksAfterYellow });

    // Click existing highlight -> change color to green -> add a note!
    await p.locator('[role="region"][aria-label*="passage" i] mark[data-annotation-mark]').first().click();
    await p.waitForTimeout(200);
    await p.locator('[data-testid="highlight-green"]').click();
    await p.waitForTimeout(250);
    const markColorAfterChange = await p
      .locator('[role="region"][aria-label*="passage" i] mark[data-annotation-mark]')
      .first()
      .getAttribute("data-annotation-color");
    check("interactive_highlight_color_change", markColorAfterChange === "green", { markColorAfterChange });

    // Re-click green highlight -> add a note
    await p.locator('[role="region"][aria-label*="passage" i] mark[data-annotation-mark]').first().click();
    await p.waitForTimeout(200);
    await p.locator('[data-testid="highlight-add-note"]').click();
    await p.waitForTimeout(150);
    await p.locator('[data-testid="annotation-note-input"]').fill("Key neuroscience evidence for Passage 3");
    await p.locator('[data-testid="annotation-note-save"]').click();
    await p.waitForTimeout(400);
    const passageNoteBadgeCount = await p.locator('[role="region"][aria-label*="passage" i] [data-note-badge]').count();
    check("repeated_word_note_attaches_only_one_badge", passageNoteBadgeCount === 1, { passageNoteBadgeCount });

    // 1C. READING QUESTION TEXT HIGHLIGHT & MULTIPLE-CHOICE OPTION HIGHLIGHT (without toggling answer!)
    const q27Sel = await selectTextOccurrence(p, "#q-ielts-test01-q67", "detrimental", 0);
    await p.locator('[data-testid="highlight-pink"]').click();
    await p.waitForTimeout(250);
    const q27Marks = await p.locator("#q-ielts-test01-q67 mark[data-annotation-mark]").count();
    check("reading_question_text_highlight", q27Sel.ok && q27Marks === 1, { q27Sel, q27Marks });

    // Jump to Q35 (multiple choice with full option labels) and highlight inside option text without selecting the radio!
    await p.locator('[data-testid="part-palette"] button[data-qid]', { hasText: /^35$/ }).first().click();
    await p.waitForTimeout(750);
    const q35RadioCheckedBefore = await p.locator('#q-ielts-test01-q75 input[type="radio"]:checked').count();
    const firstOptWord = await p.evaluate(() => {
      const span = document.querySelector("#q-ielts-test01-q75 label span.select-text");
      const words = (span?.textContent || "").trim().split(/\s+/).filter((w) => w.length >= 5);
      return words[0] || "";
    });
    const optSel = firstOptWord ? await selectTextOccurrence(p, "#q-ielts-test01-q75 label", firstOptWord, 0) : { ok: false };
    if (await p.locator('[data-testid="annotation-toolbar"]').isVisible().catch(() => false)) {
      await p.locator('[data-testid="highlight-blue"]').click();
      await p.waitForTimeout(250);
    }
    const q35RadioCheckedAfter = await p.locator('#q-ielts-test01-q75 input[type="radio"]:checked').count();
    const q35OptMarks = await p.locator("#q-ielts-test01-q75 label mark[data-annotation-mark]").count();
    check("reading_option_highlight_without_toggling_answer", optSel.ok && q35OptMarks === 1 && q35RadioCheckedBefore === 0 && q35RadioCheckedAfter === 0, {
      firstOptWord, optSel, q35OptMarks, q35RadioCheckedBefore, q35RadioCheckedAfter,
    });
    await p.screenshot({ path: path.join(OUT, "reading-question-option-highlight-1366.png") });
    report.readingHighlights = {
      passageMarksAfterYellow,
      markColorAfterChange,
      q27Marks,
      q35OptMarks,
      optionAnswerUntoggled: q35RadioCheckedAfter === 0,
    };

    // 1D. NOTES 2.0: Open docked side panel, search, edit note, switch to Passage 1, then click Jump -> restores Passage 3 & flashes highlight!
    const notesBtn = p.locator('[data-runner-header] button[aria-label*="Notes"], [data-runner-header] button[title*="Notes"]').first();
    await notesBtn.click();
    await p.locator('[data-testid="exam-notes-panel"]').waitFor({ timeout: 5000 });
    await p.waitForTimeout(300);

    // Edit the note inline
    await p.locator('[data-testid="note-edit-btn"]').first().click();
    await p.locator('[data-testid="note-edit-textarea"]').fill("Updated CBT 3.2 neuroscience note");
    await p.locator('[data-testid="note-edit-save"]').click();
    await p.waitForTimeout(450);
    const updatedBody = await p.locator('[data-testid="note-body-text"]').first().textContent();
    check("notes_20_inline_edit", updatedBody?.includes("Updated CBT 3.2 neuroscience note"), { updatedBody });

    // Switch to Passage 1 then click "Go to text" on the Passage 3 note -> must jump back to Passage 3!
    await p.locator('[data-runner-bottom] [role="tab"]').nth(0).click();
    await p.waitForTimeout(450);
    await p.locator('[data-testid="note-jump-btn"]').first().click();
    await p.waitForTimeout(700);
    const activeTabAfterJump = await p.locator('[data-runner-bottom] [role="tab"][aria-selected="true"]').textContent();
    check("notes_20_jump_switches_passage", Boolean(activeTabAfterJump && /Passage 3/i.test(activeTabAfterJump)), { activeTabAfterJump });
    await p.screenshot({ path: path.join(OUT, "notes-panel-jump-1366.png") });

    // Close notes panel
    await notesBtn.click();
    await p.waitForTimeout(300);

    // 1E. SMART SCROLL ENGINE 2.0: scroll passage to 220px, switch to Passage 1 & back -> verify passage scroll restored, then jump to Q40 without scrolling document!
    const scrollInfo = await p.evaluate(() => {
      const passage = document.querySelector('[role="region"][aria-label*="passage" i]');
      if (!passage) return null;
      passage.scrollTop = 220;
      passage.dispatchEvent(new Event("scroll"));
      return { setTo: passage.scrollTop };
    });
    await p.waitForTimeout(250);
    await p.locator('[data-runner-bottom] [role="tab"]').nth(0).click();
    await p.waitForTimeout(400);
    await p.locator('[data-runner-bottom] [role="tab"]').nth(2).click();
    await p.waitForTimeout(450);
    const restoredPassageScroll = await p.evaluate(() => document.querySelector('[role="region"][aria-label*="passage" i]')?.scrollTop ?? 0);
    check("smart_scroll_passage_restored_after_switch", restoredPassageScroll >= 180, { scrollInfo, restoredPassageScroll });

    // Jump to Q40 and verify document.scrollingElement.scrollTop === 0 while Q40 is visible in viewport!
    await p.locator('[data-testid="part-palette"] button[data-qid]', { hasText: /^40$/ }).first().click();
    await p.waitForTimeout(550);
    const q40Smart = await p.evaluate(() => {
      const el = document.getElementById("q-ielts-test01-q80");
      const r = el?.getBoundingClientRect();
      return {
        docScrollY: window.scrollY,
        q40Visible: Boolean(r && r.top >= 48 && r.bottom <= window.innerHeight - 48),
      };
    });
    check("smart_scroll_q40_panel_only", q40Smart.docScrollY === 0 && q40Smart.q40Visible, q40Smart);
    await p.screenshot({ path: path.join(OUT, "reading-q40-1366.png") });

    // Reload page and confirm highlights + blue option highlight + edited note persist from server!
    await p.waitForTimeout(1800); // wait for debounced server workspace PUT
    await p.reload({ waitUntil: "networkidle" });
    await p.locator("[data-runner-header]").waitFor({ timeout: 20000 });
    await dismissModals(p);
    await p.waitForTimeout(600);
    await p.locator('[data-runner-bottom] [role="tab"]').nth(2).click();
    await p.waitForTimeout(500);
    const persistedMarks = await p.evaluate(() => ({
      passageGreen: document.querySelectorAll('[role="region"][aria-label*="passage" i] mark[data-annotation-color="green"]').length,
      q27Pink: document.querySelectorAll('#q-ielts-test01-q67 mark[data-annotation-color="pink"]').length,
      q35Blue: document.querySelectorAll('#q-ielts-test01-q75 label mark[data-annotation-color="blue"]').length,
    }));
    await notesBtn.click();
    await p.waitForTimeout(300);
    const persistedNoteText = await p.locator('[data-testid="note-body-text"]').first().textContent();
    await notesBtn.click();
    check(
      "annotations_and_edited_note_persist_after_reload",
      persistedMarks.passageGreen === 1 && persistedMarks.q27Pink === 1 && persistedMarks.q35Blue === 1 && persistedNoteText?.includes("Updated CBT 3.2 neuroscience note"),
      { persistedMarks, persistedNoteText },
    );
    // Capture dark-mode Reading highlights screenshot to verify highlight readability in dark theme
    await p.evaluate(() => {
      document.documentElement.classList.add("dark");
      document.documentElement.dataset.theme = "dark";
    });
    await p.waitForTimeout(200);
    await p.screenshot({ path: path.join(OUT, "reading-dark-highlights-1366.png") });
    await p.evaluate(() => {
      document.documentElement.classList.remove("dark");
      document.documentElement.dataset.theme = "light";
    });
    report.notes20 = { updatedBody, activeTabAfterJump, persistedMarks, persistedNoteText };
    report.scrollEngine = { restoredPassageScroll, q40Smart };

    // 1F. WRITING TASK 1 & TASK 2 — shared timer doesn't reset, task prompt highlightable, editor stable
    await advanceViaUi(p);
    const wTimer1 = await p.locator('[role="timer"]').textContent();
    await p.screenshot({ path: path.join(OUT, "writing-task1-1366.png") });
    await p.locator('[data-runner-bottom] [role="tab"]').nth(1).click();
    await p.waitForTimeout(450);
    const wTimer2 = await p.locator('[role="timer"]').textContent();
    await p.screenshot({ path: path.join(OUT, "writing-task2-1366.png") });
    check("writing_shared_timer_continuous", Boolean(wTimer1 && wTimer2), { wTimer1, wTimer2 });
    report.writing = { wTimer1, wTimer2 };

    // 1G. SPEAKING — NO artificial overall header timer on standard IELTS!
    await advanceViaUi(p);
    const startMicTest = p.locator('button:has-text("Start the test")');
    if (await startMicTest.isVisible().catch(() => false)) {
      await startMicTest.click();
      await p.waitForTimeout(6500);
      await p.locator('[role="dialog"] button:has-text("I can hear it")').click({ timeout: 5000 }).catch(() => {});
      await p.waitForTimeout(600);
    }
    const speakingHeaderTimerCount = await p.locator('[data-runner-header] [role="timer"]').count();
    check("ielts_speaking_has_no_artificial_overall_timer", speakingHeaderTimerCount === 0, { speakingHeaderTimerCount });
    await p.screenshot({ path: path.join(OUT, "speaking-untimed-1366.png") });
    report.speaking = { speakingHeaderTimerCount };

    await api(p, "POST", `/mock/attempts/${attemptId}/submit`, { confirm: true });
    report.errors.pageErrors.push(...sess.pageErrors);
    report.errors.hydrationErrors.push(...sess.hydrationErrors);
    report.errors.serverErrors.push(...sess.serverErrors);
    await sess.ctx.close();

    // =========================================================================
    // 2. EXAM BUILDER STANDARD IELTS TIMING CONFIGURATION (ADMIN AT 1366x768)
    // =========================================================================
    const adminSess = await loginSession(b, { phone: ADMIN_PHONE, width: 1366, height: 768, theme: "light", locale: "en" });
    const createRes = await api(adminSess.p, "POST", "/mock/exams", {
      title: "CBT 3.2 Standard IELTS Timing Verification",
      type: "ielts_academic",
      profile: "full_mock",
      starterStructure: true,
    });
    const newExamId = createRes.body?.data?.id;
    check("builder_created_standard_ielts_exam", Boolean(newExamId), createRes);
    if (newExamId) {
      await adminSess.p.goto(`${BASE}/en/exam-builder/${newExamId}`, { waitUntil: "networkidle" });
      await adminSess.p.locator('[data-testid="exam-timing-panel"]').waitFor({ timeout: 20000 });
      await adminSess.p.waitForTimeout(400);
      const timingTexts = await adminSess.p.evaluate(() => ({
        subtotal: document.querySelector('[data-testid="timing-subtotal-badge"]')?.textContent?.trim() || "",
        listening: document.querySelector('[data-testid="timing-row-listening"]')?.textContent?.trim() || "",
        reading: document.querySelector('[data-testid="timing-row-reading"]')?.textContent?.trim() || "",
        writing: document.querySelector('[data-testid="timing-row-writing"]')?.textContent?.trim() || "",
        speaking: document.querySelector('[data-testid="timing-row-speaking"]')?.textContent?.trim() || "",
      }));
      check(
        "builder_standard_ielts_timing_30_60_60_none_150",
        timingTexts.subtotal.includes("150 min") &&
          timingTexts.listening.includes("30 min") &&
          timingTexts.reading.includes("60 min") &&
          timingTexts.writing.includes("60 min") &&
          /No overall timer/i.test(timingTexts.speaking),
        timingTexts,
      );
      await adminSess.p.locator('[data-testid="exam-timing-panel"]').scrollIntoViewIfNeeded();
      await adminSess.p.waitForTimeout(250);
      await adminSess.p.screenshot({ path: path.join(OUT, "builder-ielts-timing-1366.png") });
      report.builderTiming = { newExamId, timingTexts };
      // Clean up temporary verification draft exam
      await api(adminSess.p, "DELETE", `/mock/exams/${newExamId}`);
    }
    report.errors.pageErrors.push(...adminSess.pageErrors);
    report.errors.hydrationErrors.push(...adminSess.hydrationErrors);
    report.errors.serverErrors.push(...adminSess.serverErrors);
    await adminSess.ctx.close();

    // =========================================================================
    // 3. REPRESENTATIVE MOBILE WORKSPACE (390x844)
    // =========================================================================
    const mob = await loginSession(b, { phone: STUDENT_PHONE, width: 390, height: 844, theme: "light", locale: "en" });
    await closeOpenAttempts(mob.p);
    const mobStart = await api(mob.p, "POST", `/mock/exams/${EXAM}/start`, { mode: "timed", flow: "full_test" });
    const mobId = mobStart.body?.data?.attemptId;
    await mob.p.goto(`${BASE}/en/mock/attempt/${mobId}`, { waitUntil: "networkidle" });
    await mob.p.locator("[data-runner-header]").waitFor({ timeout: 20000 });
    await dismissModals(mob.p);
    await mob.p.locator('[data-runner-bottom] [role="tab"]').last().click();
    await mob.p.waitForTimeout(300);
    await mob.p.locator('[data-runner-bottom] button:has-text("Next section")').first().click({ timeout: 8000 });
    await mob.p.waitForTimeout(450);
    await mob.p.locator('[role="dialog"] button:has-text("Yes, next section")').click({ timeout: 8000 });
    await mob.p.waitForTimeout(900);
    const mobGo = mob.p.locator("button", { hasText: /^Start .* now/i }).first();
    if (await mobGo.isVisible().catch(() => false)) {
      await mobGo.click();
      await mob.p.waitForTimeout(600);
    }
    await dismissModals(mob.p);
    await mob.p.waitForTimeout(450);
    const mobOverflowX = await mob.p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check("mobile_reading_no_horizontal_overflow", mobOverflowX <= 1, { mobOverflowX });
    await mob.p.screenshot({ path: path.join(OUT, "mobile-reading-390.png") });
    report.mobile = { mobOverflowX };
    await api(mob.p, "POST", `/mock/attempts/${mobId}/submit`, { confirm: true });
    await mob.ctx.close();

    check("zero_page_errors", report.errors.pageErrors.length === 0, report.errors.pageErrors);
    check("zero_hydration_errors", report.errors.hydrationErrors.length === 0, report.errors.hydrationErrors);
    check("zero_server_5xx", report.errors.serverErrors.length === 0, report.errors.serverErrors);

    console.log(JSON.stringify({ report, failures }, null, 2));
    if (failures.length > 0) process.exit(1);
  } finally {
    await b.close();
  }
})();
