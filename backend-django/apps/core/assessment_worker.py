"""20-second durable PostgreSQL worker; never implicitly started by Django."""
import copy
import hashlib
import logging
import os
from datetime import timedelta
from threading import Lock
from uuid import uuid4

from django.db import close_old_connections, connections, transaction
from django.utils import timezone

from apps.legacy_schema.models import (
    AssessmentEvaluation,
    AssessmentJob,
    MockAttempt,
    SpeechTranscript,
)

from . import assessment as service
from . import assessment_providers as providers
from . import assessment_results as results
from .assessment_quality import enabled
from .content_media import storage_path
from .mock_import_validate import canonical_checksum

_tick_lock=Lock()
logger = logging.getLogger(__name__)

def failure(error):return error if isinstance(error,results.ProviderError) else results.ProviderError('ASSESSMENT_INTERNAL_FAILURE',False,True)
def refresh(job):
    count=AssessmentJob.objects.filter(id=job.id,status='PROCESSING',lease_token=job.lease_token).update(lease_expires_at=timezone.now()+timedelta(minutes=10),updated_at=timezone.now())
    if not count:raise results.ProviderError('ASSESSMENT_STALE_LEASE')

def current_speech_model(transcript):
    from .assessment_local_stt import PROVIDER as LOCAL_PROVIDER
    from .assessment_provider_policy import enabled as configured
    from .assessment_whisper import GROQ_MODEL

    provider = os.environ.get('STT_PROVIDER', 'groq').strip().lower()
    model = os.environ.get('STT_MODEL', '').strip()
    expected = {(provider, model or GROQ_MODEL)} if provider == 'groq' else {(provider, model)}
    if provider in ('faster-whisper', 'faster_whisper'):
        expected = {(LOCAL_PROVIDER, model or 'small.en')}
    if provider == 'groq' and configured('STT_ALLOW_LOCAL_FALLBACK'):
        expected.add((LOCAL_PROVIDER, os.environ.get('STT_LOCAL_FALLBACK_MODEL') or 'small.en'))
    return (transcript.provider, transcript.model) in expected


def transcribe(job,input,speech):
    for response in [r for p in input['parts'] for r in p['responses']]:
        if not response.get('audioKey'):
            response['transcript']=''
            continue
        refresh(job)
        audio_hash=response.get('audioHash') or ''
        mime_type=response.get('mimeType') or 'audio/webm'
        if not audio_hash:
            raise results.ProviderError('STT_AUDIO_HASH_MISSING')
        try:
            path = storage_path(response['audioKey'])
            if not path.is_file():
                from .mock_media import resolve_key
                path = resolve_key(response['audioKey'])
            if not path.is_file():
                raise results.ProviderError('STT_AUDIO_UNAVAILABLE')
            with path.open('rb') as audio:
                if hashlib.file_digest(audio, 'sha256').hexdigest() != audio_hash:
                    raise results.ProviderError('STT_AUDIO_HASH_MISMATCH')
        except results.ProviderError:
            raise
        except Exception:
            raise results.ProviderError('STT_AUDIO_UNAVAILABLE') from None
        saved = SpeechTranscript.objects.filter(
            job_id=job.id, question_id=response['questionId'], audio_hash=audio_hash, status='SUCCEEDED',
        ).order_by('-completed_at').first()
        if saved:
            if speech is providers.transcribe and not current_speech_model(saved):
                raise results.ProviderError('ASSESSMENT_PROVIDER_CHANGED')
            if not isinstance(saved.text, str) or not saved.text.strip():
                raise results.ProviderError('STT_EMPTY_TRANSCRIPT')
            response['transcript'] = saved.text
            if enabled(input):
                response.update(transcriptConfidence=saved.confidence, audioDurationMs=saved.duration_ms)
            continue
        now = timezone.now()
        with transaction.atomic():
            service.require_lease(job, lock=True)
            SpeechTranscript.objects.filter(job_id=job.id,question_id=response['questionId'],attempt_number=job.attempt_count).delete()
            transcript=SpeechTranscript.objects.create(id=str(uuid4()),job_id=job.id,question_id=response['questionId'],audio_hash=audio_hash or 'nohash',attempt_number=job.attempt_count,status='STARTED',
                provider=os.environ.get('STT_PROVIDER','groq'),model=os.environ.get('STT_MODEL','UNCONFIGURED'),pronunciation_evidence='UNAVAILABLE',uncertain=False,started_at=now)
        try:
            output=speech(path,mime_type,response.get('transcriptionLanguage', 'en'),response.get('durationMs'))
            if not isinstance(output.get('text'), str) or not output['text'].strip():
                raise results.ProviderError('STT_EMPTY_TRANSCRIPT')
            with transaction.atomic():
                service.require_lease(job, lock=True)
                SpeechTranscript.objects.filter(id=transcript.id, status='STARTED').update(
                    status='SUCCEEDED', text=output['text'], segments=output['segments'],
                    confidence=output['confidence'], provider=output['provider'], model=output['model'],
                    duration_ms=output['durationMs'], pronunciation_evidence='UNAVAILABLE',
                    completed_at=timezone.now(),
                )
            response['transcript'] = output['text']
            if enabled(input):
                response.update(transcriptConfidence=output['confidence'], audioDurationMs=output['durationMs'])
        except Exception as error:
            problem=failure(error)
            SpeechTranscript.objects.filter(id=transcript.id,status='STARTED').update(status='FAILED',failure_code=problem.code,uncertain=problem.uncertain,completed_at=timezone.now())
            raise problem from None
    input['pronunciationEvidence']='UNAVAILABLE'

