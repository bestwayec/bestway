"""REST API views for the Vocabulary Engine, Quizzes, SRS, and Excel Export."""
from django.core import signing
from django.db import transaction
from django.db.models import Count, Q
from django.http import HttpResponse
from django.utils import timezone
from rest_framework.decorators import api_view, permission_classes, renderer_classes
from rest_framework.permissions import AllowAny
from rest_framework.renderers import JSONRenderer
from rest_framework.response import Response

from common.api.exceptions import ContractAPIException

from .assessment_views import _XlsxRenderer
from .models import UserWeakWord, VocabularyAttempt, VocabularyReviewEvent, VocabularySet, VocabularyWord
from .views import require_authenticated, require_role, success
from . import vocabulary_service as service
from . import vocabulary_collections, vocabulary_review


def can_manage_set(user, vocab_set):
    role = getattr(user, "role", None)
    if role in ("admin", "super_admin"):
        return True
    if role != "teacher":
        return False
    group_teacher = getattr(vocab_set.group, "teacher_id", None) if vocab_set.group_id else None
    return user.id in (vocab_set.created_by_id, group_teacher)


def assert_manages_set(user, vocab_set):
    if not can_manage_set(user, vocab_set):
        raise ContractAPIException("FORBIDDEN", "Bu lug'at to'plami sizga tegishli emas", 403)


STAFF_ROLES = ("teacher", "admin", "super_admin")


def student_visibility(user):
    """Q filter of the sets a non-staff user may see: sets created by the teachers of
    all their active groups, sets assigned to their groups, and their own sets. Staff see all.
    Returns None for staff (no filter)."""
    from apps.legacy_schema.models import Group
    from .classroom_roster import student_group_ids

    if getattr(user, "role", None) in STAFF_ROLES:
        return None
    visible = Q(created_by_id=user.id)
    group_ids = list(student_group_ids(user.id))
    if group_ids:
        visible |= Q(group_id__in=group_ids, is_public=True)
        teacher_ids = list(Group.objects.filter(id__in=group_ids, teacher_id__isnull=False).values_list("teacher_id", flat=True).distinct())
        if teacher_ids:
            visible |= Q(created_by_id__in=teacher_ids, group_id__isnull=True, is_public=True)
    return visible


def visible_collections(user):
    if user.role == "teacher":
        return Q(is_public=True) | Q(created_by_id=user.id) | Q(group__teacher_id=user.id)
    return student_visibility(user)


def visible_set(request, set_id):
    """The set if this user may study it; 404 otherwise (no existence leak)."""
    require_authenticated(request)
    rows = VocabularySet.objects.select_related("group", "created_by").filter(id=set_id)
    visible = visible_collections(request.user)
    if visible is not None:
        rows = rows.filter(visible)
    vocab_set = rows.first()
    if not vocab_set:
        raise ContractAPIException("VOCABULARY_SET_NOT_FOUND", "Lug'at to'plami topilmadi", 404)
    return vocab_set


def managed_set(request, set_id):
    require_authenticated(request)
    require_role(request, "teacher", "admin", "super_admin")
    vocab_set = VocabularySet.objects.select_related("group").filter(id=set_id).first()
    if not vocab_set:
        raise ContractAPIException("VOCABULARY_SET_NOT_FOUND", "Lug'at to'plami topilmadi", 404)
    assert_manages_set(request.user, vocab_set)
    return vocab_set


