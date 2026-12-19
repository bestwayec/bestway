"""Deterministic submission compatibility, ported from Nest mock-answer/scoring.

No provider calls or teacher assessment. Stage C can reuse these pure functions.
"""
import json
import math
import re
import unicodedata

from .exam_blueprint import MULTILEVEL_LEVELS

# ECMAScript whitespace is not Python's \s/strip set (BOM is whitespace;
# U+0085 and U+001C are not). Keep this direct port separate from authoring.
JS_SPACE = '\u0009\u000a\u000b\u000c\u000d\u0020\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff'
SPACE_PATTERN = '[' + JS_SPACE + ']'


def trim(value):
    return value.strip(JS_SPACE)


def strict_answer_text(value):
    return re.sub(SPACE_PATTERN+'+', ' ', trim(unicodedata.normalize('NFKC', value)).lower())


def canonical_decision(value):
    token = re.sub('['+JS_SPACE+'-]+', '_', trim(value).upper())
    return 'NOT_GIVEN' if token in ('NOT_GIVEN','NO_INFORMATION') else token


def choice_index(value, options):
    normalized = strict_answer_text(value)
    for index, option in enumerate(options):
        if strict_answer_text(option)==normalized:
            return index
    if options == list('ABCDEFGH'):
        legacy = re.fullmatch(r'([a-h]) room \1', normalized)
        if legacy:
            normalized = legacy.group(1)
    if len(normalized)==1 and 'a'<=normalized<='z':
        index=ord(normalized)-ord('a')
        return index if index<len(options) else None
    return None


def respects_answer_rule(value, rule):
    tokens = [token for token in strict_answer_text(value).split(' ') if token]
    numeric = sum(bool(re.fullmatch(r'[+-]?[0-9]+(?:[.,:/-][0-9]+)*%?', token)) for token in tokens)
    def word(token):
        parts=re.split("[-'’]",token)
        return all(part and all(unicodedata.category(c).startswith('L') for c in part) for part in parts)
    words=sum(word(token) for token in tokens)
    if numeric+words!=len(tokens):
        return False
    return len(tokens)==1 and words==1 if rule=='ONE_WORD' else bool(tokens) and words<=1 and numeric<=1

ESTIMATE_VERSION = 'UZBMB_MULTILEVEL_EN_2026_V1_ESTIMATE_V1'
LISTENING = [(39,9),(37,8.5),(35,8),(32,7.5),(30,7),(26,6.5),(23,6),(18,5.5),(16,5),(13,4.5),(11,4),(6,3.5),(4,3),(2,2.5),(0,2)]
ACADEMIC = [(39,9),(37,8.5),(35,8),(33,7.5),(30,7),(27,6.5),(23,6),(19,5.5),(15,5),(13,4.5),(10,4),(6,3.5),(4,3),(2,2.5),(0,2)]
GENERAL = [(40,9),(39,8.5),(37,8),(36,7.5),(34,7),(32,6.5),(30,6),(27,5.5),(23,5),(19,4.5),(15,4),(12,3.5),(9,3),(6,2.5),(3,2),(0,2)]
WRITING = [0,10,14,17,21,25,28,31,33,35,37,38,40,41,43,45,47,48,50,51,53,55,57,59,61,62,63,64,65,67,69,72,75]
SPEAKING = [0,10,11,13,15,17,19,21,23,24,26,27,29,30,32,33,35,37,38,39,40,42,43,45,46,47,49,50,51,52,54,56,57,59,61,63,64,65,67,69,71,73,75]
NUMBER_WORDS = dict(zip(['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety', 'hundred', 'thousand', 'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth', 'twelfth'],
    list(map(str, range(21)))+['30','40','50','60','70','80','90','100','1000','1','2','3','4','5','6','7','8','9','10','12']))
WORD_BY_NUMBER = {n:w for w,n in NUMBER_WORDS.items()}


def js_round(value):
    return math.floor(value + .5)


def round_half(value):
    return js_round(value*2)/2


