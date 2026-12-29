# BestWay Platform — Progress & Status Report

## Maqsad
BestWay / GRAND EDUCATION platformasining asosiy yo'nalishlari — Faqat Writing va Speaking modullaridan iborat mustaqil imtihonlarni blokerlarsiz o'tkazish (Standalone Writing & Speaking Exam), qog'ozdagi qo'lyozma insholarni rasmga olib yuklash (Multi-page Handwriting Image Upload + Vision OCR & AI Grader), ustoz tomonidan yakuniy bahoni tasdiqlash va qayta belgilash (Teacher Manual Override Engine), imtihon va guruh natijalarini rasmiy tahliliy formatlarda eksport qilish (Excel .xlsx & PDF ReportLab), imtihon va baholash interfeyslarini zamonaviy Dark Obsidian (`#0B0F17`) hamda Zumrad (`emerald-500/600`) uslubiga to'liq o'tkazish, 100% testlardan o'tkazish va Contabo VPS ga uzilishsiz (zero-downtime) deploy qilish.

---

## Bajarildi

### 101-BLOK: Post-PR #280 Full Audit, Teacher Finish-to-Export Flow, Live Room Handoff & Bug Closure (branch `fix/post-pr280-full-audit-and-bug-closure`)
- **Backend Bug Closure & Room-Scoped RBAC (`live_exam_service.py`, `entry_exam_grading.py`, `assessment_views.py`, `entry_exam_export.py`, 0 new migrations)**:
  - Replaced broken `from apps.core.models import LiveExamRoom` imports (non-existent model) with real `"LiveExamSession"` SQL helpers (`get_live_room_pin_for_id`, `teacher_hosts_live_room`, `hosted_live_room_pins`, `resolve_authorized_room_for_exam`), fixing `room_pin` persistence on both GE `evaluate-exam` and Entry Exam `entry-submit` as well as host-teacher RBAC for admin-imported exams.
  - Added full `?room=<roomId>` filtering across `GET /exams/:id/results`, `GET /exams/:id/results/export`, and `POST /exams/:id/results/finalize` with strict staff RBAC (403 for other teachers and students; 0 new migrations via existing `EntryExamAttempt.room_pin` + `LiveExamSession.pin`).
  - Added `summary.unfilteredTotal` so the `All (N)` review tab never drifts when filters change, and ensured `finalize_exam_attempt` + `bulk_finalize_exam_attempts` persist all recalculated score fields in `update_fields`.
- **Teacher Finish-to-Export Flow, Live Room Handoff & Frontend Fixes (`EntryExamResultsView.tsx`, `live-exam-room-panel.tsx`, `ExamResultsReview.tsx`, `GeneralEnglishExamRunner.tsx`, `EntryExamRunner.tsx`, `route.ts`, `entry-results/page.tsx`, `en.json`, `uz.json`)**:
  - Tracked dirty item overrides per attempt in `EntryExamResultsView.tsx` so `Finish & Finalize` (single-row, in-panel, or bulk) automatically saves pending edits atomically first and aborts with an inline `role="alert"` error if validation or save fails (zero silent edit drops).
  - Added instant **`Results Ready` / `Natijalar tayyor`** modal right after single-row or bulk `Finish & Finalize` with final score, original->final delta, timestamp, lock confirmation, and 1-click authenticated `.xlsx`/`.pdf` download buttons.
  - Added closed-room **`Review Grades & Export Results`** (`Baholarni ko‘rib yakunlash`) handoff banner in `LiveExamRoomPanel` linking to `/exam-builder/<examId>/entry-results?room=<roomId>` without auto-finalizing student grades.
  - Fixed empty finalized green box before finalization in `ExamResultsReview.tsx`, multi-gap array formatting and status->percent sync in `EntryExamResultsView.tsx`, binary export proxy `Content-Length` + 30s timeout in `route.ts`, and visibility-aware student final-view sync in `GeneralEnglishExamRunner.tsx` and `EntryExamRunner.tsx`.
- **Verification**:
  - Backend: `manage.py check --settings=config.settings.test` (0 issues), `makemigrations --check --dry-run` (0 new migrations), `pytest` (targeted suites + new Live Room RBAC & room-scope test) — **36 passed**.
  - Frontend: `npx tsc --noEmit` (0 errors), `npm run lint` (0 errors), `npm test` — **213/213** test files, **1,412/1,412** tests passed (including EN/UZ parity, hardcoded-text, design-system, SEO, Finish-to-Export, and Live Room handoff tests), `npm run build` — **104/104** static pages built cleanly.

### 100-BLOK: GE Grading Fixes #1–#5, Appeals, Teacher Override, Finalize & Excel/PDF Exports (PR #280, branch `feat/ge-grading-fixes-appeals-override-and-export`)
- **M1 — Grading Fixes #1–#5 (`general_english_checker.py`, `entry_exam_grading.py`, `fix_exam_item_53.py`)**:
  - Added `gradedBy` (`ai` | `fallback` | `auto` | `teacher`), numeric `score`/`scorePercent`, strict numeric/percentage/fraction/year verification (capping contradictions even if AI scores high), upgraded fallback matcher (boilerplate, curated synonyms, omissions, future tense), and #53 dangling comparison fix + `fix_exam_item_53` management command (dry-run default). Merged cleanly with `#279` JSON mode & non-blocking 18s batch deadline.
- **M2 — Additive Migration & RBAC Appeals/Override/Finalize API (`0043_entry_exam_appeals_review_state`, `assessment_views.py`, `urls.py`, `entry_exam_grading.py`)**:
  - Persists GE exam submissions as `EntryExamAttempt`; adds student appeals (`POST /exams/:examId/attempts/:attemptId/appeals`), teacher overrides (`PATCH /exams/:examId/attempts/:attemptId/override`), per-attempt finalize/reopen (`POST .../finalize`), and bulk finalize (`POST /exams/:examId/results/finalize`) with strict RBAC. Updated `tests/test_migration_graph.py` leaf assertion to `0043_entry_exam_appeals_review_state`.
- **M3 — Excel & UTF-8 PDF Exports (`entry_exam_export.py`, `assets/fonts/DejaVuSans*.ttf`)**:
  - 2-sheet Excel (`.xlsx`, Summary + Detailed Answers & Audit with formula neutralization) and ReportLab PDF (`.pdf`, bundled DejaVuSans fonts) for both single attempts and exam-wide results.
- **M4 — Frontend UI, Runners, Types & EN/UZ i18n (`ExamResultsReview.tsx`, `EntryExamResultsView.tsx`, `GeneralEnglishExamRunner.tsx`, `EntryExamRunner.tsx`, `general-english-checker.ts`, `entry-exam.ts`, `en.json`, `uz.json`)**:
  - Completed EN/UZ i18n parity for all `generalEnglish` review/appeal keys and `entryExamResults` review/finalize/export keys.
  - Completed `EntryExamResultsView.tsx` with review filter tabs (`All`, `Pending Appeals`, `Fallback`, `Finalized`), GE score columns (`Grammar`/`Reading`/`Writing`), expandable review/override panel covering all parts (`grammar`/`reading`/`writing`/`partA`–`partD`), appeal resolution, per-row + bulk `Finish & Finalize`, and per-row + exam-wide Excel/PDF proxy export links.
  - Aligned TS types (zero `any` casts) and wired `GeneralEnglishExamRunner` + `EntryExamRunner` with `gradedBy`, `scorePercent`, `onAppeal`, `finalized`, and authenticated `/api/backend/.../export?format=pdf` links (fixed `rules-of-hooks` ordering).
- **M5 — Verification**:
  - Backend: `manage.py check --settings=config.settings.test` (0 issues), `makemigrations --check --dry-run` (No changes detected), `pytest` — 1,978 passed + `test_migration_graph.py` 3/3 passed after updating leaf assertion (3 Windows WSL bash-stub failures on Linux deploy-script tests to be confirmed in Ubuntu CI).
  - Frontend: `npx tsc --noEmit` (0 errors), `npm run lint` (0 errors), `npm test` — **212/212** files, **1,408/1,408** tests passed (including new `EntryExamResultsView.spec.ts` and expanded `ExamResultsReview.spec.ts`), `npm run build` — **104/104** static pages built (Next.js 16.4.6).

### 99-BLOK: Fix General English `502` Submit Timeouts, Batch AI Grading & Worker Idle Backoff (branch `fix/ge-evaluate-502-batch-timeouts-and-worker-poll`)
- **Root Cause**: `Entry Exam for IELTS Group (Fundamental → IELTS)` (`f189c232-7214-47da-ae94-508e4d6666d1`) `general_english_exam_v1` formatida (`grammar: 40`, `reading`, `writing: 30`) saqlanganligi sababli `POST /general-english/evaluate-exam` ga yuboriladi. Eski kod 30 ta tarjima savolini ketma-ket OpenRouter (`timeout=12s`, 3 tagacha model) orqali tekshirgani uchun ~45–90s olardi; Next.js proxy esa default `8000 ms` da `502` qaytarib, atigi `2×2=4` Gunicorn oqimini bloklab qo'yar edi.
- **Backend Batch Translation Grading & Idempotency (`general_english_checker.py`, `assessment_views.py`)**:
  - Bo'sh, 1 belgili/harfsiz va aniq reference/yuqori o'xshashlik (`>= 0.85`) javoblari AI chaqirmasdan darhol deterministic baholanadi.
  - Qolgan javoblar 10 tadan batch JSON prompt (maksimum 3 concurrent so'rov, `response_format={"type":"json_object"}`, `<think>`/prose strip, `reasoning.enabled=false` DeepSeek uchun) bilan, per-call `10s` timeout va `pool.shutdown(wait=False, cancel_futures=True)` qattiq `18s` wall-clock byudjet bilan tekshiriladi; xato/timeout/byudjet tugagan itemlar deterministic fallback oladi.
  - `general_english_evaluate_exam_view` ga 20s TTL idempotency cache va in-process single-flight lock qo'shildi.
- **Worker Idle Backoff (`assessment_worker.py`)**:
  - Bo'sh navbatda `ThreadPoolExecutor` ochmasdan oldin `_has_due_assessment_jobs()` tekshiruvi qo'shildi va `run()` ga `2s -> 5s` xavfsiz idle backoff kiritildi (`AssessmentJob` seq_scan yuklamasini kamaytirish uchun, 0 migratsiya).
- **Timeout Chain & Frontend Draft Persistence (`route.ts`, `docker-compose.yml`, `GeneralEnglishExamPageView.tsx`, `GeneralEnglishExamRunner.tsx`, `en.json`, `uz.json`)**:
  - Next.js proxy `/general-english/evaluate-exam` va `/exams/:id/entry-submit` uchun `45_000 ms` timeout oldi (default `8_000 ms` o'zgarmadi); Gunicorn `--workers 3 --threads 4 --timeout 90` (`mem_limit: 1536m`) ga ko'tarildi (`45s < 90s <= 600s` Nginx).
  - `localStorage` draft `examId + userId` bo'yicha ajratildi; `502`/network xato chiqqanda draft o'chirilmaydi, `Retry Submit` banneri chiqadi va draft faqat `200` javobdan keyin tozalanadi.

### 98-BLOK: Closed PIN-Only Live Exam Room Access for Draft General English & Entry Exams (branch `fix/live-room-draft-exam-access`)
- **Backend — Room-Verified Draft Exam Access (`live_exam_service.py`, `general_english_checker.py`, `assessment_views.py`, `entry_exam_grading.py`)**:
  - `GET /v1/general-english/exams/<exam_id>?room=<room_id>` endpointi qo‘shildi (`PATCH`/`DELETE` qat’iy staff RBAC bilan saqlangan): nashr qilinmagan (`Draft`) General English va IELTS Entry Exam imtihonlari `/mock` ro‘yxatidan hamda xonasiz/boshqa xonadagi/yopilgan xonadagi talabalardan `404` bilan yashirin qoladi, lekin faol yopilmagan Live Exam Room ga autentifikatsiyalangan ishtirokchi sifatida qo‘shilgan talabaga (`LiveExamParticipant` + `LiveExamSession` tekshiruvi, faqat `pin` ga ishonmaydi, javob/izohlarni to‘liq olib tashlaydi) `200` bilan beriladi va `roomId` orqali topshirishga ruxsat beriladi; yopilgan xona uchun aniq `404 LIVE_ROOM_CLOSED` qaytariladi (**0 ta DB migratsiya**, VULN-5 minimal pre-join PIN metama’lumotlari saqlangan).
- **Frontend — Room Forwarding, Specific Closed-Room Errors & Staff Draft Hint (`GeneralEnglishExamPageView.tsx`, `live-exam-room-panel.tsx`, `ExamBuilderList.tsx`, `en.json`, `uz.json`)**:
  - `GeneralEnglishExamPageView` endi ro‘yxat o‘rniga `GET /general-english/exams/<id>?room=<roomId>` ni chaqiradi, `GeneralEnglishExamRunner` va `EntryExamRunner` esa topshirishda `roomId` ni uzatadi; yopilgan yoki o‘chirilgan jonli xona uchun umumiy `"Exam not found or no longer published."` o‘rniga aniq EN/UZ xabarlar chiqariladi.
  - O‘qituvchi/admin interfeysida (`LiveExamRoomPanel` va `ExamBuilderList`) `Draft` imtihonlar uchun ixcham **`PIN-only (Draft)`** / **`Faqat PIN (Qoralama)`** nishon va izohi qo‘shildi.
- **Testlar va Tekshiruvlar (`test_staff_ge_live_room_and_review.py`, `GeneralEnglishLaunch.spec.ts`)**:
  - Backend: `manage.py makemigrations --check --dry-run --settings=config.settings.test` (**0 migratsiya**); `pytest` (xonasiz `404`, faqat PIN bilan `404`, qo‘shilgan faol xonada `200` + submit, boshqa xonada `404`, yopilgan xonada `404 LIVE_ROOM_CLOSED` + xavfsizlik suitlari) — **67/67 passed**.
  - Frontend: `GeneralEnglishLaunch.spec.ts` ga `?room=` uzatish, `roomId` submit va `LIVE_ROOM_CLOSED` xato testlari qo‘shildi; `npx tsc --noEmit` (**0 errors**), `npm run lint` (**0 errors**), `npm test` — **211/211** test fayl, **1,401/1,401** test passed.

### 97-BLOK: BestWay Green & White Motion-Graphics UI, Local Offline Fonts & Technical SEO (branch `feat/bestway-premium-green-white-ui-local-fonts-and-seo`)
- **Milestone 1 — Concise `BestWay` Brand, 100% Local Offline Fonts & Green/White Semantic Tokens (`globals.css`, `layout.tsx`, `landing-fonts.ts`, `config.ts`, `en.json`, `uz.json`, `src/app/fonts/*.woff2`)**:
  - Barcha brend yozuvlari, sarlavha shablonlari (`%s | BestWay`), header/footer/eyebrow, metadata va JSON-LD qisqa **`BestWay`** ga keltirildi (`"Education"` olib tashlandi; qanotli emblem saqlandi).
  - 4 ta lokal `.woff2` shrift (`inter-latin-wght-normal.woff2`, `jetbrains-mono-latin-wght-normal.woff2`, `bricolage-grotesque-latin-wght-normal.woff2`, `manrope-latin-wght-normal.woff2` — jami 160 KB) `frontend/src/app/fonts/` ga joylashtirildi va `next/font/local` (`display: "swap"`, `preload: true`) orqali ulandi (`fonts.googleapis.com` / `fonts.gstatic.com` / `next/font/google` = **0 hit**; O‘zbekcha `o‘`/`g‘`/`ʻ` va kirill qamrovi bilan).
  - Light (Pure White + Emerald) va Dark (Deep Obsidian-Emerald) tokenlari WCAG AA kontrastlari bilan yangilandi; `font-size-adjust: from-font`, `.bw-ambient-surface`, `.bw-card-interactive`, `.bw-shimmer`, `.bw-radar-ring` qo‘shildi.
- **Milestone 2 — Motion Graphics Primitives (`src/components/motion/`)**:
  - `motion` (`LazyMotion` + `domAnimation`, `<MotionConfig reducedMotion="user">`) asosida 12 ta qayta foydalaniladigan primitiv yaratildi: `motion-tokens.ts`, `MotionProvider`, `Reveal`, `StaggerGroup`/`StaggerItem`, `AnimatedNumber`, `CircularProgressRing`, `AnimatedProgressBar`, `SurfaceCard`, `SharedTabPill`, `RadarPulseDot`, `PageTransition`.
- **Milestone 3 — Ecosystem-Wide UI/UX Polish (`hero.tsx`, `hero-exam-preview.tsx`, `courses.tsx`, `mock-exams.tsx`, `platform.tsx`, `faq.tsx`, `site-header.tsx`, `site-footer.tsx`, `app-sidebar.tsx`, `sidebar-sections.tsx`, `theme-toggle.tsx`, `mock-exams-view.tsx`, `live-exam-room-panel.tsx`, `ExamResultsReview.tsx`, `weak-areas-analytics-card.tsx`, `ExamBuilderList.tsx`, `GeneralEnglishExamRunner.tsx`, `EntryExamRunner.tsx`, `isolated-exam-timer.tsx`)**:
  - Landing sahifasiga interaktiv CBT `HeroExamPreview`, 4 ta yo‘nalish (`IELTS`, `Multi-Level (CEFR)`, `Digital SAT`, `General English`) staggered kartalari, smooth FAQ akkordeoni va Green/White `BestWay` footer qo‘shildi.
  - App shell (`SharedTabPill` active nav, Sun/Moon morph, opacity-only `PageTransition`), `/mock` 4-track sliding switcher + `AnimatePresence` grid + shimmer skeleton, Live Exam Room `RadarPulseDot` + mono PIN + initsial chiplar (`+N`) + `0/5` anti-cheat badge, Results/Analytics (`CircularProgressRing` C1–C8 halqalari, `AnimatedNumber`, `scaleX` barlar) va `/exam-builder` `SharedTabPill` status tablari yangilandi; faol imtihon runnerlari chalg‘itmas va `animate-pulse` siz qoldirildi.
- **Milestone 4 & 5 — Technical SEO, Structured Data & Verification (`structured-data.ts`, `opengraph-image.tsx`, `sitemap.ts`, `robots.ts`, `motion-primitives.spec.tsx`, `seo.spec.ts`)**:
  - Offline kodda generatsiya qilingan `opengraph-image.tsx`, faqat ochiq EN/UZ sahifalarni o‘z ichiga olgan `sitemap.ts` (`x-default` bilan), barcha yopiq/autentifikatsiya/imtihon marshrutlarini yopuvchi `robots.ts`, `(app)`/`(auth)`/`(fullscreen)` layoutlarda `noindex, nofollow`, hamda `WebSite` + `EducationalOrganization` + ko‘rinadigan FAQ ga mos `FAQPage` JSON-LD qo‘shildi (**0 ta backend/DB o‘zgarishi**).
  - Tekshiruvlar: `npx tsc --noEmit` (**0 errors**), `npm run lint` (**0 errors**), `npm test` (**211/211 fayl, 1,399/1,399 test passed**), `npm run build` (**104/104 static pages, Next.js 16.4.6 muvaffaqiyatli**).

### 96-BLOK: Unified Staff Control Flow, Live Exam Room (PIN) for General English, `/exam-builder` Row Parity & Clean Results Review (branch `feat/staff-ge-live-room-builder-parity-and-review-polish`)
- **Milestone 1 — Staff Role Separation on `/mock` & Live Exam Room (PIN) for General English / IELTS Entry Exam (`live_exam_service.py`, `assessment_views.py`, `entry_exam_grading.py`, `live-exam-room-panel.tsx`, `live-exam-pin-card.tsx`, `mock-exams-view.tsx`, `GeneralEnglishExamPageView.tsx`, `GeneralEnglishExamRunner.tsx`, `EntryExamRunner.tsx`, `use-mock.ts`, `types.ts`)**:
  - `teacher`, `admin` va `super_admin` rollari uchun `/mock?track=general_english` kartochkalaridan talabaning `Start Proctored Exam` / `Start Entry Exam` tugmalari olib tashlanib, o‘rniga **`Create Live Room (PIN)`** (darhol Live Exam Room yaratishda shu imtihonni oldindan tanlab ochadi), **`Results`** (`/exam-builder/<id>/entry-results`) va proktoring/lockout siz **`Preview`** (`/mock/general-english/<id>?preview=1`) qo‘yildi; qisqartirilgan `Part 3: Writing (UZ...` chipi `Part 3: Writing` ga tozalandi.
  - `live_exam_service.py` to‘liq `general_english` va `ielts_entry_exam` xonalarini qo‘llab-quvvatlaydi: 6 xonali PIN yaratish, `lock_room` / `unlock_room` / `start_exam` / `close`, talabalar ro‘yxati, real-time anti-cheat qoidabuzarlik uzatish (`record_ge_violation_for_live_room`) hamda qoralama (`Draft`) imtihonlarni talabalardan `404` / filtr orqali qat’iy yopish (**0 ta DB migratsiya**).
- **Milestone 2 — `/exam-builder` Row Parity, Singular `Draft` Badge & Duplicate Delete Fix (`ExamBuilderList.tsx`, `en.json`, `uz.json`)**:
  - General English / Entry Exam qatorlari IELTS va Digital SAT bilan to‘liq tenglashtirildi: `Publish`/`Unpublish`, `Results`, `Live Room (PIN)`, `Preview`, `Download JSON` va RBAC-himoyalangan `Delete`; uzun sarlavhalarga `title` tooltip + 1366×768 uchun `line-clamp-2` o‘ralishi qo‘shildi.
  - Mock qatorlari (jumladan Digital SAT) ostidagi ortiqcha/takroriy qizil o‘chirish tugmasi bartaraf etildi va qoralama nishoni ko‘plikdagi `"Drafts"` (`tabDrafts`) o‘rniga birlikdagi **`"Draft"`** (`"Qoralama"`) ga tuzatildi.
- **Milestone 3 — General English / Entry Exam Results Deduplication, `C1–C8` Topic Breakdown & Auto-Submit Banner Fix (`general_english_checker.py`, `entry_exam_grading.py`, `general-english-checker.ts`, `entry-exam.ts`, `ExamResultsReview.tsx`, `GeneralEnglishExamRunner.tsx`, `EntryExamRunner.tsx`)**:
  - Bo‘sh tarjimalar uchun backend qisqa `"No translation entered."` va `unanswered` holatini qaytaradi — `Model answer: '...'` va ikki nuqta (`'.`) qo‘shilmaydi; noto‘g‘ri/qisman tarjima izohlari `modelTranslation` ni takrorlamaydi.
  - `ExamResultsReview.tsx` ichida Part 1/2 uchun **`Correct answer`** (`To‘g‘ri javob`), Part 3 tarjima uchun **`Model translation`** (`Namunaviy tarjima`), bir nechta to‘g‘ri javoblarni toza ko‘rsatish, bo‘sh javoblar uchun neytral **`Unanswered`** (`Javob berilmagan`) nishoni, `[C1..C8]` / `[Task 1/2 — N]` teglarini ajratib olib bosiladigan **`C1–C8` Grammar Topic Accuracy Breakdown** paneli, aqlli standart filtr (`Incorrect` → `Unanswered` → `All`) va ixcham yonma-yon javob kartochkalari joriy qilindi.
  - Avtomatik topshirish qizil banneridagi `"reached."` so‘zida global `::selection` tufayli yashil fon chiqib qolish xatosi bartaraf etildi (`select-none selection:bg-danger/15` + avto-topshirishda `window.getSelection()?.removeAllRanges()`).
- **Milestone 4 — Regression Testlar va Tekshiruvlar (`test_staff_ge_live_room_and_review.py`, `mock-exams-view.spec.ts`, `ExamBuilderList.table.spec.ts`, `ExamResultsReview.spec.ts`)**:
  - Backend: `manage.py makemigrations --check --dry-run --settings=config.settings.test` (`No changes detected`, **0 migratsiya**); `pytest` (barcha tegishli to‘plamlar + yangi regression testlar) — **26/26 passed**.
  - Frontend: `npx tsc --noEmit` (**0 errors**), `npm run lint` (**0 errors**), `npm test` — **210/210** test fayl, **1,394/1,394** test passed (`messages-parity.spec.ts`, `no-hardcoded-ui-text.spec.ts`, `design-system.spec.ts` 100% yashil).

### 95-BLOK: Complete Full-Platform Audit, Bug Closure & Stability Polish (branch `fix/bestway-full-platform-audit-and-stabilization`)
- **Phase 2 — Exam Engine, Anti-Cheat & All 4 Tracks (`legacy_tests.py`, `cd_exam_views.py`, `live_exam_guard.py`, `mock_support.py`, `mock_certificate.py`, `exam-locker.tsx`, `listening-engine.tsx`, `route.ts`, `exam-draft-sync.ts`, `isolated-exam-timer.tsx`, `EntryExamRunner.tsx`, `GeneralEnglishExamRunner.tsx`, `mock-runner.tsx`, `mock-result-view.tsx`, `exam-launcher-modal.tsx`, `mock-exams-view.tsx`, `desmos-calculator-drawer.tsx`, `proxy.ts`)**:
  - **Answer/Hint Leak Closure**: Legacy `/tests/<id>` va `/tests/<id>/start` payloadlaridan `examSpec`, `hint` va `explanation` maydonlari olib tashlandi hamda nofaol testlar talabalar uchun yopildi; `cd_exam_views._without_answer_metadata()` ro‘yxati (`hint`, `expectedAnswers`, `modelAnswer`, `referenceAnswers`, `rationale`, `rubric`) to‘liq kengaytirildi.
  - **Anti-Cheat & Digital SAT Guard**: `live_exam_guard.py` endi Digital SAT ko‘nikmalari (`rw_module_1/2`, `math_module_1/2`), `view_source_attempt`/`print_attempt` hodisalari va `admin`/`super_admin` nazoratchilarni qabul qiladi; `ExamLocker` ichida `StrictPreflightGate`/`StrictBlurCurtain` fullscreen tekshiruvi qat’iylashtirildi, `strictV2` da `Ctrl/Cmd+P` bloklandi va ikki karra `/cheat` hisoblash bartaraf etildi.
  - **Listening Audio, Resilience & SAT**: Next.js proxy (`/api/backend/[...path]/route.ts`) barcha audio endpointlarni `isStream` sifatida 600s timeout va `Content-Length` bilan uzatadi (`HEAD` qo‘shildi); `UnifiedListeningExamBar` Retry tugmasi va `PlainListeningAudio` playback uzilishi tuzatildi; `exam-draft-sync.ts` pre-submit poygasi va `IsolatedCountdownTimer` React purity tuzatildi; `EntryExamRunner`/`GeneralEnglishExamRunner` tarmoq xatosida qoralamani o‘chirmaydi; Digital SAT PDF sertifikati (`mock_certificate.py`), SAT analytics (`program="SAT"`) va `proxy.ts` (`/vocabulary`, `/bamboozle`, `/exam-track`, `/simulator`) himoyasi yakunlandi.
- **Phase 3 — AI Grading, `assessment-worker`, Teacher Overrides & Bulk Exports (`openrouter_free.py`, `writing_grading.py`, `assessment_providers.py`, `assessment_worker.py`, `assessment.py`, `speaking_grading.py`, `entry_exam_grading.py`, `entry_exam_export.py`, `group_exam_export.py`, `group_report.py`, `vocabulary_service.py`, `vocab_battle.py`, `group_report_views.py`, `exam_report_views.py`, `vocabulary_views.py`, `vocab_battle_views.py`, `teacher-evaluation-dialog.tsx`, `EntryExamResultsView.tsx`)**:
  - `openrouter_free.normalize_ielts_result` dagi nested `criteria` `KeyError` halokati tuzatildi va IELTS Writing promptiga `upgradedVocabulary`, `topic_relevance`, `category` qo‘shildi; `writing_grading._build_validated_result` endi IELTS `gra`/`lr` izohlarini va `topic_relevance` ni saqlaydi; `assessment_providers` markdown-fenced JSON ni tozalaydi va `free_chain` fallback ni davom ettiradi.
  - `entry_exam_grading` workerda lease tekshiruvi + `select_for_update` (ustoz tahririni saqlab qolish), 3 urinishlik retry chegarasi, `NULL` lease tiklash va guruh a’zoligi tekshiruvi qo‘shildi.
  - **Teacher Override & Exports**: `assessment.teacher_grade_attempt` Speaking baholanganda `section_bands['writing']` ni `None` qilib o‘chirib yuborish xatosi tuzatildi; `speaking_grading` da ustoz izohi ustuvorligi tiklandi; `entry_exam_export` da 0 guruhli o‘qituvchi barcha natijalarni ko‘rib qolish RBAC teshigi yopildi; `group_exam_export` dagi `StudentProfile` `NameError` va PDF imzo Y-koordinatasi (`110pt`) tuzatildi; `group_report.py` ga `sat` shkalasi qo‘shildi; barcha `.xlsx` eksportlarga formula-injection himoyasi va binary DRF renderer + `Cache-Control: private, no-store` qo‘shildi.
- **Phase 4 & 5 — Exam Builder, Homework, Vocabulary, Chat, RBAC & UI Polish (`JsonImportDialog.tsx`, `ExamBuilderList.tsx`, `general_english_checker.py`, `vocabulary_homework.py`, `VocabularyQuizRunner.tsx`, `classroom-invitation.tsx`, `student-dashboard.tsx`, `homework-results.tsx`, `chat_service.py`, `assessment_views.py`, `views.py`, `parent_views.py`, `lms_views.py`, `VocabBattlePlayer.tsx`, `StrictErrorBoundary.tsx`)**:
  - Entry Exam importida `passingScorePercent`/`strictProctoring` saqlanishi, General English/Entry Exam o‘qituvchi egaligi + yetim urinishlarni tozalash, `POST /users` va `POST /parents/send-weekly-digest` RBAC, `chat_service` `DISTINCT ON` optimizatsiyasi + read-only admin DM ko‘ruvi, `live_monitoring` N+1 bartarafi, O‘zbekcha guruh taklif havolasi (404 tuzatishi), `VocabBattlePlayer` C/D variantlari qirqilmasligi, `EntryExamResultsView` qo‘shaloq scrollbarni olib tashlash va `StrictErrorBoundary` semantik tokenlariga o‘tish bajarildi (**0 ta DB migratsiya**).
- **Phase 6 — Regression Testlar va To‘liq Tekshiruv (`test_full_platform_audit_regressions.py`, `full-platform-audit.spec.ts`)**:
  - Backend: `manage.py check --settings=config.settings.test` (**0 issues**), `manage.py makemigrations --check --dry-run --settings=config.settings.test` (`No changes detected`, **0 migratsiya**), `pytest` — **1,985 passed** (0 failed, 359 subtests passed; yangi 14 ta regression test bilan).
  - Frontend: `npx tsc --noEmit` (**0 errors**), `npm run lint` (**0 errors**), `npm test` — **209/209** test fayl, **1,388/1,388** test passed (`messages-parity.spec.ts`, `no-hardcoded-ui-text.spec.ts`, `design-system.spec.ts`, `full-platform-audit.spec.ts` 100% yashil), `npm run build` (**Next.js 16.4.6 production build muvaffaqiyatli**).

### 94-BLOK: General English & Entry Exam — Strict Fullscreen Lockdown Anti-Cheat, Zero Exam Hints & 2x Better UX (branch `feat/general-english-strict-anticheat-and-2x-ux`)
- **Backend — Zero Hints & Forced Max-Violation Alerts (`entry_exam.py`, `general_english_checker.py`, `anticheat_notifications.py`, `assessment_views.py`)**:
  - `_strip_exam_answers` va `strip_entry_exam_answers` talabaga qaytadigan General English hamda IELTS Entry Exam payloadlaridan barcha `hint`, `explanation` va javob kalitlarini to‘liq olib tashlaydi (DevTools/Network orqali ko‘rib bo‘lmaydi); o‘qituvchi va `/exam-builder` uchun to‘liq spec saqlanadi (**0 ta DB migratsiya**).
  - `POST /v1/general-english/violation` endi `autoSubmitted` / `maxViolations` holatini qayd etadi, maksimal qoidabuzarlik limitiga yetilganda 15 soniyalik throttlingni chetlab o‘tib o‘qituvchiga darhol bildirishnoma yuboradi hamda `anticheat_notifications.VIOLATION_LABELS` ga barcha yangi shortcut/navigatsiya/avto-topshirish turlari qo‘shildi.
- **Frontend — True Strict Fullscreen Lockdown Anti-Cheat (`exam-locker.tsx`, `GeneralEnglishExamRunner.tsx`, `EntryExamRunner.tsx`, `GeneralEnglishExamPageView.tsx`, `en.json`, `uz.json`)**:
  - Faol imtihon paytida **`← Back to Exams`** havolasi butunlay olib tashlandi (faqat boshlashdan oldin, xatolikda yoki topshirilgandan keyin ko‘rinadi).
  - `ExamLocker` ichida qat’iy `clientLockdown` rejimi qo‘shildi: to‘liq ekran majburiyati, `fullscreenchange` / `visibilitychange` / `blur` hodisalarida butun imtihon ekranini lahzada xiralashtirib yopuvchi bloklovchi oynacha (**"Exam Paused — Return to Fullscreen to Continue"**), `maxViolations = 5` (sozlanadigan) qattiq limit va limit oshganda **avtomatik topshirish + ustozga signal**.
  - To‘liq kiritish va klaviatura blokirovkasi (`copy`, `cut`, `paste`, `contextmenu`, `dragstart`, `drop`, javob maydonlaridan tashqarida `selectstart`, `Ctrl/Cmd+C/V/X/U/P`, `F12`, `Ctrl+Shift+I/J/C`) hamda `beforeunload` + brauzer Back tugmasi (`popstate`) himoyasi joriy qilindi; imtihon vaqtida barcha `hint` matnlari UI dan butunlay olib tashlandi.
- **Frontend — 2x Better Exam & Results UX (`ExamQuestionNavigator.tsx`, `ExamResultsReview.tsx`, `GeneralEnglishExamRunner.tsx`, `EntryExamRunner.tsx`, `design-system.spec.ts`, `no-hardcoded-ui-text.spec.ts`)**:
  - Yuqori qismga taymer, progress bar, sinxronizatsiya nishoni, qoidabuzarlik hisoblagichi (`0/5`), Palitra tugmasi va Topshirish tugmasi bilan **sticky sarlavha** hamda barcha qismlar bo‘ylab javob berilgan/javobsiz holati va bir bosishda o‘tish imkoniga ega yig‘iluvchi **Question Navigator (`1..75`)** palitrasi qo‘shildi.
  - Natijalar sahifasiga Light & Dark semantik tokenlar va to‘liq EN/UZ i18n pariteti bilan **All / Incorrect / Correct** filtrli to‘liq tahlil qo‘shildi: General English uchun **Part 1 (Grammar)**, **Part 2 (Reading)**, **Part 3 (Translation AI Review)** va Entry Exam uchun **Part A–D** (namuna javoblar, tushuntirishlar va xato ajratkichlari bilan).
- **Testlar va Tekshiruvlar**:
  - Backend: `manage.py makemigrations --check --dry-run --settings=config.settings.test` (`No changes detected`, **0 migratsiya**); `pytest tests/test_general_english_and_anticheat_alerts.py tests/test_entry_exam_and_ielts_writing.py` — **11/11 passed**.
  - Frontend: kengaytirilgan `GeneralEnglishExam.spec.ts` va `GeneralEnglishLaunch.spec.ts`; `npx tsc --noEmit` (**0 errors**), `npm run lint` (**0 errors**), `npm test` — **208/208** test fayl, **1,381/1,381** test passed.

### 93-BLOK: Exam Engine Resilience (Offline-Safe Autosave & Instant Resume), Timer-Isolated Performance & Weak-Area Analytics (branch `feat/exam-engine-resilience-performance-and-analytics`)
- **Milestone 1 — Offline-Safe Autosave, Sync Indicator & Instant Resume (`exam-draft-sync.ts`, `exam-sync-pill.tsx`, `isolated-exam-timer.tsx`, `mock-runner.tsx`, `sat-bluebook-runner.tsx`, `GeneralEnglishExamRunner.tsx`, `EntryExamRunner.tsx`, `en.json`, `uz.json`)**:
  - `localStorage` ga asoslangan umumiy qoralama saqlash va sinxronlash utili (`bw_exam_draft_v1:<scopeKey>`) yaratilib, barcha 4 imtihon runneriga (`MockRunner`, `SatBluebookRunner`, `GeneralEnglishExamRunner`, `EntryExamRunner`) ulandi: har bir javob o‘zgarishi **0ms** da lokal saqlanadi, oflayn holatda `ExamSyncPill` (**Offline — saved locally** / **Oflayn — lokal saqlandi**) ko‘rsatiladi, internet qaytganda (`online` hodisasi) kutayotgan javoblar darhol backendga yuborilib **Synced** holatiga o‘tadi, tarmoq xatosida esa eksponensial qayta urinish (exponential backoff) ishlaydi.
  - Talabaning joriy bo‘lim / qism / savol indeksi lokal saqlanadi va sahifa yangilanganda aynan oxirgi ishlanayotgan savoldan davom etadi; 5 daqiqa va 1 daqiqa qolganda ogohlantirishlar beriladi, vaqt tugaganda esa barcha saqlanmagan lokal javoblar avval flush qilinib keyin xavfsiz auto-submit bajariladi.
- **Milestone 2 — Zero-Lag Runner Performance & Backend Query Optimization (`isolated-exam-timer.tsx`, `mock-runner.tsx`, `sat-bluebook-runner.tsx`, `listening-engine.tsx`, `mock_attempts.py`, `mock_submissions.py`, `mock_grading.py`)**:
  - Har soniyalik taymer holati `IsolatedDeadlineTimer` va `IsolatedCountdownTimer` komponentlariga ajratildi hamda `SatBluebookRunner` `React.memo` bilan o‘raldi — endi taymer urishi savollar ro‘yxatini qayta render qilmaydi; Listening imtihonida keyingi qism audiosi `preload="metadata"` orqali fonda oldindan yuklanadi.
  - Backendda `mock_attempts.save_answers()` ichidagi N+1 `upsert_answer` tsikli yagona `SELECT` + `bulk_create` + `bulk_update` paketiga (O(1) so‘rovlar), `media_phase()` yagona `group_id__in` so‘roviga, `mock_submissions.band_tables()` esa 3 ta alohida `Setting` so‘rovidan 1 ta `key__in` so‘roviga tushirildi; `mock_grading.grade()` va `submit()` ommaviy `bulk_update` bilan optimallashtirildi (**0 ta DB migratsiya**).
- **Milestone 3 — Student Weak-Area Analytics & 1-Click Mistake Drill (`student_exam_analytics.py`, `assessment_views.py`, `urls.py`, `weak-areas-analytics-card.tsx`, `profile-view.tsx`, `student-dashboard.tsx`, `results/page.tsx`, `proxy.ts`, `design-system.spec.ts`)**:
  - Nol migratsiya va qat’iy **2 ta SQL so‘rov** (nol N+1) bilan yakunlangan Mock (IELTS, Multilevel, Digital SAT) hamda IELTS Entry Exam urinishlarini savol turi/ko‘nikma kesimida (`TFNG`, `Matching Headings`, `Gap Fill`, `SAT Math`, `Grammar`, `Translation` va h.k.) jamlaydigan `GET /v1/student/exam-analytics` endpointi qo‘shildi.
  - `/results` (yangi himoyalangan route), `/profile` va `/dashboard` (ixcham ko‘rinishda) sahifalariga Light & Dark semantik tokenli **"Weakest Areas & Next Step"** kartochkasi joylandi: eng zaif 3 savol turi, aniqlik chiziqlari va bir bosishda xatolarni ko‘rib chiqish (**Review / Retry Mistakes** → `/mock/attempt/<id>?review=mistakes` yoki `/mock/general-english/<examId>`) tugmasi bilan.
- **Milestone 4 — Regression Testlar va Tekshiruvlar**:
  - Backend: `python3 manage.py makemigrations --check --dry-run --settings=config.settings.test` (`No changes detected`, **0 migratsiya**); yangi `test_exam_engine_resilience_and_analytics.py` (tahlil aniqligi, 2-so‘rovli nol N+1 kafolati, 20 javoblik O(1) bulk-save va `submit()` query-count himoyasi) bilan barcha 6 ta tegishli test to‘plami — **44/44 passed**.
  - Frontend: yangi `exam-draft-sync.spec.ts` va `weak-areas-analytics-card.spec.ts`; `npx tsc --noEmit` (**0 errors**), `npm run lint` (**0 errors**), `npm test -- --maxWorkers=2` — **208/208** test fayl, **1,374/1,374** test passed (`messages-parity.spec.ts`, `no-hardcoded-ui-text.spec.ts`, `design-system.spec.ts` 100% yashil).

### 92-BLOK: General English / Entry Exam Direct Launch Fix & `/exam-builder` 1366×768 Table Left-Clipping Fix (branch `fix/general-english-exam-launch-and-builder-table`)
- **Root Cause & General English / IELTS Entry Exam Launch Fix (`proxy.ts`, `mock/general-english/[id]/page.tsx`, `GeneralEnglishExamPageView.tsx`, `mock-exams-view.tsx`, `tests/page.tsx`, `student-tests-view.tsx`, `GeneralEnglishExamRunner.tsx`, `EntryExamRunner.tsx`, `app-layout-shell.tsx`, `en.json`, `uz.json`)**:
  - **Root cause**: `frontend/src/proxy.ts` barcha `/tests` so‘rovlarini (jumladan `/en/tests?tab=ge_exam&examId=<uuid>`) query parametrlarni tozalagan holda (`url.search = ""`) to‘g‘ridan-to‘g‘ri `/mock` ga qayta yo‘naltirar edi; bundan tashqari `/tests/page.tsx` o‘qituvchi/admin rollari uchun `StaffTestsView` ni chiqarib, imtihon runnerini ochmas edi.
  - Barcha rollar (`student`, `teacher`, `admin`, `super_admin`) uchun maxsus `/mock/general-english/[id]` sahifasi (`GeneralEnglishExamPageView`) yaratildi va `AppLayoutShell` da chalg‘ituvsiz to‘liq ekran imtihon rejimi (`isExamAttempt`) yoqildi.
  - `/mock` (**General English** tabi) kartochkalaridagi **Start Proctored Exam** / **Start Entry Exam** tugmalari to‘g‘ridan-to‘g‘ri `/mock/general-english/<id>` ga ulandi; `proxy.ts` va `tests/page.tsx` esa eski `/tests?tab=ge_exam&examId=<id>` havolalarini `/mock/general-english/<id>` ga (va `examId` siz `/tests?tab=ge_exam` ni `/mock?track=general_english` ga) saqlab yo‘naltiradi.
  - `GeneralEnglishExamPageView` `general_english` va `ielts_entry_exam` imtihonlarini `autoStart={true}` bilan darhol `GeneralEnglishExamRunner` / `EntryExamRunner` ichida `ExamLocker`, taymer, progress bar, barcha qismlar (Grammar / Reading / Writing / Part A–D) va toza topshirish/baholash bilan ochadi; `EntryExamRunner` ga xato toasti va taymer sinxronizatsiyasi qo‘shildi.
- **`/exam-builder` Jadval Chap Qirqilishi Tuzatishi (`ExamBuilderList.tsx`, `app-layout-shell.tsx`)**:
  - 1366×768 ekranlarda jadvalning 1-ustuni (**Exam Title**) chap chetda qirqilishiga sabab bo‘lgan ortiqcha gorizontal kengayish (`whitespace-nowrap` Summary/Level ustunlari, `min-w-[860px]`, `border-collapse` + `rounded-card` va `<main>` da `min-w-0` yo‘qligi) bartaraf etildi.
  - Jadval klaviaturada skroll qilinadigan `role="region"` konteyneriga (`overflow-x-auto overscroll-x-contain max-w-full`), `border-separate border-spacing-0`, chapdan keng `pl-5` paddingli va Light/Dark semantik tokenli sticky 1-ustunga (`sticky left-0 bg-surface group-hover:bg-surface-hover`) hamda o‘raluvchi Summary/Status ustunlariga o‘tkazildi.
- **Regression Testlar va Tekshiruvlar**:
  - Yangi `GeneralEnglishLaunch.spec.ts` (General English + IELTS Entry Exam to‘g‘ridan-to‘g‘ri ishga tushirish, qismlar va submit), `ExamBuilderList.table.spec.ts`, kengaytirilgan `proxy.spec.ts` va `mock-exams-view.spec.ts`; `GeneralEnglishExamPageView.tsx` va `EntryExamRunner.tsx` `design-system.spec.ts` himoyasiga qo‘shildi.
  - `npx tsc --noEmit` (**0 errors**), `npm run lint` (**0 errors**), `npm test -- --maxWorkers=2` — **206/206** test fayl, **1,364/1,364** test passed (`messages-parity.spec.ts`, `no-hardcoded-ui-text.spec.ts`, `design-system.spec.ts` 100% yashil).

### 91-BLOK: Unified 4-Tab `/mock` Exam Hub, Open Track Access Across All 4 Tracks & Sleek UX/Performance Polish (branch `feat/mock-hub-4-tabs-open-access-and-ux-polish`)
- **Milestone 1 — Open Track Access & 4-Tab `/mock` Architecture (`mock_catalog.py`, `mock_attempts.py`, `assessment.py`, `general_english_checker.py`, `use-mock.ts`, `mock-exams-view.tsx`, `mock/page.tsx`, `student-tests-view.tsx`)**:
  - Backendda `GET /v1/mock/exams`, `GET /v1/mock/attempts/mine`, `POST /v1/mock/exams/<id>/start` va baholash endpointlaridan sun’iy `activeProgram` / `STAFF_ASSIGNED` cheklovlari (`409 PROGRAM_CHANGED` va `403 PROGRAM_NOT_ENROLLED`) olib tashlandi — endi har qanday tizimga kirgan talaba (IELTS, Multi-Level/CEFR, Digital SAT yoki Fundamental) barcha 4 yo‘nalishdagi nashr qilingan imtihonlarni erkin ko‘ra oladi va boshlay oladi (**0 ta DB migratsiya**).
  - `/mock` sahifasida **`General English`** alohida 4-tab sifatida yuqori yo‘nalish almashtirgichiga (`IELTS` | `Multi-Level (CEFR)` | `Digital SAT` | `General English`) jonli son nishonlari va `?track=ielts|multilevel|sat|general_english` URL sinxronizatsiyasi bilan o‘tkazildi; IELTS ro‘yxati ostidagi takroriy `General English` bo‘limi olib tashlandi.
  - `Daraja (A1–C1)` filtri faqat `Multi-Level (CEFR)` va `General English` tablarida ko‘rsatiladi (`IELTS` va `Digital SAT` sarlavhalari toza saqlanadi), har bir tab o‘z filtr holatini eslab qoladi; 7 savolli namuna `General English Diagnostic Exam (A1–C1)` shabloni sukut bo‘yicha qoralama (`publish: false`) qilib belgilandi va **IELTS Entry Exam (Fundamental → IELTS)** birinchi o‘rinda ajratib ko‘rsatildi.
- **Milestone 2 — Sleek UI/UX Polish & Zero-Waterfall Performance (`mock-exams-view.tsx`, `use-mock.ts`, `en.json`, `uz.json`, `design-system.spec.ts`)**:
  - `useMockExams(..., { acrossPrograms: true })`, `useMyMockAttempts(undefined, true)` va `/general-english/exams` parallel yuklanadi (tab almashtirishda 0ms kechikish, qayta so‘rov yo‘q, layout shift nol).
  - `React.memo` (`MockExamCard`, `GeneralEnglishExamCard`) va `useMemo` orqali barcha filtrlash va urinishlar guruhlanishi optimallashtirildi; Light/Dark semantik tokenlar (`design-system.spec.ts`), bir xil karta balandligi, fokus halqalari, hover ko‘tarilishi, tuzilmali skeletonlar va EN/UZ i18n pariteti ta’minlandi.
- **Milestone 3 — Regression Testlar va Tekshiruvlar**:
  - Backend: `manage.py makemigrations --check --dry-run --settings=config.settings.test` (**0 migratsiya**, `No changes detected`); `pytest tests/test_catalog_query_count.py tests/test_general_english_and_anticheat_alerts.py tests/test_entry_exam_and_ielts_writing.py tests/test_full_experience_release.py` — **15/15 passed** (yangi `test_open_track_access_allows_any_student_across_all_four_exam_tracks` bilan).
  - Frontend: yangi `mock-exams-view.spec.ts` + `npx tsc --noEmit` (**0 errors**), `npm run lint` (**0 errors**), `npm test -- --maxWorkers=2` — **204/204** test fayl, **1,354/1,354** test passed (`messages-parity.spec.ts`, `no-hardcoded-ui-text.spec.ts`, `design-system.spec.ts` hammasi yashil).

### 90-BLOK: Fundamental / IELTS Entry Exam Module, Semantic DeepSeek Translation Grading, Examiner-Grade IELTS Writing Feedback & Bulk Excel/PDF Export (branch `feat/entry-exam-semantic-ai-ielts-writing-and-exports`)
- **Milestone 1 — 4-Part Entry Exam Schema, Teacher Authoring & Ready-Made Template (`entry_exam.py`, `entry_exam_template.json`, `general_english_checker.py`, `entry-exam.ts`, `import-templates.ts`, `JsonImportDialog.tsx`, `ExamBuilderList.tsx`, `EntryExamRunner.tsx`)**:
  - `/exam-builder` ichida **General English / IELTS Entry Exam** uchun 4 qismli 105 balli schema (`entry-exam-1.0`, subtype `ielts_entry_exam`) qo‘shildi: **Part A** (Writing Task 1 UZ→EN tarjima, 15×2=30 ball), **Part B** (Writing Task 2 UZ→EN tarjima, 15×2=30 ball), **Part C** (Grammar 8 guruhlangan bo‘lim, jumladan multi-gap savollar = 40 ball), **Part D** (Reading Comprehension `TRUE / FALSE / NOT GIVEN` = 5 ball).
  - O‘qituvchilar uchun tayyor **"IELTS Entry Exam (Fundamental → IELTS)"** shabloni (`GET /api/v1/general-english/entry-template`, Load / Copy / Download / Edit / Publish), tahrirlanadigan `passingScorePercent` (standart `70%`) va standart yoqilgan qat’iy `ExamLocker` anti-cheat joriy qilindi.
- **Milestone 2 — Semantic AI Translation Grading (DeepSeek) & Worker Pipeline (`models.py`, `0042_entry_exam_attempt.py`, `entry_exam_grading.py`, `assessment_worker.py`, `assessment_views.py`, `urls.py`)**:
  - Sof additiv migratsiya `0042_entry_exam_attempt.py` (`CreateModel` only, nol destruktiv SQL).
  - Part C (multi-gap + contraction/bo‘shliq normalizatsiyasi) va Part D (TFNG) lahzada deterministik baholanadi; Part A va Part B UZ→EN tarjimalari esa `assessment-worker` ichida paketli JSON so‘rovlar orqali OpenRouter (`deepseek/deepseek-v4.1-flash-1214` + `OPENROUTER_FREE_MODELS` zaxirasi + xavfsiz oflayn fallback) yordamida sinonimlarni to‘liq qabul qiluvchi va qat’iy 0.5-qadamli (`0.0–2.0`, nol rahm-shafqat balli) rubrika bilan baholanadi.
  - `POST /api/v1/exams/<exam_id>/entry-submit`, `GET /api/v1/exams/<exam_id>/attempts/<attempt_id>` va o‘qituvchi uchun `PATCH /api/v1/exams/<exam_id>/attempts/<attempt_id>/override` (avtomatik `totalScore`, `percent`, `passed` qayta hisoblash) endpointlari ishga tushirildi.
- **Milestone 3 — Examiner-Grade IELTS Writing (Task 1 & Task 2) AI Grading & Feedback UI (`openrouter_free.py`, `writing_rubric.py`, `writing_grading.py`, `assessment_results.py`, `assessment-types.ts`, `writing-feedback-report.tsx`)**:
  - Rasmiy 4 mezonli IELTS rubrikasi (`Task Achievement / Task Response`, `Coherence & Cohesion`, `Lexical Resource`, `Grammatical Range & Accuracy` — `0.0–9.0` 0.5 qadam, rasmiy IELTS yaxlitlash `0.25 -> 0.5`, `0.75 -> next whole band`), so‘z soni qat’iy nazorati va anti-inflatsiya himoyasi qo‘shildi; IELTS (`0–9` Band) va Multilevel (`CEFR`) qat’iy ajratilgan holda saqlandi.
  - Strukturalangan javob `criteriaFeedback`, `strengths`, 3–4 ta `improvements`, `sentenceCorrections` (`original`, `corrected`, `reason`, `category: grammar|lexical|coherence|task`) va `upgradedVocabulary` ni qaytaradi hamda Light/Dark rejimda eski urinishlar bilan mos ravishda ko‘rsatiladi.
- **Milestone 4 — Bulk Excel (`.xlsx`) & PDF (`.pdf`) Results Export & Teacher Results UI (`entry_exam_export.py`, `assessment_views.py`, `EntryExamResultsView.tsx`, `exam-builder/[id]/entry-results/page.tsx`, `en.json`, `uz.json`)**:
  - `GET /api/v1/exams/<exam_id>/results` va `GET /api/v1/exams/<exam_id>/results/export?format=xlsx|pdf&group_id=...&status=...&attempt_scope=first` (Teacher/Admin RBAC, talabalarga `403`, nol N+1 `select_related`) qo‘shildi.
  - Stil berilgan `.xlsx` (`openpyxl`, 12 ustun, yashil/qizil `O'tgan`/`O'tmagan`, avtomatik kenglik, umumiy statistika footer) va A4 landscape `.pdf` (ReportLab) hisobotlari hamda o‘qituvchi natijalar jadvali va 1-bosish eksport tugmalari yaratildi.
- **Milestone 5 — Regression Testlar va Tekshiruvlar**:
  - Backend: `manage.py makemigrations --check --dry-run --settings=config.settings.test` (`No changes detected`, 1 ta sof additiv migratsiya `0042_entry_exam_attempt.py`); `pytest` (Entry Exam semantic grading, override, IELTS Writing structured parser, `.xlsx`/`.pdf` export, RBAC va barcha tegishli suitlar) — 100% yashil.
  - Frontend: `EntryExamAndWritingFeedback.spec.ts` + to‘liq `npx tsc --noEmit` (**0 errors**), `npm run lint` (**0 errors**), `npm test -- --maxWorkers=2` — **203/203** test fayl, **1,348/1,348** test passed (`messages-parity.spec.ts`, `no-hardcoded-ui-text.spec.ts`, `design-system.spec.ts` hammasi yashil).

### 89-BLOK: General English in `/exam-builder` & Full Anti-Cheat with Real-Time Teacher Alerts for Pinned Exams and Vocabulary Homework (branch `feat/exam-builder-general-english-and-full-anticheat`)
- **Milestone 1 — General English First-Class Track in `/exam-builder` & Import JSON (`general_english_checker.py`, `assessment_views.py`, `urls.py`, `import-templates.ts`, `import-json.ts`, `JsonImportDialog.tsx`, `ExamBuilderList.tsx`, `mock-exams-view.tsx`, `student-tests-view.tsx`)**:
  - `/exam-builder` ichidagi **Import JSON** oynasiga `IELTS`, `CEFR Multilevel` va `Digital SAT` yoniga 4-yo‘nalish sifatida **`General English`** qo‘shildi (`Full Test`, `Grammar`, `Reading`, `Writing / Translation` sub-variantlari bilan); `Load template`, `Copy`, `Download JSON`, `Check import` (`POST /v1/general-english/validate`) va `Import & publish` (`POST /v1/general-english/import`) to‘liq ulandi.
  - Backendga quruq tekshiruv (`POST /v1/general-english/validate`) hamda `PATCH`/`DELETE /v1/general-english/exams/<id>` (nashr qilish/yopish va o‘chirish) endpointlari qo‘shildi; `ExamBuilderList` da `General English` turi bo‘yicha filtr, nishon, nashr holati, JSON eksport va o‘chirish, hamda talabalar `MockExamsView` (`/mock`) va `StudentTestsView` (`/tests?tab=ge_exam&examId=...`) sahifalarida 1-bosishda ishga tushirish ta’minlandi.
- **Milestone 2 — Strict Anti-Cheat on Main & Pinned Exams + Real-Time Teacher Alert Pipeline (`anticheat_notifications.py`, `proctoring.py`, `live_exam_guard.py`, `assessment_views.py`, `teacher_workspace.py`, `mock-runner.tsx`, `GeneralEnglishExamRunner.tsx`, `homework-results.tsx`, `teacher-workspace.ts`)**:
  - Yagona **`anticheat_notifications.py`** xizmati yaratildi: pinned/biriktirilgan va qat’iy imtihonlarda (IELTS, Multilevel, Digital SAT, General English) qoidabuzarlik qayd etilganda biriktirgan/guruh o‘qituvchisiga o‘quvchi ismi, imtihon nomi, qoidabuzarlik turi va umumiy soni bilan **in-app bildirishnoma** yuboradi (15 soniyalik aqlli throttling/dedup bilan spam oldini oladi), hamda Telegram bog‘langan va yoqilgan bo‘lsa **bloklamaydigan fail-safe Telegram ogohlantirish** yuboradi.
  - `proctoring.is_attempt_strict` va `MockRunner` barcha timed hamda biriktirilgan/pinned imtihonlarda (`HomeworkAssignment` / `LiveExamParticipant`) qat’iy `ExamLocker` ni majburiy yoqadi; `GeneralEnglishExamRunner` esa har bir qoidabuzarlikni darhol `POST /v1/general-english/violation` (`keepalive: true`) orqali backendga yuboradi.
  - O‘qituvchining `/teacher/results` jadvaliga (`homework-results.tsx`) **Anti-Cheat** ustuni (`0 violations` yashil nishon vs qoidabuzarlik soni + turlar kesimi) qo‘shildi.
- **Milestone 3 — Full Anti-Cheat for Assigned Vocabulary Homework (`Uy ishi lug'at`) (`models.py`, `0041_vocab_homework_violations.py`, `vocabulary_homework.py`, `urls.py`, `VocabularyQuizRunner.tsx`, `classroom-assignments.tsx`, `en.json`, `uz.json`)**:
  - Sof additiv migratsiya `0041_vocab_homework_violations.py` (`VocabularyHomeworkSession.violations` JSONField, nol destruktiv SQL).
  - O‘qituvchi biriktirgan lug‘at uy ishida (`assignmentId` mavjud bo‘lganda) `VocabularyQuizRunner` to‘liq anti-cheat himoyasini yoqadi: copy/cut/paste/context-menu/drag va matn belgilashni bloklaydi, `tab_switch` / `window_blur` / `fullscreen_exit` hodisalarini 500ms dedup bilan ushlab talabaga jonli ogohlantirish bannerini ko‘rsatadi, `POST /v1/student/assignments/<id>/vocabulary/violation` orqali darhol o‘qituvchini xabardor qiladi va yakuniy topshirishda (`submit`) to‘liq audit xulosasini saqlaydi.
  - O‘qituvchining lug‘at uy ishi natijalari (`/teacher/results` va `classroom-assignments.tsx`) har bir talaba uchun qoidabuzarlik soni va turlar kesimini ko‘rsatadi.
- **Milestone 4 — Regression Testlar va Tekshiruvlar**:
  - Backend: `manage.py makemigrations --check --dry-run --settings=config.settings.test` (`No changes detected`, 1 ta sof additiv migratsiya `0041_vocab_homework_violations.py`); `pytest tests/test_general_english_and_anticheat_alerts.py tests/test_general_english_checker.py tests/test_strict_proctoring_v2.py tests/test_proctoring_alerts_and_gradebook.py tests/test_phase2_guard_and_disclosure.py tests/test_vocabulary_exam_3.py tests/test_exam_templates_and_export.py` — **58 passed, 61 subtests passed**.
  - Frontend: yangi `JsonImportDialog.general-english.spec.ts` va `VocabHomeworkAntiCheat.spec.ts`; `npx tsc --noEmit` (**0 errors**), `npm run lint` (**0 errors**), `npm test -- --maxWorkers=2` — **202/202** test fayl, **1,341/1,341** test passed (`messages-parity.spec.ts`, `no-hardcoded-ui-text.spec.ts`, `design-system.spec.ts` hammasi yashil).

### 88-BLOK: Final Full-Experience Release — SAT Flexible Split-Pane & Progress Bar, Review Fixed Answers, Proctored General English & Platform UI Sweep (branch `feat/bestway-full-experience-polish`)
- **Phase 1 — Digital SAT Flexible Bluebook Split-Pane, Desmos Side-by-Side Split, Progress Bar & Results Cleanup (`sat.ts`, `reading-split-divider.tsx`, `exam-response-progress.tsx`, `desmos-calculator-drawer.tsx`, `sat-bluebook-runner.tsx`, `mock-runner.tsx`, `mock-result-view.tsx`)**:
  - Har bir SAT Reading & Writing savoli (hatto matn `question.prompt`/`stem` ichida kelganda ham) `extractSatRwPassageAndStem` orqali **50/50 Split-Pane** ga ajratildi (chapda matn, o‘ngda savol + A/B/C/D + `X` eliminator, sudraladigan ajratuvchi va mustaqil scrollbarlar bilan — 1366x768 ekranda D varianti ham kesilmaydi).
  - SAT Math bo‘limida **Desmos Graphing Calculator** ochilganda desktop/noutbukda silliq **yonma-yon o‘zgartiriladigan split** (`sat-math-desmos-split`) rejimiga o‘tadi, mobilda esa qulay drawer bo‘lib qoladi; shaffof bo‘lmagan qotib qoluvchi yuklanish qatlami kichik bloklamaydigan pill bilan almashtirildi (`Open in new tab` zaxira havolasi saqlangan), hamda SAT Math headerida yagona `Calculator` tugmasi qoldirildi.
  - Barcha imtihon runnerlari (`MockRunner` + `SatBluebookRunner` + `GeneralEnglishExamRunner`) sarlavhasi ostiga jonli ingichka **Exam Progress Bar** (`answered / total`, masalan `2/22`) qo‘shildi.
  - Digital SAT (va faqat obyektiv bo‘limli) natijalar sahifasidan aloqasiz **"Writing & Speaking feedback"** (`AssessmentPanel`) bloki olib tashlandi.
- **Phase 2 — Review Mode Listening Audio Audit & Attempt #2+ "Fixed Answers" (`To‘g‘rilanganlar`) (`mock_attempts.py`, `types.ts`, `cd-review.ts`, `CompletionShared.tsx`, `mock-result-view.tsx`, `result-review-table.tsx`, `CdReviewScreen.tsx`)**:
  - Review Mode Listening audio (`resolveReviewAudioUrl`, HTTP 206 Range streaming, `duration > 0`, Play / `-10s/+10s` / part almashish / timestamp pin seek) tekshirildi va to‘liq ishlashi tasdiqlandi.
  - Urinish #1 o‘zgarmas tayanch (`firstAttemptResult`) sifatida saqlanadi; Urinish #2+ da ko‘pi bilan **2 ta doimiy SQL so‘rov** (N+1 = 0) orqali `improvementSummary` (`firstAttemptId`, `firstAttemptScore`, `currentScore`, `delta`, `fixedQuestionIds`, `fixedCount`, `stillWrongCount`) va savollarda `fixedFromFirstAttempt` hisoblanadi (**0 ta DB migratsiya**).
  - Natijalar sahifasida **`Fixed: +X` / `To‘g‘rilanganlar: +X`** yashil nishoni, Review Mode va natija jadvalida esa `fixedCount > 0` bo‘lganda **`Fixed` / `To‘g‘rilanganlar`** filtr tugmasi va savol ustida yashil nishon ko‘rsatiladi.
- **Phase 3 — General English Proctored Exam (A1–C1 + IELTS Readiness), `ExamLocker` & Teacher/Admin Template Importer (`general_english_checker.py`, `assessment_views.py`, `urls.py`, `general-english-checker.ts`, `GeneralEnglishExamRunner.tsx`, `GeneralEnglishImportModal.tsx`, `student-tests-view.tsx`, `staff-tests-view.tsx`)**:
  - 3 qismli General English imtihoni (**Grammar** MCQ/Gap-fill/Error Correction, **Reading**, **Writing** UZ → EN & EN → UZ gap tarjimasi) qo‘shildi: aniq deterministik taqqoslash (o‘zbek apostroflarini normalizatsiya qilish + token o‘xshashligi) va `OPENROUTER_FREE_MODELS` AI zaxirasi (oflayn holatda ham hech qachon yiqilmaydi), natijada **CEFR darajasi (`A1–C1`)** va **IELTS Readiness Verdict** (`Ready for IELTS` / `Build General English Foundation`) chiqariladi.
  - `GeneralEnglishExamRunner` ichida to‘liq **`ExamLocker`** (fullscreen, tab-switch/blur nazorati, copy/paste bloklash va qoidabuzarlik hisoblagichi) joriy qilindi.
  - O‘qituvchi/adminlar uchun `GET /api/v1/general-english/template`, `POST /api/v1/general-english/import` (talabaga `403`, noto‘g‘ri payloadga `400`, mavjud `Test` + `Question` jadvallariga saqlanadi — **0 ta DB migratsiya**), `GET /api/v1/general-english/exams`, `POST /api/v1/general-english/check-translation` va `POST /api/v1/general-english/evaluate-exam` hamda UI **General English Import** modali (Load/Download Sample Template, jonli tekshiruv, Import & Publish) qo‘shildi.
- **Phase 4 — Platform-Wide UI, Viewport & EN/UZ i18n Sweep (`en.json`, `uz.json`, `CdReviewScreen.tsx`, `design-system.spec.ts`, `no-hardcoded-ui-text.spec.ts`)**:
  - Butun `frontend/src/` bo‘ylab i18n audit o‘tkazildi: xom `uiText.assignments.*` kalitlari 0 ta, yetishmayotgan 3 ta kalit (`gallery.linkInvalid`, `videos.delete`, `videos.purchased`) `en.json` va `uz.json` ga qo‘shildi; Join Group, Groups, Messages (Delete Message), Vocabulary va barcha imtihon runnerlarining 1366x768 hamda mobil viewport (`h-dvh`, `min-h-0`, `flex-1`, pastki padding) va Light/Dark semantik tokenlari tasdiqlandi.
- **Phase 5 — Testlar va Tekshiruvlar**:
  - Backend: `manage.py makemigrations --check --dry-run --settings=config.settings.test` — `No changes detected` (**0 ta DB migratsiya**); `pytest tests/test_full_experience_release.py tests/test_general_english_checker.py tests/test_review_payload.py tests/test_sat_exam_track.py tests/test_mock_attempts.py` — **84 passed** (Attempt #2+ `improvementSummary` N+1=0, General English UZ↔EN tarjima, CEFR/IELTS verdict va import `403`/`400`/`201` huquqlari bilan).
  - Frontend: `npx tsc --noEmit` (**0 errors**), `npm run lint` (**0 errors**), `npm test -- --maxWorkers=2` — **200/200** test fayl, **1,334/1,334** test passed (`messages-parity.spec.ts`, `no-hardcoded-ui-text.spec.ts`, `design-system.spec.ts`, `sat-bluebook-runner.spec.ts`, `mock-result-view.spec.ts`, `cd-review-mode.spec.ts`, `GeneralEnglishExam.spec.ts` hammasi yashil).

### 87-BLOK: Listening Review Mode Audio Playback, Proxy Resolution & Timestamp Seek Fix (branch `fix/review-mode-listening-audio`)
- **Root Cause & Backend Review Audio Coverage (`mock_attempts.py`, `mock_media.py`)**:
  - `CdReviewScreen` (`ReviewAudioBar`) avval backend qaytargan xom absolyut `reviewAudioUrl` / `listeningAudioUrl` (`http://localhost:3001/v1/mock/...` yoki `/v1/mock/groups/<id>/audio`) manzilini Next.js `/api/backend` proksisidan o‘tkazmasdan to‘g‘ridan-to‘g‘ri `<audio src>` ga berar edi (natijada prodda tarmoq xatosi / `401 Unauthorized` yoki yakunlangan urinishda `group_audio_view` dan `404` qaytib `00:00 / 00:00` bo‘lib qolar edi).
  - `mock_attempts.py` endi barcha Listening guruhlari uchun `audioDurationSec` va yagona-faylli (`MockListeningConfig`) imtihonlarda barcha qismlar (`Part 1–4`) uchun autentifikatsiyalangan `reviewAudioUrl`, `listeningAudioUrl` va `listeningAudioDurationSec` ni qaytaradi; `mock_media.py` (`review_audio_view`) esa yagona audio `MockListeningConfig.audio_key` fallbackini xavfsiz (disclosure va active-attempt guard saqlangan holda) stream qiladi (**0 ta DB migratsiya**).
- **Frontend Review Audio Player (`CdReviewScreen.tsx`, `types.ts`, `en.json`, `uz.json`)**:
  - Yangi `resolveReviewAudioUrl` helperi barcha absolyut/nisbiy backend audio havolalarini va `/mock/groups/<id>/audio` havolalarini `/api/backend/mock/attempts/<attemptId>/review/audio/<groupId>` ko‘rinishiga normalizatsiya qiladi.
  - `ReviewAudioBar` tuzatildi: `speed` o‘zgarganda `duration`/`currentTime` `00:00` ga tushib ketishi bartaraf etildi; `src` o‘zgarganda `load()` chaqiriladi; `onLoadedMetadata`, `onDurationChange`, `onLoadedData`, `onCanPlay`, `onPlay`, `onPause`, `onError` hamda xatolik holatida `Retry` banneri qo‘shildi; yagona-faylli imtihonlarda `Part 1–4` almashganda qism boshlanish vaqtiga (`startSec`) va savol pin bosilganda (hatto takror bosilganda ham) `audioStartSec` ga aniq sakrab ijro etadi.
- **Testlar va Tekshiruvlar**:
  - Backend: `manage.py makemigrations --check --dry-run --settings=config.settings.test` — `No changes detected` (0 ta DB migratsiya); `pytest tests/test_review_payload.py tests/test_listening_audio_scope.py tests/test_mock_attempts.py` — **35 passed** (jumladan yangi `test_single_file_listening_review_audio_payload_and_stream`).
  - Frontend: `cd-review-mode.spec.ts` ga yangi URL normalizatsiya, playback, `+/-10s`, tezlik, part almashish, savol pin seek va error/retry testlari qo‘shildi; `npx tsc --noEmit` (0 errors), `npm run lint` (0 errors), `npm test -- --maxWorkers=2` — **199/199** test fayl, **1,323/1,323** test passed.

### 86-BLOK: Final Release Polish — Join Group i18n Fix, Groups UI Polish, Chat Delete Message & Premium Chat UI, SAT Single Calculator Header (branch `feat/final-polish-groups-chat-delete-and-ui`)
- **Join Group Modal & Repo-Wide i18n Fix (`frontend/messages/en.json`, `uz.json`, `student-dashboard.tsx`, `groups-view.tsx`, `group-detail-view.tsx`, `design-system.spec.ts`)**:
  - `uiText.assignments.*` (`joinGroup`, `joinHint`, `codePlaceholder`, `joinButton`, `loadFailed`, `reload`), `classroomInvitation.*` (`approvalNeeded`, `instantJoin`, `confirmJoin`) va `examBuilder.partShort` kalitlari `en.json` va `uz.json` kataloglariga to‘liq qo‘shildi — ilova bo‘ylab xom `uiText.*` kalitlari 0 ta.
  - Join Group modali (`DialogHeader`/`DialogBody`/`DialogFooter`, `<Field>` label, monospace kod inputi, jonli holat preview), Dashboard guruh kartochkalari hamda `GroupsView` / `GroupDetailView` boshqaruv ekranlari silliq focus ring va Light/Dark semantik tokenlar bilan sayqallandi (`design-system.spec.ts` himoyasiga qo‘shildi).
- **Messages / Chat — Delete Message API & Premium Chat UI (`chat_service.py`, `chat_views.py`, `urls.py`, `MessengerView.tsx`, `MessageBubble.tsx`, `chat-types.ts`)**:
  - Backend: yangi `DELETE /v1/chat/messages/<id>` (va `/v1/messages/<id>` alias) endpointi qo‘shildi (`ChatMessage.deleted_at` soft-delete ishlatilgan, **0 ta DB migratsiya**). Yuboruvchi o‘z xabarini o‘chira oladi, guruh o‘qituvchisi va admin/super_admin guruh xabarlarini moderatsiya qila oladi, begona va ruxsatsiz urinishlar `403` qaytaradi; o‘chirishda `ChatThread.last_message_at` va `lastMessage` previewi aniq qayta hisoblanadi.
  - Frontend (`/messages`): avatarli suhbatlar ro‘yxati, unread badge'li `All / Groups / Direct` tablari, kun ajratuvchilari (`Today`/`Yesterday`/sana), ketma-ket xabarlarni guruhlash, hamda o‘chirish mumkin bo‘lgan xabarlarda hover/tap axlat qutisi tugmasi → tasdiqlash oynasi → optimistik o‘chirish va xatolikda avtomatik rollback.
- **SAT Math Single Calculator Button & Platform UI Sweep (`sat-bluebook-runner.tsx`, `mock-runner.tsx`)**:
  - SAT Math savol kartochkasi ichidagi takroriy `Calculator` tugmasi olib tashlandi; yuqori imtihon sarlavhasida bitta toza, `aria-label` bilan ta’minlangan `Calculator` tugmasi saqlandi.
- **Testlar va Tekshiruvlar**:
  - Backend: `manage.py makemigrations --check --dry-run --settings=config.settings.test` — `No changes detected` (0 ta DB migratsiya); `pytest tests/test_chat_messenger.py` — **11 passed** (egasi, guruh ustozi/admin moderatsiyasi, begona/ruxsatsiz `403`, DM egasi chegarasi va preview yangilanishi).
  - Frontend: yangi `student-dashboard-join-group.spec.ts`, `messenger-delete.spec.ts` va yangilangan `sat-bluebook-runner.spec.ts`; `npx tsc --noEmit` (0 errors), `npm run lint` (0 errors), `npm test -- --maxWorkers=2` — **199/199** test fayl, **1,321/1,321** test passed (EN/UZ i18n parity, hardcoded-text va design-system tekshiruvlari 100% yashil).

### 85-BLOK: Vocabulary Engine 2x Upgrade — True SM-2 SRS, 4 Active-Recall Modes, Audio Spelling & Weak-Word Drills (branch `feat/vocab-engine-2x-upgrade`)
- **Backend SM-2 SRS, Mastery States & Zero-N+1 Queues (`models.py`, `0040_vocab_sm2_srs_and_collocations.py`, `vocabulary_review.py`, `vocabulary_views.py`, `vocabulary_collections.py`, `runner_game_service.py`, `urls.py`)**:
  - Sof additiv migratsiya `0040_vocab_sm2_srs_and_collocations.py` (`UserWeakWord.ease_factor`, `VocabularyWord.collocations`, `VocabularyReviewEvent.rating`/`ease_factor`, `user_weak_word_due_idx` — nol destruktiv SQL).
  - Haqiqiy SM-2 takrorlash dvigateli (`again`, `hard`, `good`, `easy`) interval, ease factor (`1.3–3.5`), muddat (`next_review_at`), seriya, lapse soni va mastery holatlarini (`new`, `learning`, `review`, `mastered`) aniq hisoblaydi hamda keyingi takrorlash previewlarini (`10m`, `12h`, `1d`, `4d` ...) qaytaradi.
  - Yangi `GET /v1/vocabulary/srs/queue` (`due`, `weak`, `deck`, `all`, `track`, `setId`, `masteryState`, `weakOnly`) va `POST /v1/vocabulary/srs/review` (bitta yoki batch SM-2 reyting) endpointlari qo‘shildi; boy so‘z payloadi (`word`, `translationUz`, `definitionEn`, `phonetic`, `partOfSpeech`, `exampleSentence`, `collocations`, `synonyms`, `track`, `level`) va `GET /v1/vocabulary/sets` / `srs/stats` da N+1 so‘rovlari bartaraf etildi (`Count` annotatsiyasi + bitta bulk SRS agregatsiyasi).
  - `srs/stats` endi kunlik takrorlash soni (`dailyReviewedCount`), kunlik maqsad progressi (`dailyGoalProgress`), ketma-ket kunlik seriya (`currentStreak`), aniqlik foizi (`accuracyPercent`) va mastery taqsimotini (`masteryBreakdown`) qaytaradi; Subway Vocab Runner xatolari ham yagona SM-2 `record_sm2_review(..., "again")` oqimiga ulandi.
- **Frontend 2x Vocabulary Engine (`VocabStudyEngine.tsx`, `vocab-speech.ts`, `vocab-grading.ts`, `vocab-types.ts`, `VocabularyCatalogView.tsx`, `vocabulary/srs/page.tsx`, `vocabulary/[id]/page.tsx`, `VocabRunnerGame.tsx`, `en.json`, `uz.json`)**:
  - Yagona Vocab Dashboard: **Due Today**, **Weak Words**, **Mastered %**, **Daily Streak** + kunlik maqsad progress bari, `IELTS / Multilevel / Digital SAT / General English / My Saved Words` tablari, har bir deck kartochkasida mastery progress bari va bir bosishli **Study Due** / **Drill Weak Words** / **Flashcards** tugmalari.
  - 4 ta faol eslab qolish rejimi: **Flashcard (SM-2 SRS)** (silliq flip, IPA, Web Speech API UK/US talaffuz + xavfsiz fallback, ajratib ko‘rsatilgan misol gap, kollokatsiya/sinonimlar, `Again/Hard/Good/Easy` interval preview), **Context Cloze** (Pick/Type + tezkor yashil/qizil izoh), **Listening & Spelling** (audio replay `R`, sekin `0.7x` rejim, IELTS uchun aniq/near-miss imlo tekshiruvi) va **Speed Runner** (Light/Dark semantik kontrast + Game Over da **Drill Missed in SRS** havolasi).
  - Optimistik UI yangilanish + fonda xavfsiz retry sinxronizatsiyasi, desktop klaviatura tugmalari (`Space` flip, `1/2/3/4` baholash, `R` audio, `Enter` keyingisi), yakuniy natija kartochkasi va **Retry Missed Words** qayta mashqi.
- **Testlar va Tekshiruvlar**:
  - Backend: `manage.py makemigrations --check --dry-run --settings=config.settings.test` — `No changes detected`; `pytest` (`test_vocab_sm2_srs.py` + barcha lug‘at suite'lari) — **73 passed** (SM-2 intervallar, weak-word tartiblash, daily stats va N+1=0 query soni tekshirilgan).
  - Frontend: `VocabStudyEngine.spec.ts` + barcha suite — `npx tsc --noEmit` (0 errors), `npm run lint` (0 errors), `npm test -- --maxWorkers=2` — **197/197** test fayl, **1,313/1,313** test passed (EN/UZ i18n parity, hardcoded-text va design-system tekshiruvlari 100% yashil).

### 84-BLOK: Digital SAT Bluebook/Magoosh UI (Desmos & Eliminator), First-Attempt Result Badges, IELTS/Multilevel UI Audit & General English Checker (branch `feat/sat-bluebook-ui-general-english-and-exam-audit`)
- **Digital SAT — Bluebook / Magoosh 1-by-1 Exam UI (`sat-bluebook-runner.tsx`, `desmos-calculator-drawer.tsx`, `mock-runner.tsx`, `group-adapter.ts`, `objective-question-input.tsx`)**:
  - Digital SAT modullari (Reading & Writing + Math) endi 1-savoldan ko‘rsatadigan Bluebook interfeysida ishlaydi: R&W uchun o‘zgartiriladigan split-pane (chapda matn, o‘ngda savol va variantlar, mobilda moslashuvchan), Math uchun toza markazlashtirilgan/split ko‘rinish (MCQ + SPR grid-in).
  - Har bir MCQ variantida `X` chiqarib tashlash (strikethrough + past shaffoflik) tugmasi qo‘shildi va urinish davomida savol kesimida saqlanadi (`sessionStorage`).
  - SAT Math header va savol panelida bloklamaydigan, kengaytiriladigan/yon panelga mahkamlanadigan **Desmos Graphing Calculator** (`https://www.desmos.com/testing/cb-digital-sat/graphing`) hamda xavfsiz "Open in new tab" fallback qo‘shildi.
  - SAT MCQ tanlash va counter xatosi bartaraf etildi (`parseMcqOptionBadge` prefiks tuzatildi, `sectionGroupsOf` bo‘sh massiv fallbacki tuzatildi): `D` bosilishi bilan darhol solid aktiv holatga o‘tadi va pastki panel counteri (`1/22`) zudlik bilan yangilanadi; `Previous`/`Next`, bosiladigan `1..22`/`1..27` savol raqamlari va `Question X of N` **Review Section** grid popoveri ishlaydi.
- **IELTS & Multilevel — First-Attempt Result & Flexible Exam UI Audit (`mock_catalog.py`, `legacy_tests.py`, `exam-progress.ts`, `mock-exams-view.tsx`, `mock-exam-detail-view.tsx`, `student-tests-view.tsx`, `exam-group-block.tsx`, `cbt-section-stepper.tsx`)**:
  - Mock va Test katalog API'larida bitta bulk so‘rov orqali talabaning birinchi yakunlangan urinish natijasi (`firstAttemptResult` — N+1 siz) qaytariladi va IELTS (Band), Multilevel (CEFR + /75), Digital SAT (/1600) hamda General English kartochkalari va overview sahifasida **First Attempt Result** nishoni ko‘rsatiladi.
  - Mobil/planshetda IELTS Writing savol matnining (`writing-task-panel`) yashirilib qolishi, Listening/Speaking mobil pastki bo‘shlig‘i, `cbt-section-stepper` gorizontal scrollbar va uzun bo‘lim nomlarining kartochkalarda kesilishi bartaraf etildi.
- **General English — Grammar, Reading & Interactive Sentence/Gap Checker (`general_english_checker.py`, `assessment_views.py`, `urls.py`, `general-english-checker.ts`, `SentenceGapChecker.tsx`, `attempt-review.tsx`)**:
  - `/general-english/check-gaps` va `/general-english/check-sentence` endpointlari qo‘shildi (avval aniq javob kaliti / qoida dvigateli, ochiq gaplar uchun mavjud OpenRouter free AI fallback).
  - `/tests` ichida **Grammar & Reading** tabiga interaktiv Gap-Fill (yashil Correct / qizil Incorrect, aniq to‘g‘ri javob va grammatik izoh), Reading Practice va **Original → Corrected** Sentence Checker ulandi; `attempt-review.tsx` ham gap-fill/grammatika savollari uchun `Original → Corrected` va izohlar bilan boyitildi.
- **Testlar va Tekshiruvlar**:
  - Backend: `manage.py makemigrations --check --dry-run --settings=config.settings.test` — `No changes detected` (0 ta DB migratsiya); `pytest` (jumladan yangi `test_general_english_checker.py` + SAT/catalog/grading/migration to‘plamlari) — **150 passed, 1 skipped**.
  - Frontend: yangi `sat-bluebook-runner.spec.ts`, `first-attempt-card.spec.ts`, `SentenceGapChecker.spec.ts`; `npx tsc --noEmit` (0 errors), `npm run lint` (0 errors), `npm test -- --maxWorkers=2` — **196/196** test fayl, **1,307/1,307** test passed (EN/UZ i18n parity, hardcoded-text va design-system tekshiruvlari 100% yashil).

### 83-BLOK: Listening & Reading Bottom-Bar Scroll Sync, Audioscript Split-Pane & VPS Rollback Verification (branch `fix/deploy-and-listening-reading-root-causes`)
- **Bottom-Bar savolga sakrash va scroll sinxronizatsiyasi (`smart-scroll.ts`, `cbt-section-stepper.tsx`, `exam-group-block.tsx`)**:
  - `findScrollContainer` endi `overflow-x-auto` jadval wrapperlari (CSS spetsifikatsiyasi bo‘yicha `overflow-y: auto` bo‘lib qoladigan va 2–8px vertikal overflow bilan scrollni tutib qoladigan) ustidan aniq `[data-scroll-panel]` konteynerini birinchi o‘rinda tanlaydi; `window` scroll bo‘lmaydigan desktop shell'da xavfsiz `element.scrollIntoView` fallbacki qo‘shildi.
  - `CbtSectionStepper` `jumpToQuestion` focus-lock oynasi 900ms ga uzaytirildi (smooth scroll paytida `IntersectionObserver` faol savolni orqaga qaytarib yubormasligi uchun) va `IntersectionObserver` to‘g‘ridan-to‘g‘ri `[data-scroll-panel]` ildiziga ulandi.
  - Reading (`isPassageSplit`) va Writing CSS Grid qatorlari `lg:grid-rows-[minmax(0,1fr)]` bilan cheklanib, bitta-guruhli Reading o‘ng paneliga ham `ref={questionsRef}` va `data-scroll-panel` qo‘shildi (`lg:pb-12` pastki bo‘shliq bilan).
- **Listening Audioscript Split-Pane va inline input joylashuvi (`mock-runner.tsx`, `exam-group-block.tsx`, `CompletionShared.tsx`, `FormTableCompletionGroup.tsx`, `NoteSummaryCompletionGroup.tsx`)**:
  - Ko‘p-guruhli Listening qismlari (masalan, Test 2 Part 1: Q1–4 jadval + Q5–10 eslatmalar) yagona `ExamGroupBlock` `taskContent` orqali birlashtirildi — endi `Show the audioscript` bosilganda audioscript bo‘sh yuqori header ichida emas, balki barcha savollar yonida (`lg:grid-rows-[minmax(0,1fr)]`, `34% / 66%`–`36% / 64%`, mustaqil scroll konteynerlar bilan) ochiladi va pastki qismi kesilmaydi.
  - `formatAudioscriptBlocks` yordamida audioscript paragraf va spiker turnlari (`RECEPTIONIST:`, `CALLER:`, ...) aniq ajratilgan matn va yopishqoq sarlavha bilan ko‘rsatiladi; `scriptOpen` o‘zgarganda savollar scroll pozitsiyasi saqlanadi.
  - Fill-in-the-blank gapped/table/note inputlari split-pane kengligiga moslashtirilib (`w-28 sm:w-36` / `w-32 sm:w-40`, badge + input `shrink-0` guruhida), qo‘pol qator uzilishi va pastki clipping bartaraf etildi.
- **VPS Deploy tekshiruvi (`.github/workflows/deploy.yml`, `scripts/deploy-release.sh`)**:
  - `.github/workflows/deploy.yml`, `deploy-django.yml` va `docker-compose.yml` YAML validatsiyasi, `bash -n scripts/deploy-release.sh` va `test_release_deploy.py` + `test_deploy_release_script.py` (**17 passed**) bilan pruned-image rollback skip va `assessment-worker` sync tasdiqlandi.
- **Testlar va Tekshiruvlar**:
  - Yangi regressiya testlari: `smart-scroll.spec.ts` (overflow-x-auto hijack + scrollIntoView fallback) va `listening-reading-scroll-and-audioscript.spec.ts` (Listening multi-group Q9 scroll + Audioscript split-pane + Reading Passage 2 Q20 scroll + `formatAudioscriptBlocks`).
  - Frontend: `npx tsc --noEmit` (0 errors), `npm run lint` (0 errors), `npm test -- --maxWorkers=2` — **193/193** test fayl, **1,289/1,289** test passed (jumladan `design-system.spec.ts`, `messages-parity.spec.ts`, `no-hardcoded-ui-text.spec.ts`).

### 82-BLOK: VPS Deploy Rollback Hardening, Worker Sync & E2E Speaking AI Grading Readiness (branch `fix/deploy-and-full-e2e-readiness`)
- **VPS Deploy Rollback & `assessment-worker` sinxronizatsiyasi (`scripts/deploy-release.sh`, `tests/test_release_deploy.py`, `tests/test_deploy_release_script.py`)**:
  - `prepare` bosqichidagi `Record live images for rollback` endi `docker tag` dan oldin `docker image inspect "$image_id" >/dev/null 2>&1` orqali rasm lokal mavjudligini tekshiradi; eski/pruned SHA bo‘lsa deployni yiqitmasdan aniq ogohlantirish chiqarib o‘sha xizmatni o‘tkazib yuboradi.
  - `activate` bosqichidagi `rollback()` yozib olingan rollback ro‘yxati va `docker image inspect` orqali mavjud xizmatlarni tiklaydi, yozilmagan/pruned xizmatlarni xavfsiz o‘tkazib yuboradi va `backend` tiklanganda barcha Django worker konteynerlarini (`backend`, `assessment-worker`, `game-scheduler`, `telegram-bot`) qayta ishga tushiradi.
  - `activate` rolloutda `--force-recreate` bilan barcha `app_services` (jumladan `assessment-worker`) qayta yaratiladi va healthcheck bosqichida `assessment-worker` ning `running` holati tekshiriladi; `bash -n` va barcha workflow/compose YAML fayllari validatsiyadan o‘tdi.
- **Speaking AI Grading, `deepseek/deepseek-v4.1-flash-1214` va STT Failover (`assessment_provider_policy.py`, `assessment_providers.py`, `openrouter_free.py`, `speaking_grading.py`)**:
  - `deepseek/deepseek-v4.1-flash-1214` `APPROVED_PRIMARY_MODELS` va `PAID_MODELS` ga qo‘shildi, privacy-route policy orqali bloklanmasdan ishlaydi va `429`/`5xx`/`404`/`402` holatlarida `openrouter/free` zanjiriga uzluksiz o‘tadi.
  - `request_remote` da `record_cooldown` boshqaruvi qo‘shilib, asosiy modelda `429` yuz berganda OpenRouter provider-wide cooldown zudlik bilan yozilib qolib keyingi `openrouter/free` zanjirini bloklab qo‘yishi bartaraf etildi (cooldown faqat butun zanjir tugaganda yoziladi).
  - `speaking_grading.py` fallback STT bosqichi endi `STT_PROVIDER=faster_whisper` ni birinchi bo‘lib hurmat qiladi (`assessment_local_stt.transcribe`), xatolik bo‘lsa `GROQ_API_KEY` mavjudligida Groq Whisper ga o‘tadi va hech qachon talabaning yuborishini yiqitmaydi; IELTS Speaking (0–9, 0.5 qadam, 4 mezon) va Multilevel Speaking (CEFR /75) to‘liq ajratilgan holda saqlandi.
- **Teacher Override UI sinxronizatsiyasi (`assessment-panel.tsx`, `teacher-override-sync.spec.ts`)**:
  - `TeacherAttemptOverrideCard` endi **AI Grade / Re-grade** tugmasi orqali yangilangan `writingJob.finalScore`, `speakingJob.finalScore` va `teacherComment` qiymatlarini forma yopiq paytda avtomatik sinxronlaydi (eski bo‘sh/avvalgi qiymat qolib ketmaydi).
- **Testlar va Tekshiruvlar**:
  - Backend: `manage.py makemigrations --check --dry-run --settings=config.settings.test` — `No changes detected`; `pytest` (`test_release_deploy.py`, `test_deploy_release_script.py`, `test_deepseek_v41_and_stt_fallback.py` + barcha `assessment/speaking/writing/deploy/openrouter` to‘plamlari) — **357 passed, 3 skipped, 115 subtests passed**.
  - Frontend: `npx tsc --noEmit` (0 errors), `npm run lint` (0 errors), `npm test -- --maxWorkers=2` (**192/192** test fayl, **1,284/1,284** test passed — jumladan `teacher-override-sync.spec.ts`, `design-system.spec.ts`, `messages-parity.spec.ts`, `no-hardcoded-ui-text.spec.ts`).

### 81-BLOK: Listening (Practice & Exam Rules) & Reading Full Root-Cause Audit and Fixes (branch `fix/mock-listening-reading-full-audit`)
- **Listening Practice `Show answer` joylashuvi va dedupe (`FormTableCompletionGroup.tsx`, `NoteSummaryCompletionGroup.tsx`, `MapDiagramLabelGroup.tsx`, `CompletionShared.tsx`, `practice-tools.tsx`, `gapped-content.tsx`)**:
  - `FormTableCompletionGroup` da jadval ostida barcha savollar uchun ustma-ust chiqib qolgan `Show answer` tugmalari olib tashlanib, har bir savolning o‘z `tr[data-q-row]` qatoriga bittadan biriktirildi (Q4 ostida stacked `Show answer` qolmadi).
  - `RevealAnswer` ga `inline` rejimi qo‘shildi va `CompletionGappedDocument` hamda `GappedContent` `number` bilan birga `displayNumber` bo‘yicha ham bog‘lanadigan qilindi — gapped HTML Summary/Notes/Form/Map savollari ham takrorlanmaydi va har bir gapda bitta izchil `Show answer` chiqadi.
- **Listening Practice Audio Player davomiylik (`17:12/00:00`) va Part-Jump sinxronizatsiyasi (`listening-engine.tsx`, `exam-group-block.tsx`, `mock-runner.tsx`)**:
  - `mediaDurationCache` + `knownDurationSec` + `timestamps` fallback va `onDurationChange`/`onLoadedData`/`onCanPlay` orqali umumiy audio davomiyligi part almashtirish va remountlarda `00:00` ga tushmaydi; `currentTime` `[0, duration]` oralig‘ida xavfsiz clamp qilinadi.
  - `P1 / P2 / P3 / P4` tugmalari faol qism va scrubber pozitsiyasi bilan to‘liq sinxronlandi (`aria-pressed`, semantic `bg-brand text-brand-fg` aktiv holati) va bosilganda `CbtSectionStepper` part tabini ham mos partga o‘tkazadi.
- **Listening · Exam Rules taymer va `Start Listening Exam` yagona holat mashinasi (`ielts_listening.py`, `listening-exam-machine.ts`, `mock-runner.tsx`)**:
  - `Start Listening Exam` bosilguncha taymer to‘liq bo‘lim davomiyligida (`30:00`) to‘xtab turadi (`listeningPausedRemainingMs`, pre-load lock, `data-timer-locked="true"`) va avvalroq ochilgan urinishda `25:59` kabi kamaygan vaqtni ko‘rsatmaydi.
  - `Start Listening Exam` bosilganda pre-start banner darhol yopiladi, backend `ielts_listening.begin_section_clock` birinchi startda pre-start vaqtini (chegaralangan `PRE_START_ALLOWANCE_SECONDS` bilan) deadline'larga qaytarib saqlaydi va `sectionDeadlines` / `overallDeadlineAt` ni qaytaradi — mijoz va server taymeri 100% mos ishlaydi.
- **Listening & Reading savol holati, counterlar va Dark/Light Mode auditi (`mock-runner.tsx`, `MatchingHeadingsGroup.tsx`, `MatchingSharedOptionsGroup.tsx`, `TfngGroup.tsx`, `objective-question-input.tsx`, `exam-group-block.tsx`)**:
  - `countAnswered` `multi_select` pozitsiyalarini `CbtSectionStepper` bilan bir xil hisoblaydi; `activeQuestionIds` `exam.sections` ni ham qo‘shib continuation-guruh javoblari Full Testda tushib qolishini bartaraf etdi; `setAnswer` `effectiveDeadline` ni tekshiradi.
  - Reading Exam Rules (`strict: true`) da `blockClipboard` `[draggable="true"]` elementlarda drag-and-dropni (Matching Headings) bloklamaydi; `MatchingHeadingsGroup` reloadda Roman numeral javoblarni tiklaydi va `optionsReusable === false` bo‘lganda click-to-assign orqali dublikat tayinlashni bloklaydi; `MatchingSharedOptionsGroup` select rejimida code-only javoblarni tanlaydi; `TfngGroup` split-pane da matnni siqib yubormaydi (`xl:flex-row`); `ObjectiveQuestionInput` faqat label ichidagi matn tanlovini cheklaydi va Light/Dark contrast tokenlarini saqlaydi.
- **Testlar va Tekshiruvlar**:
  - Backend: `tests/test_listening_clock_start.py` + `test_listening_audio_scope.py` + `test_mock_attempts.py` + `test_phase1_ielts_exam_journey.py` (**46 passed, 3 subtests passed**); `manage.py makemigrations --check --dry-run --settings=config.settings.test` — `No changes detected` (DB migratsiyasi yo‘q).
  - Frontend: yangi `listening-reading-audit.spec.ts` (8 test) + barcha suite — `npx tsc --noEmit` (0 errors), `npm run lint` (0 errors), `npm test -- --maxWorkers=2` (**191/191** test fayl, **1,283/1,283** test passed — jumladan `design-system.spec.ts`, `messages-parity.spec.ts`, `no-hardcoded-ui-text.spec.ts`).

### 80-BLOK: Practice UI Bug Fixes + Dynamic Free Audio AI Speaking Grading (IELTS va Multilevel) (branch `feat/fix-practice-bugs-and-speaking-ai`)
- **Listening Practice MCQ, Show answer va Writing Task 2 dedupe (`McqGroup.tsx`, `mock-runner.tsx`, `CompletionShared.tsx`, `FormTableCompletionGroup.tsx`, `MapDiagramLabelGroup.tsx`, `NoteSummaryCompletionGroup.tsx`, `exam-group-block.tsx`, `writing-rules.ts`)**:
  - Listening practice MCQ endi eski matn tanlovi (window selection) mavjud bo‘lsa ham ishonchli tanlanadi, tanlangan variant solid `bg-brand text-brand-fg` ko‘rinishida darhol ajralib turadi, `setAnswer` examdagi barcha savol IDlarini qabul qiladi va bottom-bar counterlari (`Part 2 1/10`, `1/40`) darhol yangilanib serverga saqlanadi.
  - Guruh darajasidagi `Show answers (practice)` va har savoldagi `Show answer` takrori olib tashlandi — endi faqat bitta izchil per-question `Show answer` toggle qoldi.
  - Writing Task 2 chap panelida instructions ichida yoki promptning o‘zida takrorlangan essay savoli (curly quote, raqamlash, ortiqcha paragraflar bilan ham) dedupe qilinadi; javob panelida prompt takroran chiqmaydi.
- **Dynamic Free OpenRouter Audio-Input Speaking AI (`openrouter_free.py`, `speaking_grading.py`, `speaking_rubric.py`)**:
  - `GET /api/v1/models` orqali `:free` yoki `$0` narxli va `input_modalities` da `"audio"` bo‘lgan OpenRouter modellari dinamik topiladi va 6 soatga keshlanadi (`discover_free_audio_models` / `free_audio_models`).
  - Speaking audio submission avval free audio-input modelga to‘g‘ridan-to‘g‘ri audio yuborib baholanadi (Pronunciation va Fluency real nutqdan); model bo‘lmasa yoki 400/429/5xx xatolik bo‘lsa Groq Whisper API (`https://api.groq.com/openai/v1/audio/transcriptions`, `whisper-large-v3-turbo`, `GROQ_API_KEY`) orqali transcript + duration/WPM olinadi, so‘ng OpenRouter `openrouter/free` matn zanjirida baholanadi. API kaliti yo‘qligi yoki rate-limit student submissionni buzmaydi — audio saqlanadi va qayta urinish mumkin.
  - Yangi bir bosishli `POST /v1/assessment/attempts/<id>/speaking/ai-grade` endpointi audio yoki fallback natijani yangi `AssessmentJob` generationi sifatida saqlaydi.
- **IELTS va Multilevel Speaking rubrikalari (`speaking_rubric.py`, `speaking_grading.py`, `assessment_results.py`)**:
  - IELTS Speaking (Academic/General) Parts 1–3 0.0–9.0 (0.5 qadam) bo‘yicha 4 mezon: `fluencyCoherence`, `lexicalResource`, `grammaticalRange`, `pronunciation`; Overall Speaking Band 4 mezon o‘rtachasidan eng yaqin 0.5 ga yaxlitlanadi.
  - Multilevel Speaking Part 1.1 / 1.2 / Part 2 / Part 3 (native /5, /5, /5, /6 = /21) platformaning 5 mezoni (`taskCoverage`, `grammar`, `vocabulary`, `cohesion`, `ideaDevelopment`) bo‘yicha baholanadi, Part 3 top /6 ikkala tomon (for/against) yoritilganda beriladi; /21 xom ball rasmiy jadval orqali /75 standart ball va CEFR (`A2`/`B1`/`B2`/`C1`) ga aylantiriladi.
  - Ikkala trek uchun structured JSON qaytariladi: `transcript` (per part/question), `criteria` (score + justification), `strengths`, `improvements`, `corrections` (`{original, corrected, reason}`), `summary`.
- **Teacher Manual Override & Auto-Recalculation (`assessment.py`, `assessment_results.py`, `assessment_views.py`, `urls.py`)**:
  - O‘qituvchi Speaking bo‘yicha mezon baholari, part/overall Speaking bali, feedback, strengths/improvements va correctionsni tahrirlay oladi (IELTS va Multilevel); `teacher_grade_attempt` yoki legacy review `OVERRIDE` saqlanganda Speaking avtomati qayta hisoblanadi (IELTS 0.5 band yoki Multilevel /75 + CEFR) va Mock Attempt umumiy bali (IELTS overall band / Multilevel overall score + CEFR) qayta hisoblanib `AssessmentJob`, `MockAnswer` va attemptga saqlanadi.
- **Frontend Teacher Speaking Workspace & Student Report (`speaking-grading.ts`, `speaking-feedback-report.tsx`, `assessment-panel.tsx`, `assessment-model.ts`, `assessment-types.ts`, `use-assessment.ts`, `en.json`, `uz.json`)**:
  - O‘qituvchi panelida har bir Part/question uchun inline audio pleyer, AI transcript, IELTS 4 mezonli (0–9, 0.5 step) yoki Multilevel 5 mezonli rubrika, CEFR/xom ball, **AI grade / AI re-grade** tugmasi, to‘liq qo‘lda mezon/feedback/corrections tahriri va tahrir paytida jonli Speaking average + Overall Speaking / CEFR hisoblanadi.
  - O‘quvchi natijasida trekka mos Speaking hisoboti: IELTS Band yoki Multilevel /75 + CEFR badge, mezonlar breakdowni, `Original → Corrected` xato kartalari, strengths va improvement tips; barcha yangi matnlar `en.json`/`uz.json` da 100% paritet.
- **Testlar va Tekshiruvlar**:
  - Backend: `tests/test_speaking_ai_and_grading.py` (18 passed) + tegishli assessment/openrouter/writing/STT suite (**159 passed, 2 skipped, 48 subtests passed**); `manage.py makemigrations --check --dry-run --settings=config.settings.test` — `No changes detected` (DB migratsiyasi qo‘shilmadi).
  - Frontend: `npx tsc --noEmit` (0 errors), `npm run lint` (0 errors, 433 mavjud warning), `npm test -- --maxWorkers=2` (**190/190** test fayl, **1,275/1,275** test passed).

### 79-BLOK: IELTS & Multilevel Writing AI/Teacher Grading, Weighted Averages & Student Feedback Report (branch `feat/writing-ielts-multilevel-grading`)
- **IELTS Writing Rubric & Weighted Formula (`writing_rubric.py`, `assessment_results.py`, `mock_scoring.py`, `mock_grading.py`)**:
  - Task 1 (`taskAchievement`) va Task 2 (`taskResponse`) to'rt mezonli 0.0–9.0 (0.5 qadam) rubrikasi; har bir task bandi 4 mezon o'rtachasi 0.5 ga yaxlitlanadi; Overall Writing Band `round_to_half((Task1 + 2 * Task2) / 3)` (bitta task bo'lsa o'sha task bandi) hisoblanadi va Writing baholanganda/yangilanganda Mock Attempt umumiy IELTS bandi avtomatik qayta hisoblanadi.
- **Multilevel (CEFR) Writing Rubric (`writing_rubric.py`, `writing_grading.py`, `assessment_results.py`, `assessment_prompts.py`)**:
  - Multilevel Writing Part 1.1 (`informal_email` /5), Part 1.2 (`formal_email` /5), Part 2 (`publication` /6) uchun 4 mezon (`content`, `organization`, `vocabulary`, `grammar`) rubrikasi; task bali mezonlar o'rtachasidan 0.5 qadamda, jami /16 → platformaning rasmiy /75 jadvali va CEFR (`A2`/`B1`/`B2`/`C1`) darajasiga aylantiriladi; yangi Multilevel Writing AI snapshotlari `MULTILEVEL_WRITING_RUBRIC_V2` bilan belgilanadi.
- **Structured AI Feedback via OpenRouter `openrouter/free` + fallback (`openrouter_free.py`, `writing_ocr.py`, `writing_grading.py`)**:
  - Har bir Writing task uchun `criteria` (score + justification), `strengths`, `improvements`, `corrections` (`{original, corrected, reason}` studentning haqiqiy matnidan) va `summary` qaytariladi; `openrouter/free` 429/5xx/timeout da keyingi free modellarga avtomatik o'tadi; yangi bir bosishli `POST /v1/assessment/attempts/<id>/writing/ai-grade` endpointi natijani yangi assessment generation sifatida saqlaydi (o'qituvchi tasdig'igacha o'quvchiga ko'rinmaydi).
- **Teacher Manual Override & Edit API (`assessment.py`, `assessment_results.py`, `mock_grading.py`, `assessment_views.py`)**:
  - O'qituvchi IELTS va Multilevel Writing bo'yicha alohida mezon baholari, task ballari, izohlar, kuchli/yaxshilash tomonlari va `corrections`ni tahrirlay oladi; saqlashda Task bandi/raw bali, Overall Writing va Mock Exam umumiy bali avtomatik qayta hisoblanadi, `MockAnswer` hamda `AssessmentJob` natijalari izchil yangilanadi; mock attempt grading endpointi Multilevel Writing 4 mezonini ham qabul qiladi.
- **Frontend Teacher Workspace & Student Writing Report (`writing-grading.ts`, `writing-feedback-report.tsx`, `assessment-panel.tsx`, `assessment-model.ts`, `assessment-types.ts`, `use-assessment.ts`, `messages/en.json`, `messages/uz.json`)**:
  - O'qituvchi paneli IELTS/Multilevel rubrikasini avtomatik ko'rsatadi, mezon yoki task balli o'zgarganda Task bandi/score va Overall Writing Average (IELTS weighted yoki Multilevel /16→/75 + CEFR) jonli hisoblanadi; **AI grade / AI re-grade** tugmasi, to'liq qo'lda ball va feedback/corrections tahriri, `OVERRIDE`da birga saqlash qo'llab-quvvatlanadi.
  - O'quvchi natijasida skanerlanadigan Writing hisoboti: Overall Writing Band/Score va CEFR badge, har bir task bali, 4 mezonli progress-bar kartalari, Original → Corrected tuzatish kartalari, Strengths va Improvement Tips; barcha yangi matnlar `en.json`/`uz.json` da 100% paritet bilan.
- **Testlar va Tekshiruvlar**:
  - Backend: `tests/test_writing_ielts_multilevel_grading.py` + tegishli assessment/scoring/openrouter/teacher-grading suite (**439 passed, 1 skipped, 56 subtests passed**); model o'zgarishlari yo'q — Django `MigrationAutodetector` `changes={}` (DB migratsiyasi qo'shilmadi; `manage.py makemigrations --check --dry-run` lokal PostgreSQL'dagi mavjud migration-history nomuvofiqligi sababli ulanishda to'xtadi).
  - Frontend: `npx tsc --noEmit` (0 errors), `npm run lint` (0 errors, mavjud 430 warning), `npm test` (**186/186** test fayl, **1,259/1,259** test passed — jumladan yangi `writing-grading.spec.ts`, `assessment-model.spec.ts`, `assessment-panel.spec.ts`, `messages-parity.spec.ts`, `no-hardcoded-ui-text.spec.ts`, `design-system.spec.ts`).

### 78-BLOK: Exam Full Update — 4-Part Listening, Reading Matching/Start Modal, Section Timers & OpenRouter Free AI (branch `fix/exam-full-update-and-openrouter-ai`)
- **Listening 4-Part Rendering & Audio Sync (`mock_practice.py`, `exam-content-units.ts`, `exam-content-units.spec.ts`, `listening-four-parts.spec.ts`)**:
  - Shared-audio Listening Parts endi noyob audio egalari (`owners` set) bo'yicha aniqlanadi — bir partdagi bir nechta savol guruhlari (`Q1–4`, `Q5–7`, `Q8–10`; `Q11–16`, `Q17–20`) endi practice scope va timed examda yo'qolmaydi; barcha 40 savol va Part 1–4 tablari saqlanadi.
  - `examContentUnits` legacy continuation guruhlarni `partNumber` bo'lmasa ham `Part N` sarlavhasi yoki umumiylik audio slaysi (`audioStartSeconds`/`audioEndSeconds`) bo'yicha to'g'ri partga birlashtiradi; P1–P4 audio timestamplari, faol savol va audioscript sinxron qoladi.
- **Reading Matching Layout, Start Section Modal & Full Mock Timer (`MatchingSharedOptionsGroup.tsx`, `section-start-dialog.tsx`, `mock-runner.tsx`, `en.json`, `uz.json`)**:
  - Matching / Paragraph Information savol raqami va matni to'liq kenglikda (`w-full min-w-0 break-words`) yuqorida, A–J variant pilllari esa pastda `flex flex-wrap gap-2 mt-3` bilan qatorlarga chiqadi — 10+ variant matnni siqmaydi.
  - `SectionStartDialog` `max-h-[90vh] flex flex-col overflow-hidden` va sticky footer bilan 1366×768 da `Cancel / Start practice` kesilmaydi; "What" ro'yxati Listening Parts 1–4 va Reading Passages 1–3 bo'yicha guruhlanadi, tanlangan partning barcha `groupIds` lari yuboriladi, Readingda `All parts` 40 savolni ko'rsatadi hamda audio tezlik/audioscript matnlari ko'rinmaydi.
  - Full Mockda `Listening → Reading → Writing → Speaking` o'tishida taymer har bir yangi bo'limning rasmiy davomiyligiga qayta boshlanadi (`60:00`, `60:00`) — avvalgi bo'limlar yig'indisi (`01:29:05`, `02:28:49`) qo'llanilmaydi.
- **OpenRouter Auto Best Free AI for Writing & Speaking (`openrouter_free.py`, `assessment_provider_policy.py`, `assessment_providers.py`, `assessment_worker.py`, `writing_ocr.py`, `instant_evaluator.py`, `config/settings/base.py`)**:
  - OpenRouter (`https://openrouter.ai/api/v1/chat/completions`, `OPENROUTER_API_KEY`) primary model `openrouter/free` va `429`/`5xx`/timeout da avtomatik fallback zanjiri (`deepseek/deepseek-r1-0528:free`, `meta-llama/llama-3.3-70b-instruct:free`, `qwen/qwen3-235b-a22b:free`, `google/gemma-3-27b-it:free`; `OPENROUTER_FREE_MODELS` orqali override) bilan sozlandi.
  - Writing (Task 1/2) va Speaking (Parts 1–3) uchun qat'iy IELTS 4-mezonli JSON (0.5 qadamli bandlar, kuchli tomonlar, aniq tuzatishlar, yaxshilash maslahatlari, lug'at yangilashlari) qaytariladi; OpenRouter mavjud bo'lmasa submission yiqilmaydi va AI job qayta urinish/regrade uchun xavfsiz saqlanadi.
- **Testlar va Tekshiruvlar (DB migratsiyasi qo'shilmadi)**:
  - Backend: `pytest` targeted (OpenRouter free chain/Writing/Speaking JSON, OCR fail-closed, assessment provider/worker, Listening practice scope) — **152 passed, 4 skipped** (optional `faster_whisper` va legacy dist); `makemigrations --check --dry-run --settings=config.settings.test` — `No changes detected`.
  - Frontend: `npx tsc --noEmit` (0 errors), `npm run lint` (0 errors), `npm test` (**185/185** test files, **1,250/1,250** tests passed — jumladan yangi `listening-four-parts.spec.ts`, `section-start-dialog.spec.ts`, `mock-runner-timer.spec.ts`, `exam-content-units.spec.ts`, `messages-parity.spec.ts`, `no-hardcoded-ui-text.spec.ts`, `design-system.spec.ts`).

### 77-BLOK: Canonical Phone Normalization & Staff/Teacher Login Fix (branch `fix/staff-phone-normalization-and-login`)
- **Backend Canonical Phone Normalization & Legacy-Safe Login (`backend-django/apps/core/phone_utils.py`, `auth_service.py`, `user_admin.py`, `views.py`, `common/auth/admin_backend.py`)**:
  - Yagona `phone_utils.py` moduli qo'shildi: bo'sh joylar, chiziqchalar, qavslar va nuqtalarni tozalaydi, `00...` va 9 xonali mahalliy O'zbekiston raqamlarini kanonik `+998XXXXXXXXX` / `+<digits>` ko'rinishiga keltiradi; mavjud bo'lmagan `+999` kodi va noto'g'ri uzunlikdagi `+998` raqamlari uchun aniq `400 VALIDATION_ERROR` qaytaradi.
  - `POST /v1/users`, `PATCH/PUT /v1/users/<id>` (`user_admin.py`) va `POST /v1/auth/register` (`views.py`) raqamlarni kanonik ko'rinishda saqlaydi, dublikat tekshiruvini (`phone_exists`) formatlangan eski yozuvlar bo'yicha ham bajaradi (`409 PHONE_TAKEN`) hamda barcha xodim rollari (`teacher`, `admin`, `parent`, `student`) uchun Argon2id parol xeshlash va `is_active=True` ni kafolatlaydi.
  - `auth_service.fetch_user` va `BestwayLegacyUserBackend._lookup` ham kanonik raqam, ham bazada bo'sh joylar/belgilar bilan saqlangan eski raqamlar (`+998 97 157 52 05`) bo'yicha qidirishni qo'llab-quvvatlaydi — mavjud xodim akkauntlari DB ni qo'lda tahrirlamasdan darhol tizimga kira oladi; `login_view` da parolning chetidagi bo'sh joyni o'chirib yuborish nomuvofiqligi bartaraf etildi.
- **Frontend Staff Modal, Login Form & Strict EN/UZ i18n (`frontend/src/lib/phone.ts`, `user-form-dialog.tsx`, `staff-view.tsx`, `login-form.tsx`, `register-form.tsx`, `use-users.ts`, `en.json`, `uz.json`, `no-hardcoded-ui-text.spec.ts`)**:
  - `phone.ts` yordamchisi orqali `UserFormDialog`, `LoginForm` va `RegisterForm` bo'sh joyli/chiziqchali raqamlarni (`+998 97 157 52 05`, `+998 (97) 157-52-05`) to'g'ri qabul qiladi va yuborishdan oldin kanonik shaklga keltiradi (`LoginForm` regex 14-belgilik cheklovi bartaraf etildi).
  - `UserFormDialog` da aniq maydon darajasidagi inline validatsiya (backend bilan mos 8–72 belgili parol talabi, `+999`/uzunlik tekshiruvi, server `PHONE_TAKEN`/validatsiya xatolarini aniq maydonga bog'lash), parolni ko'rsatish/yashirish tugmasi, Enter bilan saqlash hamda `StaffView` da yangi qo'shilgan o'qituvchi/xodimning darhol ko'rinib tahrirlash/parol tiklashga tayyor bo'lishi ta'minlandi.
  - Barcha yangi xabarlar `en.json` va `uz.json` ga to'liq paritet bilan qo'shildi (`staff-view.tsx` va `user-form-dialog.tsx` `no-hardcoded-ui-text.spec.ts` himoyasiga kiritildi).
- **Testlar va Tekshiruvlar (DB migratsiyasi talab qilinmadi)**:
  - Backend: `pytest tests/test_staff_login.py` (**9/9 passed**), auth/user regressiya to'plami (**72/72 passed**), `makemigrations --check --dry-run` (`No changes detected`).
  - Frontend: `npx tsc --noEmit` (0 errors), `npm run lint` (0 errors), `npm test` (**183/183** test files, **1,242/1,242** tests passed — jumladan `phone.spec.ts`, `messages-parity.spec.ts`, `no-hardcoded-ui-text.spec.ts`, `design-system.spec.ts`).

### 76-BLOK: Listening Duration Per-Part Deduplication & Instant Anti-Cheat Teacher Alerts (branch `fix/listening-dedup-and-fast-alerts`)
- **Listening Duration Double-Counting Fix (`frontend/src/lib/mock-timing.ts`, `backend-django/apps/core/exam_timing.py`, `checks.ts`, `auto-fix.ts`, `ReviewPanel.tsx`, `ExamBuilder.tsx`, `ListeningSectionPanel.tsx`, `types.ts`, `en.json`, `uz.json`)**:
  - `uniqueListeningAudioParts` (frontend) va `unique_listening_audio_parts` (backend) endi har bir savol guruhi (`groupId` bo'yicha noyob `audioUrl` proksi manzillari) bo'yicha emas, balki **Listening Part** (`partNumber` / `unitIndex`) va umumiy audio segmentlari (`audioStartSeconds`/`audioEndSeconds`) bo'yicha deduplikatsiya qiladi — 4 qismli 8+ guruhli 21:21 (1281s) audio uchun aniq `26 min / 1521s` hisoblanadi (`54 min / 3225s` ikki karra sanash xatosi bartaraf etildi).
  - Davomiylik xatosidagi **Fix** tugmasi to'g'ridan-to'g'ri Listening davomiylik maydoniga (`focusField: "duration"`, `#ls-dur`) fokus beradi; `ListeningSectionPanel` xato blokida bir bosishda minimal talab qilinadigan daqiqaga oshirish (`Set to {minutes} min`) yoki `audio-derived` rejimiga o'tish tugmalari, `auto-fix.ts` da esa avtomatik davomiylikni moslashtirish qo'shildi (`en.json`/`uz.json` 100% mos).
- **Instant Student Anti-Cheat Dispatch & Fast Teacher Delivery (`api-client.ts`, `use-mock.ts`, `use-tests.ts`, `exam-locker.tsx`, `VocabBattlePlayer.tsx`, `VocabBattleHost.tsx`, `teacher-guard-alerts.tsx`, `LiveProctorDashboard.tsx`, `live_exam_guard.py`, `live_exam_guard_views.py`)**:
  - `api.post` ga `{ keepalive: true }` qo'llab-quvvatlashi qo'shildi; `VocabBattlePlayer`, `ExamLocker`, `useFlagMockCheat` va `useFlagTestCheat` `visibilitychange`, `window.blur` hamda `fullscreenchange` hodisalarini birinchi marta darhol (kechikishsiz) `keepalive: true` bilan yuboradi, bir vaqtdagi `blur` + `visibilitychange` esa 500ms yengil deduplikatsiya bilan ikki marta yuborilmaydi.
  - `VocabBattleHost` faol bellashuvda tab ko'rinib turganda har **1.2s** da (`AbortController` bilan) holat va ogohlantirishlarni yangilaydi hamda yangi qoidabuzarlik kelganda darhol toast va vizual ajratma (`data-fresh="true"`) ko'rsatadi.
  - `GET /v1/teacher/guard-alerts?since=<timestamp>` yengil inkremental delta polling qo'shildi; `teacher-guard-alerts.tsx` `AbortController` + `?since=` bilan 1.5s faol / 2.5s tinch oralig'ida VPS yuklamasisiz yangilanadi va yangi ogohlantirishda darhol toast hamda qo'ng'iroqcha impulsini ishga tushiradi; `LiveProctorDashboard` 2s ga tezlashtirildi.
- **Testlar va Tekshiruvlar**:
  - Frontend: `npx tsc --noEmit` (0 errors), `npm run lint` (0 errors), `npm test` (**182/182** test files, **1,237/1,237** tests passed — jumladan `mock-timing.spec.ts`, `auto-fix.spec.ts`, `VocabBattle.spec.ts`, `teacher-guard-alerts.spec.ts`, `violation-keepalive.spec.ts`, `messages-parity.spec.ts`, `no-hardcoded-ui-text.spec.ts`, `design-system.spec.ts`).
  - Backend: `pytest tests/test_exam_timing_32.py tests/test_phase2_guard_and_disclosure.py tests/test_vocab_battle_anticheat_export.py` (**11/11 passed**).

### 75-BLOK: Production QA Fixes — Single Audio & Part Timestamps, Vocab Smart Paste/Catalog/Distractors & Messenger Send/Members (branch `fix/qa-audio-vocab-messenger`)
- **Single Audio & Timestamps Across All Listening Exams (`mock_import_validate.py`, `exam_import_service.py`, `mock_authoring.py`, `mock_catalog.py`, `mock_imports.py`, `multilevel.py`, `SmartBulkImportModal.tsx`, `ListeningSectionPanel.tsx`, `checks.ts`, `listening-engine.tsx`, `listening-exam-machine.ts`, `mock-runner.tsx`, `en.json`, `uz.json`)**:
  - Single Audio & Timestamps ro'yxati endi alohida savol guruhlariga (`Q1–4`, `Q5–7`, `Q8–10`) emas, haqiqiy Listening qismlariga (IELTS Parts 1–4, Multilevel Parts 1–6 — `partNumber` bo'yicha birlashtirilgan) bog'lanadi; umumiy `audioUrl` dublikatsiyasiz saqlanadi va `0 <= start < end <= duration` hamda kesishmaslik (`AUDIO_TIMESTAMP_OVERLAP`) tekshiriladi.
  - `mock_import_validate.py`, `mock_authoring.py`, `multilevel.py`, `mock_imports.py` va `checks.ts` umumiy audio bilan `audioStartSeconds` / `audioEndSeconds` ni barcha Listening turlari (IELTS Academic, IELTS General, Multilevel) uchun to'liq qabul qiladi.
  - O'quvchi Listening pleyeri (`listening-engine.tsx`, `listening-exam-machine.ts`) `PART_1`..`PART_6` hamda `audioStartSeconds`/`audioEndSeconds` chegaralarini qat'iy qo'llaydi (boshlash, tugash nuqtasida to'xtash/keyingi qismga o'tish va single-play qoidalari).
  - Smart Import modali 1366×768 ekranlar uchun `max-h-[90vh] flex flex-col overflow-hidden` (qotirilgan sarlavha/pastki panel + skroll tana) bilan qayta tuzildi va barcha hardcode o'zbekcha matnlar `smartImport` (`en.json`/`uz.json`) i18n kalitlariga o'tkazildi.
- **Vocabulary Smart Paste Modal, Catalog UI & Auto-Distractors (`VocabularyBuilder.tsx`, `VocabularyCatalogView.tsx`, `VocabBattleHost.tsx`, `vocabulary_service.py`, `vocabulary_questions.py`, `vocab_battle.py`, `runner_game_service.py`)**:
  - `VocabularyBuilder` va Smart Paste modallari `max-h-[90vh] flex flex-col overflow-hidden` qilib qotirilgan sarlavha (Smart Paste + Close `X`) va pastki tugmalar bilan himoyalandi; bo'sh so'zlar oynasiga to'g'ridan-to'g'ri **Smart Paste** tugmasi qo'shildi.
  - `VocabularyCatalogView` kartalarida `"Start pr..."` qisqarishi tuzatilib to'liq tugma matni chiqarildi, CEFR daraja filtridan takroriy `IELTS`/`MULTILEVEL`/`SAT` nishonlari olib tashlandi va qidiruv maydoni `min-w-[220px] sm:w-64` ga kengaytirildi.
  - 1–3 so'zli to'plamlar uchun `borrow_platform_distractors` (avval bir xil trek/daraja, keyin umumiy baza, so'ng ichki zaxira) qo'shilib, Live Vocab Battle / Quiz / Runner 4 ta noyob variant bilan ishlashi ta'minlandi; faqat 0-so'zli to'plam `EMPTY_VOCABULARY_SET` bilan bloklanadi.
- **In-App Messenger Send Fix & Group Member Count (`chat_service.py`, `chat_views.py`, `MessengerView.tsx`)**:
  - JWT `LegacyUser` bilan `POST /v1/chat/threads/<id>/messages` va `/voice` da `ChatMessage.sender` ORM tayinlanishidagi `ValueError` (HTTP 500) bartaraf etildi; `text` maydoni `body` ga alias sifatida qabul qilinadi.
  - Guruh chatlarida `ensure_group_threads` va `_serialize_threads` faol ustoz, `ClassroomEnrollment` / `StudentProfile` o'quvchilari va qo'shilgan adminlarni sinxronlab aniq `memberCount` qaytaradi (`0 members` xatosi tuzatildi); `MessengerView.tsx` xato toastida serverdan kelgan haqiqiy xato tafsilotini ko'rsatadi.
- **Testlar va Tekshiruvlar (DB migratsiyasi qo'shilmadi)**:
  - Backend: `python manage.py makemigrations --check --dry-run --settings=config.settings.test` (`No changes detected`), `pytest` (86 passed, 14 subtests passed).
  - Frontend: `npx tsc --noEmit` (0 errors), `npm run lint` (0 errors), `npm test` (**181/181** test files, **1,231/1,231** tests passed — jumladan `SmartBulkImportModal.spec.ts`, `messages-parity.spec.ts`, `no-hardcoded-ui-text.spec.ts`, `design-system.spec.ts`).

### 74-BLOK: Live Vocab Battle — Strict Anti-Cheating, Live Teacher Alerts & Excel (.xlsx) Export (branch `feat/vocab-battle-anticheat-and-excel`)
- **Backend Anti-Cheat Telemetry & Pure Django Migration (`apps/core/models.py`, `migrations/0039_vocab_battle_violations.py`, `vocab_battle.py`, `vocab_battle_views.py`, `urls.py`)**:
  - Qo'shimcha (additive, zero destructive SQL) `VocabBattleViolation` modeli va `0039_vocab_battle_violations` migratsiyasi qo'shildi (`test_migration_graph.py` yangilandi).
  - `POST /v1/vocabulary/battle/<pin_or_id>/violation`: ishtirokchi tomonidan tasdiqlangan, 2.5 soniyalik deduplikatsiya va o'quvchi boshiga cheklovga ega qoidabuzarlik qayd etish endpointi (`fullscreen_exit`, `tab_switch`, `window_blur`, `copy_attempt`, `context_menu`, `devtools_shortcut`).
  - `GET /v1/vocabulary/battle/<pin_or_id>/state`: mezbon o'qituvchi/admin uchun `violationAlerts` (`studentName`, `eventType`, `questionIndex`, `timestamp`), `totalViolations`, har bir ishtirokchining `violationCount`, `correctCount`, `totalWords`, `accuracy` va to'liq tartiblangan `participantResults` ro'yxatini qaytaradi (o'quvchilar esa boshqa ishtirokchilarning ogohlantirishlarini ko'rmaydi).
- **Backend Styled Excel (`.xlsx`) Results Export (`vocab_battle.py`, `vocab_battle_views.py`, `urls.py`)**:
  - `GET /v1/vocabulary/battle/<pin_or_id>/export-xlsx`: qat'iy RBAC (faqat mezbon o'qituvchi yoki `admin`/`super_admin`; o'quvchilar va begona ustozlar uchun `403`).
  - Mavjud `openpyxl` yordamida BestWay zumrad uslubidagi 2 varaqli workbook yaratiladi: **Sheet 1 — Results** (`#`, `Student Name`, `Correct`, `Total Words`, `Score (Correct / Total)`, `Accuracy (%)`, `Points`, `Violations`, `Violation Details`, `Missed Words`) va **Sheet 2 — Summary** (`Battle PIN`, `Vocabulary Set`, `Date`, `Total Players`, `Average Accuracy (%)`, `Most-Missed Words`).
- **Frontend Player Anti-Cheat Guard & Host Live Alerts + Excel Export (`VocabBattlePlayer.tsx`, `VocabBattleHost.tsx`, `VocabularyCatalogView.tsx`, `en.json`, `uz.json`)**:
  - `VocabBattlePlayer.tsx`: faol savollar vaqtida to'liq ekran so'rovi va qayta kirish tugmasi, fon skrollini qulflash (`overflow-hidden`), matn belgilashni cheklash (`select-none`), o'ng tugma (`contextmenu`), `copy`/`cut` va `Ctrl+C`/`Ctrl+U`/`F12`/`Ctrl+Shift+I` tugmalarini bloklash, `fullscreenchange` (`Esc`), `visibilitychange` (tab almashish) va `window.blur` hodisalarini darhol serverga yuborish hamda qat'iy ogohlantirish banneri qo'shildi.
  - `VocabBattleHost.tsx`: 1.5 soniyalik polling bilan jonli **Anti-Cheat Alert Toast / Feed**, o'yinchilar ro'yxatida qizil qoidabuzarlik nishonlari, yakuniy podium ostida barcha o'quvchilarning `Correct / Total` (masalan `8 / 10`), aniqlik % va qoidabuzarlik soni jadvali, **"Download Excel (.xlsx)"** tugmasi hamda bellashuv tugaganda avtomatik yuklab olish tugmachasi qo'shildi.
  - `en.json` va `uz.json` ga barcha yangi kalitlar ICU plural qoidalariga muvofiq qo'shildi.
- **Testlar va Tekshiruvlar**:
  - Backend: `python manage.py makemigrations --check --dry-run` (`No changes detected`) + `pytest tests/test_vocab_battle_anticheat_export.py tests/test_vocab_battle_winners.py tests/test_vocab_battle_and_lookup.py tests/test_migration_graph.py tests/test_migration_safety.py tests/test_pure_django_migrations.py` (**29 passed, 0 failed**).
  - Frontend: `npx tsc --noEmit` (0 errors), `npm run lint` (0 errors), `npm test` (**180/180** test files, **1,227/1,227** tests passed — jumladan `VocabBattle.spec.ts`, `messages-parity.spec.ts`, `plural-messages.spec.ts`, `no-hardcoded-ui-text.spec.ts`, `design-system.spec.ts`).

### 73-BLOK: Wave 2 — Phase 4: Final Bug-Hunt, Contract Audit & Release Readiness (branch `chore/e2e-smoke-and-bug-hunt`)
- **API Client, AbortController & Race-Condition Hardening (`api-client.ts`, `use-chat-unread.ts`, `command-palette.tsx`, `MessengerView.tsx`, `NewDmDialog.tsx`, `ShareCardDialog.tsx`, `messages/page.tsx`)**:
  - `api.get`/`post`/`put`/`patch`/`delete` ga ixtiyoriy `{ signal?: AbortSignal }`, `isAbortError()` va `fetchWithRefreshRetry` uchun abort-aware retry kutish qo'shildi.
  - `use-chat-unread.ts`: `notifyChatUnreadRefresh()` eski in-flight so'rovni `AbortController` bilan bekor qilib yangi o'qilmagan sonni kafolatlaydi; `401`/`403` da hisoblagich `0` ga tushiriladi va polling to'xtatiladi; chiqishda/unmountda so'rov bekor qilinadi.
  - `command-palette.tsx`: yopilganda/rol o'zgarganda barcha 4 ta dinamik qidiruv so'rovi `AbortController` orqali bekor qilinadi, barcha so'rovlar muvaffaqiyatsiz bo'lsa 60 soniyalik kesh bo'sh natija bilan zaharlanmaydi, chat natijalari `/messages?thread=<id>` chuqur havolasiga yo'naltiriladi va `scrollIntoView` xavfsiz chaqiriladi.
  - `MessengerView.tsx`, `NewDmDialog.tsx`, `ShareCardDialog.tsx`: suhbat almashtirilganda `loadThreads`, boshlang'ich yuklash, inkremental polling va `handleLoadOlder` so'rovlari `AbortController` bilan bekor qilinadi (`activeThreadIdRef` tekshiruvi bilan boshqa suhbat xabarlari aralashishi bartaraf etildi), `?thread=` deep-link qo'llab-quvvatlandi va `400`/`403`/`404`/`409`/`413`/`429` xato xabarlari foydalanuvchiga aniq ko'rsatiladi.
- **Exam Builder Auto-Save & Vocab Battle Reliability (`ExamBuilder.tsx`, `VocabBattleHost.tsx`, `VocabBattlePlayer.tsx`, `vocab_battle_views.py`)**:
  - `ExamBuilder.tsx`: auto-save so'rovi tarmoqda ketayotgan paytda foydalanuvchi tahrirlashni davom ettirsa (`editSeqRef`), eski so'rov tugaganda `dirty` holati noto'g'ri tozalanib yangi o'zgarishlar yo'qolishining oldi olindi.
  - `VocabBattleHost.tsx` & `VocabBattlePlayer.tsx`: polling so'rovlariga `AbortController` va avlod hisoblagichi (`stateGenRef`) qo'shilib, `Next` bosilganda eski poll javobi ekranni orqaga qaytarishi bartaraf etildi; o'quvchi javobi tarmoq xatosi bilan yuborilmasa tugmalar qayta bosish uchun ochiladi va xato xabari chiqadi.
  - `vocab_battle_views.py`: `POST /v1/vocabulary/battle/create` da noto'g'ri yoki chegaradan tashqari `questionCount` qiymatlari 500 o'rniga toza `400 VALIDATION_ERROR` qaytaradi.
- **Backend Chat RBAC, Digital SAT Result Card & i18n Plurals (`chat_service.py`, `messages/en.json`, `messages/uz.json`)**:
  - `chat_service.list_shareables()` da ustoz DM suhbatida boshqa ustozning guruh vazifalarini ko'rib qolish (va ulashishda `403` olish) holati ustozning faol guruhlari kesishmasi bilan qat'iy yopildi.
  - Digital SAT `result_card` va shareables javoblarida `scoreLabel` `"1420 / 1600"` ko'rinishida to'g'ri formatlandi.
  - `en.json` dagi `chat.groupMembersCount`, `commandPalette.wordsCount`, `commandPalette.membersCount` va `commandPalette.questionsCount` kalitlari ICU plural (`1 member` / `5 members`) formatiga o'tkazildi; `vocabBattle.player.answerFailed` `en.json` va `uz.json` ga qo'shildi.
- **Deploy & Migration Release Readiness (`docker-compose.yml`, `docker-compose.prod.yml`, `scripts/deploy-release.sh`)**:
  - `docker-compose.yml`, `docker-compose.prod.yml` va `scripts/deploy-release.sh` da `db-migrator` va singan havolalar yo'qligi tasdiqlandi; `python manage.py makemigrations --check --dry-run` -> `No changes detected`.
- **Regressiya Testlari va Yakuniy Tekshiruv**:
  - Backend: `test_migration_graph.py`, `test_migration_safety.py`, `test_pure_django_migrations.py`, `test_security_audit_hardening.py`, `test_sat_exam_track.py`, `test_vocab_runner_groups.py`, `test_assessment_offtopic_and_delivery.py`, `test_chat_messenger.py` (**86 passed, 0 failed**).
  - Frontend: `npx tsc --noEmit` (0 errors), `npm run lint` (0 errors), `npm test` (**180/180** test files, **1,224/1,224** tests passed — jumladan `use-chat-unread.spec.ts`, `command-palette-ui.spec.ts`, `VocabBattle.spec.ts`, `plural-messages.spec.ts`, `messages-parity.spec.ts`, `no-hardcoded-ui-text.spec.ts`, `design-system.spec.ts`, `role-routing.spec.ts`).

### 72-BLOK: Wave 2 — Phase 3: Global Command Palette, Mobile Responsive Polish & Skeleton/Optimistic UX (merged via PR #249)
- **Global Command Palette (`Ctrl+K` / `Cmd+K`) (`src/lib/command-palette.ts`, `src/components/app/command-palette.tsx`, `src/components/app/app-topbar.tsx`, `src/components/app/app-layout-shell.tsx`)**:
  - Qo'shimcha og'ir kutubxonasiz, to'liq klaviatura boshqaruviga (`Ctrl+K`/`Cmd+K`, `ArrowUp`/`ArrowDown`/`Enter`/`Esc`) va ARIA `dialog`/`combobox`/`listbox` atributlariga ega tezkor buyruqlar oynasi yaratildi hamda topbarga ixcham qidiruv tugmasi qo'shildi.
  - Rolga mos lahzalik sahifa va tezkor amallar (`Dashboard`, `Exams`, `Exam Builder`, `Create New Exam`, `Vocabulary`, `Subway Vocab Runner`, `Messages`, `Groups`, `Teacher Workspace`, `Results`, `Leaderboard`) hamda 60 soniyalik kesh bilan yengil endpointlar (`Groups`, `Vocabulary Sets`, `Mock Exams`, `Chat Threads`) bo'yicha lahzalik qidiruv qo'shildi.
  - Faol imtihon urinishi (exam attempt) vaqtida tasodifiy chalg'ishning oldini olish uchun `AppLayoutShell` da imtihon fullscreen rejimidan tashqarida ulandi.
- **Mobile Responsive Polish (360px – 430px Viewports)**:
  - **In-App Messenger (`MessengerView.tsx`)**: mobil bir panelli almashish, pastda qotirilgan (`sticky bottom-0`) yozish paneli, barmoqqa qulay (`44px`) ovozli xabar va ulashish tugmalari hamda `min-w-0` cheklovlari qo'shildi.
  - **Subway Vocab Runner (`VocabRunnerGame.tsx`)**: portret mobil ekranlarda kesilmaydigan start oynasi va savol kartasi, shuningdek kanvas ostida 3 yo'lakka to'g'ridan-to'g'ri bosiladigan (`min-h-[52px]`, faol yo'lak ajratmasi bilan) teginish tugmalari qo'shildi.
  - **Live Vocab Battle (`VocabBattlePlayer.tsx`, `VocabBattleHost.tsx`)**: mobil ekranlarda gorizontal skroll va matn kesilishisiz sig'adigan ixcham 2x2 javob panjarasi (`grid-cols-2`, `line-clamp-2 break-words`) joriy etildi.
  - **Profile / Results & Vocabulary Group Report (`results-progress-card.tsx`, `profile-view.tsx`, `VocabularyGroupReport.tsx`)**: barcha natija jadvallari `overflow-x-auto` bilan o'raldi, KPI kartalari (`grid-cols-2 sm:grid-cols-3 lg:grid-cols-6`) va tablar 360px ekranlarda toshib ketmaydigan qilindi.
- **Skeleton Loaders & Optimistic Chat UI (`VocabularyCatalogView.tsx`, `ExamBuilderList.tsx`, `profile-view.tsx`, `VocabularyGroupReport.tsx`, `MessengerView.tsx`, `MessageBubble.tsx`, `chat-types.ts`)**:
  - Oddiy spinner / `"Loading..."` o'rniga `/messages` (suhbatlar ro'yxati va xabar pufakchalari), `/vocabulary` (katalog panjarasi va guruh hisoboti), `/profile` (ball kartalari va urinishlar) hamda `/exam-builder` (mobil kartalar va desktop qatorlar) uchun semantik `<Skeleton />` yuklanish shablonlari qo'shildi.
  - `MessengerView.tsx` da matnli xabarlar uchun **Optimistic UI** qo'shildi: xabar darhol `"Sending…"` holati bilan paydo bo'ladi, server javobi bilan dublikatsiz uyg'unlashadi (`reconcileOptimisticMessage`), xatolikda esa bir bosishda **Retry** yoki toza **Dismiss** (rollback) imkonini beradi.
- **i18n, Dizayn Tokenlari va Testlar (`en.json`, `uz.json`, `command-palette.spec.ts`, `chat-messenger.spec.ts`, `design-system.spec.ts`, `no-hardcoded-ui-text.spec.ts`)**:
  - `commandPalette` va `chat` yangi kalitlari `en.json` va `uz.json` ga to'liq qo'shildi; `command-palette.tsx` va `app-topbar.tsx` dizayn-tizim va hardcode-siz i18n testlariga qo'shildi.
  - Frontend: `npx tsc --noEmit` (0 errors), `npm run lint` (0 errors), `npm test` (**178/178** test files, **1,219/1,219** tests passed).

### 71-BLOK: Wave 2 — Phase 2: In-App Messenger for Groups & Teacher-Student Communication (merged via PR #248)
- **Backend Models & Additive Pure Django Migration (`apps/core/models.py`, `migrations/0038_in_app_messenger.py`, `test_migration_graph.py`)**:
  - `ChatThread` (`group` | `direct`, 1:1 `Group` bilan avtomatik bog'lanish va deterministik `direct_key`), `ChatParticipant` (`last_read_at`, `muted`, `unique_chat_participant`) va `ChatMessage` (`text` | `voice` | `result_card` | `assignment_card` | `system`, `audio_key`/`audio_url`/`audio_duration_sec`, `metadata`, `edited_at`, `deleted_at`) faqat qo'shimcha (additive, zero destructive SQL) migratsiya bilan qo'shildi.
- **Backend REST API, RBAC, Voice Notes & Telegram Forward (`chat_service.py`, `chat_views.py`, `urls.py`)**:
  - `GET /v1/chat/threads` (faol guruhlar uchun guruh chatini avtomatik yaratish, arxivlangan guruhlarni chiqarib tashlash, `unreadCount` va oxirgi xabar ko'rinishi), `POST /v1/chat/threads/direct` (ustoz ↔ biriktirilgan o'quvchi DM), `GET/POST /v1/chat/threads/<id>/messages` (cursor pagination `?before`/`?after`, 2000 belgilik matn va bosiladigan `assignment_card`/`result_card` kartalarini RBAC va xavfsiz relative `href` tekshiruvi bilan yuborish), `POST /v1/chat/threads/<id>/read`, `GET /v1/chat/unread-count`, `GET /v1/chat/contacts`, `GET /v1/chat/shareables`.
  - `POST /v1/chat/threads/<id>/voice` & `GET /v1/chat/messages/<id>/audio`: 60 soniya / 5 MB cheklovli ovozli xabarlar (WebM/OGG/MP3/M4A) `file_signatures.py` + `seek(0)` magic-byte tekshiruvi bilan `private/chat_voice/` ga saqlanadi va faqat avtorizatsiyalangan ishtirokchilarga Range streaming orqali uzatiladi.
  - `POST /v1/chat/messages/<id>/forward-telegram`: faqat guruh ustoz/admini uchun bog'langan Telegram guruhiga `telegram_outbox` orqali idempotent va HTML-escape qilingan bir bosishda yo'naltirish.
- **Frontend Messenger UI, Live Badge & EN/UZ i18n (`messages/page.tsx`, `MessengerView.tsx`, `MessageBubble.tsx`, `VoiceRecorderBar.tsx`, `NewDmDialog.tsx`, `ShareCardDialog.tsx`, `MessagesBadgeButton`, `use-chat-unread.ts`, `chat-types.ts`, `nav.ts`, `proxy.ts`, `en.json`, `uz.json`)**:
  - Topbar va yon menyuga **Messages** bandi hamda ko'rinadigan tabda har 20 soniyada yangilanuvchi jonli o'qilmagan xabarlar nishoni (`useChatUnread`) qo'shildi.
  - Responsive ikki panelli `/messages` interfeysi: `All`/`Groups`/`Direct` filtrlari, qidiruv, **New DM** tanlagich, `Enter`/`Shift+Enter` yozish oynasi, 60 soniyagacha jonli taymer va oldindan tinglashga ega **Voice Note** yozgich (`MediaRecorder`), **Share Assignment / Result** tanlagich, bosiladigan vazifa/natija kartalari hamda Telegram bog'langan guruhlarda **"Send to Telegram"** tugmasi.
  - To'liq `en`/`uz` tarjimalar, semantik dizayn tokenlari (`design-system.spec.ts`) va hardcode-siz UI matnlari (`no-hardcoded-ui-text.spec.ts`) bilan himoyalandi.
- **Testlar va Tekshiruvlar**:
  - Backend: `python manage.py makemigrations --check --dry-run` (`No changes detected`) + `pytest tests/test_chat_messenger.py tests/test_migration_graph.py tests/test_migration_safety.py` (**11 passed, 0 failed**).
  - Frontend: `npx tsc --noEmit` (0 errors), `npm run lint` (0 errors), `npm test` (**177/177** test files, **1,210/1,210** tests passed, jumladan `chat-messenger.spec.ts`, `messages-parity.spec.ts`, `no-hardcoded-ui-text.spec.ts`, `design-system.spec.ts`, `role-routing.spec.ts`).

### 70-BLOK: Wave 2 — Phase 1: Exam Builder 2.0 (merged via PR #247)
- **Debounced Auto-Save & Local Undo/Redo (`ExamBuilder.tsx`, `undo-history.ts`, `GroupEditor.tsx`, `ReadingPassageEditor.tsx`, `ListeningPartEditor.tsx`, `WritingTaskEditor.tsx`, `SpeakingTaskEditor.tsx`, `*SectionPanel.tsx`, `OverviewPanel.tsx`)**:
  - Qoralama (draft) imtihonlar uchun 2.5 soniyali debounced avtomatik saqlash va aniq holat indikatori (`Saving…`, `All changes saved`, `Save failed — Retry`) qo'shildi; qo'lda `Save Draft` to'liq saqlandi va avtomatik saqlash yakunlanganda yoki kutilayotgan qoralama muvaffaqiyatli flush qilinganda ortiqcha `"Discard unsaved changes?"` ogohlantirishlari chiqmaydi.
  - Barcha faol bo'lim va savol muharrirlariga xotirani tejovchi 30 ta snapshot bilan chegaralangan (`DEFAULT_UNDO_LIMIT = 30`) lokal Undo/Redo (`Ctrl+Z` / `Ctrl+Shift+Z` / `Ctrl+Y`) va avtomatik saqlashdan so'ng ham bekor qilish tarixini yo'qotmaydigan `sync` mexanizmi qo'shildi.
- **Split-Screen Live Student Preview (`ExamBuilder.tsx`, `StudentPreview.tsx`, `preview-question-renderer.tsx`)**:
  - Desktop (`lg:` va undan katta) ekranlarda yoqib-o'chiriladigan **Split preview** rejimi qo'shildi: chap tomonda faol bo'lim/guruh/savol muharriri, o'ng tomonda esa mavjud CD-IELTS, Multilevel va Digital SAT o'quvchi komponentlarini (`StudentPreview`, `GappedContent`, `PreviewQuestionInput`, `ObjectiveQuestionInput`) dublikatsiyasiz qayta ishlatuvchi jonli o'quvchi ko'rinishi matn, variant va bo'shliqlar o'zgarganda darhol yangilanadi.
- **One-Click "Auto-Fix" in Validation & Import Review (`auto-fix.ts`, `checks.ts`, `ReviewPanel.tsx`, `persist.ts`)**:
  - Deterministik **Auto-Fix** dvigateli qo'shildi: ketma-ket savol raqamlashdagi takror/bo'shliqlarni (`1..N`) tuzatish (va `contentHtml` gap tokenlarini qayta xaritalash), `contentHtml` bo'shliq placeholderlarini savollar soni bilan moslashtirish, bo'sh/whitespace variantlarni tozalash hamda IELTS/Multilevel/Digital SAT uchun yetishmayotgan standart bo'lim vaqtlarini to'ldirish.
  - Tuzatilgan o'zgarishlar aniq xulosa bilan ko'rsatiladi, qoralama `dirty` belgilanadi va auto-save orqali 2-bosqichli to'qnashuvsiz saqlanadi.
- **Native HTML5 Drag & Drop Reordering (`reorder.ts`, `GroupEditor.tsx`, `ReadingPassageEditor.tsx`, `ListeningPartEditor.tsx`, `SectionPanel.tsx`, `ReadingSectionPanel.tsx`, `ListeningSectionPanel.tsx`, `SpeakingSectionPanel.tsx`, `unit-group-actions.tsx`)**:
  - Qo'shimcha og'ir kutubxonasiz HTML5 drag-and-drop orqali bo'lim ichidagi savol guruhlarini va guruh ichidagi savollarni sudrab tartiblash hamda tartib/raqamlash va inline bo'shliqlarni avtomatik qayta hisoblash qo'shildi.
- **i18n, Dizayn Tokenlari va Testlar (`en.json`, `uz.json`, `undo-history.spec.ts`, `auto-fix.spec.ts`, `reorder.spec.ts`)**:
  - Barcha yangi UI matnlari `en.json` va `uz.json` ga to'liq qo'shildi; semantik dizayn tokenlari saqlandi.
  - Frontend: `npx tsc --noEmit` (0 errors), `npm run lint` (0 errors), `npm test` (**176/176** test files, **1,187/1,187** tests passed, jumladan `messages-parity.spec.ts`, `no-hardcoded-ui-text.spec.ts`, `design-system.spec.ts`, `undo-history.spec.ts`, `auto-fix.spec.ts`, `reorder.spec.ts`).

### 69-BLOK: Production QA Fixes — Exam Builder Media Upload, Runner/Battle Viewport Layout, Profile Weak Points & Vocabulary Polish (branch `fix/qa-upload-runner-battle-ui`)
- **Exam Builder Media Upload & i18n (`route.ts`, `route.spec.ts`, `file_signatures.py`, `mock_media.py`, `content_media.py`, `legacy_authoring.py`, `exam-builder/*`)**:
  - Next.js backend proxy (`frontend/src/app/api/backend/[...path]/route.ts`) da oqimli (`ReadableStream`) `multipart/form-data` yuklashlarda `content-length` sarlavhasi saqlanib qoladigan qilindi (va hop-by-hop `transfer-encoding` olib tashlandi) — natijada Django `MultiPartParser` `CONTENT_LENGTH` ni to'g'ri oladi va `request.FILES` bo'sh kelib `NO_FILE` berishi bartaraf etildi; muddati tugayotgan JWT cookie bilan oqimli yuklashdan oldin proaktiv token yangilash qo'shildi.
  - `file_signatures.py` va media upload viewlarda (`mock_media.py`, `content_media.py`, `legacy_authoring.py`) magic-byte tekshiruvidan so'ng `seek(0)` majburiy tiklanishi ta'minlandi; PNG, JPEG, WebP, GIF, MP3 (ID3 + raw frame sync), WAV, OGG, M4A/MP4 va WebM fayllarining barchasi to'liq qo'llab-quvvatlandi.
  - Hardcode qilingan o'zbekcha `"Fayl yuklanmadi (audio yoki image)"` xato matni o'rniga `en`/`uz` i18n kalitlari (`uploadNoFile`, `uploadInvalidType`, `uploadFileTooLarge`, `uploadError`) va server xato detali ko'rsatilishi qo'shildi; `"1 questions"` → `"1 question"` ko'plik shakli tuzatildi.
- **Subway Vocab Runner (`runner_game_service.py`, `VocabRunnerGame.tsx`, `en.json`, `uz.json`)**:
  - `_primary_meaning` va `conciseRunnerLabel` `:` / ajratuvchilardan oldingi qisqa tarjimani (~32 belgigacha) oladi; 3D yo'lak qutilari shrift o'qilishi yaxshilandi.
  - 1366x768 desktop ekranda HUD, savol/Tinglash paneli, 3D trek va pastki boshqaruv qatori kesilmasdan sig'adigan qilib viewport o'lchami sozlandi; Run Complete oynasi `max-h-[85vh] overflow-y-auto` fixed modalga o'tkazildi va XP banneri to'liq `en`/`uz` tarjimaga o'tkazildi.
- **Live Vocab Battle (`VocabularyCatalogView.tsx`, `VocabBattlePlayer.tsx`, `VocabBattleHost.tsx`)**:
  - Desktop savol konteyneri `max-w-3xl` gacha kengaytirildi, 2x2 javob tugmalari ixcham (`line-clamp-2` + qisqa matn + kichikroq vertikal padding) qilib 1366x768 ekranga skrollsiz to'liq sig'adigan qilindi.
- **Profile Weak Points & Vocabulary Builder / Group Report (`score-prediction-card.tsx`, `VocabularyBuilder.tsx`, `VocabularyGroupReport.tsx`)**:
  - Profile Weak Points xaritasida `0% error` / `100% accuracy` (va `>= 80%`) kategoriyalar zaif nuqta sifatida chiqarilmaydi; barcha turlar kuchli bo'lganda ijobiy bo'sh holat (`weakPointsAllStrong`) ko'rsatiladi.
  - `VocabularyBuilder` dagi `ADD A WORD` maydonlari 2x2 responsive panjaraga o'tkazilib placeholder kesilishi bartaraf etildi, `ACTION` ustunidagi `Edit` + Delete bitta gorizontal qatorda (`whitespace-nowrap`) saqlandi.
  - `VocabularyGroupReport` da birlik/ko'plik (`1 miss`/`2 misses`, `1 result`/`2 results`) va `ENG_UZB` / `UZB_ENG` rejim nishonlari (`ENG → UZB` / `UZB → ENG`) tuzatildi.
- **Testlar va Tekshiruvlar**:
  - Backend: `pytest tests/test_security_audit_hardening.py tests/test_vocab_runner_groups.py tests/test_runner_game.py` (**30 passed, 0 failed**).
  - Frontend: `npx tsc --noEmit` (0 errors), `npm run lint` (0 errors), `npm test` (**174/174** test files, **1,174/1,174** tests passed).

### 68-BLOK: Phase 5 — Off-Topic Score Enforcement, Scoring & Teacher Handoff Hardening, and Telegram Group Results (branch `feat/assessment-offtopic-and-group-results`)
- **Off-Topic / Out-of-Topic AI Prompts & Deterministic Server-Side Score Caps (`assessment_prompts.py`, `assessment_quality.py`, `assessment_results.py`, `assessment_providers.py`)**:
  - IELTS va Multilevel (CEFR) Writing (Task 1 & Task 2) hamda Speaking (Parts 1, 2, 3) promptlari va JSON sxemasi aniq topshiriq matniga nisbatan mavzu mosligini baholashni hamda `topic_relevance` (`on_topic` | `partially_off_topic` | `off_topic` | `memorized_or_irrelevant`) va `off_topic_reason` maydonlarini qaytarishni majburiy qildi.
  - Python server tomonida deterministik cheklovlar (`enforce_topic_relevance_part_caps`) joriy qilindi:
    - **IELTS Writing / Speaking**: `off_topic` / `memorized_or_irrelevant` uchun TA/TR va vazifa bandi `<= 3.5` (umuman aloqasiz/gibberish matnda `<= 2.0`), `partially_off_topic` uchun `<= 5.0` qilib cheklanadi; `off_topic=True`, `needs_review=True` va pasaytirilgan confidence (`<= 0.65`) belgilanadi.
    - **Multilevel Writing / Speaking**: `off_topic` / `memorized_or_irrelevant` uchun `<= 25%` (`max=5` -> `<= 1.0`, `max=6` -> `<= 1.5`, B2/C1 inflyatsiyasini to'liq to'sadi), `partially_off_topic` uchun `<= 50%` (`2.5/5`, `3.0/6`) qilib cheklanadi.
  - Adjudication (`combine`) ikki baholash orasidan qattiqroq `topic_relevance` belgisini saqlaydi; eski saqlangan evaluatsiyalar va `feedback_edit` bilan 100% orqaga moslik saqlandi.
- **Per-Section Scoring & Teacher Handoff Hardening (`assessment.py`, `mock_grading.py`, `mock_submission_snapshots.py`, `homework_scoring.py`, `teacher_gradebook.py`)**:
  - `assessment.finish()` `off_topic` / `needs_review` holatida `status='NEEDS_REVIEW'`, `failure_code='OFF_TOPIC_REVIEW_REQUIRED'` belgilaydi va biriktirilgan ustozga ichki `Notification` hamda idempotent Telegram ogohlantirish (`off_topic_review:...`) yuboradi.
  - `teacher_grade_attempt()` da IELTS umumiy bandi uchun rasmiy chorak-band yaxlitlash (`round_half`, 6.25 -> 6.5) tuzatildi hamda Multilevel override paytida `overall_score` va `cefr_level` atomar yangilanishi ta'minlandi; `assessment.review()` da `recompute(..., notify_if_completed=True)` orqali yakunlangan baho o'zgartirilganda ham o'quvchi va ota-onaga bildirishnoma yuborilishi kafolatlandi.
  - `teacher_gradebook.build_gradebook()` va `assessment.for_attempt()` ustozga `offTopic`, `topicRelevance`, `offTopicReason` hamda `needsTeacherReview` maydonlarini chiqaradi (o'quvchiga esa faqat ustoz tasdiqlaganidan so'ng ko'rsatiladi).
- **Telegram Group Results & Classroom Delivery Hardening (`exam_report.py`, `exam_report_delivery.py`, `telegram_notify.py`, `telegram_views.py`)**:
  - `POST /v1/groups/<group_id>/telegram-report` endpointida topshiriqning aynan shu guruhga tegishliligi (`cohort__classroom_id=group.id`) bo'yicha qat'iy egalik tekshiruvi qo'shildi va ixtiyoriy `includeLeaderboard` orqali bog'langan Telegram guruhga reytingli hisobot yuborish (`deliver_group_summary`) qo'llab-quvvatlandi.
  - `exam_report.build()` har bir talaba qatorida `offTopicSkills` ni jamlaydi; `exam_report_delivery.pages()` `⚠️ Off-topic` va `🛡️` proctoring belgilarini xavfsiz HTML escaping bilan chiqaradi hamda yakuniy sahifa footer qo'shilganda ham `PAGE_LIMIT` (`<= 3500 < 4096`) dan oshmasdan toza sahifalarga bo'linadi.
  - `homework_group_report(..., reason="manual")` va `deliver_group_summary()` reviziya asosidagi deterministik `dedupe_key` bilan to'liq idempotent qilindi (qayta urinishda dublikat xabar yuborilmaydi).
- **Frontend UI & Translations (`assessment-types.ts`, `assessment-panel.tsx`, `teacher-evaluation-dialog.tsx`, `assessment-panel.spec.ts`, `messages/en.json`, `messages/uz.json`)**:
  - `AssessmentCard` va `TeacherEvaluationDialog` da semantik dizayn tokenlari hamda to'liq `uz`/`en` tarjimalari bilan `topicRelevance` badge va `offTopicReason` ogohlantirish bloki ko'rsatiladi (o'quvchiga faqat yakuniy natija tasdiqlangach ochiladi).
- **Testlar va Tekshiruvlar**:
  - Backend: `tests/test_assessment_offtopic_and_delivery.py` + `test_assessment*.py` + `test_ielts_rubric_and_calibration.py` + `test_grading_consistency.py` + `test_teacher_grading_and_export.py` + `test_result_card.py` + `test_telegram_outbox.py` + `test_phase3_telegram_classroom.py` + `test_phase4_acceptance.py` (**312 passed, 3 skipped, 66 subtests passed**); `makemigrations --check --dry-run` (`No changes detected`).
  - Frontend: `npx tsc --noEmit` (0 errors), `npm run lint` (0 errors), `npx vitest run --maxWorkers=2` (**174/174** test files, **1,171/1,171** tests passed).

## Jarayonda
- `feat/fix-practice-bugs-and-speaking-ai` tarmog'ini commit qilib push qilish, `main` ga PR ochish, CI tekshiruvlarini kuzatish va barcha tekshiruvlar yashil bo'lgach squash-merge qilish.

## Keyingi qadamlar
- `feat/fix-practice-bugs-and-speaking-ai` PR barcha CI tekshiruvlaridan o'tgach `main` ga squash-merge qilish va lokal `main` ni sinxronlash.
- Production Contabo VPS ga yangi relizni zero-downtime deploy qilish (yangi DB migratsiyasi talab qilinmaydi) va HTTP 200 OK tekshirish.

## Muhim qarorlar
- Writing baholash mantiqi backendda yagona `writing_rubric.py` modulida saqlanadi: IELTS task bandi 4 mezon o'rtachasini 0.5 ga yaxlitlaydi, Overall `(T1+2*T2)/3`; Multilevel Writing 4 mezon (`content`, `organization`, `vocabulary`, `grammar`) bo'yicha task bali va /16→/75 jadval + CEFR beradi; frontend `writing-grading.ts` xuddi shu qoidalarni jonli hisob uchun takrorlaydi.
- Yangi AI grading `openrouter/free` + free fallback zanjiridan foydalanadi va mavjud approved natijani buzmaslik uchun yangi `AssessmentJob` generation yaratadi (`NEEDS_REVIEW`, `TEACHER_CONFIRMATION_REQUIRED`); o'quvchiga faqat o'qituvchi tasdiqlagan natija ochiladi.
- Backend model o'zgarishlarsiz (zero destructive SQL, zero migration) amalga oshirildi: structured feedback mavjud JSON maydonlarda saqlanadi va API javobida `writingReport` sifatida taqdim etiladi.
- Telefon raqamlarini normallashtirish backend (`apps/core/phone_utils.py`) va frontend (`frontend/src/lib/phone.ts`) da bir xil qoidalar asosida yozildi: `+998XXXXXXXXX` kanonik formati saqlanadi, `+999` zaxira kodi va noto'g'ri uzunlikdagi `+998` raqamlari aniq validatsiya xatosi bilan rad etiladi, ammo kirishda (login) `regexp_replace` fallback orqali bazadagi eski bo'sh joyli raqamlar ham darhol topiladi (zero destructive SQL / zero manual DB edit).
- `api-client.ts` orqali barcha GET/mutation metodlariga ixtiyoriy `{ signal?: AbortSignal }` qo'shilib, polling va qidiruv hooklarida (`use-chat-unread`, `CommandPalette`, `MessengerView`, `VocabBattle`) eskirgan javoblar (stale-response race) to'liq bekor qilinadigan qilindi.
- `ExamBuilder` auto-save mexanizmi `editSeqRef` orqali saqlash boshlangandagi tahrir versiyasini qayd etadi, shuning uchun so'rov ketayotgan paytda kiritilgan yangi tahrirlar hech qachon `dirty=false` bo'lib yo'qolmaydi.
- Global Command Palette tashqi og'ir kutubxonalarsiz (~300 qator toza React + pure helper) yozildi va ochilgandagina yengil endpointlarni 60 soniyalik kesh bilan yuklaydi (bundle va 4GB RAM uchun minimal yuklama).
- Optimistic chat xabarlari `optimistic-` prefiksi bilan ajratiladi, shuning uchun inkremental polling (`?after=`) hech qachon vaqtinchalik ID ni serverga yubormaydi va server javobi kelganda dublikatsiz almashtiriladi.

### 67-BLOK: Phase 4 — Set-Based Subway Vocab Runner, Group Assignments & Exam Vocabulary (merged via PR #244)
- **Backend Models & Additive Pure Django Migration (`apps/core/models.py`, `migrations/0037_vocab_runner_groups_and_exam_tracks.py`, `test_migration_graph.py`)**:
  - `VocabularySet.exam_track` (`general` / `ielts` / `multilevel` / `sat`) hamda kengaytirilgan daraja belgilari (`C2`, `ACADEMIC`, `MULTILEVEL`, `SAT`), `HomeworkAssignment.vocabulary_activity` (`any` / `quiz` / `runner` / `srs`) va `RunnerGameSession` modeli faqat qo'shimcha (additive, non-destructive) Django migratsiyasi orqali qo'shildi (`makemigrations --check --dry-run` 0 ta o'zgarish).
- **Set-Based, Assignment-Scoped, Exam-Track & Missed-Words Runner (`runner_game_service.py`, `runner_game_views.py`)**:
  - `GET /v1/games/runner/questions` endi `setId`/`collectionId`, `assignmentId`, `track` (`ielts` / `multilevel` / `sat`), `mode=missed` (SRS va mock imtihondan Click-to-Vocab orqali saqlangan/xato so'zlar) hamda aniq `wordIds` (bir bosishda xato so'zlarni qayta mashq qilish) parametrlarini qo'llab-quvvatlaydi.
  - To'plam so'zlaridan boy va anti-spoiler savol turlari (`translation`, `synonym`, `fill_blank`, `audio`) hosil qilinadi (`fill_blank` da audio/TTS hech qachon yuborilmaydi).
  - Yakunlangan yugurishlar `RunnerGameSession` ga `vocabulary_set_id` va `assignment_id` bilan saqlanadi, vazifaga ulangan yugurishlarda `HomeworkSubmission` (`source="vocabulary_runner"`) avtomatik yangilanadi, xato so'zlar `UserWeakWord` ga yoziladi va guruh/vazifa kesimida `GET /v1/games/runner/leaderboard` taqdim etiladi.
- **Teacher Group Vocab & Runner Assignments + Analytics (`vocabulary_views.py`, `vocabulary_service.py`, `vocabulary_homework.py`, `teacher_views.py`, `teacher_workspace.py`, `urls.py`)**:
  - `POST /v1/teacher/vocabulary/assign`, `POST /teacher/workspace/groups/<id>/homework`, `POST /groups/<id>/assignments` va `POST /teacher/assignments` orqali ustoz bitta yoki bir nechta o'z faol guruhlariga lug'at to'plamini `runner` / `quiz` / `srs` / `any` faoliyat formatida qat'iy RBAC nazorati bilan biriktira oladi.
  - `GET /v1/vocabulary/sets/<id>/report`, `GET /groups/<id>/assignments/<aid>/vocabulary-results` va `GET /teacher/workspace/homework/vocabulary/<aid>/results` javoblarida talaba kesimida Runner bajarilishi, eng yuqori ball, aniqlik, seriya, yetakchilar jadvali va guruhda eng ko'p xato qilingan so'zlar jamlanadi.
- **Frontend Runner, Teacher Group Flow & Vocabulary Catalog (`VocabRunnerGame.tsx`, `VocabularyCatalogView.tsx`, `VocabularyBuilder.tsx`, `CreateAssignmentModal.tsx`, `VocabularyGroupReport.tsx`, `VocabularyAssignment.tsx`, `assign-homework.tsx`, `classroom-assignments.tsx`, `homework-results.tsx`, `en.json`, `uz.json`)**:
  - `/vocabulary/runner` URL parametrlarini (`?setId=`, `?assignmentId=`, `?mode=missed`, `?track=ielts|multilevel|sat`), 4 ta boshlang'ich rejim tabini (**Quick Mix**, **Assigned Homework**, **Exam Sets**, **My Saved / Missed**), anti-spoiler audio tugmasini va yakuniy ekranda **"Retry Missed Words"** + **"Back to Assignment / Set"** amallarini qo'llab-quvvatlaydi.
  - `VocabularyBuilder`, `CreateAssignmentModal`, `AssignHomework` va `ClassroomAssignments` da imtihon yo'nalishi (`IELTS`/`Multilevel`/`SAT`) hamda guruhlarga **Subway Vocab Runner** (yoki Quiz/SRS) formatida biriktirish oqimi qo'shildi; `VocabularyGroupReport` to'liq `uz`/`en` i18n ga o'tkazilib Runner natijalari va xato so'zlar tahlili qo'shildi.
  - `/vocabulary` katalogiga **All / IELTS / Multilevel / SAT / My Saved Words** tablari, biriktirilgan lug'at vazifalari kartalari hamda har bir to'plam/vazifa kartasida to'g'ridan-to'g'ri **"Play Runner"** tugmasi qo'shildi.
- **Testlar va Tekshiruvlar**:
  - Backend: `tests/test_vocab_runner_groups.py` + `test_runner_game.py` + `test_milestone5_runner_vocab_sets.py` + `test_vocabulary_*.py` + `test_migration_graph.py` + `test_migration_safety.py` + `test_teacher_workspace.py` (**93 passed, 15 subtests passed**).
  - Frontend: `npx tsc --noEmit` (0 errors), `npm run lint` (0 errors), `npm test` (**174/174** test files, **1,170/1,170** tests passed, jumladan `VocabRunnerGame.spec.ts`, `VocabularyPhase4.spec.ts`, `messages-parity.spec.ts`, `no-hardcoded-ui-text.spec.ts` va `design-system.spec.ts`).

### 66-BLOK: Digital SAT Exam Track, Section Builder, Importer & 400–1600 Scoring (branch `feat/digital-sat-track`)
- **Backend Digital SAT Schema, Authoring & Scoring (`apps/legacy_schema/models.py`, `0002_digital_sat_enums.py`, `sat_scoring.py`, `mock_authoring.py`, `mock_scoring.py`, `mock_rules.py`, `exam_programs.py`, `exam_timing.py`, `exam_blueprint.py`)**:
  - `ExamProgram.SAT`, `MockExamType.SAT`, `MockSkill` (`rw_module_1`, `rw_module_2`, `math_module_1`, `math_module_2`) va `MockQuestionType.MATH_SPR` faqat qo'shimcha (additive, non-destructive) `ALTER TYPE ... ADD VALUE IF NOT EXISTS` migratsiyasi bilan qo'shildi (`makemigrations --check --dry-run` 0 ta o'zgarish).
  - Reading & Writing (Module 1 & 2, 32 min) va Math (Module 1 & 2, 35 min) uchun bo'limma-bo'lim va to'liq 4 modulli yaratish/tahrirlash, Math SPR (grid-in) sonli ekvivalentlik (`0.5`, `.5`, `1/2`, manfiy sonlar, aralash kasrlar, davriy kasrlar) hamda avtomatik 400–1600 (R&W 200–800 + Math 200–800, 10 ballik qadam) baholash dvigateli yaratildi.
  - `mock_import_validate.py`, `mock_imports.py`, `mock_parse.py`, `mock_export.py` va `GET /v1/mock/exam-imports/sat-template` orqali SAT JSON shablonlari, qisqa JSON importi, dry-run tekshiruvi va kasrlarni buzmaydigan bulk-paste parser qo'shildi.
  - O'quvchi javob kalitlari (`correctAnswers`, `acceptedVariants`, `reviewExplanation`) yakunlanmagan urinishlarda qat'iy yashiriladi.
- **Frontend Exam Builder, Runner & SAT Result Screen (`frontend/src/lib/sat.ts`, `ExamSetup.tsx`, `Sidebar.tsx`, `SectionPanel.tsx`, `JsonImportDialog.tsx`, `import-templates.ts`, `objective-question-input.tsx`, `sat-result-breakdown.tsx`, `mock-result-view.tsx`, `messages/en.json`, `messages/uz.json`)**:
  - `ExamSetup`, `Sidebar`, `SectionPanel` va `JsonImportDialog` da Digital SAT turi, modullar bo'yicha tahrirlash va 5 ta tayyor Digital SAT JSON shabloni qo'shildi.
  - `ObjectiveQuestionInput` da Math SPR sonli kiritish (jonli qiymat ko'rinishi bilan), yengil formula formatlash va SAT MCQ uchun variantni chizib tashlash (eliminator) qo'shildi.
  - `SatResultBreakdown` va `AttemptScoreSummary` da 400–1600 umumiy ball, R&W (200–800), Math (200–800) va har bir modul kesimidagi aniqlik/xato tahlili (`uz`/`en` tarjimalari bilan) chiqariladi.
- **Testlar va Tekshiruvlar**:
  - Backend: `tests/test_sat_exam_track.py` va 23 ta template fixture tekshiruvi (`204 passed, 23 subtests passed`).
  - Frontend: `npx tsc --noEmit` (0 errors), `npm run lint` (0 errors), `npm test` (`173/173` test files, `1,163/1,163` tests passed, jumladan `sat-exam-track.spec.ts` va i18n parity).

### 65-BLOK: Pure Django Schema Ownership & Migration Consolidation (branch `refactor/pure-django-migrations`)
- **Django-Managed Platform Schema (`apps/legacy_schema/models.py`, `apps/legacy_schema/migrations/0001_initial.py`, `apps/legacy_schema/migrations/sql/0001_initial_postgres.sql`)**:
  - `LegacyModel.Meta.managed = True` yoqildi va 39 ta platforma modeli hamda 21 ta PostgreSQL ENUM turi uchun `SeparateDatabaseAndState` asosidagi idempotent, destruktiv SQL siz (`CREATE TABLE IF NOT EXISTS`, `CREATE INDEX IF NOT EXISTS`, `pg_constraint` tekshiruvi, `reverse_sql=RunSQL.noop`) `legacy_schema.0001_initial` migratsiyasi yaratildi.
  - `StudentProfile.available_programs` uchun `PgEnumCharField` + `PgEnumArrayField` qo'shildi (`ExamProgram[]` massivlarini psycopg3/Django ORM orqali to'g'ri yozish va o'qish uchun).
  - `MockQuestion.objects.bulk_create(..., batch_size=1)` (`mock_authoring.py`) tuzatildi — real PostgreSQL `"MockQuestionType"` enum ustunida Django 5.2 `UNNEST` turi nomuvofiqligi bartaraf etildi.
- **Zero-Downtime Pre-Cutover Bridge & Verification (`bootstrap_legacy_migrations.py`, `check_legacy_schema.py`, `check_mock27.py`, `verify_next_migration_upgrade.py`)**:
  - Mavjud production bazalarda (`core` migratsiyalari qo'llangan, `legacy_schema.0001_initial` hali yozilmagan holatda) `InconsistentMigrationHistory` xatosining oldini oluvchi fail-closed va idempotent `manage.py bootstrap_legacy_migrations` buyrug'i qo'shildi.
  - `check_legacy_schema` va `check_mock27` `_prisma_migrations` o'rniga `django_migrations` (`legacy_schema.0001_initial`) hamda 39 ta managed modelni tekshirishga o'tkazildi.
  - `verify_next_migration_upgrade.py` Node/Prisma CLI siz sof PostgreSQL + Django orqali oldingi Prisma+Django bazasidan ko'tarish va barcha ma'lumotlar saqlanishini tasdiqlaydi.
- **Compose, Deploy & CI Consolidation (`docker-compose.yml`, `scripts/deploy-release.sh`, `.github/workflows/ci.yml`)**:
  - `docker-compose.yml` dan `db-migrator` servisi va `backend.depends_on.db-migrator` olib tashlandi; `scripts/deploy-release.sh` va CI `bootstrap_legacy_migrations` + `manage.py migrate --noinput` + `makemigrations --check --dry-run` ketma-ketligiga o'tkazildi (`backend/prisma/`, `common/schema_validation.py` va `config/prisma_migrations.json` ushbu PR da tegilmasdan saqlandi).
- **Testlar (`test_pure_django_migrations.py`, `test_migration_safety.py`, `test_migration_graph.py`, `test_phase1.py`, `test_release_deploy.py`)**:
  - `legacy_schema` managed holati, destruktiv DDL taqiqi, `bootstrap_legacy_migrations`, `check_legacy_schema` va real PostgreSQL FK/ENUM qoidalari uchun testlar qo'shildi hamda yangilandi.

### 64-BLOK: Security Audit Hardening — Proctoring, Live Exam Rooms, Gradebook & Upload Paths (branch `fix/security-audit-hardening`)
- **Live Exam Room RBAC & Ownership (`exam_mode_views.py`, `live_exam_service.py`, `throttling.py`, `settings/base.py`)**:
  - `GET /live-room/<room_pin>/proctor-status` uchun `require_role("teacher", "admin", "super_admin")` qo'shildi va `assert_session_manager(actor, session)` yordamchisi chiqarilib `get_monitor_data`, `export_session_excel`, `get_proctor_status`, `close_session` hamda `handle_proctor_action` bo'ylab majburiy qilindi (cross-teacher IDOR va talaba PII sizib chiqishi bartaraf etildi).
  - `GET /mock/live-rooms/pin/<pin>` va `GET /mock/live-rooms/<room_id>` javoblari minimal join maydonlari bilan cheklandi, guruh/qatnashchi ruxsat tekshiruvlari va 6 xonali PIN qidiruvi uchun `LiveRoomPinThrottle` (`10/min`) qo'shildi.
- **Server-Authoritative Strict Proctoring v2 & Dashboard Scope (`proctoring.py`, `proctoring_views.py`, `live_exam_guard.py`)**:
  - `proctor_event_view` va `proctor_heartbeat_view` mijozdan keladigan `isStrict: false` qiymatini qabul qilmaydi; `is_attempt_strict()` (`attempt.mode == "timed"` / `ProctorExamPolicy`) server-avtoritar qilindi va `is_strict` hech qachon `True` dan `False` ga tushirilmaydi.
  - `_authorized_attempt_queryset()` ichida `enrolled_students` tarmog'idan boshqa o'qituvchi nazoratidagi urinishlar chiqarib tashlandi va `live_exam_guard.py` dagi `LiveExamSession`/`LiveExamParticipant` ustun nomlari (`group_id`, `teacher_id`, `joined_at`) tuzatildi.
- **Gradebook Group Isolation (`teacher_gradebook.py`)**:
  - `_attempt_group_map()` va `group_options` o'qituvchilar uchun qat'iy `Group.objects.filter(teacher_id=actor.id)` bilan cheklandi; mos kelmagan qatorlar `—` sifatida belgilanadi.
- **Upload Streaming, Magic-Byte Validation & Dependency Patching (`route.ts`, `file_signatures.py`, `mock_media.py`, `content_media.py`, `topic_service.py`, `legacy_authoring.py`, `mock_attempt_views.py`, `requirements/base.txt`)**:
  - Next.js `/api/backend/[...path]` proxy'sida katta/multipart yuklamalarda to'liq `ArrayBuffer` buferlash olib tashlandi (1 MiB chegarali replay buferi + `ReadableStream` oqimli uzatish va muddati o'tgan access cookie uchun proaktiv refresh).
  - Barcha media yuklash yo'llariga (rasm, audio, video, OCR) magic-byte imzo tekshiruvi qo'shildi.
  - `PyJWT==2.15.1` va `djangorestframework==3.18.3` ga xavfsiz patch yangilandi (`next@16.4.6` va `sharp@0.35.5` allaqachon joriy CVE lardan himoyalangan).

### 63-BLOK: Strict Mode v2, 3x Teacher Proctoring & Interactive CD-IELTS Post-Exam Review Mode (branch `feat/strict-proctoring-and-cd-review`)
- **Milestone 1 — Backend Server-Authoritative Strict Proctoring Engine & Heartbeat API (`models.py`, `migrations/0036_strict_proctoring_v2.py`, `proctoring.py`, `proctoring_views.py`, `mock_attempts.py`, `mock_submissions.py`, `urls.py`)**:
  - Yangi Django-boshqariluvchi `ProctorExamPolicy`, `ProctorAttemptState` va `ProctorEvent` modellari qo'shildi (`db_constraint=False`, Prisma jadvallari o'zgartirilmadi; `test_migration_safety.py` & `test_migration_graph.py` 100% PASS).
  - 1500ms hodisalarni birlashtirish (coalescing), `<2000ms` tasodifiy fokus uzilishlarini `LOW` telemetriya sifatida filtrlab noto'g'ri strike'dan himoyalash, `>=3000ms` uzoqlashuv / `FULLSCREEN_EXIT` / `SPLIT_SCREEN` / `PASTE_ATTEMPT` / `BURST_INPUT` / `TAB_CLOSED` / `DUPLICATE_SESSION` bo'yicha xavf bali (`0–100`) va avtomatik bloklash (`strike_count >= max_strikes`, `>15s` uzoqlashuv yoki `DUPLICATE_SESSION`) joriy qilindi.
  - Bloklangan strict urinishlarda barcha javob/audio saqlash so'rovlari server tomonidan HTTP `423 PROCTOR_LOCKED` bilan rad etiladi.
  - `POST .../proctor/event/` (`fetch` va `navigator.sendBeacon` `text/plain` + HMAC `sessionSignature`), `POST .../proctor/heartbeat/` (`>20s` `OFFLINE_GAP`, `DUPLICATE_SESSION`), hamda o'qituvchi endpointlari (`unlock`, `warn`, `force-submit`, `invalidate`, `live`, `timeline`) qo'shildi.
- **Milestone 2 — Frontend Strict Mode v2 Browser Lockdown (`strict-proctoring.ts`, `strict-proctor-overlay.tsx`, `exam-locker.tsx`, `mock-runner.tsx`, `api-client.ts`)**:
  - Faqat Strict Exam Mode da faollashadi (Practice va oddiy imtihonlar to'liq erkin): boshlash/davom ettirishdan oldin Fullscreen talab qilinadi, Chromium brauzerlarda `navigator.keyboard.lock(['Escape', 'F11'])` va BestWay Desktop (`bw-tauri`) kiosk eslatmasi ko'rsatiladi.
  - Fokus/ekran yo'qolishi bilan 0ms shaffof bo'lmagan blur pardasi savollarni yashiradi, aniq `away_duration_ms` + `skill`/`question_ref` o'lchanadi; split-screen, multi-monitor, Writing `PASTE_ATTEMPT` va `>80` belgilik `BURST_INPUT`, DevTools va native right-click (CD-IELTS Highlight/Clear popover'ini buzmasdan) nazorat qilinadi; `pagehide`/`beforeunload` da `navigator.sendBeacon` bilan `TAB_CLOSED` yuboriladi.
  - Heartbeat orqali server-sinxron **Exam Frozen — Waiting for Teacher Unlock** qulfi, jonli o'qituvchi ogohlantirish banneri hamda `forceSubmit`/`invalidated` darhol ijro etiladi.
- **Milestone 3 — 3x Teacher Proctoring: Live Dashboard, Telegram Instant Alerts & Forensic Timeline (`proctoring_alerts.py`, `teacher_gradebook.py`, `LiveProctorDashboard.tsx`, `ForensicTimelineDrawer.tsx`, `IntegrityBadge.tsx`, `AllStudentsBandGradebook.tsx`, `homework-results.tsx`, `teacher-home.tsx`)**:
  - `HIGH`/`CRITICAL` hodisalarda (Strike 2+, Auto-Lock, `>15s` away, `PASTE_ATTEMPT`, `DUPLICATE_SESSION`, `TAB_CLOSED`) asinxron, 5s timeoutli, rate-limited Telegram ogohlantirishlari (`TELEGRAM_BOT_TOKEN` + o'qituvchi `telegram_chat_id` / ixtiyoriy `PROCTOR_TELEGRAM_CHAT_ID`; sozlanmagan bo'lsa xavfsiz no-op).
  - `/teacher/results?tab=proctor` ichida 5s pollingli (tab ko'rinishiga moslashuvchi + Pause), ovozli signal va Browser Notification qo'llab-quvvatlovchi **Live Proctoring** paneli hamda bir bosishlik **Unlock**, **Send Warning**, **Force Submit**, **Invalidate** amallari qo'shildi.
  - Gradebook, Live Proctor va natija ekranlarida yaxlitlik nishonlari (`Clean`, `Review`, `Flagged`, `Locked`, `Invalidated`) bosilganda to'liq **Forensic Integrity Timeline** paneli ochiladi.
- **Milestone 4 — Interactive CD-IELTS Post-Practice / Post-Exam Review Mode (`mock_attempts.py`, `cd-review.ts`, `CdReviewScreen.tsx`, `CompletionShared.tsx`, `groups/*.tsx`, `objective-question-input.tsx`, `mock-result-view.tsx`)**:
  - Qo'shimcha audio timestamp DB migratsiyasisiz yakunlangan urinish javoblarida `userAnswer`, `canonicalAnswer`, `correctAnswers`, `status` (`correct` | `wrong` | `unanswered`) hamda rasm/audio review URL lari taqdim etildi.
  - `MockResultView` da **"Review Answers in Exam View"** (`Xatolarni test ichida ko'rish`) tugmasi orqali haqiqiy CD-IELTS maketida har bir savol yonida yashil `✓` yoki qizil `✗` + yashil to'g'ri javob pillari, to'liq ochiq Listening audio paneli (`Play/Pause`, `-10s`, `+10s`, scrubber, tezlik `0.75x–1.5x`, ovoz), yonma-yon spikerli Transcript / Reading Passage va `Locate` orqali matndan dalilni sariq ajratish, bazani o'zgartirmaydigan **"Retry wrong answers"** (`Fixed X of Y`) rejimi hamda rangli pastki navigator (`All`/`Wrong only`, `← Results`) qo'shildi (`en.json`/`uz.json` va Light/Dark/Cream/High-Contrast mavzulari bilan to'liq mos).
- **Milestone 5 — Yakuniy tekshiruv**:
  - Django `pytest`: **1,768 passed, 0 failed** (5 skipped).
  - Frontend `npm run lint`: **0 errors**; `npx tsc --noEmit`: **0 errors**; `npx vitest run`: **171/171 test files, 1,146/1,146 tests passed**; `npm run build`: **100/100 pages compiled cleanly**.

### 62-BLOK: 5-Bosqichli E2E Imtihon, Teacher Gradebook, Vocabulary UX & Subway Runner Overhaul (branch `feat/exam-e2e-vocab-runner-overhaul`)
- **Milestone 1 — Exam JSON Import Integrity, Listening Audio/Transcript Sync & Mixed-Group UI (`mock_import_validate.py`, `mock_imports.py`, `exam_import_service.py`, `mock_attempts.py`, `listening-engine.tsx`, `group-adapter.ts`, `CompletionShared.tsx`)**:
  - `audioScript`/`transcript`/`script` va `audioUrl`/`audio`/`mediaUrl` JSON kalitlari normallashtirildi; qayta importda eskirgan template skript/savollar hamda `MockListeningConfig` tozalanadi; audio-skript mos kelmasligi bo'yicha ogohlantirishlar qo'shildi.
  - Exam va Practice rejimlarida yagona kanonik `resolveListeningPartMedia()` va `review_evidence` manbasi birlashtirildi.
  - `partitionMixedGroup` aralash savol guruhlarini (`matching` + `multiple_choice`, `map_labelling` + `multiple_choice` + `short_answer`) ketma-ket bir jinsli kichik guruhlarga ajratadi; yo'riqnomada so'z limiti aniq ko'rsatilganda takroriy `GroupWordLimitBanner` bostiriladi.
- **Milestone 2 — 4-Skill Student Exam Execution Hardening (`exam-response-progress.tsx`, `speaking-recorder.tsx`, `exam-group-block.tsx`)**:
  - Writing Task 1 (150+) va Task 2 (250+) real-vaqt so'z hisoblagichida kam so'z uchun submitni bloklamaydigan ogohlantirish holati kuchaytirildi.
  - Speaking qismlarida Part 1/2/3 belgilari, Part 2 uchun 1 daqiqa tayyorgarlik + 2 daqiqa nutq taymeri (avto-to'xtash va `Skip Prep & Record`), muvaffaqiyatsiz yuklashdan tiklanish (`Discard`/retry) va mikrofonsiz matnli zaxira rejimi qo'shildi.
- **Milestone 3 — Teacher Grading Workspace & All-Students Band Gradebook (`mock_grading.py`, `teacher_gradebook.py`, `urls.py`, `mock-result-view.tsx`, `AllStudentsBandGradebook.tsx`, `homework-results.tsx`)**:
  - Teacher baholash javobi qayta hisoblangan `sectionBands`, `overallBand` (`.25 -> .5`, `.75 -> keyingi butun`), `overallScore` va `cefrLevel` ni qaytaradi; Writing ko'rib chiqishda so'z soni va Task 1 (`Task Achievement`) / Task 2 (`Task Response`) mezonlari aniq ajratildi (Multilevel/CEFR saqlangan).
  - Yangi `GET /v1/teacher/exam-gradebook` va `/teacher/results` ichidagi **All-Students Band Gradebook** jadvali barcha talabalarning L/R/W/S va Overall ballarini filtr (Group, Exam, Status, Search), saralash, `Grade`/`View Report` amallari va CSV eksport bilan ko'rsatadi.
- **Milestone 4 — Vocabulary Practice (Topshirish) UX Overhaul (`VocabularyQuizRunner.tsx`, `question-types.ts`, `vocabulary/[id]/page.tsx`, `vocabulary_service.py`, `vocabulary_questions.py`, `en.json`, `uz.json`)**:
  - Audio sozlamalari karta o'rtasidan yuqori-o'ng ixcham popoverga ko'chirildi; `UZB -> ENG`, `SPELLING` va `FILL_BLANK` da javobni ochib qo'ymaydigan anti-spoiler TTS kafolatlandi.
  - Chap `A/B/C/D` nishonlari, klaviatura tugmalari (`1–4`/`A–D`, `Enter`, `R`), o'zbekcha tarjima va inglizcha izohni vizual ajratish, bir qatorli `Stop practice` + ixcham `Points rule` tooltip, progressiv spelling yordamlari (`First letter` -> `Masked letters`) va yakuniy **Retry missed words** mashqi qo'shildi.
- **Milestone 5 — Subway Vocab Runner Overhaul (`runner-engine.ts`, `VocabRunnerGame.tsx`, `runner_game_service.py`, `runner_game_views.py`)**:
  - To'qnashuvdan oldin to'g'ri darvozani yashil rangda ochib qo'yadigan spoiler xatosi bartaraf etildi (barcha 3 darvoza neytral; faqat to'qnashuvda yashil/qizil chaqnaydi).
  - Aniq perspektiva geometriyasi (`gateRectForLane`) barcha darvozalarni 3 yo'lak chegarasi ichida ushlab turadi; ixcham HUD (Lives, Score, Streak/Combo `x2`/`x3`, Progress, Mute, Pause `Esc`/`Space`), `1/2/3` va click/swipe boshqaruvi, vizual effektlar hamda start ekranidan **Vocabulary Sets** tanlash (`setId`) qo'shildi.

### 61-BLOK: PR #237 CI Xatolarini Tuzatish (`CI / django` & `CI / frontend`, branch `feat/cd-ielts-exam-ui`)
- **Django CI (`mock_catalog.py`, `mock_rules.py`, `mock_submissions.py`)**:
  - `mock_catalog.py` da `shape_exam()` ichida `normalized_map_input_mode` importi yo'qligi sababli kelib chiqqan `NameError` tuzatildi.
  - `mock_rules.py` da `normalized_map_input_mode()` va `objective_group_issues()` xarita (`map`/`diagram`) tekshiruvlari `contentLayout: "document"` bo'lgan aralash guruhlarda (masalan, `listening-part-2` Q11–15 `map_labelling` + Q16–20 `multiple_choice`) faqat `map_labelling` savollari bilan cheklandi.
  - `mock_submissions.py` da `saved_result()` `attempt.exam` mavjud bo'lmagan test stublarida (`SimpleNamespace`) `AttributeError` bermasligi uchun `_exam_type(attempt)` yordamchisi qo'shildi.
- **Frontend CI (`objective-question-input.tsx`)**:
  - `compact` rejimda `"Answer selected on this device"` matnini yashirgan holda radio tugmalar uchun `Clear` tugmasi qayta tiklandi (`objective-question-input.spec.ts` 3/3 PASS, `exam-response-progress.spec.ts` 10/10 PASS, `npx tsc --noEmit` 0 xato).

### 60-BLOK: CD-IELTS Exam UI — 5-bosqich: IELTS Band vs Multilevel CEFR Ajratish, Natija Mavzusi Saqlanishi & Yakuniy Tekshiruv (branch `feat/cd-ielts-exam-ui`)
- **4-bosqich smoke tekshiruvi**: `cbt-annotated-text.spec.ts` (3/3) va `mock-runner-timer.spec.ts` (5/5) = 8/8 PASS.
- **IELTS Band (`0.0–9.0`) vs Multilevel (`CEFR`) ajratish (`mock_scoring.py`, `mock_attempts.py`, `mock_submissions.py`)**:
  - Rasmiy IELTS Listening / Academic Reading / General Training Reading jadvallari hamda `.25 -> .5` / `.75 -> keyingi butun` overall yaxlitlash tekshirildi.
  - API javoblariga `gradingSystem` (`"ielts"` vs `"multilevel"`), bo'limlarda `bandScore`, `correct`, `total` maydonlari qo'shildi (`mock_attempts.detail()` dagi Phase 3 `normalized_map_input_mode` yetishmagan importi tuzatildi).
  - IELTS urinish javoblarida (`summary`, `detail`, `saved_result`, `submit`) `cefrLevel=None` qaytariladi (Multilevel uchun `cefrLevel` to'liq saqlanadi).
- **Natija ekrani UI va High-Contrast mavzu saqlanishi (`mock-result-view.tsx`, `ielts-result-breakdown.tsx`, `en.json`, `uz.json`, `types.ts`, `mock-runner.tsx`)**:
  - IELTS bo'lim mashqida va to'liq mockda **IELTS Band Score** (`Band 4.0`, `10/40 correct`) ko'rsatiladi; `"The overall score and CEFR level appear after a full exam"` hamda CEFR nishonlari IELTS dan butunlay olib tashlandi (faqat Multilevel'da ko'rsatiladi).
  - `MockResultView` faol `bw_exam_settings` (`exam-theme-yellow-on-black`, `exam-theme-black-on-cream`, matn o'lchami) ni `Finish` dan keyin ham saqlab qoladi va chop etishda toza qoladi.
  - Full-mock `Listening -> Reading -> Writing` o'tishida `goNextSection` ortiqcha part indeksi, fokus holati va listening review flaglarini tozalaydi.
- **Tekshiruv**: `tests.test_ielts_band_and_result_separation` (4/4 PASS), `mock-result-view.spec.ts` (23/23 PASS), `ielts-result-phase5.spec.ts` (3/3 PASS), `npx tsc --noEmit` (0 xato).

### 59-BLOK: CD-IELTS Exam UI — 4-bosqich: Reading Split-Pane, Matching, Headings, MCQ & TFNG Renderlari (branch `feat/cd-ielts-exam-ui`)
- **Polimorf Reading & Choice renderlari (`frontend/src/components/mock/groups/`)**:
  - `group-adapter.ts` & `QuestionGroupDispatcher.tsx`: `matching`, `matching_headings`, `multiple_choice`, `multi_select`, `true_false_notgiven`, `yes_no_notgiven` turlari yangi ixcham renderlarga yo'naltirildi; `stripRedundantPassageTitle`, `parseMcqOptionBadge`, `parseMatchingHeadingOption`, `parseSharedOptionEntry`, `resolveMultiSelectCount` qo'shildi.
  - `MatchingSharedOptionsGroup.tsx`: umumiy `Options Box` guruh boshida **1 marta** chiqariladi; har bir savolda ixcham `A–G` harf tugmalari (`optionsReusable === false` da ishlatilgan harflar xiralashtiriladi).
  - `MatchingHeadingsGroup.tsx`: `List of Headings` ochiq paneli drag-and-drop va click-to-assign (har ikkala yo'nalishda) hamda slot ichidagi `×` tozalash tugmasi bilan joriy qilindi; eski `<select>` kartalar va ortiqcha bannerlar olib tashlandi.
  - `McqGroup.tsx` & `TfngGroup.tsx`: `A/B/C/D` harf belgilari, `multi_select` (`Choose TWO/THREE`) maksimal tanlov chegarasi, ixcham `TRUE | FALSE | NOT GIVEN` va `YES | NO | NOT GIVEN` segmentli tugmalari joriy qilindi.
- **Reading Split-Pane sayqallash & `mock-runner.tsx` qisqartirish (`2579 -> 1780` qator, `-799` qator)**:
  - `cbt-annotated-text.tsx`: Reading matnlarida `A`, `B`, `C` abzats belgilari ofsetlarga ta'sir qilmasdan ajratib ko'rsatildi (`highlightParagraphMarkers`).
  - `mock-runner.tsx` & `exam-group-block.tsx`: `GroupBlock`, `EssayQuestionEditor`, `QuestionInput` alohida `exam-group-block.tsx` ga chiqarildi; quyi savol guruhlarida takroriy passage sarlavhalari tozalandi; `objective-question-input.tsx` kompakt holatida `"Answer selected on this device"` yozuvi olib tashlandi.
- **Tekshiruv**: `npx tsc --noEmit` (0 xato); `question-groups.spec.ts` (9/9) va `phase4-groups.spec.ts` (7/7) = 16/16 PASS.

### 58-BLOK: CD-IELTS Exam UI — 3-bosqich: Regressiya tuzatishi, `mock-runner.tsx` modulizatsiyasi & Django xarita validatsiyasi (branch `feat/cd-ielts-exam-ui`)
- **2-bosqich regressiya tuzatishi (`theme-provider.tsx`, `mock-runner.tsx`)**: `ThemeProvider`siz test/headless muhitda `useTheme()` har renderda yangi obyekt qaytargani sababli `MockRunner`dagi `useEffect` cheksiz render siklini keltirib chiqarayotgan xato bartaraf etildi (`FALLBACK_THEME` barqarorlashtirildi va `setExamSettings` tenglik tekshiruvi qo'shildi). 4 ta Listening/Timer testi: 15/15 PASS.
- **`mock-runner.tsx` qisqartirildi (`2642 -> 2579` qator, `-63` qator)** va `frontend/src/components/mock/groups/` arxitekturasi joriy qilindi:
  - `group-adapter.ts`: `groupQuestionsForIelts` va `resolveGroupRendererType` (eski `items`/tekis `MockQuestion[]` va zamonaviy `MockGroup` yozuvlari uchun orqaga moslashuvchi adapter, Phase 4 Reading turlari izolyatsiyalangan).
  - `QuestionGroupDispatcher.tsx` & `CompletionShared.tsx`: Listening/Visual bloklarni polimorf router orqali yo'naltirish va umumiy gapped/prompt komponentlari.
  - `FormTableCompletionGroup.tsx` & `NoteSummaryCompletionGroup.tsx`: Guruh darajasida yagona so'z cheklovi (har bir input ostida takrorlanmaydi), deklarativ highlight saqlanadi.
  - `MapDiagramLabelGroup.tsx`: Chap yopishqoq `object-contain` (`uncropped`) + `Enlarge` zoom modali (`G` kabi pastki belgilar qirqilmaydi), rasmsiz guruhlar uchun ogohlantirish, o'ngda `letter_select` (so'z cheklovisiz kompakt harf tugmalari) va `word_input` (guruh sarlavhasida so'z cheklovi + matn kiritish) qat'iy ajratildi.
- **Django validatsiya va `inputMode` normallashtirish (`mock_rules.py`, `mock_import_validate.py`, `mock_authoring.py`, `mock_catalog.py`, `mock_attempts.py`, `cd_exam_views.py`)**: `map`/`diagram`/`map_labelling` guruhlari uchun rasm majburiyligi, `letter_select` vs `word_input` hamda `wordLimit`/`answerRule`/`options` mosligi (aralash rejimlar rad etiladi) joriy qilindi va API javoblariga orqaga moslashuvchan `inputMode` qo'shildi.
- **Tekshiruv**: `npx tsc --noEmit` (0 xato); `question-groups.spec.ts` (9/9), `mock-runner-timer.spec.ts` (5/5), `listening-engine` + `listening-scheduled` + `mock-runner-timer` + `mock-runner-late-exam` (15/15); Django `tests.test_mock_rules` (14/14).

### 57-BLOK: CD-IELTS Exam UI — 2-bosqich: React-Safe Gapped Highlights, CD-IELTS Listening Audio State Machine & Compact Practice Bar (branch `feat/cd-ielts-exam-ui`)
- **React-Safe `GappedContent` Highlighting (`frontend/src/components/mock/gapped-content.tsx`)**: Qo'lda `TreeWalker` orqali `<mark>` o'rash o'rniga `html-react-parser` ichida matn tugunlarini `[start, end)` ofsetlar bo'yicha deklarativ React `<mark>` elementlariga bo'lish joriy qilindi (`data-inline-slot="true"` inputlar yonida yozilganda `removeChild` / DOM moslashuv xatolari butunlay yo'qotildi).
- **CD-IELTS Listening Audio & Timer State Machine (`frontend/src/lib/listening-exam-machine.ts`, `listening-engine.tsx`, `mock-runner.tsx`, `cbt-section-stepper.tsx`)**: Har bir qismdagi alohida `Play audio (once only)` tugmalari o'rniga yagona uzluksiz CD-IELTS oqimi (`IDLE -> PART_1 -> PART_2 -> PART_3 -> PART_4 -> FINAL_REVIEW (2:00) -> READY_TO_SUBMIT`) joriy qilindi; `IDLE` holatida umumiy taymer qulflanadi, qismlar avtomatik almashadi, sahifa yangilanganda saqlangan vaqt/server jadvali bo'yicha tiklanadi, exam rejimida pauza/seek/rewind berilmaydi (faqat ovoz balandligi).
- **Compact Practice Audio Bar & Non-Overlapping Audioscript (`listening-engine.tsx`, `mock-runner.tsx`)**: Practice rejimida ijro, `-10s`, `+10s`, tezlik, ovoz va `Audioscript` tugmalari bitta ixcham yopishqoq qatorga (~48–52px) birlashtirildi; `Audioscript` yon split-panel (`practice-audioscript-pane`) ko'rinishida savollar ustiga chiqmaydigan qilib chiqarildi.
- **Tekshiruv**: `npx tsc --noEmit` (0 xato); `gapped-content.spec.ts` (4/4), `listening-exam-machine.spec.ts` (6/6).

### 56-BLOK: CD-IELTS Exam UI — 1-bosqich: Word-Snap Highlight Engine, Theme Tokens & Synced Navigator (branch `feat/cd-ielts-exam-ui`)
- **Word-Boundary Highlight Engine (`frontend/src/lib/highlight-engine.ts`)**: `Intl.Segmenter` (Unicode regex zaxirasi bilan) yordamida yarim kesilgan so'z tanlovlari (`Co[mplete]`, `reg[arded as a probl]em`) to'liq so'z chegaralariga tekislandi; double-click oxiridagi bo'sh joy tozalanadi. `TreeWalker` matn tugunlari orqali teglararo (`<strong>`, `<em>`, `<td>`) xavfsiz belgilash joriy qilindi (`surroundContents` olib tashlandi) va nisbiy matn ofsetlari har bir bo'lim/passaj bo'yicha (`CbtAnnotatedText`, `GappedContent`, `CdExamView`) alohida saqlanadi.
- **Yagona mavzu va High-Contrast tokenlari (`globals.css`, `exam-settings.ts`, `theme-provider.tsx`)**: Listening/Reading dagi nomuvofiq highlight uslublari birxillashtirildi; Black/Yellow High Contrast rejimida belgilangan matn `#FACC15` fon va `#000000` matn (`text-decoration: none`) bilan berildi; tanlangan mavzu barcha imtihon yo'nalishlari bo'yicha `localStorage` + hodisalar orqali saqlanadi.
- **Imtihon sarlavhasi va navigator sinxronizatsiyasi (`mock-runner.tsx`, `cbt-section-stepper.tsx`, `en.json`, `uz.json`)**: `No pending edits` yozuvi ixcham sinxronlash indikatori (ikonka + `Saved` / `Saving...` / `Offline`) bilan almashtirildi; pastki savol navigatori faol belgisi `onFocusCapture` va `IntersectionObserver` orqali ko'rinib turgan savol bilan sinxronlandi.
- **Tekshiruv**: `npx tsc --noEmit` (0 xato); `highlight-engine.spec.ts` (5/5), `cbt2-phase2.spec.ts` (5/5), `cbt-annotated-text.spec.ts` (3/3), `runner-status-chips.spec.ts` (4/4), `exam-settings.spec.ts` (5/5), `gapped-content.spec.ts` (3/3).

### 55-BLOK: Exam Builder 2.0 — JSON import/eksport, 18 ta ishlaydigan shablon, CEFR Multilevel (2026-11-22) — branch `claude/blissful-planck-wa3s0n`
- **Tasdiqlangan xatolar tuzatildi**: Import oynasidagi 12 shablondan 3 tasi (Full CBT, Writing, Speaking) server importeri tomonidan rad etilardi; "Multi-Level Full CBT" aslida IELTS Listening/Reading (88 savol) edi — platformaning `UZBMB_MULTILEVEL_EN_2026_V2` blueprintiga ko'ra qayta qurildi (35 + 35 + 3 vazifa + 4 qism); to'liq 4 ko'nikmali IELTS paketi savol raqamlari ko'nikmalar bo'yicha qayta boshlangani uchun hech qachon import bo'lmasdi; bir nechta task-guruhli Reading full mock readiness'dan o'tmasdi.
- **Yangi**: `GET /mock/exams/<id>/export[?skill=]` (faqat egasi/admin, kalitlar bor; talaba 403) va ro'yxat/muharrirdagi "Export JSON"; import → eksport → qayta import 18 shablonning har biri uchun aynan bir xil (pytest, PostgreSQL). Ixtiyoriy maydonlar: `cefrLevel`, `skillTags`, `evidenceText`, `audioStartSec`, guruh `maxScore`/`stimulusRef`. Migratsiya yo'q.
- **Import oynasi**: 3 bosqich, doimo ko'rinadigan footer, bitta scroll; IELTS/CEFR × ko'nikma shablon tanlovi; "JSON syntax error at line X, column Y"; paket ko'rinishi (bo'limlar, savollar, raqamlar, daqiqalar); xatolar `Reading › group 1 › Q5 › correctAnswers` ko'rinishida; manzil tekshiruvdan keyin, mos kelmaydigan qoralamalar o'chirilgan; muharrirdan "Import JSON" shu qoralamani tanlaydi.
- **Tekshiruv**: `docs/EXAM_BUILDER_TEST_REPORT.md`; Playwright `scripts/e2e-local/exam-builder-2.mjs` 64/64. Hujjatlar: `docs/EXAM_BUILDER_AUDIT.md`, `docs/EXAM_BUILDER_IMPLEMENTATION.md`, `docs/EXAM_JSON_SCHEMA.md`, `docs/EXAM_BUILDER_USER_GUIDE.md`.

### 54-BLOK: IELTS CBT 2.0 — Talaba imtihon interfeysi, natijalar tahlili va xatolarni batafsil ko'rib chiqish (2026-11-22) — PR #213, branch `feat/bestway-ielts-cbt-2`
- **PR #212 CI blokerini tuzatish va sinxronizatsiya**:
  - `tests/test_smart_import_v2.py::test_15_owner_html_or_synthetic_fixture` testida Linux CI muhitida 3 != 40 xatosi keltirib chiqargan noto'g'ri sintetik matn o'rniga platformadan mustaqil, 3 ta to'liq passage va 40 ta pozitsiyali realistik IELTS Reading fixture o'rnatildi.
  - `parse_smart_text_v2` da `in_answer_section` qoidalari mustahkamlandi: savollar diapazoni (`Questions X-Y`) uchraganda javoblar bo'limi holati xavfsiz reset qilinadi va savol belgisi (`?`) bilan tugagan qatorlar kalit deb xato hisoblanmaydi.
  - PR #212 bo'yicha GitHub Actions CI (Analyze JS/TS, Analyze Python, Django regressions/Postgres/HTTP, Frontend build/lint/test) 4/4 to'liq PASS bo'ldi (`2e6b776`).
  - `feat/bestway-ielts-cbt-2` (PR #213) ga PR #212 o'zgarishlari force-pushsiz toza merge qilindi (`a08acab`).
- **Reading CBT talaba interfeysi**:
  - Chap panel: to'liq passage matni, sarlavhasi, paragraflar, matnni belgilash (highlight), mustaqil aylantirish (independent scrolling), o'lchamini sozlash uchun `ReadingSplitDivider`, o'qish uchun qulay `font-serif leading-relaxed text-fg/95` tipografiyasi.
  - O'ng panel: faqat tanlangan passajga tegishli savollar, guruh yo'riqnomalari, interaktiv javob boshqaruvi, aniq tanlangan javob holati, mustaqil aylantirish.
  - Yuqori boshqaruv paneli: BESTWAY rasmiy logotipi, imtihon nomi, server taymeri bo'yicha qolgan vaqt, 40 ta savoldan javoblanganlar hisoblagichi (`Answered / 40`), yorug'/qorong'u mavzu, matn o'lchamini kattalashtirish/kichiklashtirish, topshirish tugmasi.
  - Quyi navigatsiya paneli: 1–40 savollar tugmalari, Passage 1, 2, 3 bo'limlarini tanlash, javoblangan/javoblanmagan/belgilangan (flagged) vizual indikatorlari, ixtiyoriy savolga to'g'ridan-to'g'ri sakrash.
  - Mobil ko'rinish: "Matn" (Passage) va "Savollar" (Questions) tablari, tablar o'rtasida o'tganda aylantirish o'rni va kiritilgan javoblar to'liq saqlanadi, qulay sensorli nishonlar.
- **Barcha IELTS Reading savol turlarining to'liq qo'llab-quvvatlanishi**:
  - Multiple Choice, True/False/Not Given, Yes/No/Not Given.
  - Matching Headings, Matching Information, Matching Features (barcha matching turlari uchun mos variantli tanlov interfeysi ta'minlandi).
  - Sentence Completion, Summary Completion, Note Completion, Short Answer.
  - Ko'p tanlovli klasterlar ("Choose THREE" bloklari): qisqa variantli harflarda (A, B, C, D, E) tanlovlarni bekor qilmaydigan ko'p tanlovli toggle mantiqi to'g'rilandi (`toggleObjectiveOption`); 3 ta tanlov mustaqil saqlanadi, tartibidan qat'i nazar har bir to'g'ri variant mustaqil 1 ball keltiradi, umumiy 40 ballik tizim buzilmaydi. Imtihon paytida kalitlar sir saqlanadi.
- **Listening CBT interfeysi**:
  - 4 ta bo'lim (Section 1–4), 40 ta savol, audio ijro progressi, qat'iy vaqt hisobi, navigatsiya, xatoliklarni boshqarish, bo'lim audiolari va vaqt tamg'ali audio mosligi saqlanadi.
- **Ishonchli avtosaqlash (Autosave)**:
  - Saqlanmoqda / Saqlandi / Xatolik holatlari; navbatda kutilayotgan javoblar to'liq serverga jo'natilmaguncha imtihon yakunlanmaydi; uzilishlar va qayta yuklashlarda xavfsiz.
- **IELTS Natijalar Tahlili Ekrani (`IeltsResultBreakdown`)**:
  - To'g'ri (/40), Noto'g'ri, Javobsiz ko'rsatkichlari, IELTS Band bali, Sarflangan vaqt (daqiqalarda).
  - Bo'limlar kesimidagi batafsil tahlil: Reading uchun 3 ta passage (P1, P2, P3), Listening uchun 4 ta section (S1, S2, S3, S4) aniqlik ko'rsatkichlari va progress barlari.
  - Rasmiy Academic va General Training ballar jadvali tushuntirishlari.
  - Amaliyot (Practice) rejimida Band bali ko'rsatilishi taqiqlandi (S4 qoidasi).
- **Xatolarni batafsil ko'rib chiqish (`ResultReviewTable`)**:
  - Qulay filtrlash: Barchasi (All), Noto'g'ri (Wrong), Javobsiz (Unanswered), To'g'ri (Correct), Belgilangan (Flagged).
  - Bo'limlar bo'yicha guruhlash: Reading uchun Passage bo'yicha, Listening uchun Section bo'yicha guruhlash va har bir guruh uchun to'g'ri javoblar ko'rsatkichi (`X/Y to'g'ri`).
  - Talaba javobi, rasmiy kalit, holat, tushuntirish, matn/audio transkript dalili (Passage / Audio transcript evidence), olingan ball.
- **Writing va Speaking integratsiyasi**:
  - Listening → Reading → Writing → Speaking → Natijalar safari saqlanadi. Obyektiv bo'limlar tekshirilgach, Writing/Speaking baholash kutilayotganligi aniq ko'rsatiladi va chala umumiy band to'qilmaydi.
- **Tekshiruv**:
  - Mock komponentlar testlari: 44 ta fayl, 280/280 test o'tdi (100% PASS).
  - Yangi testlar: `ielts-result-breakdown.spec.ts` (4 test), `result-review-table.spec.ts` (6 test), `objective-question.spec.ts` (14 test), `mock-result-view.spec.ts` (22 test).
  - Dizayn tizimi: `src/design-system.spec.ts` (74/74 passed).
  - TypeScript: `npx tsc --noEmit` (0 xato).
  - Backend: `pytest` mock parse/authoring/scoring/attempts testlari (94 passed, 1 skipped).
  - Next.js: `npm run build` muvaffaqiyatli yakunlandi (100 sahifa).
- **Git & PR**: Branch `feat/bestway-ielts-cbt-2`, muallif: `Komiljon Roziyev <kruziyev0@gmail.com>`, Zero AI attribution qoidasi to'liq ta'minlandi.

### 53-BLOK: Smart Exam Import v2 — 4 ta IELTS ko'nikmasi (Listening, Reading, Writing, Speaking), universal tahlil va saqlash (2026-11-22) — PR #212, branch `fix/bestway-smart-import-v2`
- **4 ta ko'nikma uchun to'liq tahlil va import arxitekturasi**:
  1. *Listening*: 4 ta bo'lim (Section 1–4), 40 ta savol (1–10, 11–20, 21–30, 31–40), bo'lim yo'riqnomalari, so'z cheklovlari (masalan: `NO MORE THAN TWO WORDS`), barcha savol turlari (Form/Note/Table/Flowchart/Sentence completion, Map and Plan labelling, Matching, Multiple Choice, Short Answer, Multi-select). Har bir bo'lim uchun alohida audio yoki vaqt tamg'ali yagona audio qo'llab-quvvatlanadi. Audio yuklanmagan bo'lsa imtihon DRAFT sifatida saqlanadi, to'liq bo'lmagan Listening imtihonini nashr etish bloklanadi.
  2. *Reading*: 3 ta passage, 40 ta pozitsiya, barcha IELTS Reading savol turlari (TFNG, YNNG, Matching Headings/Features/Information, Summary/Sentence/Note completion, Multi-select cluster Q38–40) to'liq saqlab qolindi.
  3. *Writing*: IELTS Academic (Task 1: jadvallar, grafiklar, xaritalar, jarayon diagrammalari, rasm yo'riqnomalari, 150 so'z; Task 2: insho savoli, 250 so'z) hamda General Training (Task 1: xat va punktlar; Task 2: insho). Asl topshiriq matni va rasm kalitlari saqlanadi; sun'iy intellekt orqali soxta avtomat band ball to'qilishi man etildi, topshiriqlar rasmiy o'qituvchi rubrikasi orqali baholanadi.
  4. *Speaking*: Part 1 (shaxsiy tanishuv va intervyu mavzulari), Part 2 (Cue card, asosiy mavzu, nuqtalar, 60 s tayyorgarlik va 120 s nutq vaqtlari), Part 3 (chuqurlashtirilgan munozara savollari). Har bir qism alohida saqlanadi va mavjud audio yozib olish hamda baholash tizimi bilan integratsiya qilingan (`type: "speaking_task"`).
- **Universal Import Interfeysi (`SmartBulkImportModal.tsx`)**:
  - 1-qadam: 4 ta ko'nikmadan birini tanlash (Listening, Reading, Writing, Speaking) va mos namunaviy matnlar.
  - 2-qadam: Ko'nikmaga mos tahlil va tahrirlash (Writing uchun Task 1 & 2 kartalari, rasm kaliti, so'z limiti; Speaking uchun Part 1, Part 2 Cue card vaqtlari, Part 3; Reading/Listening uchun Passage/Section tablari).
  - 3-qadam: Ko'nikmaga mos talaba prevyusi, yetishmovchiliklar tahlili, Listening audiosi bo'lmasa qoralama (DRAFT) sifatida saqlash haqida aniq ogohlantirish.
- **Xavfsiz ma'lumotlar bazasi integratsiyasi**:
  - Mavjud `MockExam`, `MockSection`, `MockQuestionGroup`, `MockQuestion` modellari qayta ishlatildi, yangi ortiqcha sxemalar qo'shilmadi.
  - Atomik tranzaksiya (`transaction.atomic()`), bo'limlar izolyatsiyasi (faqat import qilingan modul yangilanadi, boshqa modullar saqlanib qoladi), talabalar topshirgan urinishlariga ziyon yetkazilmaydi.
  - Duration minutes: Listening: 40 daqiqa, Reading: 60 daqiqa, Writing: 60 daqiqa, Speaking: 14 daqiqa.
- **Tekshiruv**:
  - Backend: `pytest backend-django/tests/test_smart_import_v2.py` (23/23 passed, 100%), mock scoring & authoring testlari (43 passed, 1 skipped).
  - Frontend: `npx vitest run src/design-system.spec.ts` (74/74 passed), `npx vitest run src/components/exam-builder/` (17 fayl, 90 passed), Next.js 16.3.6 production build muvaffaqiyatli (0 TypeScript xatosi, 100 sahifa).
- **Git & Mualliflik**: Branch `fix/bestway-smart-import-v2`, `Komiljon Roziyev <kruziyev0@gmail.com>`, Rule 2 (Zero AI Attribution) 100% ta'minlandi.

### 52-BLOK: Smart Exam Import v2 — ko'p matnli (multi-passage) tahlil, xavfsiz ommaviy import va 3 bosqichli workflow (2026-11-22) — PR #212, branch `fix/bestway-smart-import-v2`
- **Tuzatilgan fundamental muammolar**:
  1. *Global hint zaharlanishi*: `_detect_type_hint` barcha savollarga global qo'llanib, "not given" uchragan joyda boshqa turdagi (YNNG, bo'sh joy to'ldirish) savollarni ham TFNG ga aylantirardi — endi hintlar faqat tegishli savollar guruhiga lokal bog'landi.
  2. *Passage sarlavhalari noto'g'ri tutilishi*: `PART_HEADER_RE` yo'riqnoma jumlalarini ("Reading Passage 2 has five sections, A-E.") sarlavha deb bilib savollar blokini buzardi — yo'riqnomalarni filtrlovchi regex himoya qo'yildi.
  3. *Q38–40 ko'p tanlovli (Choose THREE) savollarning tushib qolishi*: `Questions 38-40: Choose THREE` sarlavhasi ostida alohida raqamlanmagan savollar bitta savolga qisqarib, 40 o'rniga 37 savol chiqardi — endi diapazonli topshiriqlar mustaqil ball keltiruvchi diskret pozitsiyalarga yoyiladi (40/40 to'liq).
  4. *To'qima variantlar (fabricated options) yo'qotildi*: Kaliti bo'lgan lekin varianti bo'lmagan harfli savollarga soxta `["Option A", "Option B", ...]` to'qilishi bekor qilindi; noaniq savollar `needsReview: true` sifatida belgilandi.
  5. *Ko'p matnli (Passage 1, 2, 3) yo'qolishi bartaraf etildi*: Avval faqat 1-passage matni saqlanib, 2 va 3-matnlar tushib qolardi — `passages` massivi orqali barcha 3 ta matn atomik tranzaksiyada tegishli guruhlarga saqlanadi.
- **Ko'p tanlovli klasterlarni baholash** (`mock_scoring.py`): Q38–40 kabi guruhlarda ixtiyoriy tartibda kiritilgan to'g'ri tanlovlar (masalan, `['D', 'A', 'C']` -> 3/3 ball) to'liq hisoblanadi, dublikatlar (masalan, `['A', 'A', 'D']` -> 2 ball) tekshiriladi.
- **Xavfsiz fayl ekstraktorlari**: HTML, PDF (`pypdf`), DOCX (xavfsiz `xml.etree.ElementTree` zip-ekstraktori) va TXT qo'llab-quvvatlandi. HTML ichidagi JavaScript kodlari aslo bajarilmaydi (xavfsiz).
- **Yangi 3 bosqichli UI**:
  1. *1-bosqich (Yuklash)*: Drag-and-drop / fayl tanlash (HTML, PDF, DOCX, TXT, Excel) va matn nusxalash (Paste).
  2. *2-bosqich (Avtomatik tahlil va tekshirish)*: 3 ta passage, 40 ta savol, turlar taqsimoti, kalitlar to'liqligi, NEEDS REVIEW ogohlantirishlari va ustoz tomonidan bevosita tahrirlash.
  3. *3-bosqich (Ko'rib chiqish va saqlash)*: Talaba ko'rinishidagi test prevyusi, 40/40 yaxlitlik tekshiruvi, mavjud talabalar urinishlariga ziyon yetkazmasdan atomik tranzaksiyali saqlash.
  4. Excel shablon yuklab olish/yuklash va Yagona Audio/Timestamps funksiyalari to'liq saqlab qolindi.
- **Tekshiruv**:
  - Backend: `pytest tests/test_smart_import_v2.py` (16/16 passed, 100%), mock suite (91 passed, 1 skipped).
  - Frontend: `npx tsc --noEmit` (0 xato), `vitest run src/design-system.spec.ts` (74/74 passed), `vitest run src/components/exam-builder` (17 fayl, 90 passed), to'liq Vitest (136 fayl, 900/900 passed), `npm run build` (Next.js 100 sahifa muvaffaqiyatli build qilindi).
- **Git & PR**: Branch `fix/bestway-smart-import-v2`, commit `0939263` (`Komiljon Roziyev <kruziyev0@gmail.com>`), PR #212 ochildi (merge/deploy qilinmadi).

### 51-BLOK: Teacher Workspace 2.0 — oddiy o'qituvchi kabineti, bir ekranli davomat, veb uy vazifasi (2026-11-22) — branch `feat/bestway-teacher-workspace-2`
- **O'qituvchi bosh sahifasi**: 4 ta asosiy amal (Davomat olish, Uy vazifasi berish, Guruhlarim, O'quvchilar natijalari) + kichik ko'rinish (bugungi guruhlar, kelganlar, faol vazifalar, tekshirish kerak, 7 kunlik muddatlar). Eski panel `/teacher/insights`, cohortlar `/teacher/cohorts`.
- **Davomat (bir ekran)**: hech kim avtomatik "keldi" bo'lmaydi; "Hammasi keldi" — aniq tugma; faqat o'zgargan belgilar saqlanadi; eskirgan varaq 409 bilan rad etiladi; saqlangach Keldi/Kelmadi/Kechikdi xulosasi. Ota-ona/o'quvchi xabarlari commit'dan keyin. "Sababli" holati yo'q (Prisma enum).
- **Uy vazifasi (3 qadam)**: guruh → grammatika testi (mavjud yoki yangi: savollar + kalit) / lug'at / nashr qilingan imtihon / dars → nom + muddat; jonli server preview; takroriy va parallel bosish bitta vazifa yaratadi; DRAFT imtihon (Mock 27) hech qachon taklif qilinmaydi.
- **O'quvchi**: `/homework` (Mening vazifalarim) ikkala manbadan haqiqiy holatlar bilan; `/homework/quiz/[id]` — server taymeri, darhol saqlash, internet uzilsa qayta urinish, davom ettirish, idempotent yakunlash.
- **Natijalar**: Biriktirilgan / Topshirgan / Kutilmoqda / O'rtacha, 15 s da yangilanadi; xatolarni ko'rish, dars vazifasini baholash, CSV, topshirmaganlarga eslatma (outbox, worker opt-in). Guruh sahifasi: Umumiy · O'quvchilar · Davomat · Vazifalar · Natijalar.
- **Telegram**: yangi vazifa/eslatma faqat outbox'ga navbatga qo'yiladi (opt-out, tinch soatlar), quiz xabarida saytga tugma; hech narsa yuborilmagan.
- **Ma'lumotlar bazasi**: yangi jadval/migratsiya YO'Q (`teacher_workspace.py` mavjud servislar ustida).
- **Tekshiruv**: pytest 1573 o'tdi; PG skriptlar 18/18 (yangi `verify_teacher_workspace_postgres.py` 61 tekshiruv, CI'da); Playwright `teacher-workspace.mjs` 45/45 (haqiqiy Chromium + Django + PostgreSQL); tsc 0, ESLint 0 xato, Vitest 879, `next build` OK. Hujjat: `docs/TEACHER_WORKSPACE_2.md`, skrinshotlar `docs/evidence/teacher-workspace-2/`.

### 50-BLOK: Yakuniy integratsiya — PR #210 + PR #209 bitta PostgreSQL sxemasida (2026-11-21) — PR #209, branch `feat/ielts-academic-full-mock-27`
- **Muammo**: ikkala PR ham `core.0017` ustiga `core.0018` qo'shgan va `models.py`, `urls.py`, `ci.yml`, `PROGRESS.md` da to'qnashardi; qaysi biri ikkinchi merge qilinsa, Django `Conflicting migrations detected` bilan migratsiyani rad etardi (deploy to'xtaydi).
- **Yechim**: PR #210 bu branchga merge qilindi (force-push yo'q), `core.0026_merge_mock27_and_telegram_bot2` (operatsiyasiz birlashtiruvchi tugun), `tests/test_migration_graph.py` (bitta leaf).
- **PostgreSQL**: main→#210→birlashgan, main→#209→birlashgan va toza o'rnatish — sxemalar bir xil; 0017 ga rollback o'quvchi ma'lumotlarini saqlaydi; o'rtada yiqilgan migratsiya qayta ishga tushganda tugaydi; idempotent; `check_legacy_schema` o'tdi; `verify_next_migration_upgrade` o'tdi.
- **Birlashgan testlar**: pytest 1573 o'tdi; 17 ta PG skript bitta bazada (Mock 27 81/81 + barcha Telegram skriptlari) o'tdi; HTTP 67/67, worker gate'lari o'tdi.
- **Merge tartibi**: 1) PR #210, 2) PR #209. Egasi uchun qo'lda sinov: `docs/BESTWAY_FINAL_OWNER_ACCEPTANCE.md`. Mock 27 DRAFT holatida qoladi.

### 49-BLOK: Telegram bot 2.0 — mustaqil yakuniy audit va tuzatishlar (2026-11-21) — PR #210, branch `feat/bestway-telegram-exam-engine-2`
- **Xavfsizlik**: guruh chatini o'quvchi akkauntiga bog'lash taqiqlandi (`/start` token va kontakt faqat shaxsiy chatda); bir martalik token parallel so'rovlarda faqat bitta chatni bog'laydi; guruhda `/tests` o'quvchi testlarini ko'rsatmaydi.
- **Test kalitlari**: `maxAttempts > 1` bo'lsa, oxirgi urinish yoki muddat tugaguncha o'quvchiga to'g'ri javob va izoh ko'rsatilmaydi (ustoz ko'radi).
- **Outbox**: har bir xabar yuborishdan oldin lease qayta tekshiriladi (ikki worker bir xabarni ikki marta yubormaydi); `telegram-outbox` alohida opt-in profilida (`--profile workers` uni ishga tushirmaydi).
- **CI**: bildirishnoma/E2E PG skriptlari soatga bog'liq edi (Toshkent 22:00–07:00 tinch soatlari) — tuzatildi; ustoz so'rovlari SQL darajasida filtrlanadi.
- Tekshiruv: pytest 1543 o'tdi; PG: engine 23, class quiz 61, Telegram quiz 33, vocab 65, result cards 47, notifications 88, E2E 41. Tafsilotlar: `docs/TELEGRAM_BOT_2_SECURITY_AUDIT.md` (A1–A7).
- **Merge tartibi**: avval PR #210, keyin PR #209 (unda `core.0026` birlashtiruvchi migratsiya bor).

### 41-BLOK: Mock 27 — yakuniy to'g'rilik va egasiga topshirish (2026-11-21) — PR #209, branch `feat/ielts-academic-full-mock-27`
- **Xatolar**: `save_quick_content` `locked_exam`ni tranzaksiyadan tashqarida chaqirib HTTP 500 berardi — tuzatildi (qulf faqat `_locked_mutation` ichida), nomavjud imtihon 404, egasi bo'lmagan o'qituvchi 403. Gated imtihonda quick-content endi **to'liq readiness** talab qiladi (MOCK_NOT_READY 400). Eslatma: `is_published=True` tayinlanishi avvaldan saqlanmas edi (`bump` faqat versiyani saqlaydi) — haqiqiy nashr bypass'i yo'q edi.
- **Migratsiya tartibi**: `core.0018` asosiy release (`deploy-release.sh`) da `manage.py migrate` bilan qo'llanadi; muqobil `deploy-django.yml` Django migrate'ni chaqirmaydi. Gate kodi jadval yo'q bo'lsa jim holatda (oddiy imtihonlar ishlaydi), import esa rad etadi. PG skriptida sinaldi.
- **Speaking Part 2 tayyorgarligi**: blueprint (60 s + 120 s) e'lon qilingan, IELTS runner server fazasiz yozadi; faqat Multilevel majburlaydi. Barcha IELTS yozuv oqimini o'zgartirmaslik uchun majburlash qo'shilmadi; test bilan qayd etildi.
- **Ruxsatlar**: talaba/boshqa talaba/anonim uchun kalitlar, audio script, saqlash kalitlari sizmasligi; audio oqimi, yuklash, tasdiqlash, huquq endpointlari — hammasi PG skriptida (81 tekshiruv).
- **Reading kalitlari** (40/40) matn bo'yicha mazmunan o'qib tekshirildi (faqat "matnda bor" emas). Listening kalitlari kalit sahifasi va ichki izchillik bilan; eshitib tekshirish administrator tasdig'i orqali.
- **Haqiqiy kontent bilan jarayon** (tashlab yuborilgan imtihon, bir martalik ohang fixturalari, egasining imtihoniga tegilmadi): avtosave → qayta yuklash → resume, server-avtoritar advance, aniq ball (L35→8.0, R34→7.5), variantlar/registr, bir martalik matching dublikat qoidasi, overall band yo'q, Writing/Speaking pending, takroriy submit idempotent — 19/19.
- **Import**: `check_mock27 --stage preflight|post` (faqat o'qiydi), ekstraksiya deterministik (baytma-bayt bir xil), `import_mock27 --content original|supplied`. Huquq hujjati yo'q → **to'liq original Listening/Reading** (`original_listening.py`, `original_reading.py`, 4 ta ovozli skript, 40+40 savol; skriptlar ixcham) tayyorlandi.
- **UI**: 4 ta slotni yuklash+tasdiqlash, "faqat huquq blokeri qoladi", ko'rinish chegaralari — Playwright 37/37. Egasi uchun qadamlar: `docs/MOCK27_IMPORT_AND_PUBLICATION.md` §4.


### 40-BLOK: IELTS Academic Full Mock 27 — audio darvozasi, qoralama import, original Writing/Speaking (2026-11-21) — branch `feat/ielts-academic-full-mock-27`
- **Manba fayllar**: faqat 2 ta PDF yuklangan (Listening, Reading); `Full_test_27.html` ilova qilinmagan. Ikkala PDF'da uchinchi tomon suv belgisi bor → tarqatish huquqi **tasdiqlanmagan**; matnlar repoga kiritilmadi (ommaviy repo). Maxsus ekstraktor (`apps/core/mock27/extract_source.py`) shaxsiy katalogga yozadi.
- **Tekshiruv**: Listening 40/40 (4 qism, 1–40), Reading 40/40 (3 matn, 1–40), barcha kalitlar hal qilinadi, Reading to'ldirish javoblari matnda topildi. Mavjud `validate_package` o'tdi.
- **Audio**: Listening audiosi egasi tomonidan yuklanadi; sintetik audio yaratilmadi. `MockExamGate` + `MockListeningAudio` (migratsiya 0018): MISSING/UPLOADED/VERIFIED, MP3/M4A tekshiruvi (magic bytes, haqiqiy dekod, kodek, davomiylik), xavfsiz almashtirish, tasdiqlash fayl hash'i va javob kalitlariga bog'langan.
- **Nashr darvozasi**: `content_rights` va `listening_audio_verified` readiness'ga qo'shildi; publish, demo va quick-content yo'llari o'tkazmaydi; clone darvozani saqlaydi. Imtihon DRAFT.
- **Original kontent**: Writing Task 1 (Riverside Park 2005/2025, ikkita SVG + PNG, izchillik testlari) va Task 2; Speaking Part 1–3.
- **Import**: `import_mock27` (tranzaksion, idempotent, mavjud `commit_import`). Mavjud xato tuzatildi: `resolve_bindings` naive/aware datetime.
- **Testlar**: pytest 1496 o'tdi; 18 yangi unit test; `verify_mock27_postgres.py` 56/56 (haqiqiy PostgreSQL, CI'ga ulangan); mavjud PG skriptlar (readiness 65, item_bank 11, partial_practice 49, exam_window 24, listening_schedule 11, grading_consistency 79) o'tdi; tsc toza; vitest 873/873; Playwright `mock27-audio` 27/27 va `ielts-full` 10/10.
- **Ochiq** (41-blokda yopilganlari belgilangan): audio egasi yuklashi; huquq tasdig'i; ~~`save_quick_content` 500 xatosi~~ (41-blokda tuzatildi); IELTS Speaking Part 2 tayyorgarlik vaqtini server majburlamaydi (41-blokda ko'rib chiqildi); Mock 27 bo'yicha talaba E2E (audio yo'q) — 41-blokda tashlab yuborilgan imtihonda bajarildi. Batafsil: `docs/MOCK27_IMPORT_AND_PUBLICATION.md`.
### 48-BLOK: Telegram bot 2.0 — M7 to'liq QA, E2E sayohatlar va reliz hujjatlari (2026-11-21) — branch `feat/bestway-telegram-exam-engine-2`
- `verify_e2e_journeys_postgres.py` (41): ustoz — haqiqiy HTTP login → 40 savolli test → tayinlash → muddat → monitoring/CSV; o'quvchi — `/start` token bilan bog'lash → test → 40 savol → natija + karta → xatolar → lug'at → `/takror` 13/15; xavfsizlik — anonim, A/B o'quvchi, A/B ustoz, ota-ona, soxta callback, takroriy yakunlash, 6 ta parallel yakunlash, muddati o'tgan urinish, restartdan keyin davom etish.
- Barcha 7 PG skript CI'da; pytest 1540 o'tdi; frontend `tsc` 0 xato, ESLint 0 xato (413 eski ogohlantirish), Vitest 865 o'tdi, `next build` muvaffaqiyatli.
- Hujjatlar: `docs/TELEGRAM_BOT_2_RELEASE.md` (migratsiyalar, qaytarish, sozlamalar, outbox'ni yoqish, ma'lum bo'shliqlar), xavfsizlik auditiga holat jadvali.
- Ochiq: Mini App yo'q (PARTIAL), ustoz uchun sayt UI yo'q (API bor), haqiqiy Telegram staging tekshiruvi yo'q (UNVERIFIED), migratsiya 0018 raqami PR #209 bilan to'qnashadi (`makemigrations --merge`).

### 47-BLOK: Telegram bot 2.0 — M6 ustoz vositalari, sozlamalar va bardoshli bildirishnomalar (2026-11-21) — branch `feat/bestway-telegram-exam-engine-2`
- **Bardoshli outbox** (`telegram_outbox.py`, `TelegramOutbox`, core 0025): bildirishnoma PostgreSQL'ga yoziladi (unique `dedupe_key`), worker `manage.py run_telegram_outbox` yetkazadi. Lease (90 s) — worker qulasa qator qayta olinadi; `FOR UPDATE SKIP LOCKED` — bir nechta worker takrorlamaydi; xato bo'lsa 1m/5m/15m/1h/6h backoff, 6 urinishdan keyin `dead`, doimiy xato (bot bloklangan) `failed`, 429 — o'tish to'xtaydi; token yo'q — navbat saqlanadi; tezlik: 25 xabar/o'tish va chatga 1 xabar/o'tish; opt-out va tinch soatlar (default 22:00–07:00 Asia/Tashkent) ham yuborishda, ham navbatga qo'yishda tekshiriladi. Compose: `telegram-outbox` xizmati **opt-in profil** (owner ruxsatisiz ishga tushmaydi).
- **Ishlab chiqaruvchilar** (`telegram_notify.py`): yangi test, muddat yaqin (24 s / 2 s), kunlik lug'at takrori (17:00 dan), test yopildi xulosasi (ustozga, faqat sonlar; muddati o'tgan urinishlar avtomatik topshiriladi), natija tayyor (sayt/avto-topshirish), apellyatsiya qarori, yangi apellyatsiya (ustozga), lug'at so'rovi qarori, davomat (o'quvchiga, mavjud ota-ona oqimi o'zgarmadi), ustoz fikri API. Mock-baholash (IELTS) oqimiga ulanmagan — PARTIAL.
- **Ustoz paneli** (`telegram_teacher.py`): /newtest (sarlavha → tur → 10/20/30/40 → vaqt → savollar+KEY → guruh → muddat → tayinlash), guruhlar, topshiriqlar/natijalar (topshirmaganlar ismi, CSV, shaxsiy xulosa kartasi, eslatish), ko'rib chiqish so'rovlari (apellyatsiya + lug'at), lug'at to'plamini mashqqa chaqirish, e'lon (tasdiq bilan). Har chaqiriqda guruh/topshiriq egaligi qayta tekshiriladi (boshqa ustoz uchun rad); wizard konteksti DB dialog holatida, callback faqat qisqa indeks (Telegram 64 bayt chegarasi — barcha PG skriptlarda majburiy tekshiruv).
- **Sozlamalar** (`telegram_settings.py`): til, bildirishnomalar, tinch soatlar, tur bo'yicha o'chirish; `/cancel` — har qanday dialogni to'xtatadi. Menyular: o'quvchi — Lug'at, Testlarim, Xatolarni takrorlash, Natijalarim, Davomatim, O'qituvchi fikri, Sozlamalar; ustoz — Test yaratish, Guruhlarim, Natijalar, Lug'at to'plamlari, Topshiriqlar, So'rovlar, E'lonlar.
- Guruh chatiga avtomatik e'lon/karta yuborilmaydi (Group modelida Telegram chat bog'lanishi yo'q): xulosa kartasi ustozning shaxsiy chatiga, e'lon esa o'quvchilarga shaxsiy xabar sifatida (opt-out bilan) — PARTIAL.
- Tekshiruv: `verify_notifications_teacher_postgres.py` 87 tekshiruv (haqiqiy PG: parallel 3 worker, restartdan tiklash, backoff/dead/failed, tinch soatlar, opt-out, sweep'lar, ustoz A/B izolyatsiyasi, soxta callback'lar), `tests/test_telegram_outbox.py`; barcha 6 PG skript + pytest 1540 o'tdi.

### 46-BLOK: Telegram bot 2.0 — M5 natija kartalari va javob apellyatsiyalari (2026-11-21) — branch `feat/bestway-telegram-exam-engine-2`
- **Natija kartasi** (`result_card.py`, Pillow, 1080×1350 PNG, uz/en): BESTWAY logotipi, test nomi, o'quvchi ismi (faqat o'zining shaxsiy chatida), doiraviy progress, to'g'ri/vaqt/ball, holat xabari, sana (Asia/Tashkent). Faqat **saqlangan** natijadan quriladi (yakunlanmagan natijadan `ValueError`), IELTS bandiga aylantirilmaydi. Namunalar: `docs/evidence/telegram-bot-2/`.
- **Maxfiylik**: avtomatik karta faqat egasining chatiga, natija versiyasi uchun **bir marta** (`ResultCardDelivery` unique, core 0024); "🖼 Natija kartasi" tugmasi qo'lda qayta yuboradi; boshqa o'quvchi/guruh chati uchun yuborilmaydi. Guruh xulosasi kartasi (`group_summary_data`) faqat yig'ma ko'rsatkichlar — ism va shaxsiy ball yo'q (Telegram'ga yuborish M6: ustoz tasdig'i bilan).
- **Apellyatsiya** (`class_quiz_appeals.py`, core 0023): "✍️ javobim qabul qilinsin" faqat noto'g'ri matnli javob uchun; ustoz (o'z guruhi) yoki admin qaror qiladi, boshqa ustoz uchun 404; tasdiqlansa `ClassQuizAcceptedAnswer` qo'shiladi, berilgan snapshot **o'zgarmaydi**, faqat shu savolga bir xil javob bergan topshirilgan urinishlar qayta baholanadi, `result_version` oshadi va har o'zgarish uchun append-only `ClassQuizCorrection` (kim/qachon/oldin/keyin) yoziladi; takroriy qaror hech narsani qayta qo'llamaydi; keyin topshirgan o'quvchi ham shu qoida bilan baholanadi. HTTP: `class-quiz-attempts/<id>/appeals|corrections`, `class-quiz-appeals/pending|<id>|<id>/decision`.
- Tekshiruv: `verify_result_cards_postgres.py` 47 tekshiruv, `verify_telegram_quiz` 33, `verify_vocab_bot` 65 (kartalar qo'shildi), `tests/test_result_card.py`. Dockerfile'ga `fonts-dejavu-core`, `Pillow` aniq bog'liqlik.

### 45-BLOK: Telegram bot 2.0 — M4 lug'at va oraliqli takrorlash (2026-11-21) — branch `feat/bestway-telegram-exam-engine-2`
- **Yangi**: `/lugat /mashq /takror /natija /yordam` (`telegram_vocab.py` + `vocabulary_bot.py`); rejimlar A (EN→UZ), B (UZ→EN), C (imlo), D (variantli), E (aralash); core 0021 (`VocabularyAnswerVariant`, `BotVocabRun`), 0022 (`VocabularyAnswerReport`).
- **Mavjud kod qayta ishlatildi**: amaliyot `VocabularyPracticeSession` + `submit_quiz_attempt` orqali (attempt, ball, ota-ona xabari — bir martalik); `/takror` mavjud `vocabulary_review.due/update_review` (1→3→7→14→30 kun) — ikkinchi SRS yaratilmadi; sayt va bot bir xil `due()` sonini ko'rsatadi.
- **Javob mosligi** (`vocabulary_answers.py`, fuzzy emas): katta-kichik harf, tinish belgisi, apostrof, vergul/nuqtali vergul bilan ajratilgan barcha tarjimalar, sinonimlar (UZ→EN), o'qituvchi tasdiqlagan variantlar; sayt (`score_snapshot`, `srs_submit_view`) ham shu matcherni ishlatadi.
- **Apellyatsiya**: "✍️ Javobim qabul qilinsin" → `VocabularyAnswerReport`; faqat set egasi/guruh ustozi/admin qaror qiladi (boshqa ustoz uchun 404); tasdiqlansa variant qo'shiladi, berilgan snapshot va saqlangan natija o'zgarmaydi.
- **Idempotentlik**: javob run satrida qulflanadi; takroriy tugma/update ikki marta SRS yangilamaydi; sayt javob bergan so'z qayta rejalashtirilmaydi (`reviewCount` himoyasi); tugatish ikki marta ball bermaydi.
- Tekshiruv: `verify_vocab_bot_postgres.py` 62 tekshiruv (haqiqiy PostgreSQL, 13/15 takrorlash xulosasi, restartdan keyin davom etish, muddati o'tgan run, hostile callback, B o'quvchi A runiga kira olmaydi), `tests/test_vocabulary_bot.py`; to'liq pytest 1524 o'tdi.
- Hali yo'q (M5/M6): natija kartasi PNG, o'qituvchi uchun Telegram vositalari, bildirishnoma outbox, Sozlamalar menyusi.

### 44-BLOK: Telegram bot 2.0 — M3 Telegram test oqimi (2026-11-21) — branch `feat/bestway-telegram-exam-engine-2`
- **Yangi**: `telegram_quiz.py` (Testlarim → karta → Boshlash/Ko'rsatmalar → savol → javob → yakun → natija → xatolarni ko'rish), `/testlar` va `📝 Testlarim`; `TelegramDialogState`/`TelegramPreference` (core 0020) — matnli javob holati PostgreSQL'da (restartdan keyin ham).
- **Xavfsizlik**: shaxs faqat bog'langan akkauntdan (callback'dagi id'ga ishonilmaydi); callback ≤64 bayt va qat'iy tekshiriladi; guruh chatida tugmalar rad etiladi; boshqa o'quvchi/ustoz/bog'lanmagan akkaunt rad etiladi; takroriy yetkazish `update_id` bilan, qo'sh bosish engine idempotentligi bilan.
- Tekshiruv: `verify_telegram_quiz_postgres.py` 33 tekshiruv (40 savolli to'liq o'yin, restartdan keyin davom etish, parallel Finish, muddat tugashi, HTTP webhook), 9 unit test.

### 43-BLOK: Telegram bot 2.0 — M2 sinf testlari mexanizmi (2026-11-21) — branch `feat/bestway-telegram-exam-engine-2`
- **Yangi**: `ClassQuiz*` jadvallari (core 0019), `class_quiz.py` xizmat qatlami (sayt ham, bot ham shuni chaqiradi) va `/v1/class-quizzes…` API. Grammatika/lug'at/aralash testlar IELTS band'iga aylantirilmaydi (`isIeltsBand=false`, faqat foiz).
- **Xavfsizlik/yaxlitlik**: ustoz faqat o'z testlari va o'z guruhlari; boshqa ustozning testi 404; tayinlashda o'zgarmas snapshot (keyingi tahrir eski natijani o'zgartirmaydi); server soati (deadline = min(topshiriq muddati, start+limit)); start/javob/yakun idempotent; parallel startlar bitta urinish; muddatdan keyingi javob rad etiladi va urinish avtomatik yakunlanadi; kalitlar topshirishgacha ochilmaydi; ota-ona faqat foiz xulosasi; CSV formula-injection zararsizlantirilgan.
- Tekshiruv: `verify_class_quiz_postgres.py` 57 tekshiruv (haqiqiy PostgreSQL), 12 unit test.

### 42-BLOK: Telegram bot 2.0 — M1 xavfsizlik (2026-11-21) — branch `feat/bestway-telegram-exam-engine-2`
- **P0 tuzatildi**: (1) o'rnatilgan superadmin Telegram ID (4 joyda) + avtomatik akkaunt yaratish/rolni oshirish + web-admin SSO — endi faqat bog'langan, faol `super_admin` akkaunt; (2) OCR to'qilgan insho va to'qilgan band (web'da talaba javobi sifatida saqlanardi, bot'da qat'iy 6.5) — endi fail-closed, ball yo'q; (3) `ensure_superadmin` standart paroli va har ishga tushganda parolni tiklashi; (4) `update_id` dedupe/replay yo'q edi — `TelegramUpdateReceipt` (core 0018) bilan atomik.
- Tekshiruv: pytest 1489 o'tdi, `verify_telegram_engine_postgres.py` 20 tekshiruv (haqiqiy PostgreSQL, HTTP webhook, parallel yetkazish). Audit: `docs/TELEGRAM_BOT_2_SECURITY_AUDIT.md`.
- Eslatma: `core.0018` nomi PR #209 (Mock 27) bilan to'qnashadi — ikkinchi bo'lib merge qilinadigan `makemigrations --merge` qiladi.


### 39-BLOK: R2 qayta tekshiruv + R3 premium frontend (2026-11-21) — branch `claude/beautiful-dirac-e83j8l`
- **Tiklash**: oldingi sessiyaning R2 ishi (`claude/friendly-pascal-gsohro`) allaqachon main'da (#204, #205). R3 commit'lari hech bir remote branch'da yo'q edi (push qilinmagan, konteyner yo'qolgan) — R3 main (`ef3f267`) dan qayta bajarildi. #207 va bw-tauri #39 tegilmadi.
- **R2 (joriy kodda)**: vocab-battle 20/20, drill 24/24, mobile-listening 16/16 (`BW_WEB=http://localhost:3300`; `127.0.0.1` da Next dev formani hydrate qilmaydi — muhit), multilevel-full: **3 ketma-ket yugurish, har biri 16/16** (11:13, 11:28, 11:42; Speaking 8×201, bitta tarmoq uzilishidan keyin qayta yuklash).
- **Muhit saboqi (haqiqiy)**: multilevel-full birinchi 3 yugurishda `speaking stalled at 73/81; SPEAKING_AUDIO_DURATION_INVALID` berdi — sabab mahsulot emas: lokal venv'da faqat `base`+`dev` o'rnatilgan edi, brauzer yozuvlarini (webm/opus) dekod qiluvchi **PyAV** (`faster-whisper` orqali `prod.txt` da) yo'q edi. `requirements/prod.txt` o'rnatilgach (av 19.0.2) o'tdi; `test_mock_audio_probe` endi skip emas.
- **R3.5 Tarix**: `GET /mock/attempts/mine` — ixtiyoriy keyset `cursor` (`started_at`,`id`), tartib `-started_at,-id` (teng vaqtda ham deterministik), `meta.hasMore/nextCursor`; `page/limit` eski mijozlar uchun saqlandi; yaroqsiz cursor va cursor+page → 400. Web: `useMyMockAttempts` butun tarixni (100 × ≤10 sahifa) yuklaydi; `BandTrend` barcha to'liq natijalarni hisobga oladi va qisman yuklansa aytadi. `verify_attempt_history_postgres.py` — 26 tekshiruv (PostgreSQL), cursor unit testlari, `attempt-history.spec.ts`.
- **R3.3 Sidebar**: Learning / Exams / Users / Reports / Settings, `navForRole` dan (yangi yo'l yo'q), yig'iladigan, faol bo'lim ochiq, holat saqlanadi, klaviatura, mobil "More" varag'i ham guruhlangan; admin 4, teacher 3, super_admin 5 bo'lim (brauzerda tekshirilgan).
- **R3.2 Writing**: topshiriq (rasm, ko'rsatma, matn, prompt) yonma-yon javob bilan, ruxsat etilgan o'lchamli ajratgich (strelkalar/Home/End/Enter), telefonda vertikal; ichma-ich split yo'q; autosave, so'z soni, server taymeri, OCR o'zgarmadi. 390/1024/1366/1920 skrinshotlar.
- **R3.1 Builder**: 7 bosqichli yo'l (ma'lumot, yo'nalish/bo'lim, savollar, matn/audio/fayl, javob kalitlari, preview, tekshirish va e'lon) mavjud muharrirlar ustida; holat mavjud tekshiruvlardan; navigatsiya saqlanmagan o'zgarishlar himoyasi orqali; Save Draft va Publish farqi yozilgan; planshetda tugmalar sig'adi. `builder-steps.spec.ts`.
- **R3.4 Infografika**: tokenlarga o'tkazildi; faqat backend band/standart ball; "Taxminiy"/"Tasdiqlangan" belgisi; `role="meter"`.
- **R3.6 Vocabulary**: kutubxona va SRS sahifasi tinchlantirildi (gradient/glow yo'q, "bugun takrorlash" birinchi). Baholash mantiqi o'zgarmadi.
- **R4 natijalari (lokal, sintetik, joriy kod)**: tsc toza; eslint 0 xato; vitest 865/865; `next build` o'tdi; backend pytest 1476 o'tdi/6 skip (PyAV o'rnatilgach audio-probe skip emas; `test_anomaly_endpoint_events_and_logging` alohida faylda yurgizilganda yiqiladi — mock tartibiga bog'liq, main'da ham, to'liq to'plamda o'tadi). PG skriptlar: attempt_history 26, review_evidence 22, classroom, exam_window 23/23, grading_consistency 79, mock_authoring, partial_practice, practice_mode 16, points_integrity 48/48, phase3_auth 22, listening_schedule 10/10, group_contract — hammasi o'tdi.
- **E2E**: vocab-battle 20/20, drill 24/24, mobile-listening 16/16, ielts-full 11/11, smoke 17/17, exam-tools 30/30, full-journey 13/13, exam-writing 6/6, exam-reading-split 20/20, exam-workspace 20/20, exam-a11y 12/12, exam-mode 8/8, **roles-crawl 152/152 sahifa toza (5 rol, en+uz, yorug'+qorong'i; axe serious/critical 0)**, exam-listening 16/16 ×2 (bir marta 14/16 — audio vaqti, qayta chiqmadi, main'da 16/16), responsive-audit o'tdi (360/390 da `profile` sahifasida kichik teginish maydonlari ro'yxatga olingan — ochiq).
- **Main'da ham yiqilgan edi (`ef3f267` da tekshirildi)**: `teacher-live` 10/12 — mahsulot emas: #206 dan beri "Results and analytics" tugmasi ortida ochiladigan natijalar bo'limida jonli kuzatuv bor (brauzerda en/uz da tekshirildi); skript tugmani bosadigan qilib yangilandi → **16/16**. `verify_phase3_refresh_race_postgres.py` — BW-16 ni ataylab ko'rsatuvchi skript (ochiq xato, `fix/bestway-bw16-session-coordination` branch'i bor), main'da ham, bu branch'da ham bir xil; tuzatilmadi — ochiq P1.
- **Halol eslatma**: `CefrResultInfographic`/`ExamTrackDashboard` hech bir jonli sahifada ishlatilmaydi (faqat unit spec) — komponent tokenlarga o'tkazildi va `/dev/ui` da ko'rildi (dev), lekin mahsulotga ulanmagan.
- **Ochiq**: Builder Overview "Content" ustuni 1024 px da siqiq; desktop (bw-tauri) tarixda faqat eng yangi 50 ta (o'zgarmagan, mos).

### 41-BLOK: BESTWAY NEXT — yakuniy premium bosqich va reliz tekshiruvi (2026-11-21)
- P0 (bw-tauri `c3ec47b`): desktop endi tokenlarni hech qachon ochiq `session.json` ga yozmaydi — faqat OS himoyalangan ombori (read-back bilan), aks holda faqat xotirada; eski fayl ko‘chiriladi va o‘chiriladi. Windows native test: PASS.
- Sinf ekranlari va guruh tahlili to‘liq lokalizatsiya qilindi (`bb10958`); desktop lug‘at sahifasi bitta tilda, katta fleshkarta va progress (`ac22eb8`).
- Jonli xavfsizlik probi: boshqa o‘quvchi/ota-ona so‘rovlari rad etildi, bekor qilingan refresh token 401 (`scripts/verify_cross_account_local.py`).
- Veb→desktop lug‘at qabul testi: oflayn + qayta ishga tushirish + bir marta sinxron, bir xil 100% natija (bw-tauri `e2e/real-backend/`).
- 77 ta sahifa × o‘lcham kombinatsiyasida gorizontal overflow yo‘q.
- MERGE/RELIZ: BLOCKED — macOS notarizatsiyasi, Windows Authenticode, Android sertifikat mosligi va jismoniy qurilma sinovlari tasdiqlanmagan. Batafsil: `docs/BESTWAY_NEXT_STAGE06_PRODUCTION_REPORT.md`.

### 40-BLOK: BESTWAY NEXT — Stage 05 yakuni va Stage 06 QA (2026-11-21) — #207 & #39
- Gemini o‘zgarishlari auditi: transfer dialogi lokalizatsiya qilindi va `StudentTransferDialog` ga ajratildi (arxiv guruhlar chiqarildi, label, bo‘sh holat), PostgreSQL’da o‘qituvchilararo ko‘chirish 403 va bitta ochiq a’zolik isbotlandi (`4e8584c`, `161b7fc`).
- Bosh sahifa qayta loyihalandi: imtihon formatlari, rasmiy emasligi haqidagi izohlar, o‘quvchi/o‘qituvchi bo‘limi, FAQ, CTA; header "Bepul darajani aniqlash" endi daraja testini ochadi (`db2f25a`). axe: 0 ta buzilish.
- Lug‘at: CSV/TSV/TXT import, server qoidasiga mos takrorlarni aniqlash, defisli so‘zlar to‘g‘ri ajratiladi (`3e50f47`).
- Dashboard: guruhga a’zo, lekin topshiriqsiz o‘quvchiga "guruhda emassiz" deyilmaydi; o‘qituvchi dashboardi 12 → 11, o‘quvchi 8 → 7 so‘rov; "Muddat:" endi lokalizatsiya qilingan (`150a317`, `29dda3f`).
- Prod bog‘liqliklar: sharp/zod/source-map-js/sanitize-html yangilandi (`b7d0c33`); Next.js 16.4.x — egasi qarori.
- Testlar: pytest 1485 PASS, 15 ta PostgreSQL skript PASS, Vitest 854 PASS, tsc/lint/build PASS. Batafsil: `docs/BESTWAY_NEXT_STAGE06_TEST_MATRIX.md`, `docs/BESTWAY_NEXT_STAGE05_06_FINAL_REPORT.md`.
- Qolgan: jismoniy Windows 4 GB va Android qurilma sinovlari, imzolangan reliz, Next.js yangilash, screen-reader sinovi.

### 39-BLOK: BESTWAY NEXT — Stage 05 Continuation & Delivery (2026-11-20) — #207 & #39, branch `feat/bestway-next-stage05-completion`
- **Design System & Primitives (Stage 05.1)**:
  - Desktop va veb uchun tokenlar pariteti o'rnatildi (`--brand`, `--surface-elevated`, `--border`, `--fg-muted`).
  - `bw-tauri/src/components/common/` da qayta ishlatiluvchi dizayn primitivlari yaratildi (`StatCard`, `EmptyState`, `StatusBadge`, `WorkspaceTable`).
  - Yangi primitivlar uchun to'liq birlik testlari (`ui-primitives.test.tsx`) yozildi va o'tkazildi.
- **Student Dashboard & Assignments (Stage 05.2)**:
  - `Dashboard.tsx` (desktop) va `StudentAssignmentsWidget.tsx` (web & desktop) takomillashtirildi.
  - Faol, Barchasi va Tugallangan vazifalar uchun filtr tablari hamda jonli hisoblagich nishonlari qo'shildi.
  - To'g'ridan-to'g'ri lug'at topshirig'i fleshkartalarini ochish deep link'i ulandi (`initialAssignmentId`).
  - `bw-tauri/src/components/StudentAssignmentsWidget.test.tsx` (4 ta test) yozildi va 100% o'tdi.
  - Server xatoliklarida 0 ko'rsatmasdan qayta urinish (retry) tugmalari kafolatlandi.
- **Teacher Command Center & Classroom Management (Stage 05.3 & 05.4)**:
  - `TeacherDashboard.tsx` da haqiqiy KPI ko'rsatkichlari, retry boshqaruvi, bo'sh guruhlar holati va har bir sinf kartasida tezkor amallar ("Davomat / Attendance", "Vazifalar / Tasks") qo'shildi.
  - `GroupsResults.tsx` da `initialSection` orqali to'g'ridan-to'g'ri kerakli bo'limga silliq o'tish (`scrollIntoView`) ta'minlandi.
  - `ClassroomWorkspace.tsx` va `group-detail-view.tsx` da o'quvchilarni faol guruhlar orasida ko'chirish (student transfer dialog) integratsiya qilindi (`POST /groups/<targetId>/students`).
  - `backend-django/tests/test_classroom_transfer_and_history.py` (9 ta test, 100% PASS) qo'shildi: o'quvchi boshqa guruhga ko'chirilganda eski guruhdagi ishlari, imtihonlari va ballari to'liq saqlanadi, a'zolik intervallari (`ClassroomEnrollment`) yuritiladi va boshqa o'qituvchining o'quvchisini ruxsatsiz o'zlashtirish qat'iy taqiqlanadi (403 Forbidden).
  - Guruhlarni arxivlash va arxivdan qaytarish imkoniyati sinxronlashtirildi.
- **Vocabulary Studio & Reports (Stage 05.5)**:
  - `VocabularyStudio.tsx` da guruh topshiriqlari hisoboti uchun CSV va Excel (.xlsx) eksport imkoniyati qo'shildi.
- **Lokalizatsiya va Xavfsizlik (Stage 05.8)**:
  - `messages/en.json` va `messages/uz.json` da barcha yangi topshiriq filtrlari va holat matnlari to'liq kiritildi.
  - `i18n/messages-parity.spec.ts` (100% PASS) va `i18n/no-hardcoded-ui-text.spec.ts` (73/73 PASS) tasdiqlandi.
- **Testlar va Yetkazib Berish (Stage 05.10)**:
  - `bestway/frontend`: 126 test fayli, 837 vitest testi (100% PASS); `tsc --noEmit` 0 xato.
  - `bw-tauri`: 61 test fayli, 485 vitest testi (100% PASS); 6 ta release/windows unit testi (100% PASS); Windows installer validation CI (run `44788090274`, 6m51s, 100% PASS).
  - `backend-django`: 1,489 ta to'plangan test, 114 test fayli (Linux CI muhitida 1,476 ta pass, Windows mahalliy muhitida ixtiyoriy platforma modullariga ko'ra 1,452 ta pass).
  - Git branch `feat/bestway-next-stage05-completion` ikkala repoga push qilindi.
  - GitHub Draft PRlar:
    - `bestway`: PR #207 (https://github.com/bestwayec/bestway/pull/207)
    - `bw-tauri`: PR #39 (https://github.com/bestwayec/bw-tauri/pull/39)

### 38-BLOK: BESTWAY NEXT — Stage 04: Unified Workspaces, Easy Classroom & Student Deep Linking (2026-11-19) — #206 & #38, branch `feat/bestway-next-00-03`
- **Student Workspace & Dashboard (Phase 04.1)**:
  - Talaba Dashboard'iga jonli dars va sinf sharhi (`StudentClassroomWidget`), topshiriqlar ro'yxati (`StudentAssignmentsWidget`), davomat ko'rsatkichi (`StudentAttendanceWidget`), va oflayn lug'at kesh holati (`StudentOfflineVocabWidget`) to'liq ulandi.
  - O'quvchi taklif kodi orqali guruhga qo'shilish modali (`POST /v1/student/join-cohort`) integratsiya qilindi.
  - Vazifalar ro'yxati (`GET /v1/student/my-assignments`) muddatlar, o'tish ballari, holat nishonlari (`pending`, `overdue`, `awaiting_review`, `passed`, `failed`) bilan dinamik ishlaydi.
- **Teacher Command Center (Phase 04.2)**:
  - Desktop va Web uchun yagona `TeacherDashboard` boshqaruv paneli yaratildi: faol sinflar, o'quvchilar soni, baholash navbatidagi ishlar va Vocabulary Studio holati real vaqtda ko'rsatiladi.
  - Sidebar navigatsiya shartnomasi (`[0] -> proctoring`, `[1] -> grading`, `[2] -> groups`, `[3] -> exams`) 100% buzilmagan holda saqlanib, dashboard va vocabulary bo'limlari kengaytirildi.
- **Classroom Workspace & Unified Student Profile (Phase 04.3 & 04.4)**:
  - `UnifiedStudentProfileModal` komponenti yaratildi: `GET /v1/groups/<id>/member-history/<student_id>` orqali o'quvchi ma'lumotlari, davomat darajasi, uy vazifalari topshirig'i, barcha imtihon natijalari (L/R/W/S/Overall Band) va tasdiqlangan o'qituvchi/AI diagnostik xulosalari ko'rsatiladi.
  - `ClassroomWorkspace.tsx` va `GroupsResults.tsx` da talaba ismlari bosilganda to'g'ridan-to'g'ri to'liq profil ochiladi.
- **Exams & Assignments Deep Linking (Phase 04.5)**:
  - Talaba topshiriqlaridan "Lug'atni o'rganish" to'g'ridan-to'g'ri lug'at trenajyoriga, "Imtihonni boshlash" esa mos test yoki mock imtihoniga yo'naltiradi (`onStartExamById`).
  - Jarayondagi imtihonlarni saqlangan holatdan davom ettirish (resume) funksiyasi kafolatlandi.
  - `bestway/frontend/src/components/dashboard/StudentAssignmentsWidget.tsx` da qattiq yozilgan `/en` prefiksi olib tashlanib, ko'p tilli (uz/ru/en) yo'naltirish to'liq to'g'rilandi.
- **Stage 04 Yakuniy Integratsiya & Handoff (Phase 04.A - 04.K)**:
  - `backend-django/apps/core/teacher_views.py`: O'qituvchilar uchun ajratilgan topshiriqlar va baholash navbati API'si (`GET /v1/teacher/submissions` va `POST /v1/teacher/submissions/<id>/grade`) yaratildi. Ruxsat faqat o'qituvchining o'z guruhlari o'quvchilari uchun beriladi (`student__group__teacher_id=actor.id`). Pagination (offset/limit) qo'llab-quvvatlanadi.
  - `backend-django/tests/test_teacher_submissions.py`: 4/4 ta avtorizatsiya va izolyatsiya testi yozildi (100% PASS, 0.007s).
  - `frontend/scripts/tokenize-colors.mjs` va `tokenize-shape.mjs`: ESM hashbang masalasi tuzatilib, barcha 74 ta dizayn tizimi testi (`src/design-system.spec.ts`) to'liq o'tdi.
  - `docs/BESTWAY_NEXT_STAGE04_FINAL_REPORT.md` tayyorlandi.
- **Sifat va Testlar**:
  - `bw-tauri`: 59 ta test fayli, 471 ta vitest testi (100% PASS); `cargo check` (100% PASS); `npm run build` (100% PASS).
  - `bestway/frontend`: 126 test fayli, 837 ta vitest testi (100% PASS); `npm run lint` (0 xato); `next build` (88/88 statik sahifalar, 100% PASS).
  - `backend-django`: `tests.test_teacher_submissions` va `tests.test_vocabulary_offline_sync` (10/10 PASS).
  - Hosted CI: barcha CI quvurlari ishga tushirildi va yashil. Push tasdiqlandi: `191b73f70b6e3678549799cc610fa74793dda0b1` (PR #206).

### 37-BLOK: BESTWAY NEXT — Stage 03 Offline Vocabulary Sync & Handoff (2026-11-19) — #206, branch `feat/bestway-next-00-03`
- **Oflayn Lug'at va Fleshkarta API**:
  - `GET /v1/student/assignments/<id>/vocabulary/snapshot`: ruxsat etilgan talabalar uchun to'liq so'zlar to'plami va versiyasini (revision) qaytaradi.
  - `POST /v1/student/assignments/<id>/vocabulary/flashcards/sync`: turg'un `opId` lar bilan idempotent paketli familiarity o'zgarishlarini qabul qiladi va `acknowledgedOpIds` bilan tasdiqlaydi.
  - `PATCH /v1/student/assignments/<id>/vocabulary/flashcards`: mavjud yagona so'zli yangilanishlar bilan to'liq orqaga mos (backward-compatible) saqlandi.
  - OpenAPI spec (`docs/contracts/groups.v1.openapi.json`) va frontend DTOlar yangilandi.
- **PostgreSQL va Regressiya Testlari**:
  - `backend-django/tests/test_vocabulary_offline_sync.py`: 6/6 ta unit test muvaffaqiyatli o'tdi (0.032s).
  - `backend-django/scripts/verify_vocabulary_homework_postgres.py`: sinxronizatsiyani tekshirish tartibi dars topshirig'i topshirilganidan keyingi nuqtaga ko'chirildi, barcha PostgreSQL tekshiruvlari 100% o'tdi.
- **Hosted CI**:
  - GitHub Actions run `44557947516`: `frontend` (2m31s, PASS), `django` (3m11s, PASS) — 100% muvaffaqiyatli yakunlandi.
- **Hujjatlar**:
  - `docs/BESTWAY_NEXT_STAGE03_OFFLINE_REPORT.md` va `docs/BESTWAY_NEXT_AGENT_HANDOFF.md` yaratildi.

### 36-BLOK: E2E barqarorligi — multilevel 3×, vocab-battle, mobile-listening, drill (2026-11-18)
- **multilevel-full ketma-ket 3 marta: 16/16, 16/16, 16/16** (#204 dan keyin; Speaking har safar 8/8×201, tarmoq uzilishidan keyin bitta qayta yuklash).
- **vocab-battle 18/20 → 20/20**: skript ICU plural xabarni (`+{points, plural, …} added`) oddiy almashtirish bilan formatlardi — eskirgan; skriptga minimal ICU plural formatlovchi qo'shildi. Mahsulot to'g'ri edi.
- **mobile-listening 15/16 → 16/16**: katalog talabaning faol yo'nalishini ko'rsatadi; Record Mock — Multi-Level, sintetik talaba esa IELTS'da edi. Skript yo'nalishni Multi-Level'ga o'tkazadi va oxirida qaytaradi. Mahsulot to'g'ri edi.
- **drill (yiqilardi) → 24/24**: **mahsulot xatosi** — drill modalidagi "Tekshirish" tugmasi qattiq yozilgan o'zbekcha edi (en sahifada ham); endi `uiText.drill.check` (en "Check answer"). Skript eskirgan katta-kichik harfli yorliqlar o'rniga katalog yorliqlarini ishlatadi.

### 35-BLOK: Speaking yuklash 400 — talaba javobi yo'qolishi (2026-11-18)
- **Sabab (dalil bilan)**: qabul qilingan Multilevel yozuvlari javob oynasidan doim **60–240 ms qisqa** dekodlanadi (lokal bazadagi 19 ta yozuv: 30 s → −60…−120 ms, 120 s → −60…−240 ms) — MediaRecorder `start()` dan keyin kechikib yozishni boshlaydi. Chegara esa simmetrik ±0.25 s edi: sal kechroq start (sekin qurilma, band CPU) → `SPEAKING_AUDIO_DURATION_INVALID` (400), va **mijoz yozuvni o'chirib yuborardi**; boshqa 400/5xx xatolarda avtomatik qayta urinish yo'q edi → timed Speaking ketma-ketligi to'xtab qolardi (E2E: "stalled at 76/81; uploads 201,201,201,400").
- **Server**: javob 1 s gacha qisqa yoki 0.5 s gacha uzun bo'lishi mumkin (`duration_bounds`), yozuv ichidagi bo'shliq 0.5 s gacha, dekod timeout 30 s; faza `minDurationMs/maxDurationMs` shu chegaralarda. Baholash mantiqi o'zgarmadi.
- **Mijoz** (`lib/speaking-upload.ts`): muvaffaqiyatsiz yuklash yozuvni **hech qachon o'chirmaydi**; tarmoq, 5xx, 408/409/423/429 va "oyna hali ochiq" — avtomatik qayta urinish (2, 4, 8, 15, 30, 30 s); davomiylik rad etilsa yangi yozuv mumkin, eskisi qurilmada saqlanadi. Yuklash idempotent: timed javob birinchi qabul qilingan yozuvni saqlaydi.
- **Testlar**: `test_speaking_response_window.py` (chegaralar), `speaking-upload.spec.ts`, recorder'da avtomatik retry. multilevel-full rad etilgan yuklashning xato kodini yozadi; Google skriptining sandbox'dagi o'z xatosi (`gis is not defined`) uchinchi tomon deb hisoblanadi.
- **multilevel-full ketma-ket 3 marta**: natija 36-BLOK'da.

### 34-BLOK: Redizayn — yakuniy roles-crawl va E2E (2026-11-17) — #202, main `3191dda`
- **roles-crawl** (axe WCAG 2.0/2.1 A+AA; student, teacher, admin, parent, super_admin; en ikki tema + uz): 187/196 toza edi; topilmalar tuzatildi — `/videos` (tokenlarga o'tkazildi; yorug' temada oq sarlavha oq fonda edi, sariq nishon 4.0:1), `/audit` (amal id'si `mock.attempt.force_submit` so'z bilan ko'rsatiladi), `/students/:id` (rose va slate-400 → tokenlar), landing xarita tugmasi (#101704 brand ustida 3.65:1), xarita yorlig'i. Qayta tekshiruv (axe, ikki tema): hammasi toza. `videos-view.tsx` dizayn guard'iga qo'shildi.
- **E2E (lokal, sintetik)**: smoke 16/16, ielts-full 10/10, exam-a11y 12/12, exam-workspace 20/20, exam-listening 16/16, exam-reading-split 20/20, exam-writing 6/6, exam-mode 8/8, practice-mode 5/5, exam-session 20/20, exam-tools 30/30, exam-window 12/12, runner-layout (telefonda kontent 74–81%), full-journey (barcha qadamlar), teacher-live 16/16, demo 15/15, responsive-audit (overflow yo'q). multilevel-full: selektor tuzatilgach **16/16** (oraliq yugurishlardan birida speaking yuklash bir marta 400 berdi — keyingisida o'tdi, beqaror).
- **Redizayndan oldin ham xuddi shunday yiqiladi** (bazaviy `3b46c08` da tekshirildi): vocab-battle 18/20 (+10 podium), mobile-listening 15/16 (record mock katalogda yo'q — lokal ma'lumot), drill (uz "Keyingi Savol" dialog tugmasi).
- **E2E skriptlar**: "Start full exam" yozuvi (`smoke`, `full-journey`, `multilevel-full`), smoke track tekshiruvi `aria-current` bo'yicha, `responsive-audit` `BW_CHROMIUM` ni qabul qiladi.
- **Muhit eslatmasi**: `exam-listening` — `BW_LONG_AUDIO` (60 s WAV), `exam-tools`/`full-journey` — `BW_AUDIO`, `demo` — `BW_PYTHON` + `DJANGO_SETTINGS_MODULE=config.settings.local`, `responsive-audit OUT_DIR`.
- **Ochiq**: `docs/design/DIRECTION.md` §6.

### 33-BLOK: Redizayn, 6-bosqich — landing va kirish — branch `claude/friendly-pascal-gsohro` (2026-11-17)
- **Landing hero**: shior o'rniga aniq qiymat taklifi (en/uz), ikki tugma, uchta halol fakt va imtihon oynasining **haqiqiy skrinshoti** (seed qilingan IELTS Academic mock, yorug'/qorong'i, `public/product/*.webp`, `next/image`).
- **"Nimalarga ega bo'lasiz"**: imtihon oynasi, natija, ustozlar — havolalar bilan; natija namunasi "demo ma'lumot (haqiqiy o'quvchi emas)" deb belgilangan. "Ekotizim" bloki (Vision OCR / Smart Analytics chiplari) olib tashlandi; ishlatilmagan `STATS` (500+ o'quvchi va h.k.) olib tashlandi.
- **Header**: JellyNav va SpecularButton (neon-lime) o'rniga oddiy havolalar va design-system tugmalari; aria-label'lar tarjima qilindi.
- **Kirish**: segmentli usul tanlagich ("Parol" / "Telegram kodi") bir qatorda, `aria-pressed`; karta telefonda yuqoridan boshlanadi; bezak bloblar va `text-slate-100` olib tashlandi; Telegram havolasi kontrasti tuzatildi (2.1:1 edi).
- **Tekshiruv**: tsc, lint, vitest 832. Skrinshotlar: `docs/agent/screens/redesign-6/`.
- **Keyingi**: yakuniy roles-crawl (axe) va E2E to'plami — 34-BLOK.

### 32-BLOK: Redizayn, 5-bosqich — o'qituvchi va admin — branch `claude/friendly-pascal-gsohro` (2026-11-17)
- **O'qituvchi kabineti** (`/teacher`, 4 fayl): butunlay qattiq yozilgan o'zbekcha → `teacherWorkspace` (en/uz); PageHeader + StatTile; guruh kartalari klaviatura bilan tanlanadi; formalar `Field` (label, xato); progress jadvali `Table` (sticky ustun, so'zli holatlar, emoji yo'q); baho katagi Enter/Esc. API va payload'lar o'zgarmadi. Fayllar `no-hardcoded-ui-text` guard'iga qo'shildi.
- **O'qituvchi dashboard**: "New PIN exam" dublikati olib tashlandi; "📲 Ota-onalarga Digest" → en/uz "Ota-onalarga haftalik hisobot"; **baholash navbati** yon ustunda birinchi, 5 ta urinish to'g'ridan-to'g'ri havola bilan; KPI → StatTile.
- **Baholash formasi** (`AssessmentReviewForm`): amal tanlovi segmentli radiogroup, mezonlar 4 ustunli panjara, **Ctrl/⌘+Enter** saqlaydi; xodim sahifasida imtihon jurnali baholashdan keyin. Baholash mantiqi o'zgarmadi.
- **Admin**: faoliyat bo'lmasa 300 px bo'sh grafik o'rniga qisqa bo'sh holat.
- **Tekshiruv**: tsc, lint (0 xato), vitest 832. Skrinshotlar: `docs/agent/screens/redesign-5/`.
- **Ochiq**: admin sidebar'ida 14 band guruhsiz (`lib/nav.ts`ga bo'lim tushunchasi kerak); Exam builder bosqichma-bosqich oqimi va preview avvalgidek (PreviewDialog/StudentPreview mavjud) — bu bosqichda o'zgartirilmadi.
- **Keyingi**: 6-bosqich — landing va auth, so'ng yakuniy roles-crawl va E2E.

### 31-BLOK: Redizayn, 4-bosqich — talaba dashboard va katalog — branch `claude/friendly-pascal-gsohro` (2026-11-17)
- **Dashboard**: "Bugungi reja" birinchi (davom ettirish qatori ajratilgan + "Davom etish"), keyin 3 ta raqam, keyin tavsiya etilgan test. **Soxta "kunlik streak" olib tashlandi** (urinishlar sonidan 7 gacha o'ylab topilgan, localStorage'da) — o'rniga "Oxirgi natija" (faqat to'liq natija, unga havola). `ielts_academic` → "IELTS Academic".
- **`StatTile`** `href` endi i18n `Link` (locale prefiksi to'g'ri).
- **Katalog**: track almashtirgich va holat filtri bitta qatorda (telefonda o'raladi, yon tomonga aylanmaydi); karta: "Yoki bitta bo'lim" — 2×2, 44 px tugmalar; "To'liq imtihonni boshlash"; topshirilgan imtihonda "Oxirgi natijani ko'rish". E2E selektorlar (`ielts-full.mjs`, `multilevel-full.mjs`) yangi yozuvni qabul qiladi.
- **Tekshiruv**: tsc, lint, vitest. Skrinshotlar: `docs/agent/screens/redesign-4/` (360 px ham).
- **Ochiq**: `/mock/attempts/mine` oxirgi 20 tani qaytaradi — trend va "oxirgi natija" shu oyna ichida.
- **Keyingi**: 5-bosqich — o'qituvchi va admin.

### 30-BLOK: Redizayn, 3-bosqich — natija va tahlil — branch `claude/friendly-pascal-gsohro` (2026-11-17)
- **Hero**: overall band bir marta (ilgari 3 marta: infografika, karta, "IELTS BAND" qutisi), 48 px; "CEFR C1" nishoni + en/uz tavsif (ilgari faqat inglizcha qattiq yozilgan); Multilevel — standart ball /75 va daraja.
- **Diagramma** `SkillBandChart` (`components/mock/result-overview.tsx`): ko'nikmalar bo'yicha bitta rangli gorizontal bar (IELTS — 9 dan band, Multilevel — 75 dan standart ball); kutilayotgan/4.0 dan past yozuv bilan; taxminiy (AI) ballar `*` va izoh bilan.
- **Writing/Speaking**: hosilaviy "Accuracy 72%" o'rniga mezon ballari (TA/TR, CC, LR, GRA; FC, LR, GRA, P) `diagnosticFeedback.criteria_scores` dan.
- **Keyingi qadamlar** (`NextSteps`): eng zaif va eng kuchli savol turlari — faqat talabaning tekshirilgan javoblaridan (`/mock/attempts/mine/type-accuracy`, har turda ≥ 4 javob). **Band trendi** (`BandTrend`): to'liq IELTS natijalari ≥ 2 bo'lsa SVG chiziq.
- **Tugmalar**: "Certificate (PDF) (PDF)" xatosi tuzatildi; primary / outline / ghost.
- **Tekshiruv**: tsc, lint, vitest 828 (result spec'da ma'lumot yuklovchi bloklar mock qilindi). Skrinshotlar: `docs/agent/screens/redesign-3/`.
- **Ochiq**: `CefrResultInfographic` hali Exam Track sahifasida (rang-barang ko'nikma ranglari) — 4-bosqichda.
- **Keyingi**: 4-bosqich — talaba dashboard va katalog.

### 29-BLOK: Redizayn, 2-bosqich — imtihon oynasi — branch `claude/friendly-pascal-gsohro` (2026-11-17)
- **Maydon**: imtihon oynasi butun kenglikda (max 1680 px, `bg-subtle` fon), 1366×768 da matn+savollar balandlikning ~84% i; Reading matni kengda "karta ichida karta" emas, 17 px / 1.75; split o'lchami o'zgaradi (avvalgidek).
- **Flag** savol raqami yonida (`aria-pressed`, telefonda 44 px). **Navigator**: javob berilgan — yashil fon, belgilangan — sariq chegara + burchak, joriy — halqa; telefonda pastdan chiqadigan varaq, 44 px katakchalar.
- **Taymer** (`lib/exam-settings.ts`): 5 daqiqadan kam — warning rangi, oxirgi daqiqa — danger; 5:00 va 1:00 da 10 soniyalik sokin xabar (hamma bo'limda), miltillash yo'q. Vaqt serverdan — o'zgarmadi.
- **Writing**: neytral segmentli "Yozish / Rasm" tanlagich, muharrir ekran balandligini to'ldiradi. **Listening**: qism sarlavhasi sticky pleyer ostida yashirinmaydi.
- **i18n**: runner'dagi "Previous/Next", "Shared situation", "Map", "Response timing", rasm alt matnlari → en/uz. `bg-surface-subtle` (aniqlanmagan token) → `bg-bg-subtle`, guard testi.
- **Imtihon qoidalari o'zgarmadi**: audio bir marta, server vaqti, autosave, finish oqimi.
- **Tekshiruv**: tsc, lint, vitest (828), E2E: `exam-a11y.mjs` 12/12 (axe serious/critical 0), `exam-workspace.mjs` 20/20, `shortcuts-screens.mjs` (360/390/1366, ikki tema).
- **Skrinshotlar**: `docs/agent/screens/redesign-2/{before,after}/` (timed rejim).
- **Keyingi**: 3-bosqich — natija va tahlil.

### 28-BLOK: Redizayn, 1-bosqich — dizayn tizimi — branch `claude/friendly-pascal-gsohro` (2026-11-17)
- **Tokenlar** (`globals.css`): yorug' temada iliq "qog'oz" neytrallar, qorong'ida chuqurroq va kamroq ko'k fon; `input-border` (3:1), `danger-fg`, `surface-elevated` (ilgari aniqlanmagan edi — `EmptyState` belgisi rangsiz edi); radius `chip/field/control/card/dialog`; soya `shadow-e1..e3` (Tailwind `shadow-sm…2xl` ularga bog'langan, rangli glow yo'q); motion `duration-fast/base/slow`, `ease-out/in`; `text-display`, `text-overline`.
- **Codemod** `frontend/scripts/tokenize-shape.mjs`: `rounded-[Npx]` → tokenlar, rangli soyalar olib tashlandi (146 fayl).
- **Komponentlar**: Button (`link`, bosilish, fokus), Input/Select 44 px, Card, Dialog (yopish yorlig'i katalogdan), Badge o'lchamlari, segmentli Tabs, yangi `Table`, `StatTile` (`StatCard` uni ishlatadi), `ProgressRing`; `ErrorState` "Qayta urinish" qattiq yozuvi o'rniga `common.retry`.
- **`/dev/ui`** — komponentlar galereyasi (faqat dev; production'da 404), `devUi` kalitlari en/uz.
- **Testlar**: `design-system.spec.ts` — shakl guard'i (har `src` fayli) va har ikki temada matn tokenlarining WCAG kontrasti (≥ 4.5:1, input chegarasi ≥ 3:1). vitest 823 → yashil, tsc, lint (0 xato).
- **Skrinshotlar**: `docs/agent/screens/redesign-1/after/` (before — `redesign-0/before/`).
- **Keyingi**: 2-bosqich — imtihon oynasi.

### 27-BLOK: Redizayn, 0-bosqich — audit va dizayn yo'nalishi — branch `claude/friendly-pascal-gsohro` (2026-11-17)
- **Skrinshotlar**: `docs/agent/screens/redesign-0/before/` — landing, login, talaba dashboard, katalog, imtihon oynasi (L/R/W/S, practice), natija, o'qituvchi dashboard, workspace, baholash, guruhlar, builder, admin; 1366×768 va 390×844, yorug'/qorong'i. Skript: `scripts/e2e-local/redesign-screens.mjs OUT [sahifa...]`.
- **`docs/design/DIRECTION.md`**: har ekranning 3 ta asosiy UX muammosi, yo'nalish (akademik, sokin, premium; shablon ko'rinishsiz), tipografiya/rang/spacing/radius/soya/motion tokenlari, ekranlar ustuvorligi.
- **Topilgan aniq xatolar** (keyingi bosqichlarda): natijada overall band ikki marta va "Certificate (PDF) (PDF)"; `/en/teacher` butunlay qattiq yozilgan o'zbekcha; dashboardda `ielts_academic` xom qiymati; teacher dashboardda "📲 Ota-onalarga Digest" (en sahifada) va ikki marta "New PIN exam"; admin'da bo'sh grafik 400 px joy egallaydi.
- **Keyingi**: 1-bosqich — tokenlar va komponentlar, `/dev/ui`.
- **Lokal stek (Linux)**: Postgres 16 `bestway_local`, Prisma `migrate deploy` → Django `migrate` → `seed_local_dev`, `seed_cbt_multilevel_exam`; API `runserver 127.0.0.1:8100`, `next dev -p 3300` (`frontend/.env.local`: `API_URL=http://127.0.0.1:8100/v1`).

### 26-BLOK: Baholash auditi, 4-bosqich (egasi javoblari) — branch `claude/elegant-cerf-9zge8g` (2026-11-17)
- **`rescore_cefr_levels`**: eski CEFR xaritasi noto'g'ri edi — "saqlangan daraja qoladi" qarori **bekor** (testdagi "owner decision" izohi yangilandi). Berilgan sertifikatlar o'zgarmaydi: sertifikat va uning ochiq tekshiruvi (`verify`) har safar attempt qatoridan chiziladi, shuning uchun `--apply` qatorni yozishdan oldin sertifikat aytgan qiymatlarni (overall score/band, daraja, Writing/Speaking'da bosilgan ball) `mediaState.certificateAsIssued` ga nusxalaydi; sertifikat va `verify` avval shuni o'qiydi. Hali qayta hisoblanmagan eski attempt'lar ham avvalgidek chiqadi (qolgan `practiceGrade` bosilgan ball sifatida o'qiladi). Test: qayta hisoblashdan oldin va keyin sertifikat bir xil (`before == after`) va `verify` bir xil. `--apply` men tomonimdan prod'ga ishga tushirilmadi; lokal bir martalik bazada qaytariladigan tranzaksiyada tekshirildi.
- **Guruh "o'rtacha band"i**: o'tkazib yuborilgan bo'limli attempt overall'i guruh uchun faqat topshirilgan bo'limlar bo'yicha olinadi (`mock_scoring.overall_without_skipped`; Multilevel overall'i allaqachon shunday) va "to'liq emas" belgisi bilan chiqadi: API'da `overallBandIncomplete` (talaba qatori) va `incompleteOverallCount` (guruh), Excel'da "Overall Note" ustuni, guruh sahifasida belgi. Attempt'ning o'z overall'i (talaba natijasi), `statistics.py` CSV va sertifikat o'zgarmadi.
- **Hujjatlar**: `docs/agent/AI_GRADING_PLAN.md`, `REPAIR_PROGRESS.md` — 35–50 siyosati "olib tashlandi (#190)" deb belgilandi.
- **Eslatma**: Multilevel + Writing/Speaking natijasi bor attempt'lar endi (practice grade bo'lmasa ham) "ichki natija" sertifikati qoidasiga (ustoz tasdig'i) tushadi.
- bw-tauri LiveProctoring (demo ro'yxat, `?? 52`) — alohida PR (bestwayec/bw-tauri).

### 25-BLOK: Baholash auditi, 3-bosqich (egasi javoblari) — branch `claude/elegant-cerf-9zge8g` (2026-11-17)
- **GRADE_POLICY `..._CAP55_V1` (35 + 15·raw/max, 35–50)** — tekshirildi: talabaga ko'rinardi (natija sahifasi, assessment panel, reyting, eksport) **va** overall/CEFR'ga kirardi (`mock_grading.internal_overall`), reytingda alohida `min(55, …)` ham bor edi. **Olib tashlandi**: `practice_grade`, `attach_grade`dagi hisob, `annotate_practice_grades`, `internal_overall`, `gradingPolicy` yangi snapshot'larda, job/ranking javobidagi `practiceGrade`/`aiPracticeGrade`/`teacherPracticeGrade`/`finalPracticeGrade`, reyting `min(55)`. Endi ball = AI/ustozning haqiqiy bahosi (Multilevel Writing/Speaking: `convert_expert` standart ball), "taxminiy" belgisi o'z joyida. Qisman mashqda reyting bali = `75·raw/max` (oldin 35–50). Eski saqlangan natijalardagi `practiceGrade` kaliti hamon qabul qilinadi, lekin hech qayerda hosil qilinmaydi va ko'rsatilmaydi. Sertifikat: Multilevel + Writing/Speaking natijasi bo'lsa "ichki natija" sertifikati va ustoz tasdig'i talabi saqlandi (`assessment_quality.manual_result_skills`), standart ball haqiqiy baho.
- **O'rtachalar** (`groups.py`, `statistics.py`): javobsiz (skipped) bo'lim o'rtachaga va talaba ballariga 0 bo'lib kirmaydi (`mock_scoring.skipped_skills`); guruh tahlilida `skippedSections` (har ko'nikma + jami, talaba qatorida ham), Excel'da "SKIPPED SECTIONS" qatori va "Skipped" yacheykasi, CSV'da "O'tkazilgan bo'limlar" ustuni, guruh sahifasida son. Attempt overall'i o'zgarmadi (rasmiy hisob: to'liq testda 4 ga bo'linadi).
- **bw-tauri**: `ScorePredictionWidget`, Dashboard va LiveProctoring CSV'dagi 3 ta mahalliy ball→daraja jadvali (A2 0–33, B1 34–45, B2 46–59, C1 60–75 — serverning 38/51/65 shkalasiga zid) olib tashlandi; daraja faqat server javobidan (`src/lib/cefr.ts`: C2, C1, B2, B1, BELOW_B1, eski A2/A1); oflayn taxmin darajasiz. Alohida PR (bestwayec/bw-tauri).
- **`rescore_cefr_levels`** (`--dry-run` default, `--apply`, `--json`, `--limit`, `--batch`): tugagan natijalarning CEFR'ini hozirgi shkalalarga keltiradi — IELTS: `overallBand` → ielts.org xaritasi; Multilevel: bo'lim darajalari, overall = saqlangan bo'lim standart ballari o'rtachasi, daraja (65/51/38), qolib ketgan `practiceGrade` `rawScores`dan olib tashlanadi. Tegmaydi: bo'lim bandlari, IELTS overall band, xom ballar, berilgan sertifikatlar, tugamagan va bo'lim mashqi attempt'lari. Takroran ishga tushirish o'zgarish bermaydi. Prod'da egasi ishga tushiradi: avval `--dry-run`.
- **Nest solishtirish testi**: `bandFromRaw` kutilgan qiymati endi `nest_band` (jadval qatori, "4.0 dan past" qoidasisiz); farq `test_python_differs_from_nest_only_below_the_published_range` bilan (Nest dist'siz ham) belgilangan.
- **Tekshiruv**: lokal Postgres 16 (Prisma SQL migratsiyalari `psql` bilan) — butun backend pytest 1459 yashil, CI'dagi 9 ta `verify_*_postgres.py` skripti yashil (3 tasi yangilandi); frontend vitest 787, tsc, lint yashil; bw-tauri vitest 422, tsc, build yashil.
- **Ochiq**: `docs/agent/AI_GRADING_PLAN.md`, `REPAIR_PROGRESS.md` — tarixiy hujjatlar, 35–50 siyosatini hamon tasvirlaydi (yangilanmadi). Tauri LiveProctoring'dagi demo ro'yxat (qattiq yozilgan `estimatedScore`) va CSV'dagi `?? 52` — alohida masala.

### 24-BLOK: Baholash auditi, 2-bosqich (egasi javoblari) — branch `claude/elegant-cerf-9zge8g` (2026-11-17)
- **IELTS → CEFR** (`cefr_band`): ielts.org xaritasi — C2 ≥ 8.5, C1 ≥ 7.0, B2 ≥ 5.5, B1 ≥ 4.0; 4.0 dan past `BELOW_B1` (UI'da `mock.levelBelowB1`, PDF/Telegram/Excel'da yozma). Eski: C1 ≥ 8, B2 ≥ 6.5, B1 ≥ 5, A2 ≥ 4, A1. Frontend'da C2 belgisi qo'shildi.
- **Guruh eksporti** (`compute_cefr_level(score, exam_type, existing_cefr)`): Multilevel — asosiy shkala (C1 ≥ 65, B2 ≥ 51, B1 ≥ 38, past `BELOW_B1`); IELTS — yuqoridagi xarita; ball turi qiymatdan taxmin qilinmaydi (`<9 = IELTS` olib tashlandi), `exam.type` dan olinadi; noma'lum tur yoki shkaladan tashqari ball → "-". Hisobot matnidagi eski chegaralar (70/55/40) olib tashlandi; taqsimotda C2 va `BELOW_B1`, eski A2/A1 faqat saqlangan natijalar bo'lsa.
- **Multilevel AI prompti**: 55/75 cheklovi va uni yashirish buyrug'i olib tashlandi; `PROMPT_VERSION` → `..._V3`. **Kodda qolgan**: `GRADE_POLICY = ..._CAP55_V1` (`assessment_quality.practice_grade`: 35 + 15·raw/max, 35–50 oralig'ida "ichki amaliy ball") — prompt emas, server hisobi; o'zgartirilmadi.
- **Rasmiy oraliqdan past ball** (Listening < 11, Academic < 10, General < 15): `sectionBands` da 3.5 (overall uchun), `bandBelowRange: true` — UI/PDF "4.0 dan past" ko'rsatadi, 3.5 emas. Admin jadvali bu qatorlarni o'zgartira olmaydi. Hech narsa javobsiz (40 savollik bo'lim) → band 0 (oldin `null`). Qisqa bo'lim — band yo'q.
- **`check_band_tables`** (faqat o'qiydi): bazadagi 3 ta band jadvalini standart bilan solishtiradi (`DEFAULT` / `SAME_AS_DEFAULT` / `DIFFERENT` + har xom ball farqi / `INVALID_IGNORED`), `--json`.
- **O'chirildi**: `instant_evaluator._round_to_half`, `_map_band_to_cefr` (ishlatilmasdi).
- **Testlar**: `tests/test_cefr_and_band_floor.py`, frontend `mock-result-view.spec.ts`. Lokal: Postgres'siz testlar yashil; DB talab qiladigan testlar (64 ta) lokal ishga tushmadi — CI'da.
- **Ochiq / ma'lumot**: eski saqlangan natijalar eski CEFR qiymati (A1/A2/…) bilan qoladi — qayta hisoblanmadi; `test_mock_scoring.py::test_reference_arithmetic_and_answers` Nest dist bilan solishtiradi (CI'da o'tkazib yuboriladi) — dist bo'lsa 3.5 farqi chiqadi; bw-tauri'ning o'z CEFR xaritasi (`ScorePredictionWidget`) o'zgartirilmadi.

### 23-BLOK: Baholash to'g'riligi auditi — branch `claude/elegant-cerf-9zge8g` (2026-11-17)
- **Listening / Reading (Academic, General)**: `mock_scoring` jadvallari ielts.org indikativ jadvallariga rasmiy chop etilgan oraliqlarda (L ≥11, AR ≥10, GT ≥15) to'liq mos — o'zgartirilmadi. Undan pastki qatorlar rasmiy emas (savol egasiga).
- **Overall**: `round_half` (.25 → .5, .75 → yuqori butun, .125 → pastga) to'g'ri; to'liq imtihon 4 ga bo'linadi.
- **Writing**: Task 2 og'irligi 2× ikkala joyda ham to'g'ri (`ielts_writing_band`, `assessment_results.score`). Xato: natija sahifasidagi mezonlar ro'yxati kalit bo'yicha takrorlanishni olib tashlardi — **Task 2 ning 4 mezoni va izohlari umuman ko'rinmasdi**. Endi har task alohida: Task 1 — TA, CC, LR, GRA; Task 2 — TR, CC, LR, GRA (`criteria_by_part`, `criteria_scores` da `code`/`part`). Speaking: FC, LR, GRA, P.
- **Taxminiy belgisi**: attempt detail `provisionalSkills` va har `diagnosticFeedback[skill].provisional`; bo'lim kartasida "Taxminiy", AI tahlil kartasida "Taxminiy — ustoz tasdiqlashi kutilmoqda". Qoida `teacherConfirmed` bilan bir xil (TEACHER manbasi yoki accept/override audit yozuvi).
- **Kalibrovka**: `python manage.py calibrate_ai_scores --teacher t.csv [--ai a.csv] [--json]` — har mezon bo'yicha MAE, bias, ±0.5 ulushi (`apps/core/calibration.py`); AI ballari bazadan tanlangan AI evaluation'dan olinadi, faqat o'qiydi.
- **Testlar**: `tests/test_ielts_rubric_and_calibration.py` — har rasmiy xom ball (0–40) uchun band, 29/30/31, 38/39/40 va har chegaraning ±1, overall chorak yaxlitlash, Writing og'irligi, mezonlar, taxminiy, MAE.
- **O'zgartirilmadi, egasining qarori kerak**: IELTS→CEFR xaritasi (`cefr_band`: C1 ≥8, B2 ≥6.5, B1 ≥5, A2 ≥4; ielts.org: C2 8.5, C1 7.0, B2 5.5, B1 4.0); guruh eksportidagi `compute_cefr_level` (Multilevel 70/55/40/30, blueprint 65/51/38; 0–9 oralig'idagi ball IELTS deb olinadi); Multilevel AI promptidagi yashirin 55/75 chegarasi; ishlatilmaydigan `instant_evaluator._round_to_half` (Python `round`, 6.25 → 6.0) va C2 ≥8.0.

### 22-BLOK: Finish (imtihonni yakunlash) 502 — branch `fix/finish-502` (2026-11-15)
- **Sabab (dalil bilan)**: prod nginx loglarida (13-okt – 15-noy) submit hech qachon 502 bermagan; nginx 600 s, gunicorn 120 s, Next proksi esa 8 s timeout — 502 faqat proksidan keladi. Submit qator qulfi ostida har javobga alohida UPDATE (97 so'rovdan 71 tasi), har speaking yozuvini SHA-256 bilan o'qish, job/bildirishnoma, yakunlangan urinishda sinxron Telegram post (40 s timeout) va web jarayon ichida AI tick'ni bajarardi; takroriy bosish hammasini qaytadan qilardi.
- **Tuzatish**: submit faqat deterministik natijani saqlaydi (69 ms / 18 so'rov); og'ir ish `SubmissionHandoff` outbox orqali javobdan keyin, aynan bir marta; takroriy Finish saqlangan holatni darhol qaytaradi; qolib ketgan hand-off'ni assessment-worker oladi; proksi Finish uchun 30 s.
- **Yuklama testi**: `verify_finish_load_postgres.py` — 30 parallel Finish 201, 30 takroriy 201, 60 job (dublikat yo'q). 4 slotda: oldin max 3.8 s, keyin 2.1 s.
- **Holat**: PR #184 merge qilindi (91ffbec), CI yashil. 2026-11-15 prod'ga deploy qilindi: `buildCommit` 91ffbec, bestwayec.uz va api 200, core.0010 migratsiyasi qo'llandi, deploydan keyin 5xx yo'q. Deploy 0b6073a dan keyingi barcha PR'larni (#103–#184) chiqardi.

## Keyingi qadamlar
- `feat/cd-ielts-exam-ui` branch'ini GitHub'ga push qilib PR ochish (`git push -u origin feat/cd-ielts-exam-ui`) — GitHub Actions CI da to'liq `npm run build` va to'liq test suite'larni ishga tushirish.
- Production bazadagi Part 2 map/diagram rasmi ("Condenser" vs Greenfield Park audio mismatch) ma'lumotini admin panel / media storage orqali tekshirish (lokal seed fayllarda uchramadi).
- Record Mock: prod'da faqat 8 s placeholder WAV bor — haqiqiy Listening audio `media/exams/record_mock_1/` ga qo'yilmaguncha imtihon nashr qilinmaydi.
- Birinchi haqiqiy guruh imtihonidan keyin `SubmissionHandoff` jadvalida `done_at IS NULL` qatorlar qolmaganini tekshirish.

### 21-BLOK: Android video audit (10-noyabr) — P1–P6, branch'lar `fix/p1…p5`, `fix/extras…`
Video qo'lda ko'rilmadi; kuzatuvlar gipoteza sifatida kod va lokal muhitda qayta tekshirildi. Deploy qilinmagan.

| # | Muammo | Ildiz sababi | Tuzatish | Holat |
|---|---|---|---|---|
| P1 | Part 4 xaritasi javobga mos emas | `map.png` qo'lda chizilgan nusxa edi: harflar nomli xonalarga qo'yilgan ([C] Medical Centre), prosa "plan" ham shuni takrorlardi, variantlar "Room A..H". Rasmiy PDF'da A–H nomsiz xonalarda | Rasmiy reja (watermark'siz), variantlar A–H, prosa olib tashlandi, eski "D  Room D" javoblar baholanadi. Kalit (D,C,A,E,H) o'zgarmadi — rasmiy javoblar sahifasiga mos | lokal tekshirildi (360/390 px), qurilmada emas |
| P3 | "Preview this part / Volume" | Bu imtihon pleyeri: server 20 s ko'rib chiqish beradi, audio 2 marta (`playLimit=2`) — cheklovlar serverda. Yashirilmadi. Topilgan haqiqiy xatolar: (a) `record_audio_access` har qanday qisman urinish uchun 403 berardi — Listening-only mashqda audio umuman ijro bo'lmasdi; (b) `src` ikki marta o'rnatilib birinchi `play()` AbortError bilan uzilardi va har urinish 2 ta ijrodan birini yeb qo'yardi | Gate faqat Listening kirmagan scope'da rad etadi; src bir marta, berilgan ijro qayta so'ralmaydi; uz/en matn; ixcham | lokal tekshirildi. **Repodagi 6 ta WAV — 8 soniyalik tovush (e'lon qilingani 360 s): haqiqiy yozuvlar emas** |
| P4 | Tillar aralash, "DTM" | CEFR layout rejimi ichki nomi `dtm`; palitra/stepper/header matnlari qattiq yozilgan | next-intl uz/en, "DTM" yo'q | lokal tekshirildi (uz — vitest; local `next dev` da prefikssiz uz marshrut sikllanadi) |
| P6 | Palitra qirqilgan, Next section, kiosk toast | Palitra yonga aylanuvchi bitta qator edi; Next section tasdiqsiz; toast — brauzer matni | Qatorlarga o'raladi + hint; Next section tasdiq dialogi; uz/en to'liq ekran ogohlantirishi (bir marta) | lokal tekshirildi |
| P2 | Mikrofon dialogi telefonda | Ruxsat to'liq ekranda so'ralardi; rad etilsa chiqish yo'q | Ruxsat imtihon boshida (to'liq ekrandan oldin); to'liq ekranda bo'lsa vaqtincha chiqib so'raladi (guard to'xtatiladi); uz yo'riqnoma, Qayta urinish, "mikrofonsiz davom etish" | Chromium + soxta mikrofon; **haqiqiy Android'da tekshirilmagan** |
| P5 | Bo'sh attempt | Writing/Speaking uchun bo'sh javobga job yaratilar, attempt `grading`da qolardi; UI sahnalashtirilgan soxta "Deepgram" bosqichlari | Bo'sh vazifa — yakuniy 0, job yo'q, daraja/band yo'q; "Javob topshirilmagan" ekrani; soxta animatsiya olib tashlandi | lokal: ~1 s da `completed`; 360/390 px da ustma-ust yo'q (video siqilishi) |
| — | Listening 9 ("coach"/"bus") | Rasmiy kalit faqat "coach"; "bus" variant sifatida qo'shilgan, transkript repoda yo'q | **O'zgartirilmadi** — mahsulot qarori | ochiq |
| — | faster-whisper testi | Ixtiyoriy paket | `importorskip` | tuzatildi |
| — | README | NestJS tasvirlangan | Django/Next.js | tuzatildi |

Egasi qilishi kerak: haqiqiy Android qurilmada mikrofon/audio/to'liq ekran tekshiruvi; haqiqiy Listening audio fayllarini `media/exams/record_mock_1/` ga qo'yish (importer endi ogohlantiradi; deploy mavjud prod audio'ni qisqa fayl bilan almashtirib yubormasligi uchun avval prod audio'ni tekshiring); deploydan keyin `https://api.bestwayec.uz/v1/health` da `buildCommit`.

### 20-BLOK: Mobil video (1000003608.mp4) bo'yicha tuzatishlar — branch `fix/mobile-login-exam-integrity` (base `origin/main` 1f97bc8)
Video fayli sessiyada yo'q edi; ish berilgan dalillar va kod/lokal bazani tekshirish asosida bajarildi.

| # | Muammo | Ildiz sababi | Tuzatish | Tekshiruv | Holat |
|---|---|---|---|---|---|
| 1 | Telegram SSO sahifasida `FATAL: too many clients` va ichki IP | `telegram_login_view` istisno matnini (`{e!s}`) foydalanuvchiga qaytarardi; fon threadlari (HLS, audio, assessment tick, Telegram delivery pool) PG ulanishini yopmasdi | Xavfsiz 503 (lokal matn, `Retry-After`), `common/background.start_thread` ulanishni yopadi, prod'da `idle_session_timeout`/`idle_in_transaction_session_timeout`/`connect_timeout` | unit testlar; real PG: 12 parallel login → backendlar soni o'zgarmadi | FIXED (lokal). Prod ulanish soni o'lchanmagan |
| 1b | Bot `/login` havolasi | O'zi imzolagan widget payload 24 soat qayta ishlatilardi; link token login token sifatida ishlatilardi; har qanday cache kaliti tekshirilardi | Tasodifiy, hash'langan, 10 daqiqalik, bir martalik `sso_token` (atomik delete); eski yo'llar olib tashlandi; throttle; per-identity advisory lock (ikki marta bosish = bitta akkaunt) | forged/expired/replay/parallel testlar; real PG 6 parallel → 1 qabul | FIXED |
| 2 | OTP | Kod to'qnashuvi mumkin edi, get+delete atomik emas, throttle yo'q | `cache.add` bilan unikal kod, atomik iste'mol, `SensitiveAuthThrottle` | testlar | FIXED |
| 3 | 0 urinishda 0/75 va A2 | Predictor ma'lumotsiz 0.0 va "A2" qaytarardi | Ma'lumot yo'q → `null` | unit | FIXED |
| 4 | CEFR oraliqlari ziddiyati | Backend 34/46/60, frontend 36/51/65 va 38/51/65 | Hamma ekran bitta `lib/multilevel-scale.ts` (backend bilan bir xil) | vitest | PARTIAL — rasmiy UZBMB chegaralari NEEDS PRODUCT DECISION |
| 5 | Listening 27 savol, Part 1 yo'q; ~35 vs 45 daq | Record Mock kalitlari validatorga mos emas (MC'da variantlar, `ONE_WORD_ONLY`), practice reja listeningni rad etib, Part 1 (bo'sh prompt) ni tashlaydigan zaxira ro'yxatga tushardi; launcher qattiq yozilgan vaqt | Ballga ta'sirsiz normalizatsiya (deployda import qayta ishlaydi), listening uchun "audio stem", `sectionDurations` spec'dan | lokal: 35/35, Part 1 bor; mobil e2e | FIXED (lokal) |
| 6 | Palitra 1–27 vs savol 9+ | Palitra ketma-ket indeks ishlatardi | Muallif raqami, aria-label/aria-current, mobil ixcham | vitest + e2e (Q20 ↔ palitra 20) | FIXED |
| 7 | Part 4 xarita buzilgan | Xarita bo'limi boshqa domendagi `PUBLIC_URL/v1/...` ni cookie'siz yuklardi | Doim `/api/backend` proksi, xato/qayta yuklash holati, mobil'da sticky emas | e2e: naturalWidth 800×500 | FIXED (lokal) |
| 8 | Qisman natija: A2/Below B1, AI xabari, sertifikat | single_skill/PRACTICE_PARTIAL to'liq natija deb ko'rsatilardi; PDF bitta bo'limdan CEFR chiqarardi | "Bo'lim mashqi", daraja/umumiy ball yo'q, AI belgisi faqat Writing/Speaking'da, "Mashq hisoboti (PDF)", PDF'da CEFR yo'q | vitest + e2e + pytest | FIXED |
| 10 | Dashboard: 1 bo'limdan "barqaror" prognoz | Qisman urinishlar umumiy prognozga kirardi; ko'nikmasiz bo'limlarga umumiy ball yozilardi | Umumiy prognoz faqat to'liq imtihonlardan; 1 natija = `insufficient_data` | unit | FIXED |
| D | bw-tauri prognoz vidjeti | Ma'lumotsiz 6.5/51, soxta grafik va zaif modullar | `hasEvidence`, soxta qiymatlar olib tashlandi | vitest 418/418 | FIXED (branch `fix/prediction-no-fabricated-data`) |
| 9, 11 | Vocabulary/Bamboozle/Video/Profile; bot /status, /leaderboard | — | o'zgartirilmadi | smoke-test sahifalari ochiladi | NOT REPRODUCED |

Muhim: `mock-result-view.tsx` main'da `\r\r\n` qator oxirlari bilan buzilgan edi — LF ga keltirildi (mazmun o'zgarishi ~20 qator).

### 19-BLOK: Frontend dizaynini soddalashtirish (branch `design/simplify`)
1. **Dizayn tokenlari va tipografiya**: Yagona zumrad (emerald `#16a34a` / `#22c55e`) brend rangi + neytral kulrang shkala. Barcha neon, glow, gradient va sun'iy soyalar olib tashlandi. Shrift o'lchamlari 4 pog'onaga standartlashtirildi: sarlavha 28px, kichik sarlavha 20px, asosiy matn 16px, izoh 14px (14px dan kichik matn qolmadi). Kartalar 1px chegara va 12px radiusga keltirildi. Bo'shliqlar 8 ning karralilariga (8, 16, 24, 32px) moslashtirildi.
2. **Chap navigatsiya (Sidebar)**: 9+ banddan iborat tartibsiz menyu talabalar uchun 4 ta asosiy bo'limga ixchamlashtirildi: Bosh sahifa, Imtihonlar, Darslar, Natijalar. Qolgan vositalar (Vocabulary, Bamboozle Arena, Leaderboard, Exam Track) "Yana" va profil menyusiga o'tkazildi. Bildirishnomalar yuqori panelga qo'ng'iroq belgisi sifatida joylashtirildi.
3. **Talaba Dashboardi**: Yuqorida "Salom, {ism}" va bitta markaziy "Davom etish" (Hero Continue) kartasi. Ostida 3 ta asosiy ko'rsatkich: taxminiy daraja, topshirilgan testlar, ketma-ket kunlar. Ikkilamchi bloklar (Live Exam PIN, uy vazifalari) pastki qismga tushirildi.
4. **Imtihonlar katalogi va Modal**: A1–C1 darajalar filtri; har bir kartada faqat nomi, davomiyligi, bo'limlar va bitta "Boshlash" harakat tugmasi. Boshlash modalida ikkita aniq tanlov: "To'liq imtihon (Full Mock)" va "Alohida bo'lim (Single Section)" imkoniyati.
5. **Imtihon runner'i**: Chalg'ituvchi fon effektlari va ortiqcha tugmalar tozalandi; yuqorida taymer, bo'lim nomi va tugatish harakati; pastda qulay savol raqamlari palitrasi; matn 16–17px va qator kengligi 70 belgiga (`max-w-[70ch]`) cheklandi. Autosave, audio yozish va submit xatti-harakati 100% saqlab qolindi.
6. **Natijalar va profil**: Natijalar bo'lmaganda "0.0" o'rniga "Hali natija yo'q — birinchi testni boshlang" banneri va CTA tugmasi. Grafik va jadvallar zumrad ohangga keltirildi.
7. **Landing sahifa**: Bitta aniq sarlavha ("IELTS va Multi-Level (CEFR) imtihonlariga eng samarali tayyorgarlik"), bitta jumla tavsif, ikkita tugma ("Bepul darajani aniqlash" va "Kirish"), ostida 3 ta asosiy afzallik kartasi. Ishonchsiz sanagichlar va 3D WebGL kanvasi olib tashlandi.
8. **Feedback holatlari**: 12px burchakli standart Skeleton yuklanish holati va "Nima bo'ldi + Qayta urinish" xatolik paneli.
9. **Verifikatsiya va Skrinshotlar**: 24 ta OLDIN va 24 ta KEYIN skrinshotlar `docs/design/before/` hamda `docs/design/after/` papkalariga saqlandi (1366×768 va 390×844, light va dark). `scripts/e2e-local/smoke.mjs` 16/16 PASS, Vitest 70 ta test fayl / 417 ta test 100% PASS, `npx tsc --noEmit` 0 xato.

### 18-BLOK: Video audit (8-noyabr) — K1/K2, O1–O4, U1–U6 (branch `fix/video-audit-nov8`)
1. **P0-DB**: prod Postgres 100/100 ulanishda edi (96 tasi `assessment-worker`ning yopilmagan idle ulanishlari). Sabab: har tick yangi ThreadPoolExecutor, oqim ulanishlari `CONN_MAX_AGE` ostida yopilmasdi. `connections.close_all()` qo'shildi.
2. **K1**: Record Mock Listening "0 bo'lim" — prod attempt `e46a8e71` `single_skill`, scope'siz, `currentSkill=NULL`; frontend `practiceExam()` barcha bo'limlarni filtrlab yuborardi. Kontent to'liq (35 listening savol), CD access sababi emas. Tuzatildi + `seed_local_k1_attempt` fixture + smoke 14-qadam.
3. **K2**: Mistake Vault har bir talabaga bir xil qattiq yozilgan foizlarni qaytarardi; endi faqat haqiqiy tekshirilgan javoblardan. Demo fallback'lar olib tashlandi, ma'lumot yo'q bo'lsa "—".
4. **O1/O2**: reyting — ball teng bo'lsa kim oldin yetgan bo'lsa yuqorida; "Student"/test nomlar va staff yashirildi; nomsiz talabaga ism so'rovchi karta.
5. **O3/O4**: Exam Track skeletonlari (layout shift yo'q); bildirishnomalar sahifasi ochilganda o'qilgan deb belgilanadi.
6. **U1–U6**: qavsli tugma matni, i18n (uz/en), bir qatordagi teng balandlikdagi track kartalari, umumiy `LoadErrorPanel`, quiz skeletonlari, video kartalar tekislandi.

## Jarayonda
- CD-IELTS Exam UI 5 bosqichli yangilanishi (`feat/cd-ielts-exam-ui`): barcha 1–5-bosqichlar yakunlandi, GitHub'ga push va PR ga tayyor.
- OpenRouter kalitini serverda almashtirish: skript tayyor (`~/set-openrouter-key.sh`), foydalanuvchi kalitni yashirin promptga kiritishi kerak.
- `ru` locale mavjud emas (faqat uz/en) — to'liq tarjima alohida ish.

## Muhim qarorlar
- Highlight mexanizmi `Intl.Segmenter` va `TreeWalker` asosida `frontend/src/lib/highlight-engine.ts` ga markazlashtirildi; eski `surroundContents` va `innerHTML` saqlash usullari olib tashlandi.


### 17-BLOK: CI/CD tiklash — deploy rollback, CI concurrency (PR #98)
1. **Tiklash**: `fix/ci-deployment-reliability` allaqachon PR #97 sifatida main'ga merge qilingan edi (yo'qolgan ish yo'q). Lokal `fix/exam-pipeline-and-deploy` (5 commit, push qilinmagan) main bilan birlashtirildi → `fix/ci-deployment-reliability-recovery`.
2. **Topilgan sabablar**: (a) muvaffaqiyatsiz activate'dan keyin qaytish imkoni yo'q edi (`:local` teglar prepare'da qayta yozilardi); (b) run 42030164865 — build va konteyner yangilash bitta SSH buyrug'ida (#97 da bo'lingan); (c) PR CI'da concurrency yo'q; (d) `ubuntu-latest` Ubuntu 26 ga ko'chmoqda; (e) GitHub'da `production` environment mavjud emas → har qanday deploy preflight'da bloklanadi.
3. **Tuzatildi**: `scripts/deploy-release.sh` rollback (live image ID'lar build'dan oldin saqlanadi, swap/healthcheck xatosida tiklanadi), migratsiya + `import_cd_record_mock_1` swap'dan oldin one-off konteynerda, faza vaqtlari, disk tekshiruvi; frontend nomli image; public 200 tekshiruvi; CI concurrency (faqat PR bekor qilinadi); runner `ubuntu-24.04`; BuildKit kesh; `.gitattributes` (`*.sh` LF).
4. **Testlar**: pytest 795 passed / 1 failed (lokal STT kutubxonasi yo'q) / 19 skipped; yangi 13 ta deploy regression testi PASS; actionlint 1.7.12 + shellcheck toza.
5. **Keyingi qadam**: repo Settings → Environments → `production` yaratish (required reviewer + prevent self-review), PR #98 ni ko'rib chiqib merge qilish, keyin `Deploy to VPS` ni qo'lda ishga tushirish.

### 16-BLOK: Ranglar uyg'unligi (design tokens) va kontrast auditi
1. **Tahlil**: UI ~1 500 ta xom Tailwind `emerald/slate/teal` klassi va 86 ta qattiq yozilgan navy `#0B0F17` (+35 ta `#111827`) ishlatgan; brend tokenlari esa lime/olive. Natijada bir sahifada 3 xil yashil va ko'k-kulrang neytral aralashgan; 145 ta kontrast xatosi (jami 1119 matn namunasidan).
2. **Tuzatish** (`frontend/src/app/globals.css`): Tailwind `emerald/teal` shkalasi brend lime→o'rmon yashiliga, `slate/gray` iliq olive neytrallarga, `sky-400` ochroq, `--fg-subtle` #92957f (5.7:1) ga yo'naltirildi. 119 ta navy literal → tokenlar; lime fondagi `text-white` → `text-brand-fg` (41 qator); gradient CTA'lar tuzatildi; qo'sh ⚡ ikonka olib tashlandi.
3. **Natija** (`scripts/e2e-local/ui-audit.mjs`, 17 sahifa): kontrast xatolari 145 → 10 (qolgani: o'chirilgan tugma va dekorativ "·"), navy/ko'k-kulrang 248 → 0, emerald 360 → 11. Smoke-test 15/15, tsc 0 xato, vitest 403/403.

---

### 15-BLOK: Windows 10 (4 GB RAM) lokal ishlab chiqish muhiti va brauzer smoke-test
1. **Lokal muhit** (`docs/LOCAL_DEVELOPMENT_WINDOWS.md`): alohida `bestway_local` bazasi (Prisma migratsiyalari → Django migratsiyalari, `check_legacy_schema` PASS), Django `:8100`, Next.js `:3300`. Redis/worker/Telegram/AI o'chirilgan.
2. **Skriptlar**: `scripts/local-start.ps1`, `local-stop.ps1`, `local-check.ps1` (faqat o'z jarayonlarini to'xtatadi, qayta ishga tushirish xavfsiz).
3. **Sintetik ma'lumot**: `manage.py seed_local_dev` (faqat `*_local` bazada, loopback'da ishlaydi) + mavjud `seed_cbt_multilevel_exam`.
4. **Haqiqiy brauzer testi**: `scripts/e2e-local/smoke.mjs` (Playwright + Chromium) — 15/15 qadam PASS (login, dashboard, katalog, practice start, javob saqlash, bo'lim navigatsiyasi, submit, natija, logout, RBAC).
5. **Topilgan va tuzatilgan xatolar**:
   - `frontend/src/components/mock/mock-runner.tsx`: `doSubmit` eskirgan `total` (0) ni ushlab qolardi → har bir topshirish "0/0" xabari bilan rad etilardi. `total` dependency'ga qo'shildi; regressiya testi `mock-runner-late-exam.spec.ts`.
   - `backend-django/apps/core/urls.py`: `students/<student_id>` (DELETE) marshruti `students/study-plan` va `students/mistake-vault` GET so'rovlarini 405 bilan yutib yuborardi; tartib tuzatildi; test `tests/test_student_route_order.py`.
6. **Test natijalari**: backend `pytest` 767 passed / 1 failed (`test_actual_silent_pcm...` — ixtiyoriy `faster-whisper` o'rnatilmagan) / 5 skipped; frontend `tsc --noEmit` 0 xato, `vitest` 66 fayl / 403 test PASS.

---

### 14-BLOK: React Render Crash (White/Black Screen) Bartaraf Etilishi, ErrorBoundary & Multi-Platform Zero-Downtime Deployment
1. **React Render Crash va Data Mismatch Bartaraf Etildi**:
   - `bestway/backend-django/apps/core/cd_exam_views.py` da API javoblariga `"success": True` bayrog'i qo'shildi, `sections_data` da ham `parts`, ham `groups` strukturasi to'liq shakllantirildi, savollarda `prompt`, `text`, `kind`, `type`, `questionType` maydonlari sinxronlashtirildi.
   - `bestway/frontend/src/lib/public-api.ts` kengaytirildi: `publicGet` endi `{ success: true }` yoki to'g'ridan-to'g'ri `{ data: ... }` qaytgan barcha javoblarni qabul qiladi. `getActiveCdExam()` backenddan bo'sh qaytsa, mavjud demo mock imtihonini xavfsiz yuklab beradi.
2. **Global va Qism-darajasidagi ErrorBoundary**:
   - Web frontend uchun `bestway/frontend/src/components/common/error-boundary.tsx` va Desktop uchun `bw-tauri/src/components/common/ErrorBoundary.tsx` yaratildi.
   - `ExamRunner.tsx`, `cd-exam-view.tsx`, va `mock-runner.tsx` dagi har bir mustaqil bo'lim (left/right split panes, audio pleer, savollar palitrasi) alohida `ErrorBoundary` bilan o'raldi. Natijada xatolik yuz berganda ham butun sahifa qora/oq ekranga aylanmaydi, qayta urinish tugmasi bilan chiroyli fallback ko'rinadi.
3. **Frontend va Desktop Type Safety & Optional Chaining**:
   - `bw-tauri/src/components/exam-ui/model.ts` da `mockKindOf` barcha savol turlari (`single_choice`, `mcq`, `multi_select`, `tfng`, `ynng`, `matching`, `speaker_matching`, `matching_headings`, `map_label`, `map_dropdown`, `completion`, `essay`, `speaking`) bo'yicha mustahkamlandi.
   - `mockSectionToParts` da `(section?.groups || section?.parts || [])` orqali va `toUIQuestion` da `q.prompt ?? q.text ?? ""` orqali undefined xatolari yo'qotildi.
   - `QuestionGroup.tsx` da xarita rasmi mavjud bo'lganda (`p.part.imageUrl`) split-screen xarita avtomatik faollashishi ta'minlandi.
4. **`/simulator` Marshruti va Kiosk Rejimi**:
   - `bestway/frontend/src/app/[locale]/(fullscreen)/simulator/page.tsx` yaratildi va `next.config.ts` dagi 307 loop chaqiruvchi ortiqcha redirect olib tashlandi.
   - `app-layout-shell.tsx` da `/simulator` sahifasida ham sidebar va navigatsiya yashirilib, to'liq kiosk rejimi ta'minlandi.
5. **100% Test PASS Kafolati**:
   - `bw-tauri`: `npx vitest run` — 42 test fayli, 344 ta test 100% muvaffaqiyatli o'tdi.
   - `bestway/frontend`: `npx tsc --noEmit` (0 xato), `npm test` — 59 test fayli, 378 ta test 100% muvaffaqiyatli o'tdi.
   - `bestway/backend-django`: `pytest` — 6 ta test 100% muvaffaqiyatli o'tdi.
6. **Contabo VPS (169.58.58.229 / bestwayec.uz) Zero-Downtime Deployment**:
   - Yangi kodlar (`551ca22`, `4579ea2`) serverga yuklandi.
   - `backend` va `frontend` konteynerlari yangidan build qilindi (`docker compose up -d --build backend`, `docker compose up -d --build frontend`).
   - Redis kesh tozalandi.
   - `https://bestwayec.uz/simulator` tekshirildi: HTTP 200 OK, barcha savollar va xaritalar bazadan real vaqtda to'liq yuklanmoqda.

---

### 13-BLOK: Real CD Record Mock Test 1 Ingestion, UI Split-Screen Map & Zero-Downtime VPS Production Deployment
1. **Real PDF dan Ma'lumotlarni Bazaga Kiritish (`import_cd_record_mock_1`)**:
   - `RECORD MOCK _ TEST 1 - Multi-Level Record .pdf` (18 sahifalik rasmiy imtihon) to'liq tahlil qilinib, `backend-django/apps/core/management/commands/import_cd_record_mock_1.py` boshqaruv buyrug'i orqali PostgreSQL bazasiga kiritildi.
   - Eski statik "Gym Membership & Vegetarian Diet" imtihoni unpublish qilindi (`is_published=False, is_demo=False`).
   - Yangi "Multi-Level (CEFR) Mock Test 1 (Record Mock)" (`MOCK-RECORD-01`) asosiy aktiv imtihon sifatida o'rnatildi (`is_active=True, is_published=True, is_demo=True`).
   - Listening (35 Qs), Reading (35 Qs), Writing (3 tasks), Speaking (4 parts) bo'yicha jami 81 ta savol va 70 ta rasmiy javob kaliti kiritildi.
2. **Listening Part 4 (Xarita) Split-Screen UI**:
   - `frontend/src/components/mock/mock-runner.tsx` da `isMapSplit` dual-pane layout o'rnatildi: chap tomonda Community Centre Plan xaritasi (`map.png`), o'ng tomonda A-H variantli 19-23 savollar.
   - `objective-question-input.tsx` da qisqa variantli A-H savollar uchun ixcham segmentlangan tugmalar (`[A] [B] ... [H]`) yaratildi.
   - Listening Part 1 dagi takrorlanuvchi prompt matnlari olib tashlandi, faqat tartib raqam va variant kartochkalari ko'rsatiladi.
3. **Autosave "Save failed - Retry" Muammosi Hal Qilindi**:
   - `backend-django/apps/core/mock_attempts.py` da `questions()` metodi ham `MockQuestion`, ham `Question` (`cd_questions`) modellarini qidiradigan qilindi, savollar ID topilmay 400/403 bilan tushib qolishi butunlay yo'qotildi.
4. **Contabo VPS (169.58.58.229) ga Zero-Downtime Deployment**:
   - Database migratsiyalari (`0007_exam_question_questiongroup_answerkey_question_group_and_more.py`) VPS da qo'llanildi.
   - `import_cd_record_mock_1` VPS `education-backend` konteynerida bajarilib, barcha savollar va javoblar bazaga kiritildi.
   - `frontend` Next.js konteyneri qayta build qilinib yangilandi (`docker compose up -d --build frontend`).
   - Nginx va domen tekshirildi: `https://bestwayec.uz` (HTTP 200 OK) va `https://bestwayec.uz/api/v1/exams/active/` (HTTP 200 OK).

---

### 12-BLOK: 6 Ta Kritik Ishlab Chiqarish Buglarini Tuzatish & Kiosk Imtihon Izolyatsiyasi
1. **Exam Isolation & Kiosk Mode**:
   - `frontend/src/components/app/app-layout-shell.tsx` mijoz shell komponenti yaratildi. U joriy marshrutni tekshiradi: `/mock/attempt/` va `/tests/attempt/` yo'llarida `AppSidebar`, `AppTopbar` va `MobileNav` butunlay unmount qilinadi, imtihon to'liq ekranda (`w-screen h-screen overflow-hidden`) kiosk rejimida ochiladi.
   - Tasodifiy sahifani yopish yoki orqaga qaytishning oldini olish uchun `beforeunload` himoya hodisasi o'rnatildi.
   - `frontend/src/app/[locale]/(app)/layout.tsx` yangilanib, barcha sahifalar xavfsiz `AppLayoutShell` orqali o'raldi.
   - Desktop mijozida (`bw-tauri/src/App.tsx`) imtihon davomida `navigate` chaqirilganda tasodifiy marshrut almashinishi bloklandi va chiqishni tasdiqlash modali (`ExitConfirmModal`) majburiy qilindi.
2. **Finish Modal "0 / 0" Mantiqiy Xatosini Tuzatish**:
   - Web (`frontend/src/components/mock/submit-confirm-modal.tsx`) va Desktop (`bw-tauri/src/components/exam-ui/SubmitConfirmModal.tsx`) modallari yangilandi:
     * Agar savollar yuklanmagan bo'lsa (`total <= 0`), "Siz barcha topshiriqlarga to'liq javob berdingiz" degan xato xabar ko'rsatilishi butunlay to'xtatildi.
     * Qizil ogohlantirish banneri orqali savollar yo'qligi xabardor qilinadi va topshirish tugmasi o'chirib qo'yiladi (`disabled={isSubmitting || total <= 0}`).
     * FAQAT `total > 0 && answered >= total` bo'lgandagina muvaffaqiyat xabari chiqadi, boshqa holatlarda aniq javoblar statistikasi (`{answered} / {total}`) ko'rsatiladi.
   - Test topshirish komponentlari (`test-runner.tsx` va `test-runner-enhanced.tsx`) ham shu mantiq bo'yicha tuzatildi.
3. **Imtihon Sessiyasi Imzosi (Session Signature) Xatosi Hal Qilindi**:
   - `backend-django/apps/core/attempt_signature.py` da HMAC imzosi tekshiruvi barqarorlashtirildi:
     * Sana/vaqt mikrosekundlaridagi farqlar sababli sessiya buzilmasligi uchun sana formati normallashtirildi.
     * Agar sessiya imzosi tekshiruvdan o'tmasa, tizim so'rov egasining autentifikatsiya qilingan student ID si urinish egasiga mos kelishini tekshiradi (Student-owner verification fallback). Natijada haqli o'quvchilar sahifani yangilaganda (reload) 403 xatoga tushib qolishi bartaraf etildi.
   - `backend-django/apps/core/mock_attempts.py` dagi `detail()`, `advance()`, va `switch_section()` funksiyalariga `sessionSignature: attempt_signature.sign(attempt)` va `attemptId: attempt.id` qaytarilishi qo'shildi. Frontend endi har qanday sahifa yangilanishidan so'ng sessiya imzosini saqlab qoladi.
4. **Full Mock Bo'limlar Ketma-ketligi (State Machine) Qat'iylashtirildi**:
   - Full Mock imtihonlar rasmiy Multi-Level tartibiga qat'iy amal qilishi ta'minlandi:
     * 1-bosqich: Listening (35 ta savol)
     * 2-bosqich: Reading (35 ta savol)
     * 3-bosqich: Writing (2 ta vazifa)
     * 4-bosqich: Speaking (3 ta modul)
   - `switch_section()` da Full Mock rejimida o'quvchining hali topshirilmagan kelgusi bo'limlarga o'zboshimchalik bilan sakrab o'tishi (`SECTION_LOCKED`, 403) bloklandi.
   - `media_phase()` da `attempt.current_skill` ni o'zboshimchalik bilan `speaking` ga o'zgartirib yuboradigan kod qoldig'i olib tashlandi.
5. **Speaking Audio Yuklash va AI Baholash Barqarorligi**:
   - `backend-django/apps/core/mock_attempts.py:upload_speaking()` funksiyasida yuborilgan audio fayl hajmi kamida 10 KB (`>= 10240 bytes`) bo'lishi qat'iy belgilandi (`FILE_TOO_SMALL`), bo'sh yoki 0 baytli ovozlar qabul qilinmaydi.
   - Audio yozuvlar bevosita `/media/speaking_submissions/` papkasiga saqlanishi ta'minlandi (`folder='speaking_submissions'`).
   - `mock_media.py:resolve_key` va `content_media.py:storage_path` funksiyalari yo'llardagi boshlang'ich `/media/` prefikslarini tozalab, bazadagi saqlash katalogi bilan moslashtirildi.
   - `assessment_worker.py:transcribe()` funksiyasida agar audio fayl mavjud bo'lsa, Whisper / Gemini AI baholovchisiga bo'sh matn o'rniga tasdiqlangan javob sifatida uzatilishi kafolatlandi, "No response was submitted" xatoligi yo'qotildi.
   - Desktop mijozida (`SpeakingPane.tsx`) audio yozuv 10 KB dan kichik bo'lsa, qayta yozish talab qilinishi belgilandi.
6. **Avtomatlashtirilgan Testlar va 100% QA Pass Gate**:
   - Yangi unit test fayli yaratildi: `backend-django/tests/test_phase1_fixes.py` (barcha 4 ta test 100% muvaffaqiyatli).
   - Backend testlari: `pytest tests/test_attempt_signature.py tests/test_cd_exam_and_seeder.py tests/test_seed_record_mock_1.py tests/test_django_admin.py tests/test_phase1_fixes.py` (14 passed, 100%).
   - Desktop Tauri testlari: `vitest run --run` (42 ta test fayli, 344 ta test 100% passed).
   - Web frontend testlari: `vitest run --passWithNoTests` (59 ta test fayli, 378 ta test 100% passed).
   - Git commits va push: `bestway` (`735cd36`) va `bw-tauri` (`39119fd`) ostida Komiljon Roziyev muallifligida amalga oshirildi.

---

### 11-BLOK: Computer-Delivered (CD) Imtihon Arxitekturasi & Record Mock Test 1 To'liq Integratsiyasi
1. **100% Dinamik, PostgreSQL Ma'lumotlar Bazasi Asosidagi CD Imtihon Modellar**:
   - `backend-django/apps/core/models.py` ga yangi boshqariladigan modellar qo'shildi:
     * `Exam`: `code` (masalan, `MOCK-RECORD-01`), `title`, `exam_type` (`CEFR_MULTILEVEL`), `duration_minutes` (150 min), `is_cd_format=True`, `is_published=True`.
     * `Section`: `exam`, `section_type` (`listening`, `reading`, `writing`, `speaking`), `time_limit`, `order`, `instructions`.
     * `QuestionGroup` (alias `Passage`): `section`, `part_number`, `sort_order`, `audio_url`, `media_image`, `passage_html`, `instructions`.
     * `Question`: `group`, `order`, `question_type` (10 xil CD turi: `single_choice`, `in_text_blank`, `speaker_matching`, `map_labeling`, `matching_statements`, `matching_headings`, `true_false_ng`, `summary_completion`, `essay`, `speaking_prompt`), `prompt`, `points`, `word_limit`, `payload_json`.
     * `AnswerKey`: `question`, `valid_answers_list` (rasmiy to'g'ri javoblar ro'yxati), `case_sensitive=False`, `explanation`.
2. **Django Admin Panelida To'liq Boshqaruv (Stacked / Tabular Inlines)**:
   - `backend-django/apps/core/admin.py` orqali admin va ustozlar `/admin/` dan istalgan bo'lim, savol, audio fayl, xarita rasmi yoki to'g'ri javob kalitini to'liq ko'rish, tahrirlash, qo'shish yoki o'chirish imkoniyatiga ega bo'ldi.
   - `ExamAdmin` ichida `SectionInline`, `SectionAdmin` ichida `QuestionGroupInline`, `QuestionGroupAdmin` ichida `QuestionInline`, `QuestionAdmin` ichida `AnswerKeyInline` o'rnatildi.
3. **Record Mock Test 1 (Multi-Level) Avtomatlashtirilgan Seederi**:
   - `python manage.py seed_cd_record_mock_1` boshqaruv buyrug'i yaratildi:
     * Listening: 35 ta savol (1-8 qisqa javobli MCQ, 9-14 School Trip bo'shliq to'ldirish, 15-18 Speaker matching, 19-23 Community Centre xaritasi A-H, 24-29 radio suhbat MCQ, 30-35 The Role of the Camera bo'shliq to'ldirish).
     * Reading: 35 ta savol (1-6 Honey bo'shliq to'ldirish, 7-14 Picnic Spot A-J matching, 15-20 Canada sayyohlik joylari sarlavhalar matching, 21-29 A Strange Morning: 4 ta MCQ + 5 ta True/False/No Info, 30-35 Nomadic Way of Life: 4 ta summary to'ldirish + 2 ta MCQ).
     * Writing: 3 ta vazifa (1.1 Do'stga norasmiy xat, 1.2 Rasmiy ariza xati, Task 2 Ixtiyoriy talabalar mehnati mavzusidagi C1 insho).
     * Speaking: 4 ta modul (1.1 Shaxsiy intervyu 3 ta savol, 1.2 Tennis vs Yoga rasm solishtirish, 2 Unutilmas ta'lim tajribasi kartochkasi, 3 Ta'lim va sun'iy intellekt bo'yicha chuqur munozara).
     * Barcha 70 ta obyektiv savol uchun rasmiy javob kalitlari (`AnswerKey`) to'liq bazaga kiritildi.
   - Medialar `/media/exams/record_mock_1/` papkasiga saqlandi: `listening_part4_map.png`, `speaking_part12_sport.png`, `speaking_part2_education.png`, hamda 6 ta Listening bo'limining to'liq 16-bit PCM WAV audiolari.
4. **Dinamik CD Session API Endpointi**:
   - `GET /api/v1/exams/<exam_id>/cd-session/` (va `/exams/<exam_id>/cd-session/`) yaratildi:
     * Rasmiy Computer-Delivered (CD) IELTS va Multi-Level talablariga mos `UIPart[]` va `sections` JSON formatida to'liq dinamik tuzilmani qaytaradi.
     * React / Web frontend va Desktop Tauri mijozi bir xil API orqali testlarni yuklaydi.
5. **Avtomatlashtirilgan Testlar va 100% PASS**:
   - `tests/test_cd_exam_and_seeder.py` yaratilib, seederning idempotentligi, barcha 81 ta savol va javob kalitlari mavjudligi, API javobining to'liqligi 100% muvaffaqiyatli tekshirildi.

---

### 1-BLOK: Mustaqil Writing va Speaking Imtihonlari (Standalone W&S Exams)
1. **Multilevel Readiness Validatsiya Blokeri Olib Tashlandi**:
   - `backend-django/apps/core/multilevel.py` dagi `readiness()` funksiyasi yangilandi: agar imtihon profili `writing_speaking`, `partial_practice` yoki `single_skill` bo'lsa, to'liq 4-bo'lim (Listening, Reading, Writing, Speaking) va 2 ta rasm talablari tekshirilmaydi, imtihon darhol `supported=True, issues=[]` bilan topshirishga ruxsat etiladi.
2. **Imtihonni Boshlash va Navigatsiya Moslashuvchanligi**:
   - `backend-django/apps/core/mock_attempts.py` da `start()` funksiyasi W&S imtihonlarini 4-bo'lim blokerlarisiz to'g'ridan-to'g'ri boshlaydi.
   - `current_skill` avtomatik ravishda mavjud bo'lgan birinchi modulga (masalan, `writing`) yo'naltiriladi.
   - `advance()` funksiyasi qat'iy 4 ta modul ketma-ketligi o'rniga aynan imtihonda mavjud bo'lgan modullar bo'yicha dinamik navbat hosil qiladi.
3. **Qo'lyozma Rasmlarini Topshirish To'liqligi (Completeness Check)**:
   - `backend-django/apps/core/mock_submissions.py` dagi javoblarni tekshirish mantiqiga `hasImages` (talaba rasm yuklaganligi) qo'shildi, matn terilmagan bo'lsa ham rasm yuklangan bo'lsa javob to'liq deb hisoblanadi va topshirish bloklanmaydi.

### 2-BLOK: Qo'lyozma Rasm Yuklash va Vision OCR Integratsiyasi
1. **Multi-page Rasm Yuklagich va Kamera Integratsiyasi**:
   - `frontend/src/components/mock/writing-image-ocr.tsx` to'liq Obsidian/Emerald dizayn tizimiga o'tkazildi.
   - Kamera orqali jonli suratga olish (`Webcam` capture) va bir nechta sahifali fayllarni drag-and-drop yuklash imkoniyati yaratildi.
