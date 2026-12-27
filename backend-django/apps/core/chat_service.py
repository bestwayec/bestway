"""In-app Messenger domain service: auto group chats, Teacher-Student DMs, voice notes, cards, and Telegram forward."""
from __future__ import annotations

import html
from pathlib import Path
from uuid import uuid4

from django.db import IntegrityError, transaction
from django.db.models import Count, Q
from django.utils import timezone

from apps.legacy_schema.models import Group, MockAttempt, StudentProfile, User
from common.api.exceptions import ContractAPIException

from . import groups
from . import telegram_outbox
from .classroom_roster import active_enrollments, student_group_ids
from .content_media import storage_path
from .file_signatures import matches_audio_signature, read_header
from .models import (
    ChatMessage,
    ChatParticipant,
    ChatThread,
    ClassroomArchive,
    HomeworkAssignment,
    TelegramClassroomBinding,
    TelegramOutbox,
)

CHAT_ROLES = ("student", "teacher", "admin", "super_admin")
STAFF_ROLES = ("teacher", "admin", "super_admin")
ADMIN_ROLES = ("admin", "super_admin")

MAX_MESSAGE_LENGTH = 2000
MAX_VOICE_BYTES = 5 * 1024 * 1024  # 5 MB
MAX_VOICE_DURATION_SEC = 60

ALLOWED_VOICE_EXTS = {".webm", ".ogg", ".mp3", ".m4a", ".mp4"}
ALLOWED_VOICE_MIMES = {
    "audio/webm",
    "video/webm",
    "audio/ogg",
    "application/ogg",
    "audio/mpeg",
    "audio/mp3",
    "audio/mp4",
    "audio/m4a",
    "audio/x-m4a",
    "audio/aac",
}
MIME_TO_EXT = {
    "audio/webm": ".webm",
    "video/webm": ".webm",
    "audio/ogg": ".ogg",
    "application/ogg": ".ogg",
    "audio/mpeg": ".mp3",
    "audio/mp3": ".mp3",
    "audio/mp4": ".m4a",
    "audio/m4a": ".m4a",
    "audio/x-m4a": ".m4a",
}


def fail(code: str, message: str, status: int = 400):
    raise ContractAPIException(code, message, status)


def _iso(dt):
    if dt is None:
        return None
    if timezone.is_naive(dt):
        dt = timezone.make_aware(dt, timezone.utc)
    return dt.isoformat().replace("+00:00", "Z")


def assert_chat_role(actor) -> None:
    if getattr(actor, "role", None) not in CHAT_ROLES:
        fail("FORBIDDEN", "Ruxsat berilmagan", 403)


def _archived_group_ids():
    return ClassroomArchive.objects.values_list("group_id", flat=True)


def active_user_groups(actor):
    """Return QuerySet of active (non-archived) Groups accessible to `actor`."""
    assert_chat_role(actor)
    qs = Group.objects.select_related("teacher").exclude(id__in=_archived_group_ids())
    if actor.role == "teacher":
        return qs.filter(teacher_id=actor.id)
    if actor.role == "student":
        return qs.filter(id__in=student_group_ids(actor.id))
    return qs


def _direct_key(user_a_id: str, user_b_id: str) -> str:
    first, second = sorted([str(user_a_id), str(user_b_id)])
    return f"{first}:{second}"


def _teacher_has_student(teacher_id: str, student_id: str) -> bool:
    teacher_group_ids = Group.objects.filter(teacher_id=teacher_id).exclude(
        id__in=_archived_group_ids(),
    ).values_list("id", flat=True)
    return active_enrollments(group_id__in=teacher_group_ids, student_id=student_id).exists()


def _can_direct_message(actor, target: User) -> bool:
    if actor.id == target.id:
        return False
    if target.role not in CHAT_ROLES:
        return False
    if actor.role in ADMIN_ROLES:
        return True
    if actor.role == "teacher":
        if target.role in ADMIN_ROLES:
            return True
        if target.role == "student":
            return _teacher_has_student(actor.id, target.id)
        return False
    if actor.role == "student":
        if target.role == "teacher":
            return _teacher_has_student(target.id, actor.id)
        if target.role in ADMIN_ROLES:
            return False
        return False
    return False


def _direct_pair_still_allowed(actor, other: User | None) -> bool:
    if actor.role in ADMIN_ROLES:
        return True
    if other is None or not other.is_active:
        return False
    if other.role in ADMIN_ROLES:
        return True
    if actor.role == "teacher" and other.role == "student":
        return _teacher_has_student(actor.id, other.id)
    if actor.role == "student" and other.role == "teacher":
        return _teacher_has_student(other.id, actor.id)
    return False


def _ensure_participant(thread: ChatThread, user_id: str) -> ChatParticipant:
    participant = ChatParticipant.objects.filter(thread=thread, user_id=user_id).first()
    if participant is not None:
        return participant
    try:
        with transaction.atomic():
            participant, _ = ChatParticipant.objects.get_or_create(thread=thread, user_id=user_id)
            return participant
    except IntegrityError:
        return ChatParticipant.objects.get(thread=thread, user_id=user_id)


def _ensure_group_thread(group: Group) -> ChatThread:
    thread = ChatThread.objects.filter(type="group", group_id=group.id).first()
    if thread is not None:
        return thread
    try:
        with transaction.atomic():
            thread, _ = ChatThread.objects.get_or_create(
                group_id=group.id,
                defaults={"type": "group"},
            )
            return thread
    except IntegrityError:
        return ChatThread.objects.get(group_id=group.id)


