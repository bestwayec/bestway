"""Vocab Battle Engine - Live Classroom Kahoot-style Quiz Competition."""
from collections import Counter, defaultdict
from datetime import datetime, timedelta
from io import BytesIO
import logging
import random
from typing import Any
from uuid import uuid4

import openpyxl
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from django.db import transaction
from django.db.models import F, Q
from django.utils import timezone
from apps.core.models import (
    BattleStatus,
    BattleViolationType,
    VocabBattleSession,
    VocabBattleViolation,
    VocabularySet,
    VocabularyWord,
)
from apps.legacy_schema.models import PointsLog, StudentProfile, User
from common.api.exceptions import ContractAPIException

logger = logging.getLogger(__name__)

ALLOWED_VIOLATION_TYPES = frozenset(choice.value for choice in BattleViolationType)
VIOLATION_DEDUPE_WINDOW_SEC = 2.5
MAX_VIOLATIONS_PER_STUDENT = 60
MAX_HOST_VIOLATION_ALERTS = 50
VIOLATION_LABELS = {
    BattleViolationType.FULLSCREEN_EXIT.value: "Fullscreen Exit",
    BattleViolationType.TAB_SWITCH.value: "Tab Switch",
    BattleViolationType.WINDOW_BLUR.value: "Window Blur",
    BattleViolationType.COPY_ATTEMPT.value: "Copy Attempt",
    BattleViolationType.CONTEXT_MENU.value: "Context Menu",
    BattleViolationType.DEVTOOLS_SHORTCUT.value: "DevTools Shortcut",
}


def _find_battle_session(pin_or_id: str, *, select_related: tuple[str, ...] = ()) -> VocabBattleSession | None:
    """Resolve a VocabBattleSession by either 6-digit PIN or primary key ID."""
    key = (pin_or_id or "").strip()
    if not key:
        return None
    qs = VocabBattleSession.objects
    if select_related:
        qs = qs.select_related(*select_related)
    return qs.filter(Q(pin=key) | Q(id=key)).first()


def _load_session_violations(session_id: str) -> list[VocabBattleViolation]:
    return list(
        VocabBattleViolation.objects.filter(session_id=session_id).order_by("-created_at")
    )


def summarize_battle_results(
    session: VocabBattleSession,
    violations: list[VocabBattleViolation] | None = None,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[VocabBattleViolation]]:
    """Compute ranked participant results and room-wide most-missed words for a battle."""
    violation_rows = _load_session_violations(session.id) if violations is None else violations
    questions = list(session.questions or [])
    total_words = len(questions)
    participants_map = dict(session.participants or {})

    v_counts: Counter[str] = Counter()
    v_by_type: dict[str, Counter[str]] = defaultdict(Counter)
    for row in violation_rows:
        pid = str(row.student_id)
        v_counts[pid] += 1
        v_by_type[pid][row.event_type] += 1

    enriched: list[dict[str, Any]] = []
    for pid, raw in participants_map.items():
        if not isinstance(raw, dict):
            continue
        answers = raw.get("answers") or {}
        if not isinstance(answers, dict):
            answers = {}
        correct_count = 0
        missed_words: list[str] = []
        for q in questions:
            q_id = q.get("questionId")
            ans = answers.get(q_id) if q_id else None
            if isinstance(ans, dict) and ans.get("isCorrect"):
                correct_count += 1
            else:
                eng = (q.get("english") or "").strip()
                if eng:
                    missed_words.append(eng)

        accuracy = round((correct_count / total_words) * 100.0, 1) if total_words > 0 else 0.0
        v_count = v_counts.get(str(pid), 0)
        type_counts = v_by_type.get(str(pid)) or {}
        v_details = ", ".join(
            f"{VIOLATION_LABELS.get(ev, ev)} ({cnt})"
            for ev, cnt in sorted(type_counts.items())
        )
        enriched.append({
            "id": str(raw.get("id") or pid),
            "name": raw.get("name", "O'quvchi") or "O'quvchi",
            "score": int(raw.get("score") or 0),
            "streak": int(raw.get("streak") or 0),
            "answers": answers,
            "joinedAt": raw.get("joinedAt"),
            "correctCount": correct_count,
            "totalWords": total_words,
            "scoreDisplay": f"{correct_count} / {total_words}",
            "accuracy": accuracy,
            "violationCount": v_count,
            "violationDetails": v_details,
            "missedWords": missed_words,
        })

    enriched.sort(
        key=lambda p: (p["score"], p["streak"], p["correctCount"], -p["violationCount"]),
        reverse=True,
    )
    for idx, item in enumerate(enriched, start=1):
        item["rank"] = idx

    # Room-wide most-missed words
    total_players = len(enriched)
    missed_summary: list[dict[str, Any]] = []
    for q in questions:
        q_id = q.get("questionId")
        eng = (q.get("english") or "").strip()
        if not eng:
            continue
        options = q.get("options") or []
        correct_idx = q.get("correctIndex")
        correct_translation = (
            options[correct_idx]
            if isinstance(correct_idx, int) and 0 <= correct_idx < len(options)
            else ""
        )
        missed_cnt = 0
        for p in enriched:
            ans = (p.get("answers") or {}).get(q_id)
            if not (isinstance(ans, dict) and ans.get("isCorrect")):
                missed_cnt += 1
        if missed_cnt > 0:
            miss_rate = round((missed_cnt / total_players) * 100.0, 1) if total_players > 0 else 0.0
            missed_summary.append({
                "english": eng,
                "translation": correct_translation,
                "missedCount": missed_cnt,
                "missRate": miss_rate,
            })

    missed_summary.sort(key=lambda item: (-item["missedCount"], item["english"].lower()))
    return enriched, missed_summary, violation_rows


