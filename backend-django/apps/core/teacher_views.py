"""Teacher workspace: Cohorts, assignments, and student monitoring views."""
from __future__ import annotations

import math
import random
import string
from django.db import transaction
from django.db.models import Count, Exists, F, OuterRef, Q, Subquery
from django.utils import timezone
from django.utils.dateparse import parse_datetime
from rest_framework.decorators import api_view, permission_classes
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response

from common.api.exceptions import ContractAPIException
from apps.core.models import (
    Cohort,
    CohortMembership,
    HomeworkAssignment,
    HomeworkSubmission,
    Lesson,
    UserLessonProgress,
    VocabularySet,
)
from apps.legacy_schema.models import MockExam, User
from . import classrooms, vocabulary_collections


def success(data: object, status: int = 200) -> Response:
    return Response({"success": True, "data": data}, status=status)


def require_authenticated(request):
    if not getattr(request.user, "is_authenticated", False):
        raise ContractAPIException("UNAUTHORIZED", "Avval tizimga kiring", 401)
    return request.user


def require_role(request, *roles) -> None:
    role = getattr(request.user, "role", None)
    if role not in roles:
        raise ContractAPIException("FORBIDDEN", "Bu amal uchun rolingiz yetarli emas", 403)


def generate_cohort_invite_code() -> str:
    """Generate a 6-character unique invite code like BW-7892 or BW9421."""
    for _ in range(50):
        digits = "".join(random.choices(string.digits, k=4))
        code = f"BW-{digits}"
        if not Cohort.objects.filter(invite_code=code).exists():
            return code
    chars = "".join(random.choices(string.ascii_uppercase + string.digits, k=4))
    return f"BW-{chars}"


@api_view(["GET", "POST"])
def teacher_cohorts_view(request):
    """
    GET /api/v1/teacher/cohorts - List cohorts for teacher or all if admin
    POST /api/v1/teacher/cohorts - Create a new cohort with unique invite code
    """
    require_authenticated(request)
    require_role(request, "teacher", "instructor", "admin", "super_admin")

    user_role = getattr(request.user, "role", "teacher")

    if request.method == "GET":
        if user_role in ("admin", "super_admin"):
            qs = Cohort.objects.all().select_related("teacher")
        else:
            qs = Cohort.objects.filter(teacher_id=request.user.id).select_related("teacher")

        cohorts_list = []
        for cohort in qs:
            if classrooms.is_linked(cohort):
                continue
            active_students = cohort.memberships.filter(status="active").count()
            assignment_count = cohort.assignments.count()
            cohorts_list.append({
                "id": cohort.id,
                "name": cohort.name,
                "description": cohort.description,
                "invite_code": cohort.invite_code,
                "teacher_id": str(cohort.teacher_id),
                "teacher_name": getattr(cohort.teacher, "name", "O'qituvchi") if cohort.teacher else "",
                "student_count": active_students,
                "assignment_count": assignment_count,
                "created_at": cohort.created_at.isoformat() if cohort.created_at else "",
            })
        return success(cohorts_list)

    # POST
    data = request.data or {}
    name = (data.get("name") or "").strip()
    if not name:
        raise ContractAPIException("VALIDATION_ERROR", "Guruh nomi kiritilishi shart", 400)

    description = (data.get("description") or "").strip()
    invite_code = (data.get("invite_code") or "").strip().upper()
    if not invite_code:
        invite_code = generate_cohort_invite_code()
    else:
        if Cohort.objects.filter(invite_code__iexact=invite_code).exists():
            raise ContractAPIException("DUPLICATE_CODE", "Ushbu taklif kodi allaqachon mavjud", 400)

    if not User.objects.filter(id=request.user.id, is_active=True).exists():
        raise ContractAPIException("UNAUTHORIZED", "Token yaroqsiz yoki muddati tugagan", 401)
    cohort = Cohort.objects.create(
        teacher_id=request.user.id,
        name=name,
        description=description,
        invite_code=invite_code,
    )

    return success({
        "id": cohort.id,
        "name": cohort.name,
        "description": cohort.description,
        "invite_code": cohort.invite_code,
        "teacher_id": str(cohort.teacher_id),
        "teacher_name": getattr(cohort.teacher, "name", ""),
        "student_count": 0,
        "assignment_count": 0,
        "created_at": cohort.created_at.isoformat() if cohort.created_at else "",
    }, 201)