@api_view(["GET", "POST"])
@permission_classes([AllowAny])
def vocabulary_sets_view(request):
    require_authenticated(request)

    if request.method == "GET":
        qs = (
            VocabularySet.objects.select_related("group", "created_by")
            .annotate(active_word_count=Count("words", filter=Q(words__is_archived=False)))
        )
        visible = visible_collections(request.user)
        if visible is not None:
            qs = qs.filter(visible)

        group_id = request.query_params.get("group_id") or request.query_params.get("groupId")
        level = request.query_params.get("level")
        exam_track = (request.query_params.get("examTrack") or request.query_params.get("track") or "").strip().lower()

        if group_id:
            qs = qs.filter(group_id=group_id)
        if request.query_params.get("owned") == "true":
            require_role(request, "teacher", "admin", "super_admin")
            qs = qs.filter(created_by_id=request.user.id)
        if level:
            qs = qs.filter(level=level)
        track_filter = vocabulary_review.track_db_filter(exam_track)
        if track_filter is not None:
            db_track, lvl_match = track_filter
            qs = qs.filter(Q(exam_track=db_track) | Q(level__iexact=lvl_match))

        sets_list = list(qs)
        set_ids = [s.id for s in sets_list]

        # For students: include their last attempt and best score (1 query)
        user_id = request.user.id
        user_attempts = {
            a.set_id: a
            for a in VocabularyAttempt.objects.filter(student_id=user_id, set_id__in=set_ids).order_by("completed_at")
        } if set_ids else {}

        # Single grouped SRS fetch across all returned sets (zero N+1)
        now = timezone.now()
        progress_by_set: dict[str, dict[str, int]] = {}
        if set_ids:
            srs_rows = UserWeakWord.objects.filter(
                student_id=user_id,
                word__set_id__in=set_ids,
                word__is_archived=False,
            ).values(
                "word__set_id",
                "is_mastered",
                "next_review_at",
                "lapses",
                "mistake_count",
                "correct_streak",
                "interval_days",
                "review_count",
                "ease_factor",
            )
            for row in srs_rows:
                sid = row["word__set_id"]
                bucket = progress_by_set.setdefault(
                    sid, {"mastered": 0, "review": 0, "learning": 0, "due": 0, "weak": 0, "tracked": 0}
                )
                bucket["tracked"] += 1
                row_ns = type("Row", (), row)()
                state = vocabulary_review.classify_mastery_state(row_ns)
                if state in bucket:
                    bucket[state] += 1
                if vocabulary_review.is_due_word(row_ns, now):
                    bucket["due"] += 1
                if vocabulary_review.is_weak_word(row_ns):
                    bucket["weak"] += 1

        data = []
        for s in sets_list:
            att = user_attempts.get(s.id)
            word_count = int(getattr(s, "active_word_count", 0) or 0)
            prog = progress_by_set.get(s.id, {"mastered": 0, "review": 0, "learning": 0, "due": 0, "weak": 0, "tracked": 0})
            new_count = max(0, word_count - prog["tracked"])
            mastered_pct = round(100.0 * prog["mastered"] / word_count, 1) if word_count > 0 else 0.0
            data.append({
                "id": s.id,
                "title": s.title,
                "description": s.description,
                "level": s.level,
                "examTrack": s.exam_track,
                "track": vocabulary_review.normalize_track(s.exam_track, s.level),
                "groupId": s.group_id,
                "groupName": s.group.name if s.group else None,
                "createdById": s.created_by_id,
                "createdByName": getattr(s.created_by, "name", "") if s.created_by else "",
                "canEdit": can_manage_set(request.user, s),
                "wordCount": word_count,
                "masteredCount": prog["mastered"],
                "dueCount": prog["due"],
                "weakCount": prog["weak"],
                "learningCount": prog["learning"],
                "reviewCount": prog["review"],
                "newCount": new_count,
                "masteredPercent": mastered_pct,
                "createdAt": s.created_at.isoformat(),
                "userBestPercentage": round(att.percentage, 1) if att else None,
                "myAttempt": {
                    "score": att.score,
                    "totalWords": att.total_words,
                    "percentage": att.percentage,
                    "pointsAwarded": att.points_awarded,
                    "completedAt": att.completed_at.isoformat(),
                } if att else None,
            })
        return success(data)

    # POST: create set
    require_role(request, "teacher", "admin", "super_admin")
    payload = request.data
    title = payload.get("title", "")
    description = payload.get("description", "")
    level = payload.get("level", "B1")
    exam_track = payload.get("examTrack") or payload.get("exam_track")
    group_id = payload.get("groupId") or payload.get("group_id")
    is_public = payload.get("isPublic", True)
    if not isinstance(is_public, bool):
        raise ContractAPIException("VALIDATION_ERROR", "isPublic qiymati mantiqiy bo‘lishi kerak", 400)
    if group_id:
        from . import groups

        groups.assert_manages_group(request.user, groups.get_group(group_id))

    raw_text = payload.get("rawText") or payload.get("raw_text")
    words = payload.get("words")

    if raw_text and not words:
        words = service.parse_raw_vocabulary_text(raw_text)

    if not words:
        raise ContractAPIException("VALIDATION_ERROR", "So'zlar ro'yxati yoki xom matn kiritilishi shart", 400)

    vocab_set = service.create_vocabulary_set(
        actor=request.user,
        title=title,
        words=words,
        level=level,
        group_id=group_id,
        description=description,
        is_public=is_public,
        exam_track=exam_track,
    )
    return success({
        "id": vocab_set.id,
        "title": vocab_set.title,
        "level": vocab_set.level,
        "examTrack": getattr(vocab_set, "exam_track", "general"),
        "wordCount": vocab_set.words.count(),
        "createdAt": vocab_set.created_at.isoformat(),
    }, status=201)


