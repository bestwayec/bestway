"""Read-only mock-exam catalogue and definition shaping.

Authoring mutations are deliberately kept in their own Phase 3 slice; these
handlers establish the exact existing catalogue access boundary first.
"""
from __future__ import annotations

import math
import re

from apps.legacy_schema.models import (
    MockExam,
    MockPurchase,
    MockQuestion,
    MockQuestionGroup,
    MockSection,
)
from common.api.exceptions import ContractAPIException

from .exam_programs import state

STAFF = {"teacher", "instructor", "admin", "super_admin"}


def is_staff(user) -> bool: return bool(user and user.role in STAFF)
def program_for_type(exam_type: str) -> str:
    if exam_type == "sat":
        return "SAT"
    return "MULTILEVEL" if exam_type == "multilevel" else "IELTS"
def student_title(title: str) -> str:
    return re.sub(r'^REPLACE (?:—|-) ', '', title) if re.fullmatch(r'REPLACE (?:—|-) (IELTS Academic Reading Practice Test|IELTS Academic Reading Passage [1-3]|IELTS Listening Practice Test|IELTS Listening Part [1-4] Practice)', title) else title


def _staff_answer_payload(question) -> dict:
    """Staff/author payloads keep answer keys and rubric-adjacent fields."""
    return {"correctAnswers": question.correct_answers, "acceptedVariants": question.accepted_variants, "audioScript": None}


def _student_question_payload(question, group) -> dict:
    """Student-facing payloads must never expose correct answers, accepted
    variants, or hidden rubric data."""
    from apps.core.mock_authoring import _student_question_payload
    return _student_question_payload(question, group)


def catalogue_queryset(user, program: str | None, exam_type: str | None, practice_level: str | None):
    rows = MockExam.objects.all().order_by("-created_at")
    if exam_type: rows = rows.filter(type=exam_type)
    if is_staff(user):
        if program == "MULTILEVEL": rows = rows.filter(type="multilevel")
        elif program == "SAT": rows = rows.filter(type="sat")
        elif program == "IELTS": rows = rows.filter(type__in=["ielts_academic", "ielts_general"])
        return rows
    if user and user.role == "student":
        with __import__("django.db", fromlist=["connection"]).connection.cursor() as cursor:
            track = state(cursor, user.id)
        if program and program != track["activeProgram"]:
            raise ContractAPIException("PROGRAM_CHANGED", "Your exam track changed. Refresh and try again.", 409)
        allowed = (
            ["multilevel"] if track["activeProgram"] == "MULTILEVEL"
            else ["sat"] if track["activeProgram"] == "SAT"
            else ["ielts_academic", "ielts_general"] if track["activeProgram"] == "IELTS"
            else []
        )
        rows = rows.filter(type__in=allowed).filter(is_published=True) | rows.filter(type__in=allowed).filter(is_demo=True)
    else:
        rows = rows.filter(is_demo=True)
    if practice_level:
        rows = rows.filter(practice_level=practice_level, type="multilevel")
    return rows.order_by("-created_at")


def access_for(user, exam) -> str:
    if is_staff(user): return "granted"
    if user and user.role == "student":
        with __import__("django.db", fromlist=["connection"]).connection.cursor() as cursor:
            track = state(cursor, user.id)
        if track.get("accessPolicy") == "STAFF_ASSIGNED" and program_for_type(exam.type) not in track["availablePrograms"]: return "locked"
    elif exam.type == "multilevel": return "locked"
    if exam.is_demo or exam.price == 0: return "granted"
    if not user or user.role != "student": return "locked"
    if user.id and _approved(user.id) and exam.is_free_for_approved: return "granted"
    purchase = MockPurchase.objects.filter(user_id=user.id, exam_id=exam.id).first()
    return "granted" if purchase and purchase.status == "purchased" else "pending" if purchase and purchase.status == "pending_confirmation" else "locked"


def _approved(user_id: str) -> bool:
    from apps.legacy_schema.models import StudentProfile
    row = StudentProfile.objects.filter(user_id=user_id).values_list("is_approved", flat=True).first()
    return bool(row)


def _groups(section): return list(MockQuestionGroup.objects.filter(section_id=section.id).order_by("sort_order"))
def _questions(group): return list(MockQuestion.objects.filter(group_id=group.id).order_by("sort_order", "number"))