@api_view(["GET"])
def cohort_analytics_view(request, cohort_id: str):
    """
    GET /api/v1/teacher/cohorts/<id>/analytics
    Returns full progress matrix of students and assignments in this cohort.
    """
    require_authenticated(request)
    require_role(request, "teacher", "instructor", "admin", "super_admin")

    try:
        cohort = Cohort.objects.select_related("teacher").get(id=cohort_id)
    except Cohort.DoesNotExist:
        raise ContractAPIException("NOT_FOUND", "Guruh topilmadi", 404)

    if classrooms.is_linked(cohort):
        raise ContractAPIException("NOT_FOUND", "Guruh topilmadi", 404)
    user_role = getattr(request.user, "role", "teacher")
    if user_role in ("teacher", "instructor") and str(cohort.teacher_id) != str(request.user.id):
        raise ContractAPIException("FORBIDDEN", "Siz faqat o'zingizning guruhingizni ko'ra olasiz", 403)

    assignments_qs = cohort.assignments.select_related("lesson", "exam").order_by("created_at")
    assignments = []
    assignment_ids = []
    for a in assignments_qs:
        assignment_ids.append(a.id)
        assignments.append({
            "id": a.id,
            "title": a.title,
            "lesson_id": a.lesson_id,
            "lesson_title": a.lesson.title if a.lesson else None,
            "exam_id": a.exam_id,
            "exam_title": a.exam.title if a.exam else None,
            "deadline": a.deadline.isoformat() if a.deadline else "",
            "min_pass_percent": a.min_pass_percent,
        })

    memberships = cohort.memberships.filter(status="active").select_related("student").order_by("joined_at")
    students_data = []

    now = timezone.now()
    for m in memberships:
        student = m.student
        if not student:
            continue

        subs = HomeworkSubmission.objects.filter(student=student, assignment_id__in=assignment_ids)
        subs_map = {}
        total_score = 0
        passed_count = 0

        graded_count = 0
        for s in subs:
            graded = s.status == "graded"
            subs_map[str(s.assignment_id)] = {
                "submitted": True,
                "score_percent": s.score_percent if graded else None,
                "is_passed": s.is_passed,
                "status": s.status,
                "source": s.source,
                "completed_at": s.completed_at.isoformat() if s.completed_at else "",
            }
            if graded:
                total_score += s.score_percent
                graded_count += 1
            if s.is_passed:
                passed_count += 1

        total_subs = graded_count
        avg_score = round(total_score / total_subs) if total_subs > 0 else 0

        # Also get completed video lessons count for student
        lessons_completed = UserLessonProgress.objects.filter(user=student, is_completed=True).count()

        students_data.append({
            "student_id": str(student.id),
            "name": getattr(student, "name", "Talaba"),
            "phone": getattr(student, "phone", ""),
            "email": getattr(student, "email", ""),
            "joined_at": m.joined_at.isoformat() if m.joined_at else "",
            "lessons_completed": lessons_completed,
            "total_submissions": total_subs,
            "passed_count": passed_count,
            "average_score": avg_score,
            "submissions": subs_map,
        })

    return success({
        "cohort": {
            "id": cohort.id,
            "name": cohort.name,
            "invite_code": cohort.invite_code,
            "description": cohort.description,
            "teacher_name": getattr(cohort.teacher, "name", ""),
        },
        "assignments": assignments,
        "students": students_data,
    })


@api_view(["POST"])
def teacher_assignments_view(request):
    """
    POST /api/v1/teacher/assignments
    Create a new homework assignment for a cohort tied to lesson or exam.
    """
    require_authenticated(request)
    require_role(request, "teacher", "instructor", "admin", "super_admin")

    data = request.data or {}
    cohort_id = (data.get("cohort_id") or "").strip()
    title = (data.get("title") or "").strip()

    if not cohort_id or not title:
        raise ContractAPIException("VALIDATION_ERROR", "cohort_id va title kiritilishi shart", 400)

    try:
        cohort = Cohort.objects.get(id=cohort_id)
    except Cohort.DoesNotExist:
        raise ContractAPIException("NOT_FOUND", "Guruh topilmadi", 404)

    if classrooms.is_linked(cohort):
        raise ContractAPIException("NOT_FOUND", "Guruh topilmadi", 404)
    user_role = getattr(request.user, "role", "teacher")
    if user_role in ("teacher", "instructor") and str(cohort.teacher_id) != str(request.user.id):
        raise ContractAPIException("FORBIDDEN", "Siz faqat o'zingizning guruhingizga vazifa biriktira olasiz", 403)

    vocab_set = None
    vocab_mode = None
    vocab_activity = "any"
    vocab_set_id = data.get("vocabulary_set_id") or data.get("vocabularySetId")
    if vocab_set_id:
        from .models import QuizMode, VocabularyActivityMode
        from .vocabulary_views import managed_set

        vocab_set = managed_set(request, str(vocab_set_id))
        if not vocab_set.words.filter(is_archived=False).exists():
            raise ContractAPIException("VALIDATION_ERROR", "To'plamda so'zlar yo'q", 400)
        raw_activity = str(data.get("vocabulary_activity") or data.get("vocabularyActivity") or "any").strip().lower()
        if raw_activity not in VocabularyActivityMode.values:
            raise ContractAPIException("VALIDATION_ERROR", "Faoliyat turi yaroqsiz", 400)
        vocab_activity = raw_activity
        raw_mode = data.get("vocabulary_mode") or data.get("vocabularyMode")
        if raw_mode:
            if raw_mode not in QuizMode.values:
                raise ContractAPIException("VALIDATION_ERROR", "Savol turi yaroqsiz", 400)
            vocab_mode = raw_mode

    return success(
        create_assignment(
            cohort,
            data,
            title,
            vocabulary_set=vocab_set,
            vocabulary_mode=vocab_mode,
            vocabulary_activity=vocab_activity,
        ),
        201,
    )


