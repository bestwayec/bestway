# BESTWAY CBT 3.1 — Progress Ledger

- **Branch**: `fix/bestway-cbt-3.1-layout`
- **Base `origin/main` SHA**: `3d7ad7671a9d9991ffd20affe98b98709598e296`
- **Current Phase**: Phase 7 & 8 — Browser QA Verified, Preparing Final Delivery PR
- **Visual Reference Note**: No owner screenshots were attached in this session (`/home/antigravity/upload` absent). All reported production defects were independently reproduced and captured before & after repair using equivalent local synthetic fixtures (`ielts-academic-mock-01` + synthetic 960×640 Writing Task 1 bar chart, `MOCK-RECORD-01` Multilevel) on the real local Django + PostgreSQL + production Next.js stack.

## Confirmed Root Causes & Before/After Measurements (1366×768)

| Area | Before (`3d7ad76`) | After (CBT 3.1) | Root Cause Repaired |
| --- | --- | --- | --- |
| Desktop outer `<main>` vertical overflow (Reading / Writing T1 / T2 / Listening / Speaking) | `+99px` / `+107px` / `+91px` / `+61px` / `+44px` | **`0px`** across all 5 views | Replaced hardcoded `calc(100dvh-...)` / `lg:sticky` panels with bounded `h-dvh` flex shell (`app-layout-shell.tsx`, `mock-runner.tsx`, `cbt-section-stepper.tsx`, `reading-split-divider.tsx`) |
| Reading Passage 3 bottom navigator (`27–40`) | `paletteScrollOverflowX: 63px`; Q39 (`clippedRight: true`) & Q40 (`clippedRight: true`) cut off | **`paletteScrollOverflowX: 0px`**; Q39 & Q40 fully visible (`clippedRight: false`, `inViewport: true`) | Compact `30px` desktop buttons, removed duplicate desktop Next/Submit footer button (`md:hidden`), prioritized single-row `xl+` & 2-row `md..lg` wrap (`cbt-section-stepper.tsx`) |
| Reading panels clipped behind footer | Passage & question panels `bottom: 765px` behind footer `top: 711px` | Panels `bottom: 694px` cleanly above footer `top: 719px`; `passageFontWeight: 400` | Independent `min-h-0 flex-1 overflow-y-auto` columns + full-height `ReadingSplitDivider` |
| Fullscreen warning banner | `fixed top: 12..118` overlapping header `0..56` (`overlapsHeader: true`) | In-flow `<ExamIntegrityBanner />` at `48..93` directly below `48px` header (`overlapsHeader: false`, `overlapsTimer: false`, `overlapsFooter: false`) | Replaced `fixed` overlay in `exam-locker.tsx` with context-backed in-flow banner slot |
| Writing Task 1/2 labels, chart & stats | Tabs showed `Part 1` / `Part 2`; `Enlarge` overlapped chart top-right; stats bar clipped behind footer | Tabs show `Task 1` / `Task 2` (`1-topshiriq` / `2-topshiriq`); non-overlapping toolbar + `object-contain` uncropped chart + zoom/pan lightbox (`100%–300%`); stats `inViewport: true` (`608..627`) | `cbt-section-stepper.tsx`, `group-image.tsx`, `writing-rules.ts`, `exam-response-progress.tsx`, `mock_catalog.py` |
| Uzbek header chip collision at `1366×768` | Long Uzbek confirmed + save chips overlapped `Speaking` tab | Zero overlap (`uzHeaderOverlap: false`); title, skill switcher, compact save chip, tools, timer, and actions fit cleanly | Moved verbose confirmed chip to `2xl+` (kept in Info below `2xl`), bounded compact `SaveStatusChip`, added `overflow-hidden` to left flex container |

## Completed Milestones

