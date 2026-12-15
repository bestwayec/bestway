from __future__ import annotations

import random
from typing import Any, Dict, List, Optional
from uuid import uuid4

from django.core.cache import cache
from django.db import connection, transaction
from django.db.models import F, Sum
from django.utils import timezone

from apps.legacy_schema.models import PointsLog, StudentProfile, User
from common.api.exceptions import ContractAPIException


# 50+ Author-Crafted Questions across CEFR, Irregular Verbs, Prepositions, Collocations
RUNNER_QUESTION_BANK: List[Dict[str, Any]] = [
    # Irregular Verbs
    {
        "id": "irreg-1",
        "category": "Irregular Verbs",
        "prompt": "Past Participle: CHOOSE",
        "correct": "Chosen",
        "options": ["Chose", "Chosen", "Choosed"],
        "explanation": "Choose -> Chose -> Chosen.",
    },
    {
        "id": "irreg-2",
        "category": "Irregular Verbs",
        "prompt": "Past Simple: FREEZE",
        "correct": "Froze",
        "options": ["Frozen", "Froze", "Freezed"],
        "explanation": "Freeze -> Froze -> Frozen.",
    },
    {
        "id": "irreg-3",
        "category": "Irregular Verbs",
        "prompt": "Past Participle: WEAVE",
        "correct": "Woven",
        "options": ["Wove", "Weaved", "Woven"],
        "explanation": "Weave -> Wove -> Woven.",
    },
    {
        "id": "irreg-4",
        "category": "Irregular Verbs",
        "prompt": "Past Participle: FLY",
        "correct": "Flown",
        "options": ["Flew", "Flown", "Flied"],
        "explanation": "Fly -> Flew -> Flown.",
    },
    {
        "id": "irreg-5",
        "category": "Irregular Verbs",
        "prompt": "Past Simple: SINK",
        "correct": "Sank",
        "options": ["Sank", "Sunk", "Sinked"],
        "explanation": "Sink -> Sank -> Sunk.",
    },
    {
        "id": "irreg-6",
        "category": "Irregular Verbs",
        "prompt": "Past Participle: FORBID",
        "correct": "Forbidden",
        "options": ["Forbade", "Forbidded", "Forbidden"],
        "explanation": "Forbid -> Forbade -> Forbidden.",
    },
    {
        "id": "irreg-7",
        "category": "Irregular Verbs",
        "prompt": "Past Simple: ARISE",
        "correct": "Arose",
        "options": ["Arisen", "Arose", "Arised"],
        "explanation": "Arise -> Arose -> Arisen.",
    },
    {
        "id": "irreg-8",
        "category": "Irregular Verbs",
        "prompt": "Past Participle: SHRINK",
        "correct": "Shrunk",
        "options": ["Shrank", "Shrunk", "Shrinked"],
        "explanation": "Shrink -> Shrank -> Shrunk.",
    },
    {
        "id": "irreg-9",
        "category": "Irregular Verbs",
        "prompt": "Past Participle: TEAR",
        "correct": "Torn",
        "options": ["Tore", "Teared", "Torn"],
        "explanation": "Tear -> Tore -> Torn.",
    },
    {
        "id": "irreg-10",
        "category": "Irregular Verbs",
        "prompt": "Past Simple: FORGIVE",
        "correct": "Forgave",
        "options": ["Forgiven", "Forgave", "Forgived"],
        "explanation": "Forgive -> Forgave -> Forgiven.",
    },

    # Prepositions
    {
        "id": "prep-1",
        "category": "Prepositions",
        "prompt": "Interested ___ learning English",
        "correct": "in",
        "options": ["in", "at", "about"],
        "explanation": "'Interested' is always paired with preposition 'in'.",
    },
    {
        "id": "prep-2",
        "category": "Prepositions",
        "prompt": "Good ___ playing chess",
        "correct": "at",
        "options": ["in", "at", "with"],
        "explanation": "Be good 'at' a skill or activity.",
    },
    {
        "id": "prep-3",
        "category": "Prepositions",
        "prompt": "It depends ___ the weather",
        "correct": "on",
        "options": ["from", "on", "of"],
        "explanation": "'Depend' always takes 'on' (not from).",
    },
    {
        "id": "prep-4",
        "category": "Prepositions",
        "prompt": "Congratulate someone ___ passing the exam",
        "correct": "on",
        "options": ["for", "with", "on"],
        "explanation": "Congratulate someone 'on' something.",
    },
    {
        "id": "prep-5",
        "category": "Prepositions",
        "prompt": "Prevent someone ___ making a mistake",
        "correct": "from",
        "options": ["to", "from", "against"],
        "explanation": "Prevent someone 'from' doing something.",
    },
    {
        "id": "prep-6",
        "category": "Prepositions",
        "prompt": "Famous ___ its ancient historical monuments",
        "correct": "for",
        "options": ["with", "about", "for"],
        "explanation": "Famous 'for' something.",
    },
    {
        "id": "prep-7",
        "category": "Prepositions",
        "prompt": "Capable ___ solving complex equations",
        "correct": "of",
        "options": ["to", "of", "in"],
        "explanation": "Capable 'of' doing something.",
    },
    {
        "id": "prep-8",
        "category": "Prepositions",
        "prompt": "Keen ___ photography and digital arts",
        "correct": "on",
        "options": ["in", "at", "on"],
        "explanation": "Keen 'on' something means very interested in it.",
    },
    {
        "id": "prep-9",
        "category": "Prepositions",
        "prompt": "Accused ___ cheating in the contest",
        "correct": "of",
        "options": ["with", "for", "of"],
        "explanation": "Accused 'of' a crime or action.",
    },
    {
        "id": "prep-10",
        "category": "Prepositions",
        "prompt": "Apologize to someone ___ being late",
        "correct": "for",
        "options": ["about", "for", "with"],
        "explanation": "Apologize 'for' something.",
    },

    # Collocations
    {
        "id": "colloc-1",
        "category": "Collocations",
        "prompt": "Make or Do? ___ a mistake",
        "correct": "Make",
        "options": ["Do", "Make", "Have"],
        "explanation": "We 'make a mistake', never 'do a mistake'.",
    },
    {
        "id": "colloc-2",
        "category": "Collocations",
        "prompt": "Make or Do? ___ homework",
        "correct": "Do",
        "options": ["Make", "Do", "Create"],
        "explanation": "We 'do homework' or 'do exercises'.",
    },
    {
        "id": "colloc-3",
        "category": "Collocations",
        "prompt": "Make or Do? ___ an effort",
        "correct": "Make",
        "options": ["Give", "Do", "Make"],
        "explanation": "We 'make an effort' to accomplish goals.",
    },
    {
        "id": "colloc-4",
        "category": "Collocations",
        "prompt": "Make or Do? ___ someone a favour",
        "correct": "Do",
        "options": ["Make", "Do", "Give"],
        "explanation": "To 'do someone a favour'.",
    },
    {
        "id": "colloc-5",
        "category": "Collocations",
        "prompt": "Catch or Take? ___ a cold",
        "correct": "Catch",
        "options": ["Take", "Catch", "Hold"],
        "explanation": "We 'catch a cold' (shomollamoq).",
    },
    {
        "id": "colloc-6",
        "category": "Collocations",
        "prompt": "Pay or Take? ___ attention to details",
        "correct": "Pay",
        "options": ["Give", "Take", "Pay"],
        "explanation": "To 'pay attention' means to focus carefully.",
    },
    {
        "id": "colloc-7",
        "category": "Collocations",
        "prompt": "Take or Have? ___ a deep breath",
        "correct": "Take",
        "options": ["Make", "Do", "Take"],
        "explanation": "We 'take a deep breath' (chuqur nafas olmoq).",
    },
    {
        "id": "colloc-8",
        "category": "Collocations",
        "prompt": "Break or Change? ___ a bad habit",
        "correct": "Break",
        "options": ["Cut", "Break", "Stop"],
        "explanation": "To 'break a habit' means to stop doing something habitual.",
    },
    {
        "id": "colloc-9",
        "category": "Collocations",
        "prompt": "Save or Spend? ___ time on preparation",
        "correct": "Spend",
        "options": ["Waste", "Spend", "Lose"],
        "explanation": "We 'spend time' preparing for examinations.",
    },
    {
        "id": "colloc-10",
        "category": "Collocations",
        "prompt": "Come or Go? ___ to a sudden conclusion",
        "correct": "Come",
        "options": ["Go", "Come", "Arrive"],
        "explanation": "To 'come to a conclusion'.",
    },

    # CEFR B1 - B2 Vocabulary (Synonyms & Antonyms)
    {
        "id": "cefr-1",
        "category": "CEFR B2",
        "prompt": "Synonym of: ABUNDANT",
        "correct": "Plentiful",
        "options": ["Scarce", "Plentiful", "Fragile"],
        "explanation": "Abundant means existing in large quantities (mo'l, serob).",
    },
    {
        "id": "cefr-2",
        "category": "CEFR B2",
        "prompt": "Antonym of: ARTIFICIAL",
        "correct": "Natural",
        "options": ["Synthetic", "Fake", "Natural"],
        "explanation": "Artificial (sun'iy) is opposite of Natural (tabiiy).",
    },
    {
        "id": "cefr-3",
        "category": "CEFR B1",
        "prompt": "Synonym of: MANDATORY",
        "correct": "Compulsory",
        "options": ["Optional", "Compulsory", "Voluntary"],
        "explanation": "Mandatory means required by law or rules (majburiy).",
    },
    {
        "id": "cefr-4",
        "category": "CEFR B2",
        "prompt": "Synonym of: RELUCTANT",
        "correct": "Unwilling",
        "options": ["Eager", "Unwilling", "Enthusiastic"],
        "explanation": "Reluctant means hesitating or disinclined (istaksiz).",
    },
    {
        "id": "cefr-5",
        "category": "CEFR B2",
        "prompt": "Antonym of: EXPAND",
        "correct": "Shrink",
        "options": ["Enlarge", "Extend", "Shrink"],
        "explanation": "Expand (kengaymoq) is opposite of Shrink (kichraymoq).",
    },
    {
        "id": "cefr-6",
        "category": "CEFR B1",
        "prompt": "Synonym of: ACCURATE",
        "correct": "Precise",
        "options": ["Vague", "Precise", "Rough"],
        "explanation": "Accurate means exact and correct (aniq).",
    },
    {
        "id": "cefr-7",
        "category": "CEFR B2",
        "prompt": "Synonym of: HAZARDOUS",
        "correct": "Dangerous",
        "options": ["Safe", "Harmless", "Dangerous"],
        "explanation": "Hazardous means risky or perilous (xavfli).",
    },
    {
        "id": "cefr-8",
        "category": "CEFR B1",
        "prompt": "Antonym of: FREQUENT",
        "correct": "Rare",
        "options": ["Regular", "Rare", "Constant"],
        "explanation": "Frequent (tez-tez) is opposite of Rare (kamdan-kam).",
    },
    {
        "id": "cefr-9",
        "category": "CEFR B2",
        "prompt": "Synonym of: COMMENCE",
        "correct": "Begin",
        "options": ["Conclude", "Begin", "Halt"],
        "explanation": "Commence is formal for begin or start (boshlamoq).",
    },
    {
        "id": "cefr-10",
        "category": "CEFR B2",
        "prompt": "Antonym of: TRANSPARENT",
        "correct": "Opaque",
        "options": ["Clear", "Lucid", "Opaque"],
        "explanation": "Transparent (shaffof) is opposite of Opaque (xira, noaniq).",
    },

    # CEFR C1 Advanced Academic Words
    {
        "id": "cefr-c1-1",
        "category": "CEFR C1",
        "prompt": "Synonym of: METICULOUS",
        "correct": "Thorough",
        "options": ["Careless", "Thorough", "Hasty"],
        "explanation": "Meticulous means showing great attention to detail (o'ta sinchkov).",
    },
    {
        "id": "cefr-c1-2",
        "category": "CEFR C1",
        "prompt": "Synonym of: UBIQUITOUS",
        "correct": "Omnipresent",
        "options": ["Rare", "Unique", "Omnipresent"],
        "explanation": "Ubiquitous means found everywhere simultaneously (hamma yerda hozir).",
    },
    {
        "id": "cefr-c1-3",
        "category": "CEFR C1",
        "prompt": "Antonym of: EPHEMERAL",
        "correct": "Permanent",
        "options": ["Fleeting", "Brief", "Permanent"],
        "explanation": "Ephemeral means lasting a very short time; opposite is Permanent.",
    },
    {
        "id": "cefr-c1-4",
        "category": "CEFR C1",
        "prompt": "Synonym of: CANDID",
        "correct": "Frank",
        "options": ["Deceitful", "Frank", "Reserved"],
        "explanation": "Candid means truthful and straightforward (ochiqko'ngil, samimiy).",
    },
    {
        "id": "cefr-c1-5",
        "category": "CEFR C1",
        "prompt": "Antonym of: VOLATILE",
        "correct": "Stable",
        "options": ["Erratic", "Explosive", "Stable"],
        "explanation": "Volatile means unpredictable or liable to change rapidly.",
    },
    {
        "id": "cefr-c1-6",
        "category": "CEFR C1",
        "prompt": "Synonym of: SCRUTINIZE",
        "correct": "Examine",
        "options": ["Ignore", "Glance", "Examine"],
        "explanation": "Scrutinize means to examine or inspect closely and thoroughly.",
    },
    {
        "id": "cefr-c1-7",
        "category": "CEFR C1",
        "prompt": "Antonym of: DETRIMENTAL",
        "correct": "Beneficial",
        "options": ["Harmful", "Damaging", "Beneficial"],
        "explanation": "Detrimental means harmful or damaging (zararli).",
    },
    {
        "id": "cefr-c1-8",
        "category": "CEFR C1",
        "prompt": "Synonym of: RESILIENT",
        "correct": "Tough",
        "options": ["Fragile", "Tough", "Weak"],
        "explanation": "Resilient means able to withstand or recover quickly from difficult conditions.",
    },
    {
        "id": "cefr-c1-9",
        "category": "CEFR C1",
        "prompt": "Synonym of: ADVERSITY",
        "correct": "Hardship",
        "options": ["Prosperity", "Hardship", "Luxury"],
        "explanation": "Adversity means difficulties or misfortune (qiyinchilik).",
    },
    {
        "id": "cefr-c1-10",
        "category": "CEFR C1",
        "prompt": "Antonym of: PLAUSIBLE",
        "correct": "Unbelievable",
        "options": ["Reasonable", "Credible", "Unbelievable"],
        "explanation": "Plausible means seeming reasonable or probable (ishonarli).",
    },
]


