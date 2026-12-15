"""User administration with source DTOs and classroom enrollment tracking."""
import re
from uuid import uuid4

from django.db import connection, transaction
from django.db.models import Q
from django.utils import timezone
from rest_framework.decorators import api_view, permission_classes

from apps.legacy_schema.models import (
    Group,
    PointsLog,
    RefreshToken,
    StudentProfile,
    User,
)
from common.api.exceptions import ContractAPIException
from common.auth.passwords import hash_password
from common.auth.permissions import Authenticated

from .auth_service import unique_link_code
from .classroom_roster import active_enrollments, assert_active, member_profiles, record_enrollment
from .domain_contracts import invalid, js_length, paginated, pagination, payload
from .mock_attempt_views import success
from .phone_utils import normalize_phone, phone_exists
from .system_settings import audit, numeric_settings
from .views import ROLES, _user_detail, require_role


def validate(data, update=False):
    out = dict(data)
    for key,low,high in [('name',2,100),('password',8,72)]:
        if update and (key not in out or out[key] is None): continue
        value=out.get(key)
        if not isinstance(value,str):
            invalid(f'{key} must be longer than or equal to {low} characters')
        if key == 'name':
            value = value.strip()
            out['name'] = value
        if js_length(value)>high: invalid(f'{key} must be shorter than or equal to {high} characters')
        if js_length(value)<low: invalid(f'{key} must be longer than or equal to {low} characters')
    if not update or ('phone' in out and out['phone'] is not None):
        out['phone'] = normalize_phone(out.get('phone'))
    if not update or ('role' in out and out['role'] is not None):
        if out.get('role') not in ROLES: invalid('role must be one of the following values: super_admin, admin, teacher, student, parent')
    for key in ('isActive','isApproved'):
        if key in out and out[key] is not None and not isinstance(out[key],bool): invalid(f'{key} must be a boolean value')
    for key in ('groupId','telegramChatId'):
        if key in out and out[key] is not None and not isinstance(out[key],str): invalid(f'{key} must be a string')
    return out


def detail(actor, identifier):
    from .mock_attempt_views import wire
    with connection.cursor() as cursor: return wire(_user_detail(cursor,actor,identifier))


def lock_group(identifier):
    if identifier and Group.objects.select_for_update().filter(id=identifier).first() is None:
        raise ContractAPIException('GROUP_NOT_FOUND','Guruh topilmadi',404)


def create(actor,data):
    data = dict(data)
    data['phone'] = normalize_phone(data['phone'])
    if data['role']=='super_admin': raise ContractAPIException('FORBIDDEN',"Super admin yaratib bo'lmaydi",403)
    if data['role']=='admin' and actor.role!='super_admin': raise ContractAPIException('FORBIDDEN',"Admin qo'shish huquqi faqat super adminda",403)
    if phone_exists(data['phone']): raise ContractAPIException('PHONE_TAKEN',"Bu telefon raqam allaqachon ro'yxatdan o'tgan",409)
    hashed=hash_password(data['password'])
    initial=numeric_settings().get('initialPoints') or 100
    if not initial or initial <= 0:
        initial = 100
    identifier=str(uuid4())
    group_id = data.get('groupId')
    with transaction.atomic():
        lock_group(group_id)
        if group_id and data['role'] == 'student':
            assert_active(group_id)
        User.objects.create(id=identifier,name=data['name'],phone=data['phone'],password_hash=hashed,role=data['role'],is_active=True,created_at=timezone.now(),updated_at=timezone.now())
        if data['role']=='student':
            with connection.cursor() as cursor: code=unique_link_code(cursor)
            with connection.cursor() as cursor:
                cursor.execute('''INSERT INTO "StudentProfile" ("userId","groupId","currentPoints","linkCode","availablePrograms","activeProgram")
                    VALUES (%s,%s,%s,%s,ARRAY['IELTS']::"ExamProgram"[],'IELTS'::"ExamProgram")''',[identifier,group_id,initial,code])
            record_enrollment(identifier, None, group_id)
            PointsLog.objects.create(id=str(uuid4()),student_id=identifier,change=initial,reason="Boshlang'ich ball",created_at=timezone.now())
    audit(actor,'user.create','user',identifier,new={k:data[k] for k in ('name','phone','role')})
    return detail(actor,identifier)