def build_zero_result(input_data):
    from . import assessment_results as results
    from . import assessment_quality as quality
    criteria_keys = results.keys(input_data)
    parts = []
    for part in input_data.get('parts', []):
        part_id = part.get('id', '')
        criteria = {}
        evidence = {}
        for k in criteria_keys:
            if k == 'pronunciation' and input_data.get('pronunciationEvidence') == 'UNAVAILABLE':
                criteria[k] = None
            else:
                criteria[k] = 0.0
            evidence[k] = 'Javob taqdim etilmadi (0 ball)'

        feedback = {
            'taskCoverage': 'Javob taqdim etilmadi.',
            'grammar': 'Tahlil uchun matn mavjud emas.',
            'vocabulary': 'Tahlil uchun lugʻat boyligi mavjud emas.',
            'fluencyCohesion': 'Matn mavjud emas.',
            'ideaDevelopment': 'Fikr bildirilmagan.',
            'register': 'Mavjud emas.',
            'spellingPunctuation': 'Mavjud emas.',
            'position': 'Mavjud emas.',
            'argumentBalance': 'Mavjud emas.',
            'strengths': [],
            'issues': ['Javob taqdim etilmagan (0 ball).'],
            'missedPrompts': ['Barcha topshiriq savollari qoldirib ketilgan.'],
            'usefulPhrases': [],
            'forCovered': False,
            'againstCovered': False,
        }
        part_res = {
            'id': part_id,
            'rawScore': 0.0,
            'criteria': criteria,
            'evidence': evidence,
            'feedback': feedback,
        }
        if quality.enabled(input_data):
            part_res['evidenceQuotes'] = []
        parts.append(part_res)

    return {
        'parts': parts,
        'overallStrengths': [],
        'priorityImprovements': ['Topshiriqlarni toʻliq bajarish tavsiya etiladi.'],
        'recommendedPractice': ['Keyingi safar kamida asosiy qoralamalarni kiritib boring.'],
        'grammarCorrections': [],
        'vocabularyUpgrades': [],
        'improvedExamples': [],
        'confidence': 1.0,
        'pronunciationEvidence': input_data.get('pronunciationEvidence', 'UNAVAILABLE'),
    }


