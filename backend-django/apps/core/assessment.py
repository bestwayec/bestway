"""Durable assessment ledger, authorized projections and serialized review."""
import copy
import math
import os
from random import uniform
from datetime import timedelta
from types import SimpleNamespace
from urllib.parse import quote
from uuid import uuid4

from django.db import connection, transaction
from django.db.models import F, Q
from django.utils import timezone

from apps.legacy_schema.models import (
    AssessmentEvaluation,
    AssessmentJob,
    AuditLog,
    MockAnswer,
    MockAttempt,
    SpeechTranscript,
)

from . import assessment_results as results
from .content_media import storage_path
from .handwriting import handwriting_fields, page_urls
from .mock_attempts import aware, fail
from .classroom_results import assert_attempt_access
from .points import assert_can_view


def setting(name,fallback,low,high):
    try:value=float(os.environ.get(name,'nan'))
    except ValueError:return fallback
    return value if low<=value<=high else fallback
def threshold():return setting('ASSESSMENT_CONFIDENCE_THRESHOLD',.70,.5,1)
def max_attempts():return setting('ASSESSMENT_MAX_ATTEMPTS',3,1,3)
def get(identifier):
    job=AssessmentJob.objects.filter(id=identifier).first()
    if job is None:fail('ASSESSMENT_NOT_FOUND','Assessment not found',404)
    return job
def authorize_attempt(actor, attempt, *, grade=False):
    if actor.role == "teacher":
        assert_attempt_access(actor, attempt, grade=grade)
    else:
        assert_can_view(actor, attempt.student_id)


def authorize(actor,job):
    authorize_attempt(actor, job.attempt)
    if actor.role=='student':assert_program(actor,job.attempt)

def assert_program(actor, attempt):
    # Open track access: student ownership is already enforced by authorize_attempt().
    return None

