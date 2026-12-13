"""Regression tests for pure Django schema ownership (fresh DB + pre-cutover production bootstrap)."""
from pathlib import Path
from uuid import uuid4

import pytest
from django.apps import apps
from django.core.management import call_command
from django.core.management.base import CommandError
from django.db import connection
from django.utils import timezone

from apps.legacy_schema.models import StudentProfile, User

pytestmark = pytest.mark.django_db(transaction=True)

_SQL_FILE = (
    Path(__file__).resolve().parents[1]
    / "apps"
    / "legacy_schema"
    / "migrations"
    / "sql"
    / "0001_initial_postgres.sql"
)


def test_check_legacy_schema_passes_on_pure_django_database():
    """The pytest-django database itself is migrated purely via Django migrations (no Prisma)."""
    call_command("check_legacy_schema")


def test_student_profile_enum_array_orm_create_and_idempotent_baseline_sql():
    """Verify native PostgreSQL ENUM + ExamProgram[] works with ORM writes and re-running baseline SQL preserves rows."""
    uid = f"pure-django-{uuid4()}"
    now = timezone.now()
    user = User.objects.create(
        id=uid,
        name="Pure Django Student",
        phone=f"+99899{uuid4().hex[:7]}",
        password_hash="hashed",
        role="student",
        is_active=True,
        created_at=now,
        updated_at=now,
    )
    profile = StudentProfile.objects.create(
        user=user,
        available_programs=["IELTS", "MULTILEVEL"],
        active_program="IELTS",
        is_approved=True,
        current_points=15,
        link_code=uuid4().hex[:10].upper(),
        game_qualified=False,
        created_at=now,
    )

    # Re-running the baseline DDL must be a strict no-op and preserve existing rows
    with connection.cursor() as cursor:
        cursor.execute(_SQL_FILE.read_text(encoding="utf-8"))

    reloaded = StudentProfile.objects.get(pk=profile.pk)
    assert reloaded.current_points == 15
    assert list(reloaded.available_programs) == ["IELTS", "MULTILEVEL"]
    assert reloaded.active_program == "IELTS"

    profile.delete()
    user.delete()


def test_bootstrap_legacy_migrations_handles_fresh_precutover_and_missing_table_states():
    """Verify bootstrap_legacy_migrations in an isolated disposable PostgreSQL schema."""
    schema_name = f"bootstrap_test_{uuid4().hex[:10]}"
    legacy_tables = sorted({m._meta.db_table for m in apps.get_app_config("legacy_schema").get_models()})

    with connection.cursor() as cursor:
        cursor.execute(f'CREATE SCHEMA "{schema_name}"')
        try:
            cursor.execute(f'SET search_path TO "{schema_name}"')

            # 1. Fresh empty schema (no django_migrations): safe no-op
            call_command("bootstrap_legacy_migrations")
            cursor.execute("SELECT to_regclass(%s)", [f"{schema_name}.django_migrations"])
            assert cursor.fetchone()[0] is None

            # 2. Schema with django_migrations + core row, but missing legacy tables -> fails closed!
            cursor.execute(
                'CREATE TABLE django_migrations (id BIGSERIAL PRIMARY KEY, app VARCHAR(255) NOT NULL, name VARCHAR(255) NOT NULL, applied TIMESTAMPTZ NOT NULL)'
            )
            cursor.execute(
                "INSERT INTO django_migrations (app, name, applied) VALUES ('core', '0036_strict_proctoring_v2', NOW())"
            )
            with pytest.raises(CommandError, match="Refusing to bootstrap legacy_schema.0001_initial"):
                call_command("bootstrap_legacy_migrations")
            cursor.execute("SELECT COUNT(*) FROM django_migrations WHERE app = 'legacy_schema'")
            assert cursor.fetchone()[0] == 0

            # 3. Populate all 39 legacy tables (simulating existing Prisma production DB) -> bootstrap succeeds!
            cursor.execute(_SQL_FILE.read_text(encoding="utf-8"))
            cursor.execute(
                "SELECT table_name FROM information_schema.tables WHERE table_schema = %s",
                [schema_name],
            )
            present = {row[0] for row in cursor.fetchall()}
            assert set(legacy_tables).issubset(present)

            call_command("bootstrap_legacy_migrations")
            cursor.execute(
                "SELECT COUNT(*) FROM django_migrations WHERE app = 'legacy_schema' AND name = '0001_initial'"
            )
            assert cursor.fetchone()[0] == 1

            # 4. Second run is an idempotent no-op
            call_command("bootstrap_legacy_migrations")
            cursor.execute(
                "SELECT COUNT(*) FROM django_migrations WHERE app = 'legacy_schema' AND name = '0001_initial'"
            )
            assert cursor.fetchone()[0] == 1
        finally:
            cursor.execute("SET search_path TO public")
            cursor.execute(f'DROP SCHEMA IF EXISTS "{schema_name}" CASCADE')
