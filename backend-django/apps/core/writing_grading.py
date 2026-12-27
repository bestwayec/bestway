"""One-click AI writing grading/re-grading through the OpenRouter free chain."""
from __future__ import annotations

import copy
import logging
import math
from uuid import uuid4

from django.utils import timezone

from apps.legacy_schema.models import AssessmentEvaluation, AssessmentJob, MockAnswer, MockAttempt
from common.api.exceptions import ContractAPIException

from . import assessment_results as results
from . import openrouter_free, writing_rubric
from .mock_attempts import fail

logger = logging.getLogger(__name__)


def _program(attempt) -> str:
    return "MULTILEVEL" if getattr(attempt.exam, "type", "") == "multilevel" else "IELTS"


def _task_type(program: str, identifier: str, index: int) -> str:
    identifier = str(identifier or "")
    if program == "MULTILEVEL":
        if identifier in writing_rubric.MULTILEVEL_TASK_IDS:
            return identifier
        return ("informal_email", "formal_email", "publication")[index] if index < 3 else identifier
    lower = identifier.lower()
    if "task2" in lower or "essay_task2" in lower:
        return "task2"
    if "task1" in lower or "essay_task1" in lower:
        return "task1"
    return "task2" if index == 1 else "task1"


def _display_to_canonical(program: str, task_type: str) -> dict[str, str]:
    if program == "MULTILEVEL":
        return {key: key for key in writing_rubric.MULTILEVEL_CRITERIA}
    display_keys = openrouter_free.writing_criterion_keys(program="IELTS", task_type=task_type)
    return dict(zip(display_keys, writing_rubric.IELTS_CRITERIA_KEYS))


def _task_view(task: dict, *, multilevel: bool) -> dict:
    identifier = str(task.get("id") or task.get("partId") or "")
    if isinstance(task.get("criteriaDetails"), dict):
        details = copy.deepcopy(task["criteriaDetails"])
    else:
        details = {
            key: {"score": value, "justification": ""}
            for key, value in (task.get("criteria") or {}).items()
            if isinstance(value, (int, float)) and not isinstance(value, bool)
        }
    rows = []
    for key, item in details.items():
        name, code = results.criterion_name(key, identifier, multilevel)
        rows.append({
            "key": key,
            "code": code,
            "criterion": name,
            "score": item.get("score"),
            "maxScore": task.get("maxScore", task.get("max")),
            "justification": item.get("justification", ""),
        })
    score = task.get("taskScore", task.get("band", task.get("score")))
    maximum = task.get("maxScore", task.get("max"))
    raw_sentence_corrections = list(task.get("sentenceCorrections") or task.get("corrections") or [])
    sentence_corrections = []
    for item in raw_sentence_corrections:
        if isinstance(item, dict) and item.get("original") and item.get("corrected"):
            sentence_corrections.append({
                "original": str(item["original"]).strip(),
                "corrected": str(item["corrected"]).strip(),
                "reason": str(item.get("reason") or item.get("explanation") or "").strip(),
                "category": writing_rubric._normalize_correction_category(item.get("category")),
            })
    upgraded_vocab = writing_rubric._parse_upgraded_vocabulary(task)
    return {
        "partId": identifier,
        "part": results.part_label(identifier),
        "title": results.part_label(identifier),
        "taskType": task.get("taskType") or identifier,
        "taskScore": score,
        "band": score,
        "max": maximum,
        "maxScore": maximum,
        "criteria": details,
        "criteriaFeedback": details,
        "criteria_rows": rows,
        "strengths": list(task.get("strengths") or [])[:3],
        "improvements": list(task.get("improvements") or [])[:4],
        "corrections": list(task.get("corrections") or []),
        "sentenceCorrections": sentence_corrections,
        "upgradedVocabulary": upgraded_vocab,
        "wordCount": task.get("wordCount") or task.get("word_count"),
        "minWordCount": task.get("minWordCount"),
        "summary": str(task.get("summary") or "").strip(),
    }