def create_battle_session(host_user, set_id: str, question_count: int = 10) -> dict[str, Any]:
    """Create a new live battle session with 6-digit PIN and randomized 4-option questions."""
    from .vocabulary_answers import canon
    from .vocabulary_service import borrow_platform_distractors

    vocab_set = VocabularySet.objects.prefetch_related("words").filter(id=set_id).first()
    if not vocab_set:
        raise ContractAPIException("VOCABULARY_SET_NOT_FOUND", "Lug'at to'plami topilmadi", 404)

    words = [w for w in vocab_set.words.all() if getattr(w, "is_archived", False) is not True]
    if len(words) == 0:
        raise ContractAPIException("EMPTY_VOCABULARY_SET", "Ushbu to'plamda so'zlar mavjud emas", 400)

    # Generate 6-digit PIN
    pin = f"{random.randint(100000, 999999)}"
    while VocabBattleSession.objects.filter(pin=pin, status__in=[BattleStatus.WAITING, BattleStatus.QUESTION, BattleStatus.LEADERBOARD]).exists():
        pin = f"{random.randint(100000, 999999)}"

    # Sample words
    sample_size = min(len(words), question_count)
    selected_words = random.sample(words, sample_size)

    # Build deduplicated distractor pool (borrow from same track/level -> general pool -> built-in fallback for 1–3 word sets)
    set_uzbek = [w.uzbek for w in words if (w.uzbek or "").strip()]
    borrowed_uzbek: list[str] = []
    if len({canon(u) for u in set_uzbek}) < 4:
        borrowed_uzbek = borrow_platform_distractors(
            vocab_set,
            field="uzbek",
            exclude_values=set(set_uzbek),
            needed=12,
        )
    all_uzbek_translations = [*set_uzbek, *borrowed_uzbek]

    questions = []
    for idx, word in enumerate(selected_words):
        correct_answer = word.uzbek
        correct_key = canon(correct_answer)
        seen_keys = {correct_key}
        distractors: list[str] = []
        for candidate in all_uzbek_translations:
            ck = canon(candidate)
            if ck and ck not in seen_keys:
                seen_keys.add(ck)
                distractors.append(candidate)
        random.shuffle(distractors)
        chosen_distractors = distractors[:3]

        options = [correct_answer] + chosen_distractors
        random.shuffle(options)
        correct_index = options.index(correct_answer)

        questions.append({
            "questionId": f"q_{idx + 1}",
            "english": word.english,
            "prompt": f"'{word.english}' so'zining to'g'ri tarjimasi qaysi?",
            "options": options,
            "correctIndex": correct_index,
            "timeLimit": 15,
        })

    session = VocabBattleSession.objects.create(
        pin=pin,
        set=vocab_set,
        host_id=host_user.id,
        status=BattleStatus.WAITING,
        current_question_index=0,
        questions=questions,
        participants={},
    )

    return {
        "sessionId": session.id,
        "pin": session.pin,
        "setTitle": vocab_set.title,
        "level": vocab_set.level,
        "totalQuestions": len(questions),
        "status": session.status,
    }