def normalize(value):
    value = unicodedata.normalize('NFKC', value).translate(str.maketrans({**{c:"'" for c in '‘’‚‛`´'}, **{c:'"' for c in '“”„‟'}, **{c:'-' for c in '–—―−'}})).lower()
    return trim(re.sub(SPACE_PATTERN+'+', ' ', re.sub(r'[.,/#!$%^&*;:{}=`~()"?\[\]<>+@\\|]', ' ', value)))


def variants(value):
    base = normalize(value)
    if not base:
        return set()
    result = {base}
    if '-' in base: result.add(base.replace('-', ' '))
    if ' ' in base: result.add(base.replace(' ', '-'))
    no_article = re.sub(r'^(a|an|the)\s+', '', base)
    result.add(no_article)
    if '-' in no_article: result.add(no_article.replace('-', ' '))
    for form in (base, no_article):
        if form in NUMBER_WORDS: result.add(NUMBER_WORDS[form])
        if form in WORD_BY_NUMBER: result.add(WORD_BY_NUMBER[form])
    return result


def correct(kind, response, keys, *, word_limit=None, accepted_variants=None, answer_rule=None, options=None):
    if not response or not trim(response) or not keys:
        return False
    if kind == 'math_spr':
        from .sat_scoring import spr_matches
        return spr_matches(response, keys, accepted_variants)
    if answer_rule in ('ONE_WORD', 'ONE_WORD_AND_OR_NUMBER'):
        return respects_answer_rule(response, answer_rule) and any(strict_answer_text(response) == strict_answer_text(k) for k in keys+(accepted_variants or []))
    if kind in ('true_false_notgiven', 'yes_no_notgiven'):
        return any(canonical_decision(response) == canonical_decision(k) for k in keys)
    if options and kind in ('multiple_choice','matching','matching_headings','map_labelling'):
        chosen = choice_index(response, options)
        expected = [choice_index(k, options) for k in keys]
        if chosen is not None and None not in expected:
            return chosen in expected
    if options and kind == 'multi_select':
        if trim(response).startswith('['):
            try: parts = json.loads(response)
            except ValueError: return False
            if not isinstance(parts, list) or not all(isinstance(p,str) for p in parts): return False
        elif choice_index(response, options) is not None:
            parts = [response]
        else:
            parts = [trim(p) for p in re.split(r'[,;]+', response) if trim(p)]
        if len(parts) == 1 and re.fullmatch('[a-z](?:'+SPACE_PATTERN+'+[a-z])+', parts[0], re.IGNORECASE|re.ASCII):
            parts = re.split(SPACE_PATTERN+'+',parts[0])
        chosen, expected = [choice_index(p, options) for p in parts], [choice_index(k, options) for k in keys]
        if None not in chosen and None not in expected:
            return set(chosen) == set(expected)
    if word_limit is not None and word_limit > 0 and len([p for p in normalize(response).split(' ') if p]) > word_limit:
        return False
    if kind == 'multi_select':
        choices = lambda value: {normalize(p) for p in re.split('[,;'+JS_SPACE+']+', value) if normalize(p)}
        return choices(response) == set().union(*(choices(k) for k in keys))
    expected = set().union(*(variants(k) for k in keys+(accepted_variants or [])))
    return bool(variants(response) & expected)


def duplicate_matching(questions, responses):
    selected = {}
    for q in questions:
        if q['type'] not in ('matching','matching_headings','map_labelling'): continue
        index = choice_index(responses.get(q['id'], ''), q.get('options') or [])
        if index is not None: selected.setdefault(index, []).append(q['id'])
    return {qid for items in selected.values() if len(items)>1 for qid in items}


