"""Additive PostgreSQL ENUM values for the Digital SAT exam track.

Strictly non-destructive: appends enum labels only (no table/column drops or rewrites).
"""
import apps.legacy_schema.models
from django.db import migrations, models

_SAT_ENUM_STATEMENTS = (
    """ALTER TYPE "ExamProgram" ADD VALUE IF NOT EXISTS 'SAT';""",
    """ALTER TYPE "MockExamType" ADD VALUE IF NOT EXISTS 'sat';""",
    """ALTER TYPE "MockSkill" ADD VALUE IF NOT EXISTS 'rw_module_1';""",
    """ALTER TYPE "MockSkill" ADD VALUE IF NOT EXISTS 'rw_module_2';""",
    """ALTER TYPE "MockSkill" ADD VALUE IF NOT EXISTS 'math_module_1';""",
    """ALTER TYPE "MockSkill" ADD VALUE IF NOT EXISTS 'math_module_2';""",
    """ALTER TYPE "MockQuestionType" ADD VALUE IF NOT EXISTS 'math_spr';""",
)


def _add_sat_enums(apps_registry, schema_editor):
    if schema_editor.connection.vendor != "postgresql":
        return
    with schema_editor.connection.cursor() as cursor:
        for statement in _SAT_ENUM_STATEMENTS:
            cursor.execute(statement)


class Migration(migrations.Migration):
    atomic = False

    dependencies = [
        ("legacy_schema", "0001_initial"),
    ]

    operations = [
        migrations.SeparateDatabaseAndState(
            database_operations=[
                migrations.RunPython(_add_sat_enums, migrations.RunPython.noop),
            ],
            state_operations=[
                migrations.AlterField(
                    model_name="assessmentjob",
                    name="skill",
                    field=models.CharField(
                        choices=[
                            ("listening", "Listening"),
                            ("reading", "Reading"),
                            ("writing", "Writing"),
                            ("speaking", "Speaking"),
                            ("rw_module_1", "Rw Module 1"),
                            ("rw_module_2", "Rw Module 2"),
                            ("math_module_1", "Math Module 1"),
                            ("math_module_2", "Math Module 2"),
                        ],
                        max_length=20,
                    ),
                ),
                migrations.AlterField(
                    model_name="mockattempt",
                    name="current_skill",
                    field=models.CharField(
                        choices=[
                            ("listening", "Listening"),
                            ("reading", "Reading"),
                            ("writing", "Writing"),
                            ("speaking", "Speaking"),
                            ("rw_module_1", "Rw Module 1"),
                            ("rw_module_2", "Rw Module 2"),
                            ("math_module_1", "Math Module 1"),
                            ("math_module_2", "Math Module 2"),
                        ],
                        db_column="currentSkill",
                        max_length=20,
                        null=True,
                    ),
                ),
                migrations.AlterField(
                    model_name="mockexam",
                    name="type",
                    field=models.CharField(
                        choices=[
                            ("ielts_academic", "Ielts Academic"),
                            ("ielts_general", "Ielts General"),
                            ("multilevel", "Multilevel"),
                            ("sat", "Sat"),
                        ],
                        max_length=30,
                    ),
                ),
                migrations.AlterField(
                    model_name="mockquestion",
                    name="type",
                    field=models.CharField(
                        choices=[
                            ("multiple_choice", "Multiple Choice"),
                            ("multi_select", "Multi Select"),
                            ("true_false_notgiven", "True False Notgiven"),
                            ("yes_no_notgiven", "Yes No Notgiven"),
                            ("matching", "Matching"),
                            ("matching_headings", "Matching Headings"),
                            ("sentence_completion", "Sentence Completion"),
                            ("note_completion", "Note Completion"),
                            ("summary_completion", "Summary Completion"),
                            ("table_completion", "Table Completion"),
                            ("short_answer", "Short Answer"),
                            ("map_labelling", "Map Labelling"),
                            ("essay_task1", "Essay Task1"),
                            ("essay_task2", "Essay Task2"),
                            ("speaking_task", "Speaking Task"),
                            ("math_spr", "Math Spr"),
                        ],
                        max_length=40,
                    ),
                ),
                migrations.AlterField(
                    model_name="mocksection",
                    name="skill",
                    field=models.CharField(
                        choices=[
                            ("listening", "Listening"),
                            ("reading", "Reading"),
                            ("writing", "Writing"),
                            ("speaking", "Speaking"),
                            ("rw_module_1", "Rw Module 1"),
                            ("rw_module_2", "Rw Module 2"),
                            ("math_module_1", "Math Module 1"),
                            ("math_module_2", "Math Module 2"),
                        ],
                        max_length=20,
                    ),
                ),
                migrations.AlterField(
                    model_name="studentprofile",
                    name="active_program",
                    field=models.CharField(
                        choices=[
                            ("IELTS", "Ielts"),
                            ("MULTILEVEL", "Multilevel"),
                            ("SAT", "Sat"),
                        ],
                        db_column="activeProgram",
                        max_length=20,
                        null=True,
                    ),
                ),
                migrations.AlterField(
                    model_name="studentprofile",
                    name="available_programs",
                    field=apps.legacy_schema.models.PgEnumArrayField(
                        base_field=apps.legacy_schema.models.PgEnumCharField(
                            choices=[
                                ("IELTS", "Ielts"),
                                ("MULTILEVEL", "Multilevel"),
                                ("SAT", "Sat"),
                            ],
                            enum_type="ExamProgram",
                            max_length=20,
                        ),
                        db_column="availablePrograms",
                        size=None,
                    ),
                ),
            ],
        ),
    ]
