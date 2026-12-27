"""Reference mock entitlement, staff controls and persisted result support."""
from datetime import timedelta

from django.db import IntegrityError, connection, transaction
from django.utils import timezone
from django.utils.dateparse import parse_datetime

from apps.legacy_schema.models import AssessmentJob, MockAttempt, MockExam, MockPurchase, Notification

from .mock_attempts import (
    SKILLS,
    assert_in_progress,
    assert_view,
    aware,
    fail,
    iso,
    summary,
)
from .mock_authoring import audit_event, new_id
from .mock_scoring import band_is_below_range
from .mock_catalog import access_for, student_title


def notify(user_id,text):
    Notification.objects.create(id=new_id(),user_id=user_id,type='announcement',text=text,read=False,created_at=timezone.now())


def create_purchase(user_id,exam,**values):
    now=timezone.now()
    return MockPurchase.objects.create(id=new_id(),user_id=user_id,exam_id=exam.id,method='manual',amount=exam.price,created_at=now,updated_at=now,**values)


@transaction.atomic
def purchase(actor,exam_id):
    exam=MockExam.objects.select_for_update().filter(id=exam_id).first()
    if exam is None or not (exam.is_published or exam.is_demo):
        fail('MOCK_EXAM_NOT_FOUND','Mock imtihon topilmadi',404)
    if access_for(actor,exam)=='granted': fail('MOCK_ALREADY_ACCESSIBLE','Bu imtihon sizga allaqachon ochiq')
    row=MockPurchase.objects.filter(user_id=actor.id,exam_id=exam_id).first()
    if row is None: row=create_purchase(actor.id,exam,status='pending_confirmation')
    elif row.status!='purchased':
        row.status='pending_confirmation'; row.amount=exam.price; row.updated_at=timezone.now()
        row.save(update_fields=['status','amount','updated_at'])
    audit_event(actor,'mock.purchase.request','mockPurchase',row.id,new=dict(examId=exam_id,amount=exam.price))
    return dict(status=row.status,amount=row.amount)


@transaction.atomic
def confirm(actor,exam_id,user_id):
    exam=MockExam.objects.select_for_update().filter(id=exam_id).first()
    if exam is None: fail('MOCK_EXAM_NOT_FOUND','Mock imtihon topilmadi',404)
    row=MockPurchase.objects.filter(user_id=user_id,exam_id=exam_id).first()
    try:
        if row is None: row=create_purchase(user_id,exam,status='purchased',confirmed_by_id=actor.id)
        else:
            row.status='purchased'; row.confirmed_by_id=actor.id; row.updated_at=timezone.now()
            row.save(update_fields=['status','confirmed_by_id','updated_at'])
    except IntegrityError as error:
        if getattr(error.__cause__,'sqlstate',None)=='23503': fail('FOREIGN_KEY_VIOLATION',"Bog'liq yozuv topilmadi")
        raise
    audit_event(actor,'mock.purchase.confirm','mockPurchase',row.id,new=dict(userId=user_id,examId=exam_id))
    notify(user_id,f'"{student_title(exam.title)}" mock imtihoni siz uchun ochildi. Omad!')
    return dict(confirmed=True)


@transaction.atomic
def reject(actor,exam_id,user_id):
    # Match the request/confirm lock ordering; never silently delete purchased.
    MockExam.objects.select_for_update().filter(id=exam_id).first()
    row=MockPurchase.objects.select_related('exam').filter(user_id=user_id,exam_id=exam_id).first()
    if row is None or row.status!='pending_confirmation': fail('MOCK_PURCHASE_NOT_PENDING','Kutilayotgan xarid topilmadi',404)
    key=row.id; title=row.exam.title; row.delete()
    audit_event(actor,'mock.purchase.reject','mockPurchase',key,new=dict(userId=user_id,examId=exam_id))
    notify(user_id,f'"{student_title(title)}" mock imtihoni xarid so\'rovingiz rad etildi. Tafsilotlar uchun admin bilan bog\'laning.')
    return dict(rejected=True)


def paginate(rows,query,shape):
    page,limit=query['page'],query['limit']
    total=rows.count()
    return [shape(row) for row in rows[(page-1)*limit:page*limit]],dict(page=page,limit=limit,total=total)