def join_battle(pin: str, user) -> dict[str, Any]:
    """Join a live battle by PIN."""
    session = VocabBattleSession.objects.select_related("set").filter(pin=pin).first()
    if not session:
        raise ContractAPIException("BATTLE_NOT_FOUND", "Ushbu PIN-kodli bellashuv topilmadi", 404)

    if session.status == BattleStatus.FINISHED:
        raise ContractAPIException("BATTLE_FINISHED", "Ushbu bellashuv allaqachon yakunlangan", 400)

    user_id = str(user.id)
    user_name = getattr(user, "name", "O'quvchi") or "O'quvchi"

    participants = dict(session.participants or {})
    if user_id not in participants:
        participants[user_id] = {
            "id": user_id,
            "name": user_name,
            "score": 0,
            "streak": 0,
            "answers": {},
            "joinedAt": timezone.now().isoformat(),
        }
        session.participants = participants
        session.save(update_fields=["participants", "updated_at"])

    return get_battle_state(pin, current_user=user)


def get_battle_state(pin: str, current_user=None) -> dict[str, Any]:
    """Retrieve full live state of a battle session."""
    session = _find_battle_session(pin, select_related=("set", "host"))
    if not session:
        raise ContractAPIException("BATTLE_NOT_FOUND", "Bellashuv topilmadi", 404)

    user_role = getattr(current_user, "role", None) if current_user else None
    is_host = bool(
        current_user
        and (
            str(current_user.id) == str(session.host_id)
            or user_role in ("admin", "super_admin")
        )
    )
    q_idx = session.current_question_index
    questions = session.questions or []
    current_q = questions[q_idx] if 0 <= q_idx < len(questions) else None

    # Mask correctIndex for students while in QUESTION state
    sanitized_q = None
    if current_q:
        sanitized_q = {
            "questionId": current_q["questionId"],
            "english": current_q["english"],
            "prompt": current_q["prompt"],
            "options": current_q["options"],
            "timeLimit": current_q.get("timeLimit", 15),
        }
        if is_host or session.status in (BattleStatus.LEADERBOARD, BattleStatus.FINISHED):
            sanitized_q["correctIndex"] = current_q["correctIndex"]

    # Calculate participant leaderboard + anti-cheat metrics
    ranked_participants, _missed_words, violation_rows = summarize_battle_results(session)
    by_id = {p["id"]: p for p in ranked_participants}

    # Check answered count for current question
    answered_count = 0
    curr_q_id = current_q["questionId"] if current_q else ""
    for p in ranked_participants:
        if curr_q_id in p.get("answers", {}):
            answered_count += 1

    user_id = str(current_user.id) if current_user else None
    my_state = by_id.get(user_id) if user_id else None

    violation_alerts: list[dict[str, Any]] = []
    participant_results: list[dict[str, Any]] = []
    if is_host:
        violation_alerts = [
            {
                "id": v.id,
                "studentId": v.student_id,
                "studentName": v.student_name or by_id.get(v.student_id, {}).get("name", "O'quvchi"),
                "eventType": v.event_type,
                "questionIndex": v.question_index,
                "detail": v.detail,
                "timestamp": v.created_at.isoformat(),
            }
            for v in violation_rows[:MAX_HOST_VIOLATION_ALERTS]
        ]
        participant_results = [
            {
                "rank": p["rank"],
                "id": p["id"],
                "name": p["name"],
                "score": p["score"],
                "streak": p["streak"],
                "correctCount": p["correctCount"],
                "totalWords": p["totalWords"],
                "scoreDisplay": p["scoreDisplay"],
                "accuracy": p["accuracy"],
                "violationCount": p["violationCount"],
                "violationDetails": p["violationDetails"],
                "missedWords": p["missedWords"],
            }
            for p in ranked_participants
        ]

    return {
        "sessionId": session.id,
        "pin": session.pin,
        "setTitle": session.set.title,
        "level": session.set.level,
        "hostName": getattr(session.host, "name", "Ustoz") if session.host else "Ustoz",
        "isHost": is_host,
        "status": session.status,
        "currentQuestionIndex": q_idx,
        "totalQuestions": len(questions),
        "currentQuestion": sanitized_q,
        "answeredCount": answered_count,
        "totalParticipants": len(ranked_participants),
        "leaderboard": ranked_participants[:10],
        "myState": my_state,
        "violationAlerts": violation_alerts,
        "totalViolations": len(violation_rows) if is_host else 0,
        "participantResults": participant_results,
        # Only what was really recorded when the battle ended; [] until then.
        "winners": list(session.winners or []) if session.status == BattleStatus.FINISHED else [],
    }


