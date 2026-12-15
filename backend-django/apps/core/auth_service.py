"""Authentication operations over the Prisma-owned PostgreSQL schema."""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import secrets
import uuid
from datetime import timedelta

from django.conf import settings
from django.db import OperationalError, connection, transaction
from django.utils import timezone

from common.api.exceptions import ContractAPIException
from common.auth.jwt import (
    base64url_random,
    issue_access,
    new_family,
    new_refresh,
    token_hash,
)
from common.auth.passwords import hash_password, needs_rehash, verify_password

from .phone_utils import phone_lookup_variants

DUMMY_HASH = b"$2a$10$S0DkiNylcFUhAIuwhOeOz.jS/i48bFSlu6E0mrcE/jVrZ9Ph9i6Zy"
LINK_CHARS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"


def db_now():
    """Prisma stores timestamp-without-time-zone values in this legacy schema."""
    return timezone.now().replace(tzinfo=None)


def public(row):
    if isinstance(row, dict):
        return row
    if hasattr(row, "id"):
        return {
            "id": str(row.id),
            "name": getattr(row, "name", "") or "",
            "phone": getattr(row, "phone", "") or "",
            "email": getattr(row, "email", None) or "",
            "role": getattr(row, "role", "student"),
            "isActive": bool(getattr(row, "is_active", True)),
            "is_active": bool(getattr(row, "is_active", True)),
            "createdAt": row.created_at.isoformat() if hasattr(getattr(row, "created_at", None), "isoformat") else str(row.created_at) if getattr(row, "created_at", None) else None,
        }
    created_at = row[4]
    user_email = row[8] if len(row) > 8 and row[8] else ""
    is_active = row[6] if len(row) > 6 else True
    return {
        "id": str(row[0]),
        "name": str(row[1] or ""),
        "phone": str(row[2] or ""),
        "email": str(user_email or ""),
        "role": str(row[3]),
        "isActive": bool(is_active),
        "is_active": bool(is_active),
        "telegramChatId": row[7] if len(row) > 7 else None,
        "createdAt": created_at.isoformat() if hasattr(created_at, "isoformat") else str(created_at) if created_at else None,
    }


def fetch_user(*, phone: str | None = None, user_id: str | None = None):
    with connection.cursor() as cursor:
        if phone is not None:
            ident = phone.strip()
            canonical, digit_variants = phone_lookup_variants(ident)
            if canonical and digit_variants:
                digit_placeholders = ",".join(["%s"] * len(digit_variants))
                cursor.execute(
                    'SELECT "id","name","phone","role","createdAt","passwordHash","isActive","telegramChatId","email" '
                    'FROM "User" '
                    'WHERE "phone"=%s '
                    '   OR "phone"=%s '
                    f'   OR ("phone" !~ \'[A-Za-z_@]\' AND regexp_replace("phone", \'[^0-9]+\', \'\', \'g\') IN ({digit_placeholders})) '
                    '   OR lower("email")=lower(%s) '
                    '   OR lower(split_part("email", \'@\', 1))=lower(%s) '
                    '   OR "telegramChatId"=%s '
                    '   OR "id"=%s '
                    'ORDER BY CASE '
                    '   WHEN "phone"=%s THEN 0 '
                    '   WHEN "phone"=%s THEN 1 '
                    '   WHEN "telegramChatId"=%s THEN 2 '
                    '   WHEN lower("email")=lower(%s) THEN 3 '
                    f'   WHEN ("phone" !~ \'[A-Za-z_@]\' AND regexp_replace("phone", \'[^0-9]+\', \'\', \'g\') IN ({digit_placeholders})) THEN 4 '
                    '   ELSE 5 '
                    'END LIMIT 1',
                    [
                        canonical,
                        ident,
                        *digit_variants,
                        ident,
                        ident,
                        ident,
                        ident,
                        canonical,
                        ident,
                        ident,
                        ident,
                        *digit_variants,
                    ],
                )
            else:
                cursor.execute(
                    'SELECT "id","name","phone","role","createdAt","passwordHash","isActive","telegramChatId","email" '
                    'FROM "User" WHERE "phone"=%s OR lower("email")=lower(%s) OR lower(split_part("email", \'@\', 1))=lower(%s) OR "telegramChatId"=%s OR "id"=%s '
                    'ORDER BY CASE WHEN "phone"=%s THEN 0 WHEN lower("email")=lower(%s) THEN 1 WHEN "telegramChatId"=%s THEN 2 ELSE 3 END LIMIT 1',
                    [ident, ident, ident, ident, ident, ident, ident, ident],
                )
        else:
            cursor.execute(
                'SELECT "id","name","phone","role","createdAt","passwordHash","isActive","telegramChatId","email" '
                'FROM "User" WHERE "id"=%s',
                [user_id],
            )
        return cursor.fetchone()


