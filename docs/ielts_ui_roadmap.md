# CD-IELTS Exam UI Upgrade Roadmap (Phases 1–5)

Internal reference map of exact Django and React paths for the 5-phase CD-IELTS Exam UI upgrade. Phase boundaries are strictly locked.

## Phase 1: Highlight Engine, Theme Consistency & Exam Shell (Completed)
- **Highlight Engine & Annotations:**
  - `frontend/src/lib/highlight-engine.ts` (`Intl.Segmenter` word-boundary snapping, `TreeWalker` DOM wrapping/unwrapping, offset storage)
  - `frontend/src/components/mock/cbt-annotated-text.tsx`
  - `frontend/src/components/demo/cd-exam-view.tsx`
  - `frontend/src/components/simulator/CDLayout.tsx`
- **Theme Tokens & Persistence:**
  - `frontend/src/app/globals.css`, `frontend/src/lib/exam-settings.ts`, `frontend/src/components/theme-provider.tsx`
- **Exam Shell & Navigator Sync:**
  - `frontend/src/components/mock/mock-runner.tsx` (`SaveStatusChip`)
  - `frontend/src/components/mock/cbt-section-stepper.tsx` (`onFocusCapture` + `IntersectionObserver`)

## Phase 2: React-Safe Gapped Highlights, CD-IELTS Listening Audio State Machine & Compact Practice Bar (NOW)
- **React-Safe Gapped Highlighting:**
  - `frontend/src/components/mock/gapped-content.tsx` (declarative React highlight slicing / isolated static leaf rendering so typing in adjacent `[data-inline-slot="true"]` inputs never triggers `removeChild` / reconciliation errors)
  - `frontend/src/components/mock/gapped-content.spec.ts` (regression test for highlight + typing + re-render)
- **CD-IELTS Listening Sequencing & Timer Lock:**
  - `frontend/src/lib/listening-exam-machine.ts` (unified state machine: `IDLE -> PART_1 -> PART_2 -> PART_3 -> PART_4 -> FINAL_REVIEW -> READY_TO_SUBMIT`, timer lock in `IDLE`, sequential part auto-advance, reload recovery, volume-only exam controls)
  - `frontend/src/lib/listening-exam-machine.spec.ts`
  - `frontend/src/components/mock/listening-engine.tsx`
  - `frontend/src/components/mock/mock-runner.tsx`
  - `frontend/src/components/mock/cbt-section-stepper.tsx` (sync active part when Listening state machine auto-advances)
- **Practice Mode Compact Audio Bar & Non-Overlapping Audioscript:**
  - `frontend/src/components/mock/practice-tools.tsx`
  - `frontend/src/components/mock/listening-engine.tsx`
  - `frontend/src/components/mock/mock-runner.tsx`

## Phase 3: Listening & Visual Polymorphic QuestionGroup Renderers (LATER)
- `frontend/src/components/mock/objective-question-input.tsx` (`form_table_completion`, `note_summary_completion`, `map_diagram_label`)
- `frontend/src/components/mock/group-image.tsx`
- `frontend/src/lib/objective-question.ts`
- `backend-django/apps/core/mock_import_validate.py`
- `backend-django/apps/core/mock_authoring.py`
- `backend-django/apps/core/mock_parse.py`

## Phase 4: Reading Split-Pane & Question Renderers (LATER)
- `frontend/src/components/mock/reading-split-divider.tsx`
- `frontend/src/components/mock/objective-question-input.tsx` (`matching_shared_options`, `matching_headings`, `mcq_single`, `mcq_multi`, `tfng`, `ynng`)
- `frontend/src/components/mock/mock-runner.tsx` (Reading split-pane layout)
- `frontend/src/lib/exam-content-units.ts`

## Phase 5: IELTS Band vs Multilevel CEFR Scoring, Result Theme Persistence & Final Checks (LATER)
- `frontend/src/components/mock/mock-result-view.tsx`
- `frontend/src/components/mock/ielts-result-breakdown.tsx`
- `frontend/src/components/mock/result-review-table.tsx`
- `frontend/src/components/mock/review-explain.tsx`
- `frontend/src/components/mock/cefr-result-infographic.tsx`
- `backend-django/apps/core/mock_scoring.py`
- `backend-django/apps/core/mock_grading.py`
- `backend-django/apps/core/cd_exam_views.py`