def record_battle_violation(
    pin_or_id: str,
    user,
    event_type: str,
    question_index: int | None = None,
    detail: str = "",
) -> dict[str, Any]:
    """Persist an anti-cheat violation for a battle participant (deduped & rate-capped)."""
    session = _find_battle_session(pin_or_id)
    if not session:
        raise ContractAPIException("BATTLE_NOT_FOUND", "Bellashuv topilmadi", 404)

    clean_type = str(event_type or "").strip().lower()
    if clean_type not in ALLOWED_VIOLATION_TYPES:
        raise ContractAPIException(
            "VALIDATION_ERROR",
            f"Unsupported event_type. Allowed: {', '.join(sorted(ALLOWED_VIOLATION_TYPES))}",
            400,
        )

    user_id = str(user.id)
    participants = session.participants or {}
    participant = participants.get(user_id)
    if not isinstance(participant, dict):
        raise ContractAPIException(
            "NOT_PARTICIPANT",
            "Faqat bellashuv ishtirokchilari qoidabuzarlik yuborishi mumkin",
            403,
        )

    existing_qs = VocabBattleViolation.objects.filter(session=session, student_id=user_id)
    existing_count = existing_qs.count()

    if session.status == BattleStatus.FINISHED:
        return {
            "recorded": False,
            "deduped": False,
            "reason": "battle_finished",
            "violationCount": existing_count,
        }

    cutoff = timezone.now() - timedelta(seconds=VIOLATION_DEDUPE_WINDOW_SEC)
    if existing_qs.filter(event_type=clean_type, created_at__gte=cutoff).exists():
        return {
            "recorded": False,
            "deduped": True,
            "violationCount": existing_count,
        }

    if existing_count >= MAX_VIOLATIONS_PER_STUDENT:
        return {
            "recorded": False,
            "deduped": True,
            "violationCount": existing_count,
        }

    if question_index is None:
        q_idx = session.current_question_index
    else:
        try:
            q_idx = max(0, int(question_index))
        except (TypeError, ValueError):
            raise ContractAPIException("VALIDATION_ERROR", "question_index must be an integer", 400)

    clean_detail = str(detail or "").strip()[:300]
    student_name = (
        participant.get("name")
        or getattr(user, "name", "")
        or "O'quvchi"
    )

    row = VocabBattleViolation.objects.create(
        session=session,
        student_id=user_id,
        student_name=student_name,
        event_type=clean_type,
        question_index=q_idx,
        detail=clean_detail,
    )

    return {
        "recorded": True,
        "deduped": False,
        "id": row.id,
        "eventType": row.event_type,
        "questionIndex": row.question_index,
        "timestamp": row.created_at.isoformat(),
        "violationCount": existing_count + 1,
    }


