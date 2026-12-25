"""Fundamental -> IELTS Entry Exam Module (4-Part Schema, Template & Validation).

Parts (105 marks total by default):
- Part A: Writing Task 1 Translation (15 UZ -> EN sentences, 2 marks each = 30 marks)
- Part B: Writing Task 2 Translation (15 UZ -> EN essay sentences, 2 marks each = 30 marks)
- Part C: Grammar (40 marks across 8 grouped sub-sections, including multi-gap items)
- Part D: Reading Comprehension (Passage + TRUE / FALSE / NOT GIVEN, 5 marks)
"""
from __future__ import annotations

import hashlib
import json
from typing import Any

from common.api.exceptions import ContractAPIException

ENTRY_EXAM_SCHEMA_VERSION = "entry-exam-1.0"
ENTRY_EXAM_SUBTYPE = "ielts_entry_exam"
GE_EXAM_FORMAT_TAG = "general_english_exam_v1"

DEFAULT_PASSING_SCORE_PERCENT = 70

GRAMMAR_SUBSECTIONS: tuple[tuple[str, str], ...] = (
    ("tenses", "Tenses"),
    ("articles", "Articles"),
    ("comparatives_superlatives", "Comparatives & Superlatives"),
    ("passive", "Passive Voice"),
    ("conditionals", "Conditionals"),
    ("relative_clauses", "Relative Clauses"),
    ("subject_verb_agreement", "Subject–Verb Agreement"),
    ("linking_words", "Linking Words"),
)
GRAMMAR_SUBSECTION_LABELS: dict[str, str] = dict(GRAMMAR_SUBSECTIONS)

ALLOWED_ENTRY_GRAMMAR_KINDS = {"mcq", "gap_fill", "multi_gap", "error_correction"}
ALLOWED_ENTRY_READING_KINDS = {"tfng", "true_false_notgiven", "mcq", "short_answer"}
TFNG_CANONICAL_MAP: dict[str, str] = {
    "t": "TRUE",
    "true": "TRUE",
    "f": "FALSE",
    "false": "FALSE",
    "ng": "NOT GIVEN",
    "not given": "NOT GIVEN",
    "not_given": "NOT GIVEN",
    "notgiven": "NOT GIVEN",
}


def is_entry_exam_payload(payload: Any) -> bool:
    """Detect whether a JSON payload or stored examSpec represents a 4-part Entry Exam."""
    if not isinstance(payload, dict):
        return False
    schema = str(payload.get("schemaVersion") or "").strip().lower()
    if schema.startswith("entry-exam"):
        return True
    if str(payload.get("examSubtype") or "").strip().lower() == ENTRY_EXAM_SUBTYPE:
        return True
    parts = payload.get("parts")
    if isinstance(parts, dict) and any(k in parts for k in ("partA", "partB", "partC", "partD")):
        return True
    return False


def _split_answers(raw: Any) -> list[str]:
    if isinstance(raw, list):
        out: list[str] = []
        for entry in raw:
            if isinstance(entry, str):
                for part in entry.split("|"):
                    cleaned = part.strip()
                    if cleaned and cleaned not in out:
                        out.append(cleaned)
        return out
    if isinstance(raw, str):
        return [part.strip() for part in raw.split("|") if part.strip()]
    return []


def _normalize_tfng_answer(raw: str) -> str:
    cleaned = " ".join((raw or "").strip().lower().split())
    return TFNG_CANONICAL_MAP.get(cleaned, (raw or "").strip().upper())


