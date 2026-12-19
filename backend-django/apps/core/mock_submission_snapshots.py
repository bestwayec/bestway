"""Immutable assessment handoff only. No provider, worker, or teacher execution."""
import hashlib
import os
from pathlib import Path

from django.utils import timezone
from django.utils.dateparse import parse_datetime

from apps.legacy_schema.models import (
    AssessmentJob,
    MockAnswer,
    MockQuestionGroup,
    Notification,
    ParentStudent,
)
from common.api.exceptions import ContractAPIException

from .assessment_quality import EVIDENCE_POLICY, PROMPT_VERSION
from .mock_authoring import new_id
from .mock_catalog import shape_exam, student_title
from .mock_import_validate import canonical_checksum
from .mock_media import resolve_key
from .mock_practice import is_partial, scope_sections
from .multilevel import CURRENT_SPEC, SPECS, task_guidance


def build_input(exam, attempt, skill, groups, answers, hash_audio):
    program = 'MULTILEVEL' if exam.type == 'multilevel' else 'IELTS_GENERAL' if exam.type == 'ielts_general' else 'IELTS_ACADEMIC'
    parts = []
    for index, group in enumerate(groups):
        responses = []
        for question in group['questions']:
            answer = answers.get(question['id'], {})
            response = dict(questionId=question['id'], prompt=question['prompt'],
                originalResponse=answer.get('response') or '', partNumber=group['partNumber'] if group['partNumber'] is not None else index+1)
            guidance=question.get('guidance') or {}
            if skill=='writing':
                if answer.get('hasImages'):
                    response['hasHandwriting'] = True
                response.update({k:guidance[k] for k in ('wordMin','wordMax') if k in guidance})
            key = answer.get('audioKey')
            if key:
                mime = {'.m4a':'audio/mp4','.mp4':'audio/mp4','.ogg':'audio/ogg','.wav':'audio/wav','.aac':'audio/aac','.webm':'audio/webm'}.get(Path(key).suffix.lower(), 'audio/mpeg')
                response.update(audioKey=key, audioHash=hash_audio(key), mimeType=mime, transcriptionLanguage='en')
            phase = (attempt.media_state or {}).get(question['id'], {})
            if key:
                measured = phase.get('audioDurationMs') if phase.get('durationVerifiedHash') == response['audioHash'] else phase.get('recordingDurationMs')
                if isinstance(measured, int) and measured > 0:
                    response['durationMs'] = measured
            try:
                start, end = parse_datetime(phase.get('prepEndsAt', '')), parse_datetime(phase.get('expiresAt', ''))
                duration = (end-start).total_seconds()*1000 if start and end else 0
                if duration > 0:
                    # The timer window is an allowance, not measured speech.
                    response['responseLimitMs'] = duration
            except (ValueError, TypeError):
                pass
            responses.append(response)
        task = '\n'.join(filter(None, [group['title'], group['instructions']]))
        context = '\n'.join(filter(None, [group['passageText'], group['contentHtml']]))
        images = dict(imageKeys=[group['imageKey']], imageGroupId=group['id']) if group.get('imageKey') else {}
        if program == 'MULTILEVEL':
            spec = (SPECS.get(attempt.specification_version) or SPECS[CURRENT_SPEC])[skill]['parts']
            source_index=group.get('sourcePartIndex',index)
            part = spec[source_index] if source_index < len(spec) else None
            value = dict(id=part[0] if part else 'part:'+group['id'],
                max=part[3] if part else group['questions'][0]['points'] if group['questions'] else 0,
                task=task, context=context, responses=responses, **images)
            if skill == 'speaking':
                # Catalogue guidance was shaped before practice filtering. Its
                # question timing must survive an omitted earlier response.
                guidance = [q['guidance'] if isinstance(q.get('guidance'),dict) else
                    task_guidance(skill,source_index,qi,attempt.speaking_profile_version,attempt.specification_version) or {}
                    for qi,q in enumerate(group['questions'])]
                value.update(prepSeconds=[g.get('prepSeconds',0) for g in guidance], responseSeconds=[g.get('responseSeconds',0) for g in guidance])
            parts.append(value)
        elif skill == 'writing':
            for question, response in zip(group['questions'], responses):
                task2 = question['type'] == 'essay_task2'
                parts.append(dict(id=('task2:' if task2 else 'task1:')+question['id'], max=9,
                    weight=2 if task2 else 1, task='\n'.join(filter(None,[group['title'],group['instructions'],question['prompt']])), context=context, responses=[response], **images))
        else:
            if not parts:
                parts.append(dict(id='speaking',max=9,task='IELTS Speaking Parts 1, 2 and 3, assessed holistically',context='',responses=[]))
            parts[0]['responses'].extend(responses)
            parts[0]['context'] += f"\nPart {group['partNumber'] if group['partNumber'] is not None else index+1}: " + '\n'.join(filter(None,[group['title'],group['instructions'],group['passageText']]))
    rubric_version = (
        'MULTILEVEL_WRITING_RUBRIC_V2'
        if program == 'MULTILEVEL' and skill == 'writing'
        else f"{'MULTILEVEL' if program=='MULTILEVEL' else 'IELTS'}_{skill.upper()}_RUBRIC_V1"
    )
    result=dict(program=program,skill=skill,specificationVersion=attempt.specification_version,
        speakingProfileVersion=attempt.speaking_profile_version, rubricVersion=rubric_version,
        promptVersion=PROMPT_VERSION,evaluationPolicy=EVIDENCE_POLICY,pronunciationEvidence='UNAVAILABLE',parts=parts)
    if is_partial(attempt):result['practiceMode']='PARTIAL'
    return result