def build_battle_results_xlsx(pin_or_id: str, actor) -> tuple[bytes, str]:
    """Build styled Excel (.xlsx) battle results workbook for host teacher or admin."""
    role = getattr(actor, "role", None)
    if role not in ("teacher", "admin", "super_admin"):
        raise ContractAPIException(
            "FORBIDDEN",
            "Faqat o'qituvchi yoki admin natijalarni eksport qila oladi",
            403,
        )

    session = _find_battle_session(pin_or_id, select_related=("set", "host"))
    if not session:
        raise ContractAPIException("BATTLE_NOT_FOUND", "Bellashuv topilmadi", 404)

    if role == "teacher" and str(session.host_id) != str(actor.id):
        raise ContractAPIException(
            "NOT_HOST",
            "Faqat mezbon o'qituvchi natijalarni eksport qila oladi",
            403,
        )

    rows, most_missed, violation_rows = summarize_battle_results(session)
    total_words = len(session.questions or [])
    total_players = len(rows)
    avg_accuracy = (
        round(sum(r["accuracy"] for r in rows) / total_players, 1)
        if total_players > 0
        else 0.0
    )
    host_name = getattr(session.host, "name", None) or "Ustoz"
    battle_dt = session.updated_at or session.created_at or timezone.now()
    date_str = battle_dt.strftime("%Y-%m-%d %H:%M")

    wb = openpyxl.Workbook()

    # Shared palette & styles (BestWay Emerald theme)
    primary_emerald = "064E3B"
    accent_emerald = "059669"
    light_emerald = "D1FAE5"
    white = "FFFFFF"
    zebra_light = "F8FAFC"
    border_gray = "CBD5E1"
    text_dark = "0F172A"
    danger_bg = "FEE2E2"
    danger_fg = "B91C1C"

    font_title = Font(name="Calibri", size=15, bold=True, color=primary_emerald)
    font_subtitle = Font(name="Calibri", size=10, bold=True, color=accent_emerald)
    font_header = Font(name="Calibri", size=10, bold=True, color=white)
    font_data = Font(name="Calibri", size=10, color=text_dark)
    font_data_bold = Font(name="Calibri", size=10, bold=True, color=text_dark)
    font_danger_bold = Font(name="Calibri", size=10, bold=True, color=danger_fg)

    fill_header = PatternFill(start_color=primary_emerald, end_color=primary_emerald, fill_type="solid")
    fill_sub = PatternFill(start_color=light_emerald, end_color=light_emerald, fill_type="solid")
    fill_zebra = PatternFill(start_color=zebra_light, end_color=zebra_light, fill_type="solid")
    fill_white = PatternFill(start_color=white, end_color=white, fill_type="solid")
    fill_danger = PatternFill(start_color=danger_bg, end_color=danger_bg, fill_type="solid")

    thin = Side(border_style="thin", color=border_gray)
    cell_border = Border(left=thin, right=thin, top=thin, bottom=thin)

    align_center = Alignment(horizontal="center", vertical="center")
    align_left = Alignment(horizontal="left", vertical="center")
    align_left_wrap = Alignment(horizontal="left", vertical="center", wrap_text=True)

    # ── Sheet 1: Results ───────────────────────────────────────────────────────
    ws = wb.active
    ws.title = "Results"

    ws.merge_cells("A1:J1")
    ws["A1"] = "Live Vocab Battle — Results"
    ws["A1"].font = font_title
    ws["A1"].alignment = align_center

    ws.merge_cells("A2:J2")
    ws["A2"] = f"{session.set.title}  |  PIN: {session.pin}  |  {date_str}"
    ws["A2"].font = font_subtitle
    ws["A2"].alignment = align_center

    result_headers = [
        ("#", 6, align_center),
        ("Student Name", 26, align_left),
        ("Correct", 10, align_center),
        ("Total Words", 12, align_center),
        ("Score (Correct / Total)", 22, align_center),
        ("Accuracy (%)", 14, align_center),
        ("Points", 12, align_center),
        ("Violations", 12, align_center),
        ("Violation Details", 32, align_left_wrap),
        ("Missed Words", 36, align_left_wrap),
    ]

    header_row = 4
    ws.row_dimensions[header_row].height = 24
    for col_idx, (col_name, col_width, _) in enumerate(result_headers, start=1):
        cell = ws.cell(row=header_row, column=col_idx, value=col_name)
        cell.font = font_header
        cell.fill = fill_header
        cell.alignment = align_center
        cell.border = cell_border
        ws.column_dimensions[openpyxl.utils.get_column_letter(col_idx)].width = col_width

    ws.freeze_panes = "A5"

    for row_offset, r in enumerate(rows, start=header_row + 1):
        base_fill = fill_zebra if row_offset % 2 == 0 else fill_white
        has_violations = r["violationCount"] > 0
        missed_text = ", ".join(r["missedWords"]) if r["missedWords"] else "-"
        details_text = r["violationDetails"] or "-"

        values = [
            (r["rank"], align_center, font_data_bold, base_fill, None),
            (r["name"], align_left, font_data_bold, base_fill, None),
            (r["correctCount"], align_center, font_data, base_fill, None),
            (r["totalWords"], align_center, font_data, base_fill, None),
            (r["scoreDisplay"], align_center, font_data_bold, base_fill, None),
            (r["accuracy"], align_center, font_data, base_fill, '0.0"%"'),
            (r["score"], align_center, font_data_bold, base_fill, None),
            (
                r["violationCount"],
                align_center,
                font_danger_bold if has_violations else font_data,
                fill_danger if has_violations else base_fill,
                None,
            ),
            (
                details_text,
                align_left_wrap,
                font_danger_bold if has_violations else font_data,
                fill_danger if has_violations else base_fill,
                None,
            ),
            (missed_text, align_left_wrap, font_data, base_fill, None),
        ]
        for col_idx, (val, alignment, fnt, fill, num_fmt) in enumerate(values, start=1):
            c = ws.cell(row=row_offset, column=col_idx, value=val)
            c.font = fnt
            c.fill = fill
            c.alignment = alignment
            c.border = cell_border
            if num_fmt:
                c.number_format = num_fmt

    # ── Sheet 2: Summary ───────────────────────────────────────────────────────
    ws_sum = wb.create_sheet(title="Summary")
    ws_sum.merge_cells("A1:E1")
    ws_sum["A1"] = "Live Vocab Battle — Session Summary"
    ws_sum["A1"].font = font_title
    ws_sum["A1"].alignment = align_center

    summary_rows = [
        ("Battle PIN", session.pin, None),
        ("Vocabulary Set", session.set.title, None),
        ("Level", session.set.level or "-", None),
        ("Host", host_name, None),
        ("Date", date_str, None),
        ("Status", session.status, None),
        ("Total Players", total_players, None),
        ("Total Words", total_words, None),
        ("Average Accuracy (%)", avg_accuracy, '0.0"%"'),
        ("Total Anti-Cheat Violations", len(violation_rows), None),
    ]

    ws_sum.column_dimensions["A"].width = 28
    ws_sum.column_dimensions["B"].width = 30
    ws_sum.column_dimensions["C"].width = 28
    ws_sum.column_dimensions["D"].width = 16
    ws_sum.column_dimensions["E"].width = 16

    for idx, (label, value, num_fmt) in enumerate(summary_rows, start=3):
        c_lbl = ws_sum.cell(row=idx, column=1, value=label)
        c_lbl.font = font_data_bold
        c_lbl.fill = fill_sub
        c_lbl.alignment = align_left
        c_lbl.border = cell_border

        c_val = ws_sum.cell(row=idx, column=2, value=value)
        c_val.font = font_data
        c_val.fill = fill_white
        c_val.alignment = align_left
        c_val.border = cell_border
        if num_fmt:
            c_val.number_format = num_fmt

    # Most-Missed Words section
    missed_title_row = len(summary_rows) + 5
    ws_sum.merge_cells(start_row=missed_title_row, start_column=1, end_row=missed_title_row, end_column=5)
    t_cell = ws_sum.cell(row=missed_title_row, column=1, value="Most-Missed Words")
    t_cell.font = font_subtitle
    t_cell.alignment = align_left

    missed_header_row = missed_title_row + 1
    missed_headers = ["#", "Word (English)", "Correct Translation", "Missed Count", "Miss Rate (%)"]
    for col_idx, col_name in enumerate(missed_headers, start=1):
        c = ws_sum.cell(row=missed_header_row, column=col_idx, value=col_name)
        c.font = font_header
        c.fill = fill_header
        c.alignment = align_center
        c.border = cell_border

    if most_missed:
        for rank_idx, item in enumerate(most_missed, start=1):
            r_num = missed_header_row + rank_idx
            r_fill = fill_zebra if r_num % 2 == 0 else fill_white
            row_vals = [
                (rank_idx, align_center, None),
                (item["english"], align_left, None),
                (item["translation"] or "-", align_left, None),
                (item["missedCount"], align_center, None),
                (item["missRate"], align_center, '0.0"%"'),
            ]
            for col_idx, (val, alignment, num_fmt) in enumerate(row_vals, start=1):
                c = ws_sum.cell(row=r_num, column=col_idx, value=val)
                c.font = font_data
                c.fill = r_fill
                c.alignment = alignment
                c.border = cell_border
                if num_fmt:
                    c.number_format = num_fmt
    else:
        empty_row = missed_header_row + 1
        ws_sum.merge_cells(start_row=empty_row, start_column=1, end_row=empty_row, end_column=5)
        c = ws_sum.cell(row=empty_row, column=1, value="No missed words recorded.")
        c.font = font_data
        c.alignment = align_center
        c.border = cell_border

    # Guard against spreadsheet formula injection across all worksheets
    formula_prefixes = ("=", "+", "-", "@", "\t", "\r")
    for sheet in wb.worksheets:
        for row in sheet.iter_rows():
            for cell in row:
                if isinstance(cell.value, str) and cell.value != "-" and cell.value.startswith(formula_prefixes):
                    cell.value = "'" + cell.value
                    cell.data_type = "s"
                elif cell.data_type == "f":
                    cell.data_type = "s"

    buf = BytesIO()
    wb.save(buf)
    filename = f"vocab-battle-{session.pin}-results.xlsx"
    return buf.getvalue(), filename


