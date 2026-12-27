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

from . import entry_exam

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
    status_filter: str | None = None,
    attempt_scope: str = "first",
) -> dict[str, Any]:
    """Fetch Entry Exam results with zero N+1 queries, teacher/admin RBAC, and summary aggregates."""
    role = getattr(actor, "role", None)
    if role not in ("teacher", "admin", "super_admin"):
        raise ContractAPIException("FORBIDDEN", "Teacher or admin access required.", 403)

    test = Test.objects.filter(id=exam_id).first()
    if test is None:
        raise ContractAPIException("TEST_NOT_FOUND", "Exam not found.", 404)

    meta = test.section_question_counts if isinstance(test.section_question_counts, dict) else {}
    spec = meta.get("examSpec") if isinstance(meta.get("examSpec"), dict) else {}
    max_scores = meta.get("maxScores") or (
        entry_exam.compute_entry_exam_max_scores(spec)
        if entry_exam.is_entry_exam_payload(spec)
        else {"partA": 30.0, "partB": 30.0, "partC": 40.0, "partD": 5.0, "total": 105.0}
    )
    passing_pct = float(
        spec.get("passingScorePercent")
        or meta.get("passingScorePercent")
        or entry_exam.DEFAULT_PASSING_SCORE_PERCENT
    )

    clean_group_id = (group_id or "").strip() or None
    selected_group_name = "All Groups"
    if clean_group_id:
        grp = Group.objects.filter(id=clean_group_id).first()
        if grp is None:
            raise ContractAPIException("GROUP_NOT_FOUND", "Group not found.", 404)
        if role == "teacher" and grp.teacher_id != actor.id:
            raise ContractAPIException("FORBIDDEN", "You do not have access to this group.", 403)
        selected_group_name = grp.name

    # Single query with select_related("student", "group") — zero N+1!
    qs = (
        EntryExamAttempt.objects.filter(exam_id=test.id, submitted_at__isnull=False)
        .select_related("student", "group")
        .order_by("submitted_at", "id")
    )
    if clean_group_id:
        qs = qs.filter(group_id=clean_group_id)
    elif role == "teacher":
        owned_group_ids = list(Group.objects.filter(teacher_id=actor.id).values_list("id", flat=True))
        if owned_group_ids:
            qs = qs.filter(group_id__in=owned_group_ids)
        else:
            qs = qs.none()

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
        group_name = getattr(att.group, "name", None) or "—"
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
        rows.append(
            {
                "index": idx,
                "attemptId": att.id,
                "studentId": att.student_id,
                "studentName": student_name,
                "groupId": att.group_id,
                "groupName": group_name,
                "partAScore": round(float(att.part_a_score or 0.0), 1),
                "partAMax": round(float(att.part_a_max or max_scores["partA"]), 1),
                "partBScore": round(float(att.part_b_score or 0.0), 1),
                "partBMax": round(float(att.part_b_max or max_scores["partB"]), 1),
                "partCScore": round(float(att.part_c_score or 0.0), 1),
                "partCMax": round(float(att.part_c_max or max_scores["partC"]), 1),
                "partDScore": round(float(att.part_d_score or 0.0), 1),
                "partDMax": round(float(att.part_d_max or max_scores["partD"]), 1),
                "totalScore": round(float(att.total_score or 0.0), 1),
                "maxScore": round(float(att.max_score or max_scores["total"]), 1),
                "percent": round(float(att.percent or 0.0), 1),
                "passed": bool(att.passed) and not _is_pending(att),
                "statusUz": "Kutilmoqda" if _is_pending(att) else ("O'tgan" if att.passed else "O'tmagan"),
                "gradingStatus": att.grading_status,
                "violations": int(att.violations_count or 0),
                "submittedAt": submitted_str,
                "submittedAtIso": att.submitted_at.isoformat() if att.submitted_at else None,
            }
        )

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
            "passingScorePercent": passing_pct,
            "maxScores": max_scores,
        },
        "filters": {
            "groupId": clean_group_id,
            "groupName": selected_group_name,
            "status": norm_status,
            "attemptScope": attempt_scope,
        },
        "groups": groups_list,
        "summary": {
            "total": total_students,
            "passed": passed_count,
            "failed": failed_count,
            "pending": pending_count,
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
        return f"{val:g}" if float(val).is_integer() else f"{val:.1f}"
    return "—"


def generate_entry_exam_excel(data: dict[str, Any]) -> bytes:
    """Generate a styled .xlsx Entry Exam Results report using openpyxl."""
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Entry Exam Results"

    primary_dark = "064E3B"
    accent_green = "059669"
    pass_bg = "D1FAE5"
    pass_fg = "065F46"
    fail_bg = "FEE2E2"
    fail_fg = "991B1B"
    summary_bg = "ECFDF5"
    zebra_bg = "F8FAFC"
    border_gray = "CBD5E1"
    text_dark = "0F172A"
    text_muted = "475569"

    font_title = Font(name="Calibri", size=15, bold=True, color=primary_dark)
    font_sub = Font(name="Calibri", size=10, bold=True, color=accent_green)
    font_meta = Font(name="Calibri", size=10, color=text_muted)
    font_header = Font(name="Calibri", size=10, bold=True, color="FFFFFF")
    font_cell = Font(name="Calibri", size=10, color=text_dark)
    font_bold = Font(name="Calibri", size=10, bold=True, color=text_dark)
    font_pass = Font(name="Calibri", size=10, bold=True, color=pass_fg)
    font_fail = Font(name="Calibri", size=10, bold=True, color=fail_fg)

    fill_header = PatternFill(start_color=primary_dark, end_color=primary_dark, fill_type="solid")
    fill_pass = PatternFill(start_color=pass_bg, end_color=pass_bg, fill_type="solid")
    fill_fail = PatternFill(start_color=fail_bg, end_color=fail_bg, fill_type="solid")
    fill_summary = PatternFill(start_color=summary_bg, end_color=summary_bg, fill_type="solid")
    fill_zebra = PatternFill(start_color=zebra_bg, end_color=zebra_bg, fill_type="solid")
    fill_white = PatternFill(start_color="FFFFFF", end_color="FFFFFF", fill_type="solid")

    thin = Side(border_style="thin", color=border_gray)
    border = Border(left=thin, right=thin, top=thin, bottom=thin)

    align_c = Alignment(horizontal="center", vertical="center")
    align_l = Alignment(horizontal="left", vertical="center")

    exam = data["exam"]
    flt = data["filters"]
    summary = data["summary"]
    max_s = exam.get("maxScores") or {"partA": 30, "partB": 30, "partC": 40, "partD": 5, "total": 105}

    ws.merge_cells("A1:L1")
    ws["A1"] = os.environ.get("CENTER_NAME", "BESTWAY ACADEMY") + " — IELTS ENTRY EXAM RESULTS"
    ws["A1"].font = font_title
    ws["A1"].alignment = align_c

    ws.merge_cells("A2:L2")
    ws["A2"] = (
        f"Exam: {exam['title']}   |   Group: {flt['groupName']}   |   "
        f"Passing Threshold: {exam['passingScorePercent']:g}%   |   Exported: {data['exportedAt']}"
    )
    ws["A2"].font = font_sub
    ws["A2"].alignment = align_c

    headers = [
        "#",
        "Student Name",
        "Group",
        f"Part A (/{int(round(max_s.get('partA', 30)))})",
        f"Part B (/{int(round(max_s.get('partB', 30)))})",
        f"Part C (/{int(round(max_s.get('partC', 40)))})",
        f"Reading (/{int(round(max_s.get('partD', 5)))})",
        f"Total (/{int(round(max_s.get('total', 105)))})",
        "Percent (%)",
        "Status (O'tgan / O'tmagan)",
        "Violations",
        "Submitted At",
    ]

    header_row = 4
    ws.row_dimensions[header_row].height = 24
    for col_idx, label in enumerate(headers, start=1):
        cell = ws.cell(row=header_row, column=col_idx, value=label)
        cell.font = font_header
        cell.fill = fill_header
        cell.alignment = align_c
        cell.border = border

    row_num = header_row + 1
    for r in data["rows"]:
        row_fill = fill_zebra if row_num % 2 == 0 else fill_white
        values = [
            (r["index"], align_c, font_cell, row_fill),
            (r["studentName"], align_l, font_bold, row_fill),
            (r["groupName"], align_l, font_cell, row_fill),
            (r["partAScore"], align_c, font_cell, row_fill),
            (r["partBScore"], align_c, font_cell, row_fill),
            (r["partCScore"], align_c, font_cell, row_fill),
            (r["partDScore"], align_c, font_cell, row_fill),
            (r["totalScore"], align_c, font_bold, row_fill),
            (f"{r['percent']:.1f}%", align_c, font_bold, row_fill),
            (r["statusUz"], align_c, font_pass if r["passed"] else font_fail, fill_pass if r["passed"] else fill_fail),
            (r["violations"], align_c, font_fail if r["violations"] > 0 else font_cell, row_fill),
            (r["submittedAt"], align_c, font_cell, row_fill),
        ]
        for col_idx, (val, align, fnt, fl) in enumerate(values, start=1):
            c = ws.cell(row=row_num, column=col_idx, value=val)
            c.font = fnt
            c.fill = fl
            c.alignment = align
            c.border = border
        row_num += 1

    # Summary Footer Row
    footer_row = row_num + 1
    ws.merge_cells(start_row=footer_row, start_column=1, end_row=footer_row, end_column=3)
    ws.cell(row=footer_row, column=1, value=f"SUMMARY — Total: {summary['total']} | Passed: {summary['passed']} | Failed: {summary['failed']}")
    ws.cell(row=footer_row, column=8, value=f"Avg: {_fmt_score(summary['avgScore'])}")
    ws.cell(row=footer_row, column=9, value=f"{summary['avgPercent']:.1f}%")
    ws.cell(row=footer_row, column=10, value=f"Pass Rate: {summary['passRate']:.1f}%")
    for c_idx in range(1, 13):
        cell = ws.cell(row=footer_row, column=c_idx)
        cell.font = font_bold
        cell.fill = fill_summary
        cell.border = border
        cell.alignment = align_l if c_idx == 1 else align_c

    # Auto-fit column widths + formula injection protection (all rows including title/subtitle)
    col_widths: dict[int, int] = {i: len(h) + 4 for i, h in enumerate(headers, start=1)}
    formula_prefixes = ("=", "+", "-", "@", "\t", "\r")
    for row in ws.iter_rows(min_row=1, max_row=footer_row, min_col=1, max_col=12):
        for cell in row:
            if isinstance(cell.value, str) and cell.value != "-" and cell.value.startswith(formula_prefixes):
                cell.value = "'" + cell.value
                cell.data_type = "s"
            elif cell.data_type == "f":
                cell.data_type = "s"
            text_val = str(cell.value or "")
            if cell.row > header_row and cell.row < footer_row:
                col_widths[cell.column] = max(col_widths.get(cell.column, 10), min(36, len(text_val) + 4))
    for col_idx, width in col_widths.items():
        ws.column_dimensions[get_column_letter(col_idx)].width = max(8, width)

    buf = BytesIO()
    wb.save(buf)
    return buf.getvalue()


def generate_entry_exam_pdf(data: dict[str, Any]) -> bytes:
    """Generate a styled A4 Landscape PDF Entry Exam Results report using ReportLab."""
    buf = BytesIO()
    width, height = 841.89, 595.28  # A4 Landscape so all 12 columns fit cleanly
    doc = canvas.Canvas(buf, pagesize=(width, height))

    primary = "#064e3b"
    accent = "#059669"
    slate_dark = "#0f172a"
    slate_muted = "#475569"
    border_col = "#cbd5e1"
    pass_bg = "#d1fae5"
    pass_fg = "#065f46"
    fail_bg = "#fee2e2"
    fail_fg = "#991b1b"

    exam = data["exam"]
    flt = data["filters"]
    summary = data["summary"]
    max_s = exam.get("maxScores") or {"partA": 30, "partB": 30, "partC": 40, "partD": 5, "total": 105}

    def draw_text(val: Any, x: float, y_top: float, size: float = 8.5, font: str = "Helvetica", color: str = slate_dark, center: bool = False):
        text = str(val)
        doc.setFillColor(HexColor(color))
        if center:
            x = (width - stringWidth(text, font, size)) / 2.0
        tx = doc.beginText(x, height - y_top)
        tx.setFont(font, size)
        tx.textOut(text)
        doc.drawText(tx)

    columns = [
        ("#", 36),
        ("Student Name", 60),
        ("Group", 195),
        (f"Part A (/{int(round(max_s.get('partA', 30)))})", 295),
        (f"Part B (/{int(round(max_s.get('partB', 30)))})", 362),
        (f"Part C (/{int(round(max_s.get('partC', 40)))})", 429),
        (f"Reading (/{int(round(max_s.get('partD', 5)))})", 496),
        ("Total", 566),
        ("Percent", 614),
        ("Status", 666),
        ("Viol.", 728),
        ("Submitted At", 756),
    ]

    def draw_page_header(page_num: int) -> float:
        doc.setStrokeColor(HexColor(primary))
        doc.setLineWidth(1.5)
        doc.rect(20, 20, width - 40, height - 40)

        draw_text(
            f"{os.environ.get('CENTER_NAME', 'BESTWAY ACADEMY')} — IELTS ENTRY EXAM RESULTS REPORT",
            0,
            42,
            13,
            "Helvetica-Bold",
            primary,
            center=True,
        )
        draw_text(
            f"Exam: {exam['title'][:65]}   |   Group: {flt['groupName']}   |   "
            f"Pass Threshold: {exam['passingScorePercent']:g}%   |   Exported: {data['exportedAt']}   |   Page {page_num}",
            0,
            60,
            8.5,
            "Helvetica",
            slate_muted,
            center=True,
        )

        y = 82.0
        doc.setFillColor(HexColor(primary))
        doc.rect(30, height - y - 6, width - 60, 20, fill=1, stroke=0)
        for label, x_pos in columns:
            draw_text(label, x_pos, y + 1, 7.5, "Helvetica-Bold", "#ffffff")
        return y + 22.0

    page_num = 1
    y = draw_page_header(page_num)
    rows_per_page = 22

    for idx, r in enumerate(data["rows"]):
        if idx > 0 and idx % rows_per_page == 0:
            doc.showPage()
            page_num += 1
            y = draw_page_header(page_num)

        bg = "#ffffff" if idx % 2 == 0 else "#f8fafc"
        doc.setFillColor(HexColor(bg))
        doc.rect(30, height - y - 5, width - 60, 17, fill=1, stroke=0)

        draw_text(str(r["index"]), 36, y, 8, "Helvetica", slate_muted)
        draw_text(r["studentName"][:26], 60, y, 8, "Helvetica-Bold", slate_dark)
        draw_text(r["groupName"][:18], 195, y, 8, "Helvetica", slate_muted)
        draw_text(_fmt_score(r["partAScore"]), 308, y, 8, "Helvetica", slate_dark)
        draw_text(_fmt_score(r["partBScore"]), 375, y, 8, "Helvetica", slate_dark)
        draw_text(_fmt_score(r["partCScore"]), 442, y, 8, "Helvetica", slate_dark)
        draw_text(_fmt_score(r["partDScore"]), 512, y, 8, "Helvetica", slate_dark)
        draw_text(f"{_fmt_score(r['totalScore'])}/{_fmt_score(r['maxScore'])}", 566, y, 8, "Helvetica-Bold", primary)
        draw_text(f"{r['percent']:.1f}%", 614, y, 8, "Helvetica-Bold", slate_dark)

        # Green / Red status pill
        doc.setFillColor(HexColor(pass_bg if r["passed"] else fail_bg))
        doc.rect(662, height - y - 4, 58, 13, fill=1, stroke=0)
        draw_text(r["statusUz"], 668, y, 7.5, "Helvetica-Bold", pass_fg if r["passed"] else fail_fg)

        draw_text(str(r["violations"]), 732, y, 8, "Helvetica-Bold" if r["violations"] > 0 else "Helvetica", fail_fg if r["violations"] > 0 else slate_muted)
        draw_text(r["submittedAt"][:16], 756, y, 7.2, "Helvetica", slate_muted)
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
        f"Avg Score: {_fmt_score(summary['avgScore'])}/{_fmt_score(summary['maxScore'])} ({summary['avgPercent']:.1f}%)"
    )
    draw_text(summary_line, 40, y - 1, 9, "Helvetica-Bold", primary)

    doc.showPage()
    doc.save()
    return buf.getvalue()
