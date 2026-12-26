import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Files moved onto next-intl must not regain hard-coded Uzbek UI text (English users saw it mid-exam).
 * Comments are stripped first: code comments in Uzbek are fine. Extend FILES as more screens are migrated.
 */
const FILES = [
  "src/components/teacher/TeacherWorkspaceView.tsx",
  "src/components/teacher/TeacherCohortList.tsx",
  "src/components/teacher/CohortProgressTable.tsx",
  "src/components/teacher/CreateAssignmentModal.tsx",
  "src/components/mock/mock-runner.tsx",
  "src/components/mock/section-transition-modal.tsx",
  "src/components/dashboard/student-dashboard.tsx",
  "src/components/dashboard/today-card.tsx",
  "src/components/mock/exam-launcher-modal.tsx",
  "src/components/mock/mic-check-modal.tsx",
  "src/components/mock/live-exam-pin-card.tsx",
  "src/components/mock/mock-result-view.tsx",
  "src/components/vocabulary/VocabularyQuizRunner.tsx",
  "src/components/vocabulary/VocabularyCatalogView.tsx",
  "src/components/vocabulary/VocabStudyEngine.tsx",
  "src/components/vocabulary/runner/VocabRunnerGame.tsx",
  "src/components/teacher/VocabularyGroupReport.tsx",
  "src/app/[locale]/(app)/vocabulary/[id]/page.tsx",
  "src/app/[locale]/(app)/vocabulary/srs/page.tsx",
  "src/components/mock/submit-confirm-modal.tsx",
  "src/components/mock/exam-resume-modal.tsx",
  "src/components/mock/mock-exams-view.tsx",
  "src/components/mock/device-check.tsx",
  "src/components/profile/results-progress-card.tsx",
  "src/components/profile/profile-view.tsx",
  "src/components/mock/attempt-score-summary.tsx",
  "src/components/mock/exam-notes-panel.tsx",
  "src/components/mock/cbt-annotated-text.tsx",
  "src/components/mock/exam-toolbar.tsx",
  "src/components/mock/listening-engine.tsx",
  "src/components/mock/exam-locker.tsx",
  "src/components/mock/exam-log-panel.tsx",
  "src/components/mock/multilevel-student-ui.tsx",
  "src/components/mock/multilevel-media.tsx",
  "src/components/mock/assessment-panel.tsx",
  "src/components/simulator/CDLayout.tsx",
  "src/components/dashboard/StudentAssignmentsWidget.tsx",
  "src/components/mock/certificate-modal.tsx",
  "src/components/dashboard/WeakPointsTargetDrillModal.tsx",
  "src/components/dashboard/targeted-practice-dialog.tsx",
  "src/components/placement/ExpressPlacementTest.tsx",
  "src/app/[locale]/(marketing)/page.tsx",
  "src/components/teacher/live-exam-room-panel.tsx",
  "src/components/teacher/group-live-monitoring.tsx",
  "src/components/mock/reading-split-divider.tsx",
  "src/components/mock/exam-session-gate.tsx",
  "src/components/vocabulary/VocabBattleHost.tsx",
  "src/components/vocabulary/VocabBattlePlayer.tsx",
  "src/components/teacher/VocabularyBuilder.tsx",
  "src/components/demo/demo-runner.tsx",
  "src/app/[locale]/(marketing)/demo/[id]/page.tsx",
  "src/components/mock/speaking-recorder.tsx",
  "src/components/mock/cbt-section-stepper.tsx",
  "src/components/mock/runner-tools.tsx",
  "src/components/mock/vocab-lookup.tsx",
  "src/components/mock/result-review-table.tsx",
  "src/components/exam-track/exam-track-switch.tsx",
  "src/components/mock/review-explain.tsx",
  "src/components/mock/type-accuracy-card.tsx",
  "src/components/mock/exam-builder/review-evidence-fields.tsx",
  "src/components/mock/practice-tools.tsx",
  "src/components/mock/section-start-dialog.tsx",
  "src/components/marketing/desktop-download.tsx",
  "src/components/marketing/site-footer.tsx",
  "src/components/marketing/site-header.tsx",
  "src/components/marketing/home/hero.tsx",
  "src/components/marketing/home/courses.tsx",
  "src/components/marketing/home/mock-exams.tsx",
  "src/components/marketing/home/platform.tsx",
  "src/components/marketing/home/audiences.tsx",
  "src/components/marketing/home/teachers.tsx",
  "src/components/marketing/home/test-cta.tsx",
  "src/components/marketing/home/faq.tsx",
  "src/components/marketing/home/contact-map.tsx",
  "src/components/demo/cd-exam-view.tsx",
  "src/components/mock/speaking-visuals.tsx",
  "src/components/mock/runner-shortcuts.tsx",
  "src/components/mock/writing-image-ocr.tsx",
  "src/components/dashboard/InstantAiCheckerModal.tsx",
  "src/components/groups/group-detail-view.tsx",
  "src/components/groups/groups-view.tsx",
  "src/components/groups/group-form-dialog.tsx",
  "src/components/groups/student-transfer-dialog.tsx",
  "src/components/app/messages-badge-button.tsx",
  "src/components/chat/MessengerView.tsx",
  "src/components/chat/MessageBubble.tsx",
  "src/components/chat/VoiceRecorderBar.tsx",
  "src/components/chat/NewDmDialog.tsx",
  "src/components/chat/ShareCardDialog.tsx",
  "src/app/[locale]/(app)/messages/page.tsx",
  "src/components/app/command-palette.tsx",
  "src/components/app/app-topbar.tsx",
  "src/components/exam-builder/SmartBulkImportModal.tsx",
  "src/components/staff/staff-view.tsx",
  "src/components/users/user-form-dialog.tsx",
  "src/components/mock/sat-bluebook-runner.tsx",
  "src/components/mock/desmos-calculator-drawer.tsx",
  "src/components/general-english/SentenceGapChecker.tsx",
  "src/components/general-english/GeneralEnglishExamRunner.tsx",
  "src/components/general-english/GeneralEnglishExamPageView.tsx",
  "src/components/general-english/EntryExamRunner.tsx",
  "src/components/general-english/ExamQuestionNavigator.tsx",
  "src/components/general-english/ExamResultsReview.tsx",
  "src/components/general-english/GeneralEnglishImportModal.tsx",
  "src/components/teacher/EntryExamResultsView.tsx",
  "src/components/mock/writing-feedback-report.tsx",
];