def purchases(query):
    rows=MockPurchase.objects.select_related('user','exam').order_by('-created_at')
    if query.get('status'): rows=rows.filter(status=query['status'])
    def shape(p):
        return dict(id=p.id,userId=p.user_id,userName=p.user.name,userPhone=p.user.phone,examId=p.exam_id,
            examTitle=p.exam.title,amount=p.amount,status=p.status,createdAt=p.created_at)
    return paginate(rows,query,shape)


def history(actor,query):
    rows=MockAttempt.objects.select_related('exam','student__user').order_by('-started_at')
    for key,field in [('status','status'),('studentId','student_id'),('examId','exam_id')]:
        if query.get(key): rows=rows.filter(**{field:query[key]})
    if query.get('program'): rows=rows.filter(exam__type__in=['multilevel'] if query['program']=='MULTILEVEL' else ['ielts_academic','ielts_general'])
    if actor.role == 'teacher':
        from .classroom_results import assignment_attempts

        rows = assignment_attempts(rows, teacher_id=actor.id, include_practice_shares=True)
    def shape(a):
        value=summary(a,detail=True); value['examTitle']=a.exam.title
        return value
    return paginate(rows,query,shape)


def locked(actor,attempt_id):
    row=MockAttempt.objects.select_for_update().filter(id=attempt_id).first()
    if row is None: fail('MOCK_ATTEMPT_NOT_FOUND','Urinish topilmadi',404)
    if actor.role == 'teacher':
        from .classroom_results import assert_attempt_access

        assert_attempt_access(actor, row, grade=True)
    else:
        assert_view(actor, row.student_id)
    return row


@transaction.atomic
def extend(actor,attempt_id,minutes):
    row=locked(actor,attempt_id); assert_in_progress(row)
    from .classroom_results import _linked_assignments
    now = timezone.now()
    expiry = row.overall_deadline_at or row.deadline_at
    if expiry and aware(expiry) <= now and _linked_assignments(row).filter(deadline__lte=now).exists():
        fail('ASSIGNMENT_EXPIRED', 'The closed exam cannot be extended', 409)
    def shift(value): return aware(value)+timedelta(minutes=minutes) if value else value
    row.deadline_at=shift(row.deadline_at); row.overall_deadline_at=shift(row.overall_deadline_at)
    if row.section_deadlines is not None:
        row.section_deadlines={k:iso(shift(parse_datetime(v))) for k,v in row.section_deadlines.items()}
    row.save(update_fields=['deadline_at','overall_deadline_at','section_deadlines'])
    audit_event(actor,'mock.attempt.extend','mockAttempt',row.id,new=dict(minutes=minutes))
    return dict(saved=True,deadlineAt=row.deadline_at,overallDeadlineAt=row.overall_deadline_at,
        sectionDeadlines=row.section_deadlines,serverTime=timezone.now())


@transaction.atomic
def reopen(actor,attempt_id):
    row=locked(actor,attempt_id)
    if row.status!='grading': fail('MOCK_CANNOT_REOPEN','Faqat baholanayotgan urinish qayta ochiladi')
    from .classroom_results import _linked_assignments
    if _linked_assignments(row).filter(deadline__lte=timezone.now()).exists():
        fail('ASSIGNMENT_EXPIRED', 'The closed exam cannot be reopened', 409)
    row.status='in_progress'; row.submitted_at=None; row.save(update_fields=['status','submitted_at'])
    audit_event(actor,'mock.attempt.reopen','mockAttempt',row.id)
    return dict(saved=True,status='in_progress')


@transaction.atomic
def delete(actor,attempt_id):
    row=MockAttempt.objects.select_for_update().filter(id=attempt_id).first()
    if row is None: fail('MOCK_ATTEMPT_NOT_FOUND','Urinish topilmadi',404)
    # Existing PostgreSQL foreign keys own the complete cascade, including jobs.
    with connection.cursor() as cursor:
        cursor.execute('DELETE FROM "MockAnswer" WHERE "attemptId"=%s',[attempt_id])
        cursor.execute('DELETE FROM "MockCheatEvent" WHERE "attemptId"=%s',[attempt_id])
        cursor.execute('DELETE FROM "MockAttempt" WHERE id=%s',[attempt_id])
    audit_event(actor,'mock.attempt.delete','mockAttempt',attempt_id,old=dict(studentId=row.student_id,examId=row.exam_id))
    return dict(deleted=True)


