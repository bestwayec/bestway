"""Bulk Excel (.xlsx) & PDF (.pdf) Results Export + Teacher Results Query for IELTS Entry Exams.

- Teacher/Admin auth enforced (`403` for students or unauthorized teacher groups).
- Zero N+1 queries via `select_related("student", "group")`.
- Supports filtering by `group_id`, `status` (passed | failed | all), and `attempt_scope` (first | latest | best | all).
"""
from __future__ import annotations

import os
import re
from datetime import datetime
from io import BytesIO
from typing import Any

import openpyxl
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter
from reportlab.lib.colors import HexColor
from reportlab.pdfbase.pdfmetrics import stringWidth
from reportlab.pdfgen import canvas

from apps.core.models import EntryExamAttempt
from apps.legacy_schema.models import Group, Test
from common.api.exceptions import ContractAPIException

from django.db.models import Q

from . import entry_exam, entry_exam_grading, general_english_checker

_SAFE_FILENAME_RE = re.compile(r"[^a-zA-Z0-9_-]+")


def safe_export_filename(title: str, ext: str) -> str:
    slug = _SAFE_FILENAME_RE.sub("_", (title or "entry_exam").strip()).strip("_")[:60] or "entry_exam"
    stamp = datetime.now().strftime("%Y%m%d")
    return f"{slug}_results_{stamp}.{ext}"


def _select_scoped_attempts(attempts: list[EntryExamAttempt], scope: str) -> list[EntryExamAttempt]:
    norm_scope = (scope or "first").strip().lower()
    if norm_scope == "all":
        return attempts
    by_student: dict[str, EntryExamAttempt] = {}
    for att in attempts:
        sid = att.student_id
        prev = by_student.get(sid)
        if prev is None:
            by_student[sid] = att
            continue
        if norm_scope == "first":
            # attempts are ordered ascending by submitted_at, id — first wins
            continue
        if norm_scope == "latest":
            by_student[sid] = att
        elif norm_scope == "best":
            if float(att.total_score or 0.0) > float(prev.total_score or 0.0):
                by_student[sid] = att
    return list(by_student.values())