def create_assignment(cohort, data, title, *, vocabulary_set=None, vocabulary_mode=None, vocabulary_activity="any"):
    from .telegram_notify import homework_assigned

    lesson_id = data.get("lesson_id")
    lesson = None
    if lesson_id:
        lesson = Lesson.objects.filter(id=lesson_id).first()

    exam_id = data.get("exam_id")
    exam = None
    if exam_id:
        exam = MockExam.objects.filter(id=exam_id).first()

    deadline_raw = data.get("deadline")
    deadline = None
    if deadline_raw:
        deadline = parse_datetime(str(deadline_raw))

    if not deadline:
        # Default deadline: 3 days from now
        deadline = timezone.now() + timezone.timedelta(days=3)

    min_pass = data.get("min_pass_percent", 80)
    try:
        min_pass = int(min_pass)
    except (ValueError, TypeError):
        min_pass = 80
    timing_policy, opens_at = exam_timing(data, deadline, exam)

    assignment = HomeworkAssignment.objects.create(
        cohort=cohort,
        title=title,
        lesson=lesson,
        exam=exam,
        vocabulary_set=vocabulary_set,
        vocabulary_revision=vocabulary_collections.snapshot(vocabulary_set) if vocabulary_set else None,
        vocabulary_mode=vocabulary_mode if vocabulary_set else None,
        vocabulary_activity=vocabulary_activity if vocabulary_set else "any",
        participant_ids=classrooms.participant_ids(cohort) if exam else None,
        deadline=deadline,
        timing_policy=timing_policy,
        opens_at=opens_at,
        min_pass_percent=min_pass,
    )
    if classrooms.is_linked(cohort):
        transaction.on_commit(lambda: homework_assigned(assignment.id), robust=True)

    return assignment_payload(assignment)


TIMING_POLICIES = ("individual", "fixed_close")


def exam_timing(data, deadline, exam):
    """Validate the exam timing policy. Existing assignments are never changed by this."""
    policy = data.get("timing_policy", "individual")
    if policy not in TIMING_POLICIES:
        raise ContractAPIException("VALIDATION_ERROR", "timing_policy: individual yoki fixed_close", 400)
    if policy == "fixed_close" and exam is None:
        raise ContractAPIException("VALIDATION_ERROR", "Umumiy yopilish vaqti faqat imtihon vazifasi uchun", 400)
    opens_at = None
    raw = data.get("opens_at")
    if raw not in (None, ""):
        try:
            opens_at = parse_datetime(raw) if isinstance(raw, str) else None
        except ValueError:
            opens_at = None
        if opens_at is None or timezone.is_naive(opens_at):
            raise ContractAPIException("VALIDATION_ERROR", "Boshlanish vaqti vaqt mintaqasi bilan ISO 8601 bo‘lishi kerak", 400)
        if exam is None:
            raise ContractAPIException("VALIDATION_ERROR", "Boshlanish vaqti faqat imtihon vazifasi uchun", 400)
        if deadline is not None and opens_at >= deadline:
            raise ContractAPIException("VALIDATION_ERROR", "Boshlanish vaqti yopilish vaqtidan oldin bo‘lishi kerak", 400)
    if policy == "fixed_close" and deadline is not None and deadline <= timezone.now():
        raise ContractAPIException("VALIDATION_ERROR", "Yopilish vaqti kelajakda bo‘lishi kerak", 400)
    return policy, opens_at


def assignment_payload(assignment):
    cohort = assignment.cohort
    return {
        "id": assignment.id,
        "cohort_id": cohort.id,
        "cohort_name": classrooms.name(cohort),
        "title": assignment.title,
        "lesson_id": assignment.lesson_id,
        "lesson_title": assignment.lesson.title if assignment.lesson else None,
        "exam_id": assignment.exam_id,
        "exam_title": assignment.exam.title if assignment.exam else None,
        "vocabulary_set_id": assignment.vocabulary_set_id,
        "vocabulary_mode": assignment.vocabulary_mode,
        "vocabulary_activity": assignment.vocabulary_activity,
        "deadline": assignment.deadline.isoformat(),
        "timing_policy": assignment.timing_policy,
        "opens_at": assignment.opens_at.isoformat() if assignment.opens_at else None,
        "min_pass_percent": assignment.min_pass_percent,
        "created_at": assignment.created_at.isoformat(),
    }