def rate(job,input,role,grader):
    refresh(job)
    input_hash = canonical_checksum(input)
    provider, model = providers.assessment_identity(role)
    cached=AssessmentEvaluation.objects.filter(job_id=job.id,role=role,status='SUCCEEDED').order_by('-completed_at').first()
    if cached:
        identity = (cached.provider, cached.model)
        accepted = set(providers.accepted_models(role)) | {('SYSTEM_FALLBACK', 'ZERO_FALLBACK')}
        if cached.input_hash != input_hash or (grader is providers.assess and identity not in accepted):
            raise results.ProviderError('ASSESSMENT_PROVIDER_CHANGED')
        return cached.id,results.validate(cached.result,input)
    with transaction.atomic():
        service.require_lease(job, lock=True)
        AssessmentEvaluation.objects.filter(job_id=job.id,role=role,attempt_number=job.attempt_count).delete()
        evaluation=AssessmentEvaluation.objects.create(id=str(uuid4()),job_id=job.id,role=role,attempt_number=job.attempt_count,input_hash=input_hash,provider=provider,
            model=model or 'UNCONFIGURED',status='STARTED',uncertain=False,started_at=timezone.now())
    try:
        from .assessment_quality import normalized, response_text
        has_any_evidence = any(bool(normalized(response_text(input, r))) for part in input['parts'] for r in part['responses'])
        if not has_any_evidence:
            output = {
                'result': build_zero_result(input),
                'provider': 'SYSTEM_FALLBACK',
                'model': 'ZERO_FALLBACK',
                'confidence': 1.0,
                'inputTokens': 0,
                'outputTokens': 0,
                'latencyMs': 1,
            }
        else:
            output = grader(input, role)
        criteria_keys = results.keys(input)
        for part in input['parts']:
            sources = [response_text(input, r) for r in part['responses']]
            if not any(bool(normalized(s)) for s in sources):
                p_res = next((p for p in output.get('result', {}).get('parts', []) if p.get('id') == part['id']), None)
                if p_res is not None:
                    p_res['rawScore'] = 0.0
                    for k in criteria_keys:
                        if k in p_res.get('criteria', {}):
                            if k != 'pronunciation' or input['pronunciationEvidence'] != 'UNAVAILABLE':
                                p_res['criteria'][k] = 0.0
                        if k in p_res.get('evidence', {}):
                            p_res['evidence'][k] = 'Javob taqdim etilmadi (0 ball)'
                    if 'evidenceQuotes' in p_res:
                        p_res['evidenceQuotes'] = []
                    if not p_res.get('feedback'):
                        p_res['feedback'] = {
                            'taskCoverage': 'Javob taqdim etilmadi.',
                            'grammar': 'Tahlil uchun matn mavjud emas.',
                            'vocabulary': 'Tahlil uchun lugʻat boyligi mavjud emas.',
                            'fluencyCohesion': 'Matn mavjud emas.',
                            'ideaDevelopment': 'Fikr bildirilmagan.',
                            'register': 'Mavjud emas.',
                            'spellingPunctuation': 'Mavjud emas.',
                            'position': 'Mavjud emas.',
                            'argumentBalance': 'Mavjud emas.',
                            'strengths': [],
                            'issues': ['Javob taqdim etilmagan (0 ball).'],
                            'missedPrompts': ['Barcha topshiriq savollari qoldirib ketilgan.'],
                            'usefulPhrases': [],
                            'forCovered': False,
                            'againstCovered': False,
                        }
        result=results.validate(output['result'],input)
        with transaction.atomic():
            service.require_lease(job, lock=True)
            AssessmentEvaluation.objects.filter(id=evaluation.id,status='STARTED').update(status='SUCCEEDED',result=result,provider=output['provider'],model=output['model'],confidence=result['confidence'],input_tokens=output['inputTokens'],output_tokens=output['outputTokens'],latency_ms=output['latencyMs'],completed_at=timezone.now())
        return evaluation.id,result
    except Exception as error:
        problem=failure(error);AssessmentEvaluation.objects.filter(id=evaluation.id,status='STARTED').update(status='FAILED',failure_code=problem.code,uncertain=problem.uncertain,completed_at=timezone.now());raise problem from None

def _notify_assessment_finished(job):
    if job.status != 'SUCCEEDED' or job.final_score_source != 'TEACHER':
        return
    try:
        from apps.core import telegram_delivery
        if hasattr(telegram_delivery, 'notify_submission_result'):
            telegram_delivery.notify_submission_result(job)
    except Exception:
        pass

def finish(job_or_id, result=None, selected=None, adjudicated=False):
    job = job_or_id if hasattr(job_or_id, 'id') else AssessmentJob.objects.filter(id=job_or_id).first()
    if job is not None and result is not None:
        service.finish(job, result, selected, adjudicated)
        job.refresh_from_db()
    if job is not None:
        _notify_assessment_finished(job)
    return job

def run_once(grader=None,speech=None):
    grader=grader or providers.assess;speech=speech or providers.transcribe;job=service.claim()
    if job is None:return False
    try:
        attempt=MockAttempt.objects.filter(id=job.attempt_id).first()
        if not attempt or attempt.status=='in_progress':raise results.ProviderError('ATTEMPT_REOPENED')
        if canonical_checksum(job.input_snapshot)!=job.input_hash:raise results.ProviderError('ASSESSMENT_INPUT_HASH_MISMATCH')
        input=copy.deepcopy(job.input_snapshot)
        if input['skill']=='speaking':transcribe(job,input,speech)
        selected,primary=rate(job,input,'PRIMARY',grader);result=primary;adjudicated=False
        if os.environ.get('ASSESSMENT_ADJUDICATION_ENABLED') == 'true' and results.adjudicate(input,result,service.threshold()):
            selected,other=rate(job,input,'ADJUDICATOR',grader);result=results.combine(primary,other,input)
            disagreement=False
            for part in primary['parts']:
                rated=next(p for p in other['parts'] if p['id']==part['id'])
                if input['program']=='MULTILEVEL':disagreement|=part['rawScore'] is not None and rated['rawScore'] is not None and abs(part['rawScore']-rated['rawScore'])>1
                else:disagreement|=any(v is not None and rated['criteria'][k] is not None and abs(v-rated['criteria'][k])>1.5 for k,v in part['criteria'].items())
            if disagreement:result['confidence']=min(result['confidence'],service.threshold()-.01)
            adjudicated=True
        service.finish(job,result,selected,adjudicated)
        try:
            job.refresh_from_db()
        except Exception:
            pass
        _notify_assessment_finished(job)
    except Exception as error:
        problem = failure(error)
        retry = {'retry_after': problem.retry_after} if getattr(problem, 'retry_after', 0) else {}
        service.fail_job(job, problem.code, problem.transient, problem.uncertain, **retry)
    return True