def get_entry_exam_results_data(
    actor: Any,
    exam_id: str,
    *,
    group_id: str | None = None,
    room_id: str | None = None,
    status_filter: str | None = None,
    attempt_scope: str = "first",
    review_filter: str | None = None,
    include_details: bool = False,
) -> dict[str, Any]:
    """Fetch GE & Entry Exam results with zero N+1 queries, teacher/admin RBAC, room/review filters, and summary aggregates."""
    from . import live_exam_service

    role = getattr(actor, "role", None)
    if role not in ("teacher", "admin", "super_admin"):
        raise ContractAPIException("FORBIDDEN", "Teacher or admin access required.", 403)

    test = Test.objects.filter(id=exam_id).first()
    if test is None:
        raise ContractAPIException("TEST_NOT_FOUND", "Exam not found.", 404)

    meta = test.section_question_counts if isinstance(test.section_question_counts, dict) else {}
    spec = meta.get("examSpec") if isinstance(meta.get("examSpec"), dict) else {}
    is_entry = entry_exam.is_entry_exam_payload(spec) or meta.get("subtype") == entry_exam.ENTRY_EXAM_SUBTYPE
    exam_subtype = entry_exam.ENTRY_EXAM_SUBTYPE if is_entry else "general_english"
    if is_entry:
        max_scores = meta.get("maxScores") or entry_exam.compute_entry_exam_max_scores(spec)
        passing_pct = float(
            spec.get("passingScorePercent")
            or meta.get("passingScorePercent")
            or entry_exam.DEFAULT_PASSING_SCORE_PERCENT
        )
    else:
        parts_spec = spec.get("parts") if isinstance(spec.get("parts"), dict) else {}
        g_max = float(len(parts_spec.get("grammar") or []) or meta.get("grammar") or 0)
        r_max = float(len((parts_spec.get("reading") or {}).get("questions") or []) or meta.get("reading") or 0)
        w_max = float(len(parts_spec.get("writing") or []) or meta.get("writing") or 0)
        max_scores = {
            "grammar": g_max,
            "reading": r_max,
            "writing": w_max,
            "partA": w_max,
            "partB": 0.0,
            "partC": g_max,
            "partD": r_max,
            "total": g_max + r_max + w_max,
        }
        passing_pct = float(spec.get("passingScorePercent") or meta.get("passingScorePercent") or 68.0)

    clean_group_id = (group_id or "").strip() or None
    clean_room_id = (room_id or "").strip() or None
    resolved_room = None
    if clean_room_id:
        resolved_room = live_exam_service.resolve_authorized_room_for_exam(actor, test.id, clean_room_id)

    selected_group_name = f"Room PIN {resolved_room['pin']}" if resolved_room else "All Groups"
    if clean_group_id:
        grp = Group.objects.filter(id=clean_group_id).first()
        if grp is None:
            raise ContractAPIException("GROUP_NOT_FOUND", "Group not found.", 404)
        if role == "teacher" and grp.teacher_id != actor.id:
            raise ContractAPIException("FORBIDDEN", "You do not have access to this group.", 403)
        selected_group_name = f"{grp.name} (PIN {resolved_room['pin']})" if resolved_room else grp.name

    # Single query with select_related("student", "group") — zero N+1!
    qs = (
        EntryExamAttempt.objects.filter(exam_id=test.id, submitted_at__isnull=False)
        .select_related("student", "group")
        .order_by("submitted_at", "id")
    )
    if resolved_room is not None:
        qs = qs.filter(room_pin=resolved_room["pin"])
    if clean_group_id:
        qs = qs.filter(group_id=clean_group_id)
    elif role == "teacher" and resolved_room is None:
        owned_group_ids = list(Group.objects.filter(teacher_id=actor.id).values_list("id", flat=True))
        owns_exam = entry_exam_grading._teacher_owns_exam_or_room(actor.id, test.id)
        hosted_pins = live_exam_service.hosted_live_room_pins(actor.id, test.id)
        q_filter = Q()
        has_scope = False
        if owned_group_ids:
            q_filter |= Q(group_id__in=owned_group_ids)
            has_scope = True
        if owns_exam:
            q_filter |= Q(group_id__isnull=True)
            has_scope = True
        if hosted_pins:
            q_filter |= Q(room_pin__in=hosted_pins)
            has_scope = True
        qs = qs.filter(q_filter) if has_scope else qs.none()

    all_attempts = list(qs)
    scoped = _select_scoped_attempts(all_attempts, attempt_scope)

    def _is_pending(att: EntryExamAttempt) -> bool:
        return str(att.grading_status or "").upper() in ("PENDING", "PROCESSING")

    norm_status = (status_filter or "all").strip().lower()
    if norm_status in ("passed", "otgan", "o'tgan"):
        scoped = [a for a in scoped if not _is_pending(a) and a.passed]
    elif norm_status in ("failed", "otmagan", "o'tmagan"):
        scoped = [a for a in scoped if not _is_pending(a) and not a.passed]
    elif norm_status == "pending":
        scoped = [a for a in scoped if _is_pending(a)]

    # Compute unfiltered review-filter badge counts before applying review_filter
    unfiltered_total = len(scoped)
    pending_appeals_submissions = 0
    fallback_submissions = 0
    finalized_submissions = 0
    attempt_meta_map: dict[str, tuple[int, int, int]] = {}
    for att in scoped:
        eval_data = att.evaluation_json if isinstance(att.evaluation_json, dict) else {}
        parts = eval_data.get("parts") or {}
        p_app, r_app, fb_cnt = entry_exam_grading._count_appeals_and_fallbacks(parts)
        p_app = max(p_app, int(att.pending_appeals_count or 0))
        fb_cnt = max(fb_cnt, int(att.fallback_item_count or 0))
        attempt_meta_map[att.id] = (p_app, r_app, fb_cnt)
        if p_app > 0 or str(att.review_status or "").lower() == "appeal_pending":
            pending_appeals_submissions += 1
        if fb_cnt > 0:
            fallback_submissions += 1
        if str(att.review_status or "").lower() == "finalized":
            finalized_submissions += 1

    norm_review = (review_filter or "all").strip().lower()
    if norm_review in ("appeal_pending", "pending_appeals", "appeals"):
        scoped = [
            a for a in scoped
            if attempt_meta_map[a.id][0] > 0 or str(a.review_status or "").lower() == "appeal_pending"
        ]
    elif norm_review in ("fallback", "fallback_graded"):
        scoped = [a for a in scoped if attempt_meta_map[a.id][2] > 0]
    elif norm_review == "finalized":
        scoped = [a for a in scoped if str(a.review_status or "").lower() == "finalized"]

    # Sort cleanly by student name then submitted_at for readable reports
    scoped.sort(key=lambda a: ((getattr(a.student, "name", "") or "").casefold(), a.submitted_at or a.started_at))

    rows: list[dict[str, Any]] = []
    passed_count = 0
    failed_count = 0
    pending_count = 0
    graded_count = 0
    score_sum = 0.0
    percent_sum = 0.0

    for idx, att in enumerate(scoped, start=1):
        student_name = getattr(att.student, "name", None) or att.student_id
        group_name = getattr(att.group, "name", None) or (f"Room {att.room_pin}" if att.room_pin else "—")
        eval_data = att.evaluation_json if isinstance(att.evaluation_json, dict) else {}
        p_app, r_app, fb_cnt = attempt_meta_map[att.id]
        orig_total = att.original_total_score if att.original_total_score is not None else att.total_score
        score_delta = round(float(att.total_score or 0.0) - float(orig_total or 0.0), 2)

        if _is_pending(att):
            pending_count += 1
        elif att.passed:
            passed_count += 1
            graded_count += 1
            score_sum += float(att.total_score or 0.0)
            percent_sum += float(att.percent or 0.0)
        else:
            failed_count += 1
            graded_count += 1
            score_sum += float(att.total_score or 0.0)
            percent_sum += float(att.percent or 0.0)

        submitted_str = att.submitted_at.strftime("%Y-%m-%d %H:%M") if att.submitted_at else "—"
        finalized_str = att.finalized_at.strftime("%Y-%m-%d %H:%M") if att.finalized_at else None
        row_obj: dict[str, Any] = {
            "index": idx,
            "attemptId": att.id,
            "studentId": att.student_id,
            "studentName": student_name,
            "groupId": att.group_id,
            "groupName": group_name,
            "roomPin": att.room_pin or str(eval_data.get("roomPin") or ""),
            "examSubtype": "general_english" if entry_exam_grading._is_ge_attempt(eval_data) else entry_exam.ENTRY_EXAM_SUBTYPE,
            "partAScore": round(float(att.part_a_score or 0.0), 2),
            "partAMax": round(float(att.part_a_max or max_scores.get("partA", 0)), 2),
            "partBScore": round(float(att.part_b_score or 0.0), 2),
            "partBMax": round(float(att.part_b_max or max_scores.get("partB", 0)), 2),
            "partCScore": round(float(att.part_c_score or 0.0), 2),
            "partCMax": round(float(att.part_c_max or max_scores.get("partC", 0)), 2),
            "partDScore": round(float(att.part_d_score or 0.0), 2),
            "partDMax": round(float(att.part_d_max or max_scores.get("partD", 0)), 2),
            "grammarScore": round(float(att.part_c_score or 0.0), 2),
            "grammarMax": round(float(att.part_c_max or max_scores.get("partC", 0)), 2),
            "readingScore": round(float(att.part_d_score or 0.0), 2),
            "readingMax": round(float(att.part_d_max or max_scores.get("partD", 0)), 2),
            "writingScore": round(float((att.part_a_score or 0.0) + (att.part_b_score or 0.0)), 2),
            "writingMax": round(float((att.part_a_max or 0.0) + (att.part_b_max or 0.0)), 2),
            "originalTotalScore": round(float(orig_total or 0.0), 2),
            "totalScore": round(float(att.total_score or 0.0), 2),
            "scoreDelta": score_delta,
            "maxScore": round(float(att.max_score or max_scores.get("total", 0)), 2),
            "percent": round(float(att.percent or 0.0), 1),
            "passed": bool(att.passed) and not _is_pending(att),
            "cefrLevel": eval_data.get("cefrLevel"),
            "statusUz": "Kutilmoqda" if _is_pending(att) else ("O'tgan" if att.passed else "O'tmagan"),
            "gradingStatus": att.grading_status,
            "reviewStatus": att.review_status or "auto_graded",
            "pendingAppealsCount": p_app,
            "resolvedAppealsCount": r_app,
            "fallbackItemCount": fb_cnt,
            "usedFallback": fb_cnt > 0,
            "finalizedAt": finalized_str,
            "finalizedAtIso": att.finalized_at.isoformat() if att.finalized_at else None,
            "finalizedBy": att.finalized_by_name or None,
            "topicAccuracy": eval_data.get("topicAccuracy") or [],
            "violations": int(att.violations_count or 0),
            "submittedAt": submitted_str,
            "submittedAtIso": att.submitted_at.isoformat() if att.submitted_at else None,
        }
        if include_details:
            row_obj["evaluation"] = eval_data
        rows.append(row_obj)

    total_students = len(rows)
    pass_rate = round((passed_count / graded_count) * 100.0, 1) if graded_count else 0.0
    avg_score = round(score_sum / graded_count, 1) if graded_count else 0.0
    avg_percent = round(percent_sum / graded_count, 1) if graded_count else 0.0

    # Available groups for filter dropdown (single query)
    groups_qs = Group.objects.all().order_by("name")
    if role == "teacher":
        groups_qs = groups_qs.filter(teacher_id=actor.id)
    groups_list = [{"id": g.id, "name": g.name} for g in groups_qs.only("id", "name")]

    return {
        "exam": {
            "id": test.id,
            "title": test.title,
            "examSubtype": exam_subtype,
            "passingScorePercent": passing_pct,
            "maxScores": max_scores,
        },
        "filters": {
            "groupId": clean_group_id,
            "groupName": selected_group_name,
            "roomId": resolved_room["id"] if resolved_room else None,
            "roomPin": resolved_room["pin"] if resolved_room else None,
            "roomTitle": resolved_room["title"] if resolved_room else None,
            "status": norm_status,
            "reviewFilter": norm_review,
            "attemptScope": attempt_scope,
        },
        "groups": groups_list,
        "summary": {
            "total": total_students,
            "unfilteredTotal": unfiltered_total,
            "passed": passed_count,
            "failed": failed_count,
            "pending": pending_count,
            "pendingAppeals": pending_appeals_submissions,
            "fallbackGraded": fallback_submissions,
            "finalizedCount": finalized_submissions,
            "passRate": pass_rate,
            "avgScore": avg_score,
            "avgPercent": avg_percent,
            "maxScore": float(max_scores.get("total", 105.0)),
            "passingScorePercent": passing_pct,
        },
        "rows": rows,
        "exportedAt": datetime.now().strftime("%Y-%m-%d %H:%M"),
    }


def _fmt_score(val: Any) -> str:
    if isinstance(val, (int, float)):
        return f"{val:g}" if float(val).is_integer() else f"{val:.2f}".rstrip("0").rstrip(".")
    return "—"


_FORMULA_PREFIXES = ("=", "+", "-", "@", "\t", "\r")
_PDF_FONT_REG = "BestWaySans"
_PDF_FONT_BOLD = "BestWaySans-Bold"
_PDF_FONTS_REGISTERED = False