def ensure_group_threads(actor) -> list[ChatThread]:
    """Ensure a 1:1 group ChatThread exists for every active group the actor belongs to."""
    user_groups = list(active_user_groups(actor).order_by("name", "id"))
    if not user_groups:
        return []
    group_ids = [g.id for g in user_groups]
    existing = {
        t.group_id: t
        for t in ChatThread.objects.filter(type="group", group_id__in=group_ids).select_related("group", "group__teacher")
    }
    threads: list[ChatThread] = []
    for g in user_groups:
        thread = existing.get(g.id)
        if thread is None:
            thread = _ensure_group_thread(g)
            thread.group = g
        threads.append(thread)

    thread_by_group = {t.group_id: t.id for t in threads if t.group_id}
    thread_ids = [t.id for t in threads]

    # Collect expected participant pairs: actor + group teacher + active enrolled students
    desired_pairs: set[tuple[str, str]] = {(tid, actor.id) for tid in thread_ids}
    for g in user_groups:
        tid = thread_by_group.get(g.id)
        if tid and g.teacher_id:
            desired_pairs.add((tid, g.teacher_id))

    for gid, sid in active_enrollments(group_id__in=group_ids).values_list("group_id", "student_id"):
        tid = thread_by_group.get(gid)
        if tid and sid:
            desired_pairs.add((tid, sid))
    for gid, uid in StudentProfile.objects.filter(group_id__in=group_ids, user__is_active=True).values_list("group_id", "user_id"):
        tid = thread_by_group.get(gid)
        if tid and uid:
            desired_pairs.add((tid, uid))

    existing_pairs = set(
        ChatParticipant.objects.filter(thread_id__in=thread_ids).values_list("thread_id", "user_id"),
    )
    missing_participants = [
        ChatParticipant(thread_id=tid, user_id=uid)
        for tid, uid in desired_pairs
        if (tid, uid) not in existing_pairs
    ]
    if missing_participants:
        ChatParticipant.objects.bulk_create(missing_participants, ignore_conflicts=True)
    return threads


def get_thread(thread_id: str) -> ChatThread:
    thread = (
        ChatThread.objects.select_related("group", "group__teacher")
        .filter(id=thread_id)
        .first()
    )
    if thread is None:
        fail("THREAD_NOT_FOUND", "Suhbat topilmadi", 404)
    return thread


def assert_thread_access(actor, thread: ChatThread, *, create_participant: bool = True) -> ChatParticipant | None:
    """Enforce strict RBAC for group and direct threads and return actor's ChatParticipant row."""
    assert_chat_role(actor)

    if thread.type == "group":
        if not thread.group_id:
            fail("THREAD_NOT_FOUND", "Guruh suhbati topilmadi", 404)
        group = thread.group or Group.objects.filter(id=thread.group_id).first()
        if group is None:
            fail("THREAD_NOT_FOUND", "Guruh topilmadi", 404)
        if actor.role == "teacher":
            if group.teacher_id != actor.id:
                fail("FORBIDDEN", "Faqat o'zingizga biriktirilgan guruh suhbatiga kira olasiz", 403)
        elif actor.role == "student":
            if group.id not in set(student_group_ids(actor.id)):
                fail("FORBIDDEN", "Faqat o'zingiz a'zo bo'lgan guruh suhbatiga kira olasiz", 403)
        # admin / super_admin have oversight
        if not create_participant and actor.role in ADMIN_ROLES:
            return ChatParticipant.objects.filter(thread=thread, user_id=actor.id).first()
        return _ensure_participant(thread, actor.id)

    # Direct thread
    if actor.role in ADMIN_ROLES:
        existing = ChatParticipant.objects.filter(thread=thread, user_id=actor.id).first()
        if existing is not None or not create_participant:
            return existing
        return _ensure_participant(thread, actor.id)

    participant = ChatParticipant.objects.filter(thread=thread, user_id=actor.id).first()
    if participant is None:
        fail("FORBIDDEN", "Bu shaxsiy suhbatga ruxsat yo'q", 403)

    other_membership = (
        ChatParticipant.objects.select_related("user")
        .filter(thread=thread)
        .exclude(user_id=actor.id)
        .first()
    )
    other_user = other_membership.user if other_membership else None
    if not _direct_pair_still_allowed(actor, other_user):
        fail("FORBIDDEN", "Bu foydalanuvchi bilan shaxsiy suhbatga ruxsat yo'q", 403)
    return participant


def _safe_href(raw: object, default: str) -> str:
    if isinstance(raw, str):
        cleaned = raw.strip()
        if cleaned.startswith("/") and not cleaned.startswith("//") and len(cleaned) <= 500:
            return cleaned
    return default