_ADMIN_PUBLISHING_LINE = re.compile(
    r"(?i)(?:replace\s+every\s+replace\s+placeholder|template\s+placeholders\s+and\s+sample\s+answer\s+keys|"
    r"attach\s+(?:the\s+file\s+|required\s+images\s+)?before\s+publish(?:ing)?|"
    r"preview\s+only\s*[—–-]\s*students\s+see\s+this\s+after\s+you\s+publish|"
    r"must\s+be\s+(?:replaced|resolved|verified)[^\n]*before\s+publish(?:ing|cation)?)"
)


def sanitize_student_task_text(value: str | None) -> str | None:
    """Removes known internal authoring/publishing reminder lines from student-facing exam fields
    while preserving legitimate examination instructions and historical exam content."""
    if not isinstance(value, str) or not value:
        return value
    lines = value.splitlines()
    kept = [line for line in lines if not _ADMIN_PUBLISHING_LINE.search(line)]
    if len(kept) == len(lines):
        return value
    cleaned = "\n".join(kept).strip()
    return cleaned or None


def shape_question(question, answers: bool):
    prompt_str = (question.prompt if answers else sanitize_student_task_text(question.prompt)) or ""
    value = {
        "id": question.id,
        "number": question.number,
        "sortOrder": question.sort_order,
        "type": question.type,
        "questionType": question.type,
        "kind": question.type,
        "prompt": prompt_str,
        "text": prompt_str,
        "options": question.options if isinstance(question.options, list) else [],
        "points": question.points,
        "score": question.points,
        "maxScore": question.points,
        "wordLimit": question.word_limit,
        "answerRule": question.answer_rule,
    }
    from .mock_rules import canonical_decision
    if question.type in ('true_false_notgiven', 'yes_no_notgiven') and value['options']:
        value['options'] = ['NOT GIVEN' if canonical_decision(o) == 'NOT_GIVEN' else canonical_decision(o) for o in value['options']]
    if answers:
        value.update({"correctAnswers": question.correct_answers if isinstance(question.correct_answers, list) else None, "acceptedVariants": question.accepted_variants if isinstance(question.accepted_variants, list) else None})
        from .review_evidence import authoring_fields
        value.update(authoring_fields(question))
    return value


def _lifecycle(exam):
    from .mock_lifecycle import lifecycle
    return lifecycle(exam)


def shape_exam(exam, answers: bool, include_sections: bool = True):
    """Catalogue/detail definition shape. `answers` is True only for staff
    authoring/grading contexts."""
    result = {
        "id": exam.id, "type": exam.type, "speakingProfileVersion": exam.speaking_profile_version,
        "profile": ("full_mock" if exam.profile == "full_mock" else "practice"), "rawProfile": exam.profile, "title": exam.title if answers else student_title(exam.title), "description": exam.description, "level": exam.level,
        "practiceLevel": exam.practice_level, "isPublished": exam.is_published, "isDemo": exam.is_demo, "lifecycle": _lifecycle(exam) if answers else None,
        "createdAt": exam.created_at, "updatedAt": exam.updated_at, "contentVersion": exam.content_version,
        "questionCount": 0, "sections": [],
    }
    if answers: result["assessmentPolicy"] = exam.assessment_policy
    from .mock_media import media_url
    from .mock_rules import normalized_map_input_mode
    from .multilevel import speaking_profile, specification_payload, task_guidance
    specification = specification_payload(exam.specification_version) if exam.type == 'multilevel' else None
    profile = speaking_profile(exam.speaking_profile_version)
    if specification:
        result.update(specificationVersion=exam.specification_version, specification=specification)
    if profile:
        result['speakingProfile'] = profile
    if not include_sections: return result
    sections = list(MockSection.objects.filter(exam_id=exam.id).order_by("sort_order"))
    # Two bulk queries instead of one per section and one per group (N+1): the
    # catalogue shapes every exam, so this ran ~100 queries for three exams.
    # Ordering inside a section / group is the same as _groups / _questions.
    groups_by_section: dict = {}
    for group in MockQuestionGroup.objects.filter(section_id__in=[x.id for x in sections]).order_by("sort_order"):
        groups_by_section.setdefault(group.section_id, []).append(group)
    group_ids = [g.id for gs in groups_by_section.values() for g in gs]
    questions_by_group: dict = {}
    for question in MockQuestion.objects.filter(group_id__in=group_ids).order_by("sort_order", "number"):
        questions_by_group.setdefault(question.group_id, []).append(question)
    for section in sections:
        shaped = {
            "id": section.id, "skill": section.skill, "title": section.title, "sortOrder": section.sort_order,
            "durationMinutes": section.duration_minutes,
            "instructions": section.instructions if answers else sanitize_student_task_text(section.instructions),
            "groups": [],
        }
        for group_index, group in enumerate(groups_by_section.get(section.id, [])):
            questions = [shape_question(question, answers) for question in questions_by_group.get(group.id, [])]
            if specification:
                for qi, q in enumerate(questions):
                    guidance = task_guidance(section.skill, group_index, qi, exam.speaking_profile_version, exam.specification_version)
                    if guidance is not None:
                        q['guidance'] = guidance
            result["questionCount"] += len(questions)
            group_instructions = group.instructions if answers else sanitize_student_task_text(group.instructions)
            group_passage = None if not answers and section.skill == 'listening' else (group.passage_text if answers else sanitize_student_task_text(group.passage_text))
            shaped["groups"].append({
                "id": group.id, "sortOrder": group.sort_order, "title": group.title, "instructions": group_instructions,
                "passageText": group_passage, "contentHtml": group.content_html, "contentLayout": group.content_layout,
                "optionsReusable": group.options_reusable,
                "inputMode": normalized_map_input_mode(group, questions),
                "hasAudio": bool(group.audio_key),
                "audioUrl": media_url(group.id, 'audio') if group.audio_key else None,
                "imageUrl": media_url(group.id, 'image') if group.image_key else None,
                "partNumber": group.part_number, "audioDurationSec": group.audio_duration_sec,
                "audioPlayLimit": 2 if specification and section.skill == 'listening' else group.audio_play_limit,
                "questions": questions,
                "items": questions,
                **({"stimulusRef": group.stimulus_ref} if section.skill == "reading" else {}),
                **({"audioScript": group.audio_script, "maxScore": group.max_score, "stimulusRef": group.stimulus_ref} if answers else {}),
            })
        shaped["parts"] = shaped["groups"]
        shaped["questions"] = [q for g in shaped["groups"] for q in g.get("questions", [])]
        shaped["questionCount"] = sum(len(g.get("questions", [])) for g in shaped["groups"])
        result["sections"].append(shaped)
    result["totalQuestions"] = result["questionCount"]
    from .question_numbering import apply_display_numbers
    apply_display_numbers(exam.type, result["sections"])
    return result