def _ensure_utf8_pdf_fonts() -> tuple[str, str]:
    """Register bundled local UTF-8 TTF fonts (Uzbek o‘, g‘, ʻ & Cyrillic safe; zero network fetches)."""
    global _PDF_FONTS_REGISTERED
    if _PDF_FONTS_REGISTERED:
        return _PDF_FONT_REG, _PDF_FONT_BOLD

    from pathlib import Path
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.ttfonts import TTFont

    bundled_dir = Path(__file__).resolve().parent / "assets" / "fonts"
    candidates = [
        (bundled_dir / "DejaVuSans.ttf", bundled_dir / "DejaVuSans-Bold.ttf"),
        (Path("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"), Path("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf")),
        (Path("/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf"), Path("/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf")),
    ]
    for reg_path, bold_path in candidates:
        if reg_path.exists() and bold_path.exists():
            try:
                pdfmetrics.registerFont(TTFont(_PDF_FONT_REG, str(reg_path)))
                pdfmetrics.registerFont(TTFont(_PDF_FONT_BOLD, str(bold_path)))
                _PDF_FONTS_REGISTERED = True
                return _PDF_FONT_REG, _PDF_FONT_BOLD
            except Exception:
                continue
    return "Helvetica", "Helvetica-Bold"


def _sanitize_excel_cell_value(value: Any) -> Any:
    """Neutralize Excel formula injection on every user-supplied string cell."""
    if not isinstance(value, str):
        return value
    if not value or value in ("-", "—"):
        return value
    stripped = value.lstrip(" ")
    if value.startswith(_FORMULA_PREFIXES) or stripped.startswith(_FORMULA_PREFIXES):
        return "'" + value
    return value


def _extract_badge_and_prompt(raw_prompt: str) -> tuple[str, str]:
    text = str(raw_prompt or "").strip()
    badges: list[str] = []
    for _ in range(3):
        m = re.match(r"^\[(C\d+\.\s*[^\]]+|Task\s*\d+(?:\s*[—–-]\s*\d+)?)\]\s*", text, re.IGNORECASE)
        if not m:
            break
        badges.append(re.sub(r"\s+", " ", m.group(1)).strip())
        text = text[m.end() :].strip()
    return (" / ".join(badges), text or raw_prompt)


def _flatten_attempt_audit_items(student_name: str, eval_data: dict[str, Any]) -> list[dict[str, Any]]:
    """Flatten all parts of a GE or Entry Exam attempt into audit rows for Sheet 2 & PDF."""
    parts = eval_data.get("parts") if isinstance(eval_data, dict) else {}
    if not isinstance(parts, dict):
        return []
    section_order = [
        ("grammar", "Grammar"),
        ("reading", "Reading"),
        ("writing", "Writing"),
        ("partA", "Part A (Task 1)"),
        ("partB", "Part B (Task 2)"),
        ("partC", "Part C (Grammar)"),
        ("partD", "Part D (Reading)"),
    ]
    rows: list[dict[str, Any]] = []
    q_num = 0
    for pk, label in section_order:
        block = parts.get(pk)
        if not isinstance(block, dict):
            continue
        items = block.get("items")
        if not isinstance(items, list):
            continue
        for item in items:
            if not isinstance(item, dict):
                continue
            q_num += 1
            raw_prompt = str(item.get("sourceText") or item.get("prompt") or "")
            badge, clean_prompt = _extract_badge_and_prompt(raw_prompt)
            if not badge and item.get("subsectionLabel"):
                badge = str(item.get("subsectionLabel"))
            user_ans = item.get("userAnswer")
            if isinstance(user_ans, list):
                user_ans_str = " | ".join(str(x) for x in user_ans)
            else:
                user_ans_str = str(user_ans or "")
            model_ans = item.get("modelTranslation") or item.get("correctAnswer") or ""
            if isinstance(model_ans, list):
                model_ans_str = " | ".join(str(x) for x in model_ans)
            else:
                model_ans_str = str(model_ans)

            max_s = float(item.get("maxScore") or (1.0 if pk in ("grammar", "reading", "writing", "partC", "partD") else 2.0))
            final_score = float(item.get("score") or 0.0)
            final_status = str(item.get("status") or item.get("verdict") or ("correct" if item.get("isCorrect") else "incorrect")).lower()
            orig_score = float(item.get("originalScore") if item.get("originalScore") is not None else final_score)
            orig_status = str(item.get("originalStatus") or final_status).lower()
            orig_graded_by = str(
                item.get("originalGradedBy")
                or item.get("gradedBy")
                or ("ai" if item.get("source") == "openrouter_ai" else ("fallback" if item.get("source") in ("deterministic", "offline_deterministic") else "auto"))
            )
            final_graded_by = str(item.get("gradedBy") or orig_graded_by)

            rows.append(
                {
                    "studentName": student_name,
                    "qNum": q_num,
                    "itemId": str(item.get("id") or f"q-{q_num}"),
                    "section": label,
                    "badge": badge,
                    "prompt": clean_prompt,
                    "userAnswer": user_ans_str,
                    "modelAnswer": model_ans_str,
                    "originalGradedBy": orig_graded_by,
                    "finalGradedBy": final_graded_by,
                    "originalStatus": orig_status,
                    "originalScore": orig_score,
                    "finalStatus": final_status,
                    "finalScore": final_score,
                    "maxScore": max_s,
                    "appealNote": str(item.get("appealNote") or ""),
                    "appealStatus": str(item.get("appealStatus") or "none"),
                    "teacherComment": str(item.get("teacherComment") or (item.get("feedback") if item.get("source") == "teacher_override" else "") or ""),
                    "reviewedBy": str(item.get("overriddenBy") or ""),
                    "reviewedAt": str(item.get("overriddenAt") or "")[:16].replace("T", " "),
                }
            )
    return rows


def _format_topic_accuracy_cell(topics: Any) -> str:
    if not isinstance(topics, list) or not topics:
        return "—"
    chunks = []
    for t in topics:
        if not isinstance(t, dict):
            continue
        key = str(t.get("key") or "").upper()
        pct = t.get("percent")
        if key and pct is not None:
            chunks.append(f"{key}:{pct}%")
    return ", ".join(chunks) if chunks else "—"


def _apply_excel_sheet_safety_and_widths(ws: Any, max_row: int, max_col: int, header_row: int, col_widths: dict[int, int]) -> None:
    for row in ws.iter_rows(min_row=1, max_row=max_row, min_col=1, max_col=max_col):
        for cell in row:
            if isinstance(cell.value, str):
                sanitized = _sanitize_excel_cell_value(cell.value)
                if sanitized != cell.value:
                    cell.value = sanitized
                    cell.data_type = "s"
            elif cell.data_type == "f":
                cell.data_type = "s"
            text_val = str(cell.value or "")
            if cell.row > header_row:
                col_widths[cell.column] = max(col_widths.get(cell.column, 10), min(42, len(text_val) + 4))
    for col_idx, width in col_widths.items():
        ws.column_dimensions[get_column_letter(col_idx)].width = max(8, width)