@api_view(["GET", "POST"])
@transaction.atomic
def classroom_assignments_view(request, group_id):
    actor = require_authenticated(request)
    require_role(request, "teacher", "admin", "super_admin")
    if request.method == "GET":
        cohort = classrooms.homework_cohort(actor, group_id)
        assignments = cohort.assignments.select_related("lesson", "exam") if cohort else []
        return success([assignment_payload(assignment) for assignment in assignments])

    cohort = classrooms.homework_cohort(actor, group_id, create=True)
    from .domain_contracts import invalid, payload
    data = payload(request, {"title", "deadline", "min_pass_percent", "lesson_id", "exam_id", "vocabulary_set_id",
                             "vocabulary_mode", "vocabulary_activity", "timing_policy", "opens_at"})
    title = data.get("title")
    if not isinstance(title, str) or not 1 <= len(title.strip()) <= 255:
        invalid("Vazifa nomi 1–255 belgi bo‘lishi kerak")
    deadline = data.get("deadline")
    parsed = None
    if deadline is not None:
        try:
            parsed = parse_datetime(deadline) if isinstance(deadline, str) else None
        except ValueError:
            parsed = None
        if parsed is None or timezone.is_naive(parsed):
            invalid("Muddat vaqt mintaqasi bilan ISO 8601 formatida bo‘lishi kerak")
    score = data.get("min_pass_percent", 80)
    if type(score) is not int or not 0 <= score <= 100:
        invalid("Minimal ball 0–100 oralig‘ida bo‘lishi kerak")
    if sum(key in data for key in ("lesson_id", "exam_id", "vocabulary_set_id")) > 1:
        invalid("Vazifa faqat bitta manbaga bog‘lanishi mumkin")
    for key, collection in (("lesson_id", Lesson.objects.all()), ("exam_id", assignable_exams())):
        if key in data and (not isinstance(data[key], str) or not collection.filter(id=data[key]).exists()):
            invalid(f"{key} topilmadi")
    vocab_set = None
    vocab_mode = None
    vocab_activity = "any"
    if "vocabulary_set_id" in data:
        if "lesson_id" in data or "exam_id" in data or not isinstance(data["vocabulary_set_id"], str):
            invalid("Vazifa faqat bitta lug‘at to‘plamiga bog‘lanishi mumkin")
        from .models import QuizMode, VocabularyActivityMode
        from .vocabulary_views import managed_set

        vocab_set = managed_set(request, data["vocabulary_set_id"])
        vocab_set = VocabularySet.objects.select_for_update().get(id=vocab_set.id)
        if vocab_set.group_id and vocab_set.group_id != group_id:
            invalid("Lug‘at boshqa guruhga tegishli")
        if not vocab_set.words.filter(is_archived=False).exists():
            invalid("To‘plamda so‘zlar yo‘q")
        if "vocabulary_activity" in data and data["vocabulary_activity"] is not None:
            raw_act = str(data["vocabulary_activity"]).strip().lower()
            if raw_act not in VocabularyActivityMode.values:
                invalid("Faoliyat turi yaroqsiz")
            vocab_activity = raw_act
        if "vocabulary_mode" in data and data["vocabulary_mode"] is not None:
            if data["vocabulary_mode"] not in QuizMode.values:
                invalid("Savol turi yaroqsiz")
            vocab_mode = data["vocabulary_mode"]
    if "exam_id" in data:
        # homework_cohort holds the classroom lock for this request.
        matching = HomeworkAssignment.objects.filter(cohort=cohort, exam_id=data["exam_id"],
            title=title.strip(), min_pass_percent=score, timing_policy=data.get("timing_policy", "individual"))
        matching = matching.filter(deadline=parsed) if parsed else matching.filter(deadline__gt=timezone.now())
        existing = matching.select_related("exam").first()
        if existing:
            return success(assignment_payload(existing), 201)
    return success(
        create_assignment(
            cohort,
            data,
            title.strip(),
            vocabulary_set=vocab_set,
            vocabulary_mode=vocab_mode,
            vocabulary_activity=vocab_activity,
        ),
        201,
    )


def assignable_exams():
    return MockExam.objects.filter(is_published=True).filter(Q(price=0) | Q(is_demo=True))


@api_view(["GET"])
def classroom_exams_view(request, group_id):
    actor = require_authenticated(request)
    require_role(request, "teacher", "admin", "super_admin")
    from . import groups

    groups.assert_manages_group(actor, groups.get_group(group_id))
    search = request.query_params.get("search", "").strip()
    if len(search) > 100:
        from .domain_contracts import invalid

        invalid("Search must not exceed 100 characters")
    return success(list(assignable_exams().filter(title__icontains=search).order_by("title", "id").values("id", "title")[:100]))


@api_view(["GET"])
def classroom_vocabulary_view(request, group_id):
    actor = require_authenticated(request)
    require_role(request, "teacher", "admin", "super_admin")
    from . import groups

    groups.assert_manages_group(actor, groups.get_group(group_id))
    sets = VocabularySet.objects.filter(Q(group_id__isnull=True) | Q(group_id=group_id))
    if actor.role == "teacher":
        sets = sets.filter(Q(created_by_id=actor.id) | Q(group_id=group_id))
    sets = sets.annotate(wordCount=Count("words", filter=Q(words__is_archived=False))).filter(wordCount__gt=0)
    return success([
        {
            "id": s.id,
            "title": s.title,
            "level": s.level,
            "examTrack": s.exam_track,
            "wordCount": s.wordCount,
        }
        for s in sets.order_by("title", "id")
    ])


