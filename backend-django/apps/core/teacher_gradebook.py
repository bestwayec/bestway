"""Teacher and admin All-Students Exam Results / Band Gradebook service and view."""
from django.db import connection
from django.db.models import Q
from rest_framework.decorators import api_view, permission_classes
from rest_framework.permissions import AllowAny

from apps.legacy_schema.models import Group, MockAttempt, StudentProfile

from .classroom_results import assignment_attempts
from .classroom_roster import active_enrollments
from .homework_scoring import ASSIGNMENT_KEY
from .mock_attempt_views import success
from .mock_attempts import fail, iso
from .mock_scoring import effective_ielts_section_band, grading_system_for_exam
from .mock_submissions import band_tables
from .models import HomeworkAssignment, HomeworkSubmission
from .views import require_authenticated, require_role


def _live_supervised_attempt_ids(teacher_id):
    """Return attempt IDs from live exam sessions supervised by the given teacher."""
    with connection.cursor() as cursor:
        cursor.execute("SELECT to_regclass(%s) IS NOT NULL", ['"LiveExamParticipant"'])
        if not cursor.fetchone()[0]:
            return set()
        cursor.execute(
            '''SELECT p.attempt_id
               FROM "LiveExamParticipant" p
               JOIN "LiveExamSession" s ON s.id = p.session_id
               WHERE s.teacher_id = %s AND p.attempt_id IS NOT NULL''',
            [teacher_id],
        )
        return {row[0] for row in cursor.fetchall() if row[0]}


def _attempt_group_map(attempts, *, teacher_id=None):
    """Resolve (group_id, group_name) for each attempt from linked homework or active student roster."""
    attempt_ids = [a.id for a in attempts]
    student_ids = {a.student_id for a in attempts}
    result = {}

    # 1. Explicit assignment links (media_state marker or HomeworkSubmission)
    marker_ids = {
        (a.media_state or {}).get(ASSIGNMENT_KEY)
        for a in attempts
        if isinstance(a.media_state, dict) and a.media_state.get(ASSIGNMENT_KEY)
    }
    sub_by_attempt = {}
    if attempt_ids:
        for sub in HomeworkSubmission.objects.filter(
            attempt_id__in=attempt_ids, source="exam_attempt",
        ).select_related("assignment__cohort__classroom"):
            sub_by_attempt[sub.attempt_id] = sub.assignment
            if sub.assignment_id:
                marker_ids.add(sub.assignment_id)

    assignment_by_id = {}
    if marker_ids:
        for hw in HomeworkAssignment.objects.filter(id__in=marker_ids).select_related("cohort__classroom"):
            assignment_by_id[hw.id] = hw

    for a in attempts:
        marker = (a.media_state or {}).get(ASSIGNMENT_KEY) if isinstance(a.media_state, dict) else None
        hw = assignment_by_id.get(marker) or sub_by_attempt.get(a.id)
        if hw and hw.cohort:
            classroom = hw.cohort.classroom
            if classroom:
                if teacher_id is None or classroom.teacher_id == teacher_id:
                    result[a.id] = (classroom.id, classroom.name)
            elif teacher_id is None:
                result[a.id] = (f"cohort:{hw.cohort.id}", hw.cohort.name)

    # 2. Fallback to active classroom enrollment / student profile group
    missing_student_ids = {a.student_id for a in attempts if a.id not in result}
    student_group = {}
    if missing_student_ids:
        enrollments = active_enrollments(student_id__in=missing_student_ids).select_related("group")
        if teacher_id is not None:
            teacher_enrollments = enrollments.filter(group__teacher_id=teacher_id)
            for enr in teacher_enrollments:
                if enr.student_id not in student_group and enr.group:
                    student_group[enr.student_id] = (enr.group_id, enr.group.name)

            still_missing = missing_student_ids - set(student_group.keys())
            if still_missing:
                for sp in StudentProfile.objects.filter(
                    pk__in=still_missing, group__teacher_id=teacher_id,
                ).select_related("group"):
                    if sp.group:
                        student_group[sp.pk] = (sp.group_id, sp.group.name)
        else:
            for enr in enrollments:
                if enr.student_id not in student_group and enr.group:
                    student_group[enr.student_id] = (enr.group_id, enr.group.name)

            still_missing = missing_student_ids - set(student_group.keys())
            if still_missing:
                for sp in StudentProfile.objects.filter(pk__in=still_missing).select_related("group"):
                    if sp.group:
                        student_group[sp.pk] = (sp.group_id, sp.group.name)

    for a in attempts:
        if a.id not in result and a.student_id in student_group:
            result[a.id] = student_group[a.student_id]

    return result