def _sanitize_card_metadata(actor, kind: str, raw_meta) -> dict:
    if not isinstance(raw_meta, dict):
        fail("VALIDATION_ERROR", "metadata must be an object", 400)

    if kind == "assignment_card":
        assignment_id = str(raw_meta.get("assignmentId") or raw_meta.get("id") or "").strip()
        title = str(raw_meta.get("title") or "").strip()
        assignment_type = str(raw_meta.get("assignmentType") or raw_meta.get("type") or "homework").strip()[:32]
        vocab_activity = str(raw_meta.get("vocabularyActivity") or "").strip()[:24]
        due_date = raw_meta.get("dueDate")
        group_id = str(raw_meta.get("groupId") or "").strip() or None
        default_href = "/homework"

        if assignment_id:
            hw = (
                HomeworkAssignment.objects.select_related("cohort", "vocabulary_set")
                .filter(id=assignment_id)
                .first()
            )
            if hw is not None:
                hw_group_id = hw.cohort.classroom_id if hw.cohort else None
                if actor.role == "teacher":
                    owns = (hw.cohort and hw.cohort.teacher_id == actor.id) or (
                        hw_group_id and Group.objects.filter(id=hw_group_id, teacher_id=actor.id).exists()
                    )
                    if not owns:
                        fail("FORBIDDEN", "Bu vazifani ulashish huquqingiz yo'q", 403)
                elif actor.role == "student":
                    enrolled = hw_group_id and active_enrollments(student_id=actor.id, group_id=hw_group_id).exists()
                    if not enrolled:
                        fail("FORBIDDEN", "Bu vazifani ulashish huquqingiz yo'q", 403)
                title = title or hw.title
                group_id = hw_group_id or group_id
                vocab_activity = vocab_activity or getattr(hw, "vocabulary_activity", "") or ""
                if getattr(hw, "deadline", None) and not due_date:
                    due_date = _iso(hw.deadline)
                if hw.vocabulary_set_id:
                    assignment_type = "vocabulary"
                    if vocab_activity == "quiz":
                        default_href = f"/vocabulary/assignment/{hw.id}"
                    elif vocab_activity in ("runner", "any"):
                        default_href = f"/vocabulary/runner?assignmentId={hw.id}"
                    else:
                        default_href = f"/vocabulary/assignment/{hw.id}"

        if not assignment_id and not title:
            fail("VALIDATION_ERROR", "assignmentId or title is required for assignment_card", 400)

        if not title:
            title = "Assignment"
        if assignment_id and assignment_type == "vocabulary" and default_href == "/homework":
            default_href = (
                f"/vocabulary/assignment/{assignment_id}"
                if vocab_activity == "quiz"
                else f"/vocabulary/runner?assignmentId={assignment_id}"
            )

        href = _safe_href(raw_meta.get("href"), default_href)
        return {
            "assignmentId": assignment_id[:255],
            "title": title[:200],
            "assignmentType": assignment_type or "homework",
            "vocabularyActivity": vocab_activity,
            "dueDate": str(due_date)[:64] if due_date else None,
            "groupId": group_id,
            "href": href,
        }

    if kind == "result_card":
        attempt_id = str(raw_meta.get("attemptId") or raw_meta.get("id") or "").strip()
        title = str(raw_meta.get("title") or raw_meta.get("examTitle") or "").strip()
        score_label = str(raw_meta.get("scoreLabel") or raw_meta.get("score") or "").strip()[:64]
        band = raw_meta.get("band")
        cefr_level = str(raw_meta.get("cefrLevel") or "").strip()[:24]
        program = str(raw_meta.get("program") or "").strip()[:24]
        student_name = str(raw_meta.get("studentName") or "").strip()[:120]
        default_href = f"/mock/attempt/{attempt_id}" if attempt_id else "/profile"

        if attempt_id:
            attempt = MockAttempt.objects.select_related("exam", "student__user").filter(id=attempt_id).first()
            if attempt is not None:
                if actor.role == "student" and attempt.student_id != actor.id:
                    fail("FORBIDDEN", "Faqat o'z natijangizni ulasha olasiz", 403)
                elif actor.role == "teacher" and not _teacher_has_student(actor.id, attempt.student_id):
                    fail("FORBIDDEN", "Faqat o'z o'quvchingiz natijasini ulasha olasiz", 403)
                title = title or (attempt.exam.title if attempt.exam else "Mock Exam")
                program = program or (getattr(attempt.exam, "type", "") or "")
                student_user = getattr(attempt.student, "user", None) if attempt.student_id else None
                student_name = student_name or (student_user.name if student_user else "")
                if band is None and attempt.overall_band is not None:
                    band = round(float(attempt.overall_band), 1)
                if not score_label:
                    if attempt.overall_band is not None:
                        score_label = f"Band {round(float(attempt.overall_band), 1)}"
                    elif attempt.overall_score is not None:
                        if program == "sat":
                            score_label = f"{int(round(float(attempt.overall_score)))} / 1600"
                        else:
                            score_label = str(round(float(attempt.overall_score), 1))
                if not cefr_level and getattr(attempt, "cefr_level", None):
                    cefr_level = str(attempt.cefr_level)

        if not attempt_id and not title:
            fail("VALIDATION_ERROR", "attemptId or title is required for result_card", 400)

        href = _safe_href(raw_meta.get("href"), default_href)
        return {
            "attemptId": attempt_id[:255],
            "title": (title or "Exam Result")[:200],
            "scoreLabel": score_label,
            "band": float(band) if isinstance(band, (int, float)) else None,
            "cefrLevel": cefr_level,
            "program": program,
            "studentName": student_name,
            "href": href,
        }

    return {}


def can_delete_message(actor, msg: ChatMessage) -> bool:
    """Return True when `actor` owns the message or moderates its group thread."""
    if actor is None or getattr(actor, "role", None) not in CHAT_ROLES:
        return False
    if msg.deleted_at is not None:
        return False
    if msg.sender_id == actor.id:
        return True
    if actor.role in ADMIN_ROLES:
        return True
    if actor.role == "teacher" and msg.thread.type == "group" and msg.thread.group_id:
        group = msg.thread.group or Group.objects.filter(id=msg.thread.group_id).first()
        return bool(group and group.teacher_id == actor.id)
    return False


def serialize_message(
    msg: ChatMessage,
    *,
    actor_id: str | None = None,
    sender=None,
    can_delete: bool | None = None,
) -> dict:
    resolved_sender = sender if sender is not None else getattr(msg, "sender", None)
    meta = msg.metadata if isinstance(msg.metadata, dict) else {}
    effective_can_delete = (
        bool(can_delete)
        if can_delete is not None
        else bool(actor_id and msg.sender_id == actor_id and msg.deleted_at is None)
    )
    return {
        "id": msg.id,
        "threadId": msg.thread_id,
        "senderId": msg.sender_id,
        "senderName": getattr(resolved_sender, "name", "") if resolved_sender else "",
        "senderRole": getattr(resolved_sender, "role", "") if resolved_sender else "",
        "isOwn": bool(actor_id and msg.sender_id == actor_id),
        "canDelete": effective_can_delete,
        "kind": msg.kind,
        "body": "" if msg.deleted_at else (msg.body or ""),
        "audioUrl": msg.audio_url if (msg.kind == "voice" and not msg.deleted_at) else None,
        "audioDurationSec": msg.audio_duration_sec if msg.kind == "voice" else None,
        "metadata": {} if msg.deleted_at else meta,
        "telegramForwardedAt": meta.get("telegramForwardedAt"),
        "telegramChatTitle": meta.get("telegramChatTitle"),
        "createdAt": _iso(msg.created_at),
        "editedAt": _iso(msg.edited_at),
        "deletedAt": _iso(msg.deleted_at),
    }


def _last_message_preview(msg: ChatMessage | None) -> dict | None:
    if msg is None:
        return None
    meta = msg.metadata if isinstance(msg.metadata, dict) else {}
    text = (msg.body or "").strip()
    if msg.kind == "voice":
        preview = text or f"Voice note ({msg.audio_duration_sec or 0}s)"
    elif msg.kind == "assignment_card":
        preview = str(meta.get("title") or text or "Assignment")
    elif msg.kind == "result_card":
        preview = str(meta.get("title") or text or "Exam result")
    else:
        preview = text
    sender = getattr(msg, "sender", None)
    return {
        "id": msg.id,
        "kind": msg.kind,
        "senderId": msg.sender_id,
        "senderName": sender.name if sender else "",
        "preview": preview[:120],
        "createdAt": _iso(msg.created_at),
    }