def verification_code(attempt_id):
    """Short, non-guessable code printed on an internal certificate (HMAC of the attempt id)."""
    import hashlib, hmac
    from django.conf import settings
    digest = hmac.new(settings.SECRET_KEY.encode(), f'bestway-internal-certificate:{attempt_id}'.encode(), hashlib.sha256).hexdigest().upper()
    return f'BW-{digest[:4]}-{digest[4:8]}-{digest[8:12]}'


def as_issued(row):
    """What a certificate stated before `rescore_cefr_levels` re-derived the stored level and overall: the
    command keeps the old values here, so a certificate that was already printed never changes."""
    state = getattr(row, 'media_state', None)
    snapshot = state.get('certificateAsIssued') if isinstance(state, dict) else None
    return snapshot if isinstance(snapshot, dict) else {}


def issued_section_score(issued, skill, raw):
    """The section score an internal certificate printed for Writing/Speaking: the one in the snapshot, or the
    removed internal practice grade an old attempt still carries; None when the real standard score applies."""
    value = (issued.get('standardScores') or {}).get(skill)
    if value is None and isinstance(raw, dict) and isinstance(raw.get('practiceGrade'), dict):
        value = raw['practiceGrade'].get('score')
    return value


def verify_certificate(attempt_id, code):
    """Public check of a printed internal certificate. Returns no personal data beyond initials."""
    import hmac
    row = MockAttempt.objects.select_related('exam','student__user').filter(id=attempt_id).first()
    if row is None or not code or not hmac.compare_digest(str(code).upper(), verification_code(attempt_id)):
        return dict(valid=False)
    from .assessment_quality import manual_result_skills
    issued = as_issued(row)
    level = issued.get('cefrLevel', row.cefr_level) if 'cefrLevel' in issued else row.cefr_level
    overall = issued['overallScore'] if 'overallScore' in issued else row.overall_score
    if row.exam.type != 'multilevel' or not manual_result_skills(row) or overall is None or level in (None, '', 'BELOW_B1'):
        return dict(valid=False)
    name = (row.student.user.name if row.student and row.student.user else '') or ''
    initials = ''.join(part[0].upper() + '.' for part in name.split() if part)
    return dict(valid=True, certificateType='BESTWAY_INTERNAL_MOCK', isOfficial=False, studentInitials=initials,
        examTitle=student_title(row.exam.title), overallScore=overall, level=level,
        issuedAt=row.finished_at, notice='BestWay internal mock result — not an official CEFR/UZBMB certificate')