def verify(password: str, encoded: str) -> bool:
    return verify_password(password, encoded)


def initial_points(cursor) -> int:
    cursor.execute('SELECT "value" FROM "Setting" WHERE "key"=%s', ["initialPoints"])
    row = cursor.fetchone()
    if not row or row[0] is None:
        return 100
    value = row[0]
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except json.JSONDecodeError:
            pass
    try:
        val = int(value)
        return val if val > 0 else 100
    except (TypeError, ValueError):
        return 100


def unique_link_code(cursor) -> str:
    for _ in range(5):
        code = "".join(secrets.choice(LINK_CHARS) for _ in range(8))
        cursor.execute('SELECT 1 FROM "StudentProfile" WHERE "linkCode"=%s', [code])
        if not cursor.fetchone():
            return code
    raise ContractAPIException("LINK_CODE_GENERATION_FAILED", "Kod yaratib bo'lmadi, qayta urinib ko'ring", 500)


def audit(cursor, actor_id: str | None, action: str, entity: str, entity_id: str | None, old=None, new=None) -> None:
    cursor.execute(
        'INSERT INTO "AuditLog" ("id","userId","action","entity","entityId","oldValue","newValue","createdAt") VALUES (%s,%s,%s,%s,%s,%s::jsonb,%s::jsonb,NOW())',
        [str(uuid.uuid4()), actor_id, action, entity, entity_id, json.dumps(old) if old is not None else None, json.dumps(new) if new is not None else None],
    )


def issue_tokens(user, *, family_id: str | None = None):
    refresh = new_refresh()
    family_id = family_id or new_family()
    expires = timezone.now() + timedelta(days=max(settings.JWT_REFRESH_TTL_DAYS, 1))
    with connection.cursor() as cursor:
        cursor.execute('INSERT INTO "RefreshToken" ("id","userId","tokenHash","familyId","expiresAt","createdAt") VALUES (%s,%s,%s,%s,%s,NOW())', [str(uuid.uuid4()), user[0], token_hash(refresh), family_id, expires])
        cursor.execute('DELETE FROM "RefreshToken" WHERE "userId"=%s AND "expiresAt"<NOW()', [user[0]])
    return {"accessToken": issue_access(user[0], user[3], family_id=family_id), "refreshToken": refresh}


def login(phone: str, password: str):
    user = fetch_user(phone=phone.strip())
    if not user:
        verify_password(password, DUMMY_HASH)
        raise ContractAPIException("INVALID_CREDENTIALS", "Telefon raqam yoki parol noto'g'ri", 401)
    if not user[6]:
        verify_password(password, user[5])
        raise ContractAPIException("USER_DEACTIVATED", "Akkaunt bloklangan. Administratsiyaga murojaat qiling", 403)
    if not verify(password, user[5]):
        raise ContractAPIException("INVALID_CREDENTIALS", "Telefon raqam yoki parol noto'g'ri", 401)
    if needs_rehash(user[5]):
        with connection.cursor() as cursor:
            cursor.execute('UPDATE "User" SET "passwordHash"=%s WHERE "id"=%s', [hash_password(password), user[0]])
    return {"user": public(user), **issue_tokens(user)}