@api_view(["POST"])
@permission_classes([AllowAny])
def parse_text_preview_view(request):
    """Utility endpoint to test/parse text in real-time before saving."""
    require_authenticated(request)
    raw_text = request.data.get("rawText") or request.data.get("raw_text") or ""
    parsed = service.parse_raw_vocabulary_text(raw_text)
    return success({
        "words": parsed,
        "count": len(parsed),
    })


@api_view(["GET", "PATCH", "DELETE"])
@permission_classes([AllowAny])
def vocabulary_set_detail_view(request, set_id):
    if request.method == "PATCH":
        from .domain_contracts import payload

        editable = managed_set(request, set_id)
        fields = payload(request, {"title", "description", "level", "examTrack", "isPublic", "revision", "words"})
        updated = vocabulary_collections.edit_collection(editable, fields)
        view = vocabulary_collections.snapshot(updated)
        return success({"id": updated.id, **view, "description": updated.description, "isPublic": updated.is_public})
    vocab_set = visible_set(request, set_id)

    if request.method == "DELETE":
        require_role(request, "teacher", "admin", "super_admin")
        assert_manages_set(request.user, vocab_set)
        if vocab_set.homework_assignments.exists():
            raise ContractAPIException("SET_ASSIGNED", "Biriktirilgan to‘plamni o‘chirib bo‘lmaydi", 409)
        vocab_set.delete()
        return success({"deleted": True})

    active_words = list(vocab_set.words.filter(is_archived=False))
    now = timezone.now()
    reviews_by_word: dict[str, UserWeakWord] = {}
    if active_words:
        reviews_by_word = {
            r.word_id: r
            for r in UserWeakWord.objects.filter(
                student_id=request.user.id,
                word_id__in=[w.id for w in active_words],
            )
        }

    words = []
    mastery_summary = {"new": 0, "learning": 0, "review": 0, "mastered": 0, "due": 0, "weak": 0}
    for w in active_words:
        rev = reviews_by_word.get(w.id)
        payload_word = vocabulary_review.serialize_rich_word(w, rev, now=now, vocab_set=vocab_set)
        words.append(payload_word)
        state = payload_word["masteryState"]
        mastery_summary[state] = mastery_summary.get(state, 0) + 1
        if payload_word["srs"]["isDue"]:
            mastery_summary["due"] += 1
        if payload_word["srs"]["isWeak"]:
            mastery_summary["weak"] += 1

    total_w = len(active_words)
    mastery_summary["total"] = total_w
    mastery_summary["masteredPercent"] = round(100.0 * mastery_summary["mastered"] / total_w, 1) if total_w > 0 else 0.0

    # Student's attempt history on this set
    attempts = [
        {
            "id": a.id,
            "score": a.score,
            "totalWords": a.total_words,
            "percentage": a.percentage,
            "pointsAwarded": a.points_awarded,
            "mode": a.mode,
            "completedAt": a.completed_at.isoformat(),
        }
        for a in VocabularyAttempt.objects.filter(student_id=request.user.id, set_id=set_id).order_by("-completed_at")[:5]
    ]

    return success({
        "id": vocab_set.id,
        "title": vocab_set.title,
        "revision": vocab_set.revision,
        "isPublic": vocab_set.is_public,
        "canEdit": can_manage_set(request.user, vocab_set),
        "description": vocab_set.description,
        "level": vocab_set.level,
        "examTrack": getattr(vocab_set, "exam_track", "general"),
        "track": vocabulary_review.normalize_track(getattr(vocab_set, "exam_track", "general"), vocab_set.level),
        "groupId": vocab_set.group_id,
        "groupName": vocab_set.group.name if vocab_set.group else None,
        "words": words,
        "wordCount": len(words),
        "masterySummary": mastery_summary,
        "attempts": attempts,
        # How many words can support each Vocabulary 3.0 question type (grounded data only).
        "questionTypes": question_type_counts(vocab_set, active_words=active_words),
    })


def question_type_counts(vocab_set, active_words=None):
    from . import vocabulary_questions
    counts = {t: 0 for t in vocabulary_questions.NEW_TYPES}
    source = active_words[:service.MAX_PRACTICE_WORDS] if active_words is not None else vocab_set.words.filter(is_archived=False)[:service.MAX_PRACTICE_WORDS]
    for word in source:
        for q_type in vocabulary_questions.eligible_types(word):
            counts[q_type] += 1
    return counts