@api_view(["POST"])
def student_join_cohort_view(request):
    """
    POST /api/v1/student/join-cohort
    Student enters 6-character invite code to join a teacher's cohort.
    """
    require_authenticated(request)
    require_role(request, "student")

    data = request.data or {}
    raw_code = data.get("invite_code")
    if not isinstance(raw_code, str) or not raw_code.strip() or len(raw_code) > 40:
        raise ContractAPIException("VALIDATION_ERROR", "Taklif kodi kiritilmadi", 400)
    code = raw_code.strip().upper()

    cohort = Cohort.objects.filter(invite_code__iexact=code).select_related("teacher").first()
    if not cohort or classrooms.is_linked(cohort):
        raise ContractAPIException("NOT_FOUND", "Bunday taklif kodli guruh topilmadi", 404)

    membership, created = CohortMembership.objects.update_or_create(
        cohort=cohort,
        student_id=request.user.id,
        defaults={"status": "active"},
    )

    return success({
        "cohort_id": cohort.id,
        "cohort_name": cohort.name,
        "invite_code": cohort.invite_code,
        "teacher_name": getattr(cohort.teacher, "name", "O'qituvchi") if cohort.teacher else "",
        "status": membership.status,
        "joined": True,
        "is_new": created,
    })


def _in_participant_snapshot(assignment, student_id) -> bool:
    """Exam assignments snapshot their participants when created; the start endpoint
    (mock_attempts.start) refuses anyone outside the snapshot with ASSIGNMENT_NOT_FOUND,
    so such a student must not be offered a launch button."""
    ids = getattr(assignment, "participant_ids", None)
    return not isinstance(ids, (list, tuple, set)) or student_id in ids


@api_view(["GET"])
def student_my_assignments_view(request):
    """
    GET /api/v1/student/my-assignments
    List all active/overdue assignments from the cohorts the student belongs to.
    """
    require_authenticated(request)
    require_role(request, "student")
    return success(student_assignment_rows(request.user))


def student_assignment_rows(user):
    """The student's lesson / exam / vocabulary homework rows (shared by this view and the unified homework list)."""
    class _R:  # keeps the body below unchanged: it reads request.user
        pass
    request = _R()
    request.user = user
    assignments_qs = HomeworkAssignment.objects.filter(
        classrooms.student_homework_scope(request.user.id),
    ).select_related("cohort__teacher", "cohort__classroom__teacher", "lesson", "exam", "vocabulary_set").order_by("deadline")

    submissions = {
        str(s.assignment_id): s
        for s in HomeworkSubmission.objects.filter(student_id=request.user.id)
    }
    vocab_assignment_ids = [
        a.id for a in assignments_qs
        if isinstance(getattr(a, "vocabulary_set_id", None), str)
    ]
    runner_best_by_assignment = {}
    if vocab_assignment_ids:
        from .models import RunnerGameSession
        for rs in RunnerGameSession.objects.filter(
            student_id=request.user.id, assignment_id__in=vocab_assignment_ids,
        ).order_by("-score", "-accuracy_percent"):
            aid = str(rs.assignment_id)
            entry = runner_best_by_assignment.get(aid)
            if entry is None:
                runner_best_by_assignment[aid] = {
                    "bestScore": rs.score,
                    "accuracy": round(rs.accuracy_percent, 1),
                    "bestStreak": rs.best_streak,
                    "runsCount": 1,
                }
            else:
                entry["runsCount"] += 1
                if rs.best_streak > entry["bestStreak"]:
                    entry["bestStreak"] = rs.best_streak
                if rs.accuracy_percent > entry["accuracy"]:
                    entry["accuracy"] = round(rs.accuracy_percent, 1)
    from . import homework_scoring as scoring
    for a in assignments_qs:
        sub = submissions.get(str(a.id))
        if a.exam_id and (sub is None or sub.status != scoring.GRADED or sub.source == "exam_attempt"):
            synced = scoring.sync_from_exam(a, request.user.id)
            if synced is not None:
                submissions[str(a.id)] = synced

    now = timezone.now()
    results = []

    for a in assignments_qs:
        sub = submissions.get(str(a.id))
        is_submitted = sub is not None
        graded = bool(sub and sub.status == scoring.GRADED)
        score_percent = sub.score_percent if graded else None
        is_passed = sub.is_passed if graded else False
        is_overdue = not is_submitted and a.deadline < now

        if is_passed:
            status_str = "passed"
        elif is_submitted and not graded:
            status_str = sub.status
        elif is_submitted:
            status_str = "failed"
        elif is_overdue:
            status_str = "overdue"
        else:
            status_str = "pending"

        results.append({
            "id": a.id,
            "cohort_id": a.cohort.id,
            "cohort_name": classrooms.name(a.cohort),
            "teacher_name": getattr(classrooms.teacher(a.cohort), "name", ""),
            "title": a.title,
            "lesson_id": a.lesson_id,
            "lesson_title": a.lesson.title if a.lesson else None,
            "lesson_order": a.lesson.order_index if a.lesson else None,
            "exam_id": a.exam_id,
            "exam_title": a.exam.title if a.exam else None,
            "can_launch_exam": bool(a.exam and a.exam.is_published and a.deadline >= now and not is_submitted
                                    and not (a.opens_at and a.opens_at > now)
                                    and _in_participant_snapshot(a, request.user.id)),
            "opens_at": a.opens_at.isoformat() if a.opens_at else None,
            "timing_policy": a.timing_policy,
            "exam_attempt_id": sub.attempt_id if a.exam_id and sub and sub.source == "exam_attempt" else None,
            "vocabulary_set_id": getattr(a, "vocabulary_set_id", None) if isinstance(getattr(a, "vocabulary_set_id", None), str) else None,
            "vocabulary_set_title": a.vocabulary_set.title if isinstance(getattr(a, "vocabulary_set_id", None), str) and getattr(a, "vocabulary_set", None) else None,
            "vocabulary_exam_track": getattr(a.vocabulary_set, "exam_track", None) if isinstance(getattr(a, "vocabulary_set_id", None), str) and getattr(a, "vocabulary_set", None) else None,
            "vocabulary_mode": getattr(a, "vocabulary_mode", None) if isinstance(getattr(a, "vocabulary_mode", None), str) else None,
            "vocabulary_activity": getattr(a, "vocabulary_activity", "any") if isinstance(getattr(a, "vocabulary_activity", None), str) else "any",
            "runner_stats": runner_best_by_assignment.get(str(a.id)),
            "deadline": a.deadline.isoformat(),
            "min_pass_percent": a.min_pass_percent,
            "is_submitted": is_submitted,
            "score_percent": score_percent,
            "is_passed": is_passed,
            "is_overdue": is_overdue,
            "status": status_str,
            "completed_at": sub.completed_at.isoformat() if sub and sub.completed_at else None,
        })

    return results


