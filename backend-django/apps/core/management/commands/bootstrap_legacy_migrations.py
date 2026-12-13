"""Idempotent pre-migration bridge for existing production databases transitioning from Prisma to Django.

Before `apps.legacy_schema` gained `0001_initial`, existing production databases already had
`core.0001..0036` recorded in `django_migrations` (several of which depend on
`('legacy_schema', '__first__')`) alongside all 39 Prisma-created tables. Running
`manage.py migrate` directly on such a database would raise `InconsistentMigrationHistory`
before `--fake-initial` can run.

This command safely records `legacy_schema.0001_initial` in `django_migrations` ONLY when:
1. `django_migrations` already has at least one `core` migration applied,
2. `legacy_schema.0001_initial` is not yet recorded, AND
3. ALL 39 `legacy_schema` tables already exist in `current_schema()`.

On a fresh empty database or an already-migrated database it is a strict no-op.
"""
from django.apps import apps
from django.core.management.base import BaseCommand, CommandError
from django.db import connection, transaction
from django.utils import timezone


class Command(BaseCommand):
    help = "Bridge pre-cutover databases (Prisma tables + Django core migrations) to legacy_schema.0001_initial."

    def handle(self, *args, **options):
        with transaction.atomic(), connection.cursor() as cursor:
            cursor.execute("SELECT current_schema()")
            schema = cursor.fetchone()[0]
            if not schema:
                raise CommandError("Configured database schema does not exist")

            cursor.execute("SELECT to_regclass(%s)", [f"{schema}.django_migrations"])
            if cursor.fetchone()[0] is None:
                self.stdout.write("Fresh database (no django_migrations); manage.py migrate will apply legacy_schema.0001_initial.")
                return

            cursor.execute(
                "SELECT 1 FROM django_migrations WHERE app = %s AND name = %s",
                ["legacy_schema", "0001_initial"],
            )
            if cursor.fetchone():
                self.stdout.write("legacy_schema.0001_initial is already recorded; no bootstrap needed.")
                return

            cursor.execute("SELECT 1 FROM django_migrations WHERE app = %s LIMIT 1", ["core"])
            if cursor.fetchone() is None:
                self.stdout.write("No core migrations applied yet; manage.py migrate will apply legacy_schema.0001_initial.")
                return

            cursor.execute(
                "SELECT table_name FROM information_schema.tables WHERE table_schema = %s",
                [schema],
            )
            existing_tables = {row[0] for row in cursor.fetchall()}
            expected_tables = sorted(
                {model._meta.db_table for model in apps.get_app_config("legacy_schema").get_models()}
            )
            missing = [table for table in expected_tables if table not in existing_tables]
            if missing:
                raise CommandError(
                    f"Refusing to bootstrap legacy_schema.0001_initial: missing tables in schema '{schema}': {missing}"
                )

            cursor.execute(
                "INSERT INTO django_migrations (app, name, applied) VALUES (%s, %s, %s)",
                ["legacy_schema", "0001_initial", timezone.now()],
            )
        self.stdout.write(
            self.style.SUCCESS(
                f"Bootstrapped legacy_schema.0001_initial in django_migrations ({len(expected_tables)} existing tables verified)."
            )
        )