def entry_exam_template() -> dict[str, Any]:
    """Return the ready-made 4-part IELTS Entry Exam (Fundamental -> IELTS) template (105 marks)."""
    part_a = [
        {
            "id": "pa-1",
            "part": "partA",
            "direction": "uz_to_en",
            "maxScore": 2,
            "sourceText": "Ushbu chiziqli grafik 2010-yildan 2020-yilgacha internet foydalanuvchilari sonidagi o'zgarishlarni ko'rsatadi.",
            "referenceAnswers": [
                "The line graph shows changes in the number of internet users from 2010 to 2020.",
                "This line chart illustrates the changes in internet user numbers between 2010 and 2020.",
            ],
            "hint": "Use an academic Task 1 opening verb (shows / illustrates / depicts).",
        },
        {
            "id": "pa-2",
            "part": "partA",
            "direction": "uz_to_en",
            "maxScore": 2,
            "sourceText": "2015-yilda elektr avtomobillar savdosi keskin oshdi.",
            "referenceAnswers": [
                "In 2015, sales of electric cars rose sharply.",
                "Electric car sales increased dramatically in 2015.",
            ],
            "hint": "Use past simple + adverb of degree (rose sharply / increased dramatically).",
        },
        {
            "id": "pa-3",
            "part": "partA",
            "direction": "uz_to_en",
            "maxScore": 2,
            "sourceText": "Umuman olganda, barcha uchta mamlakatda qayta tiklanuvchi energiyadan foydalanish barqaror o'sdi.",
            "referenceAnswers": [
                "Overall, renewable energy consumption grew steadily in all three countries.",
                "In general, the use of renewable energy increased steadily across all three nations.",
            ],
            "hint": "Start with an overview marker ('Overall, ...').",
        },
        {
            "id": "pa-4",
            "part": "partA",
            "direction": "uz_to_en",
            "maxScore": 2,
            "sourceText": "Jadval beshta shahardagi o'rtacha oylik ish haqini taqqoslaydi.",
            "referenceAnswers": [
                "The table compares average monthly salaries in five cities.",
                "The table compares the average monthly wages across five cities.",
            ],
            "hint": "Use 'compares' with present simple.",
        },
        {
            "id": "pa-5",
            "part": "partA",
            "direction": "uz_to_en",
            "maxScore": 2,
            "sourceText": "2018-yildan keyin ko'mir iste'moli sezilarli darajada kamaydi.",
            "referenceAnswers": [
                "After 2018, coal consumption fell significantly.",
                "Coal usage declined considerably after 2018.",
            ],
            "hint": "Express a significant downward trend in past simple.",
        },
        {
            "id": "pa-6",
            "part": "partA",
            "direction": "uz_to_en",
            "maxScore": 2,
            "sourceText": "2020-yilda sayyohlar soni 5 millionlik cho'qqiga chiqdi.",
            "referenceAnswers": [
                "In 2020, the number of tourists reached a peak of 5 million.",
                "Tourist numbers peaked at 5 million in 2020.",
            ],
            "hint": "Use 'peaked at' or 'reached a peak of'.",
        },
        {
            "id": "pa-7",
            "part": "partA",
            "direction": "uz_to_en",
            "maxScore": 2,
            "sourceText": "Besh yil davomida uy-joy narxlari deyarli o'zgarmasdan qoldi.",
            "referenceAnswers": [
                "Housing prices remained almost unchanged over the five-year period.",
                "House prices stayed virtually stable for five years.",
            ],
            "hint": "Use 'remained unchanged / stable'.",
        },
        {
            "id": "pa-8",
            "part": "partA",
            "direction": "uz_to_en",
            "maxScore": 2,
            "sourceText": "Aksincha, jamoat transportidan foydalanuvchilar ulushi ikki baravar oshdi.",
            "referenceAnswers": [
                "In contrast, the proportion of public transport users doubled.",
                "By contrast, the percentage of people using public transport doubled.",
            ],
            "hint": "Use a contrast linker ('In contrast / By contrast') + 'doubled'.",
        },
        {
            "id": "pa-9",
            "part": "partA",
            "direction": "uz_to_en",
            "maxScore": 2,
            "sourceText": "Doiraviy diagramma talabalar o'z vaqtlarini qanday taqsimlashini tasvirlaydi.",
            "referenceAnswers": [
                "The pie chart illustrates how students allocate their time.",
                "The pie chart shows how students spend their time.",
            ],
            "hint": "Translate 'doiraviy diagramma' as 'pie chart'.",
        },
        {
            "id": "pa-10",
            "part": "partA",
            "direction": "uz_to_en",
            "maxScore": 2,
            "sourceText": "Oziq-ovqat xarajatlari umumiy byudjetning qariyb uchdan bir qismini tashkil etdi.",
            "referenceAnswers": [
                "Food expenditure accounted for nearly a third of the total budget.",
                "Spending on food made up almost one-third of the overall budget.",
            ],
            "hint": "Use 'accounted for' or 'made up'.",
        },
        {
            "id": "pa-11",
            "part": "partA",
            "direction": "uz_to_en",
            "maxScore": 2,
            "sourceText": "Birinchi bosqichda xomashyo yig'iladi va zavodga olib kelinadi.",
            "referenceAnswers": [
                "In the first stage, raw materials are collected and transported to the factory.",
                "At the first step, raw materials are gathered and delivered to the factory.",
            ],
            "hint": "Use Present Simple Passive for process diagrams.",
        },
        {
            "id": "pa-12",
            "part": "partA",
            "direction": "uz_to_en",
            "maxScore": 2,
            "sourceText": "Shimoliy hududda aholi soni janubiy hududga qaraganda ancha yuqori edi.",
            "referenceAnswers": [
                "The population in the northern region was much higher than in the southern region.",
                "The northern area had a significantly larger population compared to the south.",
            ],
            "hint": "Use a clear comparative structure.",
        },
        {
            "id": "pa-13",
            "part": "partA",
            "direction": "uz_to_en",
            "maxScore": 2,
            "sourceText": "2012 va 2016-yillar oralig'ida ishsizlik darajasi biroz tebranib turdi.",
            "referenceAnswers": [
                "Between 2012 and 2016, the unemployment rate fluctuated slightly.",
                "The rate of unemployment experienced minor fluctuations from 2012 to 2016.",
            ],
            "hint": "Use 'fluctuated slightly'.",
        },
        {
            "id": "pa-14",
            "part": "partA",
            "direction": "uz_to_en",
            "maxScore": 2,
            "sourceText": "2030-yilga borib shahar aholisi 70 foizga yetishi prognoz qilinmoqda.",
            "referenceAnswers": [
                "By 2030, the urban population is projected to reach 70 percent.",
                "Urban population is forecast to reach 70% by 2030.",
            ],
            "hint": "Use future projection passive ('is projected/forecast to').",
        },
        {
            "id": "pa-15",
            "part": "partA",
            "direction": "uz_to_en",
            "maxScore": 2,
            "sourceText": "Yangi temir yo'l liniyasi qurilganidan so'ng shahar markazi sezilarli darajada kengaydi.",
            "referenceAnswers": [
                "After the new railway line was built, the city centre expanded significantly.",
                "Following the construction of the new railway line, the town center grew considerably.",
            ],
            "hint": "Map description sentence with passive + expansion verb.",
        },
    ]

    part_b = [
        {
            "id": "pb-1",
            "part": "partB",
            "direction": "uz_to_en",
            "maxScore": 2,
            "sourceText": "Hukumatlar jamoat transportini yaxshilashga ko'proq mablag' sarflashi kerak.",
            "referenceAnswers": [
                "Governments should invest more money in improving public transport.",
                "Governments ought to spend more funds on upgrading public transportation.",
            ],
            "hint": "Use a modal verb of recommendation ('should / ought to').",
        },
        {
            "id": "pb-2",
            "part": "partB",
            "direction": "uz_to_en",
            "maxScore": 2,
            "sourceText": "Onlayn ta'lim ko'plab afzalliklarga ega bo'lsa-da, u an'anaviy darslarni to'liq almashtira olmaydi.",
            "referenceAnswers": [
                "Although online education has many advantages, it cannot completely replace traditional classes.",
                "While online learning offers numerous benefits, it cannot fully substitute for face-to-face lessons.",
            ],
            "hint": "Use a concession clause ('Although / While ...').",
        },
        {
            "id": "pb-3",
            "part": "partB",
            "direction": "uz_to_en",
            "maxScore": 2,
            "sourceText": "Mening fikrimcha, xorijiy tillarni bolalikdan o'rganish juda foydalidir.",
            "referenceAnswers": [
                "In my opinion, learning foreign languages from childhood is very beneficial.",
                "I believe that studying foreign languages from an early age is highly advantageous.",
            ],
            "hint": "Use a gerund subject ('learning foreign languages ...').",
        },
        {
            "id": "pb-4",
            "part": "partB",
            "direction": "uz_to_en",
            "maxScore": 2,
            "sourceText": "Ijtimoiy tarmoqlardan haddan tashqari foydalanish yoshlarning ruhiy salomatligiga salbiy ta'sir ko'rsatishi mumkin.",
            "referenceAnswers": [
                "Excessive use of social media can negatively affect young people's mental health.",
                "Overusing social media may have a harmful impact on the mental well-being of youth.",
            ],
            "hint": "Use hedging ('can / may') with an academic collocation.",
        },
        {
            "id": "pb-5",
            "part": "partB",
            "direction": "uz_to_en",
            "maxScore": 2,
            "sourceText": "Havo ifloslanishini kamaytirish uchun odamlar shaxsiy avtomobillardan kamroq foydalanishlari lozim.",
            "referenceAnswers": [
                "To reduce air pollution, people should use private cars less frequently.",
                "In order to decrease air pollution, individuals need to rely less on personal vehicles.",
            ],
            "hint": "Start with a purpose infinitive ('To reduce / In order to ...').",
        },
        {
            "id": "pb-6",
            "part": "partB",
            "direction": "uz_to_en",
            "maxScore": 2,
            "sourceText": "Ko'pchilik oliy ma'lumot muvaffaqiyatli karyeraning kaliti ekanligiga ishonadi.",
            "referenceAnswers": [
                "Many people believe that higher education is the key to a successful career.",
                "A large number of people think that a university degree is essential for career success.",
            ],
            "hint": "Use 'believe that ...' to introduce a common view.",
        },
        {
            "id": "pb-7",
            "part": "partB",
            "direction": "uz_to_en",
            "maxScore": 2,
            "sourceText": "Masofadan ishlash xodimlarga ish va shaxsiy hayot o'rtasida yaxshiroq muvozanat saqlash imkonini beradi.",
            "referenceAnswers": [
                "Remote work enables employees to maintain a better work-life balance.",
                "Working from home allows staff to achieve a healthier balance between work and personal life.",
            ],
            "hint": "Use 'enables / allows ... to ...'.",
        },
        {
            "id": "pb-8",
            "part": "partB",
            "direction": "uz_to_en",
            "maxScore": 2,
            "sourceText": "Bundan tashqari, muntazam jismoniy mashqlar surunkali kasalliklar xavfini kamaytiradi.",
            "referenceAnswers": [
                "Furthermore, regular physical exercise reduces the risk of chronic diseases.",
                "Moreover, exercising regularly lowers the likelihood of chronic illnesses.",
            ],
            "hint": "Start with an additive linker ('Furthermore / Moreover').",
        },
        {
            "id": "pb-9",
            "part": "partB",
            "direction": "uz_to_en",
            "maxScore": 2,
            "sourceText": "Agar maktablar moliyaviy savodxonlikni o'rgatsa, yoshlar pulni oqilona boshqarishni o'rganadilar.",
            "referenceAnswers": [
                "If schools teach financial literacy, young people will learn to manage money wisely.",
                "If financial literacy is taught in schools, youth will learn how to manage their finances sensibly.",
            ],
            "hint": "Use First Conditional.",
        },
        {
            "id": "pb-10",
            "part": "partB",
            "direction": "uz_to_en",
            "maxScore": 2,
            "sourceText": "Boshqa tomondan, sun'iy intellekt ba'zi an'anaviy ish o'rinlarining yo'qolishiga olib kelishi mumkin.",
            "referenceAnswers": [
                "On the other hand, artificial intelligence could lead to the loss of some traditional jobs.",
                "On the other hand, AI may result in the disappearance of certain conventional jobs.",
            ],
            "hint": "Use 'On the other hand, ... lead to / result in'.",
        },
        {
            "id": "pb-11",
            "part": "partB",
            "direction": "uz_to_en",
            "maxScore": 2,
            "sourceText": "Natijada, yirik shaharlarda tirbandlik jiddiy muammoga aylandi.",
            "referenceAnswers": [
                "As a result, traffic congestion has become a serious problem in major cities.",
                "Consequently, traffic jams have turned into a major issue in large cities.",
            ],
            "hint": "Use 'As a result / Consequently' + Present Perfect.",
        },
        {
            "id": "pb-12",
            "part": "partB",
            "direction": "uz_to_en",
            "maxScore": 2,
            "sourceText": "Bolalar ekran oldida o'tkazadigan vaqtni cheklash ota-onalarning mas'uliyatidir.",
            "referenceAnswers": [
                "Limiting the amount of time children spend in front of screens is parents' responsibility.",
                "It is the responsibility of parents to restrict children's screen time.",
            ],
            "hint": "Use 'It is parents' responsibility to ...' or a gerund subject.",
        },
        {
            "id": "pb-13",
            "part": "partB",
            "direction": "uz_to_en",
            "maxScore": 2,
            "sourceText": "Turizm mahalliy iqtisodiyotni rivojlantiradi, biroq u atrof-muhitga zarar yetkazishi ham mumkin.",
            "referenceAnswers": [
                "Tourism boosts the local economy, yet it can also harm the environment.",
                "Tourism develops the local economy, although it may also damage the environment.",
            ],
            "hint": "Connect contrasting ideas cleanly.",
        },
        {
            "id": "pb-14",
            "part": "partB",
            "direction": "uz_to_en",
            "maxScore": 2,
            "sourceText": "Shuning uchun plastik chiqindilarni qayta ishlash bo'yicha qat'iy qonunlar qabul qilinishi zarur.",
            "referenceAnswers": [
                "Therefore, strict laws on recycling plastic waste must be enacted.",
                "Hence, strict regulations regarding plastic waste recycling need to be introduced.",
            ],
            "hint": "Use 'Therefore / Hence' + passive modal.",
        },
        {
            "id": "pb-15",
            "part": "partB",
            "direction": "uz_to_en",
            "maxScore": 2,
            "sourceText": "Xulosa qilib aytganda, texnologiyaning foydalari uning kamchiliklaridan ustun turadi.",
            "referenceAnswers": [
                "In conclusion, the benefits of technology outweigh its drawbacks.",
                "To conclude, the advantages of technology far outweigh its disadvantages.",
            ],
            "hint": "Use 'In conclusion, ... outweigh ...'.",
        },
    ]

    # Part C: 40 marks across all 8 grouped sub-sections (5 marks each)
    part_c = [
        # 1. Tenses (5 marks)
        {
            "id": "pc-1",
            "subsection": "tenses",
            "subsectionLabel": "Tenses",
            "kind": "gap_fill",
            "prompt": "She _____ (live) in Tashkent since 2019.",
            "correctAnswers": ["has lived", "has been living"],
            "points": 1,
            "explanation": "Use Present Perfect (or Present Perfect Continuous) with 'since'.",
        },
        {
            "id": "pc-2",
            "subsection": "tenses",
            "subsectionLabel": "Tenses",
            "kind": "gap_fill",
            "prompt": "By the time we reached the airport, the flight _____ already _____ (depart).",
            "correctAnswers": ["had departed"],
            "points": 1,
            "explanation": "Past Perfect ('had departed') expresses an action finished before another past event.",
        },
        {
            "id": "pc-3",
            "subsection": "tenses",
            "subsectionLabel": "Tenses",
            "kind": "mcq",
            "prompt": "While the students _____ the listening audio, the fire alarm went off.",
            "options": ["played", "were playing", "have played", "play"],
            "correctAnswers": ["were playing"],
            "points": 1,
            "explanation": "Use Past Continuous for an interrupted action in progress.",
        },
        {
            "id": "pc-4",
            "subsection": "tenses",
            "subsectionLabel": "Tenses",
            "kind": "gap_fill",
            "prompt": "Water _____ (boil) at 100 degrees Celsius at sea level.",
            "correctAnswers": ["boils"],
            "points": 1,
            "explanation": "Use Present Simple for scientific facts.",
        },
        {
            "id": "pc-5",
            "subsection": "tenses",
            "subsectionLabel": "Tenses",
            "kind": "mcq",
            "prompt": "By next June, Aziz _____ his IELTS preparation course.",
            "options": ["completes", "will have completed", "completed", "is completing"],
            "correctAnswers": ["will have completed"],
            "points": 1,
            "explanation": "Use Future Perfect ('will have completed') with 'by + future time'.",
        },
        # 2. Articles (5 marks)
        {
            "id": "pc-6",
            "subsection": "articles",
            "subsectionLabel": "Articles",
            "kind": "gap_fill",
            "prompt": "She won a scholarship to study at _____ university in London.",
            "correctAnswers": ["a"],
            "points": 1,
            "explanation": "'University' begins with a consonant /j/ sound, so use 'a'.",
        },
        {
            "id": "pc-7",
            "subsection": "articles",
            "subsectionLabel": "Articles",
            "kind": "gap_fill",
            "prompt": "We waited for more than _____ hour before the bus arrived.",
            "correctAnswers": ["an"],
            "points": 1,
            "explanation": "'Hour' has a silent 'h' and starts with a vowel sound, so use 'an'.",
        },
        {
            "id": "pc-8",
            "subsection": "articles",
            "subsectionLabel": "Articles",
            "kind": "mcq",
            "prompt": "_____ Nile is one of the longest rivers in the world.",
            "options": ["A", "An", "The", "-"],
            "correctAnswers": ["The"],
            "points": 1,
            "explanation": "Names of rivers take the definite article 'The'.",
        },
        {
            "id": "pc-9",
            "subsection": "articles",
            "subsectionLabel": "Articles",
            "kind": "mcq",
            "prompt": "In general, _____ education plays a vital role in reducing poverty.",
            "options": ["a", "an", "the", "-"],
            "correctAnswers": ["-"],
            "points": 1,
            "explanation": "Uncountable abstract nouns used in a general sense take zero article ('-').",
        },
        {
            "id": "pc-10",
            "subsection": "articles",
            "subsectionLabel": "Articles",
            "kind": "gap_fill",
            "prompt": "Please close _____ window next to your desk; it is getting cold.",
            "correctAnswers": ["the"],
            "points": 1,
            "explanation": "Use 'the' when both speaker and listener know the specific object.",
        },
        # 3. Comparatives & Superlatives (5 marks — includes multi-gap items!)
        {
            "id": "pc-11",
            "subsection": "comparatives_superlatives",
            "subsectionLabel": "Comparatives & Superlatives",
            "kind": "multi_gap",
            "prompt": "The [__1__] (hard) you practice, the [__2__] (confident) you will feel during the exam.",
            "gaps": [
                {"id": "pc-11-g1", "label": "Gap 1 (hard)", "correctAnswers": ["harder"]},
                {"id": "pc-11-g2", "label": "Gap 2 (confident)", "correctAnswers": ["more confident"]},
            ],
            "points": 2,
            "explanation": "Double comparative structure: 'The + comparative ..., the + comparative ...'.",
        },
        {
            "id": "pc-12",
            "subsection": "comparatives_superlatives",
            "subsectionLabel": "Comparatives & Superlatives",
            "kind": "multi_gap",
            "prompt": "This hotel is [__1__] (far) from the station than expected, but it is the [__2__] (comfortable) place we have stayed.",
            "gaps": [
                {"id": "pc-12-g1", "label": "Gap 1 (far)", "correctAnswers": ["farther", "further"]},
                {"id": "pc-12-g2", "label": "Gap 2 (comfortable)", "correctAnswers": ["most comfortable"]},
            ],
            "points": 2,
            "explanation": "Comparative of 'far' is 'farther/further'; superlative of 'comfortable' is 'most comfortable'.",
        },
        {
            "id": "pc-13",
            "subsection": "comparatives_superlatives",
            "subsectionLabel": "Comparatives & Superlatives",
            "kind": "gap_fill",
            "prompt": "Electric buses are significantly _____ (quiet) than older diesel models.",
            "correctAnswers": ["quieter"],
            "points": 1,
            "explanation": "Two-syllable adjective 'quiet' forms comparative 'quieter'.",
        },
        # 4. Passive Voice (5 marks)
        {
            "id": "pc-14",
            "subsection": "passive",
            "subsectionLabel": "Passive Voice",
            "kind": "gap_fill",
            "prompt": "Thousands of tons of plastic waste _____ (recycle) at this facility every year.",
            "correctAnswers": ["are recycled"],
            "points": 1,
            "explanation": "Present Simple Passive with plural subject: 'are recycled'.",
        },
        {
            "id": "pc-15",
            "subsection": "passive",
            "subsectionLabel": "Passive Voice",
            "kind": "gap_fill",
            "prompt": "The new metro station _____ (open) by the mayor last autumn.",
            "correctAnswers": ["was opened"],
            "points": 1,
            "explanation": "Past Simple Passive with singular subject: 'was opened'.",
        },
        {
            "id": "pc-16",
            "subsection": "passive",
            "subsectionLabel": "Passive Voice",
            "kind": "mcq",
            "prompt": "All exam papers _____ before the results are published online.",
            "options": ["must check", "must be checked", "must checked", "must being checked"],
            "correctAnswers": ["must be checked"],
            "points": 1,
            "explanation": "Modal Passive structure: modal + be + past participle.",
        },
        {
            "id": "pc-17",
            "subsection": "passive",
            "subsectionLabel": "Passive Voice",
            "kind": "gap_fill",
            "prompt": "The report _____ (already / submit) to the academic committee.",
            "correctAnswers": ["has already been submitted"],
            "points": 1,
            "explanation": "Present Perfect Passive: 'has already been submitted'.",
        },
        {
            "id": "pc-18",
            "subsection": "passive",
            "subsectionLabel": "Passive Voice",
            "kind": "mcq",
            "prompt": "The old bridge _____ at the moment, so traffic is being diverted.",
            "options": ["repairs", "is repairing", "is being repaired", "has repaired"],
            "correctAnswers": ["is being repaired"],
            "points": 1,
            "explanation": "Present Continuous Passive ('is being repaired') for an ongoing action.",
        },
        # 5. Conditionals (5 marks)
        {
            "id": "pc-19",
            "subsection": "conditionals",
            "subsectionLabel": "Conditionals",
            "kind": "gap_fill",
            "prompt": "If she _____ (study) consistently every day, she will achieve Band 7.0.",
            "correctAnswers": ["studies"],
            "points": 1,
            "explanation": "First Conditional: If + Present Simple, will + base verb.",
        },
        {
            "id": "pc-20",
            "subsection": "conditionals",
            "subsectionLabel": "Conditionals",
            "kind": "gap_fill",
            "prompt": "If I _____ (have) more free time, I would learn a third language.",
            "correctAnswers": ["had"],
            "points": 1,
            "explanation": "Second Conditional: If + Past Simple, would + base verb.",
        },
        {
            "id": "pc-21",
            "subsection": "conditionals",
            "subsectionLabel": "Conditionals",
            "kind": "mcq",
            "prompt": "If they had left earlier, they _____ the morning train.",
            "options": ["would not miss", "would not have missed", "will not miss", "did not miss"],
            "correctAnswers": ["would not have missed"],
            "points": 1,
            "explanation": "Third Conditional: If + Past Perfect, would have + past participle.",
        },
        {
            "id": "pc-22",
            "subsection": "conditionals",
            "subsectionLabel": "Conditionals",
            "kind": "gap_fill",
            "prompt": "Plants die if they _____ (not / get) enough sunlight and water.",
            "correctAnswers": ["do not get", "don't get"],
            "points": 1,
            "explanation": "Zero Conditional uses Present Simple in both clauses.",
        },
        {
            "id": "pc-23",
            "subsection": "conditionals",
            "subsectionLabel": "Conditionals",
            "kind": "mcq",
            "prompt": "You will not pass the entry exam _____ you revise all core grammar topics.",
            "options": ["if", "unless", "provided", "in case"],
            "correctAnswers": ["unless"],
            "points": 1,
            "explanation": "'Unless' means 'if ... not'.",
        },
        # 6. Relative Clauses (5 marks)
        {
            "id": "pc-24",
            "subsection": "relative_clauses",
            "subsectionLabel": "Relative Clauses",
            "kind": "gap_fill",
            "prompt": "The researcher _____ discovered this vaccine won an international award.",
            "correctAnswers": ["who", "that"],
            "points": 1,
            "explanation": "Use 'who' (or 'that') for people in defining relative clauses.",
        },
        {
            "id": "pc-25",
            "subsection": "relative_clauses",
            "subsectionLabel": "Relative Clauses",
            "kind": "gap_fill",
            "prompt": "Samarkand, _____ is famous for Registan Square, attracts millions of visitors.",
            "correctAnswers": ["which"],
            "points": 1,
            "explanation": "Non-defining relative clauses (with commas) use 'which', never 'that'.",
        },
        {
            "id": "pc-26",
            "subsection": "relative_clauses",
            "subsectionLabel": "Relative Clauses",
            "kind": "mcq",
            "prompt": "That is the student _____ essay received the highest band score in the class.",
            "options": ["who", "which", "whose", "whom"],
            "correctAnswers": ["whose"],
            "points": 1,
            "explanation": "Use 'whose' to show possession.",
        },
        {
            "id": "pc-27",
            "subsection": "relative_clauses",
            "subsectionLabel": "Relative Clauses",
            "kind": "gap_fill",
            "prompt": "This is the library _____ I prepared for my university entrance exams.",
            "correctAnswers": ["where"],
            "points": 1,
            "explanation": "Use 'where' to refer to a place.",
        },
        {
            "id": "pc-28",
            "subsection": "relative_clauses",
            "subsectionLabel": "Relative Clauses",
            "kind": "mcq",
            "prompt": "2020 was the year _____ remote learning became widespread worldwide.",
            "options": ["which", "when", "where", "whose"],
            "correctAnswers": ["when"],
            "points": 1,
            "explanation": "Use 'when' to refer to a time or year.",
        },
        # 7. Subject–Verb Agreement (5 marks)
        {
            "id": "pc-29",
            "subsection": "subject_verb_agreement",
            "subsectionLabel": "Subject–Verb Agreement",
            "kind": "mcq",
            "prompt": "The number of university applicants _____ risen sharply this year.",
            "options": ["have", "has", "are", "were"],
            "correctAnswers": ["has"],
            "points": 1,
            "explanation": "'The number of + plural noun' takes a singular verb ('has').",
        },
        {
            "id": "pc-30",
            "subsection": "subject_verb_agreement",
            "subsectionLabel": "Subject–Verb Agreement",
            "kind": "mcq",
            "prompt": "Neither the teacher nor the students _____ happy with the sudden schedule change.",
            "options": ["was", "is", "were", "has been"],
            "correctAnswers": ["were"],
            "points": 1,
            "explanation": "With 'neither ... nor', the verb agrees with the nearer subject ('the students' -> plural).",
        },
        {
            "id": "pc-31",
            "subsection": "subject_verb_agreement",
            "subsectionLabel": "Subject–Verb Agreement",
            "kind": "gap_fill",
            "prompt": "Everyone in our study group _____ (want) to reach Band 7.5.",
            "correctAnswers": ["wants"],
            "points": 1,
            "explanation": "Indefinite pronouns like 'everyone' take a singular verb ('wants').",
        },
        {
            "id": "pc-32",
            "subsection": "subject_verb_agreement",
            "subsectionLabel": "Subject–Verb Agreement",
            "kind": "gap_fill",
            "prompt": "A large number of books _____ (be) donated to the school library yesterday.",
            "correctAnswers": ["were"],
            "points": 1,
            "explanation": "'A number of + plural noun' takes a plural verb ('were').",
        },
        {
            "id": "pc-33",
            "subsection": "subject_verb_agreement",
            "subsectionLabel": "Subject–Verb Agreement",
            "kind": "mcq",
            "prompt": "The information provided in these charts _____ very useful for the report.",
            "options": ["are", "is", "were", "have been"],
            "correctAnswers": ["is"],
            "points": 1,
            "explanation": "'Information' is uncountable and always takes a singular verb ('is').",
        },
        # 8. Linking Words (5 marks)
        {
            "id": "pc-34",
            "subsection": "linking_words",
            "subsectionLabel": "Linking Words",
            "kind": "mcq",
            "prompt": "_____ the heavy rain, the outdoor science fair went ahead as planned.",
            "options": ["Although", "Despite", "However", "Whereas"],
            "correctAnswers": ["Despite"],
            "points": 1,
            "explanation": "'Despite' is followed by a noun phrase ('the heavy rain').",
        },
        {
            "id": "pc-35",
            "subsection": "linking_words",
            "subsectionLabel": "Linking Words",
            "kind": "mcq",
            "prompt": "Public transport is affordable; _____, many commuters still prefer driving to work.",
            "options": ["therefore", "however", "moreover", "because"],
            "correctAnswers": ["however"],
            "points": 1,
            "explanation": "'However' introduces a contrast between two independent clauses.",
        },
        {
            "id": "pc-36",
            "subsection": "linking_words",
            "subsectionLabel": "Linking Words",
            "kind": "gap_fill",
            "prompt": "He missed the deadline _____ he failed to plan his time properly.",
            "correctAnswers": ["because", "since", "as"],
            "points": 1,
            "explanation": "Use 'because / since / as' before a clause giving a reason.",
        },
        {
            "id": "pc-37",
            "subsection": "linking_words",
            "subsectionLabel": "Linking Words",
            "kind": "mcq",
            "prompt": "Solar panels reduce electricity bills; _____, they help lower carbon emissions.",
            "options": ["nevertheless", "furthermore", "otherwise", "unless"],
            "correctAnswers": ["furthermore"],
            "points": 1,
            "explanation": "'Furthermore' adds a supporting point.",
        },
        {
            "id": "pc-38",
            "subsection": "linking_words",
            "subsectionLabel": "Linking Words",
            "kind": "mcq",
            "prompt": "Northern regions experienced cold winters, _____ southern provinces remained mild.",
            "options": ["whereas", "due to", "in spite of", "so that"],
            "correctAnswers": ["whereas"],
            "points": 1,
            "explanation": "'Whereas' directly contrasts two clauses.",
        },
    ]

    part_d = {
        "title": "Urban Green Roofs and City Temperatures",
        "level": "B1–B2 (IELTS Entry)",
        "passage": (
            "As cities expand and concrete surfaces replace natural soil, urban areas often become noticeably hotter than the surrounding countryside—a phenomenon known as the urban heat island effect. "
            "To counter rising summer temperatures, several municipalities have begun encouraging building owners to install green roofs covered with hardy, drought-resistant plants.\n\n"
            "Measurements conducted across twelve European cities between 2018 and 2023 showed that buildings with vegetated roofs reduced indoor cooling energy use by an average of 18 percent during peak summer months. "
            "In addition to cooling interiors, green roofs absorb rainwater during heavy storms, easing pressure on municipal drainage systems.\n\n"
            "Critics point out that installing a green roof costs more upfront than fitting a conventional flat roof, and older structures sometimes require structural reinforcement to support wet soil. "
            "Nevertheless, urban planners note that the protective plant layer can double the lifespan of waterproof roofing membranes, helping owners recover much of their initial investment over twenty years."
        ),
        "questions": [
            {
                "id": "pd-1",
                "kind": "tfng",
                "prompt": "Concrete surfaces contribute to cities being warmer than nearby rural areas.",
                "options": ["TRUE", "FALSE", "NOT GIVEN"],
                "correctAnswers": ["TRUE"],
                "explanation": "Paragraph 1 states that as concrete replaces natural soil, urban areas become hotter than the surrounding countryside.",
            },
            {
                "id": "pd-2",
                "kind": "tfng",
                "prompt": "The European study found that green roofs increased summer indoor cooling costs.",
                "options": ["TRUE", "FALSE", "NOT GIVEN"],
                "correctAnswers": ["FALSE"],
                "explanation": "Paragraph 2 reports that green roofs reduced indoor cooling energy use by an average of 18 percent.",
            },
            {
                "id": "pd-3",
                "kind": "tfng",
                "prompt": "Green roofs can help lower the strain on city drainage networks during heavy rain.",
                "options": ["TRUE", "FALSE", "NOT GIVEN"],
                "correctAnswers": ["TRUE"],
                "explanation": "Paragraph 2 notes that green roofs absorb rainwater during heavy storms, easing pressure on drainage systems.",
            },
            {
                "id": "pd-4",
                "kind": "tfng",
                "prompt": "Most European governments currently pay 100 percent of green roof installation costs.",
                "options": ["TRUE", "FALSE", "NOT GIVEN"],
                "correctAnswers": ["NOT GIVEN"],
                "explanation": "The passage says municipalities encourage green roofs, but gives no information about governments paying 100 percent of costs.",
            },
            {
                "id": "pd-5",
                "kind": "tfng",
                "prompt": "Older buildings may need extra structural support before a green roof can be added.",
                "options": ["TRUE", "FALSE", "NOT GIVEN"],
                "correctAnswers": ["TRUE"],
                "explanation": "Paragraph 3 states that older structures sometimes require structural reinforcement to support wet soil.",
            },
        ],
    }

    return {
        "schemaVersion": ENTRY_EXAM_SCHEMA_VERSION,
        "examSubtype": ENTRY_EXAM_SUBTYPE,
        "title": "IELTS Entry Exam (Fundamental → IELTS)",
        "description": (
            "4-part proctored IELTS Entry Exam assessing Writing Task 1 Translation (30 marks), "
            "Writing Task 2 Translation (30 marks), Core Grammar across 8 sub-sections (40 marks), "
            "and Reading TFNG (5 marks). Total: 105 marks."
        ),
        "targetLevel": "Fundamental → IELTS",
        "durationMinutes": 60,
        "passingScorePercent": DEFAULT_PASSING_SCORE_PERCENT,
        "strictProctoring": True,
        "publish": True,
        "parts": {
            "partA": part_a,
            "partB": part_b,
            "partC": part_c,
            "partD": part_d,
        },
    }