@api_view(["GET"])
def student_assignment_exam_view(request, assignment_id: str):
    from . import mock_catalog

    actor = require_authenticated(request)
    require_role(request, "student")
    assignment = HomeworkAssignment.objects.filter(
        classrooms.student_homework_scope(actor.id), pk=assignment_id, exam__is_published=True,
    ).select_related("exam").first()
    if assignment is None or mock_catalog.access_for(actor, assignment.exam) != "granted":
        raise ContractAPIException("NOT_FOUND", "Imtihon topshirig‘i topilmadi", 404)
    if assignment.deadline < timezone.now():
        raise ContractAPIException("ASSIGNMENT_EXPIRED", "Topshiriq muddati o‘tgan", 409)
    if HomeworkSubmission.objects.filter(assignment=assignment, student_id=actor.id).exists():
        raise ContractAPIException("ASSIGNMENT_ALREADY_SUBMITTED", "Topshiriq topshirilgan", 409)
    # Readiness screen (5.1 CBT 2.0): the assignment's own timing, so the student sees the real window.
    return success({
        "id": assignment.exam_id, "type": assignment.exam.type,
        "assignmentTitle": assignment.title, "timingPolicy": assignment.timing_policy,
        "opensAt": assignment.opens_at.isoformat() if assignment.opens_at else None,
        "deadline": assignment.deadline.isoformat(),
    })


@api_view(["POST"])
def student_submit_assignment_view(request, assignment_id: str):
    """
    POST /api/v1/student/assignments/<id>/submit
    Submit or update student homework result.
    """
    require_authenticated(request)

    try:
        assignment = HomeworkAssignment.objects.select_related("cohort").get(id=assignment_id)
    except HomeworkAssignment.DoesNotExist:
        raise ContractAPIException("NOT_FOUND", "Vazifa topilmadi", 404)

    # Check student is active member of cohort
    is_member = classrooms.is_member(assignment.cohort, request.user.id)
    if not is_member:
        raise ContractAPIException("FORBIDDEN", "Siz ushbu guruhga a'zo emassiz", 403)
    if isinstance(getattr(assignment, "vocabulary_set_id", None), str):
        raise ContractAPIException("VOCABULARY_SESSION_REQUIRED", "Vazifani lug‘at mashqidan yakunlang", 400)

    # The client never supplies a score (an empty POST used to record 100% passed).
    from . import homework_scoring as scoring
    if assignment.exam_id:
        sub = scoring.sync_from_exam(assignment, request.user.id)
        if sub is None:
            raise ContractAPIException(
                "HOMEWORK_ATTEMPT_REQUIRED",
                "Avval biriktirilgan imtihonni topshiring — natija avtomatik olinadi", 400)
    else:
        sub = scoring.submit_for_review(assignment, request.user.id)
    return success(scoring.payload(sub))