@api_view(["GET"])
@permission_classes([AllowAny])
def vocabulary_quiz_view(request, set_id):
    vocab_set = visible_set(request, set_id)
    mode = request.query_params.get("mode", "mixed")
    return success(service.issue_practice(
        request.user, vocab_set, mode, explicit=request.query_params.get("session") == "explicit",
    ))


@api_view(["POST"])
@permission_classes([AllowAny])
def vocabulary_submit_view(request, set_id):
    from .domain_contracts import invalid, payload

    visible_set(request, set_id)
    data = payload(request, {"mode", "answers", "sessionId"})
    session_id = data.get("sessionId")
    if "sessionId" in data and (not isinstance(session_id, str) or not 1 <= len(session_id) <= 255):
        invalid("Mashq sessiyasi yaroqsiz")
    return success(service.submit_quiz_attempt(
        student=request.user,
        set_id=set_id,
        mode=data.get("mode", None if session_id else "mixed"),
        answers=data.get("answers"),
        session_id=session_id,
    ))


@api_view(["GET"])
@permission_classes([AllowAny])
def vocabulary_group_report_view(request, set_id):
    managed_set(request, set_id)

    report_data = service.get_vocabulary_set_report(set_id)
    return success(report_data)


@api_view(["GET"])
@permission_classes([AllowAny])
@renderer_classes([JSONRenderer, _XlsxRenderer])
def vocabulary_export_excel_view(request, set_id):
    managed_set(request, set_id)

    excel_bytes = service.export_vocabulary_set_excel(set_id, actor=request.user)
    response = HttpResponse(
        excel_bytes,
        content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    )
    response["Content-Disposition"] = f'attachment; filename="vocabulary-{set_id}.xlsx"'
    response["Cache-Control"] = "private, no-store"
    return response


@api_view(["GET"])
@permission_classes([AllowAny])
def srs_quiz_view(request):
    require_authenticated(request)
    quiz = service.generate_srs_quiz_for_user(request.user.id)
    return success(quiz)


@api_view(["POST"])
@permission_classes([AllowAny])
@transaction.atomic
def srs_submit_view(request):
    require_authenticated(request)
    from .domain_contracts import invalid
    from .vocabulary_homework import answer_by_word, normalize

    if not isinstance(request.data, dict) or not isinstance(request.data.get("sessionId"), str):
        invalid("Takrorlash sessiyasi kerak")
    try:
        session = signing.loads(request.data["sessionId"], salt="bestway-vocabulary-review", max_age=3600)
    except signing.BadSignature:
        invalid("Takrorlash sessiyasi yaroqsiz yoki muddati tugagan")
    if session["owner"] != request.user.id:
        raise ContractAPIException("FORBIDDEN", "Sessiya bu foydalanuvchiga tegishli emas", 403)
    # In-flight batches issued before the revision field remain valid for their signed lifetime.
    questions = {word_id: (kind, version, revision[0] if revision else None)
                 for word_id, kind, version, *revision in session["words"]}
    answers = answer_by_word(request.data.get("answers"), questions)
    rows = UserWeakWord.objects.select_for_update(of=("self",)).select_related("word").filter(
        student_id=request.user.id, word_id__in=questions,
    ).order_by("word_id")
    rows = list(rows)
    now = timezone.now()
    if len(rows) != len(questions) or any(
        row.review_count != questions[row.word_id][1]
        or (questions[row.word_id][2] is not None and
            questions[row.word_id][2] != vocabulary_review.word_revision(row.word))
        or (row.next_review_at is not None and row.next_review_at > now)
        for row in rows
    ):
        raise ContractAPIException("REVIEW_SESSION_STALE", "Takrorlash savollari yangilandi", 409)

    wrong = []
    for row in rows:
        word = row.word
        kind = questions[word.id][0]
        expected = word.uzbek if kind == "eng_uzb" else word.english
        from . import vocabulary_answers
        accepted = vocabulary_answers.accepted_forms(word, kind, vocabulary_answers.approved_variants(word.id, kind))
        correct = vocabulary_answers.matches(answers[word.id], expected, accepted)
        vocabulary_review.update_review(row, correct, now)
        if not correct:
            wrong.append({
                "wordId": word.id, "english": word.english, "uzbek": word.uzbek,
                "userAnswer": answers[word.id], "correctAnswer": expected,
            })
    total = len(rows)
    score = total - len(wrong)
    return success({
        "score": score, "totalWords": total, "percentage": round(100 * score / total, 1),
        "pointsAwarded": 0, "mode": "srs_mixed", "wrongAnswers": wrong,
        "masteredCount": sum(row.is_mastered for row in rows),
    })


