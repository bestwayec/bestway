# CD-IELTS Exam UI Upgrade Roadmap (Phases 1–5)

Internal reference map of exact Django and React paths for the 5-phase CD-IELTS Exam UI upgrade.

## Phase 1: Highlight Engine, Theme Consistency & Exam Shell
- **Highlight Engine & Annotations:**
  - `frontend/src/lib/highlight-engine.ts` (word-boundary snapping via `Intl.Segmenter`, cross-node `TreeWalker` DOM wrapping/unwrapping, relative offset persistence)
  - `frontend/src/components/mock/cbt-annotated-text.tsx` (Listening/Reading passages, instructions, prompts, option labels, CD-IELTS selection popover)
  - `frontend/src/components/mock/gapped-content.tsx` (rich HTML completion/notes/tables highlight support)
  - `frontend/src/components/demo/cd-exam-view.tsx` (demo CD-IELTS split view highlight engine)
  - `frontend/src/components/simulator/CDLayout.tsx` (simulator highlight consistency)
  - `frontend/src/lib/exam-workspace.ts` (attempt workspace flags, range marks, notes sync)
- **Theme Tokens & Persistence:**
  - `frontend/src/app/globals.css` (unified `mark.cd-mark`, `mark.cbt-highlight*`, `.exam-theme-yellow-on-black`, `.exam-theme-black-on-cream`, `.exam-theme-standard`)
  - `frontend/src/lib/exam-settings.ts` (`ExamSettings`, `loadExamSettings`, `saveExamSettings`, cross-route sync)
  - `frontend/src/lib/theme-init.ts` & `frontend/src/components/theme-provider.tsx`
  - `frontend/src/components/mock/exam-toolbar.tsx`
- **Exam Shell & Navigator Sync:**
  - `frontend/src/components/mock/mock-runner.tsx` (`SaveStatusChip`, `MockRunner`, `GroupBlock`)
  - `frontend/src/components/mock/cbt-section-stepper.tsx` (`onFocusCapture` + `IntersectionObserver` active question sync)
  - `frontend/messages/en.json` & `frontend/messages/uz.json` (`mock.runnerUx.save*`, `mock.textTools.*`)

## Phase 2: Listening & Reading Question Renderers + Audio/Split Polish
- `frontend/src/components/mock/objective-question-input.tsx`
- `frontend/src/components/mock/gapped-content.tsx`
- `frontend/src/components/mock/reading-split-divider.tsx`
- `frontend/src/components/mock/listening-engine.tsx`
- `frontend/src/lib/listening-audio.ts`
- `frontend/src/lib/listening-schedule.ts`
- `frontend/src/lib/objective-question.ts`
- `frontend/src/lib/exam-content-units.ts`
- `backend-django/apps/core/ielts_listening.py`
- `backend-django/apps/core/mock_attempt_audio.py`

## Phase 3: Writing & Speaking CD-IELTS Experience
- `frontend/src/components/mock/mock-runner.tsx` (`EssayQuestionEditor`, `GuidedMultilevelGroups`)
- `frontend/src/components/mock/exam-response-progress.tsx` (`WritingResponseGuide`)
- `frontend/src/components/mock/speaking-recorder.tsx`
- `frontend/src/components/mock/speaking-visuals.tsx`
- `frontend/src/components/mock/multilevel-media.tsx`
- `frontend/src/lib/writing-rules.ts`
- `frontend/src/lib/speaking-sequence.ts`
- `backend-django/apps/core/mock_speaking_duration.py`
- `backend-django/apps/core/mock_speaking_policy.py`

## Phase 4: Timer, Autosave Resilience, Session Gate & Submission Flow
- `frontend/src/lib/answer-queue.ts`
- `frontend/src/lib/mock-timing.ts`
- `frontend/src/lib/section-timeout.ts`
- `frontend/src/lib/submit-review.ts`
- `frontend/src/components/mock/submit-confirm-modal.tsx`
- `frontend/src/components/mock/advance-confirm-modal.tsx`
- `frontend/src/components/mock/exam-session-gate.tsx`
- `frontend/src/components/mock/exam-locker.tsx`
- `backend-django/apps/core/exam_timing.py`
- `backend-django/apps/core/exam_session.py`
- `backend-django/apps/core/mock_attempts.py`
- `backend-django/apps/core/mock_attempt_views.py`
- `backend-django/apps/core/mock_submissions.py`

## Phase 5: Results Breakdown, Evidence Review & Scoring Parity
- `frontend/src/components/mock/mock-result-view.tsx`
- `frontend/src/components/mock/ielts-result-breakdown.tsx`
- `frontend/src/components/mock/result-review-table.tsx`
- `frontend/src/components/mock/review-explain.tsx`
- `frontend/src/components/mock/attempt-score-summary.tsx`
- `frontend/src/components/mock/assessment-panel.tsx`
- `backend-django/apps/core/mock_scoring.py`
- `backend-django/apps/core/mock_grading.py`
- `backend-django/apps/core/cd_exam_views.py`
- `backend-django/apps/core/exam_report.py`