def parse_band_table(raw):
    def display(value):
        if value is None: return 'null'
        if isinstance(value, bool): return 'true' if value else 'false'
        if isinstance(value, list): return ','.join('' if v is None else display(v) for v in value)
        if isinstance(value, dict): return '[object Object]'
        if isinstance(value, float) and value.is_integer(): return str(int(value))
        return str(value)
    if not isinstance(raw, list) or not raw: raise ValueError('Band jadvali bo‘sh bo‘lmasligi kerak')
    result = {}
    for row in raw:
        if not isinstance(row, (list,tuple)) or len(row)!=2: raise ValueError('Har bir qator [minRaw, band] ko‘rinishida bo‘lsin')
        minimum, band = row
        if type(minimum) not in (int,float) or not math.isfinite(minimum) or minimum != int(minimum) or not 0<=minimum<=40: raise ValueError(f'minRaw 0 dan 40 gacha butun son bo‘lsin (keldi: {display(minimum)})')
        if type(band) not in (int,float) or not math.isfinite(band) or not 0<=band<=9: raise ValueError(f'band 0 dan 9 gacha bo‘lsin (keldi: {display(band)})')
        if band*2!=js_round(band*2): raise ValueError(f'band 0.5 qadamda bo‘lsin (keldi: {display(band)})')
        # Nest's stable sort retains the first duplicate (despite its comment).
        result.setdefault(minimum, band)
    if 0 not in result: raise ValueError('Jadvalning oxirgi qatori minRaw=0 bo‘lishi shart')
    return sorted(result.items(), reverse=True)


# Owner decision 2026-11-12: a band (IELTS) or a standard score / CEFR level (Multilevel) is shown only for
# a full section, i.e. one with the official number of objective questions. A short or partial set gets its
# raw result only (e.g. 5/6 correct): scaling 1/1 to 40/40 would claim "Band 9.0". Tables are unchanged.
OFFICIAL_OBJECTIVE_QUESTIONS = {'ielts': 40, 'multilevel': 35}


def is_full_objective_section(exam_family, question_count):
    return question_count == OFFICIAL_OBJECTIVE_QUESTIONS.get(exam_family)


# ielts.org's indicative tables start at band 4.0: Listening 11, Academic Reading 10, General Training
# Reading 15 correct (out of 40). Below that no band is published, so none is shown ("below 4.0"); the
# overall average uses 3.5 for that skill. Nothing answered at all is band 0.
OFFICIAL_BAND_FLOOR = {'listening': 11, 'readingAcademic': 10, 'readingGeneral': 15}
BELOW_RANGE_BAND = 3.5


def grading_system_for_exam(exam_type):
    if exam_type == 'sat':
        return 'sat'
    return 'ielts' if exam_type in ('ielts_academic', 'ielts_general') else 'multilevel'


def effective_ielts_section_band(exam_type, skill, stored_band, raw, status='completed', tables=None):
    """Return the persisted IELTS section band, or compute it from a full 40-question objective section."""
    if grading_system_for_exam(exam_type) != 'ielts':
        return stored_band
    if stored_band is not None:
        return stored_band
    if status not in ('completed', 'grading') or skill not in ('listening', 'reading'):
        return None
    raw = raw or {}
    score, maximum = raw.get('score'), raw.get('max')
    if type(score) in (int, float) and type(maximum) in (int, float) and is_full_objective_section('ielts', maximum):
        answered = raw.get('answered')
        attempted = bool(score > 0) if answered is None else bool(answered > 0)
        return band_from_raw(skill, exam_type, score, maximum, tables=tables, attempted=attempted)
    return None


def band_table_key(skill, exam_type):
    return 'listening' if skill=='listening' else 'readingGeneral' if exam_type=='ielts_general' else 'readingAcademic'


def scaled_raw(score, maximum):
    return js_round(max(0,min(score,maximum))/maximum*40)


def below_official_range(skill, exam_type, score, maximum, attempted=True):
    """True when an answered Listening/Reading section is under the lowest raw mark that has a published band."""
    if maximum<=0 or not attempted: return False
    return scaled_raw(score, maximum) < OFFICIAL_BAND_FLOOR[band_table_key(skill, exam_type)]


def band_is_below_range(exam_type, skill, band, raw):
    """A stored section band that stands for "below 4.0": the 3.5 placeholder of an answered Listening/Reading
    section whose raw score is under the lowest published mark. Shown as "below 4.0", never as 3.5."""
    if exam_type not in ('ielts_academic','ielts_general') or skill not in ('listening','reading') or band != BELOW_RANGE_BAND:
        return False
    raw = raw or {}
    score, maximum = raw.get('score'), raw.get('max')
    return type(score) in (int,float) and type(maximum) in (int,float) and below_official_range(skill, exam_type, score, maximum)