def for_attempt(actor,identifier):
    attempt=MockAttempt.objects.filter(id=identifier).select_related('exam').first()
    if attempt is None:fail('MOCK_ATTEMPT_NOT_FOUND','Attempt not found',404)
    authorize_attempt(actor, attempt)
    if actor.role=='student':assert_program(actor,attempt)
    answers_map = {a.question_id: a for a in MockAnswer.objects.filter(attempt_id=identifier)}
    rows=list(AssessmentJob.objects.filter(attempt_id=identifier).order_by('-generation','-created_at'))
    staff = actor.role in ('teacher', 'admin', 'super_admin')
    final_actions = ('assessment.accept', 'assessment.override')
    actions = (*final_actions, 'assessment.save_draft', 'assessment.correct_transcript') if staff else final_actions
    history = AuditLog.objects.filter(entity='AssessmentJob', entity_id__in=[j.id for j in rows],
        action__in=actions).order_by('-created_at')
    reviewed_ids = set()
    latest_reviews = {}
    finalized_reviews = {}
    job_skills = {job.id: job.skill for job in rows}
    corrections = {}
    for entry in history:
        saved = entry.new_value or {}
        if entry.action == 'assessment.correct_transcript':
            corrections.setdefault((entry.entity_id, saved.get('transcriptId')), saved)
        else:
            latest_reviews.setdefault(entry.entity_id, entry)
        if entry.action in final_actions:
            reviewed_ids.add(entry.entity_id)
            finalized_reviews.setdefault(job_skills[entry.entity_id], entry)
    seen=set();values=[];latest=[]
    for job in rows:
        if job.skill in seen:continue
        seen.add(job.skill);latest.append(job);input=job.input_snapshot
        evaluations=list(AssessmentEvaluation.objects.filter(job_id=job.id,status='SUCCEEDED').order_by('-completed_at'))
        transcripts=list(SpeechTranscript.objects.filter(job_id=job.id).order_by('-started_at')) if staff and job.skill=='speaking' else []
        evaluation=next((e for e in evaluations if e.id==job.selected_evaluation_id),evaluations[0] if evaluations else None)
        final_visible = job.status == 'SUCCEEDED' or job.final_score_source == 'TEACHER'
        visible_result = staff or final_visible
        if not staff:
            evaluation = None
        value={key:getattr(job,attr) for key,attr in dict(id='id',skill='skill',program='program',status='status',policyMode='policy_mode',version='version',aiScore='ai_score',teacherScore='teacher_score',finalScore='final_score',finalScoreSource='final_score_source',confidence='confidence',rubricVersion='rubric_version',promptVersion='prompt_version',failureCode='failure_code',finalResult='final_result',approvedFeedback='approved_feedback').items()}
        if not visible_result:
            for field in ('aiScore', 'teacherScore', 'finalScore', 'finalScoreSource', 'confidence', 'finalResult', 'approvedFeedback'):
                value[field] = None
        if not staff:
            value['aiScore'] = value['confidence'] = value['failureCode'] = None
        latest_review = latest_reviews.get(job.id)
        if staff and latest_review and latest_review.action == 'assessment.save_draft':
            saved = latest_review.new_value
            value['teacherDraft'] = dict(parts=saved['parts'], reason=saved['reason'], comment=saved.get('comment', ''))
        final_review = finalized_reviews.get(job.skill)
        if final_visible and final_review:
            value['teacherComment'] = (final_review.new_value or {}).get('comment')
            value['teacherReviewedAt'] = final_review.created_at
        value.update(teacherReviewed=final_visible and (job.final_score_source=='TEACHER' or job.id in reviewed_ids),
            evaluation=dict(result=evaluation.result,provider=evaluation.provider,model=evaluation.model) if evaluation and evaluation.result else None,
            parts=[{k:p[k] for k in ('id','max','task','context','imageGroupId') if k in p} for p in input['parts']],submissions=[])
        if isinstance(value.get('approvedFeedback'), dict) and value['approvedFeedback'].get('writingReport'):
            value['writingReport'] = value['approvedFeedback']['writingReport']
        elif isinstance(value.get('finalResult'), dict) and value['finalResult'].get('writingReport'):
            value['writingReport'] = value['finalResult']['writingReport']
        if input.get('practiceMode')=='PARTIAL':value.update(practiceMode='PARTIAL',rawMax=sum(p['max'] for p in input['parts']))
        active_res = value['approvedFeedback'] or value['finalResult'] or (evaluation.result if evaluation else None)
        if active_res:
            value['diagnosticFeedback'] = results.format_diagnostic_feedback(active_res, input)
            if isinstance(value['diagnosticFeedback'], dict) and value['diagnosticFeedback'].get('writingReport'):
                value['writingReport'] = value['diagnosticFeedback']['writingReport']
            if value.get('speakingReport') and isinstance(value['diagnosticFeedback'], dict):
                value['diagnosticFeedback']['speakingReport'] = value['speakingReport']
                value['diagnosticFeedback']['speaking_report'] = value['speakingReport']
            tr = active_res.get('topic_relevance') or active_res.get('topicRelevance') or 'on_topic'
            otr = str(active_res.get('off_topic_reason') or active_res.get('offTopicReason') or '').strip()
            is_ot = bool(active_res.get('off_topic') or active_res.get('offTopic') or tr in ('off_topic', 'memorized_or_irrelevant'))
            value['topicRelevance'] = tr
            value['offTopic'] = is_ot
            value['offTopicReason'] = otr
        else:
            value['topicRelevance'] = None
            value['offTopic'] = False
            value['offTopicReason'] = ''
        for part in input['parts']:
            for r in part['responses']:
                ledger=next((t for t in transcripts if r.get('audioHash')
                    and t.question_id==r['questionId'] and t.audio_hash==r['audioHash']),None)
                transcript = ledger if ledger and ledger.status == 'SUCCEEDED' and isinstance(ledger.text, str) and ledger.text.strip() else None
                ans = answers_map.get(r['questionId'])
                img_keys = []
                ocr_text = r.get('originalResponse') or ''
                if ans and isinstance(ans.rubric_scores, dict):
                    img_keys = list(ans.rubric_scores.get('imageKeys') or [])
                    if ans.rubric_scores.get('ocrText'):
                        ocr_text = ans.rubric_scores['ocrText']
                elif isinstance(r.get('rubricScores'), dict):
                    img_keys = list(r['rubricScores'].get('imageKeys') or [])
                img_urls = page_urls(identifier, r["questionId"], img_keys)
                audio_link = None
                if r.get('audioKey'):
                    qid_quoted = quote(r['questionId'], safe="~()*!.'-")
                    audio_link = f"/api/v1/assessment/jobs/{job.id}/audio/{qid_quoted}"

                t_text = transcript.text if transcript else None

                # Older transcript records can contain heuristic diagnostics with
                # no acoustic provenance. Do not present them as measured speech.
                speech_diag = None

                t_dict = dict(
                    text=t_text,
                    correctedText=corrections.get((job.id, transcript.id), {}).get('text'),
                    provider=transcript.provider, model=transcript.model, durationMs=transcript.duration_ms,
                    language=r.get('transcriptionLanguage', 'en'),
                    confidence=transcript.confidence,
                    segments=transcript.segments if (transcript and transcript.segments) else [],
                    pronunciationEvidence='AVAILABLE' if (speech_diag and speech_diag.get('mispronounced_words')) else 'UNAVAILABLE',
                    speechDiagnostics=speech_diag
                ) if t_text else None

                value['submissions'].append(dict(
                    questionId=r['questionId'],partId=part['id'],partNumber=r['partNumber'],prompt=r['prompt'],context=part['context'],
                    originalResponse=r['originalResponse'],wordCount=results.count_words(r['originalResponse']),
                    imageKeys=img_keys,imageUrls=img_urls,ocrText=ocr_text,
                    audioUrl=audio_link,
                    audioDurationMs=(transcript.duration_ms if transcript else r.get('durationMs')) if staff else None,
                    teacherScore=ans.score if (visible_result and ans and ans.graded_by_id) else None,
                    teacherFeedback=ans.feedback if visible_result and ans else None,
                    transcriptStatus=ledger.status if ledger else None,
                    transcript=t_dict,
                    speechDiagnostics=speech_diag))
        value['speechDiagnostics'] = {submission['questionId']: submission['speechDiagnostics']
            for submission in value['submissions'] if submission['speechDiagnostics']}
        if job.skill == 'speaking' and visible_result:
            stored_speaking_report = None
            for source in (value.get('approvedFeedback'), value.get('finalResult')):
                if isinstance(source, dict) and isinstance(source.get('speakingReport'), dict):
                    stored_speaking_report = source['speakingReport']
                    break
            if stored_speaking_report is None:
                active_speaking_result = (
                    value.get('approvedFeedback')
                    or value.get('finalResult')
                    or ((value.get('evaluation') or {}).get('result') if isinstance(value.get('evaluation'), dict) else None)
                )
                if isinstance(active_speaking_result, dict):
                    speaking_transcripts = []
                    for submission in value['submissions']:
                        transcript = submission.get('transcript') if isinstance(submission.get('transcript'), dict) else None
                        text = transcript.get('text') if transcript else None
                        speaking_transcripts.append({
                            'partId': submission.get('partId'),
                            'part': _speaking_part_display(input.get('program'), submission.get('partId'), submission.get('partNumber')),
                            'questionId': submission.get('questionId'),
                            'prompt': submission.get('prompt') or '',
                            'partNumber': submission.get('partNumber'),
                            'transcript': text or '',
                            'text': text or '',
                            'durationMs': submission.get('audioDurationMs'),
                            'wordCount': len((text or '').split()),
                            'wpm': None,
                            'provider': transcript.get('provider') if transcript else None,
                            'model': transcript.get('model') if transcript else None,
                        })
                    try:
                        from . import speaking_grading

                        stored_speaking_report = speaking_grading.build_speaking_report_from_result(
                            active_speaking_result,
                            input,
                            transcripts=speaking_transcripts,
                        )
                    except Exception:
                        stored_speaking_report = None
            if stored_speaking_report:
                value['speakingReport'] = stored_speaking_report
        values.append(value)
    CRIT_MAP = {
        'ta': 'task_achievement',
        'cc': 'coherence_cohesion',
        'lr': 'lexical_resource',
        'gra': 'grammatical_range',
        'taskCoverage': 'task_achievement',
        'grammar': 'grammatical_range',
        'vocabulary': 'lexical_resource',
        'cohesion': 'coherence_cohesion',
        'ideaDevelopment': 'idea_development',
        'fluency': 'fluency_coherence',
        'lexical': 'lexical_resource',
        'pronunciation': 'pronunciation'
    }
    top_status = 'completed' if attempt.status == 'completed' else 'pending'
    if any(j.status in ('PENDING', 'PROCESSING', 'RETRY') and j.final_score_source != 'TEACHER' for j in latest):
        top_status = 'grading'
    elif any(j.status == 'NEEDS_REVIEW' and j.final_score_source != 'TEACHER' for j in latest):
        top_status = 'needs_review'
    elif any(j.status == 'FAILED' and j.final_score_source != 'TEACHER' for j in latest):
        top_status = 'failed'
    elif attempt.status == 'completed' and latest and all(j.status == 'SUCCEEDED' for j in latest):
        top_status = 'completed'

    overall_band = None
    if attempt.status == 'completed' and attempt.overall_band is not None and all(j.status == 'SUCCEEDED' or j.final_score_source == 'TEACHER' for j in latest):
        try: overall_band = float(attempt.overall_band)
        except (ValueError, TypeError): pass

    conf = None
    for result in values:
        if result['confidence'] is not None:
            try:
                conf = float(result['confidence'])
                break
            except (ValueError, TypeError): pass

    teacher_confirmed = attempt.status == 'completed' and bool(latest) and all(j.final_score_source=='TEACHER' or (j.status=='SUCCEEDED' and j.id in reviewed_ids) for j in latest)

    criteria_scores = {}
    criteria_by_part = {}
    strengths = []
    weaknesses = []
    mistakes_and_fixes = []
    vocabulary_upgrades = []
    improved_rewrites = []
    next_actions = []

    for val in values:
        active_res = val.get('approvedFeedback') or val.get('finalResult') or (val.get('evaluation') or {}).get('result')
        if not active_res:
            continue
        criteria_by_part[val['skill']] = results.criteria_by_part(active_res, dict(program=val.get('program')))
        for p in active_res.get('parts', []):
            crit = p.get('criteria') or {}
            evid = p.get('evidence') or {}
            for k, score in crit.items():
                mapped_k = CRIT_MAP.get(k, k)
                if score is not None and mapped_k not in criteria_scores:
                    criteria_scores[mapped_k] = {
                        'score': score,
                        'comment': evid.get(k, '')
                    }
            for s in (p.get('feedback') or {}).get('strengths', []):
                if s and s not in strengths: strengths.append(s)
            for iss in (p.get('feedback') or {}).get('issues', []):
                if iss and iss not in weaknesses: weaknesses.append(iss)

        for s in active_res.get('overallStrengths') or []:
            if s and s not in strengths: strengths.append(s)
        for w in active_res.get('priorityImprovements') or []:
            if w and w not in weaknesses: weaknesses.append(w)

        for g in active_res.get('grammarCorrections') or []:
            mistakes_and_fixes.append({
                'mistake': g.get('original', ''),
                'fix': g.get('corrected', ''),
                'original': g.get('original', ''),
                'corrected': g.get('corrected', ''),
                'explanation': g.get('explanation', '')
            })

        for v in active_res.get('vocabularyUpgrades') or []:
            vocabulary_upgrades.append({
                'original': v.get('original', ''),
                'alternative': v.get('alternative', ''),
                'explanation': v.get('explanation', '')
            })

        for imp in active_res.get('improvedExamples') or []:
            if imp.get('text'):
                improved_rewrites.append(imp['text'])

        for rec in active_res.get('recommendedPractice') or []:
            if rec and rec not in next_actions:
                next_actions.append(rec)

    band_8_rewrite = "\n\n".join(improved_rewrites) if improved_rewrites else ""
    next_action = next_actions[0] if next_actions else ("Review detailed feedback and focus on weaker areas." if top_status == 'completed' else "Exam assessment is underway.")

    teacher_comment = None
    for result in values:
        if result.get('teacherComment'):
            teacher_comment = result['teacherComment']
            break
        fb = result["approvedFeedback"] or {}
        if isinstance(fb, dict) and (fb.get('teacherComment') or fb.get('teacher_comment')):
            teacher_comment = fb.get('teacherComment') or fb.get('teacher_comment')
            break
    if not teacher_comment and (staff or attempt.status == "completed") and isinstance(attempt.media_state, dict):
        teacher_comment = attempt.media_state.get('teacher_comment')

    is_reviewed = teacher_confirmed or bool(not latest and attempt.media_state and isinstance(attempt.media_state, dict) and attempt.media_state.get('is_teacher_reviewed'))
    provisional = not is_reviewed
    reviewed_by = (attempt.media_state.get('teacher_reviewed_by') if (attempt.media_state and isinstance(attempt.media_state, dict)) else None)

    from .assessment_quality import OFF_TOPIC_SEVERE, worst_topic_relevance
    visible_relevances = [v.get('topicRelevance') for v in values if v.get('topicRelevance')]
    top_relevance = worst_topic_relevance(*visible_relevances) if visible_relevances else None
    top_off_topic = bool(any(v.get('offTopic') for v in values) or (top_relevance in OFF_TOPIC_SEVERE))
    top_off_topic_reasons = [v.get('offTopicReason', '').strip() for v in values if v.get('offTopicReason', '').strip()]
    top_off_topic_reason = ' '.join(dict.fromkeys(top_off_topic_reasons))

    return dict(
        attemptId=identifier,
        status=top_status,
        overall_band=overall_band,
        confidence=conf,
        provisional=provisional,
        teacher_confirmed=is_reviewed,
        is_teacher_reviewed=is_reviewed,
        isTeacherReviewed=is_reviewed,
        teacher_comment=teacher_comment,
        teacherComment=teacher_comment,
        teacher_reviewed_by=reviewed_by,
        topicRelevance=top_relevance,
        topic_relevance=top_relevance,
        offTopic=top_off_topic,
        off_topic=top_off_topic,
        offTopicReason=top_off_topic_reason,
        off_topic_reason=top_off_topic_reason,
        criteria_scores=criteria_scores,
        criteria_by_part=criteria_by_part,
        provisional_skills=results.provisional_skills(latest, reviewed_ids),
        strengths=strengths,
        weaknesses=weaknesses,
        mistakes_and_fixes=mistakes_and_fixes,
        vocabulary_upgrades=vocabulary_upgrades,
        next_action=next_action,
        band_8_rewrite=band_8_rewrite,
        assessments=values
    )