def _grammar_item_max_score(item: dict[str, Any]) -> int:
    kind = str(item.get("kind") or "gap_fill").strip().lower()
    if kind == "multi_gap" and isinstance(item.get("gaps"), list) and item["gaps"]:
        return len(item["gaps"])
    try:
        pts = int(item.get("points", 1))
        return max(1, pts)
    except (TypeError, ValueError):
        return 1


def compute_entry_exam_max_scores(spec: dict[str, Any]) -> dict[str, float]:
    parts = spec.get("parts") or {}
    part_a_max = sum(float(q.get("maxScore", 2) or 2) for q in (parts.get("partA") or []) if isinstance(q, dict))
    part_b_max = sum(float(q.get("maxScore", 2) or 2) for q in (parts.get("partB") or []) if isinstance(q, dict))
    part_c_max = float(sum(_grammar_item_max_score(q) for q in (parts.get("partC") or []) if isinstance(q, dict)))
    part_d_qs = ((parts.get("partD") or {}).get("questions") or []) if isinstance(parts.get("partD"), dict) else []
    part_d_max = float(len([q for q in part_d_qs if isinstance(q, dict)]))
    return {
        "partA": part_a_max,
        "partB": part_b_max,
        "partC": part_c_max,
        "partD": part_d_max,
        "total": part_a_max + part_b_max + part_c_max + part_d_max,
    }