/** Microphone and recording screens: every message the student reads comes from the catalogue (no literal in either language). */
const MEDIA_FILES = [
  "src/components/mock/mic-check-modal.tsx",
  "src/components/mock/device-check.tsx",
  "src/components/mock/speaking-recorder.tsx",
  "src/components/mock/multilevel-media.tsx",
  // Handwriting upload (OCR) and the AI writing checker: toasts come from the catalogue too.
  "src/components/mock/writing-image-ocr.tsx",
  "src/components/dashboard/InstantAiCheckerModal.tsx",
  "src/components/chat/VoiceRecorderBar.tsx",
];
// A quoted literal with words in it; a template that only interpolates translated text is fine.
const LITERAL_MESSAGE = /\b(setError|toast\.(?:error|success|info|warning))\(\s*["'`][^"'`$]*[A-Za-z]{3}/;
const UZBEK_UI = /\b(Rasmiy|Palitras\w*|Ishlangan|Belgilangan|Javobsiz|Tozalash|Oldingi qism|Keyingi qism|Guruhga|Kodni|Bajarish|Chop [Ee]tish|Yuklab [Oo]lish|Diagnostik|Sun.iy intellekt|Keyingisi|Oldingisi|Kabinet\w*|Darslar katalog\w*|Bekor qilish|Aniqlik|Tasdiqla\w*|Ustoz\w*|Eshitib|To'xtatish|Qoralama|saqlanmoqda|saqlandi|Ulanish|Yopish|hisoboti|Chop etish|tekshirilmoqda|tkazib|kiriting|urinish|savol|o&apos;tish|o'tish|jarayonda|davom ettir\w*|natijangiz|Belgila\w*|Belgini|daqiqa\w*|soniya\w*|yakunlandi|Keyingi|boshlash\w*|saqlandi|bo&apos;lim\w*|bo'lim\w*|bo‘lim\w*|Lug'at\w*|Lug&apos;at\w*|so'z\w*|so&apos;z\w*|to'plam\w*|to&apos;plam\w*|Mashq\w*|Xato\w*|xato\w*|Yangilash|Tanla\w*|yuklanmoqda|javob\w*|Hammasi|zlashtir\w*|marta|Holati|topshir\w*|Imtihon\w*|imtihon\w*|qaytish|huquqlar|Sizda|Ruxsat\w*|Platforma\w*|O&apos;rnatgich\w*|O'rnatgich\w*|Ilovasi|Qo&apos;shish|Qo'shish|Qo'lyozma\w*|Qo&apos;lyozma\w*|Kattalashtir\w*|Almashtir\w*|O'chirish|Fayldan|Daftar\w*|Nusxa\w*|Baho\w*|Rasmiy|Tezkor)\b/;

const stripComments = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

describe("no hard-coded Uzbek UI text in migrated files", () => {
  for (const file of FILES) {
    it(file, () => {
      const code = stripComments(fs.readFileSync(path.resolve(__dirname, "../..", file), "utf8"));
      const hits = code.split("\n").map((line, i) => [i + 1, line] as const).filter(([, line]) => UZBEK_UI.test(line));
      expect(hits.map(([n, line]) => `${n}: ${line.trim()}`)).toEqual([]);
    });
  }
});

describe("no literal messages on the microphone and recording screens", () => {
  for (const file of MEDIA_FILES) {
    it(file, () => {
      const code = stripComments(fs.readFileSync(path.resolve(__dirname, "../..", file), "utf8"));
      const hits = code.split("\n").map((line, i) => [i + 1, line] as const).filter(([, line]) => LITERAL_MESSAGE.test(line));
      expect(hits.map(([n, line]) => `${n}: ${line.trim().slice(0, 120)}`)).toEqual([]);
    });
  }
});