def _unread_counts_by_thread(actor_id: str, thread_ids: list[str]) -> dict[str, int]:
    if not thread_ids:
        return {}
    participants = {
        p.thread_id: p.last_read_at
        for p in ChatParticipant.objects.filter(user_id=actor_id, thread_id__in=thread_ids)
    }
    counts: dict[str, int] = {tid: 0 for tid in thread_ids}
    # Partition into threads with no watermark (count all non-self messages in 1 query)
    # and threads with a watermark (single query filtered per thread).
    unread_all_ids = [tid for tid in thread_ids if participants.get(tid) is None]
    if unread_all_ids:
        rows = (
            ChatMessage.objects.filter(
                thread_id__in=unread_all_ids,
                deleted_at__isnull=True,
            )
            .exclude(sender_id=actor_id)
            .values("thread_id")
            .annotate(total=Count("id"))
        )
        for row in rows:
            counts[row["thread_id"]] = int(row["total"])

    watermarked = [(tid, participants[tid]) for tid in thread_ids if participants.get(tid) is not None]
    if watermarked:
        q = Q()
        for tid, last_read in watermarked:
            q |= Q(thread_id=tid, created_at__gt=last_read)
        rows = (
            ChatMessage.objects.filter(q, deleted_at__isnull=True)
            .exclude(sender_id=actor_id)
            .values("thread_id")
            .annotate(total=Count("id"))
        )
        for row in rows:
            counts[row["thread_id"]] = int(row["total"])
    return counts


def _accessible_threads_for_actor(actor) -> list[ChatThread]:
    group_threads = ensure_group_threads(actor)
    if actor.role in ADMIN_ROLES:
        direct_threads = list(
            ChatThread.objects.filter(type="direct")
            .prefetch_related("memberships__user")
            .order_by("-last_message_at", "-created_at")[:150]
        )
    else:
        my_direct_ids = list(
            ChatParticipant.objects.filter(user_id=actor.id, thread__type="direct")
            .values_list("thread_id", flat=True)
        )
        raw_directs = list(
            ChatThread.objects.filter(id__in=my_direct_ids)
            .prefetch_related("memberships__user")
            .order_by("-last_message_at", "-created_at")
        )
        direct_threads = []
        for t in raw_directs:
            other = next((m.user for m in t.memberships.all() if m.user_id != actor.id), None)
            if _direct_pair_still_allowed(actor, other):
                direct_threads.append(t)

    return group_threads + direct_threads


def _serialize_threads(actor, threads: list[ChatThread]) -> list[dict]:
    if not threads:
        return []
    thread_ids = [t.id for t in threads]
    group_ids = [t.group_id for t in threads if t.type == "group" and t.group_id]

    unread_map = _unread_counts_by_thread(actor.id, thread_ids)

    # Latest non-deleted message per thread (PostgreSQL DISTINCT ON — avoids full message history scan)
    latest_by_thread: dict[str, ChatMessage] = {
        msg.thread_id: msg
        for msg in (
            ChatMessage.objects.filter(thread_id__in=thread_ids, deleted_at__isnull=True)
            .select_related("sender")
            .order_by("thread_id", "-created_at", "-id")
            .distinct("thread_id")
        )
    }

    bindings: dict[str, TelegramClassroomBinding] = {}
    group_member_ids: dict[str, set[str]] = {gid: set() for gid in group_ids}
    group_thread_ids = [t.id for t in threads if t.type == "group"]
    thread_admin_ids: dict[str, set[str]] = {tid: set() for tid in group_thread_ids}
    if group_ids:
        for b in TelegramClassroomBinding.objects.filter(
            group_id__in=group_ids,
            is_active=True,
            bot_can_post=True,
            verified_telegram_id__isnull=False,
        ):
            bindings[b.group_id] = b
        for gid, sid in (
            active_enrollments(group_id__in=group_ids, student__is_active=True)
            .values_list("group_id", "student_id")
        ):
            if gid in group_member_ids and sid:
                group_member_ids[gid].add(sid)
        for gid, uid in (
            StudentProfile.objects.filter(group_id__in=group_ids, user__is_active=True)
            .values_list("group_id", "user_id")
        ):
            if gid in group_member_ids and uid:
                group_member_ids[gid].add(uid)
        for tid, uid in (
            ChatParticipant.objects.filter(
                thread_id__in=group_thread_ids,
                user__role__in=ADMIN_ROLES,
                user__is_active=True,
            ).values_list("thread_id", "user_id")
        ):
            if tid in thread_admin_ids and uid:
                thread_admin_ids[tid].add(uid)

    # Direct thread participants map
    direct_ids = [t.id for t in threads if t.type == "direct"]
    direct_members: dict[str, list[User]] = {}
    if direct_ids:
        for m in ChatParticipant.objects.filter(thread_id__in=direct_ids).select_related("user"):
            direct_members.setdefault(m.thread_id, []).append(m.user)

    items: list[dict] = []
    for t in threads:
        last_msg = latest_by_thread.get(t.id)
        if t.type == "group":
            grp = t.group
            binding = bindings.get(t.group_id) if t.group_id else None
            teacher_name = grp.teacher.name if (grp and grp.teacher_id and getattr(grp, "teacher", None)) else ""
            members_set = set(group_member_ids.get(t.group_id, set())) | set(thread_admin_ids.get(t.id, set()))
            if grp and grp.teacher_id:
                members_set.add(grp.teacher_id)
            items.append({
                "id": t.id,
                "type": "group",
                "title": grp.name if grp else "Group",
                "subtitle": teacher_name,
                "groupId": t.group_id,
                "teacherId": grp.teacher_id if grp else None,
                "memberCount": len(members_set),
                "telegramBound": binding is not None,
                "telegramChatTitle": binding.chat_title if binding else "",
                "peer": None,
                "unreadCount": unread_map.get(t.id, 0),
                "lastMessage": _last_message_preview(last_msg),
                "lastMessageAt": _iso(t.last_message_at or (last_msg.created_at if last_msg else None)),
                "createdAt": _iso(t.created_at),
            })
        else:
            users = direct_members.get(t.id, [])
            peer = next((u for u in users if u.id != actor.id), users[0] if users else None)
            title = peer.name if peer else "Direct Message"
            if actor.role in ADMIN_ROLES and all(u.id != actor.id for u in users) and len(users) >= 2:
                title = f"{users[0].name} ↔ {users[1].name}"
            items.append({
                "id": t.id,
                "type": "direct",
                "title": title,
                "subtitle": peer.role if peer else "",
                "groupId": None,
                "teacherId": None,
                "memberCount": len(users),
                "telegramBound": False,
                "telegramChatTitle": "",
                "peer": (
                    {"id": peer.id, "name": peer.name, "role": peer.role}
                    if peer
                    else None
                ),
                "unreadCount": unread_map.get(t.id, 0),
                "lastMessage": _last_message_preview(last_msg),
                "lastMessageAt": _iso(t.last_message_at or (last_msg.created_at if last_msg else None)),
                "createdAt": _iso(t.created_at),
            })

    items.sort(
        key=lambda item: (item["lastMessageAt"] or "", item["createdAt"] or ""),
        reverse=True,
    )
    return items


