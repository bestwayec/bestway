"""Issue and score a single server-owned vocabulary practice session per assignment."""
import csv
import hashlib
import json
from itertools import chain
from tempfile import SpooledTemporaryFile
from types import SimpleNamespace

from django.db import transaction
from django.db.models import Q
from django.http import FileResponse, StreamingHttpResponse
from django.utils import timezone
from rest_framework.decorators import api_view

from apps.legacy_schema.models import StudentProfile, User
from common.api.exceptions import ContractAPIException

from .classroom_roster import member_profiles
from . import classrooms, vocabulary_answers, vocabulary_collections, vocabulary_service
from .domain_contracts import invalid, payload
from .models import ClassroomEnrollment, HomeworkAssignment, HomeworkSubmission, QuizMode, RunnerGameSession, VocabularyAttempt, VocabularyFlashcardProgress, VocabularyFlashcardReceipt, VocabularyHomeworkSession
from .teacher_views import require_authenticated, require_role, success


def assignment_for_student(student_id, assignment_id):
    assignment = HomeworkAssignment.objects.select_related("cohort", "vocabulary_set").filter(
        id=assignment_id, vocabulary_set_id__isnull=False,
    ).first()
    if assignment is None:
        raise ContractAPIException("NOT_FOUND", "Vazifa topilmadi", 404)
    profile = StudentProfile.objects.select_for_update().filter(user_id=student_id).first()
    if not profile or not assignment.cohort.classroom_id or not classrooms.is_member(assignment.cohort, student_id):
        raise ContractAPIException("FORBIDDEN", "Vazifa bu o‘quvchiga biriktirilmagan", 403)
    return assignment


def session_payload(session):
    raw_violations = list(session.violations or []) if isinstance(session.violations, list) else []
    _, v_count, _ = _summarize_violations(raw_violations)
    return {
        "sessionId": session.id,
        "mode": session.mode,
        "result": session.result,
        "questions": [] if session.result is not None else [row["question"] for row in session.questions],
        "violations": raw_violations,
        "violationCount": v_count,
    }


def issue(assignment, student_id, mode):
    existing = VocabularyHomeworkSession.objects.filter(assignment=assignment, student_id=student_id).first()
    if existing:
        return existing
    revision = vocabulary_collections.assignment_revision(assignment)
    # Revisions pinned before Learning 3.0 lack the audio/IPA/synonym keys: default them.
    pinned_words = [SimpleNamespace(
        id=word["id"], english=word["english"], uzbek=word["uzbek"],
        context_sentence=word["contextSentence"], part_of_speech=word["partOfSpeech"],
        audio_url=word.get("audioUrl") or "", pronunciation=word.get("pronunciation") or "",
        synonyms=list(word.get("synonyms") or []),
    ) for word in revision["words"]]
    collection = SimpleNamespace(id=assignment.vocabulary_set_id, title=revision["title"], level=revision["level"])
    quiz = vocabulary_service.quiz_from_words(collection, pinned_words, mode)
    questions = snapshot_questions(assignment.vocabulary_set, quiz, pinned_words)
    return VocabularyHomeworkSession.objects.create(
        assignment=assignment, student_id=student_id, questions=questions, mode=mode,
    )


@api_view(["POST"])
@transaction.atomic
def start_view(request, assignment_id):
    actor = require_authenticated(request)
    require_role(request, "student")
    data = payload(request, {"mode"})
    mode = data.get("mode", QuizMode.MIXED)
    if mode not in QuizMode.values:
        invalid("Mashq turi yaroqsiz")
    assignment = assignment_for_student(actor.id, assignment_id)
    # The teacher's chosen question type wins over the learner's request.
    session = issue(assignment, actor.id, assignment.vocabulary_mode or mode)
    return success(session_payload(session))