def audio(actor,identifier,question_id):
    job=get(identifier);authorize(actor,job)
    r=next((r for p in job.input_snapshot['parts'] for r in p['responses'] if r['questionId']==question_id),None)
    if not r or not r.get('audioKey') or not storage_path(r['audioKey']).is_file():fail('FILE_NOT_FOUND','Audio not found',404)
    return r['audioKey']

def update(job,**values):
    values['updated_at']=timezone.now();AssessmentJob.objects.filter(id=job.id).update(**values);job.refresh_from_db();return job

def project(job,result,actor_id,comment=''):
    score=results.score(job.input_snapshot,result)
    existing = {
        answer.question_id: answer.rubric_scores
        for answer in MockAnswer.objects.filter(attempt_id=job.attempt_id)
    }
    for part in job.input_snapshot['parts']:
        rated=next(p for p in result['parts'] if p['id']==part['id']);value=next(p['score'] for p in score['parts'] if p['id']==part['id'])
        if value is None:results.fail('Incomplete rubric cannot be finalized')
        for r in part['responses']:
            values=dict(score=value,is_graded=True,graded_by_id=actor_id,rubric_scores=dict(handwriting_fields(existing.get(r['questionId'])), **rated['criteria']),updated_at=timezone.now())
            if comment:
                values['feedback'] = comment
            MockAnswer.objects.update_or_create(attempt_id=job.attempt_id,question_id=r['questionId'],defaults=values,
                create_defaults=dict(values,id=str(uuid4()),response=r['originalResponse'],audio_key=r.get('audioKey')))

def feedback_only(next,previous):
    def facts(value):return dict(confidence=value['confidence'],pronunciationEvidence=value['pronunciationEvidence'],parts=sorted([{k:p[k] for k in ('id','rawScore','criteria','evidence')}|({'evidenceQuotes':p['evidenceQuotes']} if 'evidenceQuotes' in p else {}) for p in value['parts']],key=lambda p:p['id']))
    from .mock_import_validate import canonical_checksum
    return canonical_checksum(facts(next))==canonical_checksum(facts(previous))

def validate_draft_parts(snapshot, parts):
    limits = {part['id']: part['max'] for part in snapshot['parts']}
    if len({part['id'] for part in parts}) != len(parts):
        results.fail('Provide each draft part once')
    for part in parts:
        if part['id'] not in limits:
            results.fail('Unknown rubric part')
        try:
            if snapshot['program'] == 'MULTILEVEL':
                if snapshot.get('skill') == 'writing' and 'criteria' in part:
                    # Multilevel Writing v2: four criteria per task, optionally with an explicit task score.
                    allowed = set(results.writing_rubric.MULTILEVEL_CRITERIA)
                    criteria = part.get('criteria') or {}
                    if not isinstance(criteria, dict) or not set(criteria) <= allowed:
                        results.invalid()
                    for value in criteria.values():
                        results.number(value, limits[part['id']], half=True)
                    if 'rawScore' in part:
                        results.number(part['rawScore'], limits[part['id']], half=True)
                elif snapshot.get('skill') == 'speaking' and 'criteria' in part:
                    from . import speaking_rubric

                    allowed = set(speaking_rubric.MULTILEVEL_SPEAKING_CRITERIA)
                    criteria = part.get('criteria') or {}
                    if not isinstance(criteria, dict) or not set(criteria) <= allowed:
                        results.invalid()
                    for value in criteria.values():
                        results.number(value, limits[part['id']], half=True)
                    if 'rawScore' in part:
                        results.number(part['rawScore'], limits[part['id']], half=True)
                else:
                    if 'criteria' in part:
                        results.invalid()
                    if 'rawScore' in part:
                        results.number(part['rawScore'], limits[part['id']], half=True)
            else:
                criteria = part.get('criteria') or {}
                if not set(criteria) <= set(results.keys(snapshot)):
                    results.invalid()
                if 'rawScore' in part:
                    if snapshot.get('skill') not in ('writing', 'speaking'):
                        results.invalid()
                    results.number(part['rawScore'], 9, half=True)
                for value in criteria.values():
                    results.number(value, 9, half=True)
        except results.ProviderError:
            results.fail('Draft scores must use the configured criteria and score limits')
    return parts


