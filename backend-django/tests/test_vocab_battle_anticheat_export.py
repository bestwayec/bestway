"""Tests for Live Vocab Battle anti-cheat violation telemetry and Excel (.xlsx) export."""
from datetime import timedelta
from io import BytesIO
from types import SimpleNamespace
from unittest.mock import patch

import openpyxl
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from apps.core import vocab_battle
from apps.core.models import (
    BattleStatus,
    BattleViolationType,
    VocabBattleSession,
    VocabBattleViolation,
    VocabularySet,
)

HOST = SimpleNamespace(id="teacher-host-1", role="teacher", name="Mr. Komiljon", is_authenticated=True)
OTHER_TEACHER = SimpleNamespace(id="teacher-other-2", role="teacher", name="Other Teacher", is_authenticated=True)
ADMIN = SimpleNamespace(id="admin-1", role="admin", name="Platform Admin", is_authenticated=True)
STUDENT_A = SimpleNamespace(id="student-a", role="student", name="Ali Karimov", is_authenticated=True)
STUDENT_B = SimpleNamespace(id="student-b", role="student", name="Madina Rustamova", is_authenticated=True)
OUTSIDER = SimpleNamespace(id="student-outsider", role="student", name="Outsider", is_authenticated=True)


class VocabBattleAntiCheatAndExportTests(TestCase):
    def setUp(self):
        self.vocab_set = VocabularySet.objects.create(
            title="Unit 4: Academic Verbs",
            level="B2",
            created_by_id=HOST.id,
        )
        self.questions = [
            {
                "questionId": "q_1",
                "english": "abundant",
                "prompt": "'abundant' so'zining to'g'ri tarjimasi qaysi?",
                "options": ["mo'l-ko'l", "kam", "eski", "yangi"],
                "correctIndex": 0,
                "timeLimit": 15,
            },
            {
                "questionId": "q_2",
                "english": "resilient",
                "prompt": "'resilient' so'zining to'g'ri tarjimasi qaysi?",
                "options": ["zaif", "bardoshli", "tez", "sekin"],
                "correctIndex": 1,
                "timeLimit": 15,
            },
            {
                "questionId": "q_3",
                "english": "mitigate",
                "prompt": "'mitigate' so'zining to'g'ri tarjimasi qaysi?",
                "options": ["kuchaytirmoq", "buzmoq", "yumshatmoq", "yashirmoq"],
                "correctIndex": 2,
                "timeLimit": 15,
            },
        ]
        self.session = VocabBattleSession.objects.create(
            pin="654321",
            set=self.vocab_set,
            host_id=HOST.id,
            status=BattleStatus.QUESTION,
            current_question_index=1,
            questions=self.questions,
            participants={
                STUDENT_A.id: {
                    "id": STUDENT_A.id,
                    "name": STUDENT_A.name,
                    "score": 440,
                    "streak": 2,
                    "answers": {
                        "q_1": {"selectedIndex": 0, "isCorrect": True, "pointsGained": 220},
                        "q_2": {"selectedIndex": 1, "isCorrect": True, "pointsGained": 220},
                        "q_3": {"selectedIndex": 0, "isCorrect": False, "pointsGained": 0},
                    },
                },
                STUDENT_B.id: {
                    "id": STUDENT_B.id,
                    "name": STUDENT_B.name,
                    "score": 210,
                    "streak": 1,
                    "answers": {
                        "q_1": {"selectedIndex": 0, "isCorrect": True, "pointsGained": 210},
                        "q_2": {"selectedIndex": 0, "isCorrect": False, "pointsGained": 0},
                    },
                },
            },
        )
        self.client = APIClient()

    def _client_for(self, user):
        client = APIClient()
        client.force_authenticate(user=user)
        return client

    def _patch_session_host(self):
        """Attach an in-memory host User so select_related('set', 'host') does not require a legacy User row."""
        orig_find = vocab_battle._find_battle_session

        def _fake_find(pin_or_id, *, select_related=()):
            clean_rel = tuple(r for r in select_related if r != "host")
            obj = orig_find(pin_or_id, select_related=clean_rel)
            if obj is not None:
                obj.host = vocab_battle.User(id=HOST.id, name=HOST.name)
            return obj

        return patch.object(vocab_battle, "_find_battle_session", side_effect=_fake_find)

    def test_violation_recording_dedupe_validation_and_participant_guard(self):
        student_client = self._client_for(STUDENT_A)

        # Record fullscreen_exit
        res = student_client.post(
            f"/v1/vocabulary/battle/{self.session.pin}/violation",
            {"event_type": "fullscreen_exit", "question_index": 1, "detail": "Esc pressed"},
            format="json",
        )
        self.assertEqual(res.status_code, 201)
        data = res.data["data"]
        self.assertTrue(data["recorded"])
        self.assertFalse(data["deduped"])
        self.assertEqual(data["eventType"], "fullscreen_exit")
        self.assertEqual(data["questionIndex"], 1)
        self.assertEqual(data["violationCount"], 1)

        # Immediate duplicate within dedupe window is ignored gracefully
        dup = student_client.post(
            f"/v1/vocabulary/battle/{self.session.pin}/violation",
            {"event_type": "fullscreen_exit", "question_index": 1},
            format="json",
        )
        self.assertEqual(dup.status_code, 200)
        self.assertFalse(dup.data["data"]["recorded"])
        self.assertTrue(dup.data["data"]["deduped"])
        self.assertEqual(dup.data["data"]["violationCount"], 1)

        # Different event_type is recorded right away (also works via session ID)
        res2 = student_client.post(
            f"/v1/vocabulary/battle/{self.session.id}/violation",
            {"event_type": "tab_switch", "question_index": 1},
            format="json",
        )
        self.assertEqual(res2.status_code, 201)
        self.assertEqual(res2.data["data"]["violationCount"], 2)

        # Invalid event_type returns 400
        bad = student_client.post(
            f"/v1/vocabulary/battle/{self.session.pin}/violation",
            {"event_type": "invalid_event"},
            format="json",
        )
        self.assertEqual(bad.status_code, 400)

        # Non-participant gets 403
        outsider_res = self._client_for(OUTSIDER).post(
            f"/v1/vocabulary/battle/{self.session.pin}/violation",
            {"event_type": "copy_attempt"},
            format="json",
        )
        self.assertEqual(outsider_res.status_code, 403)

        # After battle finishes, violations are not recorded
        self.session.status = BattleStatus.FINISHED
        self.session.save(update_fields=["status"])
        after_finish = student_client.post(
            f"/v1/vocabulary/battle/{self.session.pin}/violation",
            {"event_type": "copy_attempt"},
            format="json",
        )
        self.assertEqual(after_finish.status_code, 200)
        self.assertFalse(after_finish.data["data"]["recorded"])
        self.assertEqual(after_finish.data["data"]["reason"], "battle_finished")
        self.assertEqual(VocabBattleViolation.objects.filter(session=self.session).count(), 2)

    def test_host_state_receives_live_alerts_while_student_state_hides_peer_alerts(self):
        VocabBattleViolation.objects.create(
            session=self.session,
            student_id=STUDENT_A.id,
            student_name=STUDENT_A.name,
            event_type=BattleViolationType.FULLSCREEN_EXIT,
            question_index=1,
            detail="Esc",
        )
        VocabBattleViolation.objects.create(
            session=self.session,
            student_id=STUDENT_B.id,
            student_name=STUDENT_B.name,
            event_type=BattleViolationType.COPY_ATTEMPT,
            question_index=1,
            detail="Ctrl+C",
        )

        with self._patch_session_host():
            host_res = self._client_for(HOST).get(f"/v1/vocabulary/battle/{self.session.pin}/state")
            self.assertEqual(host_res.status_code, 200)
            host_data = host_res.data["data"]
            self.assertTrue(host_data["isHost"])
            self.assertEqual(host_data["totalViolations"], 2)
            self.assertEqual(len(host_data["violationAlerts"]), 2)
            alert_pairs = {(a["studentName"], a["eventType"]) for a in host_data["violationAlerts"]}
            self.assertEqual(
                alert_pairs,
                {(STUDENT_A.name, "fullscreen_exit"), (STUDENT_B.name, "copy_attempt")},
            )
            for alert in host_data["violationAlerts"]:
                self.assertIn("timestamp", alert)
                self.assertTrue(alert["timestamp"])

            # Enriched leaderboard & participantResults carry accuracy and violationCount
            by_id = {r["id"]: r for r in host_data["participantResults"]}
            self.assertEqual(by_id[STUDENT_A.id]["scoreDisplay"], "2 / 3")
            self.assertEqual(by_id[STUDENT_A.id]["accuracy"], 66.7)
            self.assertEqual(by_id[STUDENT_A.id]["violationCount"], 1)
            self.assertEqual(by_id[STUDENT_A.id]["missedWords"], ["mitigate"])
            self.assertEqual(by_id[STUDENT_B.id]["scoreDisplay"], "1 / 3")
            self.assertEqual(by_id[STUDENT_B.id]["violationCount"], 1)
            self.assertEqual(by_id[STUDENT_B.id]["missedWords"], ["resilient", "mitigate"])

            # Student does not see other students' violation alerts
            student_res = self._client_for(STUDENT_A).get(f"/v1/vocabulary/battle/{self.session.pin}/state")
            self.assertEqual(student_res.status_code, 200)
            st_data = student_res.data["data"]
            self.assertFalse(st_data["isHost"])
            self.assertEqual(st_data["violationAlerts"], [])
            self.assertEqual(st_data["participantResults"], [])
            self.assertEqual(st_data["myState"]["violationCount"], 1)

    def test_export_xlsx_rbac_and_workbook_contents(self):
        # Record 2 violations for Student A (distinct timestamps outside dedupe window)
        v1 = VocabBattleViolation.objects.create(
            session=self.session,
            student_id=STUDENT_A.id,
            student_name=STUDENT_A.name,
            event_type=BattleViolationType.FULLSCREEN_EXIT,
            question_index=0,
        )
        VocabBattleViolation.objects.filter(pk=v1.pk).update(
            created_at=timezone.now() - timedelta(seconds=10)
        )
        VocabBattleViolation.objects.create(
            session=self.session,
            student_id=STUDENT_A.id,
            student_name=STUDENT_A.name,
            event_type=BattleViolationType.TAB_SWITCH,
            question_index=1,
        )

        url = f"/v1/vocabulary/battle/{self.session.pin}/export-xlsx"

        with self._patch_session_host():
            # Unauthenticated -> 401
            self.assertEqual(self.client.get(url).status_code, 401)
            # Student -> 403
            self.assertEqual(self._client_for(STUDENT_A).get(url).status_code, 403)
            # Non-host teacher -> 403
            self.assertEqual(self._client_for(OTHER_TEACHER).get(url).status_code, 403)
            # Admin -> 200 (also verify lookup by session ID)
            admin_res = self._client_for(ADMIN).get(f"/v1/vocabulary/battle/{self.session.id}/export-xlsx")
            self.assertEqual(admin_res.status_code, 200)

            # Host teacher -> 200 with valid .xlsx workbook
            host_res = self._client_for(HOST).get(url)
            self.assertEqual(host_res.status_code, 200)
            self.assertEqual(
                host_res["Content-Type"],
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            )
            self.assertEqual(
                host_res["Content-Disposition"],
                f'attachment; filename="vocab-battle-{self.session.pin}-results.xlsx"',
            )

            wb = openpyxl.load_workbook(BytesIO(host_res.content))
            self.assertEqual(wb.sheetnames, ["Results", "Summary"])

            # Verify Sheet 1 — Results
            ws = wb["Results"]
            headers = [ws.cell(row=4, column=c).value for c in range(1, 11)]
            self.assertEqual(
                headers,
                [
                    "#",
                    "Student Name",
                    "Correct",
                    "Total Words",
                    "Score (Correct / Total)",
                    "Accuracy (%)",
                    "Points",
                    "Violations",
                    "Violation Details",
                    "Missed Words",
                ],
            )
            row1 = [ws.cell(row=5, column=c).value for c in range(1, 11)]
            self.assertEqual(row1[0], 1)
            self.assertEqual(row1[1], STUDENT_A.name)
            self.assertEqual(row1[2], 2)
            self.assertEqual(row1[3], 3)
            self.assertEqual(row1[4], "2 / 3")
            self.assertEqual(row1[5], 66.7)
            self.assertEqual(row1[6], 440)
            self.assertEqual(row1[7], 2)
            self.assertIn("Fullscreen Exit (1)", row1[8])
            self.assertIn("Tab Switch (1)", row1[8])
            self.assertEqual(row1[9], "mitigate")

            row2 = [ws.cell(row=6, column=c).value for c in range(1, 11)]
            self.assertEqual(row2[0], 2)
            self.assertEqual(row2[1], STUDENT_B.name)
            self.assertEqual(row2[4], "1 / 3")
            self.assertEqual(row2[5], 33.3)
            self.assertEqual(row2[7], 0)
            self.assertEqual(row2[8], "-")
            self.assertEqual(row2[9], "resilient, mitigate")

            # Verify Sheet 2 — Summary
            ws_sum = wb["Summary"]
            summary_kv = {
                ws_sum.cell(row=r, column=1).value: ws_sum.cell(row=r, column=2).value
                for r in range(3, 13)
            }
            self.assertEqual(summary_kv["Battle PIN"], self.session.pin)
            self.assertEqual(summary_kv["Vocabulary Set"], self.vocab_set.title)
            self.assertEqual(summary_kv["Total Players"], 2)
            self.assertEqual(summary_kv["Total Words"], 3)
            self.assertEqual(summary_kv["Average Accuracy (%)"], 50.0)
            self.assertEqual(summary_kv["Total Anti-Cheat Violations"], 2)

            # Most-Missed Words table starts at header row 16 -> data at row 17+
            self.assertEqual(ws_sum.cell(row=17, column=2).value, "mitigate")
            self.assertEqual(ws_sum.cell(row=17, column=4).value, 2)
            self.assertEqual(ws_sum.cell(row=17, column=5).value, 100.0)
            self.assertEqual(ws_sum.cell(row=18, column=2).value, "resilient")
            self.assertEqual(ws_sum.cell(row=18, column=4).value, 1)
            self.assertEqual(ws_sum.cell(row=18, column=5).value, 50.0)