@api_view(["GET"])
@transaction.atomic
def settings_view(request, assignment_id):
    """What the learner needs before starting: the teacher's question type & activity mode, if any."""
    actor = require_authenticated(request)
    require_role(request, "student")
    assignment = assignment_for_student(actor.id, assignment_id)
    started = VocabularyHomeworkSession.objects.filter(assignment=assignment, student_id=actor.id).values_list("mode", flat=True).first()
    runner_best = (
        RunnerGameSession.objects.filter(assignment=assignment, student_id=actor.id)
        .order_by("-score", "-accuracy_percent")
        .first()
    )
    return success({
        "mode": assignment.vocabulary_mode,
        "startedMode": started,
        "activityMode": assignment.vocabulary_activity,
        "title": assignment.title,
        "vocabularySetId": assignment.vocabulary_set_id,
        "deadline": assignment.deadline.isoformat() if assignment.deadline else None,
        "minPassPercent": assignment.min_pass_percent,
        "runnerStats": {
            "bestScore": runner_best.score,
            "accuracyPercent": round(runner_best.accuracy_percent, 1),
            "bestStreak": runner_best.best_streak,
        } if runner_best else None,
    })


@api_view(["GET"])
@transaction.atomic
def words_view(request, assignment_id):
    actor = require_authenticated(request)
    require_role(request, "student")
    assignment = assignment_for_student(actor.id, assignment_id)
    return success(vocabulary_collections.assignment_revision(assignment)["words"])


def expected_for(word, question):
    from .vocabulary_questions import NEW_TYPES, expected_answer
    if question["type"] in NEW_TYPES:
        return expected_answer(word, question["type"], question)
    return word.uzbek if question["type"] == QuizMode.ENG_UZB else word.english


def snapshot_questions(vocab_set, quiz, pinned_words=None):
    words = {word.id: word for word in (pinned_words if pinned_words is not None else vocab_set.words.filter(is_archived=False))}
    questions = []
    for question in quiz["questions"]:
        word = words.get(question["wordId"])
        if word is None:
            raise ContractAPIException("VOCABULARY_CHANGED", "To‘plam yangilandi. Qayta urinib ko‘ring", 409)
        questions.append({
            "question": question,
            "english": word.english,
            "uzbek": word.uzbek,
            "expected": expected_for(word, question),
            # every listed translation / synonym / teacher-approved variant is accepted; frozen into the snapshot
            "accepted": vocabulary_answers.accepted_forms(
                word, question["type"], vocabulary_answers.approved_variants(word.id, question["type"])),
        })
    return questions


def answer_by_word(answers, allowed):
    if not isinstance(answers, list) or len(answers) != len(allowed):
        invalid("Har bir so‘zga bittadan javob kerak")
    result = {}
    for item in answers:
        if not isinstance(item, dict):
            invalid("Javob formati yaroqsiz")
        word_id, answer = item.get("wordId"), item.get("answer")
        if not isinstance(word_id, str) or word_id not in allowed or word_id in result:
            invalid("Javobda sessiyaga tegishli noyob so‘z kerak")
        if not isinstance(answer, str) or len(answer) > 500:
            invalid("Javob 500 belgidan oshmasligi kerak")
        if "type" in item and isinstance(allowed[word_id], dict):
            if item["type"] != allowed[word_id]["question"]["type"]:
                invalid("Javob yo‘nalishi sessiyaga mos kelmadi")
        result[word_id] = answer.strip()
    return result


def normalize(answer):
    return " ".join(answer.casefold().split())


def score_snapshot(snapshot, submitted):
    questions = {row["question"]["wordId"]: row for row in snapshot}
    answers = answer_by_word(submitted, questions)
    wrong = []
    for word_id, row in questions.items():
        if not vocabulary_answers.matches(answers[word_id], row["expected"], row.get("accepted")):
            wrong.append({
                "wordId": word_id, "english": row["english"], "uzbek": row["uzbek"],
                "userAnswer": answers[word_id], "correctAnswer": row["expected"], "type": row["question"]["type"],
            })
    total = len(questions)
    correct = total - len(wrong)
    percent = round(100 * correct / total, 1)
    return questions, wrong, correct, total, percent


def _summarize_violations(raw_events) -> tuple[list[dict], int, dict[str, int]]:
    from .anticheat_notifications import humanize_violation_type

    cleaned: list[dict] = []
    breakdown: dict[str, int] = {}
    for item in (raw_events or []):
        if isinstance(item, dict):
            ev = str(item.get("event") or item.get("eventType") or "").strip()
            at = str(item.get("at") or item.get("observedAt") or "")
            q_idx = item.get("questionIndex")
        else:
            ev = str(item or "").strip()
            at = ""
            q_idx = None
        if not ev:
            continue
        label = humanize_violation_type(ev)
        entry: dict = {"event": ev[:64], "label": label}
        if at:
            entry["at"] = at[:64]
        if isinstance(q_idx, int) and q_idx >= 0:
            entry["questionIndex"] = q_idx
        cleaned.append(entry)
        breakdown[label] = breakdown.get(label, 0) + 1
    return cleaned[:100], len(cleaned[:100]), breakdown