def list_threads(actor, *, thread_type: str | None = None, search: str = "") -> list[dict]:
    threads = _accessible_threads_for_actor(actor)
    if thread_type in ("group", "direct"):
        threads = [t for t in threads if t.type == thread_type]
    serialized = _serialize_threads(actor, threads)
    q = (search or "").strip().lower()
    if q:
        serialized = [
            item
            for item in serialized
            if q in (item["title"] or "").lower()
            or q in (item["subtitle"] or "").lower()
            or q in ((item["lastMessage"] or {}).get("preview") or "").lower()
        ]
    return serialized


def get_unread_count(actor) -> dict:
    threads = _accessible_threads_for_actor(actor)
    if not threads:
        return {"totalUnread": 0, "groupUnread": 0, "directUnread": 0}
    unread_map = _unread_counts_by_thread(actor.id, [t.id for t in threads])
    group_unread = sum(unread_map.get(t.id, 0) for t in threads if t.type == "group")
    direct_unread = sum(unread_map.get(t.id, 0) for t in threads if t.type == "direct")
    return {
        "totalUnread": group_unread + direct_unread,
        "groupUnread": group_unread,
        "directUnread": direct_unread,
    }


def open_direct_thread(actor, target_user_id: str) -> dict:
    assert_chat_role(actor)
    target_id = str(target_user_id or "").strip()
    if not target_id:
        fail("VALIDATION_ERROR", "targetUserId is required", 400)
    if target_id == actor.id:
        fail("VALIDATION_ERROR", "O'zingiz bilan shaxsiy suhbat ochib bo'lmaydi", 400)

    target = User.objects.filter(id=target_id, is_active=True).first()
    if target is None:
        fail("USER_NOT_FOUND", "Foydalanuvchi topilmadi", 404)
    if not _can_direct_message(actor, target):
        fail("FORBIDDEN", "Bu foydalanuvchi bilan shaxsiy suhbat ochishga ruxsat yo'q", 403)

    key = _direct_key(actor.id, target.id)
    thread = ChatThread.objects.filter(direct_key=key).first()
    if thread is None:
        try:
            with transaction.atomic():
                thread, _ = ChatThread.objects.get_or_create(
                    direct_key=key,
                    defaults={"type": "direct"},
                )
        except IntegrityError:
            thread = ChatThread.objects.get(direct_key=key)

    _ensure_participant(thread, actor.id)
    _ensure_participant(thread, target.id)
    return _serialize_threads(actor, [thread])[0]


def list_messages(
    actor,
    thread_id: str,
    *,
    before: str | None = None,
    after: str | None = None,
    limit: int = 30,
) -> dict:
    thread = get_thread(thread_id)
    assert_thread_access(actor, thread, create_participant=False)
    limit = max(1, min(int(limit or 30), 100))

    qs = ChatMessage.objects.filter(thread=thread, deleted_at__isnull=True).select_related("sender")

    if after:
        anchor = ChatMessage.objects.filter(thread=thread, id=after).first()
        if anchor is not None:
            rows = list(
                qs.filter(
                    Q(created_at__gt=anchor.created_at)
                    | Q(created_at=anchor.created_at, id__gt=anchor.id)
                ).order_by("created_at", "id")[:limit]
            )
        else:
            rows = []
        has_more = False
        next_cursor = None
    else:
        if before:
            anchor = ChatMessage.objects.filter(thread=thread, id=before).first()
            if anchor is not None:
                qs = qs.filter(
                    Q(created_at__lt=anchor.created_at)
                    | Q(created_at=anchor.created_at, id__lt=anchor.id)
                )
        fetched = list(qs.order_by("-created_at", "-id")[: limit + 1])
        has_more = len(fetched) > limit
        rows = list(reversed(fetched[:limit]))
        next_cursor = rows[0].id if (has_more and rows) else None

    thread_payload = _serialize_threads(actor, [thread])[0]
    can_moderate = (actor.role in ADMIN_ROLES) or (
        thread.type == "group"
        and actor.role == "teacher"
        and thread.group is not None
        and thread.group.teacher_id == actor.id
    )
    return {
        "thread": thread_payload,
        "messages": [
            serialize_message(m, actor_id=actor.id, can_delete=(can_moderate or m.sender_id == actor.id))
            for m in rows
        ],
        "hasMore": has_more,
        "nextCursor": next_cursor,
        "latestMessageId": rows[-1].id if rows else None,
    }


def mark_read(actor, thread_id: str) -> dict:
    thread = get_thread(thread_id)
    participant = assert_thread_access(actor, thread, create_participant=False)
    now = timezone.now()
    if participant is None:
        return {
            "threadId": thread.id,
            "lastReadAt": _iso(now),
            "unreadCount": 0,
        }
    latest = (
        ChatMessage.objects.filter(thread=thread, deleted_at__isnull=True)
        .order_by("-created_at")
        .values_list("created_at", flat=True)
        .first()
    )
    watermark = max(now, latest) if latest else now
    if participant.last_read_at is None or watermark > participant.last_read_at:
        participant.last_read_at = watermark
        participant.save(update_fields=["last_read_at"])
    return {
        "threadId": thread.id,
        "lastReadAt": _iso(participant.last_read_at),
        "unreadCount": 0,
    }