@api_view(["GET"])
@permission_classes([AllowAny])
def srs_stats_view(request):
    require_authenticated(request)
    weak_records = list(
        UserWeakWord.objects.filter(student_id=request.user.id)
        .select_related("word", "word__set")
        .order_by("-lapses", "-mistake_count", "-last_reviewed")
    )
    now = timezone.now()
    total_unmastered = sum(1 for r in weak_records if not r.is_mastered)
    total_mastered = sum(1 for r in weak_records if r.is_mastered)
    total_due = sum(1 for r in weak_records if vocabulary_review.is_due_word(r, now))

    words = []
    for r in weak_records[:50]:
        rich = vocabulary_review.serialize_rich_word(r.word, r, now=now)
        words.append({
            "id": r.word.id,
            "wordId": r.word.id,
            "english": r.word.english,
            "uzbek": r.word.uzbek,
            "word": rich["word"],
            "translationUz": rich["translationUz"],
            "definitionEn": rich["definitionEn"],
            "phonetic": rich["phonetic"],
            "partOfSpeech": rich["partOfSpeech"],
            "exampleSentence": rich["exampleSentence"],
            "collocations": rich["collocations"],
            "synonyms": rich["synonyms"],
            "track": rich["track"],
            "level": rich["level"],
            "setId": rich["setId"],
            "setTitle": rich["setTitle"],
            "masteryState": rich["masteryState"],
            "mistakeCount": r.mistake_count,
            "correctStreak": r.correct_streak,
            "isMastered": r.is_mastered,
            "isDue": rich["srs"]["isDue"],
            "isWeak": rich["srs"]["isWeak"],
            "easeFactor": rich["srs"]["easeFactor"],
            "lastReviewed": r.last_reviewed.isoformat(),
            "nextReviewAt": r.next_review_at.isoformat() if r.next_review_at else None,
            "reviewCount": r.review_count,
            "intervalDays": r.interval_days,
            "lapses": r.lapses,
            "intervalPreviews": rich["srs"]["intervalPreviews"],
        })

    personal_set_id = None
    try:
        personal_set_id = (
            VocabularySet.objects.filter(
                created_by_id=request.user.id,
                title="Shaxsiy Lug'at Banki (Personal)",
                is_public=False,
            )
            .values_list("id", flat=True)
            .first()
        )
    except Exception:
        personal_set_id = None

    daily_stats = vocabulary_review.compute_daily_stats(request.user.id, weak_records, now=now)

    return success({
        "totalWeakWords": total_unmastered,
        "totalDueWords": total_due,
        "totalMasteredWords": total_mastered,
        "personalSetId": personal_set_id,
        "canPlayRunner": len(weak_records) > 0,
        "weakWords": words,
        **daily_stats,
    })