def generate_entry_exam_excel(data: dict[str, Any]) -> bytes:
    """Generate a styled 2-sheet .xlsx report (Summary + Detailed Answers & Appeals Audit) with formula-injection protection."""
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Summary"

    primary_dark = "064E3B"
    accent_green = "059669"
    pass_bg = "D1FAE5"
    pass_fg = "065F46"
    fail_bg = "FEE2E2"
    fail_fg = "991B1B"
    warn_bg = "FEF3C7"
    warn_fg = "92400E"
    summary_bg = "ECFDF5"
    zebra_bg = "F8FAFC"
    border_gray = "CBD5E1"
    text_dark = "0F172A"

    font_title = Font(name="Calibri", size=14, bold=True, color=primary_dark)
    font_sub = Font(name="Calibri", size=10, bold=True, color=accent_green)
    font_header = Font(name="Calibri", size=10, bold=True, color="FFFFFF")
    font_cell = Font(name="Calibri", size=10, color=text_dark)
    font_bold = Font(name="Calibri", size=10, bold=True, color=text_dark)
    font_pass = Font(name="Calibri", size=10, bold=True, color=pass_fg)
    font_fail = Font(name="Calibri", size=10, bold=True, color=fail_fg)
    font_warn = Font(name="Calibri", size=10, bold=True, color=warn_fg)

    fill_header = PatternFill(start_color=primary_dark, end_color=primary_dark, fill_type="solid")
    fill_pass = PatternFill(start_color=pass_bg, end_color=pass_bg, fill_type="solid")
    fill_fail = PatternFill(start_color=fail_bg, end_color=fail_bg, fill_type="solid")
    fill_warn = PatternFill(start_color=warn_bg, end_color=warn_bg, fill_type="solid")
    fill_summary = PatternFill(start_color=summary_bg, end_color=summary_bg, fill_type="solid")
    fill_zebra = PatternFill(start_color=zebra_bg, end_color=zebra_bg, fill_type="solid")
    fill_white = PatternFill(start_color="FFFFFF", end_color="FFFFFF", fill_type="solid")

    thin = Side(border_style="thin", color=border_gray)
    border = Border(left=thin, right=thin, top=thin, bottom=thin)

    align_c = Alignment(horizontal="center", vertical="center", wrap_text=True)
    align_l = Alignment(horizontal="left", vertical="center", wrap_text=True)

    exam = data["exam"]
    flt = data["filters"]
    summary = data["summary"]
    is_ge = str(exam.get("examSubtype") or "").lower() == "general_english"
    max_s = exam.get("maxScores") or {"partA": 30, "partB": 30, "partC": 40, "partD": 5, "total": 105}

    total_cols = 20
    last_col_letter = get_column_letter(total_cols)
    ws.merge_cells(f"A1:{last_col_letter}1")
    report_heading = "GENERAL ENGLISH EXAM RESULTS" if is_ge else "IELTS ENTRY EXAM RESULTS"
    ws["A1"] = _sanitize_excel_cell_value(f"{os.environ.get('CENTER_NAME', 'BESTWAY ACADEMY')} — {report_heading}")
    ws["A1"].font = font_title
    ws["A1"].alignment = align_c

    ws.merge_cells(f"A2:{last_col_letter}2")
    ws["A2"] = _sanitize_excel_cell_value(
        f"Exam: {exam['title']}   |   Group: {flt['groupName']}   |   "
        f"Passing Threshold: {exam['passingScorePercent']:g}%   |   Exported: {data['exportedAt']}"
    )
    ws["A2"].font = font_sub
    ws["A2"].alignment = align_c

    if is_ge:
        sec_headers = [
            f"Writing (/{int(round(max_s.get('writing', max_s.get('partA', 0))))})",
            "CEFR",
            f"Grammar (/{int(round(max_s.get('grammar', max_s.get('partC', 0))))})",
            f"Reading (/{int(round(max_s.get('reading', max_s.get('partD', 0))))})",
        ]
    else:
        sec_headers = [
            f"Part A (/{int(round(max_s.get('partA', 30)))})",
            f"Part B (/{int(round(max_s.get('partB', 30)))})",
            f"Part C (/{int(round(max_s.get('partC', 40)))})",
            f"Reading (/{int(round(max_s.get('partD', 5)))})",
        ]

    headers = [
        "#",
        "Student Name",
        "Group",
        *sec_headers,
        f"Final Score (/{int(round(max_s.get('total', 105)))})",
        "Percent (%)",
        "Status (O'tgan / O'tmagan)",
        "Violations",
        "Submitted At",
        "Review Status",
        "Original Score",
        "Score Delta",
        "C1-C8 Topic Accuracy",
        "Appeals (Pending/Resolved)",
        "Fallback Items",
        "Finalized By",
        "Finalized At",
    ]

    header_row = 4
    ws.row_dimensions[header_row].height = 26
    ws.freeze_panes = f"A{header_row + 1}"
    ws.page_setup.orientation = ws.ORIENTATION_LANDSCAPE
    ws.page_setup.fitToWidth = 1
    ws.page_setup.fitToHeight = 0

    for col_idx, label in enumerate(headers, start=1):
        cell = ws.cell(row=header_row, column=col_idx, value=label)
        cell.font = font_header
        cell.fill = fill_header
        cell.alignment = align_c
        cell.border = border

    row_num = header_row + 1
    for r in data["rows"]:
        row_fill = fill_zebra if row_num % 2 == 0 else fill_white
        rev_status = str(r.get("reviewStatus") or "auto_graded")
        rev_fill = fill_pass if rev_status == "finalized" else (fill_warn if rev_status == "appeal_pending" else row_fill)
        rev_font = font_pass if rev_status == "finalized" else (font_warn if rev_status == "appeal_pending" else font_cell)
        delta_val = float(r.get("scoreDelta") or 0.0)
        delta_str = f"{delta_val:+.2f}".rstrip("0").rstrip(".") if delta_val != 0 else "0"
        if delta_str.startswith(("+", "-")):
            # Keep numeric delta safe as float so Excel does not treat it as formula text
            delta_cell_val: Any = round(delta_val, 2)
        else:
            delta_cell_val = 0

        sec_vals = (
            [
                (r.get("writingScore", r["partAScore"]), align_c, font_cell, row_fill),
                (r.get("cefrLevel") or "—", align_c, font_bold, row_fill),
                (r.get("grammarScore", r["partCScore"]), align_c, font_cell, row_fill),
                (r.get("readingScore", r["partDScore"]), align_c, font_cell, row_fill),
            ]
            if is_ge
            else [
                (r["partAScore"], align_c, font_cell, row_fill),
                (r["partBScore"], align_c, font_cell, row_fill),
                (r["partCScore"], align_c, font_cell, row_fill),
                (r["partDScore"], align_c, font_cell, row_fill),
            ]
        )

        values = [
            (r["index"], align_c, font_cell, row_fill),
            (r["studentName"], align_l, font_bold, row_fill),
            (r["groupName"], align_l, font_cell, row_fill),
            *sec_vals,
            (r["totalScore"], align_c, font_bold, row_fill),
            (f"{r['percent']:.1f}%", align_c, font_bold, row_fill),
            (r["statusUz"], align_c, font_pass if r["passed"] else font_fail, fill_pass if r["passed"] else fill_fail),
            (r["violations"], align_c, font_fail if r["violations"] > 0 else font_cell, row_fill),
            (r["submittedAt"], align_c, font_cell, row_fill),
            (rev_status, align_c, rev_font, rev_fill),
            (r.get("originalTotalScore", r["totalScore"]), align_c, font_cell, row_fill),
            (delta_cell_val, align_c, font_pass if delta_val > 0 else (font_fail if delta_val < 0 else font_cell), row_fill),
            (_format_topic_accuracy_cell(r.get("topicAccuracy")), align_l, font_cell, row_fill),
            (f"{int(r.get('pendingAppealsCount') or 0)} / {int(r.get('resolvedAppealsCount') or 0)}", align_c, font_cell, row_fill),
            (int(r.get("fallbackItemCount") or 0), align_c, font_warn if int(r.get("fallbackItemCount") or 0) > 0 else font_cell, row_fill),
            (r.get("finalizedBy") or "—", align_l, font_cell, row_fill),
            (r.get("finalizedAt") or "—", align_c, font_cell, row_fill),
        ]
        for col_idx, (val, align, fnt, fl) in enumerate(values, start=1):
            c = ws.cell(row=row_num, column=col_idx, value=_sanitize_excel_cell_value(val))
            c.font = fnt
            c.fill = fl
            c.alignment = align
            c.border = border
        row_num += 1

    # Summary Footer Row (keeps exact row offset & summary text expected by existing tests)
    footer_row = row_num + 1
    ws.merge_cells(start_row=footer_row, start_column=1, end_row=footer_row, end_column=3)
    ws.cell(
        row=footer_row,
        column=1,
        value=f"SUMMARY — Total: {summary['total']} | Passed: {summary['passed']} | Failed: {summary['failed']}",
    )
    ws.cell(row=footer_row, column=8, value=f"Avg: {_fmt_score(summary['avgScore'])}")
    ws.cell(row=footer_row, column=9, value=f"{summary['avgPercent']:.1f}%")
    ws.cell(row=footer_row, column=10, value=f"Pass Rate: {summary['passRate']:.1f}%")
    ws.cell(row=footer_row, column=13, value=f"Finalized: {summary.get('finalizedCount', 0)}")
    for c_idx in range(1, total_cols + 1):
        cell = ws.cell(row=footer_row, column=c_idx)
        cell.font = font_bold
        cell.fill = fill_summary
        cell.border = border
        cell.alignment = align_l if c_idx == 1 else align_c

    col_widths: dict[int, int] = {i: len(h) + 4 for i, h in enumerate(headers, start=1)}
    _apply_excel_sheet_safety_and_widths(ws, footer_row, total_cols, header_row, col_widths)

    # Sheet 2: Detailed Answers & Appeals Audit
    ws2 = wb.create_sheet(title="Detailed Answers & Audit")
    audit_headers = [
        "Student",
        "Q#",
        "Section",
        "Topic / Task Badge",
        "Prompt",
        "Student Answer",
        "Model Translation / Correct Answer",
        "Original GradedBy",
        "Original Status & Score",
        "Final Status & Score",
        "Student Appeal Note",
        "Appeal Status",
        "Teacher Comment",
        "Reviewed By",
        "Reviewed At",
    ]
    audit_cols = len(audit_headers)
    ws2.merge_cells(f"A1:{get_column_letter(audit_cols)}1")
    ws2["A1"] = _sanitize_excel_cell_value(f"{exam['title']} — Detailed Answers, Appeals & Teacher Override Audit")
    ws2["A1"].font = font_title
    ws2["A1"].alignment = align_c

    ws2.row_dimensions[3].height = 24
    ws2.freeze_panes = "A4"
    for col_idx, label in enumerate(audit_headers, start=1):
        c = ws2.cell(row=3, column=col_idx, value=label)
        c.font = font_header
        c.fill = fill_header
        c.alignment = align_c
        c.border = border

    audit_row = 4
    for r in data["rows"]:
        eval_data = r.get("evaluation")
        if not isinstance(eval_data, dict):
            continue
        for item in _flatten_attempt_audit_items(r["studentName"], eval_data):
            r_fill = fill_zebra if audit_row % 2 == 0 else fill_white
            app_status = item["appealStatus"]
            app_fill = fill_warn if app_status == "pending" else (fill_pass if app_status == "accepted" else (fill_fail if app_status == "rejected" else r_fill))
            orig_str = f"{item['originalStatus']} ({_fmt_score(item['originalScore'])}/{_fmt_score(item['maxScore'])})"
            final_str = f"{item['finalStatus']} ({_fmt_score(item['finalScore'])}/{_fmt_score(item['maxScore'])})"
            vals = [
                (item["studentName"], align_l, font_bold, r_fill),
                (item["qNum"], align_c, font_cell, r_fill),
                (item["section"], align_c, font_cell, r_fill),
                (item["badge"] or "—", align_c, font_cell, r_fill),
                (item["prompt"], align_l, font_cell, r_fill),
                (item["userAnswer"] or "—", align_l, font_cell, r_fill),
                (item["modelAnswer"] or "—", align_l, font_cell, r_fill),
                (item["originalGradedBy"], align_c, font_warn if item["originalGradedBy"] == "fallback" else font_cell, r_fill),
                (orig_str, align_c, font_cell, r_fill),
                (final_str, align_c, font_bold, r_fill),
                (item["appealNote"] or "—", align_l, font_cell, r_fill),
                (app_status, align_c, font_bold if app_status != "none" else font_cell, app_fill),
                (item["teacherComment"] or "—", align_l, font_cell, r_fill),
                (item["reviewedBy"] or "—", align_l, font_cell, r_fill),
                (item["reviewedAt"] or "—", align_c, font_cell, r_fill),
            ]
            for col_idx, (val, align, fnt, fl) in enumerate(vals, start=1):
                c = ws2.cell(row=audit_row, column=col_idx, value=_sanitize_excel_cell_value(val))
                c.font = fnt
                c.fill = fl
                c.alignment = align
                c.border = border
            audit_row += 1

    audit_widths: dict[int, int] = {i: len(h) + 4 for i, h in enumerate(audit_headers, start=1)}
    _apply_excel_sheet_safety_and_widths(ws2, max(3, audit_row - 1), audit_cols, 3, audit_widths)

    buf = BytesIO()
    wb.save(buf)
    return buf.getvalue()