@transaction.atomic
def update(actor,identifier,data):
    group_id = data.get('groupId')
    lock_group(group_id)
    user=User.objects.select_for_update().filter(id=identifier).first()
    if user is None: raise ContractAPIException('USER_NOT_FOUND','Foydalanuvchi topilmadi',404)
    student=StudentProfile.objects.select_for_update().filter(user_id=identifier).first()
    if user.role=='super_admin' and actor.role!='super_admin': raise ContractAPIException('FORBIDDEN','Super adminni faqat super admin tahrirlaydi',403)
    if 'role' in data and actor.role!='super_admin': raise ContractAPIException('FORBIDDEN',"Rolni faqat super admin o'zgartira oladi",403)
    if data.get('role')=='super_admin': raise ContractAPIException('FORBIDDEN','super_admin rolini berish mumkin emas',403)
    if data.get('phone'):
        data = dict(data)
        data['phone'] = normalize_phone(data['phone'])
        if phone_exists(data['phone'], exclude_user_id=user.id):
            raise ContractAPIException('PHONE_TAKEN','Bu telefon raqam band',409)
    old=dict(name=user.name,phone=user.phone,role=user.role,isActive=user.is_active)
    if student: old.update(isApproved=student.is_approved,groupId=student.group_id)
    if 'isApproved' in data or 'groupId' in data:
        if student is None: raise ContractAPIException('NOT_A_STUDENT',"Bu foydalanuvchi o'quvchi emas",400)
        if group_id and student.group_id != group_id:
            assert_active(group_id)
        values={column:data[key] for key,column in [('isApproved','is_approved'),('groupId','group_id')] if key in data}
        StudentProfile.objects.filter(user_id=identifier).update(**values)
        if group_id:
            record_enrollment(identifier, None, group_id)
    values={column:data[key] for key,column in [('name','name'),('phone','phone'),('role','role'),('isActive','is_active'),('telegramChatId','telegram_chat_id')] if key in data}
    if data.get('password'): values['password_hash']=hash_password(data['password'])
    if values:
        if data.get('isActive') is False and identifier == actor.id:
            raise ContractAPIException('FORBIDDEN', "O'z akkauntingizni bloklay olmaysiz", 403)
        User.objects.filter(id=identifier).update(**values, updated_at=timezone.now())
    if data.get('isActive') is False:
        RefreshToken.objects.filter(user_id=identifier).delete()
    new={key:(data[key] if data.get(key) is not None else old[key]) for key in old}
    if 'groupId' in data: new['groupId']=data['groupId']
    new['passwordChanged']=bool(data.get('password'))
    audit(actor,'user.update','user',identifier,old=old,new=new)
    return detail(actor,identifier)


def deactivate(actor,identifier):
    user=User.objects.filter(id=identifier).first()
    if user is None: raise ContractAPIException('USER_NOT_FOUND','Foydalanuvchi topilmadi',404)
    if user.role=='super_admin': raise ContractAPIException('FORBIDDEN',"Super adminni o'chirib bo'lmaydi",403)
    if identifier==actor.id: raise ContractAPIException('FORBIDDEN',"O'z akkauntingizni o'chira olmaysiz",403)
    User.objects.filter(id=identifier).update(is_active=False,updated_at=timezone.now())
    RefreshToken.objects.filter(user_id=identifier).delete()
    audit(actor,'user.deactivate','user',identifier,old=dict(isActive=True),new=dict(isActive=False))
    return dict(deactivated=True)