def validate_entry_exam_payload(payload: Any) -> dict[str, Any]:
    """Validate and normalize a 4-part Entry Exam JSON payload."""

    def bad(msg: str) -> None:
        raise ContractAPIException("VALIDATION_ERROR", msg, 400)

    if not isinstance(payload, dict):
        bad("Entry Exam payload must be a JSON object.")

    title = str(payload.get("title") or "").strip()
    if len(title) < 3 or len(title) > 200:
        bad("title must be between 3 and 200 characters.")

    description = str(payload.get("description") or "").strip()[:1000]
    target_level = str(payload.get("targetLevel") or payload.get("level") or "Fundamental → IELTS").strip()[:60]

    try:
        duration_minutes = int(payload.get("durationMinutes", 60))
    except (TypeError, ValueError):
        bad("durationMinutes must be an integer between 10 and 240.")
    if duration_minutes < 10 or duration_minutes > 240:
        bad("durationMinutes must be between 10 and 240.")

    raw_pass = payload.get("passingScorePercent", DEFAULT_PASSING_SCORE_PERCENT)
    try:
        passing_score_percent = round(float(raw_pass), 1)
    except (TypeError, ValueError):
        bad("passingScorePercent must be a number between 1 and 100.")
    if passing_score_percent < 1 or passing_score_percent > 100:
        bad("passingScorePercent must be between 1 and 100.")

    strict_proctoring = bool(payload.get("strictProctoring", True))

    parts = payload.get("parts")
    if not isinstance(parts, dict):
        bad("parts object is required with partA, partB, partC, and partD.")

    def _validate_translation_part(part_key: str, prefix: str) -> list[dict[str, Any]]:
        raw_items = parts.get(part_key)
        if not isinstance(raw_items, list) or not raw_items:
            bad(f"parts.{part_key} must be a non-empty list of translation items.")
        out: list[dict[str, Any]] = []
        for idx, item in enumerate(raw_items):
            if not isinstance(item, dict):
                bad(f"parts.{part_key}[{idx}] must be an object.")
            source_text = str(item.get("sourceText") or item.get("prompt") or "").strip()
            if not source_text:
                bad(f"parts.{part_key}[{idx}].sourceText is required.")
            refs = _split_answers(item.get("referenceAnswers") or item.get("correctAnswers") or item.get("correctAnswer"))
            if not refs:
                bad(f"parts.{part_key}[{idx}].referenceAnswers must be non-empty.")
            direction = str(item.get("direction") or "uz_to_en").strip().lower()
            if direction not in {"uz_to_en", "en_to_uz"}:
                bad(f"parts.{part_key}[{idx}].direction must be uz_to_en or en_to_uz.")
            try:
                max_score = float(item.get("maxScore", 2))
            except (TypeError, ValueError):
                max_score = 2.0
            if max_score <= 0 or max_score > 10:
                bad(f"parts.{part_key}[{idx}].maxScore must be between 0.5 and 10.")
            out.append(
                {
                    "id": str(item.get("id") or f"{prefix}-{idx + 1}").strip(),
                    "part": part_key,
                    "direction": direction,
                    "maxScore": max_score,
                    "sourceText": source_text,
                    "referenceAnswers": refs,
                    "hint": str(item.get("hint") or "").strip(),
                }
            )
        return out

    norm_part_a = _validate_translation_part("partA", "pa")
    norm_part_b = _validate_translation_part("partB", "pb")

    raw_part_c = parts.get("partC")
    if not isinstance(raw_part_c, list) or not raw_part_c:
        bad("parts.partC must be a non-empty list of grammar questions.")
    norm_part_c: list[dict[str, Any]] = []
    for idx, item in enumerate(raw_part_c):
        if not isinstance(item, dict):
            bad(f"parts.partC[{idx}] must be an object.")
        kind = str(item.get("kind") or "gap_fill").strip().lower()
        if kind not in ALLOWED_ENTRY_GRAMMAR_KINDS:
            bad(f"parts.partC[{idx}].kind must be one of: mcq, gap_fill, multi_gap, error_correction.")
        prompt = str(item.get("prompt") or "").strip()
        if not prompt:
            bad(f"parts.partC[{idx}].prompt is required.")
        subsection = str(item.get("subsection") or "tenses").strip().lower().replace(" ", "_").replace("-", "_")
        subsection_label = str(
            item.get("subsectionLabel") or GRAMMAR_SUBSECTION_LABELS.get(subsection) or subsection.replace("_", " ").title()
        ).strip()
        item_id = str(item.get("id") or f"pc-{idx + 1}").strip()

        if kind == "multi_gap":
            raw_gaps = item.get("gaps")
            if not isinstance(raw_gaps, list) or len(raw_gaps) < 2:
                bad(f"parts.partC[{idx}].gaps must contain at least 2 gaps for multi_gap.")
            norm_gaps: list[dict[str, Any]] = []
            for g_idx, g in enumerate(raw_gaps):
                if not isinstance(g, dict):
                    bad(f"parts.partC[{idx}].gaps[{g_idx}] must be an object.")
                g_ans = _split_answers(g.get("correctAnswers") or g.get("correctAnswer"))
                if not g_ans:
                    bad(f"parts.partC[{idx}].gaps[{g_idx}].correctAnswers must be non-empty.")
                norm_gaps.append(
                    {
                        "id": str(g.get("id") or f"{item_id}-g{g_idx + 1}").strip(),
                        "label": str(g.get("label") or f"Gap {g_idx + 1}").strip(),
                        "correctAnswers": g_ans,
                    }
                )
            norm_part_c.append(
                {
                    "id": item_id,
                    "subsection": subsection,
                    "subsectionLabel": subsection_label,
                    "kind": "multi_gap",
                    "prompt": prompt,
                    "gaps": norm_gaps,
                    "points": len(norm_gaps),
                    "explanation": str(item.get("explanation") or "").strip(),
                }
            )
        else:
            correct = _split_answers(item.get("correctAnswers") or item.get("correctAnswer"))
            if not correct:
                bad(f"parts.partC[{idx}].correctAnswers must be non-empty.")
            options = item.get("options")
            if kind == "mcq":
                if not isinstance(options, list) or len([o for o in options if isinstance(o, str) and o.strip()]) < 2:
                    bad(f"parts.partC[{idx}].options must contain at least 2 choices for mcq.")
                clean_options = [o.strip() for o in options if isinstance(o, str) and o.strip()]
            else:
                clean_options = None
            try:
                points = max(1, int(item.get("points", 1)))
            except (TypeError, ValueError):
                points = 1
            norm_part_c.append(
                {
                    "id": item_id,
                    "subsection": subsection,
                    "subsectionLabel": subsection_label,
                    "kind": kind,
                    "prompt": prompt,
                    "options": clean_options,
                    "correctAnswers": correct,
                    "points": points,
                    "explanation": str(item.get("explanation") or "").strip(),
                }
            )

    raw_part_d = parts.get("partD")
    if not isinstance(raw_part_d, dict):
        bad("parts.partD must be an object with passage and questions.")
    passage = str(raw_part_d.get("passage") or "").strip()
    if len(passage) < 20:
        bad("parts.partD.passage must be at least 20 characters.")
    raw_d_qs = raw_part_d.get("questions")
    if not isinstance(raw_d_qs, list) or not raw_d_qs:
        bad("parts.partD.questions must be a non-empty list.")
    norm_part_d_qs: list[dict[str, Any]] = []
    for idx, item in enumerate(raw_d_qs):
        if not isinstance(item, dict):
            bad(f"parts.partD.questions[{idx}] must be an object.")
        kind = str(item.get("kind") or "tfng").strip().lower()
        if kind not in ALLOWED_ENTRY_READING_KINDS:
            bad(f"parts.partD.questions[{idx}].kind must be tfng, mcq, or short_answer.")
        prompt = str(item.get("prompt") or "").strip()
        if not prompt:
            bad(f"parts.partD.questions[{idx}].prompt is required.")
        correct = _split_answers(item.get("correctAnswers") or item.get("correctAnswer"))
        if not correct:
            bad(f"parts.partD.questions[{idx}].correctAnswers must be non-empty.")
        if kind in {"tfng", "true_false_notgiven"}:
            norm_kind = "tfng"
            norm_correct = [_normalize_tfng_answer(c) for c in correct]
            if any(c not in {"TRUE", "FALSE", "NOT GIVEN"} for c in norm_correct):
                bad(f"parts.partD.questions[{idx}].correctAnswers must be TRUE, FALSE, or NOT GIVEN.")
            clean_options = ["TRUE", "FALSE", "NOT GIVEN"]
        elif kind == "mcq":
            norm_kind = "mcq"
            norm_correct = correct
            opts = item.get("options")
            if not isinstance(opts, list) or len([o for o in opts if isinstance(o, str) and o.strip()]) < 2:
                bad(f"parts.partD.questions[{idx}].options must contain at least 2 choices.")
            clean_options = [o.strip() for o in opts if isinstance(o, str) and o.strip()]
        else:
            norm_kind = "short_answer"
            norm_correct = correct
            clean_options = None
        norm_part_d_qs.append(
            {
                "id": str(item.get("id") or f"pd-{idx + 1}").strip(),
                "kind": norm_kind,
                "prompt": prompt,
                "options": clean_options,
                "correctAnswers": norm_correct,
                "explanation": str(item.get("explanation") or "").strip(),
            }
        )

    return {
        "schemaVersion": ENTRY_EXAM_SCHEMA_VERSION,
        "examSubtype": ENTRY_EXAM_SUBTYPE,
        "title": title,
        "description": description,
        "targetLevel": target_level,
        "durationMinutes": duration_minutes,
        "passingScorePercent": passing_score_percent,
        "strictProctoring": strict_proctoring,
        "publish": bool(payload.get("publish", True)),
        "parts": {
            "partA": norm_part_a,
            "partB": norm_part_b,
            "partC": norm_part_c,
            "partD": {
                "title": str(raw_part_d.get("title") or title).strip(),
                "level": str(raw_part_d.get("level") or target_level).strip(),
                "passage": passage,
                "questions": norm_part_d_qs,
            },
        },
    }