@transaction.atomic
def send_message(
    actor,
    thread_id: str,
    *,
    kind: str = "text",
    body: str = "",
    metadata=None,
) -> dict:
    thread = get_thread(thread_id)
    participant = assert_thread_access(actor, thread)

    kind = str(kind or "text").strip()
    if kind not in ("text", "result_card", "assignment_card"):
        fail("VALIDATION_ERROR", "kind must be text, result_card, or assignment_card", 400)

    if body is None:
        body = ""
    if not isinstance(body, str):
        fail("VALIDATION_ERROR", "body must be a string", 400)
    clean_body = body.strip()
    if len(clean_body) > MAX_MESSAGE_LENGTH:
        fail("VALIDATION_ERROR", f"Xabar {MAX_MESSAGE_LENGTH} belgidan oshmasligi kerak", 400)

    clean_meta: dict = {}
    if kind == "text":
        if not clean_body:
            fail("VALIDATION_ERROR", "Xabar matni bo'sh bo'lishi mumkin emas", 400)
    else:
        clean_meta = _sanitize_card_metadata(actor, kind, metadata)

    msg = ChatMessage.objects.create(
        thread=thread,
        sender_id=actor.id,
        kind=kind,
        body=clean_body,
        metadata=clean_meta,
    )
    ChatThread.objects.filter(pk=thread.pk).update(last_message_at=msg.created_at)
    participant.last_read_at = msg.created_at
    participant.save(update_fields=["last_read_at"])
    return serialize_message(msg, actor_id=actor.id, sender=actor, can_delete=True)


def delete_message(actor, message_id: str) -> dict:
    """Soft-delete a message (sender or group teacher/admin) and recompute thread last-message metadata."""
    assert_chat_role(actor)
    msg = (
        ChatMessage.objects.select_related("thread", "thread__group")
        .filter(id=message_id, deleted_at__isnull=True)
        .first()
    )
    if msg is None:
        fail("MESSAGE_NOT_FOUND", "Xabar topilmadi", 404)

    # Verify caller belongs to (or oversees) this thread; strangers receive 403.
    assert_thread_access(actor, msg.thread)

    if not can_delete_message(actor, msg):
        fail(
            "FORBIDDEN",
            "Faqat o'z xabaringizni yoki o'zingiz boshqaradigan guruh xabarini o'chira olasiz",
            403,
        )

    now = timezone.now()
    with transaction.atomic():
        msg.deleted_at = now
        msg.save(update_fields=["deleted_at"])
        latest_remaining = (
            ChatMessage.objects.select_related("sender")
            .filter(thread_id=msg.thread_id, deleted_at__isnull=True)
            .order_by("-created_at", "-id")
            .first()
        )
        new_last_at = latest_remaining.created_at if latest_remaining else None
        ChatThread.objects.filter(pk=msg.thread_id).update(last_message_at=new_last_at)

    return {
        "deleted": True,
        "messageId": msg.id,
        "threadId": msg.thread_id,
        "deletedAt": _iso(now),
        "lastMessage": _last_message_preview(latest_remaining),
        "lastMessageAt": _iso(new_last_at),
    }


def _validate_voice_upload(audio_file, duration_sec):
    if audio_file is None:
        fail("NO_FILE", "Audio fayl yuklanmadi", 400)

    size = getattr(audio_file, "size", None)
    if size is not None and size > MAX_VOICE_BYTES:
        fail("PAYLOAD_TOO_LARGE", "Audio hajmi 5 MB dan oshmasligi kerak", 413)
    if size is not None and size <= 0:
        fail("INVALID_FILE", "Audio fayl bo'sh", 400)

    parsed_duration = None
    if duration_sec is not None and str(duration_sec).strip() != "":
        try:
            numeric = float(duration_sec)
        except (TypeError, ValueError):
            fail("VALIDATION_ERROR", "durationSec raqam bo'lishi kerak", 400)
        if numeric <= 0:
            fail("VALIDATION_ERROR", "durationSec 0 dan katta bo'lishi kerak", 400)
        if numeric > MAX_VOICE_DURATION_SEC:
            fail("VOICE_TOO_LONG", "Ovozli xabar 60 soniyadan oshmasligi kerak", 400)
        parsed_duration = max(1, min(MAX_VOICE_DURATION_SEC, int(round(numeric))))

    raw_name = getattr(audio_file, "name", "") or ""
    ext = Path(raw_name).suffix.lower()
    raw_mime = (getattr(audio_file, "content_type", "") or "").lower().split(";")[0].strip()

    if not ext and raw_mime in MIME_TO_EXT:
        ext = MIME_TO_EXT[raw_mime]
    if ext == ".oga":
        ext = ".ogg"

    if ext not in ALLOWED_VOICE_EXTS:
        fail("INVALID_AUDIO_FORMAT", "Faqat WebM, OGG, MP3 yoki M4A audio qabul qilinadi", 400)
    if raw_mime and raw_mime not in ALLOWED_VOICE_MIMES and raw_mime != "application/octet-stream":
        fail("INVALID_AUDIO_FORMAT", "Faqat WebM, OGG, MP3 yoki M4A audio qabul qilinadi", 400)

    header = read_header(audio_file, 32)
    try:
        audio_file.seek(0)
    except Exception:
        pass

    if not header or not matches_audio_signature(header, ext):
        fail("INVALID_AUDIO_FORMAT", "Audio fayl imzosi noto'g'ri (WebM/OGG/MP3/M4A talab qilinadi)", 400)

    # Extra container sanity: reject WAV/RIFF disguised as mp3/webm/ogg/m4a
    if len(header) >= 12 and header[:4] == b"RIFF" and header[8:12] == b"WAVE":
        fail("INVALID_AUDIO_FORMAT", "Faqat WebM, OGG, MP3 yoki M4A audio qabul qilinadi", 400)

    return ext, parsed_duration


def upload_voice_note(actor, thread_id: str, audio_file, *, duration_sec=None, body: str = "") -> dict:
    thread = get_thread(thread_id)
    participant = assert_thread_access(actor, thread)
    ext, parsed_duration = _validate_voice_upload(audio_file, duration_sec)

    caption = (body or "").strip() if isinstance(body, str) else ""
    if len(caption) > 500:
        fail("VALIDATION_ERROR", "Izoh 500 belgidan oshmasligi kerak", 400)

    msg_id = str(uuid4())
    rel_key = f"private/chat_voice/{thread.id}/{msg_id}{ext}"
    target = storage_path(rel_key)
    target.parent.mkdir(parents=True, exist_ok=True)

    try:
        audio_file.seek(0)
    except Exception:
        pass

    written = 0
    try:
        with target.open("wb") as out:
            for chunk in audio_file.chunks():
                written += len(chunk)
                if written > MAX_VOICE_BYTES:
                    raise ContractAPIException("PAYLOAD_TOO_LARGE", "Audio hajmi 5 MB dan oshmasligi kerak", 413)
                out.write(chunk)
        if written == 0:
            raise ContractAPIException("INVALID_FILE", "Audio fayl bo'sh", 400)
    except Exception:
        try:
            target.unlink(missing_ok=True)
        except OSError:
            pass
        raise

    audio_url = f"/v1/chat/messages/{msg_id}/audio"
    with transaction.atomic():
        msg = ChatMessage.objects.create(
            id=msg_id,
            thread=thread,
            sender_id=actor.id,
            kind="voice",
            body=caption,
            audio_key=rel_key,
            audio_url=audio_url,
            audio_duration_sec=parsed_duration,
            metadata={"sizeBytes": written, "format": ext.lstrip(".")},
        )
        ChatThread.objects.filter(pk=thread.pk).update(last_message_at=msg.created_at)
        participant.last_read_at = msg.created_at
        participant.save(update_fields=["last_read_at"])
    return serialize_message(msg, actor_id=actor.id, sender=actor)