def _grading_status(attempt):
    if attempt.status == "grading":
        return "needs_grading"
    if attempt.status == "completed":
        return "graded"
    return "in_progress"


def _skill_payload(attempt, skill, tables):
    raw_map = attempt.raw_scores or {}
    bands_map = attempt.section_bands or {}
    std_map = attempt.standard_scores or {}

    raw = raw_map.get(skill) if isinstance(raw_map.get(skill), dict) else {}
    raw_score = raw.get("score")
    raw_max = raw.get("max")

    stored_band = bands_map.get(skill)
    band = effective_ielts_section_band(
        attempt.exam.type, skill, stored_band, raw, status=attempt.status, tables=tables,
    )

    std_entry = std_map.get(skill)
    standard_score = (
        std_entry.get("estimatedStandardScore")
        if isinstance(std_entry, dict)
        else std_entry
    )
    level = std_entry.get("level") if isinstance(std_entry, dict) else None

    return {
        "band": band,
        "raw": raw_score,
        "max": raw_max,
        "standardScore": standard_score,
        "level": level,
    }


def _mode_label(attempt):
    if attempt.mode == "practice" or attempt.flow_mode in ("partial_practice", "single_skill"):
        return "Practice"
    return "Full Exam"


def build_gradebook(actor, params):
    """Return all authorized students' exam scores with L/R/W/S breakdown, filters, sorting, and summary."""
    base_qs = MockAttempt.objects.select_related("exam", "student__user").order_by("-started_at")

    gradable_ids = None
    if actor.role == "teacher":
        live_ids = _live_supervised_attempt_ids(actor.id)
        assigned_qs = assignment_attempts(base_qs, teacher_id=actor.id, include_practice_shares=False)
        shared_qs = assignment_attempts(base_qs, teacher_id=actor.id, include_practice_shares=True)
        gradable_ids = set(assigned_qs.values_list("id", flat=True)) | live_ids
        if live_ids:
            base_qs = base_qs.filter(Q(id__in=shared_qs.values("id")) | Q(id__in=live_ids))
        else:
            base_qs = shared_qs

    all_attempts = list(base_qs)
    group_map = _attempt_group_map(all_attempts, teacher_id=actor.id if actor.role == "teacher" else None)
    tables = band_tables()

    from apps.legacy_schema.models import AssessmentEvaluation, AssessmentJob
    from .assessment_quality import OFF_TOPIC_SEVERE, worst_topic_relevance
    from .models import ProctorAttemptState
    attempt_ids = [a.id for a in all_attempts]
    proctor_map = {
        st.attempt_id: st
        for st in ProctorAttemptState.objects.filter(attempt_id__in=attempt_ids)
    } if attempt_ids else {}

    off_topic_map = {}
    if attempt_ids:
        jobs = list(
            AssessmentJob.objects.filter(attempt_id__in=attempt_ids)
            .order_by("attempt_id", "skill", "-generation", "-created_at")
            .only("id", "attempt_id", "skill", "status", "failure_code", "selected_evaluation_id", "final_result", "approved_feedback")
        )
        latest_jobs = []
        seen_pair = set()
        for j in jobs:
            pair = (j.attempt_id, j.skill)
            if pair in seen_pair:
                continue
            seen_pair.add(pair)
            latest_jobs.append(j)
        eval_ids = [j.selected_evaluation_id for j in latest_jobs if j.selected_evaluation_id and not (j.approved_feedback or j.final_result)]
        eval_results = dict(
            AssessmentEvaluation.objects.filter(id__in=eval_ids).values_list("id", "result")
        ) if eval_ids else {}
        for j in latest_jobs:
            res = j.approved_feedback or j.final_result or eval_results.get(j.selected_evaluation_id) or {}
            rel = res.get("topic_relevance") or res.get("topicRelevance") if isinstance(res, dict) else None
            is_ot = bool(
                (isinstance(res, dict) and (res.get("off_topic") or res.get("offTopic") or rel in OFF_TOPIC_SEVERE))
                or j.failure_code == "OFF_TOPIC_REVIEW_REQUIRED"
            )
            cur = off_topic_map.setdefault(j.attempt_id, {"offTopic": False, "topicRelevance": None, "needsReview": False})
            if rel:
                cur["topicRelevance"] = worst_topic_relevance(cur["topicRelevance"], rel) if cur["topicRelevance"] else rel
            if is_ot:
                cur["offTopic"] = True
            if j.status == "NEEDS_REVIEW":
                cur["needsReview"] = True

    # Build available filter options before applying user filters
    group_options = {}
    exam_options = {}
    if actor.role == "teacher":
        for g in Group.objects.filter(teacher_id=actor.id).order_by("name"):
            group_options[g.id] = g.name
    else:
        for g in Group.objects.all().order_by("name"):
            group_options[g.id] = g.name

    rows = []
    for a in all_attempts:
        gid, gname = group_map.get(a.id, (None, None))
        if actor.role == "teacher":
            if gid not in group_options:
                gid, gname = None, None
        elif gid and gid not in group_options:
            group_options[gid] = gname
        exam_options[a.exam_id] = {
            "id": a.exam_id,
            "title": a.exam.title,
            "examType": a.exam.type,
        }

        grading_status = _grading_status(a)
        grading_system = grading_system_for_exam(a.exam.type)
        student_name = (a.student.user.name if a.student and a.student.user else "") or ""
        date_val = a.submitted_at or a.finished_at or a.started_at
        can_grade = True if actor.role in ("admin", "super_admin") else (a.id in (gradable_ids or set()))
        pstate = proctor_map.get(a.id)
        ot_info = off_topic_map.get(a.id) or {}

        rows.append({
            "attemptId": a.id,
            "studentId": a.student_id,
            "studentName": student_name,
            "groupId": gid,
            "groupName": gname or "—",
            "examId": a.exam_id,
            "examTitle": a.exam.title,
            "examType": a.exam.type,
            "gradingSystem": grading_system,
            "mode": a.mode,
            "flowMode": a.flow_mode,
            "modeLabel": _mode_label(a),
            "date": iso(date_val),
            "_sortDate": date_val.timestamp() if date_val else 0.0,
            "status": a.status,
            "gradingStatus": grading_status,
            "listening": _skill_payload(a, "listening", tables),
            "reading": _skill_payload(a, "reading", tables),
            "writing": _skill_payload(a, "writing", tables),
            "speaking": _skill_payload(a, "speaking", tables),
            "overallBand": a.overall_band,
            "overallScore": a.overall_score,
            "cefrLevel": a.cefr_level,
            "canGrade": can_grade,
            "offTopic": bool(ot_info.get("offTopic")),
            "topicRelevance": ot_info.get("topicRelevance"),
            "needsTeacherReview": bool(ot_info.get("needsReview") or grading_status == "needs_grading"),
            "integrityStatus": pstate.integrity_status if pstate else "CLEAN",
            "strikeCount": pstate.strike_count if pstate else (a.anti_cheat_count or 0),
            "maxStrikes": pstate.max_strikes if pstate else 3,
            "riskScore": pstate.risk_score if pstate else 0,
            "awayTotalMs": pstate.away_total_ms if pstate else 0,
            "isProctorLocked": pstate.is_proctor_locked if pstate else False,
        })

    # Apply filters
    group_filter = (params.get("groupId") or "").strip()
    exam_filter = (params.get("examId") or "").strip()
    status_filter = (params.get("status") or "all").strip()
    search_filter = (params.get("search") or "").strip().lower()
    sort_key = (params.get("sort") or "date_desc").strip()

    if status_filter not in ("all", "needs_grading", "graded", "in_progress"):
        fail("VALIDATION_ERROR", "status must be one of: all, needs_grading, graded, in_progress")
    if sort_key not in ("date_desc", "date_asc", "band_desc", "band_asc", "name_asc", "name_desc"):
        fail("VALIDATION_ERROR", "sort must be one of: date_desc, date_asc, band_desc, band_asc, name_asc, name_desc")

    filtered = rows
    if group_filter:
        filtered = [r for r in filtered if r["groupId"] == group_filter]
    if exam_filter:
        filtered = [r for r in filtered if r["examId"] == exam_filter]
    if status_filter != "all":
        filtered = [r for r in filtered if r["gradingStatus"] == status_filter]
    if search_filter:
        filtered = [
            r for r in filtered
            if search_filter in r["studentName"].lower()
            or search_filter in r["examTitle"].lower()
            or search_filter in r["groupName"].lower()
        ]

    # Sort
    def score_sort_val(r):
        if r["overallBand"] is not None:
            return float(r["overallBand"])
        if r["overallScore"] is not None:
            return float(r["overallScore"]) / 10.0
        return -1.0

    if sort_key == "date_asc":
        filtered.sort(key=lambda r: r["_sortDate"])
    elif sort_key == "band_desc":
        filtered.sort(key=lambda r: (score_sort_val(r), r["_sortDate"]), reverse=True)
    elif sort_key == "band_asc":
        filtered.sort(key=lambda r: (score_sort_val(r) if score_sort_val(r) >= 0 else 999.0, -r["_sortDate"]))
    elif sort_key == "name_asc":
        filtered.sort(key=lambda r: (r["studentName"].lower(), -r["_sortDate"]))
    elif sort_key == "name_desc":
        filtered.sort(key=lambda r: (r["studentName"].lower(), r["_sortDate"]), reverse=True)
    else:  # date_desc
        filtered.sort(key=lambda r: r["_sortDate"], reverse=True)

    # Summary computed over filtered set
    ielts_bands = [float(r["overallBand"]) for r in filtered if r["overallBand"] is not None]
    avg_band = round(sum(ielts_bands) / len(ielts_bands), 1) if ielts_bands else None
    summary = {
        "total": len(filtered),
        "needsGrading": sum(1 for r in filtered if r["gradingStatus"] == "needs_grading"),
        "graded": sum(1 for r in filtered if r["gradingStatus"] == "graded"),
        "inProgress": sum(1 for r in filtered if r["gradingStatus"] == "in_progress"),
        "averageBand": avg_band,
    }

    # Paginate
    try:
        page = max(1, int(params.get("page") or 1))
        limit = min(200, max(1, int(params.get("limit") or 50)))
    except (ValueError, TypeError):
        fail("VALIDATION_ERROR", "page and limit must be positive integers")

    total = len(filtered)
    paged = filtered[(page - 1) * limit : page * limit]
    for r in paged:
        r.pop("_sortDate", None)

    return {
        "rows": paged,
        "summary": summary,
        "filters": {
            "groups": [{"id": gid, "name": name} for gid, name in sorted(group_options.items(), key=lambda x: x[1].lower())],
            "exams": sorted(exam_options.values(), key=lambda e: e["title"].lower()),
        },
        "meta": {"page": page, "limit": limit, "total": total},
    }


@api_view(["GET"])
@permission_classes([AllowAny])
def exam_gradebook_view(request):
    require_authenticated(request)
    require_role(request, "teacher", "admin", "super_admin")
    return success(build_gradebook(request.user, request.query_params))