def validate_entry_exam_report(payload: Any) -> dict[str, Any]:
    """Dry-run validate a 4-part Entry Exam JSON package for Exam Builder."""
    issues: list[dict[str, Any]] = []
    spec: dict[str, Any] | None = None
    try:
        spec = validate_entry_exam_payload(payload)
    except ContractAPIException as exc:
        issues.append(
            {
                "code": getattr(exc, "contract_code", None) or "VALIDATION_ERROR",
                "path": "/parts",
                "message": getattr(exc, "message", None) or str(exc),
                "blocks": ["import"],
            }
        )

    if spec is not None:
        a_count = len(spec["parts"]["partA"])
        b_count = len(spec["parts"]["partB"])
        c_count = len(spec["parts"]["partC"])
        d_count = len(spec["parts"]["partD"]["questions"])
        max_scores = compute_entry_exam_max_scores(spec)
        canonical = json.dumps(spec, sort_keys=True, ensure_ascii=False).encode("utf-8")
        checksum = hashlib.sha256(canonical).hexdigest()[:16]
        return {
            "checksum": checksum,
            "issues": [],
            "counts": {
                "sections": 4,
                "skills": 4,
                "groups": 4,
                "questions": a_count + b_count + c_count + d_count,
                "media": 0,
                "partA": a_count,
                "partB": b_count,
                "partC": c_count,
                "partD": d_count,
                "maxScore": max_scores["total"],
                "grammar": c_count,
                "reading": d_count,
                "writing": a_count + b_count,
            },
            "canImport": True,
            "canPublish": True,
            "sanitizerNotes": [],
            "truncated": False,
            "totalIssues": 0,
        }

    return {
        "checksum": "",
        "issues": issues,
        "counts": {
            "sections": 0,
            "skills": 0,
            "groups": 0,
            "questions": 0,
            "media": 0,
            "partA": 0,
            "partB": 0,
            "partC": 0,
            "partD": 0,
            "grammar": 0,
            "reading": 0,
            "writing": 0,
        },
        "canImport": False,
        "canPublish": False,
        "sanitizerNotes": [],
        "truncated": False,
        "totalIssues": len(issues),
    }