def section_minutes(exam, section):
    """Single source of truth for a section's time limit shown to students."""
    from .exam_timing import section_display_minutes
    return section_display_minutes(exam.type, section)


def section_durations(exam, sections):
    return {section['skill']: section_minutes(exam, section) for section in sections}


def total_duration(exam, sections):
    minutes = [m for m in (section_minutes(exam, section) for section in sections) if m is not None]
    return sum(minutes) or None


def start_ready(exam):
    from .mock_authoring import _exam_tree, multilevel_readiness
    return exam.type != 'multilevel' or not multilevel_readiness(_exam_tree(exam))['issues']


def _shape_first_attempt(attempt, exam_type: str | None = None) -> dict:
    """Compact baseline summary for a student's first completed attempt on an exam."""
    etype = exam_type or getattr(getattr(attempt, "exam", None), "type", None)
    grading_system = "sat" if etype == "sat" else ("multilevel" if etype == "multilevel" else "ielts")
    standard = attempt.standard_scores if isinstance(attempt.standard_scores, dict) else None
    sat_scores = standard if etype == "sat" else None
    raw_scores = attempt.raw_scores if isinstance(attempt.raw_scores, dict) else None
    return {
        "attemptId": attempt.id,
        "examType": etype,
        "gradingSystem": grading_system,
        "flowMode": attempt.flow_mode or "full_test",
        "overallBand": attempt.overall_band,
        "overallScore": attempt.overall_score,
        "cefrLevel": attempt.cefr_level,
        "rawScores": raw_scores,
        "satScores": sat_scores,
        "submittedAt": attempt.submitted_at or attempt.finished_at or attempt.started_at,
    }


def _first_completed_attempt_map(user, exam_ids: list[str], exam_types: dict[str, str]) -> dict[str, dict]:
    """Fetch each exam's earliest completed attempt for the current user in a single query."""
    if not user or not getattr(user, "id", None) or not exam_ids:
        return {}
    from apps.legacy_schema.models import MockAttempt
    rows = (
        MockAttempt.objects.filter(
            student_id=user.id,
            exam_id__in=exam_ids,
            status="completed",
        )
        .order_by("submitted_at", "finished_at", "started_at")
    )
    first_by_exam: dict[str, dict] = {}
    for att in rows:
        if att.exam_id in first_by_exam:
            continue
        first_by_exam[att.exam_id] = _shape_first_attempt(att, exam_types.get(att.exam_id))
    return first_by_exam