# Curated Exam-Track Banks (IELTS, Multilevel, Digital SAT)
RUNNER_EXAM_TRACK_BANK: Dict[str, List[Dict[str, Any]]] = {
    "ielts": [
        {
            "id": "ielts-1",
            "category": "IELTS Academic",
            "questionType": "synonym",
            "prompt": "Synonym of: MITIGATE",
            "correct": "Alleviate",
            "options": ["Aggravate", "Alleviate", "Amplify"],
            "explanation": "Mitigate means to make less severe, serious, or painful (yumshatmoq).",
            "speak": "mitigate",
        },
        {
            "id": "ielts-2",
            "category": "IELTS Academic",
            "questionType": "fill_blank",
            "prompt": "Governments must adopt _____ energy policies to curb emissions.",
            "correct": "sustainable",
            "options": ["sustainable", "negligible", "arbitrary"],
            "explanation": "Sustainable energy policies can be maintained long-term without depleting resources.",
        },
        {
            "id": "ielts-3",
            "category": "IELTS Academic",
            "questionType": "synonym",
            "prompt": "Synonym of: PROLIFERATE",
            "correct": "Multiply",
            "options": ["Dwindle", "Multiply", "Stagnate"],
            "explanation": "Proliferate means to increase rapidly in number or amount.",
            "speak": "proliferate",
        },
        {
            "id": "ielts-4",
            "category": "IELTS Academic",
            "questionType": "fill_blank",
            "prompt": "Urban sprawl has a _____ effect on local biodiversity.",
            "correct": "detrimental",
            "options": ["detrimental", "lucrative", "ambiguous"],
            "explanation": "Detrimental means tending to cause harm (zararli).",
        },
        {
            "id": "ielts-5",
            "category": "IELTS Academic",
            "questionType": "synonym",
            "prompt": "Antonym of: SCARCE",
            "correct": "Abundant",
            "options": ["Abundant", "Meager", "Deficient"],
            "explanation": "Scarce (tanqis) is the opposite of abundant (mo'l).",
            "speak": "scarce",
        },
        {
            "id": "ielts-6",
            "category": "IELTS Academic",
            "questionType": "fill_blank",
            "prompt": "The study provides _____ evidence linking sleep to cognitive retention.",
            "correct": "compelling",
            "options": ["compelling", "trivial", "erratic"],
            "explanation": "Compelling evidence is convincing and persuasive.",
        },
    ],
    "multilevel": [
        {
            "id": "ml-1",
            "category": "Multilevel CEFR",
            "questionType": "fill_blank",
            "prompt": "Students are _____ to bring their ID cards to the exam hall.",
            "correct": "required",
            "options": ["required", "prevented", "hesitated"],
            "explanation": "Be required to do something means it is mandatory.",
        },
        {
            "id": "ml-2",
            "category": "Multilevel CEFR",
            "questionType": "synonym",
            "prompt": "Synonym of: RELIABLE",
            "correct": "Trustworthy",
            "options": ["Trustworthy", "Careless", "Temporary"],
            "explanation": "Reliable means consistently good in quality or performance (ishonchli).",
            "speak": "reliable",
        },
        {
            "id": "ml-3",
            "category": "Multilevel CEFR",
            "questionType": "fill_blank",
            "prompt": "She managed to _____ her fear of public speaking.",
            "correct": "overcome",
            "options": ["overcome", "postpone", "complain"],
            "explanation": "Overcome a fear means to succeed in dealing with it (yengib o'tmoq).",
        },
        {
            "id": "ml-4",
            "category": "Multilevel CEFR",
            "questionType": "synonym",
            "prompt": "Antonym of: GRADUAL",
            "correct": "Sudden",
            "options": ["Steady", "Sudden", "Smooth"],
            "explanation": "Gradual (bosqichma-bosqich) is opposite of sudden (to'satdan).",
            "speak": "gradual",
        },
        {
            "id": "ml-5",
            "category": "Multilevel CEFR",
            "questionType": "fill_blank",
            "prompt": "Regular feedback can significantly _____ student motivation.",
            "correct": "enhance",
            "options": ["enhance", "abandon", "decline"],
            "explanation": "Enhance means to intensify, increase, or further improve quality.",
        },
        {
            "id": "ml-6",
            "category": "Multilevel CEFR",
            "questionType": "synonym",
            "prompt": "Synonym of: SUFFICIENT",
            "correct": "Adequate",
            "options": ["Adequate", "Insufficient", "Excessive"],
            "explanation": "Sufficient means enough to meet the needs of a situation (yetarli).",
            "speak": "sufficient",
        },
    ],
    "sat": [
        {
            "id": "sat-1",
            "category": "Digital SAT",
            "questionType": "synonym",
            "prompt": "Synonym of: PRAGMATIC",
            "correct": "Practical",
            "options": ["Practical", "Idealistic", "Obscure"],
            "explanation": "Pragmatic means dealing with things sensibly and realistically.",
            "speak": "pragmatic",
        },
        {
            "id": "sat-2",
            "category": "Digital SAT",
            "questionType": "fill_blank",
            "prompt": "The historian's argument was _____ by newly unearthed archival letters.",
            "correct": "corroborated",
            "options": ["corroborated", "repudiated", "fabricated"],
            "explanation": "Corroborate means to confirm or give support to a statement or theory.",
        },
        {
            "id": "sat-3",
            "category": "Digital SAT",
            "questionType": "synonym",
            "prompt": "Antonym of: AMBIVALENT",
            "correct": "Decisive",
            "options": ["Decisive", "Uncertain", "Conflicted"],
            "explanation": "Ambivalent means having mixed feelings; decisive means settled and clear.",
            "speak": "ambivalent",
        },
        {
            "id": "sat-4",
            "category": "Digital SAT",
            "questionType": "fill_blank",
            "prompt": "Because the data were _____, researchers could not draw a firm conclusion.",
            "correct": "inconclusive",
            "options": ["inconclusive", "unequivocal", "lucid"],
            "explanation": "Inconclusive means not leading to a firm conclusion or result.",
        },
        {
            "id": "sat-5",
            "category": "Digital SAT",
            "questionType": "synonym",
            "prompt": "Synonym of: EPHEMERAL",
            "correct": "Transient",
            "options": ["Transient", "Enduring", "Perpetual"],
            "explanation": "Ephemeral and transient both mean lasting for a very short time.",
            "speak": "ephemeral",
        },
        {
            "id": "sat-6",
            "category": "Digital SAT",
            "questionType": "fill_blank",
            "prompt": "Her _____ analysis exposed subtle flaws that earlier reviewers missed.",
            "correct": "astute",
            "options": ["astute", "superficial", "apathetic"],
            "explanation": "Astute means having an ability to accurately assess situations.",
        },
    ],
}