- [x] **Step 0 & Environment Setup**: Verified clean `origin/main` (`3d7ad76`), created `fix/bestway-cbt-3.1-layout`, configured local PostgreSQL 17 + Redis 8, seeded `bestway_local` (`seed_local_dev`, `seed_ielts_mock1_academic`, synthetic Writing Task 1 bar chart PNG), persisted idempotent `/home/antigravity/env-setup.sh`, captured before screenshots under `docs/screenshots/cbt31/before/`.
- [x] **Phase 1 — Exam Viewport Architecture (`1b53d14`)**: Bounded desktop flex viewport shell (`h-screen h-dvh`, `data-exam-shell`, `min-h-0 flex-1`, natural full-height `ReadingSplitDivider`, independent panel scrolling, flex-bounded Writing textarea + visible stats bar).
- [x] **Phase 2 — Smart Bottom Question Navigation 3.1 (`d940fcc`)**: Skill-specific labels (`Passage 1–3`, `Part 1–4`, `Task 1–2` / `1-topshiriq`, `2-topshiriq`), compact `30px` desktop question buttons, removed duplicate desktop footer submit/next button, non-color state indicators, independent answered/flagged/pending states.
- [x] **Phase 3 — Professional Reading Workspace 3.1 (`ea66aad`)**: Normal-weight readable passage typography (`font-normal`, `max-w-[68ch]`, `leading-[1.72]`), compact horizontal pill radios for `TRUE/FALSE/NOT GIVEN` and `YES/NO/NOT GIVEN` preserving exact scoring values, tightened choice/matching cards while preserving inline gap inputs and annotations.
- [x] **Phase 4 — Professional Writing Workspace 3.1 (`a2c1aa5`)**: Consistent `Task 1` / `Task 2` labels, upgraded `GroupImage` with non-overlapping figure toolbar, uncropped full-aspect-ratio chart rendering, accessible zoom/pan lightbox (`100%–300%`, keyboard `+`/`-`/`0`/`Escape`, drag pan), deduplicated Writing instructions/prompt (`distinctWritingTaskContent`), backend `sanitize_student_task_text` stripping internal authoring/publishing reminders for students only, compact 2-row `WritingResponseGuide` stats bar.
- [x] **Phase 5 — Listening and Speaking Workspace Refinement (`bdc9776`)**: Compact pinned Listening audio bar (`listening-engine.tsx`) above scrollable questions, bounded scrollable Speaking cue card keeping `SpeakingRecorder` and `MultilevelRecorder` controls accessible while preserving playback restrictions, 8 Multilevel Speaking positions, and upload receipts.
- [x] **Phase 6 — Header, Fullscreen Warning and Submission UX (`f1986c8` + Uzbek header polish)**: Compact `48px` desktop header, in-flow `<ExamIntegrityBanner />` directly below header (preserves Writing focus and anomaly reporting), in-flow `AnswerQueueBanner`, bounded `infoOpen`/`timeUp`, accurate section vs overall timer tooltips (`timerSectionHint`/`timerExamHint`), and Uzbek `1366×768` non-overlapping header layout.
- [x] **Phase 7 — Real Browser Visual QA & Regression**: Verified on production `next start` + local Django + PostgreSQL via `cbt31-audit.js` (`ASSERT=1`) and `cbt31-matrix.js` (`failures: []`, 0 page errors, 0 hydration errors, 0 HTTP 5xx).

## Phase 7 Viewport & Feature Verification Matrix