@api_view(["POST"])
@transaction.atomic
def violation_view(request, assignment_id):
    """Record an anti-cheat violation during an assigned vocabulary homework quiz and alert the teacher."""
    from .anticheat_notifications import (
        humanize_violation_type,
        notify_teacher_anticheat_violation,
        resolve_teacher_for_student,
    )

    actor = require_authenticated(request)
    require_role(request, "student")
    assignment = assignment_for_student(actor.id, assignment_id)
    data = payload(request, {"sessionId", "event", "questionIndex", "observedAt"})
    raw_event = str(data.get("event") or "").strip()
    if not raw_event or len(raw_event) > 64:
        invalid("Hodisa turi yaroqsiz")

    session_id = data.get("sessionId")
    qs = VocabularyHomeworkSession.objects.select_for_update().filter(
        assignment=assignment, student_id=actor.id,
    )
    if isinstance(session_id, str) and session_id.strip():
        qs = qs.filter(id=session_id.strip())
    session = qs.first()
    if session is None:
        raise ContractAPIException("NOT_FOUND", "Mashq sessiyasi topilmadi", 404)

    now = timezone.now()
    existing = list(session.violations or [])
    if len(existing) < 100:
        q_idx = data.get("questionIndex")
        entry = {
            "event": raw_event,
            "label": humanize_violation_type(raw_event),
            "at": str(data.get("observedAt") or now.isoformat())[:64],
        }
        if isinstance(q_idx, int) and q_idx >= 0:
            entry["questionIndex"] = q_idx
        existing.append(entry)
        session.violations = existing
        session.save(update_fields=["violations"])

    _, total_count, breakdown = _summarize_violations(session.violations)
    group_id, teacher_id = resolve_teacher_for_student(actor.id, assignment=assignment)
    notif = notify_teacher_anticheat_violation(
        student_id=actor.id,
        teacher_id=teacher_id,
        group_id=group_id,
        title=assignment.title,
        violation_type=raw_event,
        total_count=total_count,
        source="vocabulary_homework",
        context_id=assignment.id,
        now=now,
    )
    return success({
        "recorded": True,
        "event": raw_event,
        "violationCount": total_count,
        "violationBreakdown": breakdown,
        "teacherNotified": notif["notified"],
        "throttled": notif["throttled"],
    }, 201)