@api_view(['GET','POST'])
@permission_classes([Authenticated])
def users(request):
    if request.method=='POST':
        require_role(request,'admin','super_admin')
        return success(create(request.user,validate(payload(request,{'name','phone','password','role','groupId'}))),201)
    if request.user.role not in ('admin', 'super_admin', 'teacher'):
        raise ContractAPIException('FORBIDDEN', 'Ruxsat berilmagan', 403)
    q=pagination(request,{'role','groupId','search','teacherId','track','accountStatus'})
    if request.user.role == 'teacher':
        if q.get('role') and q['role'] != 'student':
            raise ContractAPIException('FORBIDDEN', "O'qituvchi faqat o'quvchilarni ko'ra oladi", 403)
        q['role'] = 'student'
    if q.get('role') and q['role'] not in ROLES: invalid('role must be one of the following values: super_admin, admin, teacher, student, parent')
    rows=User.objects.all()
    if q.get('role'): rows=rows.filter(role=q['role'])
    if q.get('groupId'):
        rows = rows.filter(id__in=member_profiles(q['groupId']).values('user_id'))
    if q.get('teacherId'):
        rows = rows.filter(id__in=active_enrollments(group__teacher_id=q['teacherId']).values('student_id'))
    if q.get('track'):
        if q['track'] not in ('IELTS', 'MULTILEVEL'):
            invalid('Invalid assessment track')
        rows = rows.filter(studentprofile__active_program=q['track'])
    account_status = q.get('accountStatus')
    if account_status:
        if account_status not in ('active', 'suspended', 'pending'):
            invalid('Invalid account status')
        rows = rows.filter(is_active=account_status != 'suspended')
        if account_status == 'pending':
            rows = rows.filter(studentprofile__is_approved=False)
    search_term = (q.get('search') or '').strip()
    if search_term and request.user.role == 'teacher' and User.objects.filter(id=search_term).exists():
        rows = rows.filter(id=search_term)
    elif search_term:
        words = [w for w in re.split(r'\s+', search_term) if w]
        for word in words:
            escaped_chars = []
            for ch in word:
                if ch in "'’‘`ʻʼʹ′":
                    escaped_chars.append("['’‘`ʻʼʹ′]?")
                else:
                    escaped_chars.append(re.escape(ch))
            pattern = "".join(escaped_chars)
            word_clean = re.sub(r"['’‘`ʻʼʹ′]", "", word)
            word_std = re.sub(r"['’‘`ʻʼʹ′]", "'", word)
            word_q = (
                Q(name__iregex=pattern)
                | Q(name__icontains=word)
                | Q(name__icontains=word_clean)
                | Q(name__icontains=word_std)
            )
            # Teachers search by name or exact user ID only: matching phone or
            # email digits would reveal the contact details masked below.
            if request.user.role != 'teacher':
                word_q |= Q(phone__icontains=word_clean) | Q(email__icontains=word)
            rows = rows.filter(word_q)
    total=rows.count();start=(q['page']-1)*q['limit']
    # List shapes omit parent children/teacher groups, unlike detail.
    from .views import _lookup_user, _user_shape
    with connection.cursor() as cursor: items=[_user_shape(_lookup_user(cursor,user.id),True) for user in rows.order_by('-created_at')[start:start+q['limit']]]
    if request.user.role == 'teacher':
        own = set(active_enrollments(group__teacher_id=request.user.id).values_list('student_id', flat=True))
        for item in items:
            if item['id'] not in own:
                item['phone'] = mask_phone(item.get('phone'))
                if item.get('email'): item['email'] = mask_email(item['email'])
    return paginated(items,q['page'],q['limit'],total)


def mask_phone(phone):
    """+998901234567 -> '+998 ** *** 45 67'. Keeps only the country code and last 4 digits."""
    if not phone: return phone
    digits = re.sub(r'\D', '', str(phone))
    if len(digits) < 4: return '***'
    prefix = '+998 ' if digits.startswith('998') else ''
    return f"{prefix}** *** {digits[-4:-2]} {digits[-2:]}"


def mask_email(email):
    local, _, domain = str(email).partition('@')
    return f"{local[:1]}***@{domain}" if domain else '***'