def certificate_data(actor,attempt_id):
    row=MockAttempt.objects.select_related('exam','student__user').filter(id=attempt_id).first()
    if row is None: fail('MOCK_ATTEMPT_NOT_FOUND','Urinish topilmadi',404)
    if actor.role == 'teacher':
        from .classroom_results import assert_attempt_access

        assert_attempt_access(actor, row)
    else:
        assert_view(actor, row.student_id)
    from .mock_practice import is_partial, scope
    is_part = is_partial(row)
    internal = {}
    if not is_part and row.exam.type == 'multilevel':
        from .assessment_quality import manual_result_skills
        internal = manual_result_skills(row)
    if row.status not in ('completed', 'submitted'):
        fail('MOCK_ATTEMPT_NOT_COMPLETED','Natija hali tayyor emas')
    # A completed attempt may have a later unresolved AI assessment. Only the
    # latest generation per skill can make a certificate eligible.
    seen = set()
    for job in AssessmentJob.objects.filter(attempt_id=row.id).order_by('-generation', '-created_at'):
        if job.skill in seen:
            continue
        seen.add(job.skill)
        if job.final_score is None or (job.status != 'SUCCEEDED' and job.final_score_source != 'TEACHER'):
            fail('ASSESSMENT_NEEDS_REVIEW', 'Baholash tasdiqlanmaguncha sertifikat berilmaydi', 409)
        # Internal result certificate (owner decision B): only once the teacher's grade is final.
        if internal and job.skill in internal and job.final_score_source != 'TEACHER':
            fail('INTERNAL_CERTIFICATE_NEEDS_TEACHER_REVIEW', 'An internal mock result certificate is issued only after the teacher has graded Writing and Speaking', 409)
    if internal and any(skill not in seen for skill in internal):
        fail('INTERNAL_CERTIFICATE_NEEDS_TEACHER_REVIEW', 'An internal mock result certificate is issued only after the teacher has graded Writing and Speaking', 409)

    issued = as_issued(row)
    raw_map = row.raw_scores or {}
    sec_bands = row.section_bands or {}
    std_scores = row.standard_scores or {}
    skills_present = set(raw_map.keys()) | set(sec_bands.keys()) | set(std_scores.keys())
    if is_part:
        sc = scope(row)
        if sc and sc.get('skills'):
            skills_present.update(sc['skills'])

    sat_skills = ('rw_module_1', 'rw_module_2', 'math_module_1', 'math_module_2')
    is_sat = row.exam.type == 'sat'
    skill_sequence = sat_skills if is_sat else SKILLS

    sections = []
    for skill in skill_sequence:
        if skill not in skills_present and skill not in raw_map:
            continue
        raw = raw_map.get(skill) or {}
        score = raw.get('score')
        max_score = raw.get('max')
        band = sec_bands.get(skill)
        std_val = std_scores.get(skill)
        standard_score = std_val.get('estimatedStandardScore') if isinstance(std_val, dict) else std_val
        printed = issued_section_score(issued, skill, raw)
        if printed is not None:
            standard_score = printed
        if score is None:
            score = standard_score if standard_score is not None else band
        if max_score is None:
            if is_sat:
                max_score = 27 if skill.startswith('rw_') else 22
            else:
                max_score = 75 if row.exam.type == 'multilevel' else 9

        sections.append(dict(
            skill=skill,
            score=score if score is not None else 0,
            max=max_score,
            band=band,
            bandBelowRange=band_is_below_range(row.exam.type, skill, band, raw),
            standardScore=standard_score if standard_score is not None else score,
        ))

    # A section practice (scoped partial practice or a legacy single-skill
    # attempt) is a practice report: it never states an overall score or a CEFR
    # level, and a missing overall result is never derived from one section.
    section_only = is_part or row.flow_mode == 'single_skill'
    overall_score = None if section_only else issued['overallScore'] if 'overallScore' in issued else row.overall_score
    overall_band = None if section_only else issued['overallBand'] if 'overallBand' in issued else row.overall_band
    cefr_level = None if section_only else issued['cefrLevel'] if 'cefrLevel' in issued else row.cefr_level
    # Agency criteria (blueprint level table): below B1 (under 38 of 75) there is no certificate.
    # The level stored with the attempt decides (owner decision 2026-11-17: stored levels may be re-derived with
    # rescore_cefr_levels, which keeps what an already printed certificate said in `certificateAsIssued`).
    if row.exam.type == 'multilevel' and not section_only and overall_score is not None and cefr_level in (None, '', 'BELOW_B1'):
        fail('MULTILEVEL_BELOW_B1_NO_CERTIFICATE', 'A Multilevel result below B1 (under 38 of 75) has no certificate', 409)

    internal_certificate = bool(internal) and not section_only
    return dict(
        certificateType='BESTWAY_INTERNAL_MOCK' if internal_certificate else 'STANDARD',
        isOfficial=False,
        verificationCode=verification_code(row.id) if internal_certificate else None,
        studentName=row.student.user.name if row.student and row.student.user else "Student",
        examTitle=student_title(row.exam.title) if actor.role=='student' else row.exam.title,
        examType=row.exam.type,
        level=row.exam.level,
        isIelts=row.exam.type in ('ielts_academic', 'ielts_general'),
        isSat=is_sat,
        finishedAt=row.finished_at or timezone.now(),
        attemptId=row.id,
        sections=sections,
        overallBand=overall_band,
        overallScore=overall_score,
        specificationVersion=row.specification_version,
        cefrLevel=cefr_level,
        isPartial=section_only,
    )