ANSWER_GRACE_SEC = 2.0  # network delay allowed after the time limit


def _question_started_at(question: dict[str, Any]):
    raw = question.get("startedAt")
    try:
        return datetime.fromisoformat(raw) if raw else None
    except (TypeError, ValueError):
        return None


def server_elapsed(question: dict[str, Any], client_elapsed: float = 0.0) -> float:
    """Seconds since the host opened the question, by the server clock. The client's own
    figure is used only for a question opened by an older build (no start time), and is
    clamped to 0..timeLimit so it can never add points."""
    limit = float(question.get("timeLimit", 15))
    started = _question_started_at(question)
    if started is not None:
        return max(0.0, (timezone.now() - started).total_seconds())
    try:
        value = float(client_elapsed)
    except (TypeError, ValueError):
        value = limit
    return limit if value != value else min(max(value, 0.0), limit)  # NaN -> no speed bonus


def submit_battle_answer(pin: str, user, question_index: int, selected_index: int, elapsed_sec: float = 0.0) -> dict[str, Any]:
    """Submit an answer to current battle question and calculate speed/streak points.
    Timing comes from the server; the row is locked so simultaneous answers never overwrite
    each other's scores."""
    with transaction.atomic():
        return _submit_locked(pin, user, question_index, selected_index, elapsed_sec)