@api_view(["POST"])
@transaction.atomic
def submit_view(request, assignment_id):
    actor = require_authenticated(request)
    require_role(request, "student")
    assignment = assignment_for_student(actor.id, assignment_id)
    data = payload(request, {"sessionId", "answers", "violations"})
    identifier = data.get("sessionId")
    if not isinstance(identifier, str):
        invalid("Mashq sessiyasi kerak")
    session = VocabularyHomeworkSession.objects.select_for_update().filter(
        id=identifier, student_id=actor.id, assignment=assignment,
    ).first()
    if session is None:
        raise ContractAPIException("NOT_FOUND", "Mashq sessiyasi topilmadi", 404)
    if session.result is not None:
        return success(session.result)

    questions, wrong, correct, total, percent = score_snapshot(session.questions, data.get("answers"))
    now = timezone.now()

    # Merge any client-reported violations not yet persisted live (offline resilience)
    existing_violations = list(session.violations or [])
    prior_count = len(existing_violations)
    raw_client_violations = data.get("violations")
    if isinstance(raw_client_violations, list) and raw_client_violations:
        existing_keys = {
            f"{v.get('event')}:{v.get('at', '')}"
            for v in existing_violations
            if isinstance(v, dict)
        }
        for item in raw_client_violations:
            if len(existing_violations) >= 100:
                break
            if isinstance(item, dict):
                ev = str(item.get("event") or "").strip()
                at = str(item.get("at") or now.isoformat())[:64]
                q_idx = item.get("questionIndex")
            else:
                ev = str(item or "").strip()
                at = now.isoformat()
                q_idx = None
            if not ev:
                continue
            key = f"{ev}:{at}"
            if key in existing_keys:
                continue
            existing_keys.add(key)
            entry = {"event": ev[:64], "at": at}
            if isinstance(q_idx, int) and q_idx >= 0:
                entry["questionIndex"] = q_idx
            existing_violations.append(entry)

    clean_violations, violation_count, violation_breakdown = _summarize_violations(existing_violations)
    if violation_count != prior_count:
        session.violations = clean_violations
        if violation_count > prior_count and clean_violations:
            try:
                from .anticheat_notifications import (
                    notify_teacher_anticheat_violation,
                    resolve_teacher_for_student,
                )

                group_id, teacher_id = resolve_teacher_for_student(actor.id, assignment=assignment)
                notify_teacher_anticheat_violation(
                    student_id=actor.id,
                    teacher_id=teacher_id,
                    group_id=group_id,
                    title=assignment.title,
                    violation_type=clean_violations[-1]["event"],
                    total_count=violation_count,
                    source="vocabulary_homework",
                    context_id=assignment.id,
                    now=now,
                )
            except Exception:
                pass

    attempt = VocabularyAttempt.objects.create(
        student_id=actor.id, set_id=assignment.vocabulary_set_id, mode=session.mode,
        score=correct, total_words=total, percentage=percent, wrong_answers=wrong,
    )
    from .vocabulary_review import record_answer

    missed_ids = {row["wordId"] for row in wrong}
    for word in assignment.vocabulary_set.words.filter(id__in=questions).order_by("id"):
        record_answer(actor.id, word, word.id not in missed_ids, now)

    submission = HomeworkSubmission.objects.create(
        assignment=assignment, student_id=actor.id, score_percent=round(percent),
        is_passed=round(percent) >= assignment.min_pass_percent, status="graded", source="vocabulary_attempt",
        attempt_id=attempt.id, graded_at=now,
    )
    session.result = {
        "attemptId": attempt.id, "score": correct, "totalWords": total, "percentage": percent,
        "pointsAwarded": 0, "mode": session.mode, "wrongAnswers": wrong, "isPassed": submission.is_passed,
        "violationCount": violation_count,
        "violationBreakdown": violation_breakdown,
        "violations": clean_violations,
    }
    session.save(update_fields=["result", "violations"])
    return success(session.result)