@api_view(["GET"])
@permission_classes([AllowAny])
def srs_queue_view(request):
    """Unified Due Today / Weak Words / Deck study queue with rich payloads and zero N+1 queries."""
    require_authenticated(request)
    now = timezone.now()

    queue_type = (request.query_params.get("queue") or "due").strip().lower()
    if queue_type not in ("due", "weak", "deck", "all"):
        raise ContractAPIException("VALIDATION_ERROR", "Queue turi yaroqsiz (due, weak, deck, all)", 400)

    raw_track = (request.query_params.get("track") or request.query_params.get("examTrack") or "").strip().lower()
    track_filter = vocabulary_review.track_db_filter(raw_track)

    set_id = (request.query_params.get("setId") or request.query_params.get("deckId") or "").strip() or None
    mastery_filter = (request.query_params.get("masteryState") or request.query_params.get("state") or "").strip().lower() or None
    if mastery_filter and mastery_filter not in vocabulary_review.VALID_MASTERY_STATES:
        raise ContractAPIException("VALIDATION_ERROR", "Mastery holati yaroqsiz (new, learning, review, mastered)", 400)
    weak_only = (request.query_params.get("weakOnly") or "").strip().lower() in ("true", "1", "yes")

    try:
        limit = int(request.query_params.get("limit", 20))
    except (TypeError, ValueError):
        limit = 20
    limit = max(1, min(100, limit))

    pairs: list[tuple[VocabularyWord, UserWeakWord | None, VocabularySet | None]] = []
    due_count = 0
    weak_count = 0

    if set_id:
        vocab_set = visible_set(request, set_id)
        active_words = list(vocab_set.words.filter(is_archived=False))
        word_ids = [w.id for w in active_words]
        reviews_map = {
            r.word_id: r
            for r in UserWeakWord.objects.filter(student_id=request.user.id, word_id__in=word_ids)
        } if word_ids else {}

        for w in active_words:
            rev = reviews_map.get(w.id)
            if vocabulary_review.is_due_word(rev, now):
                due_count += 1
            if vocabulary_review.is_weak_word(rev):
                weak_count += 1
            state = vocabulary_review.classify_mastery_state(rev)
            if mastery_filter and state != mastery_filter:
                continue
            if weak_only and not vocabulary_review.is_weak_word(rev):
                continue
            if queue_type == "due" and rev is not None and not vocabulary_review.is_due_word(rev, now):
                continue
            if queue_type == "weak" and not vocabulary_review.is_weak_word(rev):
                continue
            pairs.append((w, rev, vocab_set))

        # Order: overdue/weakest first, then new words
        def _deck_sort_key(item):
            _w, rev, _vs = item
            if rev is None:
                return (1, 0, 0, 2.5, _w.english.lower())
            due_rank = 0 if vocabulary_review.is_due_word(rev, now) else 2
            return (
                due_rank,
                -int(rev.lapses or 0),
                -int(rev.mistake_count or 0),
                float(rev.ease_factor or 2.5),
                _w.english.lower(),
            )

        pairs.sort(key=_deck_sort_key)
    else:
        base_qs = (
            UserWeakWord.objects.filter(student_id=request.user.id, word__is_archived=False)
            .select_related("word", "word__set")
        )
        if track_filter is not None:
            db_track, lvl_match = track_filter
            base_qs = base_qs.filter(Q(word__set__exam_track=db_track) | Q(word__set__level__iexact=lvl_match))

        if queue_type == "weak" or weak_only:
            rows = list(base_qs.order_by("-lapses", "-mistake_count", "ease_factor", "-last_reviewed", "word_id"))
        else:
            from django.db.models import F as DbF
            rows = list(base_qs.order_by(DbF("next_review_at").asc(nulls_first=True), "-lapses", "-mistake_count", "word_id"))

        tracked_word_ids: set[str] = set()
        for rev in rows:
            tracked_word_ids.add(rev.word_id)
            if vocabulary_review.is_due_word(rev, now):
                due_count += 1
            if vocabulary_review.is_weak_word(rev):
                weak_count += 1
            state = vocabulary_review.classify_mastery_state(rev)
            if mastery_filter and state != mastery_filter:
                continue
            if weak_only and not vocabulary_review.is_weak_word(rev):
                continue
            if queue_type == "due" and not vocabulary_review.is_due_word(rev, now):
                continue
            if queue_type == "weak" and not vocabulary_review.is_weak_word(rev):
                continue
            pairs.append((rev.word, rev, rev.word.set))

        # Include unstudied ("new") words from visible sets when requested
        if (queue_type == "all" or mastery_filter == "new") and not weak_only and (mastery_filter in (None, "new")):
            new_qs = VocabularyWord.objects.filter(is_archived=False).select_related("set")
            visible = visible_collections(request.user)
            if visible is not None:
                visible_set_ids = list(VocabularySet.objects.filter(visible).values_list("id", flat=True))
                new_qs = new_qs.filter(set_id__in=visible_set_ids)
            if track_filter is not None:
                db_track, lvl_match = track_filter
                new_qs = new_qs.filter(Q(set__exam_track=db_track) | Q(set__level__iexact=lvl_match))
            if tracked_word_ids:
                new_qs = new_qs.exclude(id__in=tracked_word_ids)
            remaining = max(0, limit - len(pairs))
            if remaining > 0:
                for w in new_qs.order_by("-set__created_at", "english")[:remaining]:
                    pairs.append((w, None, w.set))

    total_count = len(pairs)
    selected = pairs[:limit]
    items = [
        vocabulary_review.serialize_rich_word(w, rev, now=now, vocab_set=vset)
        for w, rev, vset in selected
    ]

    # Collect clean distractors for Context Cloze / MC drills without N+1
    eng_pool = list(dict.fromkeys(item["word"] for item in items if item["word"]))
    uz_pool = list(dict.fromkeys(item["translationUz"] for item in items if item["translationUz"]))
    if len(eng_pool) < 8 or len(uz_pool) < 8:
        extra_rows = list(
            VocabularyWord.objects.filter(is_archived=False, set__is_public=True)
            .values_list("english", "uzbek")[:24]
        )
        for eng, uz in extra_rows:
            if eng and eng not in eng_pool:
                eng_pool.append(eng)
            if uz and uz not in uz_pool:
                uz_pool.append(uz)
            if len(eng_pool) >= 16 and len(uz_pool) >= 16:
                break

    return success({
        "queueType": queue_type,
        "totalCount": total_count,
        "dueCount": due_count,
        "weakCount": weak_count,
        "items": items,
        "distractorPool": {
            "english": eng_pool[:24],
            "uzbek": uz_pool[:24],
        },
    })


