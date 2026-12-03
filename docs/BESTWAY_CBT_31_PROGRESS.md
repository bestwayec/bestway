# BESTWAY CBT 3.1 — Progress Ledger

- **Branch**: `fix/bestway-cbt-3.1-layout`
- **Base `origin/main` SHA**: `3d7ad7671a9d9991ffd20affe98b98709598e296`
- **Current Phase**: Phase 6 — Header, Fullscreen Warning and Submission UX (completed)
- **Latest pushed checkpoint**: Phase 5 (`bdc9776`)

## Confirmed Root Causes (Measured at 1366×768 Before Repair)

1. **Desktop Viewport Shell Overflow (`app-layout-shell.tsx`, `mock-runner.tsx`, `cbt-section-stepper.tsx`, `reading-split-divider.tsx`)**:
   - `AppLayoutShell` used `h-screen` + outer `<main overflow-y-auto>` while `CbtSectionStepper` used `min-h-[calc(100dvh-4.5rem)]` and Reading/Writing panels used hardcoded `lg:sticky lg:top-16 lg:max-h-[calc(100dvh-8rem)]` and divider `lg:h-[calc(100vh-9rem)]`.
   - Measured outer `<main>` vertical overflow at `1366×768`: Reading `+99px`, Writing Task 1 `+107px`, Writing Task 2 `+91px`, Listening `+61px`, Speaking `+44px`.
   - Reading passage & question panels (`bottom: 765px`) and Writing task panel (`bottom: 789px`) extended behind the sticky bottom footer (`top: 711px`), clipping the bottom of passages, data tables, and Writing word-count stats.
2. **Reading Passage 3 Footer Loses Questions 39 & 40 (`cbt-section-stepper.tsx`)**:
   - At `1366×768`, Passage 3 (`27–40`, 14 questions) rendered wide `36px` buttons inside an `overflow-x-auto` container (`width: 497px`) alongside verbose passage tabs and a duplicate `onLastPart` `Next section →` button.
   - Measured `paletteScrollOverflowX: 63px`; Question 39 (`right: 1000 > 979`) and Question 40 (`right: 1040 > 979`) were clipped right (`clippedRight: true`).
3. **Writing Task Labels, Image Chrome & Duplicated Prompts (`cbt-section-stepper.tsx`, `mock-runner.tsx`, `group-image.tsx`, `mock_catalog.py`)**:
   - `CbtSectionStepper` only distinguished `reading` vs non-reading (`passageN` vs `partN`), rendering IELTS Writing tabs as `Part 1` / `Part 2` instead of `Task 1` / `Task 2`.
   - `GroupImage` positioned its `Enlarge` button over the chart top-right corner (overlapping chart legends) and its modal lacked zoom/pan controls.
   - `GroupBlock` rendered `group.instructions` and `q.prompt` sequentially even when duplicated; backend student serialization had no guard against template publishing reminders.
4. **Fullscreen Warning Overlap (`exam-locker.tsx`)**:
   - `exam-integrity-notice` used `fixed inset-x-3 top-3 z-[9998]`, producing `top: 12px, bottom: 118px` directly over the `56px` exam header (`top: 0, bottom: 56`, `overlapsHeader: true`) and the top of the workspace.

## Completed Milestones