def _wrap_pdf_lines(text: str, font_name: str, font_size: float, max_width: float, max_lines: int = 4) -> list[str]:
    clean = re.sub(r"\s+", " ", str(text or "").strip())
    if not clean:
        return ["—"]
    words = clean.split(" ")
    lines: list[str] = []
    cur = ""
    for word in words:
        trial = f"{cur} {word}".strip()
        if stringWidth(trial, font_name, font_size) <= max_width:
            cur = trial
        else:
            if cur:
                lines.append(cur)
                if len(lines) >= max_lines:
                    lines[-1] = lines[-1][: max(4, len(lines[-1]) - 3)] + "..."
                    return lines
            cur = word
    if cur:
        lines.append(cur)
    return lines[:max_lines]


def generate_entry_exam_pdf(data: dict[str, Any]) -> bytes:
    """Generate a styled UTF-8 A4 Landscape PDF report (BestWay Green & White, local DejaVuSans font)."""
    buf = BytesIO()
    width, height = 841.89, 595.28  # A4 Landscape
    doc = canvas.Canvas(buf, pagesize=(width, height))
    font_reg, font_bold = _ensure_utf8_pdf_fonts()

    primary = "#064e3b"
    slate_dark = "#0f172a"
    slate_muted = "#475569"
    border_col = "#cbd5e1"
    pass_bg = "#d1fae5"
    pass_fg = "#065f46"
    fail_bg = "#fee2e2"
    fail_fg = "#991b1b"
    warn_bg = "#fef3c7"
    warn_fg = "#92400e"

    exam = data["exam"]
    flt = data["filters"]
    summary = data["summary"]
    is_ge = str(exam.get("examSubtype") or "").lower() == "general_english"
    max_s = exam.get("maxScores") or {"partA": 30, "partB": 30, "partC": 40, "partD": 5, "total": 105}

    def draw_text(val: Any, x: float, y_top: float, size: float = 8.0, bold: bool = False, color: str = slate_dark, center: bool = False):
        text = str(val)
        fnt = font_bold if bold else font_reg
        doc.setFillColor(HexColor(color))
        if center:
            x = (width - stringWidth(text, fnt, size)) / 2.0
        tx = doc.beginText(x, height - y_top)
        tx.setFont(fnt, size)
        tx.textOut(text)
        doc.drawText(tx)

    columns = (
        [
            ("#", 34),
            ("Student Name", 56),
            ("Group / PIN", 184),
            ("Grammar", 274),
            ("Reading", 326),
            ("Writing", 378),
            ("Orig", 434),
            ("Final", 480),
            ("Percent", 542),
            ("Review", 594),
            ("Appeals", 664),
            ("Status", 714),
            ("Submitted", 764),
        ]
        if is_ge
        else [
            ("#", 34),
            ("Student Name", 56),
            ("Group / PIN", 184),
            (f"Part A", 274),
            (f"Part B", 326),
            (f"Part C", 378),
            (f"Read", 430),
            ("Orig->Final", 474),
            ("Percent", 554),
            ("Review", 604),
            ("Status", 674),
            ("Viol.", 732),
            ("Submitted", 764),
        ]
    )

    def draw_page_header(page_num: int) -> float:
        doc.setStrokeColor(HexColor(primary))
        doc.setLineWidth(1.5)
        doc.rect(20, 20, width - 40, height - 40)

        heading_type = "GENERAL ENGLISH RESULTS REPORT" if is_ge else "IELTS ENTRY EXAM RESULTS REPORT"
        draw_text(
            f"{os.environ.get('CENTER_NAME', 'BESTWAY ACADEMY')} — {heading_type}",
            0,
            42,
            12.5,
            True,
            primary,
            center=True,
        )
        draw_text(
            f"Exam: {str(exam['title'])[:58]}   |   Group: {flt['groupName']}   |   "
            f"Finalized: {summary.get('finalizedCount', 0)}/{summary['total']}   |   Exported: {data['exportedAt']}   |   Page {page_num}",
            0,
            60,
            8.0,
            False,
            slate_muted,
            center=True,
        )

        y = 82.0
        doc.setFillColor(HexColor(primary))
        doc.rect(30, height - y - 6, width - 60, 20, fill=1, stroke=0)
        for label, x_pos in columns:
            draw_text(label, x_pos, y + 1, 7.2, True, "#ffffff")
        return y + 22.0

    page_num = 1
    y = draw_page_header(page_num)
    rows_per_page = 21

    for idx, r in enumerate(data["rows"]):
        if idx > 0 and idx % rows_per_page == 0:
            doc.showPage()
            page_num += 1
            y = draw_page_header(page_num)

        bg = "#ffffff" if idx % 2 == 0 else "#f8fafc"
        doc.setFillColor(HexColor(bg))
        doc.rect(30, height - y - 5, width - 60, 17, fill=1, stroke=0)

        rev = str(r.get("reviewStatus") or "auto_graded")
        draw_text(str(r["index"]), 34, y, 7.8, False, slate_muted)
        draw_text(str(r["studentName"])[:24], 56, y, 7.8, True, slate_dark)
        draw_text(str(r["groupName"])[:16], 184, y, 7.6, False, slate_muted)

        if is_ge:
            draw_text(_fmt_score(r.get("grammarScore", r["partCScore"])), 282, y, 7.8, False, slate_dark)
            draw_text(_fmt_score(r.get("readingScore", r["partDScore"])), 334, y, 7.8, False, slate_dark)
            draw_text(_fmt_score(r.get("writingScore", r["partAScore"])), 386, y, 7.8, False, slate_dark)
            draw_text(_fmt_score(r.get("originalTotalScore", r["totalScore"])), 436, y, 7.8, False, slate_muted)
            draw_text(f"{_fmt_score(r['totalScore'])}/{_fmt_score(r['maxScore'])}", 480, y, 7.8, True, primary)
            draw_text(f"{r['percent']:.1f}%", 542, y, 7.8, True, slate_dark)
            rev_bg = pass_bg if rev == "finalized" else (warn_bg if rev == "appeal_pending" else "#e2e8f0")
            rev_fg = pass_fg if rev == "finalized" else (warn_fg if rev == "appeal_pending" else slate_muted)
            doc.setFillColor(HexColor(rev_bg))
            doc.rect(592, height - y - 4, 66, 13, fill=1, stroke=0)
            draw_text(rev[:12], 596, y, 6.8, True, rev_fg)
            draw_text(f"{int(r.get('pendingAppealsCount') or 0)}/{int(r.get('resolvedAppealsCount') or 0)}", 672, y, 7.6, False, slate_dark)
            doc.setFillColor(HexColor(pass_bg if r["passed"] else fail_bg))
            doc.rect(712, height - y - 4, 48, 13, fill=1, stroke=0)
            draw_text(r["statusUz"][:8], 716, y, 6.8, True, pass_fg if r["passed"] else fail_fg)
            draw_text(str(r["submittedAt"])[:10], 764, y, 7.0, False, slate_muted)
        else:
            draw_text(_fmt_score(r["partAScore"]), 280, y, 7.8, False, slate_dark)
            draw_text(_fmt_score(r["partBScore"]), 332, y, 7.8, False, slate_dark)
            draw_text(_fmt_score(r["partCScore"]), 384, y, 7.8, False, slate_dark)
            draw_text(_fmt_score(r["partDScore"]), 436, y, 7.8, False, slate_dark)
            draw_text(
                f"{_fmt_score(r.get('originalTotalScore', r['totalScore']))}→{_fmt_score(r['totalScore'])}",
                474,
                y,
                7.6,
                True,
                primary,
            )
            draw_text(f"{r['percent']:.1f}%", 554, y, 7.8, True, slate_dark)
            rev_bg = pass_bg if rev == "finalized" else (warn_bg if rev == "appeal_pending" else "#e2e8f0")
            rev_fg = pass_fg if rev == "finalized" else (warn_fg if rev == "appeal_pending" else slate_muted)
            doc.setFillColor(HexColor(rev_bg))
            doc.rect(602, height - y - 4, 66, 13, fill=1, stroke=0)
            draw_text(rev[:12], 606, y, 6.8, True, rev_fg)
            doc.setFillColor(HexColor(pass_bg if r["passed"] else fail_bg))
            doc.rect(672, height - y - 4, 54, 13, fill=1, stroke=0)
            draw_text(r["statusUz"], 676, y, 7.0, True, pass_fg if r["passed"] else fail_fg)
            draw_text(str(r["violations"]), 736, y, 7.8, r["violations"] > 0, fail_fg if r["violations"] > 0 else slate_muted)
            draw_text(str(r["submittedAt"])[:10], 764, y, 7.0, False, slate_muted)
        y += 17.5

    # Summary Footer Box
    y += 10
    if y > height - 70:
        doc.showPage()
        page_num += 1
        y = draw_page_header(page_num) + 6

    doc.setFillColor(HexColor("#ecfdf5"))
    doc.rect(30, height - y - 16, width - 60, 26, fill=1, stroke=0)
    doc.setStrokeColor(HexColor(border_col))
    doc.setLineWidth(0.7)
    doc.rect(30, height - y - 16, width - 60, 26, fill=0, stroke=1)
    summary_line = (
        f"SUMMARY   |   Total: {summary['total']}   |   Passed (O'tgan): {summary['passed']}   |   "
        f"Failed (O'tmagan): {summary['failed']}   |   Pass Rate: {summary['passRate']:.1f}%   |   "
        f"Avg: {_fmt_score(summary['avgScore'])}/{_fmt_score(summary['maxScore'])} ({summary['avgPercent']:.1f}%)   |   "
        f"Finalized: {summary.get('finalizedCount', 0)}"
    )
    draw_text(summary_line, 40, y - 1, 8.2, True, primary)

    doc.showPage()
    doc.save()
    return buf.getvalue()