def strip_entry_exam_answers(spec: dict[str, Any]) -> dict[str, Any]:
    """Strip reference answers and answer keys from a 4-part Entry Exam before returning to students."""
    parts = spec.get("parts") or {}
    part_d = parts.get("partD") or {}
    return {
        "schemaVersion": spec.get("schemaVersion", ENTRY_EXAM_SCHEMA_VERSION),
        "examSubtype": ENTRY_EXAM_SUBTYPE,
        "title": spec.get("title", ""),
        "description": spec.get("description", ""),
        "targetLevel": spec.get("targetLevel", "Fundamental → IELTS"),
        "durationMinutes": spec.get("durationMinutes", 60),
        "passingScorePercent": spec.get("passingScorePercent", DEFAULT_PASSING_SCORE_PERCENT),
        "strictProctoring": bool(spec.get("strictProctoring", True)),
        "parts": {
            "partA": [
                {
                    "id": q["id"],
                    "part": "partA",
                    "direction": q.get("direction", "uz_to_en"),
                    "maxScore": q.get("maxScore", 2),
                    "sourceText": q["sourceText"],
                    "hint": q.get("hint", ""),
                }
                for q in (parts.get("partA") or [])
            ],
            "partB": [
                {
                    "id": q["id"],
                    "part": "partB",
                    "direction": q.get("direction", "uz_to_en"),
                    "maxScore": q.get("maxScore", 2),
                    "sourceText": q["sourceText"],
                    "hint": q.get("hint", ""),
                }
                for q in (parts.get("partB") or [])
            ],
            "partC": [
                {
                    "id": q["id"],
                    "subsection": q.get("subsection", "tenses"),
                    "subsectionLabel": q.get("subsectionLabel", "Grammar"),
                    "kind": q["kind"],
                    "prompt": q["prompt"],
                    "options": q.get("options"),
                    "points": q.get("points", _grammar_item_max_score(q)),
                    **(
                        {
                            "gaps": [
                                {"id": g["id"], "label": g.get("label", "")}
                                for g in (q.get("gaps") or [])
                            ]
                        }
                        if q.get("kind") == "multi_gap"
                        else {}
                    ),
                }
                for q in (parts.get("partC") or [])
            ],
            "partD": {
                "title": part_d.get("title", ""),
                "level": part_d.get("level", ""),
                "passage": part_d.get("passage", ""),
                "questions": [
                    {
                        "id": q["id"],
                        "kind": q.get("kind", "tfng"),
                        "prompt": q["prompt"],
                        "options": q.get("options") or (["TRUE", "FALSE", "NOT GIVEN"] if q.get("kind") == "tfng" else None),
                    }
                    for q in (part_d.get("questions") or [])
                ],
            },
        },
    }