def get_voice_audio_path(actor, message_id: str) -> Path:
    msg = ChatMessage.objects.select_related("thread", "thread__group").filter(
        id=message_id,
        kind="voice",
        deleted_at__isnull=True,
    ).first()
    if msg is None:
        fail("MESSAGE_NOT_FOUND", "Ovozli xabar topilmadi", 404)
    assert_thread_access(actor, msg.thread)
    if not msg.audio_key:
        fail("FILE_NOT_FOUND", "Audio fayl topilmadi", 404)
    path = storage_path(msg.audio_key)
    if not path.is_file() or not path.stat().st_size:
        fail("FILE_NOT_FOUND", "Audio fayl topilmadi", 404)
    return path


def _format_telegram_forward_html(group: Group, msg: ChatMessage) -> str:
    sender_name = msg.sender.name if getattr(msg, "sender", None) else "Teacher"
    lines = [
        f"<b>💬 {html.escape(group.name)}</b>",
        f"<i>{html.escape(sender_name)}</i>",
        "",
    ]
    meta = msg.metadata if isinstance(msg.metadata, dict) else {}
    if msg.kind == "voice":
        dur = msg.audio_duration_sec or 0
        lines.append(f"🎙 <b>Voice note</b> ({dur}s)")
        if msg.body:
            lines.append(html.escape(msg.body))
    elif msg.kind == "assignment_card":
        title = str(meta.get("title") or "Assignment")
        lines.append(f"📚 <b>{html.escape(title)}</b>")
        if meta.get("dueDate"):
            lines.append(f"🗓 {html.escape(str(meta['dueDate'])[:16])}")
        if msg.body:
            lines.append(html.escape(msg.body))
    elif msg.kind == "result_card":
        title = str(meta.get("title") or "Exam Result")
        score = str(meta.get("scoreLabel") or "")
        lines.append(f"🏆 <b>{html.escape(title)}</b>")
        if score:
            lines.append(f"📊 {html.escape(score)}")
        if msg.body:
            lines.append(html.escape(msg.body))
    else:
        lines.append(html.escape(msg.body or ""))
    return "\n".join(lines)[: telegram_outbox.MAX_TEXT]


def forward_to_telegram(actor, message_id: str) -> dict:
    assert_chat_role(actor)
    if actor.role not in STAFF_ROLES:
        fail("FORBIDDEN", "Faqat o'qituvchi yoki admin Telegram guruhiga yubora oladi", 403)

    msg = (
        ChatMessage.objects.select_related("thread", "thread__group", "sender")
        .filter(id=message_id, deleted_at__isnull=True)
        .first()
    )
    if msg is None:
        fail("MESSAGE_NOT_FOUND", "Xabar topilmadi", 404)
    if msg.thread.type != "group" or not msg.thread.group_id:
        fail("GROUP_THREAD_REQUIRED", "Faqat guruh suhbatidagi xabarlar Telegramga yuboriladi", 400)

    group = msg.thread.group or groups.get_group(msg.thread.group_id)
    groups.assert_manages_group(actor, group)

    binding = TelegramClassroomBinding.objects.filter(
        group_id=group.id,
        is_active=True,
        bot_can_post=True,
        verified_telegram_id__isnull=False,
    ).first()
    if binding is None:
        fail("TELEGRAM_GROUP_NOT_LINKED", "Bu guruhga Telegram guruhi bog'lanmagan", 409)

    dedupe_key = f"chat_forward:{msg.id}:{binding.chat_id}"
    formatted_html = _format_telegram_forward_html(group, msg)

    row = telegram_outbox.enqueue(
        actor.id,
        "announcements",
        dedupe_key,
        formatted_html,
        group_id=group.id,
        chat_id_override=binding.chat_id,
    )
    now_iso = _iso(timezone.now())
    if row is None:
        existing = TelegramOutbox.objects.filter(dedupe_key=dedupe_key).first()
        if existing is not None:
            return {
                "messageId": msg.id,
                "forwarded": True,
                "alreadyForwarded": True,
                "outboxId": existing.id,
                "chatTitle": binding.chat_title or "",
                "forwardedAt": (msg.metadata or {}).get("telegramForwardedAt") or _iso(existing.created_at),
            }
        fail("TELEGRAM_GROUP_NOT_LINKED", "Telegram guruhiga yuborib bo'lmadi", 409)

    meta = dict(msg.metadata) if isinstance(msg.metadata, dict) else {}
    meta["telegramForwardedAt"] = now_iso
    meta["telegramChatTitle"] = binding.chat_title or ""
    msg.metadata = meta
    msg.save(update_fields=["metadata"])

    return {
        "messageId": msg.id,
        "forwarded": True,
        "alreadyForwarded": False,
        "outboxId": row.id,
        "chatTitle": binding.chat_title or "",
        "forwardedAt": now_iso,
    }