def list_exams(user, *, program=None, exam_type=None, practice_level=None):
    from .mock_practice import metadata
    staff = is_staff(user)
    exams = list(catalogue_queryset(user, program, exam_type, practice_level))
    exam_types = {exam.id: exam.type for exam in exams}
    first_attempts = {} if staff else _first_completed_attempt_map(user, [e.id for e in exams], exam_types)
    items = []
    for exam in exams:
        data = shape_exam(exam, staff)
        from apps.legacy_schema.models import MockExamImport
        latest = MockExamImport.objects.filter(exam_id=exam.id).order_by('-revision').first()
        data.update({
            "skills": [section["skill"] for section in data["sections"]],
            "durationMinutes": total_duration(exam, data['sections']),
            "sectionDurations": section_durations(exam, data['sections']),
            "price": exam.price,
            "access": access_for(user, exam),
            "canEdit": bool(user and (user.role in {"admin", "super_admin"} or (user.role == "teacher" and exam.created_by_id == user.id))),
            "ready": start_ready(exam),
            "imported": dict(packageId=latest.package_id, revision=latest.revision, importedAt=latest.created_at) if latest else None,
            "firstAttemptResult": first_attempts.get(exam.id),
        })
        data = {k: data[k] for k in ('id', 'type', 'profile', 'rawProfile', 'title', 'description', 'level', 'practiceLevel', 'isDemo', 'isPublished', *(('lifecycle',) if staff else ()), 'ready', 'canEdit', 'skills', 'questionCount', 'durationMinutes', 'sectionDurations', 'price', 'access', 'imported', 'firstAttemptResult')}
        if exam.type in ('multilevel', 'ielts_academic', 'ielts_general', 'sat'):
            data.update(metadata(exam))
        items.append(data)
    return items



def get_exam(user, exam_id: str):
    from .mock_practice import metadata
    exam = MockExam.objects.filter(id=exam_id).first()
    if not exam: raise ContractAPIException("MOCK_EXAM_NOT_FOUND", "Mock imtihon topilmadi", 404)
    staff = is_staff(user)
    if not staff and not exam.is_published and not exam.is_demo: raise ContractAPIException("MOCK_EXAM_NOT_FOUND", "Mock imtihon topilmadi", 404)
    access = access_for(user, exam)
    output = shape_exam(exam, staff)
    durations = section_durations(exam, output['sections'])
    if not staff and access != 'granted':
        duration = total_duration(exam, output['sections'])
        output = {k: output[k] for k in ('id', 'type', 'title', 'description', 'level', 'practiceLevel', 'isPublished', 'isDemo', 'createdAt', 'updatedAt', 'contentVersion', 'questionCount')}
        output.update(sections=[], durationMinutes=duration)
    output["sectionDurations"] = durations
    first_map = {} if staff else _first_completed_attempt_map(user, [exam.id], {exam.id: exam.type})
    output.update({
        "ready": start_ready(exam),
        "price": exam.price,
        "isFreeForApproved": exam.is_free_for_approved,
        "access": access,
        "firstAttemptResult": first_map.get(exam.id),
    })
    if exam.type in ('multilevel', 'ielts_academic', 'ielts_general', 'sat'):
        output.update(metadata(exam))
    try:
        from .exam_import_service import get_listening_timestamps
        ts_cfg = get_listening_timestamps(exam.id)
        if ts_cfg and ts_cfg.get("timestamps"):
            ts_list = ts_cfg["timestamps"]
            output["listeningTimestamps"] = ts_list
            output["audioTimestamps"] = ts_list
            if ts_cfg.get("audioUrl"):
                output["listeningAudioUrl"] = ts_cfg["audioUrl"]
            ts_by_part = {int(t["partNumber"]): t for t in ts_list if t.get("partNumber") is not None}
            ts_by_group = {t["groupId"]: t for t in ts_list if t.get("groupId")}
            for sec in output.get("sections") or []:
                if sec.get("skill") != "listening":
                    continue
                for g_idx, grp in enumerate(sec.get("groups") or []):
                    p_no = grp.get("partNumber") or (g_idx + 1)
                    matched_ts = ts_by_group.get(grp.get("id")) or ts_by_part.get(int(p_no))
                    if matched_ts:
                        grp["startSec"] = matched_ts.get("startSec")
                        grp["endSec"] = matched_ts.get("endSec")
                        grp["audioStartSeconds"] = matched_ts.get("startSec")
                        grp["audioEndSeconds"] = matched_ts.get("endSec")
                    if ts_cfg.get("audioUrl") and not grp.get("audioUrl"):
                        grp["audioUrl"] = ts_cfg["audioUrl"]
                        grp["hasAudio"] = True
    except Exception:
        pass
    return output