def get_single_attempt_report_data(actor: Any, exam_id: str, attempt_id: str) -> dict[str, Any]:
    """Load & authorize a single student's exam report (staff authorized; student own finalized only)."""
    attempt = (
        EntryExamAttempt.objects.select_related("student", "group")
        .filter(id=attempt_id, exam_id=exam_id)
        .first()
    )
    if attempt is None:
        raise ContractAPIException("ATTEMPT_NOT_FOUND", "Exam attempt not found.", 404)

    role = getattr(actor, "role", "")
    if role not in ("teacher", "admin", "super_admin"):
        if str(attempt.student_id) != str(getattr(actor, "id", None)):
            raise ContractAPIException("FORBIDDEN", "Not allowed to download another student's report.", 403)
        if str(attempt.review_status or "").lower() != "finalized":
            raise ContractAPIException(
                "REPORT_NOT_FINALIZED",
                "Report download is available once your teacher finalizes the review.",
                403,
            )
    else:
        entry_exam_grading._authorize_staff_for_attempt(actor, attempt, action_label="export")

    test = Test.objects.filter(id=exam_id).first()
    exam_title = test.title if test else str((attempt.evaluation_json or {}).get("examTitle") or "Exam")
    serialized = entry_exam_grading.serialize_entry_exam_attempt(attempt, exam_title=exam_title)
    eval_data = attempt.evaluation_json if isinstance(attempt.evaluation_json, dict) else {}
    student_name = getattr(attempt.student, "name", None) or attempt.student_id
    group_name = getattr(attempt.group, "name", None) or (f"Room {attempt.room_pin}" if attempt.room_pin else "—")

    return {
        "exam": {
            "id": exam_id,
            "title": exam_title,
            "examSubtype": serialized["examSubtype"],
            "passingScorePercent": attempt.passing_score_percent,
            "maxScores": {
                "grammar": attempt.part_c_max,
                "reading": attempt.part_d_max,
                "writing": attempt.part_a_max + attempt.part_b_max,
                "partA": attempt.part_a_max,
                "partB": attempt.part_b_max,
                "partC": attempt.part_c_max,
                "partD": attempt.part_d_max,
                "total": attempt.max_score,
            },
        },
        "filters": {"groupId": attempt.group_id, "groupName": group_name, "status": "all", "attemptScope": "single"},
        "studentName": student_name,
        "groupName": group_name,
        "roomPin": attempt.room_pin or str(eval_data.get("roomPin") or ""),
        "attempt": serialized,
        "items": _flatten_attempt_audit_items(student_name, eval_data),
        "summary": {
            "total": 1,
            "passed": 1 if attempt.passed else 0,
            "failed": 0 if attempt.passed else 1,
            "pending": 0,
            "finalizedCount": 1 if attempt.review_status == "finalized" else 0,
            "passRate": 100.0 if attempt.passed else 0.0,
            "avgScore": attempt.total_score,
            "avgPercent": attempt.percent,
            "maxScore": attempt.max_score,
            "passingScorePercent": attempt.passing_score_percent,
        },
        "rows": [
            {
                "index": 1,
                "attemptId": attempt.id,
                "studentId": attempt.student_id,
                "studentName": student_name,
                "groupId": attempt.group_id,
                "groupName": group_name,
                "roomPin": attempt.room_pin or "",
                "examSubtype": serialized["examSubtype"],
                "partAScore": round(float(attempt.part_a_score or 0.0), 2),
                "partAMax": round(float(attempt.part_a_max or 0.0), 2),
                "partBScore": round(float(attempt.part_b_score or 0.0), 2),
                "partBMax": round(float(attempt.part_b_max or 0.0), 2),
                "partCScore": round(float(attempt.part_c_score or 0.0), 2),
                "partCMax": round(float(attempt.part_c_max or 0.0), 2),
                "partDScore": round(float(attempt.part_d_score or 0.0), 2),
                "partDMax": round(float(attempt.part_d_max or 0.0), 2),
                "grammarScore": round(float(attempt.part_c_score or 0.0), 2),
                "readingScore": round(float(attempt.part_d_score or 0.0), 2),
                "writingScore": round(float((attempt.part_a_score or 0.0) + (attempt.part_b_score or 0.0)), 2),
                "originalTotalScore": serialized["originalTotalScore"],
                "totalScore": round(float(attempt.total_score or 0.0), 2),
                "scoreDelta": serialized["scoreDelta"],
                "maxScore": round(float(attempt.max_score or 0.0), 2),
                "percent": round(float(attempt.percent or 0.0), 1),
                "passed": bool(attempt.passed),
                "cefrLevel": serialized.get("cefrLevel"),
                "statusUz": "O'tgan" if attempt.passed else "O'tmagan",
                "gradingStatus": attempt.grading_status,
                "reviewStatus": attempt.review_status or "auto_graded",
                "pendingAppealsCount": serialized["pendingAppealsCount"],
                "resolvedAppealsCount": serialized["resolvedAppealsCount"],
                "fallbackItemCount": serialized["fallbackItemCount"],
                "finalizedAt": attempt.finalized_at.strftime("%Y-%m-%d %H:%M") if attempt.finalized_at else None,
                "finalizedBy": attempt.finalized_by_name or None,
                "topicAccuracy": serialized.get("topicAccuracy") or [],
                "violations": int(attempt.violations_count or 0),
                "submittedAt": attempt.submitted_at.strftime("%Y-%m-%d %H:%M") if attempt.submitted_at else "—",
                "evaluation": eval_data,
            }
        ],
        "exportedAt": datetime.now().strftime("%Y-%m-%d %H:%M"),
    }