def refresh(raw: str):
    try:
        return _refresh_locked(raw)
    except OperationalError as error:
        # PostgreSQL lock_not_available: another transaction is already rotating
        # this token. Do not turn an overlapping request into a replay verdict.
        cause = error.__cause__
        if getattr(cause, "sqlstate", None) == "55P03" or getattr(cause, "pgcode", None) == "55P03":
            raise ContractAPIException("REFRESH_IN_PROGRESS", "Sessiya yangilanmoqda; qayta urinib ko'ring", 409) from error
        raise


def _refresh_locked(raw: str):
    reused = False
    with transaction.atomic(), connection.cursor() as cursor:
        cursor.execute('SELECT r."id",r."userId",r."familyId",r."expiresAt",r."revokedAt",u."id",u."name",u."phone",u."role",u."createdAt",u."passwordHash",u."isActive",u."telegramChatId" FROM "RefreshToken" r JOIN "User" u ON u."id"=r."userId" WHERE r."tokenHash"=%s FOR UPDATE OF r NOWAIT', [token_hash(raw)])
        row = cursor.fetchone()
        if not row or not row[11]:
            raise ContractAPIException("INVALID_REFRESH_TOKEN", "Sessiya muddati tugagan — qaytadan kiring", 401)
        exp_dt = row[3]
        now_dt = timezone.now() if getattr(exp_dt, "tzinfo", None) is not None else db_now()
        if exp_dt < now_dt:
            raise ContractAPIException("INVALID_REFRESH_TOKEN", "Sessiya muddati tugagan — qaytadan kiring", 401)
        if row[4]:
            cursor.execute('UPDATE "RefreshToken" SET "revokedAt"=NOW() WHERE "userId"=%s AND "familyId" IS NOT DISTINCT FROM %s', [row[1], row[2]])
            reused = True
        else:
            user = (row[5], row[6], row[7], row[8], row[9], row[10], row[11], row[12])
            family_id = row[2] or new_family()
            cursor.execute('UPDATE "RefreshToken" SET "revokedAt"=NOW(), "familyId"=%s WHERE "id"=%s', [family_id, row[0]])
            tokens = issue_tokens(user, family_id=family_id)
    # Raise after committing the family revocation; raising inside atomic rolls it back.
    if reused:
        raise ContractAPIException("SESSION_EXPIRED", "Sessiya xavfsizlik sababli bekor qilindi — qaytadan kiring", 401)
    return tokens



def revoke_refresh_family(raw: str):
    """Revoke the family proved by an unexpired refresh bearer, without disclosure."""
    with transaction.atomic(), connection.cursor() as cursor:
        cursor.execute('SELECT "id","userId","familyId","expiresAt" FROM "RefreshToken" WHERE "tokenHash"=%s FOR UPDATE', [token_hash(raw)])
        row = cursor.fetchone()
        if not row:
            return
        now = timezone.now() if getattr(row[3], "tzinfo", None) is not None else db_now()
        if row[3] < now:
            return
        if row[2] is None:
            cursor.execute('UPDATE "RefreshToken" SET "revokedAt"=NOW() WHERE "id"=%s', [row[0]])
        else:
            cursor.execute('UPDATE "RefreshToken" SET "revokedAt"=NOW() WHERE "userId"=%s AND "familyId"=%s', [row[1], row[2]])

def verify_challenge(verifier: str, challenge: str) -> bool:
    digest = hashlib.sha256(verifier.encode("utf-8")).digest()
    try:
        expected = base64.urlsafe_b64decode(challenge + "=" * (-len(challenge) % 4))
    except Exception:
        return False
    return hmac.compare_digest(digest, expected)