def import_entry_exam(payload: Any, actor: Any = None) -> dict[str, Any]:
    """Validate and persist a 4-part IELTS Entry Exam into Test + Question."""
    from django.db import transaction
    from django.utils import timezone
    from apps.legacy_schema.models import Question, Test
    from .mock_authoring import new_id

    spec = validate_entry_exam_payload(payload)
    now = timezone.now()
    test_id = new_id()
    part_a = spec["parts"]["partA"]
    part_b = spec["parts"]["partB"]
    part_c = spec["parts"]["partC"]
    part_d = spec["parts"]["partD"]
    part_d_qs = part_d["questions"]
    max_scores = compute_entry_exam_max_scores(spec)

    meta = {
        "format": GE_EXAM_FORMAT_TAG,
        "subtype": ENTRY_EXAM_SUBTYPE,
        "examSpec": spec,
        "passingScorePercent": spec["passingScorePercent"],
        "strictProctoring": spec["strictProctoring"],
        "partA": len(part_a),
        "partB": len(part_b),
        "partC": len(part_c),
        "partD": len(part_d_qs),
        "maxScores": max_scores,
        "grammar": len(part_c),
        "reading": len(part_d_qs),
        "writing": len(part_a) + len(part_b),
        "importedBy": getattr(actor, "id", None),
    }

    with transaction.atomic():
        test = Test.objects.create(
            id=test_id,
            type="ielts",
            title=spec["title"],
            level=spec["targetLevel"],
            is_demo=bool(payload.get("isDemo", False)),
            is_active=spec["publish"],
            duration_minutes=spec["durationMinutes"],
            section_question_counts=meta,
            created_at=now,
        )
        rows: list[Question] = []
        for item in part_a:
            rows.append(
                Question(
                    id=new_id(),
                    test_id=test.id,
                    section="writing",
                    type="short_answer",
                    prompt=item["sourceText"],
                    options=None,
                    correct_answer="|".join(item["referenceAnswers"]),
                    max_score=int(round(item["maxScore"])),
                    audio_url=None,
                    passage_text=None,
                    instructions=json.dumps({"part": "partA", "itemId": item["id"], "direction": item["direction"], "hint": item["hint"]}),
                    created_at=now,
                )
            )
        for item in part_b:
            rows.append(
                Question(
                    id=new_id(),
                    test_id=test.id,
                    section="writing",
                    type="short_answer",
                    prompt=item["sourceText"],
                    options=None,
                    correct_answer="|".join(item["referenceAnswers"]),
                    max_score=int(round(item["maxScore"])),
                    audio_url=None,
                    passage_text=None,
                    instructions=json.dumps({"part": "partB", "itemId": item["id"], "direction": item["direction"], "hint": item["hint"]}),
                    created_at=now,
                )
            )
        for item in part_c:
            ans_str = (
                json.dumps([g["correctAnswers"] for g in item["gaps"]])
                if item["kind"] == "multi_gap"
                else "|".join(item.get("correctAnswers") or [])
            )
            rows.append(
                Question(
                    id=new_id(),
                    test_id=test.id,
                    section="reading",
                    type="multiple_choice" if item["kind"] == "mcq" else "short_answer",
                    prompt=item["prompt"],
                    options=item.get("options"),
                    correct_answer=ans_str,
                    max_score=int(item.get("points", 1)),
                    audio_url=None,
                    passage_text=None,
                    instructions=json.dumps(
                        {
                            "part": "partC",
                            "itemId": item["id"],
                            "kind": item["kind"],
                            "subsection": item["subsection"],
                            "explanation": item.get("explanation", ""),
                        }
                    ),
                    created_at=now,
                )
            )
        for item in part_d_qs:
            rows.append(
                Question(
                    id=new_id(),
                    test_id=test.id,
                    section="reading",
                    type="multiple_choice" if item["kind"] in {"tfng", "mcq"} else "short_answer",
                    prompt=item["prompt"],
                    options=item.get("options"),
                    correct_answer="|".join(item["correctAnswers"]),
                    max_score=1,
                    audio_url=None,
                    passage_text=part_d["passage"],
                    instructions=json.dumps(
                        {
                            "part": "partD",
                            "itemId": item["id"],
                            "kind": item["kind"],
                            "title": part_d["title"],
                            "explanation": item.get("explanation", ""),
                        }
                    ),
                    created_at=now,
                )
            )
        for row in rows:
            row.save(force_insert=True)

    return {
        "id": test.id,
        "title": test.title,
        "description": spec["description"],
        "targetLevel": spec["targetLevel"],
        "durationMinutes": test.duration_minutes,
        "passingScorePercent": spec["passingScorePercent"],
        "strictProctoring": spec["strictProctoring"],
        "examSubtype": ENTRY_EXAM_SUBTYPE,
        "isPublished": test.is_active,
        "counts": {
            "partA": len(part_a),
            "partB": len(part_b),
            "partC": len(part_c),
            "partD": len(part_d_qs),
            "grammar": len(part_c),
            "reading": len(part_d_qs),
            "writing": len(part_a) + len(part_b),
            "total": len(part_a) + len(part_b) + len(part_c) + len(part_d_qs),
            "maxScore": max_scores["total"],
        },
        "maxScores": max_scores,
    }
