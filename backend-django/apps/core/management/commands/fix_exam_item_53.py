"""Safe, idempotent command to fix item #53 dangling comparison model translation on a GE/Entry exam.

Default mode is read-only (`--dry-run`). Pass `--apply` only AFTER taking a timestamped DB backup.
NEVER modifies or deletes any student submission or EntryExamAttempt rows.
"""
from __future__ import annotations

from django.core.management.base import BaseCommand
from django.db import transaction

from apps.core.general_english_checker import (
    _normalize_translation_text,
    normalize_known_reference_answers,
)
from apps.legacy_schema.models import Question, Test

TARGET_OLD_NORM = "unlike france, the number of tourists in italy decreased gradually"
PRIMARY_FIXED = "Unlike in France, the number of tourists in Italy decreased gradually."
ALT_FIXED = "Unlike France, Italy saw a gradual decrease in the number of tourists."


def _patch_item_refs(item: dict) -> bool:
    changed = False
    for key in ("referenceAnswers", "correctAnswers"):
        raw = item.get(key)
        if isinstance(raw, list) and any(
            _normalize_translation_text(str(v), "uz_to_en") == TARGET_OLD_NORM for v in raw
        ):
            item[key] = normalize_known_reference_answers([str(v) for v in raw])
            changed = True
    if isinstance(item.get("correctAnswer"), str):
        if _normalize_translation_text(item["correctAnswer"], "uz_to_en") == TARGET_OLD_NORM:
            item["correctAnswer"] = PRIMARY_FIXED
            changed = True
    return changed


class Command(BaseCommand):
    help = "Inspect (default) or safely update item #53 dangling comparison model translation without touching attempts."

    def add_arguments(self, parser):
        parser.add_argument(
            "--exam-id",
            default="f189c232-7214-47da-ae94-508e4d6666d1",
            help="Target Test UUID (default: f189c232-7214-47da-ae94-508e4d6666d1)",
        )
        parser.add_argument(
            "--apply",
            action="store_true",
            help="Persist the model-translation fix (default is dry-run read-only inspection).",
        )

    def handle(self, *args, **options):
        exam_id = str(options["exam_id"]).strip()
        apply_changes = bool(options["apply"])

        test = Test.objects.filter(id=exam_id).first()
        if test is None:
            self.stdout.write(self.style.WARNING(f"Test {exam_id} not found."))
            return

        meta = dict(test.section_question_counts or {})
        spec = dict(meta.get("examSpec") or {})
        parts = dict(spec.get("parts") or {})

        spec_hits = 0
        for part_key in ("writing", "partA", "partB"):
            items = parts.get(part_key)
            if not isinstance(items, list):
                continue
            updated_list = []
            for item in items:
                if isinstance(item, dict):
                    copied = dict(item)
                    if _patch_item_refs(copied):
                        spec_hits += 1
                    updated_list.append(copied)
                else:
                    updated_list.append(item)
            parts[part_key] = updated_list

        q_hits: list[Question] = []
        for q in Question.objects.filter(test_id=test.id):
            raw_ans = str(q.correct_answer or "")
            if any(
                _normalize_translation_text(part, "uz_to_en") == TARGET_OLD_NORM
                for part in raw_ans.split("|")
            ):
                q_hits.append(q)

        mode = "APPLY" if apply_changes else "DRY-RUN"
        self.stdout.write(
            f"[{mode}] Exam {test.id} ({test.title}): "
            f"examSpec hits={spec_hits}, Question row hits={len(q_hits)}"
        )
        if not apply_changes:
            self.stdout.write(
                f"Primary fix: {PRIMARY_FIXED}\nAccepted alt: {ALT_FIXED}\n"
                "Re-run with --apply AFTER taking a timestamped PostgreSQL backup."
            )
            return

        if spec_hits == 0 and not q_hits:
            self.stdout.write(self.style.SUCCESS("Already up to date; no changes written."))
            return

        with transaction.atomic():
            if spec_hits > 0:
                spec["parts"] = parts
                meta["examSpec"] = spec
                test.section_question_counts = meta
                test.save(update_fields=["section_question_counts"])
            for q in q_hits:
                new_parts = normalize_known_reference_answers(
                    [p.strip() for p in str(q.correct_answer or "").split("|") if p.strip()]
                )
                q.correct_answer = "|".join(new_parts)
                q.save(update_fields=["correct_answer"])

        self.stdout.write(
            self.style.SUCCESS(
                f"Updated examSpec ({spec_hits} item(s)) and Question ({len(q_hits)} row(s)) safely; "
                "all student submissions untouched."
            )
        )