def build_writing_report(tasks: list[dict], *, program: str, partial: bool = False) -> dict:
    multilevel = str(program).upper() == "MULTILEVEL"
    views = [_task_view(task, multilevel=multilevel) for task in tasks]
    strengths = []
    improvements = []
    corrections = []
    sentence_corrections = []
    upgraded_vocabulary = []
    for view in views:
        for item in view["strengths"]:
            if item and item not in strengths:
                strengths.append(item)
        for item in view["improvements"]:
            if item and item not in improvements:
                improvements.append(item)
        for item in view["corrections"]:
            if isinstance(item, dict) and item.get("original") and item.get("corrected"):
                entry = {
                    "original": str(item["original"]).strip(),
                    "corrected": str(item["corrected"]).strip(),
                    "reason": str(item.get("reason") or item.get("explanation") or "").strip(),
                }
                if item.get("category"):
                    entry["category"] = writing_rubric._normalize_correction_category(item.get("category"))
                if entry not in corrections:
                    corrections.append(entry)
        for item in view.get("sentenceCorrections") or []:
            if item not in sentence_corrections:
                sentence_corrections.append(item)
        for item in view.get("upgradedVocabulary") or []:
            if item not in upgraded_vocabulary:
                upgraded_vocabulary.append(item)
    summaries = [view["summary"] for view in views if view["summary"]]
    summary = " ".join(dict.fromkeys(summaries))[:1200]
    if multilevel:
        overall = writing_rubric.multilevel_writing_overall(views, partial=partial)
        overall_band = None
        overall_score = overall.get("score")
        raw_total, raw_max = overall.get("rawTotal"), overall.get("rawMax")
        level, cefr_level = overall.get("level"), overall.get("cefrLevel")
    else:
        first = next((view for view in views if view["taskType"] in ("task1", "essay_task1") or "task1" in view["partId"].lower()), None)
        second = next((view for view in views if view["taskType"] in ("task2", "essay_task2") or "task2" in view["partId"].lower()), None)
        if first is None and second is None and views:
            first = views[0]
        overall_band = writing_rubric.ielts_overall_writing_band(
            first["taskScore"] if first else None,
            second["taskScore"] if second else None,
        )
        overall_score = None
        raw_total = raw_max = level = None
        cefr_level = None
        if overall_band is not None:
            from .mock_scoring import MULTILEVEL_BELOW_B1, cefr_band
            cefr_level = cefr_band(overall_band)
            if cefr_level == MULTILEVEL_BELOW_B1:
                cefr_level = "A2"
    return {
        "program": "MULTILEVEL" if multilevel else "IELTS",
        "overallBand": overall_band,
        "overall_band": overall_band,
        "overallScore": overall_score,
        "overall_score": overall_score,
        "overall": overall_band if not multilevel else overall_score,
        "standardScore": overall_score if multilevel else None,
        "rawTotal": raw_total,
        "rawMax": raw_max,
        "level": level,
        "cefrLevel": cefr_level,
        "cefr_level": cefr_level,
        "tasks": views,
        "strengths": strengths[:3],
        "improvements": improvements[:4],
        "corrections": corrections,
        "sentenceCorrections": sentence_corrections,
        "upgradedVocabulary": upgraded_vocabulary,
        "summary": summary,
    }


def _feedback_skeleton() -> dict:
    feedback = {key: "" for key in results.TEXT}
    feedback.update({key: [] for key in results.LISTS})
    feedback.update({"forCovered": None, "againstCovered": None})
    return feedback


def _quote_from_source(source: str) -> str:
    words = str(source or "").split()
    if not words:
        return ""
    return " ".join(words[:40])[:500]