@api_view(["POST"])
@permission_classes([AllowAny])
@transaction.atomic
def srs_review_view(request):
    """Submit one or more SM-2 card ratings (again / hard / good / easy) with zero N+1 lookups."""
    require_authenticated(request)
    from .domain_contracts import invalid

    body = request.data if isinstance(request.data, dict) else {}
    is_batch = isinstance(body.get("reviews"), list)
    raw_reviews = body.get("reviews") if is_batch else [body]

    if not raw_reviews or len(raw_reviews) > 50:
        invalid("Kamida 1 ta va ko'pi bilan 50 ta takrorlash yuborilishi mumkin")

    validated: list[tuple[str, str]] = []
    for entry in raw_reviews:
        if not isinstance(entry, dict):
            invalid("Takrorlash formati yaroqsiz")
        word_id = entry.get("wordId") or entry.get("word_id") or entry.get("id")
        rating = str(entry.get("rating") or "").strip().lower()
        if not isinstance(word_id, str) or not word_id.strip():
            invalid("wordId kiritilishi shart")
        if rating not in vocabulary_review.VALID_RATINGS:
            invalid("Reyting yaroqsiz (again, hard, good, easy)")
        validated.append((word_id.strip(), rating))

    unique_ids = list(dict.fromkeys(wid for wid, _ in validated))
    words_qs = VocabularyWord.objects.select_related("set").filter(id__in=unique_ids, is_archived=False)
    words_by_id = {w.id: w for w in words_qs}

    # Verify ownership/visibility in bulk (1 query max for tracked words, 1 for visible sets)
    visible = visible_collections(request.user)
    if visible is not None:
        visible_set_ids = set(
            VocabularySet.objects.filter(visible, id__in={w.set_id for w in words_by_id.values()}).values_list("id", flat=True)
        )
        already_tracked_ids = set(
            UserWeakWord.objects.filter(student_id=request.user.id, word_id__in=unique_ids).values_list("word_id", flat=True)
        )
    else:
        visible_set_ids = {w.set_id for w in words_by_id.values()}
        already_tracked_ids = set(unique_ids)

    now = timezone.now()
    results = []
    total_xp = 0
    newly_mastered_count = 0

    for word_id, rating in validated:
        word = words_by_id.get(word_id)
        if word is None or (word.set_id not in visible_set_ids and word.id not in already_tracked_ids):
            raise ContractAPIException("WORD_NOT_FOUND", "So'z topilmadi", 404)
        row, outcome, newly_mastered = vocabulary_review.record_sm2_review(request.user.id, word, rating, now)
        xp = 2 if outcome.correct else 1
        if newly_mastered:
            xp += 5
            newly_mastered_count += 1
        total_xp += xp
        rich = vocabulary_review.serialize_rich_word(word, row, now=now, vocab_set=word.set)
        results.append({
            "wordId": word.id,
            "rating": outcome.rating,
            "correct": outcome.correct,
            "masteryState": outcome.mastery_state,
            "isMastered": outcome.is_mastered,
            "newlyMastered": newly_mastered,
            "easeFactor": outcome.ease_factor,
            "intervalDays": outcome.interval_days,
            "intervalLabel": outcome.interval_label,
            "correctStreak": outcome.correct_streak,
            "lapses": outcome.lapses,
            "mistakeCount": row.mistake_count,
            "reviewCount": row.review_count,
            "nextReviewAt": row.next_review_at.isoformat() if row.next_review_at else None,
            "intervalPreviews": rich["srs"]["intervalPreviews"],
            "xpEarned": xp,
            "word": rich,
        })

    if is_batch:
        return success({
            "results": results,
            "count": len(results),
            "newlyMasteredCount": newly_mastered_count,
            "xpEarned": total_xp,
        })
    return success(results[0])