@api_view(["POST"])
def teacher_grade_assignment_view(request, assignment_id: str):
    """
    POST /api/v1/teacher/assignments/<id>/grade  {student_id, score_percent}
    The only way a non-exam homework (or an attempt without an objective result) gets a score.
    """
    require_authenticated(request)
    require_role(request, "teacher", "instructor", "admin", "super_admin")
    try:
        assignment = HomeworkAssignment.objects.select_related("cohort").get(id=assignment_id)
    except HomeworkAssignment.DoesNotExist:
        raise ContractAPIException("NOT_FOUND", "Vazifa topilmadi", 404)
    if getattr(request.user, "role", "") in ("teacher", "instructor") and classrooms.teacher_id(assignment.cohort) != request.user.id:
        raise ContractAPIException("FORBIDDEN", "Bu guruh sizga tegishli emas", 403)
    data = request.data or {}
    student_id = str(data.get("student_id") or "").strip()
    score = data.get("score_percent")
    if not student_id or isinstance(score, bool) or not isinstance(score, int) or not 0 <= score <= 100:
        raise ContractAPIException("VALIDATION_ERROR", "student_id va 0–100 oralig'idagi butun score_percent kerak", 400)
    if not classrooms.is_member(assignment.cohort, student_id):
        raise ContractAPIException("STUDENT_NOT_IN_COHORT", "O'quvchi bu guruhda emas", 400)
    if isinstance(getattr(assignment, "vocabulary_set_id", None), str):
        raise ContractAPIException("VOCABULARY_SERVER_GRADED", "Lug‘at natijasini server hisoblaydi", 400)
    from . import homework_scoring as scoring
    return success(scoring.payload(scoring.teacher_grade(assignment, student_id, score, request.user.id)))


_MANUAL_SKILL = "question__group__section__skill"
_MANUAL_SKILLS = ("writing", "speaking")


def _grading_attempts(actor):
    from apps.legacy_schema.models import MockAttempt
    from .classroom_results import assignment_attempts

    attempts = MockAttempt.objects.filter(status__in=("grading", "completed"))
    if actor.role in ("teacher", "instructor"):
        attempts = assignment_attempts(attempts, teacher_id=actor.id)
    return attempts


def _grading_evidence():
    from apps.legacy_schema.models import MockAnswer

    return (
        MockAnswer.objects.filter(
            question__group__section__exam_id=F("attempt__exam_id"),
            **{f"{_MANUAL_SKILL}__in": _MANUAL_SKILLS},
        )
        .filter(
            Q(response__regex=r"\S")
            | ~Q(audio_key="") & Q(audio_key__isnull=False)
            | Q(rubric_scores__imageKeys__gt=[])
            | Q(rubric_scores__imageUrls__gt=[])
        )
    )


def _page_number(params, name, default, minimum, maximum):
    try:
        return min(max(int(params.get(name, default)), minimum), maximum)
    except (ValueError, TypeError):
        return default


@api_view(["GET"])
def teacher_submissions_view(request):
    from .mock_attempts import versioned

    actor = require_authenticated(request)
    require_role(request, "teacher", "instructor", "admin", "super_admin")
    status = request.query_params.get("status", "pending")
    skill = request.query_params.get("skill")
    if status not in ("pending", "graded") or (skill and skill not in _MANUAL_SKILLS):
        raise ContractAPIException("VALIDATION_ERROR", "Noto‘g‘ri mahorat yoki holat", 400)

    evidence = _grading_evidence()
    same_skill = evidence.filter(attempt_id=OuterRef("attempt_id"), **{_MANUAL_SKILL: OuterRef(_MANUAL_SKILL)})
    pending = same_skill.filter(is_graded=False)
    rows = evidence.filter(attempt__in=_grading_attempts(actor))
    if skill:
        rows = rows.filter(**{_MANUAL_SKILL: skill})
    if status == "pending":
        rows = rows.filter(is_graded=False, pk=Subquery(pending.order_by("question_id", "pk").values("pk")[:1]))
    else:
        rows = rows.filter(
            ~Exists(pending), pk=Subquery(same_skill.order_by("question_id", "pk").values("pk")[:1]),
        )

    params = request.query_params
    offset = _page_number(params, "offset", 0, 0, 2**31 - 1)
    limit = _page_number(params, "limit", 50, 1, 100)
    with_total = params.get("withTotal") == "1"
    summary = params.get("summary") == "1"
    total = rows.count() if with_total else None
    page = rows.select_related(
        "attempt__exam", "attempt__student__user", "question__group__section",
    ).order_by(F("attempt__submitted_at").desc(nulls_last=True), "attempt_id", _MANUAL_SKILL)
    items = []
    for answer in page[offset:offset + limit]:
        attempt = answer.attempt
        question = answer.question
        current_skill = question.group.section.skill
        overview = {
            "id": f"{attempt.pk}_{current_skill}",
            "attemptId": attempt.pk,
            "studentName": attempt.student.user.name,
            "examTitle": attempt.exam.title,
            "skill": current_skill,
            "submittedAt": (attempt.submitted_at or attempt.started_at).isoformat(),
            "status": status,
        }
        if summary:
            items.append(overview)
            continue
        raw_score = versioned(attempt)
        maximum = question.group.max_score if raw_score and question.group.max_score is not None else question.points
        rubric = answer.rubric_scores if isinstance(answer.rubric_scores, dict) else {}
        items.append({
            **overview,
            "questionId": question.pk,
            "examType": "MULTILEVEL" if "multilevel" in attempt.exam.type.lower() else "IELTS",
            "subType": f"Task ({current_skill.title()})",
            "prompt": question.prompt,
            "responseText": answer.response,
            "hasRecording": bool(answer.audio_key),
            "hasHandwriting": bool(rubric.get("imageKeys") or rubric.get("imageUrls")),
            "rawScore": raw_score,
            "maxScore": maximum,
            "criteriaScores": dict(c1=0, c2=0, c3=0, c4=0),
            "overallBand": answer.score,
        })
    return success({"items": items, "total": total} if with_total else items)