def review(actor,identifier,data):
    if actor.role not in ('teacher','admin','super_admin'):fail('FORBIDDEN','Staff access required',403)
    if not data['reason'].strip():fail('ASSESSMENT_REASON_REQUIRED','Review reason is required')
    before=get(identifier);authorize(actor,before)
    with transaction.atomic():
        attempt=MockAttempt.objects.select_for_update().get(id=before.attempt_id)
        job=AssessmentJob.objects.select_for_update().get(id=identifier)
        authorize_attempt(actor, attempt, grade=True)
        if job.version!=data['expectedVersion']:fail('ASSESSMENT_STALE_VERSION','Assessment changed; refresh before reviewing',409)
        if attempt.status=='in_progress':fail('MOCK_ATTEMPT_NOT_SUBMITTED','Attempt has been reopened',409)
        latest=AssessmentJob.objects.filter(attempt_id=job.attempt_id,skill=job.skill).order_by('-generation','-created_at').first()
        if latest.id!=job.id:fail('ASSESSMENT_STALE_VERSION','A newer assessment exists',409)
        evaluations=list(AssessmentEvaluation.objects.filter(job_id=job.id,status='SUCCEEDED').order_by('-completed_at'))
        evaluated=next((e for e in evaluations if e.id==job.selected_evaluation_id),evaluations[0] if evaluations else None)
        input=job.input_snapshot
        from .assessment_quality import enabled, evidence_input
        if enabled(input) and input['skill']=='speaking':input=evidence_input(input,list(SpeechTranscript.objects.filter(job_id=job.id,status='SUCCEEDED').order_by('-completed_at')))
        base=job.final_result if job.final_result is not None else evaluated.result if evaluated else None;action=data['action']
        old=dict(finalScore=job.final_score,teacherScore=job.teacher_score,source=job.final_score_source,version=job.version,status=job.status)
        audit_details = {'comment': data.get('comment', '').strip()}
        if action=='SAVE_DRAFT':
            audit_details['parts'] = validate_draft_parts(input, data.get('parts') or [])
            updated = update(job, version=F('version')+1)
        elif action=='CORRECT_TRANSCRIPT':
            response = next((r for p in input['parts'] for r in p['responses'] if r['questionId']==data['questionId']), None)
            transcript = SpeechTranscript.objects.filter(job_id=job.id, question_id=data['questionId'],
                audio_hash=response['audioHash'], status='SUCCEEDED').order_by('-completed_at').first() if job.skill=='speaking' and response and response.get('audioHash') else None
            if not transcript or not transcript.text:
                fail('ASSESSMENT_NO_TRANSCRIPT', 'A saved transcript is required', 409)
            audit_details.update(transcriptId=transcript.id, questionId=data['questionId'], text=data['transcript'])
            updated = update(job, version=F('version')+1)
        elif action=='REGRADE':
            if job.policy_mode=='MANUAL_ONLY':fail('ASSESSMENT_MANUAL_POLICY','Enable an AI policy before requesting a regrade')
            if AssessmentJob.objects.filter(attempt_id=job.attempt_id,skill=job.skill,status__in=('PENDING','PROCESSING','RETRY')).exists():fail('ASSESSMENT_ALREADY_RUNNING','An assessment is already queued',409)
            now=timezone.now()
            updated=AssessmentJob.objects.create(id=str(uuid4()),attempt_id=job.attempt_id,student_id=job.student_id,program=job.program,skill=job.skill,input_hash=job.input_hash,input_snapshot=job.input_snapshot,
                generation=job.generation+1,rubric_version=job.rubric_version,prompt_version=job.prompt_version,policy_mode=job.policy_mode,status='PENDING',version=1,attempt_count=0,
                teacher_score=job.teacher_score,final_score=job.final_score,final_score_source=job.final_score_source,
                final_result=job.final_result,approved_feedback=job.approved_feedback,created_at=now,updated_at=now)
            update(job,version=F('version')+1)
        elif action=='NEEDS_REVIEW':
            updated=update(job,status='SUCCEEDED' if job.final_score_source=='TEACHER' else 'NEEDS_REVIEW',
                failure_code='TEACHER_REVIEW_REQUESTED',lease_token=None,lease_expires_at=None,version=F('version')+1)
        elif action=='EDIT_FEEDBACK':
            if not base or not data.get('feedback'):fail('ASSESSMENT_NO_RESULT','Feedback is not available')
            # A manual holistic grade has no invented AI criterion evidence.
            # Feedback edits still validate every text/list and preserve all
            # scoring facts, but need not satisfy an AI provider result schema.
            try:approved=results.feedback_edit(data['feedback'],base)
            except results.ProviderError:fail('ASSESSMENT_INVALID_FEEDBACK','Feedback must use the saved parts and valid text fields')
            if not feedback_only(approved,base):fail('ASSESSMENT_FEEDBACK_SCORE_CHANGE','Use score override to change rubric evidence or scores')
            updated=update(job,approved_feedback=approved,version=F('version')+1)
        else:
            if action=='ACCEPT':
                if not base or job.ai_score is None or job.status not in ('SUCCEEDED','NEEDS_REVIEW') or not evaluated or not evaluated.result:fail('ASSESSMENT_NO_COMPLETE_AI_RESULT','A complete AI result is required')
                if evaluated.role=='ADJUDICATOR':
                    primary=next((e for e in evaluations if e.role=='PRIMARY'),None)
                    if not primary or not primary.result:fail('ASSESSMENT_NO_COMPLETE_AI_RESULT','Both independent results are required')
                    result=results.combine(primary.result,evaluated.result,input)
                else:result=results.validate(evaluated.result,input)
                audit_details['evaluationId'] = evaluated.id
            else:
                parts = validate_draft_parts(input, data.get('parts') or [])
                base_result = job.final_result or (evaluated.result if evaluated else None) or results.empty(input)
                result=results.teacher_result(input,base_result,parts)
                if data.get('feedback') is not None:
                    feedback_payload = copy.deepcopy(data['feedback'])
                    if isinstance(feedback_payload, dict) and isinstance(feedback_payload.get('parts'), list):
                        result_parts = {p['id']: p for p in result['parts']}
                        synced_parts = []
                        for feedback_part in feedback_payload['parts']:
                            if not isinstance(feedback_part, dict):
                                continue
                            feedback_part = dict(feedback_part)
                            scored = result_parts.get(feedback_part.get('id'))
                            if scored is not None:
                                feedback_part['rawScore'] = scored['rawScore']
                                feedback_part['criteria'] = scored['criteria']
                                feedback_part.setdefault('evidence', scored['evidence'])
                                feedback_part.setdefault('feedback', scored['feedback'])
                                if 'evidenceQuotes' in scored:
                                    feedback_part.setdefault('evidenceQuotes', scored['evidenceQuotes'])
                                else:
                                    feedback_part.pop('evidenceQuotes', None)
                            synced_parts.append(feedback_part)
                        feedback_payload['parts'] = synced_parts
                    try:
                        result=results.feedback_edit(feedback_payload,result)
                    except results.ProviderError:
                        fail('ASSESSMENT_INVALID_FEEDBACK','Feedback must use the saved parts and valid text fields')
                audit_details['parts'] = parts
            score=results.score(input,result)['score']
            if score is None:results.fail('Complete rubric scores are required')
            project(job,result,actor.id,audit_details['comment'])
            values=dict(status='SUCCEEDED',failure_code=None,teacher_score=score,final_score=score,final_score_source='TEACHER',
                final_result=result,approved_feedback=result,lease_token=None,lease_expires_at=None,completed_at=timezone.now(),version=F('version')+1)
            updated=update(job,**values)
            from .homework_scoring import propagate_attempt_finalization
            from .mock_grading import recompute
            recompute(job.attempt_id, notify_if_completed=True)
            refreshed_attempt = MockAttempt.objects.select_related('exam').filter(id=job.attempt_id).first()
            if refreshed_attempt is not None:
                propagate_attempt_finalization(refreshed_attempt, actor=actor)
        # Unlike best-effort administration audit, review audit belongs to the
        # caller-owned transaction and must roll back the entire review on error.
        AuditLog.objects.create(id=str(uuid4()),user_id=actor.id,action='assessment.'+action.lower(),entity='AssessmentJob',entity_id=job.id,old_value=old,
            new_value=dict(finalScore=updated.final_score,teacherScore=updated.teacher_score,source=updated.final_score_source,
                version=updated.version,reason=data['reason'],newJobId=updated.id,**audit_details),created_at=timezone.now())
        return dict(saved=True,jobId=updated.id,version=updated.version,status=updated.status)

@transaction.atomic
def claim():
    now=timezone.now()
    for job in AssessmentJob.objects.filter(status='PROCESSING',lease_expires_at__lt=now)[:20]:
        uncertain=AssessmentEvaluation.objects.filter(job_id=job.id).filter(Q(status='STARTED')|Q(uncertain=True)).exists() or SpeechTranscript.objects.filter(job_id=job.id).filter(Q(status='STARTED')|Q(uncertain=True)).exists()
        exhausted=job.attempt_count>=max_attempts();retry=not uncertain and not exhausted
        values=dict(status='RETRY' if retry else 'NEEDS_REVIEW',failure_code='PROVIDER_OUTCOME_UNCERTAIN' if uncertain else 'ASSESSMENT_ATTEMPTS_EXHAUSTED' if exhausted else 'WORKER_RESTARTED',lease_token=None,lease_expires_at=None,retry_at=now if retry else None,version=F('version')+1,updated_at=now)
        if not retry:values['completed_at']=now
        AssessmentJob.objects.filter(id=job.id,status='PROCESSING',lease_expires_at__lt=now).update(**values)
    # Prisma's raw Date parameter is timestamptz, compared to legacy timestamp
    # columns using its session timezone. Django pins its connection to UTC;
    # preserve the reference connection default rather than silently repairing
    # local-time retry eligibility. An explicit override supports role settings.
    with connection.cursor() as cursor:
        zone=os.environ.get('REFERENCE_DB_TIMEZONE')
        if zone is None:
            cursor.execute("SELECT reset_val FROM pg_settings WHERE name='TimeZone'")
            zone=cursor.fetchone()[0]
        cursor.execute('''SELECT id FROM "AssessmentJob" WHERE status IN ('PENDING','RETRY')
            AND ("retryAt" IS NULL OR "retryAt" <= (%s::timestamptz AT TIME ZONE %s))
            ORDER BY "createdAt" ASC FOR UPDATE SKIP LOCKED LIMIT 1''',[now,zone])
        row=cursor.fetchone()
    job=AssessmentJob.objects.get(id=row[0]) if row else None
    return update(job,status='PROCESSING',lease_token=str(uuid4()),lease_expires_at=now+timedelta(minutes=10),started_at=now,attempt_count=F('attempt_count')+1,version=F('version')+1) if job else None

def require_lease(job, *, lock=False):
    queryset = AssessmentJob.objects.select_for_update() if lock else AssessmentJob.objects
    current = queryset.filter(id=job.id).first()
    if not current or current.status!='PROCESSING' or current.lease_token!=job.lease_token or not current.lease_expires_at or aware(current.lease_expires_at)<timezone.now():fail('ASSESSMENT_STALE_LEASE','Worker lease is no longer active',409)
    return current

def speech_confidence_verified(job):
    """Auto-grading requires confidence measured for each submitted recording."""
    snapshot = job.input_snapshot
    from .assessment_quality import enabled
    if job.skill != 'speaking' or not enabled(snapshot):
        return True
    transcripts = list(SpeechTranscript.objects.filter(job_id=job.id, status='SUCCEEDED').order_by('-completed_at'))
    responses = [r for part in snapshot['parts'] for r in part['responses']]
    if not responses:
        return False
    for response in responses:
        audio_hash = response.get('audioHash')
        transcript = next((t for t in transcripts if audio_hash and t.question_id == response['questionId']
            and t.audio_hash == audio_hash and isinstance(t.text, str) and t.text.strip()), None)
        if not transcript or type(transcript.confidence) not in (int, float) or not math.isfinite(transcript.confidence) or not threshold() <= transcript.confidence <= 1:
            return False
    return True