def _build_validated_result(input_snapshot: dict, program: str, internal_tasks: list[dict]) -> dict:
    multilevel = program == "MULTILEVEL"
    parts_by_id = {part["id"]: part for part in input_snapshot.get("parts") or []}
    result_parts = []
    for task in internal_tasks:
        part_spec = parts_by_id.get(task["id"]) or {}
        responses = part_spec.get("responses") or []
        sources = [str(response.get("originalResponse") or "") for response in responses]
        response_index = next((index for index, source in enumerate(sources) if source.strip()), 0)
        source = sources[response_index] if sources and response_index < len(sources) else ""
        quote = _quote_from_source(source)
        criteria_numeric = {key: value["score"] for key, value in task["criteriaDetails"].items()}
        evidence = {key: value.get("justification", "") for key, value in task["criteriaDetails"].items()}
        feedback = _feedback_skeleton()
        feedback["taskCoverage"] = task.get("summary") or task["criteriaDetails"].get("content", task["criteriaDetails"].get("ta", {})).get("justification", "")
        grammar_key = "grammar" if multilevel else "gra"
        vocabulary_key = "vocabulary" if multilevel else "lr"
        idea_key = "organization" if multilevel else "cc"
        feedback["grammar"] = task["criteriaDetails"].get(grammar_key, {}).get("justification", "")
        feedback["vocabulary"] = task["criteriaDetails"].get(vocabulary_key, {}).get("justification", "")
        feedback["ideaDevelopment"] = task["criteriaDetails"].get(idea_key, {}).get("justification", "")
        feedback["strengths"] = list(task.get("strengths") or [])[:3]
        feedback["issues"] = list(task.get("improvements") or [])[:3]
        task_relevance = str(task.get("topic_relevance") or "on_topic")
        if task_relevance not in ("on_topic", "partially_off_topic", "off_topic"):
            task_relevance = "on_topic"
        part_result = {
            "id": task["id"],
            "rawScore": task["taskScore"],
            "criteria": criteria_numeric,
            "evidence": evidence,
            "feedback": feedback,
            "topic_relevance": task_relevance,
            "off_topic_reason": str(task.get("off_topic_reason") or ""),
        }
        if input_snapshot.get("evaluationPolicy") == "EVIDENCE_V2" or input_snapshot.get("promptVersion"):
            part_result["evidenceQuotes"] = [
                {"criterion": key, "responseIndex": response_index, "quote": quote}
                for key in criteria_numeric
            ] if quote else []
        result_parts.append(part_result)
    corrections = []
    for task in internal_tasks:
        for item in task.get("corrections") or []:
            corrections.append({
                "original": item["original"],
                "corrected": item["corrected"],
                "explanation": item.get("reason", ""),
            })
    strengths = []
    improvements = []
    for task in internal_tasks:
        for item in task.get("strengths") or []:
            if item and item not in strengths:
                strengths.append(item)
        for item in task.get("improvements") or []:
            if item and item not in improvements:
                improvements.append(item)
    vocab_upgrades = []
    for task in internal_tasks:
        for item in task.get("upgradedVocabulary") or task.get("vocabularyUpgrades") or []:
            if isinstance(item, dict) and item.get("original") and (item.get("upgraded") or item.get("alternative")):
                vocab_upgrades.append({
                    "original": str(item["original"]).strip(),
                    "alternative": str(item.get("upgraded") or item.get("alternative")).strip(),
                    "explanation": str(item.get("reason") or item.get("explanation") or "").strip(),
                })
    overall_relevance = "on_topic"
    overall_off_topic_reason = ""
    for part_res in result_parts:
        rel = part_res.get("topic_relevance", "on_topic")
        if rel == "off_topic":
            overall_relevance = "off_topic"
            overall_off_topic_reason = part_res.get("off_topic_reason") or overall_off_topic_reason
            break
        if rel == "partially_off_topic" and overall_relevance == "on_topic":
            overall_relevance = "partially_off_topic"
            overall_off_topic_reason = part_res.get("off_topic_reason") or overall_off_topic_reason
    result = {
        "parts": result_parts,
        "overallStrengths": strengths[:5],
        "priorityImprovements": improvements[:5],
        "recommendedPractice": improvements[:4],
        "grammarCorrections": corrections,
        "vocabularyUpgrades": vocab_upgrades,
        "improvedExamples": [],
        "confidence": 0.85,
        "pronunciationEvidence": input_snapshot.get("pronunciationEvidence", "UNAVAILABLE"),
        "topic_relevance": overall_relevance,
        "off_topic_reason": overall_off_topic_reason,
    }
    return results.validate(result, input_snapshot)


def _input_snapshot_for(attempt, latest_job):
    if latest_job is not None and isinstance(latest_job.input_snapshot, dict) and latest_job.input_snapshot.get("parts"):
        return copy.deepcopy(latest_job.input_snapshot)
    from .mock_catalog import shape_exam
    from .mock_practice import scope_sections
    from .mock_submission_snapshots import build_input

    sections = scope_sections(attempt, shape_exam(attempt.exam, True)["sections"])
    writing = next((section for section in sections if section.get("skill") == "writing"), None)
    if writing is None:
        fail("WRITING_SECTION_NOT_FOUND", "Writing section not found", 404)
    answers = {
        answer.question_id: dict(response=answer.response, audioKey=answer.audio_key)
        for answer in MockAnswer.objects.filter(attempt_id=attempt.id)
    }
    return build_input(attempt.exam, attempt, "writing", writing["groups"], answers, lambda _key: "UNAVAILABLE")


