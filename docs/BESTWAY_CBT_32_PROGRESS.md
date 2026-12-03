# BESTWAY CBT 3.2 — Progress Ledger

- **Branch**: `fix/bestway-cbt-3.1-layout` (authorized continuation of open PR #233 based on `origin/main` `3d7ad7671a9d9991ffd20affe98b98709598e296`, latest CBT 3.1 checkpoint `4eab16b02ccc1f3c16d59c70a0e15f9bda90c4b8`)
- **Current Phase**: Phase 5 — Accessibility, Performance and Real Browser QA (starting)
- **Last pushed checkpoint**: CBT 3.2 Phase 4 (Premium CBT Workspace & Exam Builder UX)

## Confirmed Root Causes (CBT 3.2 Audit)

1. **Smart Scroll & Restoration (`cbt-section-stepper.tsx`, `mock-runner.tsx`)**:
   - `jumpToQuestion` used a blind `setTimeout(50)` + raw `element.scrollIntoView({ block: "center" })`, which can scroll outer ancestors instead of only the active scrollable panel, lacks dynamic sticky audio/header/footer offset math, and does not persist/restore per-panel scroll positions across passage switches, notes/settings toggles, lightbox return, or authorized reloads.
2. **Highlighting & Notes (`cbt-annotated-text.tsx`, `objective-question-input.tsx`, `mock-runner.tsx`, `exam-workspace.ts`, `exam-notes-panel.tsx`)**:
   - `mock-runner.tsx` only passed `renderPrompt` for Listening questions — Reading questions, option labels, group instructions, and Writing task prompts were not highlightable.
   - `cbt-annotated-text.tsx` stored plain `string[]` phrases (`text.indexOf`), highlighting every repeated occurrence of a word and deleting all occurrences on click instead of interactive span-level controls.
   - Floating toolbar used `position: absolute` inside `containerRef`, clipping inside scroll containers and narrow question cards.
   - `exam-workspace.ts` omitted `blueHighlights` and range-anchored marks from server sync, silently dropping blue highlights across reloads.
   - Drag-selecting option text inside `<label>` wrappers could accidentally toggle radio/checkbox answers.
   - `ExamNotesPanel` lacked note editing, search, skill/passage filter, location labels, jump-to-location, and a non-obscuring desktop side-panel layout.
3. **Exam Builder Timing & Server Deadlines (`ListeningSectionPanel.tsx`, `SpeakingSectionPanel.tsx`, `OverviewPanel.tsx`, `mock-timing.ts`, `mock_authoring.py`, `mock_attempts.py`, `mock_catalog.py`)**:
   - `ListeningSectionPanel.tsx` showed a duration input but hardcoded `durationMinutes: undefined` on save.
   - `ielts_preset()` created Listening with `duration_minutes=None` instead of `30`; `mock_attempts.partial_skill_seconds` defaulted Listening to `40` min and Speaking to `15` min; `mock_catalog.section_minutes` defaulted Listening to `40` min and included `15` min for IELTS Speaking in `total_duration`.
   - `mock_attempts.skill_seconds` ignored explicit `durationMinutes` on Listening and always added `+120s` review (`32 min` fallback instead of standard `30 min`), and publication validation did not check if an IELTS Listening audio schedule exceeded the configured duration.
4. **Speaking Header Timer & Student Preview (`mock-runner.tsx`, `ReviewPanel.tsx`, `PreviewDialog.tsx`)**:
   - Standard IELTS Speaking fell back to `attempt.deadlineAt` (the Writing deadline), displaying an artificial overall timer (`02:27:47`) instead of honoring untimed overall Speaking (while keeping fixed classroom `overallDeadlineAt` caps).

## Phase Checklist

- [x] **Phase 1 — Smart Scroll Engine 2.0 (`c51a6b0`)**: Implemented `smart-scroll.ts` + `smart-scroll.spec.ts` (panel-scoped `scrollElementIntoViewSmart`, dynamic sticky audio/header/footer clearance, rAF `waitForElementById`, `(attemptId, contentVersion)`-scoped bounded scroll restoration), wired into `cbt-section-stepper.tsx` and `mock-runner.tsx` (94/94 Vitest + `tsc --noEmit` passing).
- [x] **Phase 2 — Highlight and Notes Intelligence 2.0 (`b24c2b4`)**: Exact offset-anchored single-occurrence highlights, viewport-clamped portal floating toolbar (`Yellow`/`Green`/`Pink`/`Blue`/`Underline`/`Note`/`Remove` + `Clear all` confirmation), interactive existing-mark controls, jump-to-annotation flash (`cbt-annotated-text.tsx`), server sync for `ranges` + `blueHighlights` + rich note metadata + anti-resurrection offline deletion sync (`exam-workspace.ts`), Reading/Listening question & option highlighting with drag-selection answer protection (`objective-question-input.tsx`, `mock-runner.tsx`), Notes 2.0 docked side panel with search/filter/plain-text edit/jump/sync state (`exam-notes-panel.tsx`), 185/185 Vitest + `tsc --noEmit` passing.
- [x] **Phase 3 — Exam Builder Timing System 2.0 (`5ab6324`)**: Single authoritative backend timing resolver (`exam_timing.py`) + frontend mirror (`mock-timing.ts`): standard IELTS `30 / 60 / 60 / null` (`150 min` subtotal excluding Speaking), explicit Listening duration persistence + audio-derived fallback, Listening schedule-fit publication validation (`mock_authoring.py` + `checks.ts`), `ExamTimingPanel.tsx` in `OverviewPanel.tsx` with one-click `Restore standard IELTS timing`, Multilevel timing preserved untouched (76/76 Django unit tests, 65/65 PG readiness, 35/35 PG deadline, 181/181 frontend Vitest + `tsc --noEmit`).
- [x] **Phase 4 — Premium CBT Workspace and Exam Builder UX**: Eliminated artificial Writing-derived overall timer on standard IELTS Speaking (preserving classroom `overallDeadlineAt` caps & Multilevel timers), wired `listening_duration_fit` clickable error jump in `ReviewPanel.tsx`, upgraded `PreviewDialog.tsx` with per-section timing readout and Desktop/`390px` Mobile viewport toggle (176/176 Vitest + `tsc --noEmit` passing).
- [ ] Phase 5 — Accessibility, Performance and Real Browser QA
- [ ] Phase 6 — Final Regression, PR #233 Update & Hosted CI Verification

## Exact Next Action
Restart Django server (to load `exam_timing.py`), rebuild production Next.js (`npm run build`), start production `next start`, run `scripts/browser-acceptance-51/cbt32-acceptance.js` + `cbt31-matrix.js`, capture and visually inspect all required screenshots under `docs/screenshots/cbt32/`.