def _notify_teachers_flagged_review(job, result):
    """Alert assigned teacher(s) when AI flags an off-topic or needs-review submission."""
    try:
        from html import escape as html_escape
        from apps.legacy_schema.models import Notification
        from .mock_submission_snapshots import _assigned_teacher_ids
        from .teacher_workspace import site_url
        from .telegram_outbox import enqueue as telegram_enqueue

        attempt = MockAttempt.objects.select_related('exam', 'student__user').filter(id=job.attempt_id).first()
        if attempt is None:
            return
        teachers = _assigned_teacher_ids(attempt)
        if not teachers:
            return
        student_name = (attempt.student.user.name if attempt.student and attempt.student.user else '') or 'Student'
        skill_label = (job.skill or '').capitalize()
        reason = str(result.get('off_topic_reason') or '').strip()
        is_off_topic = bool(result.get('off_topic'))
        if is_off_topic:
            in_app = f"Diqqat: {student_name} ({skill_label}) javobi mavzudan chetda (Off-topic) deb belgilandi. Tekshiring."
            tg_text = (
                f"⚠️ <b>Off-topic ogohlantirish</b>\n"
                f"O'quvchi: <b>{html_escape(student_name)}</b> · {html_escape(skill_label)}\n"
                + (f"Sabab: {html_escape(reason[:300])}\n" if reason else "")
                + "Iltimos, ustoz tekshiruvini amalga oshiring."
            )
            dedupe_prefix = f"off_topic_review:{job.attempt_id}:{job.skill}"
        else:
            return
        now = timezone.now()
        for recipient in teachers:
            Notification.objects.create(
                id=str(uuid4()), user_id=recipient, type='test_result', text=in_app, read=False, created_at=now,
            )
            telegram_enqueue(
                recipient, 'teacher', f"{dedupe_prefix}:{recipient}", tg_text,
                [[{"text": "Tekshirish", "url": site_url("/teacher")}]], now=now,
            )
    except Exception:
        pass


@transaction.atomic
def finish(job,result,selected,adjudicated):
    MockAttempt.objects.select_for_update().get(id=job.attempt_id)
    current = require_lease(job, lock=True)
    score = results.score(job.input_snapshot,result)['score']
    is_off_topic = bool(result.get('off_topic') or result.get('topic_relevance') in ('off_topic', 'memorized_or_irrelevant'))
    reason = 'TEACHER_CONFIRMATION_REQUIRED'
    if is_off_topic:
        reason = 'OFF_TOPIC_REVIEW_REQUIRED'
    elif score is None:
        reason = 'PRONUNCIATION_EVIDENCE_UNAVAILABLE'
    elif not speech_confidence_verified(current):
        reason = 'STT_CONFIDENCE_INSUFFICIENT'
    finalized = current.final_score_source == 'TEACHER'
    update(current, status='SUCCEEDED' if finalized else 'NEEDS_REVIEW', failure_code=None if finalized else reason,
        ai_score=score, confidence=result['confidence'], selected_evaluation_id=selected,
        lease_token=None, lease_expires_at=None, completed_at=timezone.now(), version=F('version')+1)
    if is_off_topic and not finalized:
        transaction.on_commit(lambda: _notify_teachers_flagged_review(current, result))

def fail_job(job,code,transient,uncertain, *, retry_after=0):
    retry = transient and not uncertain and job.attempt_count < max_attempts()
    now = timezone.now()
    backoff = min(300, 15 * 2 ** (job.attempt_count - 1) + uniform(0, 3))
    retry_at = now + timedelta(seconds=max(backoff, retry_after)) if retry else None
    already_final = job.final_score_source == 'TEACHER'
    values = dict(status='RETRY' if retry else 'SUCCEEDED' if already_final else 'NEEDS_REVIEW',
        failure_code=code, retry_at=retry_at, lease_token=None, lease_expires_at=None,
        version=F('version')+1, updated_at=now)
    if not retry:
        values['completed_at'] = now
    return AssessmentJob.objects.filter(id=job.id,status='PROCESSING',lease_token=job.lease_token).update(**values)

def record_legacy_grade(attempt_id,question_id):
    """Caller-owned transaction hook, not silently added to the legacy route."""
    from .mock_scoring import round_half
    jobs=AssessmentJob.objects.filter(attempt_id=attempt_id).order_by('-generation','-created_at')
    job=next((j for j in jobs if any(r['questionId']==question_id for p in j.input_snapshot['parts'] for r in p['responses'])),None)
    if job is None:return
    input=job.input_snapshot
    # Historical unversioned Multilevel answers use their original per-question
    # scale. They must not be reinterpreted as a current formal /5 or /6 rubric.
    from .multilevel import SPECS
    if input['program']=='MULTILEVEL' and input.get('specificationVersion') not in SPECS:return
    answers={a.question_id:a for a in MockAnswer.objects.filter(attempt_id=attempt_id,question_id__in=[r['questionId'] for p in input['parts'] for r in p['responses']])}
    if any(r['questionId'] not in answers or not answers[r['questionId']].is_graded for p in input['parts'] for r in p['responses']):return
    import copy
    result=copy.deepcopy(job.final_result or results.empty(input));parts=[]
    required=['ta','cc','lr','gra'] if input['skill']=='writing' else ['fluency','lexical','grammar','pronunciation']
    for part in input['parts']:
        selected=[answers[r['questionId']] for r in part['responses']];previous=next(p for p in result['parts'] if p['id']==part['id'])
        mean=sum(a.score or 0 for a in selected)/len(selected)
        criteria={k:round_half(sum((a.rubric_scores or {}).get(k,a.score or 0) for a in selected)/len(selected)) for k in required}
        parts.append(dict(previous,rawScore=round_half(mean) if input['program']=='MULTILEVEL' else None,criteria=previous['criteria'] if input['program']=='MULTILEVEL' else criteria))
    result['parts']=parts
    from .assessment_quality import attach_grade
    result=attach_grade(input,result);score=results.score(input,result)['score']
    update(job,teacher_score=score,final_score=score,final_score_source='TEACHER',final_result=result,approved_feedback=result,status='SUCCEEDED',failure_code=None,lease_token=None,lease_expires_at=None,completed_at=timezone.now(),version=F('version')+1)


def _extract_writing_task_overrides(data):
    for key in ('writing_tasks', 'writingTasks', 'tasks', 'parts'):
        value = data.get(key)
        if isinstance(value, list) and value:
            return value
    return []


def _list_of_strings(value, limit=3):
    if isinstance(value, str):
        value = [line.strip() for line in value.splitlines() if line.strip()]
    if not isinstance(value, list):
        return []
    cleaned = []
    for item in value:
        text_value = str(item).strip() if item is not None else ''
        if text_value and text_value not in cleaned:
            cleaned.append(text_value)
        if len(cleaned) >= limit:
            break
    return cleaned


def _normalize_writing_task_override(task, *, is_multilevel):
    from . import writing_rubric

    if not isinstance(task, dict):
        fail('VALIDATION_ERROR', 'Writing task must be an object', 400)
    identifier = str(task.get('id') or task.get('partId') or task.get('questionId') or '').strip()
    if not identifier:
        fail('VALIDATION_ERROR', 'Writing task id is required', 400)
    raw_max = task.get('max', task.get('maxScore'))
    if raw_max is None:
        raw_max = writing_rubric.MULTILEVEL_TASK_MAX.get(identifier, 6) if is_multilevel else 9
    try:
        maximum = float(raw_max)
    except (TypeError, ValueError):
        fail('SCORE_OUT_OF_RANGE', 'Invalid writing task maximum', 400)
    if not math.isfinite(maximum) or maximum <= 0:
        fail('SCORE_OUT_OF_RANGE', 'Invalid writing task maximum', 400)
    criteria_keys = writing_rubric.MULTILEVEL_CRITERIA if is_multilevel else writing_rubric.IELTS_CRITERIA_KEYS
    raw_criteria = task.get('criteria') if isinstance(task.get('criteria'), dict) else {}
    explicit = task.get('rawScore', task.get('taskScore', task.get('band')))
    if explicit is None and isinstance(task.get('score'), (int, float)) and not isinstance(task.get('score'), bool):
        explicit = task.get('score')
    criteria = {}
    if raw_criteria:
        try:
            criteria = writing_rubric.normalize_criteria(raw_criteria, criteria_keys, maximum=maximum, require_all=True)
        except ValueError:
            fail('VALIDATION_ERROR', 'Each writing task needs all four criteria in 0.5 steps within its maximum', 400)
    if criteria:
        computed = (
            writing_rubric.multilevel_task_score(criteria, maximum)
            if is_multilevel
            else writing_rubric.ielts_task_band(criteria)
        )
        if computed is None:
            fail('VALIDATION_ERROR', 'Writing task criteria are incomplete', 400)
    else:
        computed = None
    if explicit is not None:
        if isinstance(explicit, bool) or not isinstance(explicit, (int, float)) or not math.isfinite(float(explicit)):
            fail('SCORE_OUT_OF_RANGE', 'Writing task score must be a number', 400)
        if not 0 <= float(explicit) <= maximum or not writing_rubric.is_half_step(float(explicit)):
            fail('SCORE_OUT_OF_RANGE', f'Writing task score must use 0.5 steps between 0 and {maximum:g}', 400)
        task_score = float(explicit)
    elif computed is not None:
        task_score = computed
    else:
        fail('SCORE_REQUIRED', 'Provide four criteria or a task score for each writing task', 400)
    corrections = []
    source_corrections = task.get('corrections') if isinstance(task.get('corrections'), list) else []
    for item in source_corrections:
        if not isinstance(item, dict):
            continue
        original = str(item.get('original') or item.get('mistake') or '').strip()
        corrected = str(item.get('corrected') or item.get('fix') or item.get('correction') or '').strip()
        reason = str(item.get('reason') or item.get('explanation') or item.get('why') or '').strip()
        if original and corrected:
            corrections.append(dict(original=original, corrected=corrected, reason=reason))
    summary = task.get('summary')
    if not isinstance(summary, str):
        summary = task.get('feedback') if isinstance(task.get('feedback'), str) else ''
    feedback_value = task.get('feedback') if isinstance(task.get('feedback'), dict) else {}
    task_type = 'task2' if ('task2' in identifier.lower() or str(task.get('type') or '') == 'essay_task2' or identifier == 'publication') else 'task1'
    return dict(
        id=identifier,
        taskType=task_type,
        max=maximum,
        maxScore=maximum,
        criteria=criteria,
        taskScore=task_score,
        band=task_score,
        score=task_score,
        strengths=_list_of_strings(task.get('strengths') if task.get('strengths') is not None else feedback_value.get('strengths')),
        improvements=_list_of_strings(task.get('improvements') if task.get('improvements') is not None else feedback_value.get('issues')),
        corrections=corrections,
        summary=str(summary or '').strip(),
    )