def generate_single_attempt_excel(report: dict[str, Any]) -> bytes:
    """Generate a styled 2-sheet Excel (.xlsx) final report for a single student."""
    return generate_entry_exam_excel(report)


def generate_single_attempt_pdf(report: dict[str, Any]) -> bytes:
    """Generate a clean A4 Portrait BestWay Green & White UTF-8 PDF final report for a single student."""
    buf = BytesIO()
    width, height = 595.28, 841.89  # A4 Portrait
    doc = canvas.Canvas(buf, pagesize=(width, height))
    font_reg, font_bold = _ensure_utf8_pdf_fonts()

    primary = "#064e3b"
    accent = "#059669"
    slate_dark = "#0f172a"
    slate_muted = "#475569"
    border_col = "#cbd5e1"
    soft_green = "#ecfdf5"
    pass_bg = "#d1fae5"
    pass_fg = "#065f46"
    fail_bg = "#fee2e2"
    fail_fg = "#991b1b"
    warn_bg = "#fef3c7"
    warn_fg = "#92400e"

    exam = report["exam"]
    att = report["attempt"]
    items = report["items"]
    is_ge = str(exam.get("examSubtype") or "").lower() == "general_english"
    student_name = str(report["studentName"])
    group_label = str(report["groupName"])
    if report.get("roomPin") and report["roomPin"] not in group_label:
        group_label = f"{group_label} (PIN: {report['roomPin']})"

    def draw_text(val: Any, x: float, y_top: float, size: float = 8.5, bold: bool = False, color: str = slate_dark, right: bool = False):
        text = str(val)
        fnt = font_bold if bold else font_reg
        doc.setFillColor(HexColor(color))
        if right:
            x = x - stringWidth(text, fnt, size)
        tx = doc.beginText(x, height - y_top)
        tx.setFont(fnt, size)
        tx.textOut(text)
        doc.drawText(tx)

    def draw_page_chrome(page_num: int) -> float:
        # Top BestWay green header bar
        doc.setFillColor(HexColor(primary))
        doc.rect(0, height - 64, width, 64, fill=1, stroke=0)
        draw_text(os.environ.get("CENTER_NAME", "BestWay"), 32, 26, 14, True, "#ffffff")
        draw_text(str(exam["title"])[:62], 32, 46, 9.5, False, "#d1fae5")
        draw_text(f"Page {page_num}  |  {report['exportedAt']}", width - 32, 28, 8.0, False, "#d1fae5", right=True)
        rev = str(att.get("reviewStatus") or "auto_graded").upper()
        badge_bg = pass_bg if rev == "FINALIZED" else (warn_bg if rev == "APPEAL_PENDING" else "#e2e8f0")
        badge_fg = pass_fg if rev == "FINALIZED" else (warn_fg if rev == "APPEAL_PENDING" else slate_dark)
        doc.setFillColor(HexColor(badge_bg))
        doc.roundRect(width - 132, height - 54, 100, 16, 4, fill=1, stroke=0)
        draw_text(rev, width - 82 + stringWidth(rev, font_bold, 7.2) / 2, 48, 7.2, True, badge_fg, right=True)
        return 82.0

    page_num = 1
    y = draw_page_chrome(page_num)

    # Student & Summary Card
    doc.setFillColor(HexColor(soft_green))
    doc.roundRect(30, height - y - 82, width - 60, 82, 6, fill=1, stroke=0)
    doc.setStrokeColor(HexColor(accent))
    doc.setLineWidth(0.8)
    doc.roundRect(30, height - y - 82, width - 60, 82, 6, fill=0, stroke=1)

    draw_text(f"Student: {student_name}", 42, y + 16, 10.5, True, primary)
    draw_text(f"Group / Room: {group_label}", 42, y + 32, 8.5, False, slate_muted)
    fin_line = (
        f"Finalized by {att['finalizedBy']} ({str(att['finalizedAt'])[:16].replace('T', ' ')})"
        if att.get("finalizedBy")
        else f"Review status: {att.get('reviewStatus', 'auto_graded')}"
    )
    draw_text(fin_line, 42, y + 48, 8.0, False, slate_muted)
    if is_ge:
        sec_summary = (
            f"Grammar: {_fmt_score(att['partCScore'])}/{_fmt_score(att['partCMax'])}   |   "
            f"Reading: {_fmt_score(att['partDScore'])}/{_fmt_score(att['partDMax'])}   |   "
            f"Writing: {_fmt_score(att['partAScore'])}/{_fmt_score(att['partAMax'])}   |   "
            f"CEFR: {att.get('cefrLevel') or '—'}"
        )
    else:
        sec_summary = (
            f"Part A: {_fmt_score(att['partAScore'])}/{_fmt_score(att['partAMax'])}  |  "
            f"Part B: {_fmt_score(att['partBScore'])}/{_fmt_score(att['partBMax'])}  |  "
            f"Part C: {_fmt_score(att['partCScore'])}/{_fmt_score(att['partCMax'])}  |  "
            f"Reading: {_fmt_score(att['partDScore'])}/{_fmt_score(att['partDMax'])}"
        )
    draw_text(sec_summary, 42, y + 66, 8.2, True, slate_dark)

    delta = float(att.get("scoreDelta") or 0.0)
    delta_txt = f" ({delta:+.2f})" if delta != 0 else ""
    draw_text(
        f"{_fmt_score(att['totalScore'])} / {_fmt_score(att['maxScore'])}  ({att['percent']:.1f}%)",
        width - 42,
        y + 22,
        12.5,
        True,
        primary,
        right=True,
    )
    draw_text(
        f"Original: {_fmt_score(att.get('originalTotalScore', att['totalScore']))}{delta_txt}",
        width - 42,
        y + 38,
        8.0,
        False,
        slate_muted,
        right=True,
    )
    y += 98.0

    # C1-C8 Topic Breakdown (if present)
    topics = att.get("topicAccuracy") or []
    if topics:
        draw_text("Grammar Topic Accuracy (C1–C8)", 32, y, 9.5, True, primary)
        y += 14.0
        col_w = (width - 60) / 4.0
        for t_idx, topic in enumerate(topics):
            col = t_idx % 4
            if t_idx > 0 and col == 0:
                y += 24.0
            tx = 30 + col * col_w
            doc.setFillColor(HexColor("#f8fafc"))
            doc.rect(tx, height - y - 18, col_w - 6, 18, fill=1, stroke=0)
            doc.setStrokeColor(HexColor(border_col))
            doc.setLineWidth(0.5)
            doc.rect(tx, height - y - 18, col_w - 6, 18, fill=0, stroke=1)
            lbl = str(topic.get("label") or topic.get("key") or "")[:16]
            pct = int(topic.get("percent") or 0)
            draw_text(f"{lbl}: {pct}%", tx + 5, y + 12, 7.2, True, pass_fg if pct >= 80 else (warn_fg if pct >= 50 else fail_fg))
        y += 32.0

    # Per-item Answers & Appeal Audit Section
    draw_text("Detailed Answers, Appeals & Teacher Review", 32, y, 9.5, True, primary)
    y += 14.0

    for item in items:
        prompt_lines = _wrap_pdf_lines(item["prompt"], font_bold, 7.6, width - 90, max_lines=2)
        ans_lines = _wrap_pdf_lines(f"Student: {item['userAnswer'] or '—'}", font_reg, 7.3, width - 90, max_lines=2)
        mod_lines = _wrap_pdf_lines(f"Model: {item['modelAnswer'] or '—'}", font_reg, 7.3, width - 90, max_lines=2)
        extra_lines: list[str] = []
        if item["appealNote"] or item["appealStatus"] != "none":
            extra_lines.extend(
                _wrap_pdf_lines(
                    f"Appeal ({item['appealStatus']}): {item['appealNote'] or '—'}",
                    font_reg,
                    7.2,
                    width - 90,
                    max_lines=2,
                )
            )
        if item["teacherComment"]:
            extra_lines.extend(
                _wrap_pdf_lines(
                    f"Teacher ({item['reviewedBy'] or 'staff'}): {item['teacherComment']}",
                    font_bold,
                    7.2,
                    width - 90,
                    max_lines=2,
                )
            )

        card_h = 24 + (len(prompt_lines) + len(ans_lines) + len(mod_lines) + len(extra_lines)) * 10.5
        if y + card_h > height - 34:
            doc.showPage()
            page_num += 1
            y = draw_page_chrome(page_num)

        doc.setFillColor(HexColor("#ffffff"))
        doc.rect(30, height - y - card_h, width - 60, card_h, fill=1, stroke=0)
        doc.setStrokeColor(HexColor(border_col))
        doc.setLineWidth(0.5)
        doc.rect(30, height - y - card_h, width - 60, card_h, fill=0, stroke=1)

        header_left = f"#{item['qNum']}  {item['section']}" + (f" · {item['badge']}" if item["badge"] else "")
        draw_text(header_left, 38, y + 12, 7.6, True, primary)

        score_hdr = (
            f"Orig: {_fmt_score(item['originalScore'])} -> Final: {_fmt_score(item['finalScore'])}/{_fmt_score(item['maxScore'])} "
            f"[{item['finalStatus'].upper()}]"
            if item["originalScore"] != item["finalScore"] or item["finalGradedBy"] == "teacher"
            else f"{_fmt_score(item['finalScore'])}/{_fmt_score(item['maxScore'])} [{item['finalStatus'].upper()} · {item['finalGradedBy']}]"
        )
        sc_col = pass_fg if item["finalStatus"] == "correct" else (warn_fg if item["finalStatus"] == "partial" else fail_fg)
        draw_text(score_hdr, width - 38, y + 12, 7.3, True, sc_col, right=True)

        cy = y + 24
        for ln in prompt_lines:
            draw_text(ln, 38, cy, 7.6, True, slate_dark)
            cy += 10.5
        for ln in ans_lines:
            draw_text(ln, 38, cy, 7.3, False, slate_dark)
            cy += 10.5
        for ln in mod_lines:
            draw_text(ln, 38, cy, 7.3, False, accent)
            cy += 10.5
        for ln in extra_lines:
            draw_text(ln, 38, cy, 7.2, False, slate_muted)
            cy += 10.5

        y += card_h + 6.0

    doc.showPage()
    doc.save()
    return buf.getvalue()