| Viewport / Scope | Reading (P3 / Q39 & Q40) | Writing (T1 & T2 / Stats) | `docOverflowX` | Desktop `mainOverflowY` | Status |
| --- | --- | --- | --- | --- | --- |
| `360×800` (Mobile, Light, EN) | PASS (Q39 & Q40 via Overview drawer) | PASS (`statsVisible: true`) | `<= 0` | n/a (intentional mobile scroll) | **PASS** |
| `390×844` (Mobile, Light, EN) | PASS (Q39 & Q40 via Overview drawer) | PASS (`statsVisible: true`) | `<= 0` | n/a (intentional mobile scroll) | **PASS** |
| `768×1024` (Tablet, Light, EN) | PASS (`paletteScrollOverflowX: 0`, Q39 & Q40 visible) | PASS (`statsVisible: true`) | `<= 0` | n/a (intentional `<lg` scroll) | **PASS** |
| `1024×768` (Small Desktop, Light, EN) | PASS (`paletteScrollOverflowX: 0`, Q39 & Q40 visible) | PASS (`statsVisible: true`) | `<= 0` | `0px` | **PASS** |
| `1280×720` (HD Laptop, Light, EN) | PASS (`paletteScrollOverflowX: 0`, Q39 & Q40 visible) | PASS (`statsVisible: true`) | `<= 0` | `0px` | **PASS** |
| `1366×768` (Target Laptop, Light, EN) | PASS (`paletteScrollOverflowX: 0`, Q39 & Q40 visible) | PASS (`statsVisible: true`, chart uncropped) | `<= 0` | `0px` | **PASS** |
| `1440×900` (Desktop, Light, EN) | PASS (`paletteScrollOverflowX: 0`, Q39 & Q40 visible) | PASS (`statsVisible: true`) | `<= 0` | `0px` | **PASS** |
| `1920×1080` (Full HD, Light, EN) | PASS (`paletteScrollOverflowX: 0`, Q39 & Q40 visible) | PASS (`statsVisible: true`) | `<= 0` | `0px` | **PASS** |
| `1366×768` Dark Mode (`html.dark`, `rgb(11, 15, 13)`) | PASS | PASS | `<= 0` | `0px` | **PASS** |
| `1366×768` Uzbek Locale (`/mock/...`) | PASS (`1-matn..3-matn`, Q39 & Q40 visible, zero header overlap) | PASS (`1-topshiriq`, `2-topshiriq`) | `<= 0` | `0px` | **PASS** |
| `1366×768` Interactive Reading (Q40 click/answer/flag/return, independent scroll, last line, divider drag `670→744`) | PASS | — | `<= 0` | `0px` | **PASS** |
| `1366×768` Interactive Writing (zoom `125%` + Escape, fullscreen warning zero overlap, typing under warning, reload persistence of T1 & T2 + server timer) | — | PASS | `<= 0` | `0px` | **PASS** |
| `1366×768` Listening (Part 1–4, Q40 visible, instructions unclipped below audio bar) | — | — | `<= 0` | `0px` | **PASS** |
| `1366×768` Speaking (cue card bounded, controls above footer, upload HTTP `201`) | — | — | `<= 0` | `0px` | **PASS** (Chromium fake mic device) |
| `1366×768` Multilevel (`MOCK-RECORD-01`, Parts 1–6 / 35 Qs) | — | — | `<= 0` | `0px` | **PASS** |
| Effective Viewport Scaling (`1093×614` ≈125%, `1708×960` ≈80%) | — | PASS | `<= 0` | `0px` | **PASS** (native OS/browser chrome zoom NOT TESTED in headless Chromium) |

## Explicit Verification Limitations

- **Owner Screenshots**: Not attached in this session; defects were reproduced and verified against synthetic local fixtures (`ielts-academic-mock-01`, `MOCK-RECORD-01`).
- **Speaking Microphone**: Headless Chromium used `--use-fake-device-for-media-stream`; real physical microphone hardware was not tested.
- **Native Browser Chrome Zoom (`Ctrl +` / `Ctrl -`)**: Playwright headless Chromium does not control native browser chrome zoom level; verified supplementary effective CSS viewports (`1093×614` and `1708×960`) rather than misrepresenting CSS transforms as native zoom.

## Screenshot Evidence

- **Before**: `docs/screenshots/cbt31/before/` (`reading-p3-1366-light.png`, `fullscreen-warning-1366-light.png`, `writing-task1-1366-light.png`, `writing-task2-1366-light.png`, `listening-1366-light.png`, `speaking-1366-light.png`, `mobile-reading-390-light.png`)
- **After**: `docs/screenshots/cbt31/after/` (matching 7 light screenshots + `reading-p3-1366-dark.png`, `writing-task1-1366-dark.png`, `reading-p3-1366-uz.png`, `writing-task1-1366-uz.png`)