def delete_student_cascade(actor, identifier):
    user = User.objects.filter(id=identifier).first()
    if user is None:
        raise ContractAPIException('USER_NOT_FOUND', 'Foydalanuvchi topilmadi', 404)
    if user.role == 'super_admin':
        raise ContractAPIException('FORBIDDEN', "Super adminni o'chirib bo'lmaydi", 403)
    if identifier == actor.id:
        raise ContractAPIException('FORBIDDEN', "O'z akkauntingizni o'chira olmaysiz", 403)
    if actor.role != 'super_admin':
        raise ContractAPIException('FORBIDDEN', "Faqat super admin talabani o'chira oladi", 403)

    from apps.legacy_schema.models import (
        Answer,
        AntiCheatEvent,
        AssessmentEvaluation,
        AssessmentJob,
        Attendance,
        DesktopAuthCode,
        MockAnswer,
        MockAttempt,
        MockCheatEvent,
        MockPurchase,
        MonthlyPointsArchive,
        Notification,
        ParentStudent,
        Payment,
        PointsLog,
        RefreshToken,
        SpeechTranscript,
        StudentProfile,
        TelegramLinkToken,
        TestAttempt,
        VideoPurchase,
    )

    with transaction.atomic():
        # 1. Mock attempts and all nested assessments/evaluations/transcripts/answers/cheats
        mock_attempt_ids = list(MockAttempt.objects.filter(student_id=identifier).values_list('id', flat=True))
        if mock_attempt_ids:
            job_ids = list(AssessmentJob.objects.filter(Q(attempt_id__in=mock_attempt_ids) | Q(student_id=identifier)).values_list('id', flat=True))
            if job_ids:
                AssessmentEvaluation.objects.filter(job_id__in=job_ids).delete()
                SpeechTranscript.objects.filter(job_id__in=job_ids).delete()
                AssessmentJob.objects.filter(id__in=job_ids).delete()
            MockAnswer.objects.filter(attempt_id__in=mock_attempt_ids).delete()
            MockCheatEvent.objects.filter(attempt_id__in=mock_attempt_ids).delete()
            MockAttempt.objects.filter(id__in=mock_attempt_ids).delete()
        else:
            job_ids = list(AssessmentJob.objects.filter(student_id=identifier).values_list('id', flat=True))
            if job_ids:
                AssessmentEvaluation.objects.filter(job_id__in=job_ids).delete()
                SpeechTranscript.objects.filter(job_id__in=job_ids).delete()
                AssessmentJob.objects.filter(id__in=job_ids).delete()

        # 2. Legacy test attempts
        legacy_attempt_ids = list(TestAttempt.objects.filter(student_id=identifier).values_list('id', flat=True))
        if legacy_attempt_ids:
            Answer.objects.filter(attempt_id__in=legacy_attempt_ids).delete()
            AntiCheatEvent.objects.filter(attempt_id__in=legacy_attempt_ids).delete()
            TestAttempt.objects.filter(id__in=legacy_attempt_ids).delete()

        # 3. Attendance, Payments, Points, Monthly Archives
        Attendance.objects.filter(student_id=identifier).delete()
        Payment.objects.filter(student_id=identifier).delete()
        PointsLog.objects.filter(student_id=identifier).delete()
        MonthlyPointsArchive.objects.filter(student_id=identifier).delete()

        # 4. Parent student links
        ParentStudent.objects.filter(Q(student_id=identifier) | Q(parent_user_id=identifier)).delete()

        # 5. Purchases, notifications, tokens
        MockPurchase.objects.filter(user_id=identifier).delete()
        VideoPurchase.objects.filter(user_id=identifier).delete()
        Notification.objects.filter(user_id=identifier).delete()
        RefreshToken.objects.filter(user_id=identifier).delete()
        DesktopAuthCode.objects.filter(user_id=identifier).delete()
        TelegramLinkToken.objects.filter(user_id=identifier).delete()

        # 6. StudentProfile
        StudentProfile.objects.filter(user_id=identifier).delete()

        # 7. User record
        old_user = dict(id=user.id, name=user.name, phone=user.phone, role=user.role)
        User.objects.filter(id=identifier).delete()

    audit(actor, 'user.delete', 'user', identifier, old=old_user, new=None)
    return dict(deleted=True, id=identifier)


@api_view(['DELETE'])
@permission_classes([Authenticated])
def delete_student_view(request, student_id):
    require_role(request, 'super_admin')
    return success(delete_student_cascade(request.user, student_id))