def blueprint_failure(value):
    parts = value['parts']
    if not parts or any(not p['responses'] for p in parts):
        return 'ASSESSMENT_INCOMPLETE_BLUEPRINT'
    if value['program'] == 'MULTILEVEL':
        spec = (SPECS.get(value.get('specificationVersion')) or SPECS[CURRENT_SPEC])[value['skill']]['parts']
        if value.get('practiceMode')=='PARTIAL':
            by_id={s[0]:s for s in spec}
            invalid=len({p['id'] for p in parts})!=len(parts) or any(p['id'] not in by_id or p['max']!=by_id[p['id']][3] or not 0<len(p['responses'])<=by_id[p['id']][1] for p in parts)
        else:invalid=len(parts)!=len(spec) or any(p['id']!=s[0] or len(p['responses'])!=s[1] or p['max']!=s[3] for p,s in zip(parts,spec))
        if invalid:
            return 'ASSESSMENT_INCOMPLETE_BLUEPRINT'
    if value['skill'] == 'writing' and any(
        response.get('hasHandwriting') and not response['originalResponse'].strip()
        for part in parts for response in part['responses']
    ):
        return 'ASSESSMENT_HANDWRITING_REVIEW_REQUIRED'
    if value['skill']=='speaking' and any(not r.get('audioKey') or not r.get('audioHash') for p in parts for r in p['responses']):
        has_any_audio = any(bool(r.get('audioKey') and r.get('audioHash') and r.get('audioHash') != 'UNAVAILABLE') for p in parts for r in p['responses'])
        if not has_any_audio:
            return 'ASSESSMENT_AUDIO_MISSING'
    return None


def enqueue(attempt, wanted=None):
    exam = attempt.exam
    answers = {a.question_id:dict(response=a.response,audioKey=a.audio_key,
        hasImages=bool(isinstance(getattr(a, 'rubric_scores', None), dict) and (a.rubric_scores.get('imageKeys') or a.rubric_scores.get('imageUrls'))))
        for a in MockAnswer.objects.filter(attempt_id=attempt.id)}
    image_keys = dict(MockQuestionGroup.objects.filter(section__exam_id=exam.id).values_list('id','image_key'))
    for section in scope_sections(attempt,shape_exam(exam, True)['sections']):
        skill = section['skill']
        if skill not in ('writing','speaking') or wanted and skill not in wanted:
            continue
        for group in section['groups']:
            group['imageKey'] = image_keys[group['id']]
        if not any(((answers.get(q['id']) or {}).get('response') or '').strip() or (answers.get(q['id']) or {}).get('audioKey')
                   or (answers.get(q['id']) or {}).get('hasImages')
                   for group in section['groups'] for q in group['questions']):
            # Nothing was submitted for this skill: no AI/teacher job (it would only wait forever).
            continue
        missing = []
        def hash_audio(key):
            if not key:
                return 'UNAVAILABLE'
            try:
                with resolve_key(key).open('rb') as stream:
                    return hashlib.file_digest(stream, 'sha256').hexdigest()
            except (OSError, ValueError, ContractAPIException):
                missing.append(key)
                return 'UNAVAILABLE'
        value = build_input(exam,attempt,skill,section['groups'],answers,hash_audio)
        if exam.assessment_policy is not None:
            policy = exam.assessment_policy
        elif is_partial(attempt):
            policy = 'MANUAL_ONLY'
        else:
            policy = os.environ.get('ASSESSMENT_POLICY', 'PRACTICE_AUTO_AI')
        # Preserve legacy policies in stored history. Every new AI job is advisory.
        if policy != 'MANUAL_ONLY':
            policy = 'FULL_MOCK_AI_WITH_REVIEW'
        manual_failure='PARTIAL_PRACTICE_MANUAL_REVIEW' if is_partial(attempt) and policy=='MANUAL_ONLY' else ('MANUAL_POLICY' if policy=='MANUAL_ONLY' else None)
        failure = blueprint_failure(value) or manual_failure
        now = timezone.now()
        AssessmentJob.objects.get_or_create(attempt_id=attempt.id,skill=skill,input_hash=canonical_checksum(value),generation=0,
            defaults=dict(id=new_id(),student_id=attempt.student_id,program=value['program'], input_snapshot=value,
                rubric_version=value['rubricVersion'],prompt_version=PROMPT_VERSION,policy_mode=policy,
                status='NEEDS_REVIEW' if failure else 'PENDING', failure_code=failure,
                version=1,attempt_count=0,created_at=now,updated_at=now))