def _primary_meaning(text: str, max_len: int = 32) -> str:
    raw = " ".join((text or "").strip().split())
    if not raw:
        return ""
    for sep in (":", " — ", " – ", " | ", ";", " - "):
        if sep in raw:
            head = raw.split(sep, 1)[0].strip()
            if head:
                raw = head
    if len(raw) <= max_len:
        return raw
    trimmed = raw[: max_len - 1].rstrip()
    if " " in trimmed:
        word_safe = trimmed.rsplit(" ", 1)[0].rstrip(" ,;-")
        if len(word_safe) >= max(8, max_len // 2):
            trimmed = word_safe
    return f"{trimmed}…"


def _questions_from_words(
    words: List[Any],
    category: str,
    limit: int = 40,
    extra_meaning_pool: Optional[List[str]] = None,
    extra_english_pool: Optional[List[str]] = None,
) -> List[Dict[str, Any]]:
    from apps.core.vocabulary_questions import blanked_sentence, synonyms_of

    if not words:
        return []

    all_meanings = [_primary_meaning(getattr(w, "uzbek", "")) for w in words if _primary_meaning(getattr(w, "uzbek", ""))]
    if extra_meaning_pool:
        all_meanings.extend([_primary_meaning(m) for m in extra_meaning_pool if _primary_meaning(m)])
    all_english = [str(getattr(w, "english", "")).strip() for w in words if str(getattr(w, "english", "")).strip()]
    if extra_english_pool:
        all_english.extend([str(e).strip() for e in extra_english_pool if str(e).strip()])

    fallback_meanings = ["vaqt", "joy", "g'oya", "harakat", "natija", "o'zgarish"]
    fallback_english = ["concept", "method", "factor", "impact", "system", "process"]

    shuffled = list(words)
    random.shuffle(shuffled)
    selected = shuffled[: min(limit, len(shuffled))]

    result: List[Dict[str, Any]] = []
    for idx, w in enumerate(selected):
        eng = str(getattr(w, "english", "") or "").strip()
        uzb = _primary_meaning(getattr(w, "uzbek", ""))
        wid = str(getattr(w, "id", "") or f"w-{idx}")
        if not eng or not uzb:
            continue

        context_raw = str(getattr(w, "context_sentence", "") or "").strip()
        syns = synonyms_of(w)
        blanked = blanked_sentence(w)
        audio_url = str(getattr(w, "audio_url", "") or "").strip() or None
        pronunciation = str(getattr(w, "pronunciation", "") or "").strip() or None

        # Choose a rich grounded question type without ever spoiling the answer
        available_modes: List[str] = ["translation"]
        if syns:
            available_modes.append("synonym")
        if blanked:
            available_modes.append("fill_blank")
        if audio_url:
            available_modes.append("audio")

        q_type = available_modes[idx % len(available_modes)]

        if q_type == "synonym":
            correct = random.choice(syns)
            excluded = {s.lower() for s in syns} | {eng.lower()}
            pool = list({e for e in all_english if e.lower() not in excluded})
            if len(pool) < 2:
                pool.extend([f for f in fallback_english if f.lower() not in excluded and f not in pool])
            distractors = random.sample(pool, min(2, len(pool)))
            opts = [correct, *distractors]
            random.shuffle(opts)
            result.append({
                "id": f"vset-{wid}",
                "wordId": wid,
                "category": category,
                "questionType": "synonym",
                "prompt": f"Synonym of: {eng}",
                "correct": correct,
                "options": opts,
                "explanation": context_raw or f"{eng} — {uzb}",
                "speak": eng,
                "audioUrl": audio_url,
                "pronunciation": pronunciation,
                "_english": eng,
                "_uzbek": uzb,
            })
        elif q_type == "fill_blank":
            # ANTI-SPOILER: never ship speak / audioUrl / pronunciation when the English word is the answer!
            pool = list({e for e in all_english if e.lower() != eng.lower()})
            if len(pool) < 2:
                pool.extend([f for f in fallback_english if f.lower() != eng.lower() and f not in pool])
            distractors = random.sample(pool, min(2, len(pool)))
            opts = [eng, *distractors]
            random.shuffle(opts)
            result.append({
                "id": f"vset-{wid}",
                "wordId": wid,
                "category": category,
                "questionType": "fill_blank",
                "prompt": blanked,
                "correct": eng,
                "options": opts,
                "explanation": f"{eng} — {uzb}",
                "speak": None,
                "audioUrl": None,
                "pronunciation": None,
                "_english": eng,
                "_uzbek": uzb,
            })
        elif q_type == "audio":
            # ANTI-SPOILER: audio speaks English word; options are Uzbek meanings
            pool = list({m for m in all_meanings if m.lower() != uzb.lower()})
            if len(pool) < 2:
                pool.extend([f for f in fallback_meanings if f.lower() != uzb.lower() and f not in pool])
            distractors = random.sample(pool, min(2, len(pool)))
            opts = [uzb, *distractors]
            random.shuffle(opts)
            result.append({
                "id": f"vset-{wid}",
                "wordId": wid,
                "category": category,
                "questionType": "audio",
                "prompt": "Listen & choose meaning",
                "correct": uzb,
                "options": opts,
                "explanation": f"{eng} — {uzb}",
                "speak": eng,
                "audioUrl": audio_url,
                "pronunciation": None,
                "_english": eng,
                "_uzbek": uzb,
            })
        else:
            pool = list({m for m in all_meanings if m.lower() != uzb.lower()})
            if len(pool) < 2:
                pool.extend([f for f in fallback_meanings if f.lower() != uzb.lower() and f not in pool])
            distractors = random.sample(pool, min(2, len(pool)))
            opts = [uzb, *distractors]
            random.shuffle(opts)
            result.append({
                "id": f"vset-{wid}",
                "wordId": wid,
                "category": category,
                "questionType": "translation",
                "prompt": eng,
                "correct": uzb,
                "options": opts,
                "explanation": context_raw,
                "speak": eng,
                "audioUrl": audio_url,
                "pronunciation": pronunciation,
                "_english": eng,
                "_uzbek": uzb,
            })
    return result


def _strip_internal_fields(questions: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    return [{k: v for k, v in q.items() if not k.startswith("_")} for q in questions]


def _resolve_visible_set(set_id: str, user: Optional[User] = None):
    from apps.core.models import VocabularySet
    from apps.core.vocabulary_views import visible_collections

    qs = VocabularySet.objects.select_related("group").filter(id=set_id)
    if user is not None and getattr(user, "is_authenticated", False):
        vis = visible_collections(user)
        if vis is not None:
            qs = qs.filter(vis)
    else:
        qs = qs.filter(is_public=True, group_id__isnull=True)
    return qs.first()


def _questions_from_vocabulary_set(
    set_id: str,
    limit: int = 40,
    user: Optional[User] = None,
    word_ids: Optional[List[str]] = None,
) -> List[Dict[str, Any]]:
    from apps.core.models import VocabularyWord

    vocab_set = _resolve_visible_set(set_id, user=user)
    if vocab_set is None:
        return []
    all_words = list(VocabularyWord.objects.filter(set_id=vocab_set.id, is_archived=False))
    if not all_words:
        return []
    target_words = all_words
    if word_ids:
        wanted = {str(wid).strip() for wid in word_ids if str(wid).strip()}
        filtered = [w for w in all_words if w.id in wanted or f"vset-{w.id}" in wanted]
        if filtered:
            target_words = filtered
    from apps.core.vocabulary_service import borrow_platform_distractors

    extra_uzb = [w.uzbek for w in all_words]
    extra_eng = [w.english for w in all_words]
    if len(all_words) < 4:
        extra_uzb.extend(
            borrow_platform_distractors(vocab_set, field="uzbek", exclude_values=set(extra_uzb), needed=12)
        )
        extra_eng.extend(
            borrow_platform_distractors(vocab_set, field="english", exclude_values=set(extra_eng), needed=12)
        )
    return _questions_from_words(
        target_words,
        category=vocab_set.title or "Vocabulary Set",
        limit=limit,
        extra_meaning_pool=extra_uzb,
        extra_english_pool=extra_eng,
    )


def _questions_from_assignment(
    assignment_id: str,
    user: Optional[User],
    limit: int = 40,
    word_ids: Optional[List[str]] = None,
) -> tuple[List[Dict[str, Any]], Dict[str, Any]]:
    from types import SimpleNamespace
    from apps.core import classrooms, vocabulary_collections, vocabulary_homework
    from apps.core.models import HomeworkAssignment

    if user is None or not getattr(user, "is_authenticated", False):
        raise ContractAPIException("UNAUTHORIZED", "Avval tizimga kiring", 401)

    role = getattr(user, "role", None)
    if role == "student":
        assignment = vocabulary_homework.assignment_for_student(user.id, assignment_id)
    elif role in ("teacher", "admin", "super_admin"):
        assignment = HomeworkAssignment.objects.select_related("cohort", "vocabulary_set").filter(
            id=assignment_id, vocabulary_set_id__isnull=False,
        ).first()
        if assignment is None:
            raise ContractAPIException("NOT_FOUND", "Vazifa topilmadi", 404)
        if role == "teacher" and classrooms.teacher_id(assignment.cohort) != user.id:
            raise ContractAPIException("FORBIDDEN", "Bu vazifa sizga tegishli emas", 403)
    else:
        raise ContractAPIException("FORBIDDEN", "Ruxsat yo'q", 403)

    revision = vocabulary_collections.assignment_revision(assignment)
    all_words = [
        SimpleNamespace(
            id=w["id"],
            english=w["english"],
            uzbek=w["uzbek"],
            context_sentence=w.get("contextSentence") or "",
            part_of_speech=w.get("partOfSpeech") or "",
            audio_url=w.get("audioUrl") or "",
            pronunciation=w.get("pronunciation") or "",
            synonyms=list(w.get("synonyms") or []),
        )
        for w in revision.get("words") or []
    ]
    target_words = all_words
    if word_ids:
        wanted = {str(wid).strip() for wid in word_ids if str(wid).strip()}
        filtered = [w for w in all_words if w.id in wanted or f"vset-{w.id}" in wanted]
        if filtered:
            target_words = filtered

    from apps.core.vocabulary_service import borrow_platform_distractors

    extra_uzb = [w.uzbek for w in all_words]
    extra_eng = [w.english for w in all_words]
    if len(all_words) < 4:
        extra_uzb.extend(
            borrow_platform_distractors(
                getattr(assignment, "vocabulary_set", None),
                field="uzbek",
                exclude_values=set(extra_uzb),
                needed=12,
            )
        )
        extra_eng.extend(
            borrow_platform_distractors(
                getattr(assignment, "vocabulary_set", None),
                field="english",
                exclude_values=set(extra_eng),
                needed=12,
            )
        )

    questions = _questions_from_words(
        target_words,
        category=assignment.title or revision.get("title") or "Vocabulary Assignment",
        limit=limit,
        extra_meaning_pool=extra_uzb,
        extra_english_pool=extra_eng,
    )
    meta = {
        "assignmentId": assignment.id,
        "assignmentTitle": assignment.title,
        "setId": assignment.vocabulary_set_id,
        "setTitle": revision.get("title") or "",
        "deadline": assignment.deadline.isoformat() if assignment.deadline else None,
        "minPassPercent": assignment.min_pass_percent,
        "activityMode": assignment.vocabulary_activity,
        "groupName": classrooms.name(assignment.cohort),
    }
    return questions, meta


def _questions_from_missed_words(
    user: Optional[User],
    limit: int = 40,
    set_id: Optional[str] = None,
    word_ids: Optional[List[str]] = None,
) -> List[Dict[str, Any]]:
    from apps.core.models import UserWeakWord, VocabularyWord

    if user is None or not getattr(user, "is_authenticated", False):
        raise ContractAPIException("UNAUTHORIZED", "Avval tizimga kiring", 401)

    qs = (
        UserWeakWord.objects.filter(student_id=user.id)
        .select_related("word")
        .order_by("is_mastered", "-mistake_count", "-last_reviewed")
    )
    if set_id:
        qs = qs.filter(word__set_id=set_id)
    if word_ids:
        cleaned = [wid.removeprefix("vset-") for wid in word_ids if wid]
        qs = qs.filter(word_id__in=cleaned)

    weak_words = [rec.word for rec in qs[:limit] if rec.word and not rec.word.is_archived]
    if not weak_words:
        return []

    distractor_rows = list(
        VocabularyWord.objects.filter(is_archived=False, set__is_public=True)
        .values_list("english", "uzbek")[:60]
    )
    extra_eng = [row[0] for row in distractor_rows]
    extra_uzb = [row[1] for row in distractor_rows]
    return _questions_from_words(
        weak_words,
        category="My Saved & Missed Words",
        limit=limit,
        extra_meaning_pool=extra_uzb,
        extra_english_pool=extra_eng,
    )


def _questions_from_exam_track(
    track: str,
    limit: int = 40,
    user: Optional[User] = None,
) -> List[Dict[str, Any]]:
    from django.db.models import Q
    from apps.core.models import VocabularySet, VocabularyWord
    from apps.core.vocabulary_views import visible_collections

    normalized = track.strip().lower()
    if normalized not in ("ielts", "multilevel", "sat"):
        return []

    sets_qs = VocabularySet.objects.filter(Q(exam_track=normalized) | Q(level__iexact=normalized))
    if user is not None and getattr(user, "is_authenticated", False):
        vis = visible_collections(user)
        if vis is not None:
            sets_qs = sets_qs.filter(vis)
    else:
        sets_qs = sets_qs.filter(is_public=True, group_id__isnull=True)

    set_ids = list(sets_qs.values_list("id", flat=True)[:25])
    words = list(VocabularyWord.objects.filter(set_id__in=set_ids, is_archived=False)[:limit]) if set_ids else []
    track_label = {"ielts": "IELTS Academic", "multilevel": "Multilevel CEFR", "sat": "Digital SAT"}[normalized]
    questions = _questions_from_words(words, category=track_label, limit=limit) if words else []

    bank = list(RUNNER_EXAM_TRACK_BANK.get(normalized, []))
    random.shuffle(bank)
    for item in bank:
        if len(questions) >= limit:
            break
        opts = list(item["options"])
        random.shuffle(opts)
        questions.append({
            "id": item["id"],
            "category": item["category"],
            "questionType": item.get("questionType", "translation"),
            "prompt": item["prompt"],
            "correct": item["correct"],
            "options": opts,
            "explanation": item.get("explanation", ""),
            "speak": item.get("speak"),
            "audioUrl": None,
            "pronunciation": None,
        })
    return questions[:limit]


def get_runner_questions_bundle(
    limit: int = 40,
    category: Optional[str] = None,
    set_id: Optional[str] = None,
    assignment_id: Optional[str] = None,
    track: Optional[str] = None,
    mode: Optional[str] = None,
    word_ids: Optional[List[str]] = None,
    user: Optional[User] = None,
) -> tuple[List[Dict[str, Any]], Dict[str, Any]]:
    """Return (questions_with_internal_meta, context_meta) for any Runner source."""
    meta: Dict[str, Any] = {
        "sourceMode": "mix",
        "setId": None,
        "assignmentId": None,
        "examTrack": "",
    }

    if assignment_id:
        questions, assign_meta = _questions_from_assignment(
            assignment_id, user=user, limit=limit, word_ids=word_ids,
        )
        meta.update(assign_meta)
        meta["sourceMode"] = "assignment"
        return questions, meta

    if mode and mode.strip().lower() in ("missed", "weak", "saved"):
        questions = _questions_from_missed_words(user=user, limit=limit, set_id=set_id, word_ids=word_ids)
        meta["sourceMode"] = "missed"
        meta["setId"] = set_id
        if not questions:
            meta["emptyReason"] = "no_missed_words"
        return questions, meta

    if set_id:
        set_questions = _questions_from_vocabulary_set(set_id, limit=limit, user=user, word_ids=word_ids)
        if set_questions:
            meta["sourceMode"] = "set"
            meta["setId"] = set_id
            return set_questions, meta
        # If user explicitly requested a private/inaccessible set, enforce 404 when authenticated
        if user is not None and getattr(user, "is_authenticated", False):
            from apps.core.models import VocabularySet
            if VocabularySet.objects.filter(id=set_id).exists():
                raise ContractAPIException("VOCABULARY_SET_NOT_FOUND", "Lug'at to'plami topilmadi", 404)

    if track and track.strip().lower() in ("ielts", "multilevel", "sat"):
        norm_track = track.strip().lower()
        track_questions = _questions_from_exam_track(norm_track, limit=limit, user=user)
        if track_questions:
            meta["sourceMode"] = "track"
            meta["examTrack"] = norm_track
            return track_questions, meta

    pool = list(RUNNER_QUESTION_BANK)
    if category:
        filtered = [q for q in pool if q["category"].lower() == category.lower()]
        if filtered:
            pool = filtered
            meta["sourceMode"] = "category"

    if word_ids:
        wanted = {str(w).strip() for w in word_ids if str(w).strip()}
        filtered = [q for q in pool if q["id"] in wanted]
        if filtered:
            pool = filtered

    random.shuffle(pool)
    selected = pool[: min(limit, len(pool))]

    result = []
    for item in selected:
        opts = list(item["options"])
        random.shuffle(opts)
        result.append({
            "id": item["id"],
            "category": item["category"],
            "questionType": "translation",
            "prompt": item["prompt"],
            "correct": item["correct"],
            "options": opts,
            "explanation": item.get("explanation", ""),
        })

    return result, meta


def get_runner_questions(
    limit: int = 40,
    category: Optional[str] = None,
    set_id: Optional[str] = None,
    assignment_id: Optional[str] = None,
    track: Optional[str] = None,
    mode: Optional[str] = None,
    word_ids: Optional[List[str]] = None,
    user: Optional[User] = None,
) -> List[Dict[str, Any]]:
    """Return a randomized batch of 3-lane vocabulary questions."""
    questions, _ = get_runner_questions_bundle(
        limit=limit,
        category=category,
        set_id=set_id,
        assignment_id=assignment_id,
        track=track,
        mode=mode,
        word_ids=word_ids,
        user=user,
    )
    return _strip_internal_fields(questions)


# ── Server-authoritative scoring ───────────────────────────────────────────────
# The client renders the game, so it knows each question's answer. Points are
# therefore computed only from what the server can check: the questions it issued
# for this game, the order of the submitted choices, and its own clock.
RUNNER_DAILY_POINTS_CAP = 300          # owner decision, per student per local day
RUNNER_GAME_POINTS_CAP = 150           # per game (unchanged)
RUNNER_LIVES = 3                       # the game ends at the third mistake
RUNNER_MIN_SECONDS_PER_GATE = 1.0      # fastest gate rate the game can produce
RUNNER_MAX_SPEED_MPS = 45.0            # existing physical speed bound
RUNNER_SESSION_TTL = 2 * 60 * 60
RUNNER_LOG_PREFIX = "Subway Vocab Runner:"


def _session_key(session_id: str) -> str:
    return f"runner:session:{session_id}"


def _result_key(session_id: str) -> str:
    return f"runner:result:{session_id}"


def start_runner_session(
    user: User,
    questions: List[Dict[str, Any]],
    *,
    set_id: Optional[str] = None,
    assignment_id: Optional[str] = None,
    source_mode: str = "mix",
    exam_track: str = "",
) -> str:
    """Remember the issued questions, scope metadata, and start time for one authenticated game."""
    session_id = str(uuid4())
    cache.set(_session_key(session_id), {
        "userId": user.id,
        "startedAt": timezone.now().timestamp(),
        "setId": set_id,
        "assignmentId": assignment_id,
        "sourceMode": source_mode,
        "examTrack": exam_track,
        "answers": {q["id"]: q["correct"] for q in questions},
        "prompts": {q["id"]: q.get("prompt") or "" for q in questions},
        "wordIds": {q["id"]: q.get("wordId") for q in questions if q.get("wordId")},
        "wordMeta": {
            q["id"]: {
                "english": q.get("_english") or q.get("prompt") or "",
                "uzbek": q.get("_uzbek") or q.get("correct") or "",
            }
            for q in questions
        },
    }, RUNNER_SESSION_TTL)
    return session_id


def replay_score_detailed(issued: Dict[str, str], answers: Any) -> tuple[int, int, list, int, int, Dict[str, str]]:
    """Recompute (score, correct, mistakes, best_streak, total_answered, chosen_map)."""
    score, combo, streak, best_streak, correct, mistakes, seen = 0, 1, 0, 0, 0, [], set()
    chosen_map: Dict[str, str] = {}
    for item in answers if isinstance(answers, list) else []:
        if not isinstance(item, dict):
            continue
        qid = str(item.get("questionId") or "")
        if qid not in issued or qid in seen:
            continue
        seen.add(qid)
        raw_chosen = str(item.get("chosen") or "").strip()
        chosen_map[qid] = raw_chosen
        if raw_chosen and raw_chosen.lower() == str(issued[qid]).strip().lower():
            score += 100 * combo
            combo += 1
            streak += 1
            if streak > best_streak:
                best_streak = streak
            correct += 1
        else:
            combo = 1
            streak = 0
            mistakes.append(qid)
            if len(mistakes) >= RUNNER_LIVES:
                break
    return score, correct, mistakes, best_streak, correct + len(mistakes), chosen_map


def replay_score(issued: Dict[str, str], answers: Any) -> tuple[int, int, list]:
    """Recompute (score, correct, mistakes) from the ordered choices with the game's
    own rule: +100 x combo per correct gate, a mistake resets the combo, the game
    ends at the third mistake. Unknown or repeated questions are ignored."""
    score, correct, mistakes, _, _, _ = replay_score_detailed(issued, answers)
    return score, correct, mistakes


def runner_xp(score: int, correct: int) -> int:
    if score <= 0 and correct <= 0:
        return 0
    return max(5, min(RUNNER_GAME_POINTS_CAP, int(score // 15) + int(correct * 5)))


def points_today(student_id: str) -> int:
    start = timezone.localtime().replace(hour=0, minute=0, second=0, microsecond=0)
    return PointsLog.objects.filter(student_id=student_id, reason__startswith=RUNNER_LOG_PREFIX,
                                    created_at__gte=start).aggregate(total=Sum("change"))["total"] or 0


def _submit_session(user: User, session_id: str, data: Dict[str, Any]) -> Dict[str, Any]:
    # Idempotent: a retried POST for a finished game returns the stored result.
    done = cache.get(_result_key(session_id))
    if done is not None:
        return dict(done, replayed=True)
    session = cache.get(_session_key(session_id))
    if not session or session.get("userId") != user.id:
        raise ContractAPIException("RUNNER_SESSION_INVALID",
            "O'yin sessiyasi topilmadi yoki muddati tugagan. Yangi o'yin boshlang.", 400)
    # Claim the session once; a concurrent duplicate request loses here.
    if not cache.add(f"runner:claim:{session_id}", 1, RUNNER_SESSION_TTL):
        done = cache.get(_result_key(session_id))
        if done is not None:
            return dict(done, replayed=True)
        raise ContractAPIException("RUNNER_SUBMIT_IN_PROGRESS", "Natija allaqachon saqlanmoqda", 409)

    elapsed = max(1.0, timezone.now().timestamp() - float(session["startedAt"]))
    answers = data.get("answers") or []
    score, correct, mistake_ids, best_streak, gates, chosen_map = replay_score_detailed(session["answers"], answers)
    if gates and elapsed < gates * RUNNER_MIN_SECONDS_PER_GATE:
        cache.delete(f"runner:claim:{session_id}")
        raise ContractAPIException("CHEATING_DETECTED",
            "Javoblar o'yin imkon beradiganidan tezroq yuborildi. Natija bekor qilindi.", 400)
    # Distance is display-only; never more than the server clock allows.
    distance = min(max(0.0, float(data.get("distance_meters") or 0.0)), elapsed * RUNNER_MAX_SPEED_MPS)
    earned = runner_xp(score, correct)
    accuracy_percent = round(100.0 * correct / gates, 1) if gates else 0.0

    prompts = session.get("prompts") or {}
    word_ids_map = session.get("wordIds") or {}
    word_meta_map = session.get("wordMeta") or {}
    missed_payload: List[Dict[str, Any]] = []
    for qid in mistake_ids:
        meta = word_meta_map.get(qid) or {}
        missed_payload.append({
            "questionId": qid,
            "wordId": word_ids_map.get(qid),
            "prompt": prompts.get(qid) or "",
            "correct": session["answers"].get(qid) or "",
            "chosen": chosen_map.get(qid) or "",
            "english": meta.get("english") or prompts.get(qid) or "",
            "uzbek": meta.get("uzbek") or session["answers"].get(qid) or "",
        })

    set_id = session.get("setId")
    assignment_id = session.get("assignmentId")
    source_mode = session.get("sourceMode") or "mix"
    exam_track = session.get("examTrack") or ""

    awarded, total_xp, saved = 0, None, False
    runner_session_id = None
    assignment_completed = False
    assignment_passed = None
    is_student = getattr(user, "role", None) == "student"
    with transaction.atomic():
        profile = StudentProfile.objects.select_for_update().filter(user_id=user.id).first() if is_student else None
        if profile is not None:
            awarded = max(0, min(earned, RUNNER_DAILY_POINTS_CAP - points_today(profile.pk)))
            if awarded:
                StudentProfile.objects.filter(pk=profile.pk).update(current_points=F("current_points") + awarded)
                PointsLog.objects.create(
                    id=str(uuid4()), student_id=profile.pk, change=awarded, by_user_id=user.id,
                    created_at=timezone.now(),
                    reason=f"{RUNNER_LOG_PREFIX} +{score} pts ({int(distance)}m, {correct} words)",
                )
            total_xp = StudentProfile.objects.filter(pk=profile.pk).values_list("current_points", flat=True).first()
            saved = True

        # Persist RunnerGameSession for analytics, leaderboards, and homework reporting
        from apps.core.models import HomeworkAssignment, HomeworkSubmission, RunnerGameSession, VocabularySet
        from apps.core import classrooms

        valid_set_id = set_id if (set_id and VocabularySet.objects.filter(id=set_id).exists()) else None
        assignment_obj = (
            HomeworkAssignment.objects.select_related("cohort").filter(id=assignment_id).first()
            if assignment_id else None
        )
        valid_assignment_id = assignment_obj.id if assignment_obj else None
        if valid_set_id is None and assignment_obj and assignment_obj.vocabulary_set_id:
            valid_set_id = assignment_obj.vocabulary_set_id

        runner_row = RunnerGameSession.objects.create(
            student_id=user.id,
            vocabulary_set_id=valid_set_id,
            assignment_id=valid_assignment_id,
            source_mode=source_mode,
            exam_track=exam_track,
            score=score,
            correct_count=correct,
            total_answered=gates,
            accuracy_percent=accuracy_percent,
            best_streak=best_streak,
            distance_meters=round(distance, 1),
            duration_seconds=round(elapsed, 1),
            xp_earned=awarded,
            missed_words=missed_payload,
        )
        runner_session_id = runner_row.id

        # If linked to a group vocabulary homework assignment, sync HomeworkSubmission for enrolled students
        if (
            is_student
            and assignment_obj is not None
            and assignment_obj.vocabulary_activity in ("runner", "any")
            and classrooms.is_member(assignment_obj.cohort, user.id)
        ):
            now = timezone.now()
            pct_int = round(accuracy_percent)
            passed = pct_int >= assignment_obj.min_pass_percent
            existing_sub = HomeworkSubmission.objects.filter(assignment=assignment_obj, student_id=user.id).first()
            if existing_sub is None:
                HomeworkSubmission.objects.create(
                    assignment=assignment_obj,
                    student_id=user.id,
                    score_percent=pct_int,
                    is_passed=passed,
                    status="graded",
                    source="vocabulary_runner",
                    attempt_id=runner_row.id,
                    graded_at=now,
                )
                assignment_completed = True
                assignment_passed = passed
            elif existing_sub.source == "vocabulary_runner":
                if pct_int >= existing_sub.score_percent:
                    existing_sub.score_percent = pct_int
                    existing_sub.is_passed = existing_sub.is_passed or passed
                    existing_sub.attempt_id = runner_row.id
                    existing_sub.graded_at = now
                    existing_sub.save(update_fields=["score_percent", "is_passed", "attempt_id", "graded_at"])
                assignment_completed = True
                assignment_passed = existing_sub.is_passed
            else:
                assignment_completed = True
                assignment_passed = existing_sub.is_passed

    # Weak words come from the mistakes the server itself counted, never from the client's list.
    _record_weak_words(user, missed_payload)

    capped = saved and awarded < earned
    result = {
        "runnerSessionId": runner_session_id,
        "score": score,
        "distance_meters": round(distance, 1),
        "correct_count": correct,
        "total_answered": gates,
        "accuracy_percent": accuracy_percent,
        "best_streak": best_streak,
        "duration_seconds": round(elapsed, 1),
        "xp_earned": awarded,
        "xp_calculated": earned,
        "daily_cap": RUNNER_DAILY_POINTS_CAP,
        "daily_cap_reached": capped,
        "total_xp": total_xp,
        "saved": saved,
        "setId": set_id,
        "assignmentId": assignment_id,
        "missedWords": missed_payload,
        "assignmentCompleted": assignment_completed,
        "assignmentPassed": assignment_passed,
        "userName": getattr(user, "name", None) or "Student",
        "message": (f"+{awarded} XP added to your account." + (" Daily limit reached." if capped else ""))
                   if saved else "Run recorded. XP is awarded to student accounts only.",
    }
    cache.set(_result_key(session_id), result, RUNNER_SESSION_TTL)
    cache.delete(_session_key(session_id))
    return result


def _record_weak_words(user: User, mistakes: Any) -> None:
    if not mistakes or not isinstance(mistakes, list):
        return
    from apps.core.models import UserWeakWord, VocabularyWord
    for m in mistakes[:10]:
        if not isinstance(m, dict):
            continue
        word_obj = None
        wid = str(m.get("wordId") or "").strip()
        if wid:
            word_obj = VocabularyWord.objects.filter(id=wid).first()
        if word_obj is None:
            target_prompt = str(m.get("english") or m.get("prompt") or m.get("correct") or "").strip()
            word_obj = VocabularyWord.objects.filter(english__iexact=target_prompt).first() if target_prompt else None
        if word_obj:
            weak, created = UserWeakWord.objects.get_or_create(
                student_id=user.id, word_id=word_obj.id,
                defaults={"mistake_count": 1, "correct_streak": 0, "is_mastered": False},
            )
            if not created:
                weak.mistake_count += 1
                weak.correct_streak = 0
                weak.is_mastered = False
                weak.save(update_fields=["mistake_count", "correct_streak", "is_mastered", "last_reviewed"])


def submit_runner_score(user: Optional[User], data: Dict[str, Any]) -> Dict[str, Any]:
    """Authenticated games are scored only from a server session (see above).
    Guests get a preview of their client-side result; nothing is saved."""
    if user and getattr(user, "is_authenticated", False):
        session_id = str(data.get("sessionId") or "").strip()
        if not session_id:
            raise ContractAPIException("RUNNER_SESSION_REQUIRED",
                "O'yin sessiyasi yo'q. Sahifani yangilab, yangi o'yin boshlang.", 400)
        return _submit_session(user, session_id, data)

    score = max(0, int(data.get("score") or 0))
    distance_meters = max(0.0, float(data.get("distance_meters") or 0.0))
    duration_seconds = max(1.0, float(data.get("duration_seconds") or 1.0))
    correct_count = max(0, int(data.get("correct_count") or 0))

    speed = distance_meters / duration_seconds
    if speed > RUNNER_MAX_SPEED_MPS and distance_meters > 100:
        raise ContractAPIException(
            "CHEATING_DETECTED",
            "O'yin tezligi jismoniy chegaralardan oshib ketgan. Natija bekor qilindi.",
            400,
        )
    max_plausible_score = (correct_count * 300) + int(distance_meters * 4) + 500
    if score > max_plausible_score and score > 200:
        raise ContractAPIException(
            "CHEATING_DETECTED",
            "To'plangan ball va javoblar soni o'rtasida nomuvofiqlik aniqlandi.",
            400,
        )
    xp_earned = max(5, min(RUNNER_GAME_POINTS_CAP, int(score // 15) + int(correct_count * 5)))
    return {
        "score": score,
        "distance_meters": round(distance_meters, 1),
        "correct_count": correct_count,
        "duration_seconds": round(duration_seconds, 1),
        "xp_earned": xp_earned,
        "total_xp": xp_earned,
        "saved": False,
        "userName": "Runner",
        "message": "Natija qayd etildi (XP saqlash uchun tizimga kiring)",
    }


def get_runner_leaderboard(
    limit: int = 10,
    group_id: Optional[str] = None,
    assignment_id: Optional[str] = None,
    set_id: Optional[str] = None,
    actor: Optional[User] = None,
) -> List[Dict[str, Any]]:
    """Return top runner high scores (global weekly PointsLog, or scoped by assignment/group/set)."""
    if assignment_id or group_id or set_id:
        from apps.core.models import HomeworkAssignment, RunnerGameSession
        from apps.core import classrooms, groups as groups_mod
        from apps.core.classroom_roster import member_profiles

        qs = RunnerGameSession.objects.select_related("student")
        if assignment_id:
            if actor is None or not getattr(actor, "is_authenticated", False):
                raise ContractAPIException("UNAUTHORIZED", "Avval tizimga kiring", 401)
            assignment = HomeworkAssignment.objects.select_related("cohort").filter(id=assignment_id).first()
            if assignment is None:
                raise ContractAPIException("NOT_FOUND", "Vazifa topilmadi", 404)
            role = getattr(actor, "role", None)
            if role == "student" and not classrooms.is_member(assignment.cohort, actor.id):
                raise ContractAPIException("FORBIDDEN", "Vazifa bu o'quvchiga biriktirilmagan", 403)
            if role == "teacher" and classrooms.teacher_id(assignment.cohort) != actor.id:
                raise ContractAPIException("FORBIDDEN", "Bu guruh sizga tegishli emas", 403)
            qs = qs.filter(assignment_id=assignment_id)
        elif group_id:
            if actor is None or not getattr(actor, "is_authenticated", False):
                raise ContractAPIException("UNAUTHORIZED", "Avval tizimga kiring", 401)
            role = getattr(actor, "role", None)
            if role == "teacher":
                groups_mod.assert_manages_group(actor, groups_mod.get_group(group_id))
            elif role == "student":
                if not member_profiles(group_id).filter(user_id=actor.id).exists():
                    raise ContractAPIException("FORBIDDEN", "Siz ushbu guruhga a'zo emassiz", 403)
            elif role not in ("admin", "super_admin"):
                raise ContractAPIException("FORBIDDEN", "Ruxsat yo'q", 403)
            member_ids = list(member_profiles(group_id).values_list("user_id", flat=True))
            qs = qs.filter(student_id__in=member_ids)
            if set_id:
                qs = qs.filter(vocabulary_set_id=set_id)
        elif set_id:
            vocab_set = _resolve_visible_set(set_id, user=actor)
            if vocab_set is None:
                raise ContractAPIException("VOCABULARY_SET_NOT_FOUND", "Lug'at to'plami topilmadi", 404)
            qs = qs.filter(vocabulary_set_id=set_id)

        best_by_student: Dict[str, Dict[str, Any]] = {}
        for row in qs.order_by("-score", "-accuracy_percent", "-created_at"):
            sid = row.student_id
            existing = best_by_student.get(sid)
            if existing is None:
                best_by_student[sid] = {
                    "studentId": sid,
                    "name": getattr(row.student, "name", None) or "Student",
                    "score": row.score,
                    "accuracy": round(row.accuracy_percent, 1),
                    "bestStreak": row.best_streak,
                    "xp": row.xp_earned,
                    "runs": 1,
                    "date": row.created_at.strftime("%Y-%m-%d %H:%M") if row.created_at else "",
                }
            else:
                existing["runs"] += 1
                existing["xp"] += row.xp_earned
                if row.best_streak > existing["bestStreak"]:
                    existing["bestStreak"] = row.best_streak

        ranked = sorted(best_by_student.values(), key=lambda r: (-r["score"], -r["accuracy"], r["name"]))[:limit]
        return [{"rank": idx, **entry} for idx, entry in enumerate(ranked, 1)]

    leaderboard = []
    try:
        cutoff = timezone.now() - timezone.timedelta(days=7)
        logs = list(
            PointsLog.objects.filter(reason__startswith="Subway Vocab Runner:", created_at__gte=cutoff)
            .select_related("student__user")
            .order_by("-change", "-created_at")[:limit]
        )

        for rank, log in enumerate(logs, 1):
            u = getattr(log.student, "user", None)
            leaderboard.append({
                "rank": rank,
                "name": getattr(u, "name", None) or f"Player {rank}",
                "xp": log.change,
                "reason": log.reason,
                "date": log.created_at.strftime("%Y-%m-%d %H:%M"),
            })
    except Exception:
        pass

    if not leaderboard:
        # Fallback high scores
        leaderboard = [
            {"rank": 1, "name": "Azamat K.", "xp": 145, "reason": "Score: 1850 pts (1200m)", "date": "Bugun"},
            {"rank": 2, "name": "Madina U.", "xp": 130, "reason": "Score: 1620 pts (1050m)", "date": "Bugun"},
            {"rank": 3, "name": "Javohir T.", "xp": 115, "reason": "Score: 1400 pts (900m)", "date": "Kecha"},
        ]

    return leaderboard