def band_from_raw(skill, exam_type, score, maximum, tables=None, attempted=True):
    if maximum<=0 or not attempted: return 0
    if below_official_range(skill, exam_type, score, maximum): return BELOW_RANGE_BAND
    key = band_table_key(skill, exam_type)
    table = (tables or {}).get(key, LISTENING if key=='listening' else GENERAL if key=='readingGeneral' else ACADEMIC)
    return next((band for minimum,band in table if scaled_raw(score, maximum)>=minimum),0)


def estimate_objective(raw, maximum):
    if type(maximum) not in (int,float) or maximum != int(maximum) or maximum<1 or not math.isfinite(raw) or not 0<=raw<=maximum: raise ValueError('Invalid objective score')
    scaled = raw*35/maximum
    anchors = [(0,0),(9,37),(10,38),(17,50),(18,51),(27,64),(28,65),(35,75)]
    right = next(i for i,(x,_) in enumerate(anchors) if x>=scaled)
    x1,y1 = anchors[max(0,right-1)]; x2,y2 = anchors[right]
    value = y1 if x1==x2 else y1+(scaled-x1)*(y2-y1)/(x2-x1)
    return dict(rawCorrect=raw,questionCount=maximum,estimatedStandardScore=js_round(value*100)/100,scoreMethod='ESTIMATED',scoreVersion=ESTIMATE_VERSION,isOfficial=False)


def convert_expert(skill, raw):
    table = WRITING if skill=='writing' else SPEAKING
    if not math.isfinite(raw) or raw<0 or raw*2!=js_round(raw*2) or raw*2>=len(table): raise ValueError('Invalid expert raw score')
    return table[int(raw*2)]


# Lowest standard score of each Multilevel level, highest first, read from the blueprint's
# one level table (agency criteria 38 / 51 / 65); everything else calls multilevel_level().
MULTILEVEL_BELOW_B1 = 'BELOW_B1'
MULTILEVEL_LEVEL_FLOORS = [(item['min'], item['level']) for item in MULTILEVEL_LEVELS if item['level'] != MULTILEVEL_BELOW_B1]


def multilevel_level(score):
    if not math.isfinite(score) or not 0<=score<=75: raise ValueError('Invalid standard score')
    return next((level for floor, level in MULTILEVEL_LEVEL_FLOORS if score >= floor), MULTILEVEL_BELOW_B1)


def ielts_writing_band(task1, task2=None):
    """Task 2 counts twice as much as Task 1 (official weighting).
    When only one task is present, that task's band is used."""
    if task1 is None and task2 is None:
        return None
    if task1 is None:
        return round_half(task2)
    if task2 is None:
        return round_half(task1)
    return round_half((task1 + 2*task2) / 3)


def ielts_overall_band(bands, full_test=False):
    """Mean of the section bands to the nearest half band; .25 and .75 round up.
    A full test always divides by the four sections."""
    return round_half(sum(bands) / (4 if full_test else len(bands)))


def multilevel_overall_score(scores):
    """Mean of the section standard scores (0-75), one decimal."""
    return round(sum(scores) / len(scores), 1)


# IELTS overall band -> CEFR, as published by IELTS (ielts.org, "IELTS and the CEFR"):
# C2 8.5-9.0, C1 7.0-8.0, B2 5.5-6.5, B1 4.0-5.0. IELTS publishes no level under 4.0, so that is
# BELOW_B1 (the same code the Multilevel scale uses; the UI shows it through a translation key).
IELTS_CEFR_FLOORS = ((8.5, 'C2'), (7.0, 'C1'), (5.5, 'B2'), (4.0, 'B1'))


def cefr_band(band):
    return next((level for floor, level in IELTS_CEFR_FLOORS if band >= floor), MULTILEVEL_BELOW_B1)