def _process_one(grader, speech):
    close_old_connections()
    try:
        return run_once(grader, speech)
    finally:
        # Pool threads are recreated every tick, so their thread-local DB
        # connections must be closed explicitly: close_old_connections() keeps
        # them open under CONN_MAX_AGE and the dead thread leaks the socket.
        connections.close_all()

def _has_due_assessment_jobs():
    """Lightweight pre-check before spawning worker threads on an empty queue."""
    now = timezone.now()
    return (
        AssessmentJob.objects.filter(status__in=('PENDING', 'RETRY')).exists()
        or AssessmentJob.objects.filter(status='PROCESSING', lease_expires_at__lt=now).exists()
    )


def tick():
    if os.environ.get('ASSESSMENT_WORKER_ENABLED')=='false' or not _tick_lock.acquire(blocking=False):return False
    worked = False
    try:
        if not _has_due_assessment_jobs():
            return False
        from concurrent.futures import ThreadPoolExecutor, as_completed
        max_workers = int(service.setting('ASSESSMENT_WORKER_CONCURRENCY', 2, 1, 4))
        with ThreadPoolExecutor(max_workers=max_workers) as executor:
            while True:
                futures = [executor.submit(_process_one, providers.assess, providers.transcribe) for _ in range(max_workers)]
                results = [f.result() for f in as_completed(futures)]
                if any(results):
                    worked = True
                if not any(results):
                    break
        return worked
    except Exception:
        logger.exception("Assessment worker tick failed; durable lease recovery will retry active jobs")
        return False
    finally:
        close_old_connections()
        _tick_lock.release()

def recover_handoffs():
    """Finish hand-offs whose web thread never ran them (process restarted after answering)."""
    try:
        from .mock_submission_handoff import process_pending
        return int(process_pending() or 0)
    except Exception:
        logger.exception('Finish hand-off recovery failed')
        return 0

_last_close_sweep = [0.0]

def close_expired_exams(force=False):
    """Hand in attempts whose server deadline passed (browser closed, student gone)."""
    import time
    if os.environ.get('EXAM_AUTO_SUBMIT_ENABLED', 'true').lower() == 'false':
        return 0
    interval = float(os.environ.get('EXAM_AUTO_SUBMIT_INTERVAL', '15'))
    if not force and time.monotonic() - _last_close_sweep[0] < interval:
        return 0
    _last_close_sweep[0] = time.monotonic()
    try:
        from .mock_deadline import sweep
        return sweep()
    except Exception:
        logger.exception('Expired exam sweep failed')
        return -1

def process_entry_exams():
    """Grade queued 4-part IELTS Entry Exam translations via DeepSeek/OpenRouter in the worker."""
    try:
        from .entry_exam_grading import process_pending_entry_exam_attempts
        return int(process_pending_entry_exam_attempts() or 0)
    except Exception:
        logger.exception('Entry exam translation grading tick failed')
        return 0

def run(stop,once=False):
    try:
        if once:close_expired_exams(force=True);recover_handoffs();process_entry_exams();tick();return
        base_poll=max(0.5, float(os.environ.get('ASSESSMENT_WORKER_POLL_INTERVAL','2')))
        idle_max=max(base_poll, float(os.environ.get('ASSESSMENT_WORKER_IDLE_MAX_POLL_INTERVAL','5')))
        current_poll=base_poll
        while not stop.wait(current_poll):
            close_old_connections()
            swept = close_expired_exams()
            recovered = recover_handoffs()
            graded_entry = process_entry_exams()
            ticked = tick()
            close_old_connections()
            if (swept and swept > 0) or recovered or graded_entry or ticked:
                current_poll = base_poll
            else:
                current_poll = min(idle_max, round(current_poll * 1.25, 2))
    finally:close_old_connections()