@api_view(["GET"])
def results_view(request, group_id, assignment_id):
    actor = require_authenticated(request)
    require_role(request, "teacher", "admin", "super_admin")
    cohort = classrooms.homework_cohort(actor, group_id)
    assignment = HomeworkAssignment.objects.filter(id=assignment_id, cohort=cohort, vocabulary_set_id__isnull=False).first()
    if assignment is None:
        raise ContractAPIException("NOT_FOUND", "Vazifa topilmadi", 404)

    current_members = member_profiles(group_id).values_list("user_id", flat=True)
    current = set(current_members)
    periods = ClassroomEnrollment.objects.filter(group_id=group_id).filter(
        Q(ended_at__gte=assignment.created_at) | Q(ended_at__isnull=True),
        Q(started_at__lte=assignment.deadline) | Q(started_at__isnull=True),
    ).values_list("student_id", flat=True)
    sessions = VocabularyHomeworkSession.objects.filter(assignment=assignment)
    runner_runs = list(RunnerGameSession.objects.filter(assignment=assignment).order_by("-score", "-accuracy_percent"))
    runner_student_ids = {r.student_id for r in runner_runs}
    roster = dict(User.objects.filter(
        Q(id__in=current_members)
        | Q(id__in=periods)
        | Q(id__in=sessions.values("student_id"))
        | Q(id__in=runner_student_ids),
    ).values_list("id", "name"))
    misses = {}
    runner_by_student = {}
    for run in runner_runs:
        for mw in (run.missed_words or []):
            if isinstance(mw, dict):
                wlabel = str(mw.get("english") or mw.get("prompt") or "").strip()
                if wlabel:
                    misses[wlabel] = misses.get(wlabel, 0) + 1
        sid = run.student_id
        cur = runner_by_student.get(sid)
        if cur is None:
            runner_by_student[sid] = {
                "bestScore": run.score,
                "accuracyPercent": round(run.accuracy_percent, 1),
                "bestStreak": run.best_streak,
                "correctCount": run.correct_count,
                "totalAnswered": run.total_answered,
                "runsCount": 1,
                "missedCount": len(run.missed_words or []),
            }
        else:
            cur["runsCount"] += 1
            cur["missedCount"] += len(run.missed_words or [])
            if run.best_streak > cur["bestStreak"]:
                cur["bestStreak"] = run.best_streak
            if run.accuracy_percent > cur["accuracyPercent"]:
                cur["accuracyPercent"] = round(run.accuracy_percent, 1)

    students = []
    seen_students = set()
    for student_id, result, session_violations in sessions.values_list(
        "student_id", "result", "violations",
    ).iterator(chunk_size=100):
        if result is None:
            _, v_count, v_breakdown = _summarize_violations(session_violations or [])
            if v_count <= 0 or student_id not in roster:
                continue
            seen_students.add(student_id)
            rstat = runner_by_student.get(student_id)
            students.append({
                "studentId": student_id, "name": roster[student_id],
                "currentlyEnrolled": student_id in current,
                "score": 0, "totalWords": 0,
                "percentage": 0, "isPassed": False,
                "completedVia": "in_progress",
                "violationCount": v_count,
                "violationBreakdown": v_breakdown,
                "integrityStatus": "FLAGGED" if v_count >= 2 else "REVIEW",
                "runnerBestScore": rstat["bestScore"] if rstat else None,
                "runnerAccuracy": rstat["accuracyPercent"] if rstat else None,
                "runnerBestStreak": rstat["bestStreak"] if rstat else None,
                "runnerRunsCount": rstat["runsCount"] if rstat else 0,
            })
            continue
        for row in result["wrongAnswers"]:
            misses[row["english"]] = misses.get(row["english"], 0) + 1
        if student_id not in roster:
            continue
        seen_students.add(student_id)
        rstat = runner_by_student.get(student_id)
        raw_v = session_violations if session_violations else result.get("violations") or []
        _, v_count, v_breakdown = _summarize_violations(raw_v)
        if v_count == 0 and isinstance(result.get("violationCount"), int):
            v_count = result["violationCount"]
        students.append({
            "studentId": student_id, "name": roster[student_id],
            "currentlyEnrolled": student_id in current,
            "score": result["score"], "totalWords": result["totalWords"],
            "percentage": result["percentage"], "isPassed": result["isPassed"],
            "completedVia": "quiz",
            "violationCount": v_count,
            "violationBreakdown": v_breakdown,
            "integrityStatus": "FLAGGED" if v_count >= 2 else "REVIEW" if v_count == 1 else "CLEAN",
            "runnerBestScore": rstat["bestScore"] if rstat else None,
            "runnerAccuracy": rstat["accuracyPercent"] if rstat else None,
            "runnerBestStreak": rstat["bestStreak"] if rstat else None,
            "runnerRunsCount": rstat["runsCount"] if rstat else 0,
        })
    for student_id, rstat in runner_by_student.items():
        if student_id in seen_students or student_id not in roster:
            continue
        seen_students.add(student_id)
        pct = rstat["accuracyPercent"]
        students.append({
            "studentId": student_id, "name": roster[student_id],
            "currentlyEnrolled": student_id in current,
            "score": rstat["correctCount"], "totalWords": rstat["totalAnswered"],
            "percentage": pct, "isPassed": round(pct) >= assignment.min_pass_percent,
            "completedVia": "runner",
            "violationCount": 0,
            "violationBreakdown": {},
            "integrityStatus": "CLEAN",
            "runnerBestScore": rstat["bestScore"],
            "runnerAccuracy": pct,
            "runnerBestStreak": rstat["bestStreak"],
            "runnerRunsCount": rstat["runsCount"],
        })
    leaderboard = sorted(
        (
            {
                "studentId": sid,
                "name": roster.get(sid, "Student"),
                "bestScore": rstat["bestScore"],
                "accuracyPercent": rstat["accuracyPercent"],
                "bestStreak": rstat["bestStreak"],
                "runsCount": rstat["runsCount"],
            }
            for sid, rstat in runner_by_student.items()
            if sid in roster
        ),
        key=lambda row: (-row["bestScore"], -row["accuracyPercent"], row["name"]),
    )
    ranked_misses = sorted(misses.items(), key=lambda row: (-row[1], row[0]))
    students.sort(key=lambda row: (row["name"], row["studentId"]))
    completed = {student["studentId"] for student in students}
    overdue_ids = set(roster) - completed if assignment.deadline < timezone.now() else set()
    overdue_rows = sorted(
        ({"studentId": pk, "name": roster[pk], "currentlyEnrolled": pk in current} for pk in overdue_ids),
        key=lambda row: (row["name"], row["studentId"]),
    )
    download = request.query_params.get("download")
    if download in ("csv", "xlsx"):
        return export_results(download, students, ranked_misses)
    from .domain_contracts import pagination

    query = pagination(request, {"search"})
    term = (query.get("search") or "").strip().casefold()
    filtered = [row for row in students if term in row["name"].casefold()]
    offset = (query["page"] - 1) * query["limit"]
    return success({
        "activityMode": assignment.vocabulary_activity,
        "assignedCount": len(roster), "completedCount": len(students),
        "overdueCount": len(overdue_rows), "overdueStudents": overdue_rows[:100],
        "students": filtered[offset:offset + query["limit"]], "page": query["page"],
        "hasNext": len(filtered) > offset + query["limit"],
        "missedWords": [{"english": word, "count": count} for word, count in ranked_misses],
        "leaderboard": [{"rank": idx, **row} for idx, row in enumerate(leaderboard[:25], 1)],
    })