def authorize_desktop(user_id: str, *, device_id: str, state: str, challenge: str, redirect: str):
    valid_redirects = {
        "bestway-exam://auth/callback",
        "bestway://auth/callback",
        "bestway-exam://auth/callback/",
        "bestway://auth/callback/",
        "bestwayapp://auth",
        "bestwayapp://auth/",
        "bestwayapp://auth/callback",
        "bestwayapp://auth/callback/",
        "bestway://auth",
        "bestway://auth/",
    }
    if hasattr(settings, "DESKTOP_REDIRECT_URIS"):
        for r in settings.DESKTOP_REDIRECT_URIS:
            valid_redirects.add(r)
            valid_redirects.add(r.rstrip("/"))
            valid_redirects.add(f"{r.rstrip('/')}/")
    clean_redirect = redirect.strip() if isinstance(redirect, str) else ""
    if clean_redirect not in valid_redirects and redirect not in valid_redirects:
        raise ContractAPIException("INVALID_REDIRECT", "Ruxsat etilmagan qaytish manzili", 400)
    user = fetch_user(user_id=user_id)
    if not user or not user[6]:
        raise ContractAPIException("USER_DEACTIVATED", "Akkaunt bloklangan. Administratsiyaga murojaat qiling", 403)
    if user[3] not in {"student", "teacher", "admin", "super_admin"}:
        raise ContractAPIException("FORBIDDEN", "Desktop ilova faqat platforma foydalanuvchilari uchun", 403)
    code = base64url_random(32)
    expiry = timezone.now() + timedelta(minutes=5)
    with connection.cursor() as cursor:
        cursor.execute('INSERT INTO "DesktopAuthCode" ("id","userId","codeHash","codeChallenge","deviceId","state","expiresAt","createdAt") VALUES (%s,%s,%s,%s,%s,%s,%s,NOW())', [str(uuid.uuid4()), user_id, token_hash(code), challenge, device_id, state, expiry])
        cursor.execute('DELETE FROM "DesktopAuthCode" WHERE "userId"=%s AND "expiresAt"<NOW()', [user_id])
    return {"code": code, "state": state, "expiresAt": expiry.isoformat().replace("+00:00", "Z")}


def exchange_desktop(code: str, verifier: str, device_id: str):
    failure = None
    with transaction.atomic(), connection.cursor() as cursor:
        cursor.execute('SELECT d."id",d."userId",d."codeChallenge",d."deviceId",d."expiresAt",d."usedAt",u."id",u."name",u."phone",u."role",u."createdAt",u."passwordHash",u."isActive",u."telegramChatId" FROM "DesktopAuthCode" d JOIN "User" u ON u."id"=d."userId" WHERE d."codeHash"=%s FOR UPDATE', [token_hash(code)])
        row = cursor.fetchone()
        if not row:
            raise ContractAPIException("INVALID_DESKTOP_CODE", "Desktop kodi noto‘g‘ri", 401)
        if row[5]:
            raise ContractAPIException("DESKTOP_CODE_USED", "Desktop kodi allaqachon ishlatilgan", 401)
        exp_dt = row[4]
        now_dt = timezone.now() if getattr(exp_dt, "tzinfo", None) is not None else db_now()
        if exp_dt < now_dt:
            raise ContractAPIException("DESKTOP_CODE_EXPIRED", "Desktop kodi muddati o‘tgan — qaytadan urinib ko‘ring", 401)
        cursor.execute('UPDATE "DesktopAuthCode" SET "usedAt"=NOW() WHERE "id"=%s', [row[0]])
        user = (row[6], row[7], row[8], row[9], row[10], row[11], row[12], row[13])
        if row[3] != device_id:
            failure = ContractAPIException("DEVICE_MISMATCH", "Kod boshqa qurilma uchun yaratilgan", 400)
        elif not verify_challenge(verifier, row[2]):
            failure = ContractAPIException("INVALID_VERIFIER", "Xavfsizlik tekshiruvi o‘tmadi", 401)
        elif not user[6]:
            failure = ContractAPIException("USER_DEACTIVATED", "Akkaunt bloklangan. Administratsiyaga murojaat qiling", 403)
        elif user[3] not in {"student", "teacher", "admin", "super_admin"}:
            failure = ContractAPIException("FORBIDDEN", "Desktop ilova faqat platforma foydalanuvchilari uchun", 403)
        else:
            result = {"user": public(user), **issue_tokens(user)}
    # Failed exchanges consume the code too, matching the one-time Nest contract.
    if failure is not None:
        raise failure
    return result