def list_contacts(actor, *, search: str = "") -> list[dict]:
    """Return RBAC-scoped list of users `actor` is allowed to start a DM with."""
    assert_chat_role(actor)
    q = (search or "").strip().lower()
    contacts_by_id: dict[str, dict] = {}

    if actor.role == "teacher":
        teacher_groups = list(active_user_groups(actor))
        group_map = {g.id: g.name for g in teacher_groups}
        enrollments = (
            active_enrollments(group_id__in=list(group_map.keys()))
            .select_related("student")
            .order_by("student__name")
        )
        for enr in enrollments:
            st = enr.student
            if not st or not st.is_active:
                continue
            entry = contacts_by_id.setdefault(
                st.id,
                {"id": st.id, "name": st.name, "role": st.role, "groups": []},
            )
            gname = group_map.get(enr.group_id)
            if gname and gname not in entry["groups"]:
                entry["groups"].append(gname)

    elif actor.role == "student":
        student_groups = list(active_user_groups(actor))
        for g in student_groups:
            teacher = g.teacher
            if not teacher or not teacher.is_active:
                continue
            entry = contacts_by_id.setdefault(
                teacher.id,
                {"id": teacher.id, "name": teacher.name, "role": teacher.role, "groups": []},
            )
            if g.name not in entry["groups"]:
                entry["groups"].append(g.name)

    else:
        # admin / super_admin
        users = (
            User.objects.filter(is_active=True, role__in=CHAT_ROLES)
            .exclude(id=actor.id)
            .order_by("name")[:120]
        )
        for u in users:
            contacts_by_id[u.id] = {"id": u.id, "name": u.name, "role": u.role, "groups": []}

    items = list(contacts_by_id.values())
    if q:
        items = [
            c
            for c in items
            if q in (c["name"] or "").lower()
            or any(q in g.lower() for g in c["groups"])
        ]
    items.sort(key=lambda c: (c["name"] or "").lower())
    return items[:100]


def list_shareables(actor, *, thread_id: str | None = None) -> dict:
    """Return recent RBAC-scoped assignments and exam results the user can share as clickable cards."""
    assert_chat_role(actor)
    group_filter_ids: list[str] | None = None
    student_filter_ids: list[str] | None = None

    own_teacher_group_ids: set[str] | None = None
    if actor.role == "teacher":
        own_teacher_group_ids = set(active_user_groups(actor).values_list("id", flat=True))

    if thread_id:
        thread = get_thread(thread_id)
        assert_thread_access(actor, thread)
        if thread.type == "group" and thread.group_id:
            group_filter_ids = [thread.group_id]
            student_filter_ids = list(
                active_enrollments(group_id=thread.group_id).values_list("student_id", flat=True)
            )
        elif thread.type == "direct":
            other = (
                ChatParticipant.objects.select_related("user")
                .filter(thread=thread)
                .exclude(user_id=actor.id)
                .first()
            )
            if other and other.user.role == "student":
                student_filter_ids = [other.user_id]
                student_groups = list(
                    active_enrollments(student_id=other.user_id).values_list("group_id", flat=True)
                )
                if own_teacher_group_ids is not None:
                    # Teachers may only see assignments for groups they actually manage.
                    group_filter_ids = [gid for gid in student_groups if gid in own_teacher_group_ids]
                else:
                    group_filter_ids = student_groups

    if group_filter_ids is None:
        group_filter_ids = (
            list(own_teacher_group_ids)
            if own_teacher_group_ids is not None
            else list(active_user_groups(actor).values_list("id", flat=True))
        )

    # Assignments
    assignments_qs = HomeworkAssignment.objects.select_related("cohort", "vocabulary_set").order_by("-created_at")
    if actor.role == "teacher":
        # Scope strictly to this teacher's managed groups (and if thread-scoped, only matching groups/cohorts).
        if thread_id:
            assignments_qs = assignments_qs.filter(
                Q(cohort__classroom_id__in=group_filter_ids)
                | Q(cohort__teacher_id=actor.id, cohort__classroom_id__in=group_filter_ids)
            )
        else:
            assignments_qs = assignments_qs.filter(
                Q(cohort__teacher_id=actor.id) | Q(cohort__classroom_id__in=group_filter_ids)
            )
    elif actor.role == "student":
        assignments_qs = assignments_qs.filter(cohort__classroom_id__in=group_filter_ids)
    elif group_filter_ids:
        assignments_qs = assignments_qs.filter(cohort__classroom_id__in=group_filter_ids)

    assignments = []
    for hw in assignments_qs[:15]:
        is_vocab = bool(hw.vocabulary_set_id)
        activity = getattr(hw, "vocabulary_activity", "") or ""
        if is_vocab:
            href = (
                f"/vocabulary/assignment/{hw.id}"
                if activity == "quiz"
                else f"/vocabulary/runner?assignmentId={hw.id}"
            )
        else:
            href = "/homework"
        assignments.append({
            "assignmentId": hw.id,
            "title": hw.title,
            "assignmentType": "vocabulary" if is_vocab else "homework",
            "vocabularyActivity": activity,
            "dueDate": _iso(getattr(hw, "deadline", None)),
            "groupId": hw.cohort.classroom_id if hw.cohort else None,
            "href": href,
        })

    # Completed exam results
    attempts_qs = (
        MockAttempt.objects.select_related("exam", "student__user")
        .filter(status="completed")
        .order_by("-finished_at", "-started_at")
    )
    if actor.role == "student":
        attempts_qs = attempts_qs.filter(student_id=actor.id)
    elif actor.role == "teacher":
        if student_filter_ids is not None:
            attempts_qs = attempts_qs.filter(student_id__in=student_filter_ids)
        else:
            all_students = active_enrollments(group_id__in=group_filter_ids).values_list("student_id", flat=True)
            attempts_qs = attempts_qs.filter(student_id__in=all_students)
    elif student_filter_ids is not None:
        attempts_qs = attempts_qs.filter(student_id__in=student_filter_ids)

    results = []
    for att in attempts_qs[:15]:
        score_label = ""
        band = None
        exam_program = str(getattr(att.exam, "type", "") or "")
        if att.overall_band is not None:
            band = round(float(att.overall_band), 1)
            score_label = f"Band {band}"
        elif att.overall_score is not None:
            if exam_program == "sat":
                score_label = f"{int(round(float(att.overall_score)))} / 1600"
            else:
                score_label = str(round(float(att.overall_score), 1))
        student_user = getattr(att.student, "user", None) if att.student_id else None
        results.append({
            "attemptId": att.id,
            "title": att.exam.title if att.exam else "Mock Exam",
            "scoreLabel": score_label,
            "band": band,
            "cefrLevel": str(getattr(att, "cefr_level", "") or ""),
            "program": exam_program,
            "studentName": student_user.name if student_user else "",
            "href": f"/mock/attempt/{att.id}",
        })

    return {"assignments": assignments, "results": results}