def _existing_writing_tasks(job, *, is_multilevel):
    result = getattr(job, 'final_result', None) or getattr(job, 'approved_feedback', None)
    if not isinstance(result, dict) or not isinstance(result.get('parts'), list):
        return []
    tasks = []
    for part in result['parts']:
        if not isinstance(part, dict) or not part.get('id'):
            continue
        if not isinstance(part.get('criteria'), dict) or not part.get('criteria'):
            continue
        if not is_multilevel and not any(k in part['criteria'] for k in ('ta', 'cc', 'lr', 'gra')):
            continue
        try:
            tasks.append(_normalize_writing_task_override(dict(part, rawScore=part.get('rawScore')), is_multilevel=is_multilevel))
        except Exception:
            continue
    return tasks


def _speaking_part_display(program, part_id, part_number=None):
    from . import speaking_rubric

    if str(program or '').upper() == 'MULTILEVEL':
        return speaking_rubric.MULTILEVEL_SPEAKING_PART_LABELS.get(str(part_id), f'Part {part_id}')
    if isinstance(part_number, int) and part_number > 0:
        return f'Part {part_number}'
    return 'Speaking'


def _speaking_input_parts(part_id, max_score=9, skill='speaking'):
    return [dict(id=part_id, max=max_score, task='Speaking', context='', responses=[])]


def _extract_speaking_override_payload(data):
    report = data.get('speaking_report') if isinstance(data.get('speaking_report'), dict) else data.get('speakingReport')
    if not isinstance(report, dict):
        report = {}
    parts = []
    for source in (data, report):
        for key in ('speaking_parts', 'speakingParts', 'speaking_tasks', 'speakingTasks'):
            value = source.get(key)
            if isinstance(value, list) and value:
                parts = value
                break
        if parts:
            break
    if not parts:
        for key in ('parts', 'tasks'):
            value = report.get(key)
            if isinstance(value, list) and value:
                parts = value
                break
    feedback = data.get('speaking_feedback')
    if feedback is None:
        feedback = data.get('speakingFeedback')
    if not isinstance(feedback, dict):
        feedback = report
    return report, parts, feedback


def _update_speaking_answers(attempt_id, actor, job, validated_result, report, now):
    snapshot = getattr(job, 'input_snapshot', None)
    if not isinstance(snapshot, dict):
        return
    response_map = {}
    for part in snapshot.get('parts') or []:
        if isinstance(part, dict) and part.get('id'):
            response_map[part['id']] = [
                r.get('questionId') for r in part.get('responses') or []
                if isinstance(r, dict) and r.get('questionId')
            ]
    parts_by_id = {str(part.get('id')): part for part in (validated_result or {}).get('parts') or [] if isinstance(part, dict)}
    tasks_by_id = {
        str(task.get('partId') or task.get('id')): task
        for task in (report or {}).get('parts') or [] if isinstance(task, dict)
    }
    for part_id, qids in response_map.items():
        if not qids:
            continue
        part = parts_by_id.get(str(part_id))
        task = tasks_by_id.get(str(part_id), {})
        score = task.get('taskScore', task.get('band', task.get('score')))
        if score is None and part is not None:
            score = part.get('rawScore')
        values = dict(
            score=score,
            is_graded=True,
            graded_by_id=actor.id,
            rubric_scores=(part or {}).get('criteria') or task.get('criteriaScores') or {},
            updated_at=now,
        )
        feedback_text = task.get('summary')
        if feedback_text:
            values['feedback'] = feedback_text
        MockAnswer.objects.filter(attempt_id=attempt_id, question_id__in=qids).update(**values)


def _build_writing_report(tasks, *, is_multilevel, partial=False):
    from .writing_grading import build_writing_report

    report = build_writing_report(tasks, program='MULTILEVEL' if is_multilevel else 'IELTS', partial=partial)
    return report


def _update_writing_answers(attempt_id, actor, job, tasks, fallback_comment, now):
    snapshot = getattr(job, 'input_snapshot', None)
    if not isinstance(snapshot, dict):
        return
    response_map = {}
    for part in snapshot.get('parts') or []:
        if isinstance(part, dict) and part.get('id'):
            response_map[part['id']] = [r.get('questionId') for r in part.get('responses') or [] if isinstance(r, dict) and r.get('questionId')]
    for task in tasks:
        qids = response_map.get(task['id'], [])
        if not qids:
            continue
        feedback_text = task.get('summary') or fallback_comment
        values = dict(score=task['taskScore'], is_graded=True, graded_by_id=actor.id, rubric_scores=task['criteria'], updated_at=now)
        if feedback_text:
            values['feedback'] = feedback_text
        MockAnswer.objects.filter(attempt_id=attempt_id, question_id__in=qids).update(**values)


