"""`manage.py migrate` is the single authoritative schema runner on every deploy.

All 39 `apps.legacy_schema` models are Django-managed, and NO migration across the entire
project may execute destructive DDL (`DROP TABLE`, `DROP COLUMN`, `TRUNCATE`, destructive
`ALTER COLUMN ... TYPE`) on live legacy platform tables.
"""
import re

from django.apps import apps
from django.db.migrations import operations as ops
from django.db.migrations.loader import MigrationLoader


def _legacy_tables():
    return {m._meta.db_table for m in apps.get_app_config("legacy_schema").get_models()}


def _iter_db_operations(operations):
    for op in operations:
        if isinstance(op, ops.SeparateDatabaseAndState):
            yield from _iter_db_operations(op.database_operations)
        else:
            yield op


def test_legacy_schema_app_is_django_managed_with_safe_initial_migration():
    loader = MigrationLoader(None, ignore_no_migrations=True)
    assert loader.detect_conflicts() == {}
    legacy_keys = [key for key in loader.disk_migrations if key[0] == "legacy_schema"]
    assert ("legacy_schema", "0001_initial") in legacy_keys
    models = list(apps.get_app_config("legacy_schema").get_models())
    assert len(models) == 39
    assert all(m._meta.managed for m in models)

    initial = loader.disk_migrations[("legacy_schema", "0001_initial")]
    assert len(initial.operations) == 1
    assert isinstance(initial.operations[0], ops.SeparateDatabaseAndState)
    db_ops = initial.operations[0].database_operations
    assert len(db_ops) == 1 and isinstance(db_ops[0], ops.RunSQL)
    assert db_ops[0].reverse_sql == ops.RunSQL.noop


def test_no_django_migration_runs_destructive_ddl_on_legacy_tables():
    legacy = _legacy_tables()
    loader = MigrationLoader(None, ignore_no_migrations=True)
    problems = []
    for (app_label, name), migration in loader.disk_migrations.items():
        for op in _iter_db_operations(migration.operations):
            if isinstance(op, ops.RunSQL):
                sqls = op.sql if isinstance(op.sql, (list, tuple)) else [op.sql]
                for sql in sqls:
                    text = sql if isinstance(sql, str) else str(sql[0])
                    if re.search(r"\b(DROP\s+TABLE|DROP\s+COLUMN|TRUNCATE\s+TABLE)\b", text, re.I):
                        problems.append(f"{app_label}.{name}: destructive DROP/TRUNCATE in forward SQL")
                    if re.search(r"\bALTER\s+COLUMN\b.*\bTYPE\b", text, re.I):
                        problems.append(f"{app_label}.{name}: destructive ALTER COLUMN TYPE in forward SQL")
                    for statement in filter(None, (s.strip() for s in text.split(";"))):
                        for table in legacy:
                            if re.search(rf'\b(ALTER|DROP|TRUNCATE)\s+TABLE\s+(IF\s+EXISTS\s+)?"?{re.escape(table)}"?\b', statement, re.I):
                                safe_add_col = bool(re.search(r"ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS", statement, re.I))
                                safe_add_constraint = (
                                    app_label == "legacy_schema"
                                    and name == "0001_initial"
                                    and bool(re.search(r"ADD\s+CONSTRAINT", statement, re.I))
                                )
                                if (not safe_add_col and not safe_add_constraint) or re.search(r"\bDROP\b", statement, re.I):
                                    problems.append(f"{app_label}.{name}: {statement[:90]}")
                continue
            if app_label == "legacy_schema" and isinstance(op, (ops.DeleteModel, ops.RemoveField)):
                problems.append(f"{app_label}.{name}: destructive {op.__class__.__name__}")
                continue
            if isinstance(op, ops.CreateModel):
                table = (op.options or {}).get("db_table")
                if app_label != "legacy_schema" and table in legacy and (op.options or {}).get("managed", True):
                    problems.append(f"{app_label}.{name}: non-owner app creates legacy table {table}")
    assert problems == []