- [x] **Step 0 & Environment Setup**: Verified clean `origin/main` (`3d7ad76`), created `fix/bestway-cbt-3.1-layout`, configured local PostgreSQL 17 + Redis 8, seeded `bestway_local` (`seed_local_dev`, `seed_ielts_mock1_academic`, synthetic Writing Task 1 bar chart PNG), persisted idempotent `/home/antigravity/env-setup.sh`, captured before screenshots under `docs/screenshots/cbt31/before/`.
- [x] **Phase 1 — Exam Viewport Architecture**: Bounded desktop flex viewport shell (`h-screen h-dvh`, `data-exam-shell`, `min-h-0 flex-1`, natural full-height `ReadingSplitDivider`, independent panel scrolling for Reading/Writing/Listening/Speaking, flex-bounded Writing textarea + visible stats bar).
- [x] **Phase 2 — Smart Bottom Question Navigation 3.1**: Skill-specific labels (`Passage 1–3`, `Part 1–4`, `Task 1–2` / `1-topshiriq`, `2-topshiriq`), compact `30px` desktop question buttons, removed duplicate desktop submit/next CTA from bottom bar, single-row `xl+` bar & clean 2-row `md..lg` wrap so Passage 3 Q39 and Q40 stay simultaneously visible at `1366×768` and `1024×768`, non-color state marks, independent answered/flagged/pending states, unit tests passing (107/107).
- [x] **Phase 3 — Professional Reading Workspace 3.1**: Normal-weight readable passage typography (`font-normal`, `max-w-[68ch]`, `leading-[1.72]`), bounded independent passage & question scrolling with full-height `ReadingSplitDivider`, compact horizontal pill radio groups for `TRUE/FALSE/NOT GIVEN` and `YES/NO/NOT GIVEN` preserving exact scoring values, tightened choice/matching cards while preserving inline gap inputs and annotations (`objective-question-input.spec.ts` passing).
- [x] **Phase 4 — Professional Writing Workspace 3.1**: Consistent `Task 1` / `Task 2` labels in footer, editor header, and preview; upgraded `GroupImage` with non-overlapping figure toolbar, uncropped full-aspect-ratio chart rendering, and accessible zoom/pan lightbox (`100%–300%`, keyboard `+`/`-`/`0`/`Escape`, drag pan); deduplicated Writing instructions/prompt (`distinctWritingTaskContent`), backend `sanitize_student_task_text` stripping internal authoring/publishing reminders for students only (`test_student_task_sanitization.py` passing), compact 2-row `WritingResponseGuide` stats bar staying visible at `1366×768` (121/121 frontend + 2/2 backend tests passing).
- [x] **Phase 5 — Listening and Speaking Workspace Refinement**: Compact pinned Listening audio bar (`listening-engine.tsx`) sitting above scrollable questions so instructions are never clipped behind audio controls; bounded scrollable Speaking cue card region keeping native `SpeakingRecorder` and `MultilevelRecorder` controls always accessible while preserving all playback restrictions, 8 Multilevel Speaking positions, and upload receipts (50/50 tests passing).
- [x] **Phase 6 — Header, Fullscreen Warning and Submission UX**: Compact `48px` desktop exam header (`mock-runner.tsx`, `runner-tools.tsx`) keeping title, timer, status chips, and actions crisp at `1366×768`; replaced `fixed` overlay fullscreen warning in `exam-locker.tsx` with an in-flow `<ExamIntegrityBanner />` slot directly below `<header>` (zero header/content overlap, preserves Writing textarea focus, preserves anomaly reporting and `Return to full screen` / `Continue`); placed `AnswerQueueBanner` in-flow inside `[data-exam-shell]`, bounded `infoOpen`/`timeUp` banners with `shrink-0`, and added accurate section vs overall exam timer scope tooltips (`timerSectionHint`/`timerExamHint`) without altering server timing rules (`tsc --noEmit` clean, 193/193 Vitest tests passing).

## Screenshots

- Before: `docs/screenshots/cbt31/before/` (`reading-p3-1366-light.png`, `fullscreen-warning-1366-light.png`, `writing-task1-1366-light.png`, `writing-task2-1366-light.png`, `listening-1366-light.png`, `speaking-1366-light.png`, `mobile-reading-390-light.png`)

## Remaining Phases

- [ ] Phase 7 — Real Browser Visual QA and Regression (8 viewports, light/dark, EN/UZ, zoom, Multilevel, after screenshots)
- [ ] Phase 8 — Final Regression, GitHub Delivery and Manual Merge Readiness