def cefr_percent(percent):
    return next((level for minimum,level in [(90,'C1'),(75,'B2'),(60,'B1'),(45,'A2'),(30,'A1')] if percent>=minimum),'Below A1')


def calculate(exam_type, sections, answers, *, versioned=False, full_test=False, tables=None):
    """Return exact result and answer-score projections, without mutating inputs."""
    if exam_type == 'sat':
        from .sat_scoring import calculate_sat
        return calculate_sat(sections, answers, full_test=full_test)
    aggregates, projections = [], {}
    ielts = exam_type in ('ielts_academic','ielts_general')
    versioned = versioned and not ielts
    for section in sections:
        skill = section['skill']; auto = skill in ('listening','reading')
        agg = dict(skill=skill,score=0,max=0,pending=False,answered=0,tasks=[],count=0)
        for group in section['groups']:
            qs = group['questions']; group_scores = []
            duplicate = duplicate_matching(qs,{qid:a.get('response','') for qid,a in answers.items()}) if group.get('optionsReusable') is False else set()

            shared_clusters = {}
            if auto:
                from collections import defaultdict
                grouped_by_keys = defaultdict(list)
                for q in qs:
                    keys = tuple(sorted(str(k).strip().upper() for k in (q.get('correctAnswers') or [])))
                    if len(keys) >= 2 and q.get('points', 1) == 1 and q.get('type') in ('multi_select', 'multiple_choice'):
                        grouped_by_keys[keys].append(q)
                for keys, c_qs in grouped_by_keys.items():
                    if len(c_qs) >= 2:
                        for q in c_qs:
                            shared_clusters[q['id']] = c_qs

            cluster_handled = set()
            for q in qs:
                agg['max'] += q['points']; agg['count'] += 1; answer = answers.get(q['id'])
                if auto and q['id'] in shared_clusters:
                    if q['id'] in cluster_handled:
                        continue
                    c_qs = shared_clusters[q['id']]
                    cluster_handled.update(cq['id'] for cq in c_qs)

                    raw_tokens = []
                    any_cluster_answered = False
                    for cq in c_qs:
                        c_ans = answers.get(cq['id'])
                        if c_ans and trim(c_ans.get('response', '')):
                            any_cluster_answered = True
                            agg['answered'] += 1
                            r_val = c_ans.get('response', '')
                            if trim(r_val).startswith('['):
                                try:
                                    parsed_arr = json.loads(r_val)
                                    if isinstance(parsed_arr, list):
                                        raw_tokens.extend(str(item) for item in parsed_arr if item)
                                except Exception:
                                    pass
                            else:
                                for part in re.split(r'[,;' + JS_SPACE + ']+', r_val):
                                    if trim(part):
                                        raw_tokens.append(trim(part))

                    c_options = c_qs[0].get('options') or []
                    matched_indices = []
                    if c_options:
                        expected_indices = [choice_index(k, c_options) for k in c_qs[0].get('correctAnswers') or [] if choice_index(k, c_options) is not None]
                        for tok in raw_tokens:
                            c_idx = choice_index(tok, c_options)
                            if c_idx is not None and c_idx in expected_indices and c_idx not in matched_indices:
                                matched_indices.append(c_idx)
                    if not matched_indices:
                        norm_keys = [strict_answer_text(k) for k in c_qs[0].get('correctAnswers') or []]
                        for tok in raw_tokens:
                            st = strict_answer_text(tok)
                            if st in norm_keys and st not in matched_indices:
                                matched_indices.append(st)

                    for idx, cq in enumerate(c_qs):
                        cq_ans = answers.get(cq['id'])
                        if idx < len(matched_indices):
                            cq_match = True
                            cq_score = cq['points']
                        else:
                            cq_match = False
                            cq_score = 0
                        agg['score'] += cq_score
                        if cq_ans or any_cluster_answered:
                            projections[cq['id']] = dict(isCorrect=cq_match, score=cq_score, isGraded=True)
                    continue

                if auto:
                    if answer and trim(answer.get('response','')): agg['answered'] += 1
                    matches = bool(answer) and q['id'] not in duplicate and correct(q['type'],answer['response'],q.get('correctAnswers') or [],word_limit=q.get('wordLimit'),accepted_variants=q.get('acceptedVariants'),answer_rule=q.get('answerRule'),options=q.get('options'))
                    score = q['points'] if matches else 0
                    agg['score'] += score
                    if answer: projections[q['id']] = dict(isCorrect=matches,score=score,isGraded=True)
                elif answer and answer.get('isGraded'):
                    if trim(answer.get('response', '')) or answer.get('audioKey') or answer.get('hasImages') or answer.get('score'):
                        agg['answered'] += 1
                    score = answer.get('score') or 0
                    agg['score'] += score; group_scores.append(score); agg['tasks'].append((q['type'],score))
                else:
                    if answer and (trim(answer.get('response', '')) or answer.get('audioKey') or answer.get('hasImages')):
                        agg['answered'] += 1
                    agg['pending'] = True
            if versioned and skill=='speaking':
                agg['score'] -= sum(group_scores)
                if group_scores and len(group_scores)==len(qs): agg['score'] += round_half(sum(group_scores)/len(group_scores))
        if versioned and not auto:
            agg['max'] = sum(g.get('maxScore') if g.get('maxScore') is not None else g['questions'][0]['points'] if g['questions'] else 0 for g in section['groups'])
        aggregates.append(agg)
    pending = any(a['pending'] for a in aggregates)
    raw = {a['skill']:dict(score=a['score'],max=a['max']) for a in aggregates}
    bands, overall, cefr, standards, overall_score = None,None,None,None,None
    if ielts:
        bands = {}
        for a in aggregates:
            if not a['max']: continue
            skill = a['skill']
            if a['answered'] == 0 and not a['score']:
                # Nothing answered: band 0 for a full Listening/Reading section, no band otherwise.
                bands[skill] = 0 if skill in ('listening','reading') and is_full_objective_section('ielts', a['max']) else None
                continue
            if skill in ('listening','reading'):
                bands[skill] = (band_from_raw(skill,exam_type,a['score'],a['max'],tables,a['answered']>0)
                    if is_full_objective_section('ielts', a['max']) else None)
            elif not a['pending']:
                tasks = a['tasks']; t1 = next((s for t,s in tasks if t=='essay_task1'),None); t2 = next((s for t,s in tasks if t=='essay_task2'),None)
                if skill == 'writing':
                    # Official weighting uses (T1 + 2*T2)/3; a single present task uses its own band.
                    bands[skill] = ielts_writing_band(t1, t2) if (t1 is not None or t2 is not None) else None
                else:
                    bands[skill] = round_half(sum(s for _,s in tasks)/len(tasks)) if tasks else 0
        valid_bands = [b for b in bands.values() if b is not None]
        short = any(a['skill'] in ('listening','reading') and a['answered'] and not is_full_objective_section('ielts', a['max']) for a in aggregates)
        if not pending and valid_bands and not short:
            overall = ielts_overall_band(valid_bands, full_test); cefr = cefr_band(overall)
    elif versioned:
        standards = {}
        for a in aggregates:
            if not a['max'] or a['pending']: continue
            skill = a['skill']
            if a['answered'] == 0 and not a['score']:
                item = dict(rawScore=0, rawMax=a['max'], estimatedStandardScore=None, scoreMethod='SKIPPED', scoreVersion=ESTIMATE_VERSION, isOfficial=False, level='NOT_TAKEN', status='SKIPPED')
            elif skill in ('listening','reading') and not is_full_objective_section('multilevel', a['count']):
                item = dict(rawScore=a['score'], rawMax=a['max'], estimatedStandardScore=None, scoreMethod='RAW_ONLY',
                    scoreVersion=None, isOfficial=False, level=None, cefrLevel=None, status='COMPLETED', reason='SHORT_SECTION')
            else:
                item = estimate_objective(a['score'],a['max']) if skill in ('listening','reading') else dict(rawScore=a['score'],rawMax=a['max'],estimatedStandardScore=convert_expert(skill,a['score']),scoreMethod='ESTIMATED',scoreVersion=ESTIMATE_VERSION,isOfficial=False,gradingSource='HUMAN')
                item['level'] = multilevel_level(item['estimatedStandardScore'])
                item['cefrLevel'] = item['level']
                item['status'] = 'COMPLETED'
            standards[skill] = item
        short = any(item.get('scoreMethod') == 'RAW_ONLY' for item in standards.values())
        if not pending and not short:
            completed_scores = [standards[s]['estimatedStandardScore'] for s in standards if standards[s].get('estimatedStandardScore') is not None]
            if completed_scores:
                overall_score = multilevel_overall_score(completed_scores)
                cefr = multilevel_level(overall_score)
    elif not pending:
        total = sum(a['max'] for a in aggregates)
        cefr = cefr_percent(sum(a['score'] for a in aggregates)/total*100 if total else 0)
    result = dict(status='grading' if pending else 'completed',gradingSystem=grading_system_for_exam(exam_type),rawScores=raw,sectionBands=bands,overallBand=overall,cefrLevel=cefr)
    if versioned: result.update(standardScores=standards,overallScore=overall_score,scoreMethod='ESTIMATED',scoreVersion=ESTIMATE_VERSION,isOfficial=False)
    return result, projections