@api_view(["GET"])
@permission_classes([AllowAny])
def review_history_view(request):
    require_authenticated(request)
    from .domain_contracts import pagination

    query = pagination(request)
    start = (query["page"] - 1) * query["limit"]
    rows = VocabularyReviewEvent.objects.filter(review__student_id=request.user.id).order_by("-reviewed_at", "-pk")
    page = list(rows.values("id", "review__word__english", "reviewed_at", "next_review_at", "correct", "interval_days", "mastered", "rating", "ease_factor")
                [start:start + query["limit"] + 1])
    return success({
        "entries": page[:query["limit"]], "page": query["page"], "hasNext": len(page) > query["limit"],
    })


@api_view(["GET"])
@permission_classes([AllowAny])
def vocabulary_lookup_view(request):
    """Look up translation and phonetic details of an English word (Click-to-Vocab)."""
    require_authenticated(request)
    word = (request.query_params.get("word") or "").strip()
    if not word:
        raise ContractAPIException("WORD_REQUIRED", "So'z ko'rsatilmadi", 400)

    from apps.core.vocabulary_service import lookup_word
    result = lookup_word(word)
    return success(result)


@api_view(["POST"])
@permission_classes([AllowAny])
def add_user_word_view(request):
    """Add a clicked or customized word into student's personal SRS weak words bank."""
    user = require_authenticated(request)
    data = request.data or {}
    english = (data.get("english") or data.get("word") or "").strip()
    uzbek = (data.get("uzbek") or "").strip()
    context_sentence = (data.get("contextSentence") or data.get("context_sentence") or "").strip()
    if not english:
        raise ContractAPIException("WORD_REQUIRED", "Inglizcha so'z kiritilmadi", 400)

    from apps.core.vocabulary_service import add_word_to_user_srs
    result = add_word_to_user_srs(user.id, english=english, uzbek=uzbek, context_sentence=context_sentence)
    return success(result, status=201)


@api_view(["POST"])
@permission_classes([AllowAny])
@transaction.atomic
def assign_vocabulary_to_groups_view(request):
    """Assign a Vocabulary Set to one or more teacher-owned active groups with activity mode."""
    actor = require_authenticated(request)
    require_role(request, "teacher", "admin", "super_admin")

    from . import teacher_workspace as tw
    from .models import VocabularyActivityMode

    data = request.data if isinstance(request.data, dict) else {}
    set_id = data.get("vocabularySetId") or data.get("setId")
    group_ids = data.get("groupIds") or []
    if not isinstance(set_id, str) or not set_id.strip():
        raise ContractAPIException("VALIDATION_ERROR", "Lug'at to'plamini tanlang", 400)
    if not isinstance(group_ids, list) or not group_ids or len(group_ids) > 50:
        raise ContractAPIException("VALIDATION_ERROR", "Kamida bitta guruh tanlang", 400)
    unique_group_ids: list[str] = []
    for gid in group_ids:
        if not isinstance(gid, str) or not gid.strip():
            raise ContractAPIException("VALIDATION_ERROR", "Guruh identifikatori yaroqsiz", 400)
        if gid not in unique_group_ids:
            unique_group_ids.append(gid)

    activity = (data.get("activityMode") or data.get("vocabularyActivity") or VocabularyActivityMode.ANY).strip().lower()
    if activity not in VocabularyActivityMode.values:
        raise ContractAPIException("VALIDATION_ERROR", "Faoliyat turi yaroqsiz (runner, quiz, srs, any)", 400)

    deadline = data.get("deadline")
    if not deadline:
        deadline = (timezone.now() + timezone.timedelta(days=3)).isoformat()

    min_pass = data.get("minPassPercent", 70)
    if isinstance(min_pass, bool) or not isinstance(min_pass, int) or not 0 <= min_pass <= 100:
        raise ContractAPIException("VALIDATION_ERROR", "O'tish bali 0–100 oralig'ida bo'lsin", 400)

    # Validate set access up-front
    managed_set(request, set_id)

    created_assignments = []
    for gid in unique_group_ids:
        payload_for_group = {
            "type": "vocabulary",
            "vocabularySetId": set_id,
            "vocabularyActivity": activity,
            "deadline": deadline,
            "minPassPercent": min_pass,
        }
        if data.get("title"):
            payload_for_group["title"] = data["title"]
        if data.get("vocabularyMode"):
            payload_for_group["vocabularyMode"] = data["vocabularyMode"]
        created_assignments.append(tw.assign_homework(actor, gid, payload_for_group))

    return success({
        "assignments": created_assignments,
        "count": len(created_assignments),
        "activityMode": activity,
    }, status=201)