def safe_spreadsheet_text(text):
    return "'" + text if text.lstrip().startswith(("=", "+", "-", "@")) else text


class CSVLine:
    def write(self, value):
        return value


def export_results(extension, students, missed):
    headers = ("Student", "Correct", "Total", "Percentage", "Passed")
    scores = ((safe_spreadsheet_text(row["name"]), row["score"], row["totalWords"],
               row["percentage"], row["isPassed"]) for row in students)
    missed_headers = ("Commonly missed word", "Count")
    missed_rows = ((safe_spreadsheet_text(word), count) for word, count in missed)
    if extension == "xlsx":
        from openpyxl import Workbook

        workbook = Workbook(write_only=True)
        results = workbook.create_sheet("Results")
        results.append(headers)
        for row in scores:
            results.append(row)
        difficult_words = workbook.create_sheet("Difficult words")
        difficult_words.append(missed_headers)
        for row in missed_rows:
            difficult_words.append(row)
        content = SpooledTemporaryFile(max_size=512 * 1024, mode="w+b")
        try:
            workbook.save(content)
            content.seek(0)
        except Exception:
            content.close()
            raise
        response = FileResponse(content, content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
    else:
        writer = csv.writer(CSVLine())
        rows = chain((headers,), scores, ((), missed_headers), missed_rows)
        response = StreamingHttpResponse(chain(("\ufeff",), map(writer.writerow, rows)), content_type="text/csv; charset=utf-8")
    response["Content-Disposition"] = f'attachment; filename="vocabulary-results.{extension}"'
    return response


@api_view(["GET"])
@transaction.atomic
def snapshot_view(request, assignment_id):
    actor = require_authenticated(request)
    require_role(request, "student")
    assignment = assignment_for_student(actor.id, assignment_id)
    return success(vocabulary_collections.assignment_revision(assignment))


_FLASHCARD_FIELDS = {"lastWordId", "wordId", "status", "order"}
_FLASHCARD_BATCH = _FLASHCARD_FIELDS | {"mutations", "clientRevision"}


def _flashcard_state(progress, acknowledged=None):
    result = {
        "lastWordId": progress.last_word_id if progress else "",
        "familiarity": progress.familiarity if progress else {},
        "order": progress.word_order if progress else [],
        "lastStudiedAt": progress.last_studied_at if progress else None,
        "serverRevision": progress.sync_revision if progress else 0,
    }
    if acknowledged is not None:
        result["acknowledgedOpIds"] = acknowledged
    return success(result)


def _apply_flashcard_change(progress, change, allowed):
    if not _FLASHCARD_FIELDS.intersection(change) or ("wordId" in change) != ("status" in change):
        invalid("Select a word, study position or shuffle order")
    for key in ("lastWordId", "wordId"):
        if key in change and (not isinstance(change[key], str) or change[key] not in allowed):
            invalid("Word does not belong to the assignment")
    if "status" in change and change["status"] not in ("known", "practice"):
        invalid("Invalid flashcard status")
    if "order" in change:
        order = change["order"]
        if not isinstance(order, list) or len(order) != len(allowed) or not all(isinstance(word, str) for word in order) or set(order) != allowed:
            invalid("Shuffle order must contain every assigned word once")
        progress.word_order = order
    if "lastWordId" in change:
        progress.last_word_id = change["lastWordId"]
    if "status" in change:
        progress.familiarity[change["wordId"]] = change["status"]


def _apply_flashcard_batch(progress, mutations, allowed):
    if not isinstance(mutations, list) or not 1 <= len(mutations) <= 100:
        invalid("Mutations must be a list of 1 to 100 items")
    if progress.pk is None:
        progress.save()
    existing = {
        receipt.op_id: receipt.fingerprint
        for receipt in VocabularyFlashcardReceipt.objects.filter(progress=progress)
        .filter(op_id__in=[
            op["opId"] for op in mutations if isinstance(op, dict) and isinstance(op.get("opId"), str)
        ])
    }
    acknowledged = {}
    new_receipts = []
    for op in mutations:
        if not isinstance(op, dict) or op.keys() - (_FLASHCARD_FIELDS | {"opId", "timestamp"}):
            invalid("Invalid flashcard mutation")
        op_id = op.get("opId")
        if not isinstance(op_id, str) or not 1 <= len(op_id) <= 100 or not op_id.strip():
            invalid("Invalid flashcard operation identifier")
        fields = {key: op[key] for key in _FLASHCARD_FIELDS if key in op}
        fingerprint = hashlib.sha256(json.dumps(fields, sort_keys=True).encode()).hexdigest()
        if op_id in existing:
            if fingerprint != existing[op_id]:
                raise ContractAPIException("OPERATION_CONFLICT", "Operation identifier has already been used", 409)
        else:
            _apply_flashcard_change(progress, fields, allowed)
            new_receipts.append(VocabularyFlashcardReceipt(progress=progress, op_id=op_id, fingerprint=fingerprint))
            existing[op_id] = fingerprint
        acknowledged[op_id] = None
    if new_receipts:
        VocabularyFlashcardReceipt.objects.bulk_create(new_receipts)
        progress.sync_revision += len(new_receipts)
        progress.save()
    return list(acknowledged)


def _flashcards(request, assignment_id):
    actor = require_authenticated(request)
    require_role(request, "student")
    # The assignment lookup locks the student profile, covering the first write,
    # the legacy PATCH path and concurrent writes from separate devices.
    assignment = assignment_for_student(actor.id, assignment_id)
    progress = VocabularyFlashcardProgress.objects.filter(assignment=assignment, student_id=actor.id).first()
    if request.method == "GET":
        return _flashcard_state(progress)

    data = payload(request, _FLASHCARD_BATCH)
    allowed = {word["id"] for word in vocabulary_collections.assignment_revision(assignment)["words"]}
    progress = progress or VocabularyFlashcardProgress(assignment=assignment, student_id=actor.id)
    if "mutations" in data or request.method == "POST":
        # Earlier clients also sent a top-level position/order copied from the
        # whole local queue. Only the operations in this batch can be committed.
        return _flashcard_state(progress, _apply_flashcard_batch(progress, data.get("mutations"), allowed))

    _apply_flashcard_change(progress, data, allowed)
    progress.sync_revision += 1
    progress.save()
    return _flashcard_state(progress)


@api_view(["GET", "PATCH"])
@transaction.atomic
def flashcards_view(request, assignment_id):
    return _flashcards(request, assignment_id)


@api_view(["POST"])
@transaction.atomic
def flashcards_sync_view(request, assignment_id):
    return _flashcards(request, assignment_id)


@api_view(["GET"])
def learner_history_view(request):
    actor = require_authenticated(request)
    require_role(request, "student")
    from .domain_contracts import pagination

    query = pagination(request)
    offset = (query["page"] - 1) * query["limit"]
    rows = HomeworkSubmission.objects.filter(student_id=actor.id, source="vocabulary_attempt").order_by("-completed_at", "-pk")
    entries = list(rows.values("assignment_id", "assignment__title", "score_percent", "completed_at", "is_passed")
                   [offset:offset + query["limit"] + 1])
    return success({"entries": entries[:query["limit"]], "page": query["page"], "hasNext": len(entries) > query["limit"]})