@api_view(['GET','PATCH','PUT','DELETE'])
@permission_classes([Authenticated])
def user(request,user_id):
    if request.method=='GET': return success(detail(request.user,user_id))
    require_role(request,*(['super_admin'] if request.method=='DELETE' else ['admin','super_admin']))
    if request.method=='DELETE':
        hard = request.GET.get('hard') == 'true' or request.user.role == 'super_admin'
        if hard:
            return success(delete_student_cascade(request.user, user_id))
        return success(deactivate(request.user,user_id))
    data=validate(payload(request,{'name','phone','password','role','isActive','isApproved','groupId','telegramChatId'}),True)
    return success(update(request.user,user_id,data))


@api_view(["GET"])
@permission_classes([Authenticated])
def student_memberships(request, user_id):
    require_role(request, "admin", "super_admin")
    from .models import ClassroomArchive

    rows = active_enrollments(student_id=user_id).select_related("group__teacher").order_by("group__name", "group_id")
    archived = set(ClassroomArchive.objects.filter(group_id__in=rows.values("group_id")).values_list("group_id", flat=True))
    return success([
        {
            "groupId": row.group_id, "name": row.group.name,
            "teacherId": row.group.teacher_id,
            "teacherName": row.group.teacher.name if row.group.teacher else None,
            "startedAt": row.started_at, "source": row.source, "archived": row.group_id in archived,
        }
        for row in rows
    ])


@api_view(["GET"])
@permission_classes([Authenticated])
def student_overview(request, user_id):
    """Comprehensive student overview for admin & authorized teachers: memberships, teachers, exams, attendance, homework, vocab, payments."""
    from apps.legacy_schema.models import Attendance, MockAttempt, Payment
    from .classroom_results import assignment_attempts
    from .models import ClassroomArchive, HomeworkSubmission, UserWeakWord, VocabularyAttempt

    require_role(request, "admin", "super_admin", "teacher")
    target = User.objects.filter(id=user_id, role="student").first()
    if target is None:
        raise ContractAPIException("STUDENT_NOT_FOUND", "O'quvchi topilmadi", 404)
    if request.user.role == "teacher" and not active_enrollments(student_id=user_id, group__teacher_id=request.user.id).exists():
        raise ContractAPIException("FORBIDDEN", "Bu o'quvchi sizning guruhingizda emas", 403)

    rows = list(active_enrollments(student_id=user_id).select_related("group__teacher").order_by("group__name", "group_id"))
    archived = set(ClassroomArchive.objects.filter(group_id__in=[r.group_id for r in rows]).values_list("group_id", flat=True))
    memberships = [
        {
            "groupId": r.group_id,
            "name": r.group.name,
            "teacherId": r.group.teacher_id,
            "teacherName": r.group.teacher.name if r.group.teacher else None,
            "startedAt": r.started_at,
            "source": r.source,
            "archived": r.group_id in archived,
        }
        for r in rows
    ]
    teachers_map = {}
    for r in rows:
        if r.group.teacher_id and r.group.teacher:
            teachers_map[r.group.teacher_id] = {
                "id": r.group.teacher_id,
                "name": r.group.teacher.name,
                "groupName": r.group.name,
            }

    attempts_qs = MockAttempt.objects.filter(student_id=user_id).select_related("exam").order_by("-started_at")
    if request.user.role == "teacher":
        attempts_qs = assignment_attempts(attempts_qs, teacher_id=request.user.id, include_practice_shares=True)
    exams = [
        {
            "id": a.id,
            "examId": a.exam_id,
            "examTitle": a.exam.title if a.exam else "",
            "examType": a.exam.type if a.exam else "",
            "status": a.status,
            "mode": a.mode,
            "overallBand": a.overall_band,
            "overallScore": a.overall_score,
            "cefrLevel": a.cefr_level,
            "startedAt": a.started_at,
            "finishedAt": a.finished_at,
        }
        for a in attempts_qs[:25]
    ]

    att_qs = Attendance.objects.filter(student_id=user_id).select_related("group").order_by("-date")
    if request.user.role == "teacher":
        att_qs = att_qs.filter(group__teacher_id=request.user.id)
    att_rows = list(att_qs[:30])
    att_summary = {"present": 0, "absent": 0, "late": 0}
    for row in att_rows:
        if row.state in att_summary:
            att_summary[row.state] += 1

    hw_qs = HomeworkSubmission.objects.filter(student_id=user_id).select_related("assignment__cohort__classroom").order_by("-completed_at")
    if request.user.role == "teacher":
        hw_qs = hw_qs.filter(
            Q(assignment__cohort__classroom__teacher_id=request.user.id)
            | Q(assignment__cohort__teacher_id=request.user.id)
        )
    homework = [
        {
            "assignmentId": h.assignment_id,
            "title": h.assignment.title if h.assignment else "",
            "groupName": (h.assignment.cohort.classroom.name if h.assignment and h.assignment.cohort and h.assignment.cohort.classroom else (h.assignment.cohort.name if h.assignment and h.assignment.cohort else None)),
            "status": h.status,
            "scorePercent": h.score_percent,
            "isPassed": h.is_passed,
            "completedAt": h.completed_at,
        }
        for h in hw_qs[:25]
    ]

    vocab_qs = VocabularyAttempt.objects.filter(student_id=user_id).select_related("set").order_by("-completed_at")[:20]
    vocabulary = [
        {
            "id": v.id,
            "setId": v.set_id,
            "setTitle": v.set.title if v.set else "",
            "score": v.score,
            "totalWords": v.total_words,
            "percentage": v.percentage,
            "mode": v.mode,
            "completedAt": v.completed_at,
        }
        for v in vocab_qs
    ]
    weak_words_count = UserWeakWord.objects.filter(student_id=user_id, is_mastered=False).count()

    year = timezone.localdate().year
    payments = list(
        Payment.objects.filter(student_id=user_id, year=year)
        .order_by("month")
        .values("month", "year", "state", "amount", "note")
    )

    return success({
        "memberships": memberships,
        "teachers": list(teachers_map.values()),
        "exams": exams,
        "attendance": {
            "summary": att_summary,
            "records": [
                {"date": r.date, "state": r.state, "groupId": r.group_id, "groupName": r.group.name if r.group else None}
                for r in att_rows
            ],
        },
        "homework": homework,
        "vocabulary": {"attempts": vocabulary, "weakWordsCount": weak_words_count},
        "payments": payments,
    })