def _submit_locked(pin, user, question_index, selected_index, elapsed_sec):
    session = VocabBattleSession.objects.select_for_update().filter(pin=pin).first()
    if not session:
        raise ContractAPIException("BATTLE_NOT_FOUND", "Bellashuv topilmadi", 404)

    if session.status != BattleStatus.QUESTION:
        raise ContractAPIException("NOT_IN_QUESTION_STATE", "Savol qabul qilish vaqti tugagan", 400)

    if session.current_question_index != question_index:
        raise ContractAPIException("QUESTION_MISMATCH", "Savol indeksi mos kelmadi", 400)

    questions = session.questions or []
    if question_index < 0 or question_index >= len(questions):
        raise ContractAPIException("INVALID_QUESTION", "Noto'g'ri savol", 400)

    q = questions[question_index]
    correct_index = q["correctIndex"]
    if not isinstance(selected_index, int) or not 0 <= selected_index < len(q.get("options") or []):
        raise ContractAPIException("INVALID_OPTION", "Noto'g'ri javob varianti", 400)
    time_limit = float(q.get("timeLimit", 15))
    elapsed = server_elapsed(q, elapsed_sec)
    late = elapsed > time_limit + ANSWER_GRACE_SEC
    is_correct = selected_index == correct_index and not late

    user_id = str(user.id)
    participants = dict(session.participants or {})
    if user_id not in participants:
        participants[user_id] = {
            "id": user_id,
            "name": getattr(user, "name", "O'quvchi") or "O'quvchi",
            "score": 0,
            "streak": 0,
            "answers": {},
        }

    p = participants[user_id]
    q_id = q["questionId"]
    if q_id in p.get("answers", {}):
        # Already answered
        ans = p["answers"][q_id]
        return {
            "isCorrect": ans["isCorrect"],
            "correctIndex": correct_index,
            "pointsGained": ans.get("pointsGained", 0),
            "totalScore": p.get("score", 0),
            "streak": p.get("streak", 0),
            "alreadyAnswered": True,
        }

    # Points formula: 100 base + speed_bonus (0..10 x timeLimit) + streak_bonus
    speed_factor = max(0.0, time_limit - min(elapsed, time_limit))
    speed_bonus = int(speed_factor * 10)  # e.g. 10s left -> +100 bonus

    if is_correct:
        streak = p.get("streak", 0) + 1
        streak_bonus = min(streak * 20, 100)
        points_gained = 100 + speed_bonus + streak_bonus
        p["score"] = p.get("score", 0) + points_gained
        p["streak"] = streak
    else:
        points_gained = 0
        p["streak"] = 0

    p.setdefault("answers", {})[q_id] = {
        "selectedIndex": selected_index,
        "isCorrect": is_correct,
        "pointsGained": points_gained,
        "elapsedSec": round(elapsed, 2),
        "late": late,
    }

    session.participants = participants
    session.save(update_fields=["participants", "updated_at"])

    return {
        "isCorrect": is_correct,
        "correctIndex": correct_index,
        "pointsGained": points_gained,
        "totalScore": p["score"],
        "streak": p["streak"],
        "alreadyAnswered": False,
        "late": late,
    }