def skipped_skills(exam_type, raw_scores, section_bands, standard_scores):
    """Skills the candidate left entirely unanswered in a finished attempt, so a group average or a printed
    table never counts them as a real 0: a full IELTS Listening/Reading section is stored as band 0 (a wrong
    answer is at least 3.5), an IELTS Writing/Speaking with no band and no points, a Multilevel section as SKIPPED."""
    skipped = set()
    raw_scores, section_bands, standard_scores = raw_scores or {}, section_bands or {}, standard_scores or {}
    if exam_type == 'multilevel':
        for skill, item in standard_scores.items():
            if isinstance(item, dict) and item.get('status') == 'SKIPPED':
                skipped.add(skill)
        return skipped
    for skill, raw in raw_scores.items():
        points = raw.get('score') if isinstance(raw, dict) else None
        band = section_bands.get(skill)
        if skill in ('listening', 'reading'):
            if band == 0 and not points:
                skipped.add(skill)
        elif band is None and not points and isinstance(raw, dict) and raw.get('max'):
            skipped.add(skill)
    return skipped


def overall_without_skipped(exam_type, overall, section_bands, skipped):
    """(value, incomplete) - an attempt's overall as a GROUP average should count it: only the sections that
    were answered. IELTS divides by 4 in a full test, so a skipped section counted as a 0; here the overall is
    the mean of the answered sections' bands. A Multilevel overall already excludes skipped sections. The
    attempt's own stored overall (the student's result) is never changed; `incomplete` marks that sections
    were left out."""
    if overall is None or not skipped:
        return overall, False
    if exam_type == 'multilevel':
        return overall, True
    bands = [b for skill, b in (section_bands or {}).items()
        if skill not in skipped and type(b) in (int, float) and not isinstance(b, bool)]
    return (ielts_overall_band(bands) if bands else None), True


def partial_result(result):
    """A selected/incomplete practice is graded only on its observed work."""
    if result.get('gradingSystem') == 'sat':
        sat_scores = result.get('standardScores') or result.get('satScores') or {}
        is_full_sat = bool(isinstance(sat_scores, dict) and sat_scores.get('isFullSat'))
        return dict(
            result,
            standardScores=sat_scores,
            satScores=sat_scores,
            overallScore=result.get('overallScore') if is_full_sat else None,
            overallBand=None,
            cefrLevel=None,
            scoreMethod='PRACTICE_PARTIAL',
            isOfficial=False,
        )
    standards = (result.get('standardScores') or {}) if len(result.get('rawScores') or {}) <= 1 else {}
    return dict(result, standardScores=standards, overallScore=None, overallBand=None, cefrLevel=None,
        scoreMethod='PRACTICE_PARTIAL', scoreVersion=None, isOfficial=False)