@api_view(["POST"])
@permission_classes([Authenticated])
@transaction.atomic
def bulk_users(request):
    require_role(request, "admin", "super_admin")
    data = payload(request, {"action", "studentIds", "groupId"})
    action = data.get("action")
    student_ids = data.get("studentIds")
    if action not in ("approve", "suspend", "reactivate", "add_to_group"):
        invalid("Unsupported bulk action")
    if not isinstance(student_ids, list) or not 1 <= len(student_ids) <= 100 or any(not isinstance(x, str) or not x for x in student_ids):
        invalid("studentIds must contain between 1 and 100 user IDs")

    unique_ids = sorted(set(student_ids))
    if action == "suspend" and request.user.id in unique_ids:
        raise ContractAPIException("FORBIDDEN", "O'z akkauntingizni bloklay olmaysiz", 403)

    users_qs = User.objects.select_for_update().filter(id__in=unique_ids, role="student").order_by("id")
    matched = list(users_qs)
    if len(matched) != len(unique_ids):
        raise ContractAPIException("STUDENT_NOT_FOUND", "Tanlangan o'quvchilardan biri topilmadi", 404)

    updated = 0
    if action == "approve":
        updated = StudentProfile.objects.filter(user_id__in=unique_ids).update(is_approved=True)
    elif action == "suspend":
        updated = User.objects.filter(id__in=unique_ids).update(is_active=False, updated_at=timezone.now())
        RefreshToken.objects.filter(user_id__in=unique_ids).delete()
    elif action == "reactivate":
        updated = User.objects.filter(id__in=unique_ids).update(is_active=True, updated_at=timezone.now())
    elif action == "add_to_group":
        group_id = data.get("groupId")
        if not isinstance(group_id, str) or not group_id:
            invalid("groupId is required")
        from . import groups as group_service

        group_service.get_group(group_id, lock=True)
        assert_active(group_id)
        for u in matched:
            if group_service.add_member(group_id, u, source="staff"):
                updated += 1

    audit(request.user, f"users.bulk_{action}", "user", ",".join(unique_ids[:10]), new={"count": len(unique_ids), "updated": updated, "groupId": data.get("groupId")})
    return success({"action": action, "updated": updated, "total": len(unique_ids)})