def ai_grade_writing(actor, attempt_id: str, data: dict | None = None) -> dict:
    from . import assessment

    data = data or {}
    if actor.role not in ("teacher", "admin", "super_admin"):
        fail("FORBIDDEN", "Staff access required", 403)
    attempt = MockAttempt.objects.select_for_update().select_related("exam", "student").filter(id=attempt_id).first()
    if attempt is None:
        fail("MOCK_ATTEMPT_NOT_FOUND", "Attempt not found", 404)
    if actor.role == "teacher":
        assessment.authorize_attempt(actor, attempt, grade=True)
    if attempt.status == "in_progress":
        fail("MOCK_ATTEMPT_NOT_SUBMITTED", "Attempt has not been submitted", 409)

    latest_job = (
        AssessmentJob.objects.filter(attempt_id=attempt_id, skill="writing")
        .order_by("-generation", "-created_at")
        .first()
    )
    input_snapshot = _input_snapshot_for(attempt, latest_job)
    program = _program(attempt)
    multilevel = program == "MULTILEVEL"
    partial = bool(
        input_snapshot.get("practiceMode") == "PARTIAL"
        or getattr(attempt, "flow_mode", None) == "partial_practice"
    )
    parts = [part for part in input_snapshot.get("parts") or [] if isinstance(part, dict)]
    if not parts:
        fail("WRITING_SECTION_NOT_FOUND", "Writing tasks not found", 404)

    part_texts = [
        "\n".join(str(response.get("originalResponse") or "") for response in (part.get("responses") or [])).strip()
        for part in parts
    ]
    if not any(part_texts):
        fail("WRITING_EMPTY_RESPONSE", "Writing response is empty", 400)

    internal_tasks = []
    models_used = []
    for index, (part, text) in enumerate(zip(parts, part_texts)):
        responses = part.get("responses") or []
        task_type = _task_type(program, part.get("id"), index)
        maximum = part.get("max") or (writing_rubric.MULTILEVEL_TASK_MAX.get(task_type, 6) if multilevel else 9)
        mapping = _display_to_canonical(program, task_type)
        if not text:
            details = {
                canonical_key: {"score": 0.0, "justification": "No response was submitted for this task."}
                for canonical_key in mapping.values()
            }
            internal_tasks.append({
                "id": part["id"],
                "taskType": task_type,
                "max": maximum,
                "maxScore": maximum,
                "criteria": {key: 0.0 for key in details},
                "criteriaDetails": details,
                "taskScore": 0.0,
                "band": 0.0,
                "score": 0.0,
                "strengths": [],
                "improvements": ["Submit a complete response for this task."],
                "corrections": [],
                "sentenceCorrections": [],
                "upgradedVocabulary": [],
                "wordCount": 0,
                "minWordCount": None,
                "summary": "No response submitted for this task (scored 0.0).",
                "topic_relevance": "on_topic",
                "off_topic_reason": "",
            })
            continue
        prompt = "\n".join(
            filter(None, [part.get("task") or "", part.get("context") or ""] + [response.get("prompt") or "" for response in responses])
        ).strip()
        try:
            graded = openrouter_free.evaluate_writing_task(
                program=program,
                task_type=task_type,
                max_score=maximum,
                text=text,
                prompt=prompt,
            )
        except openrouter_free.OpenRouterUnavailable as error:
            logger.warning("AI writing grading unavailable: %s", error)
            raise ContractAPIException(
                "WRITING_AI_UNAVAILABLE",
                "AI writing grading is temporarily unavailable. Please try again or grade manually.",
                503,
            ) from None
        details = {}
        for display_key, canonical_key in mapping.items():
            item = graded["criteria"][display_key]
            details[canonical_key] = {"score": item["score"], "justification": item.get("justification", "")}
        internal_tasks.append({
            "id": part["id"],
            "taskType": task_type,
            "max": maximum,
            "maxScore": maximum,
            "criteria": {key: value["score"] for key, value in details.items()},
            "criteriaDetails": details,
            "taskScore": graded["task_score"],
            "band": graded["task_score"],
            "score": graded["task_score"],
            "strengths": graded.get("strengths") or [],
            "improvements": graded.get("improvements") or [],
            "corrections": graded.get("corrections") or [],
            "sentenceCorrections": graded.get("sentenceCorrections") or [],
            "upgradedVocabulary": graded.get("upgradedVocabulary") or [],
            "wordCount": graded.get("wordCount"),
            "minWordCount": graded.get("minWordCount"),
            "summary": graded.get("summary") or "",
            "topic_relevance": graded.get("topic_relevance") or "on_topic",
            "off_topic_reason": graded.get("off_topic_reason") or "",
        })
        if graded.get("model") and graded["model"] not in models_used:
            models_used.append(graded["model"])

    report = build_writing_report(internal_tasks, program=program, partial=partial)
    validated_result = _build_validated_result(input_snapshot, program, internal_tasks)
    overall_score = report.get("overallBand") if not multilevel else report.get("overallScore")
    if overall_score is None:
        fail("WRITING_AI_INVALID_RESULT", "AI writing result did not contain a complete band", 502)

    from .assessment_quality import PROMPT_VERSION
    from .mock_import_validate import canonical_checksum

    now = timezone.now()
    generation = (latest_job.generation + 1) if latest_job is not None else 0
    job_id = str(uuid4())
    evaluation_id = str(uuid4())
    input_hash = (
        latest_job.input_hash
        if latest_job is not None and latest_job.input_snapshot == input_snapshot
        else canonical_checksum(input_snapshot)
    )
    policy_mode = getattr(latest_job, "policy_mode", None) if latest_job is not None else None
    if policy_mode not in ("PRACTICE_AUTO_AI", "FULL_MOCK_AI_WITH_REVIEW", "MANUAL_ONLY"):
        policy_mode = "FULL_MOCK_AI_WITH_REVIEW"
    rubric_version = (
        getattr(latest_job, "rubric_version", None)
        if latest_job is not None
        else None
    ) or input_snapshot.get("rubricVersion") or f"{'MULTILEVEL' if multilevel else 'IELTS'}_WRITING_RUBRIC_V1"
    prompt_version = (
        getattr(latest_job, "prompt_version", None)
        if latest_job is not None
        else None
    ) or input_snapshot.get("promptVersion") or PROMPT_VERSION
    student_id = getattr(attempt, "student_id", None) or getattr(getattr(attempt, "student", None), "id", None)
    job = AssessmentJob.objects.create(
        id=job_id,
        attempt_id=attempt.id,
        student_id=student_id,
        program=input_snapshot.get("program") or ("MULTILEVEL" if multilevel else "IELTS_ACADEMIC"),
        skill="writing",
        input_hash=input_hash,
        input_snapshot=input_snapshot,
        generation=generation,
        rubric_version=rubric_version,
        prompt_version=prompt_version,
        policy_mode=policy_mode,
        status="NEEDS_REVIEW",
        version=1,
        attempt_count=1,
        ai_score=overall_score,
        final_score=overall_score,
        final_score_source="AI",
        confidence=validated_result.get("confidence", 0.85),
        final_result=validated_result,
        approved_feedback=None,
        failure_code="TEACHER_CONFIRMATION_REQUIRED",
        started_at=now,
        completed_at=now,
        created_at=now,
        updated_at=now,
    )
    evaluation = AssessmentEvaluation.objects.create(
        id=evaluation_id,
        job_id=job.id,
        role="PRIMARY",
        attempt_number=1,
        input_hash=input_hash,
        status="SUCCEEDED",
        provider="openrouter",
        model=",".join(models_used) or openrouter_free.PRIMARY_MODEL,
        result=validated_result,
        confidence=validated_result.get("confidence", 0.85),
        uncertain=False,
        started_at=now,
        completed_at=now,
    )
    AssessmentJob.objects.filter(id=job.id).update(selected_evaluation_id=evaluation.id)
    return {
        "attemptId": attempt_id,
        "jobId": job_id,
        "evaluationId": evaluation_id,
        "program": program,
        "provider": "openrouter",
        "models": models_used,
        "overallBand": report.get("overallBand"),
        "overallScore": report.get("overallScore"),
        "overall": report.get("overall"),
        "rawTotal": report.get("rawTotal"),
        "rawMax": report.get("rawMax"),
        "level": report.get("level"),
        "cefrLevel": report.get("cefrLevel"),
        "tasks": report.get("tasks") or [],
        "strengths": report.get("strengths") or [],
        "improvements": report.get("improvements") or [],
        "corrections": report.get("corrections") or [],
        "sentenceCorrections": report.get("sentenceCorrections") or [],
        "upgradedVocabulary": report.get("upgradedVocabulary") or [],
        "summary": report.get("summary") or "",
        "writingReport": report,
        "writingTasks": internal_tasks,
        "result": validated_result,
    }