PODIUM_POINTS = {1: 10, 2: 7, 3: 5}


def next_battle_step(pin: str, host_user) -> dict[str, Any]:
    """Advance the battle state (WAITING -> QUESTION -> LEADERBOARD -> ... -> FINISHED)."""
    with transaction.atomic():
        session = VocabBattleSession.objects.select_for_update().filter(pin=pin).first()
        if not session:
            raise ContractAPIException("BATTLE_NOT_FOUND", "Bellashuv topilmadi", 404)

        if str(session.host_id) != str(host_user.id):
            raise ContractAPIException("NOT_HOST", "Faqat mezbon o'qituvchi boshqara oladi", 403)

        total_q = len(session.questions or [])

        if session.status == BattleStatus.WAITING:
            session.status = BattleStatus.QUESTION
            session.current_question_index = 0
        elif session.status == BattleStatus.QUESTION:
            session.status = BattleStatus.LEADERBOARD
        elif session.status == BattleStatus.LEADERBOARD:
            if session.current_question_index + 1 < total_q:
                session.current_question_index += 1
                session.status = BattleStatus.QUESTION
            else:
                _finish_locked(session)
        if session.status == BattleStatus.QUESTION:
            questions = list(session.questions or [])
            idx = session.current_question_index
            if 0 <= idx < len(questions):
                questions[idx] = dict(questions[idx], startedAt=timezone.now().isoformat())
                session.questions = questions
        if session.status != BattleStatus.FINISHED:
            session.save(update_fields=["status", "current_question_index", "questions", "updated_at"])
    return get_battle_state(pin, current_user=host_user)


def _finish_locked(session: VocabBattleSession) -> list[dict[str, Any]]:
    """End a battle whose row is locked by the caller and record its podium.

    Runs at most once per battle: a finished battle returns what was recorded and gives
    nothing again. A player with no game score takes no podium place, and only a student
    account receives platform points (``pointsAwarded`` is 0 for anyone else).
    """
    if session.status == BattleStatus.FINISHED:
        return list(session.winners or [])

    players = [p for p in dict(session.participants or {}).values() if (p.get("score") or 0) > 0]
    players.sort(key=lambda p: (p.get("score", 0), p.get("streak", 0)), reverse=True)

    winners = []
    for rank, player in enumerate(players[:3], start=1):
        player_id = str(player["id"])
        awarded = 0
        is_student = User.objects.filter(id=player_id, role="student").exists()
        if is_student and StudentProfile.objects.filter(user_id=player_id).update(
            current_points=F("current_points") + PODIUM_POINTS[rank]
        ):
            awarded = PODIUM_POINTS[rank]
            PointsLog.objects.create(
                id=str(uuid4()),
                student_id=player_id,
                change=awarded,
                reason=f"Vocab Battle {rank}-o'rin ({session.set.title})",
                by_user_id=session.host_id,
                created_at=timezone.now(),
            )
        winners.append({
            "rank": rank,
            "studentId": player_id,
            "name": player.get("name", "O'quvchi"),
            "score": player.get("score", 0),
            "pointsAwarded": awarded,
        })

    session.status = BattleStatus.FINISHED
    session.winners = winners
    session.save(update_fields=["status", "winners", "updated_at"])
    return winners


def finish_battle_and_award_points(session: VocabBattleSession) -> list[dict[str, Any]]:
    """End the battle (host action) and return the recorded podium. Safe to repeat."""
    with transaction.atomic():
        locked = VocabBattleSession.objects.select_for_update().select_related("set").get(pk=session.pk)
        return _finish_locked(locked)