def _assigned_teacher_ids(attempt):
    """Resolve supervising teacher IDs from linked homework assignments or active classroom roster."""
    from apps.legacy_schema.models import StudentProfile
    from .classroom_results import _linked_assignments
    from .classroom_roster import active_enrollments
    from .classrooms import teacher_id

    teachers = {
        teacher_id(assignment.cohort)
        for assignment in _linked_assignments(attempt).select_related("cohort__classroom")
    } - {None}
    if teachers:
        return teachers
    enrolled = {
        enr.group.teacher_id
        for enr in active_enrollments(student_id=attempt.student_id).select_related("group")
        if enr.group and enr.group.teacher_id
    }
    if enrolled:
        return enrolled
    profile = StudentProfile.objects.select_related("group").filter(user_id=attempt.student_id).first()
    if profile and profile.group and profile.group.teacher_id:
        return {profile.group.teacher_id}
    return set()


def notify(attempt):
    """Route named hand-in notifications to authorized recipients."""
    from .mock_attempts import versioned
    def create(user_id, text):
        Notification.objects.create(id=new_id(),user_id=user_id,type='test_result',text=text,read=False,created_at=timezone.now())
    if attempt.status == 'grading':
        from .telegram_outbox import enqueue as telegram_enqueue
        from .teacher_workspace import site_url

        teachers = _assigned_teacher_ids(attempt)
        for recipient in teachers:
            create(recipient, "Yangi mock imtihoni Writing/Speaking baholashini kutmoqda.")
            telegram_enqueue(
                recipient, "teacher", f"exam_grading:{attempt.id}:{recipient}",
                "✍️ Yangi mock imtihoni Writing/Speaking baholashini kutmoqda.",
                [[{"text": "Baholash", "url": site_url("/teacher")}]],
            )
        return
    def number(value):
        return '—' if value is None else format(value,'.15g')
    if attempt.exam.type == 'multilevel':
        from .assessment_quality import manual_result_skills
        grades=manual_result_skills(attempt)
        if grades:
            skills_label=' va '.join(skill.title() for skill in grades)
            title = student_title(attempt.exam.title)
            create(attempt.student_id,f'"{title}" bo\'yicha {skills_label} natijangiz tayyor! Natijani ko\'rish uchun bosing.')
            for parent in set(ParentStudent.objects.filter(student_id=attempt.student_id).values_list('parent_user_id',flat=True)):
                create(parent,f'Farzandingizning "{title}" bo\'yicha {skills_label} natijasi tayyor!')
            return
        else:
            headline = '; '.join(f"{skill}: {number(raw['score'])}/{number(raw['max'])}" for skill,raw in (attempt.raw_scores or {}).items())+' (qisman mashq, umumiy daraja berilmaydi)' if is_partial(attempt) else f"estimated (unofficial): {number(attempt.overall_score)}/75 · {attempt.cefr_level or '—'}" if versioned(attempt) else f"daraja: {attempt.cefr_level or '—'}"
    elif attempt.exam.type == 'sat':
        sat = attempt.standard_scores if isinstance(attempt.standard_scores, dict) else {}
        if sat.get('totalScore') is not None:
            rw = (sat.get('readingWriting') or {}).get('scaledScore')
            mt = (sat.get('math') or {}).get('scaledScore')
            headline = f"SAT Score: {number(sat.get('totalScore'))}/1600 (R&W: {number(rw)}, Math: {number(mt)})"
        else:
            headline = '; '.join(f"{skill}: {number(raw['score'])}/{number(raw['max'])}" for skill, raw in (attempt.raw_scores or {}).items())
    else:
        headline = 'Overall Band: '+number(attempt.overall_band)
    title = student_title(attempt.exam.title)
    create(attempt.student_id,f'Mock imtihon natijangiz tayyor: "{title}" — {headline}.')
    for parent in set(ParentStudent.objects.filter(student_id=attempt.student_id).values_list('parent_user_id',flat=True)):
        create(parent,f'Farzandingizning "{title}" mock natijasi: {headline}.')