@api_view(["POST"])
@transaction.atomic
def teacher_grade_submission_view(request, submission_id: str):
    from . import mock_grading

    actor = require_authenticated(request)
    require_role(request, "teacher", "instructor", "admin", "super_admin")
    attempt_id, separator, skill = submission_id.rpartition("_")
    if not separator or not attempt_id or skill not in _MANUAL_SKILLS:
        raise ContractAPIException("INVALID_SUBMISSION_ID", "Topshiriq identifikatori noto‘g‘ri", 400)
    # The canonical review, grading and worker paths acquire the same attempt lock.
    attempt = _grading_attempts(actor).select_for_update(of=("self",)).filter(pk=attempt_id).first()
    if attempt is None:
        raise ContractAPIException("NOT_FOUND", "Topshiriq topilmadi", 404)
    if actor.role in ("teacher", "instructor"):
        from apps.legacy_schema.models import StudentProfile

        StudentProfile.objects.select_for_update().only("pk").get(pk=attempt.student_id)
        if not _grading_attempts(actor).filter(pk=attempt.pk).exists():
            raise ContractAPIException("NOT_FOUND", "Topshiriq topilmadi", 404)

    if not isinstance(request.data, dict):
        raise ContractAPIException("VALIDATION_ERROR", "Baholash ma’lumotlari kerak", 400)
    question_id = request.data.get("questionId")
    if not isinstance(question_id, str) or not question_id:
        raise ContractAPIException("VALIDATION_ERROR", "Savol identifikatori kerak", 400)
    skill_answers = _grading_evidence().filter(attempt_id=attempt.pk, **{_MANUAL_SKILL: skill})
    answer = skill_answers.filter(question_id=question_id).first()
    if answer is None:
        raise ContractAPIException("NOT_FOUND", "Topshiriq topilmadi", 404)
    if answer.is_graded:
        raise ContractAPIException("ALREADY_GRADED", "Bu javob baholangan", 409)

    # This queue renders text. Recordings and handwriting require the protected
    # evidence reader in the established assessment review workflow.
    rubric = answer.rubric_scores if isinstance(answer.rubric_scores, dict) else {}
    if answer.audio_key or rubric.get("imageKeys") or rubric.get("imageUrls"):
        raise ContractAPIException("REVIEW_REQUIRED", "Himoyalangan javobni tahlil oynasida tekshiring", 409)
    score = request.data.get("score", request.data.get("overallBand"))
    feedback = request.data.get("feedback")
    if type(score) not in (int, float) or not 0 <= score <= 100 or not math.isfinite(score) or score * 2 % 1:
        raise ContractAPIException("VALIDATION_ERROR", "Ball noto‘g‘ri", 400)
    if feedback is not None and (not isinstance(feedback, str) or len(feedback) > 10000):
        raise ContractAPIException("VALIDATION_ERROR", "Izoh noto‘g‘ri", 400)

    grade = {"questionId": question_id, "score": score, "feedback": feedback}
    criteria = request.data.get("criteriaScores")
    if criteria is not None and not mock_grading.versioned(attempt):
        names = ("ta", "cc", "lr", "gra") if skill == "writing" else ("fluency", "lexical", "grammar", "pronunciation")
        if not isinstance(criteria, dict) or any(f"c{i}" not in criteria for i in range(1, 5)):
            raise ContractAPIException("VALIDATION_ERROR", "Mezon ballari noto‘g‘ri", 400)
        grade["rubricScores"] = {name: criteria[f"c{i}"] for i, name in enumerate(names, 1)}
    result = mock_grading.grade(actor, attempt.pk, grade)
    return success({**result, "submissionStatus": "pending" if skill_answers.filter(is_graded=False).exists() else "graded"})