def teacher_grade_attempt(actor, attempt_id: str, data: dict) -> dict:
    if actor.role not in ('teacher', 'admin', 'super_admin'):
        fail('FORBIDDEN', 'Staff access required', 403)
    attempt = MockAttempt.objects.filter(id=attempt_id).select_related('exam', 'student__group').first()
    if attempt is None:
        fail('MOCK_ATTEMPT_NOT_FOUND', 'Attempt not found', 404)

    if actor.role == 'teacher':
        authorize_attempt(actor, attempt, grade=True)
    if attempt.status == 'in_progress':
        fail('MOCK_ATTEMPT_NOT_SUBMITTED', 'Imtihon hali topshirilmagan', 409)

    final_score = data.get('final_score')
    if final_score is None:
        final_score = data.get('finalScore')
    if final_score is None:
        final_score = data.get('total_score')
    if final_score is None:
        final_score = data.get('totalScore')
    writing_score = data.get('writing_score')
    if writing_score is None:
        writing_score = data.get('writingScore')
    speaking_score = data.get('speaking_score')
    if speaking_score is None:
        speaking_score = data.get('speakingScore')
    teacher_comment = str(data.get('teacher_comment') or data.get('teacherComment') or data.get('comment') or '').strip()
    criteria_scores = data.get('criteria_scores') or data.get('criteriaScores') or {}
    is_multilevel = attempt.exam.type == 'multilevel'

    maximum = 75 if is_multilevel else 9
    def validated_score(value):
        if value is None:
            return None
        try:
            score = float(value)
        except (ValueError, TypeError):
            fail('SCORE_OUT_OF_RANGE', 'Ball noto‘g‘ri', 400)
        if isinstance(value, bool) or not math.isfinite(score) or not 0 <= score <= maximum:
            fail('SCORE_OUT_OF_RANGE', f'Ball 0 dan {maximum} gacha bo‘lishi kerak', 400)
        return score

    final_score_val = validated_score(final_score)
    w_score_val = validated_score(writing_score)
    s_score_val = validated_score(speaking_score)

    if (
        final_score_val is None
        and w_score_val is None
        and s_score_val is None
        and not _extract_writing_task_overrides(data)
        and not _extract_speaking_override_payload(data)[1]
    ):
        fail('SCORE_REQUIRED', 'Baho kiritilishi shart', 400)

    now = timezone.now()
    all_jobs = list(
        AssessmentJob.objects.filter(attempt_id=attempt_id)
        .order_by('-generation', '-created_at', '-id')
    )
    latest_by_skill = {}
    for job in all_jobs:
        if job.skill not in latest_by_skill:
            latest_by_skill[job.skill] = job
    jobs = list(latest_by_skill.values())
    if any(job.status != 'SUCCEEDED' for job in jobs):
        fail('ASSESSMENT_SKILL_REVIEW_REQUIRED', 'Review the pending Writing and Speaking skills separately', 409)
    writing_job = latest_by_skill.get('writing')
    raw_writing_tasks = _extract_writing_task_overrides(data)
    writing_tasks = []
    writing_report = None
    writing_feedback_payload = data.get('writing_feedback') or data.get('writingFeedback')
    if not isinstance(writing_feedback_payload, dict):
        writing_feedback_payload = data.get('feedback') if isinstance(data.get('feedback'), dict) else {}
    if raw_writing_tasks:
        normalized_overrides = [_normalize_writing_task_override(task, is_multilevel=is_multilevel) for task in raw_writing_tasks]
        override_by_id = {task['id']: task for task in normalized_overrides}
        existing = _existing_writing_tasks(writing_job, is_multilevel=is_multilevel) if writing_job else []
        merged = [existing_task for existing_task in existing if existing_task['id'] not in override_by_id]
        merged.extend(normalized_overrides)
        order = [task['id'] for task in existing]
        merged.sort(key=lambda task: order.index(task['id']) if task['id'] in order else len(order))
        writing_tasks = merged
        partial_writing = bool(
            getattr(attempt, 'flow_mode', None) == 'partial_practice'
            or (
                writing_job is not None
                and isinstance(getattr(writing_job, 'input_snapshot', None), dict)
                and writing_job.input_snapshot.get('practiceMode') == 'PARTIAL'
            )
        )
        writing_report = _build_writing_report(writing_tasks, is_multilevel=is_multilevel, partial=partial_writing)
        computed_writing_score = writing_report.get('overallBand') if not is_multilevel else writing_report.get('overallScore')
        if computed_writing_score is not None:
            w_score_val = validated_score(computed_writing_score)
        # Carrier feedback explicitly supplied by the teacher (strengths / corrections / summary).
        if writing_feedback_payload:
            tasks_by_id = {task['id']: task for task in writing_tasks}
            for patch_task in writing_feedback_payload.get('tasks') or []:
                if not isinstance(patch_task, dict):
                    continue
                target = tasks_by_id.get(str(patch_task.get('id') or patch_task.get('partId') or ''))
                if target is None:
                    continue
                if 'strengths' in patch_task:
                    target['strengths'] = _list_of_strings(patch_task.get('strengths'))
                if 'improvements' in patch_task:
                    target['improvements'] = _list_of_strings(patch_task.get('improvements'))
                if 'summary' in patch_task:
                    target['summary'] = str(patch_task.get('summary') or '').strip()
                if isinstance(patch_task.get('corrections'), list):
                    cleaned_corrections = []
                    for item in patch_task['corrections']:
                        if isinstance(item, dict):
                            original = str(item.get('original') or '').strip()
                            corrected = str(item.get('corrected') or '').strip()
                            reason = str(item.get('reason') or item.get('explanation') or '').strip()
                            if original and corrected:
                                cleaned_corrections.append(dict(original=original, corrected=corrected, reason=reason))
                    target['corrections'] = cleaned_corrections
            writing_report = _build_writing_report(writing_tasks, is_multilevel=is_multilevel, partial=partial_writing)
            if isinstance(writing_feedback_payload.get('summary'), str) and writing_feedback_payload['summary'].strip():
                writing_report['summary'] = writing_feedback_payload['summary'].strip()
            if isinstance(writing_feedback_payload.get('strengths'), list):
                writing_report['strengths'] = _list_of_strings(writing_feedback_payload['strengths'])
            if isinstance(writing_feedback_payload.get('improvements'), list):
                writing_report['improvements'] = _list_of_strings(writing_feedback_payload['improvements'])

    raw_speaking_report, speaking_parts_override, speaking_feedback_payload = _extract_speaking_override_payload(data)
    speaking_job = next((job for job in jobs if job.skill == 'speaking'), None)
    speaking_report = None
    speaking_tasks = []
    speaking_result = None
    if speaking_parts_override or (isinstance(speaking_feedback_payload, dict) and speaking_feedback_payload):
        from . import speaking_grading

        speaking_program = 'MULTILEVEL' if is_multilevel else 'IELTS'
        speaking_snapshot = getattr(speaking_job, 'input_snapshot', None) if speaking_job is not None else None
        if not isinstance(speaking_snapshot, dict):
            speaking_snapshot = {
                'program': 'MULTILEVEL' if is_multilevel else 'IELTS_ACADEMIC',
                'skill': 'speaking',
                'pronunciationEvidence': 'ACOUSTIC',
                'parts': [
                    _speaking_input_parts(
                        str((part or {}).get('id') or (part or {}).get('partId') or 'speaking'),
                        max_score=(part or {}).get('max', 9),
                    )[0]
                    for part in (speaking_parts_override or [{'id': 'speaking', 'max': 9}])
                    if isinstance(part, dict)
                ],
            }
        base_speaking_report = None
        if speaking_job is not None:
            for source in (getattr(speaking_job, 'approved_feedback', None), getattr(speaking_job, 'final_result', None)):
                if isinstance(source, dict) and isinstance(source.get('speakingReport'), dict):
                    base_speaking_report = source['speakingReport']
                    break
            if base_speaking_report is None:
                base_speaking_result = getattr(speaking_job, 'approved_feedback', None) or getattr(speaking_job, 'final_result', None)
                if isinstance(base_speaking_result, dict) and isinstance(speaking_snapshot, dict):
                    try:
                        base_speaking_report = speaking_grading.build_speaking_report_from_result(
                            base_speaking_result, speaking_snapshot
                        )
                    except Exception:
                        base_speaking_report = None
        if base_speaking_report is None and isinstance(raw_speaking_report, dict) and raw_speaking_report.get('parts') and not speaking_parts_override:
            base_speaking_report = raw_speaking_report
        partial_speaking = bool(
            getattr(attempt, 'flow_mode', None) == 'partial_practice'
            or (
                isinstance(speaking_snapshot, dict)
                and speaking_snapshot.get('practiceMode') == 'PARTIAL'
            )
        )
        try:
            speaking_report, speaking_tasks, computed_speaking_score = speaking_grading.normalize_speaking_override_report(
                speaking_parts_override or None,
                program=speaking_program,
                input_snapshot=speaking_snapshot,
                base_report=base_speaking_report,
                feedback_payload=speaking_feedback_payload,
                partial=partial_speaking,
            )
            speaking_result, stored_speaking_snapshot = speaking_grading.validated_result_for_override(
                speaking_report,
                program=speaking_program,
                input_snapshot=speaking_snapshot,
            )
            if speaking_job is not None and isinstance(getattr(speaking_job, 'input_snapshot', None), dict):
                try:
                    speaking_job.input_snapshot = stored_speaking_snapshot
                except Exception:
                    pass
            if computed_speaking_score is not None:
                s_score_val = validated_score(computed_speaking_score)
        except ValueError as error:
            fail('VALIDATION_ERROR', str(error), 400)
        except results.ProviderError:
            fail('VALIDATION_ERROR', 'Speaking criteria or scores are invalid', 400)

    for job in jobs:
        score_to_apply = None
        if job.skill == 'writing':
            score_to_apply = w_score_val if w_score_val is not None else final_score_val
        elif job.skill == 'speaking':
            score_to_apply = s_score_val if s_score_val is not None else final_score_val
        else:
            score_to_apply = final_score_val

        if score_to_apply is not None:
            base_result = job.approved_feedback or job.final_result or {}
            approved = dict(base_result) if isinstance(base_result, dict) else {}
            approved.setdefault('parts', [])
            approved.setdefault('overallStrengths', [])
            approved.setdefault('priorityImprovements', [])
            approved.setdefault('grammarCorrections', [])
            approved.setdefault('vocabularyUpgrades', [])
            approved.setdefault('improvedExamples', [])
            approved.setdefault('recommendedPractice', [])
            approved.setdefault('confidence', 0)
            approved.setdefault('pronunciationEvidence', 'UNAVAILABLE')
            approved['teacherComment'] = teacher_comment
            approved['teacher_comment'] = teacher_comment
            if criteria_scores and job.skill == 'writing':
                approved['criteriaScores'] = criteria_scores
            if job.skill == 'writing' and writing_tasks:
                approved['writingTasks'] = writing_tasks
                approved['writingReport'] = writing_report
                part_by_id = {str(p.get('id')): p for p in approved.get('parts', []) if isinstance(p, dict)}
                new_parts = list(approved.get('parts') or [])
                for task in writing_tasks:
                    part = part_by_id.get(task['id'])
                    if part is None:
                        part = dict(id=task['id'], rawScore=task['taskScore'], criteria=task['criteria'], evidence={}, feedback={})
                        new_parts.append(part)
                    else:
                        part = dict(part)
                        part['rawScore'] = task['taskScore']
                        part['criteria'] = task['criteria']
                    part_by_id[task['id']] = part
                approved['parts'] = [part_by_id[str(p.get('id'))] if str(p.get('id')) in part_by_id else p for p in new_parts]
                if writing_report.get('corrections'):
                    approved['grammarCorrections'] = [
                        dict(original=item['original'], corrected=item['corrected'], reason=item.get('reason', ''), explanation=item.get('reason', ''))
                        for item in writing_report['corrections']
                    ]
                if writing_report.get('strengths') and not (writing_feedback_payload or {}).get('strengths'):
                    approved['overallStrengths'] = writing_report['strengths']
                if writing_report.get('improvements') and not (writing_feedback_payload or {}).get('improvements'):
                    approved['priorityImprovements'] = writing_report['improvements']
            if writing_feedback_payload and job.skill == 'writing':
                for key in ('overallStrengths', 'priorityImprovements', 'recommendedPractice'):
                    if isinstance(writing_feedback_payload.get(key), list):
                        approved[key] = _list_of_strings(writing_feedback_payload[key])
                if isinstance(writing_feedback_payload.get('grammarCorrections'), list):
                    approved['grammarCorrections'] = [
                        {
                            'original': str(item.get('original') or ''),
                            'corrected': str(item.get('corrected') or ''),
                            'explanation': str(item.get('explanation') or item.get('reason') or ''),
                            'reason': str(item.get('reason') or item.get('explanation') or ''),
                        }
                        for item in writing_feedback_payload['grammarCorrections'] if isinstance(item, dict)
                    ]
                if isinstance(writing_feedback_payload.get('summary'), str) and writing_feedback_payload['summary'].strip():
                    approved['summary'] = writing_feedback_payload['summary'].strip()
                    if writing_report is not None:
                        writing_report['summary'] = writing_feedback_payload['summary'].strip()
                        approved['writingReport'] = writing_report
            if job.skill == 'speaking' and speaking_report is not None:
                approved['speakingReport'] = speaking_report
                approved['speaking_report'] = speaking_report
                approved['speakingTasks'] = speaking_tasks
                approved['speakingParts'] = speaking_tasks
                if speaking_result is not None:
                    approved['parts'] = copy.deepcopy(speaking_result.get('parts') or approved.get('parts') or [])
                    approved['grammarCorrections'] = [
                        {
                            'original': item.get('original', ''),
                            'corrected': item.get('corrected', ''),
                            'explanation': item.get('reason') or item.get('explanation', ''),
                            'reason': item.get('reason') or item.get('explanation', ''),
                        }
                        for item in speaking_report.get('corrections') or []
                        if isinstance(item, dict) and item.get('original') and item.get('corrected')
                    ]
                    approved['overallStrengths'] = _list_of_strings(speaking_report.get('strengths'))
                    approved['priorityImprovements'] = _list_of_strings(speaking_report.get('improvements'))
                    approved['recommendedPractice'] = _list_of_strings(speaking_report.get('improvements'))[:3]
                    approved['pronunciationEvidence'] = 'ACOUSTIC'
                    approved['summary'] = str(speaking_report.get('summary') or '').strip()
            AssessmentJob.objects.filter(id=job.id).update(
                teacher_score=score_to_apply,
                final_score=score_to_apply,
                final_score_source='TEACHER',
                status='SUCCEEDED',
                approved_feedback=approved,
                failure_code=None,
                version=(job.version or 1) + 1,
                completed_at=now,
                updated_at=now,
            )

    graded_skills = []
    if w_score_val is not None or writing_tasks or (final_score_val is not None and s_score_val is None):
        graded_skills.append('writing')
    if s_score_val is not None or speaking_report is not None or (final_score_val is not None and w_score_val is None):
        graded_skills.append('speaking')
    if graded_skills:
        MockAnswer.objects.filter(
            attempt_id=attempt_id,
            question__group__section__skill__in=graded_skills,
        ).update(
            graded_by_id=actor.id,
            feedback=teacher_comment,
            is_graded=True,
            updated_at=now,
        )
    if writing_job is not None and writing_tasks:
        _update_writing_answers(attempt_id, actor, writing_job, writing_tasks, teacher_comment, now)
    elif writing_tasks:
        _update_writing_answers(attempt_id, actor, SimpleNamespace(input_snapshot=None), writing_tasks, teacher_comment, now)
    if speaking_job is not None and speaking_report is not None:
        _update_speaking_answers(attempt_id, actor, speaking_job, speaking_result, speaking_report, now)

    from .mock_scoring import multilevel_level, round_half

    sec_bands = dict(attempt.section_bands or {})
    if w_score_val is not None:
        sec_bands['writing'] = w_score_val
    elif final_score_val is not None and s_score_val is None and ('writing' in sec_bands or not sec_bands):
        sec_bands['writing'] = final_score_val

    if s_score_val is not None:
        sec_bands['speaking'] = s_score_val

    std_scores = dict(attempt.standard_scores or {})
    if w_score_val is not None:
        if is_multilevel:
            level = multilevel_level(w_score_val)
            std_scores['writing'] = {
                **(std_scores['writing'] if isinstance(std_scores.get('writing'), dict) else {}),
                'estimatedStandardScore': w_score_val,
                'level': level,
                'cefrLevel': level if level != 'BELOW_B1' else 'A2',
            }
            if writing_report:
                writing_report['level'] = level
                writing_report['cefrLevel'] = level if level != 'BELOW_B1' else 'A2'
        else:
            std_scores['writing'] = w_score_val
    if s_score_val is not None:
        if is_multilevel:
            level = multilevel_level(s_score_val)
            std_scores['speaking'] = {
                **(std_scores['speaking'] if isinstance(std_scores.get('speaking'), dict) else {}),
                'estimatedStandardScore': s_score_val,
                'level': level,
                'cefrLevel': level if level != 'BELOW_B1' else 'A2',
            }
            if speaking_report:
                speaking_report['level'] = level
                speaking_report['cefrLevel'] = level if level != 'BELOW_B1' else 'A2'
        else:
            std_scores['speaking'] = s_score_val

    calculated_overall = final_score_val
    if calculated_overall is None:
        if is_multilevel and std_scores:
            ml_nums = []
            for v in std_scores.values():
                if isinstance(v, dict) and isinstance(v.get('estimatedStandardScore'), (int, float)):
                    ml_nums.append(float(v['estimatedStandardScore']))
                elif isinstance(v, (int, float)):
                    ml_nums.append(float(v))
            if ml_nums:
                calculated_overall = round(sum(ml_nums) / len(ml_nums), 1)
        elif sec_bands:
            valid_nums = [float(v) for v in sec_bands.values() if isinstance(v, (int, float))]
            if valid_nums:
                calculated_overall = round_half(sum(valid_nums) / len(valid_nums))

    media_st = dict(attempt.media_state or {})
    media_st['is_teacher_reviewed'] = True
    media_st['is_reviewed_by_teacher'] = True
    media_st['teacher_score'] = calculated_overall
    media_st['final_score_source'] = 'TEACHER'
    media_st['teacher_comment'] = teacher_comment
    media_st['teacher_reviewed_by'] = actor.name or actor.id
    media_st['teacher_reviewed_at'] = now.isoformat()

    update_fields = ['overall_band', 'section_bands', 'standard_scores', 'media_state', 'status', 'finished_at']
    if is_multilevel:
        attempt.overall_score = calculated_overall
        attempt.cefr_level = multilevel_level(calculated_overall) if calculated_overall is not None else None
        update_fields.extend(['overall_score', 'cefr_level'])
    attempt.overall_band = calculated_overall
    attempt.section_bands = sec_bands
    attempt.standard_scores = std_scores
    attempt.media_state = media_st
    attempt.status = 'completed'
    attempt.finished_at = attempt.finished_at or now
    attempt.save(update_fields=update_fields)

    from .homework_scoring import propagate_attempt_finalization

    propagate_attempt_finalization(attempt, actor=actor, now=now, notify_in_app=True)

    response = {
        'success': True,
        'attemptId': attempt_id,
        'isTeacherReviewed': True,
        'is_teacher_reviewed': True,
        'is_reviewed_by_teacher': True,
        'finalScore': calculated_overall,
        'final_score': calculated_overall,
        'totalScore': calculated_overall,
        'total_score': calculated_overall,
        'sectionBands': sec_bands,
        'section_bands': sec_bands,
        'teacherComment': teacher_comment,
        'teacher_comment': teacher_comment,
        'reviewedBy': actor.name or actor.id,
    }
    if writing_report is not None:
        response.update(
            writingTasks=writing_tasks,
            writing_tasks=writing_tasks,
            writingReport=writing_report,
            writing_report=writing_report,
        )
    if speaking_report is not None:
        response.update(
            speakingTasks=speaking_tasks,
            speaking_tasks=speaking_tasks,
            speakingParts=speaking_tasks,
            speaking_parts=speaking_tasks,
            speakingReport=speaking_report,
            speaking_report=speaking_report,
        )
    return response
