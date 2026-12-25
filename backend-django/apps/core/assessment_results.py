"""Deterministic assessment scoring and strict provider-result boundary."""
import copy
import math

from common.api.exceptions import ContractAPIException

from . import writing_rubric
from .mock_scoring import convert_expert, js_round, multilevel_level, round_half, MULTILEVEL_BELOW_B1


class ProviderError(Exception):
    def __init__(self, code, transient=False, uncertain=False, *, retry_after=0):
        self.code,self.transient,self.uncertain=code,transient,uncertain
        self.retry_after = retry_after
        super().__init__(code)

TEXT=['taskCoverage','grammar','vocabulary','fluencyCohesion','ideaDevelopment','register','spellingPunctuation','position','argumentBalance']
LISTS=['strengths','issues','missedPrompts','usefulPhrases']
TOP=['overallStrengths','priorityImprovements','recommendedPractice']
RESULT=['parts',*TOP,'grammarCorrections','vocabularyUpgrades','improvedExamples','confidence','pronunciationEvidence']
RELEVANCE_OPTIONAL_TOP = ('topic_relevance', 'off_topic_reason', 'off_topic', 'needs_review', 'topicRelevance', 'offTopicReason', 'offTopic', 'needsReview')
RELEVANCE_OPTIONAL_PART = ('topic_relevance', 'off_topic_reason', 'off_topic', 'needs_review', 'topicRelevance', 'offTopicReason')

def uses_multilevel_writing_v2(value):
    if not isinstance(value, dict) or value.get('program') != 'MULTILEVEL' or value.get('skill') != 'writing':
        return False
    version = str(value.get('rubricVersion') or value.get('rubric_version') or '').upper()
    return 'MULTILEVEL_WRITING' in version and version.endswith('_V2')


def keys(value):
    if value['program'] == 'MULTILEVEL':
        if uses_multilevel_writing_v2(value):
            return list(writing_rubric.MULTILEVEL_CRITERIA)
        return ['taskCoverage','grammar','vocabulary','cohesion','ideaDevelopment']
    return ['ta','cc','lr','gra'] if value['skill']=='writing' else ['fluency','lexical','grammar','pronunciation']


def count_words(value):
    """Match the Writing editor's whitespace and Unicode word-character rule."""
    return sum(any(character.isalnum() for character in token) for token in value.split())

def invalid():raise ProviderError('RESULT_SCHEMA_INVALID')
def exact(value,required):
    if not isinstance(value,dict) or set(value)!=set(required):invalid()
    return value
def text(value):
    if not isinstance(value,str) or len(value.encode('utf-16-le',errors='surrogatepass'))//2>8000:invalid()
    return value
def array(value,maximum=30):
    if not isinstance(value,list) or len(value)>maximum:invalid()
    return value
def texts(value):return [text(v) for v in array(value)]
def number(value,maximum,half=False):
    if type(value) not in (int,float) or not math.isfinite(value) or not 0<=value<=maximum or half and value*2!=js_round(value*2):invalid()
    return value
def objects(value,required):return [{k:text(exact(v,required)[k]) for k in required} for v in array(value)]
def half(value,maximum):return type(value) in (int,float) and math.isfinite(value) and 0<=value<=maximum and value*2==int(value*2)

def _parse_topic_relevance(obj, *, fallback_relevance='on_topic', fallback_reason=''):
    from .assessment_quality import TOPIC_RELEVANCE_VALUES
    raw_rel = obj.get('topic_relevance') if 'topic_relevance' in obj else obj.get('topicRelevance')
    if raw_rel is None:
        relevance = fallback_relevance
    else:
        if not isinstance(raw_rel, str) or raw_rel not in TOPIC_RELEVANCE_VALUES:
            invalid()
        relevance = raw_rel
    raw_reason = obj.get('off_topic_reason') if 'off_topic_reason' in obj else obj.get('offTopicReason')
    if raw_reason is None:
        reason = fallback_reason
    else:
        reason = text(raw_reason).strip()
    return relevance, reason


def validate(value,input):
    from . import assessment_quality as quality
    if isinstance(value, dict) and 'diagnostic_feedback' in value:
        value = {k: v for k, v in value.items() if k != 'diagnostic_feedback'}
    # Results saved before the internal practice grade was removed still carry a 'practiceGrade' key: accepted, never produced.
    optional_top = [k for k in RELEVANCE_OPTIONAL_TOP if isinstance(value, dict) and k in value]
    required=RESULT+(['practiceGrade'] if quality.enabled(input) and isinstance(value,dict) and 'practiceGrade' in value else [])+optional_top
    row=exact(value,required)
    top_relevance, top_reason = _parse_topic_relevance(row)
    if row['pronunciationEvidence']!=input['pronunciationEvidence']:invalid()
    rows=array(row['parts'],20)
    if len(rows)!=len(input['parts']):invalid()
    seen=set();parts=[];criteria_keys=keys(input)
    if input['program']=='MULTILEVEL' and input.get('skill')=='writing' and rows and isinstance(rows[0], dict) and isinstance(rows[0].get('criteria'), dict) and set(rows[0]['criteria'])==set(writing_rubric.MULTILEVEL_CRITERIA):
        criteria_keys=writing_rubric.MULTILEVEL_CRITERIA
    for p in rows:
        optional_part = [k for k in RELEVANCE_OPTIONAL_PART if isinstance(p, dict) and k in p]
        exact(p,['id','rawScore','criteria','evidence','feedback']+(['evidenceQuotes'] if quality.enabled(input) else [])+optional_part);identifier=text(p['id'])
        spec=next((s for s in input['parts'] if s['id']==identifier),None)
        if spec is None or identifier in seen:invalid()
        seen.add(identifier);criteria=exact(p['criteria'],criteria_keys);evidence=exact(p['evidence'],criteria_keys)
        part_relevance, part_reason = _parse_topic_relevance(p, fallback_relevance=top_relevance, fallback_reason=top_reason)
        normalized={};explanations={}
        for key in criteria_keys:
            unavailable=key=='pronunciation' and input['pronunciationEvidence']=='UNAVAILABLE'
            if unavailable and criteria[key] is not None:invalid()
            normalized[key]=None if unavailable else number(criteria[key],spec['max'],True)
            explanations[key]=text(evidence[key])
            if not explanations[key].strip():invalid()
        raw=None if p['rawScore'] is None else number(p['rawScore'],spec['max'],input['program']=='MULTILEVEL')
        if input['program']!='MULTILEVEL':
            if None not in normalized.values():
                mean = sum(normalized.values())/len(normalized)
                raw = round_half(mean) if input['skill']=='writing' else mean
            else:
                raw = None
        elif input['skill']=='writing' and isinstance(p.get('criteria'), dict) and all(k in p['criteria'] for k in writing_rubric.MULTILEVEL_CRITERIA):
            # Multilevel Writing v2: four criteria derive the task raw score.
            derived = writing_rubric.multilevel_task_score(p['criteria'], spec['max'])
            if derived is not None:
                raw = derived
        if input['program']=='MULTILEVEL' and raw is None:invalid()
        fb=exact(p['feedback'],[*TEXT,*LISTS,'forCovered','againstCovered'])
        feedback={k:text(fb[k]) for k in TEXT};feedback.update({k:texts(fb[k]) for k in LISTS})
        for k in ('forCovered','againstCovered'):
            if fb[k] is not None and type(fb[k]) is not bool:invalid()
            feedback[k]=fb[k]
        if input['program']=='MULTILEVEL' and input['skill']=='speaking' and identifier=='3' and raw==6 and (feedback['forCovered'] is not True or feedback['againstCovered'] is not True):invalid()
        rated=dict(id=identifier,rawScore=raw,criteria=normalized,evidence=explanations,feedback=feedback,
            topic_relevance=part_relevance,off_topic_reason=part_reason)
        quality.enforce_topic_relevance_part_caps(input, spec, rated)
        if quality.enabled(input):
            rated['evidenceQuotes']=copy.deepcopy(p['evidenceQuotes'])
            quality.check(input,spec,rated)
        parts.append(rated)
    examples=objects(row['improvedExamples'],['partId','text'])
    if any(e['partId'] not in seen for e in examples):invalid()
    overall_relevance = quality.worst_topic_relevance(top_relevance, *(p.get('topic_relevance', 'on_topic') for p in parts))
    part_reasons = [p.get('off_topic_reason', '').strip() for p in parts if p.get('off_topic_reason', '').strip()]
    if top_reason and top_reason not in part_reasons:
        part_reasons.insert(0, top_reason)
    overall_reason = ' '.join(dict.fromkeys(part_reasons))
    is_off_topic = overall_relevance in quality.OFF_TOPIC_SEVERE
    result=dict(parts=parts,**{k:texts(row[k]) for k in TOP},grammarCorrections=objects(row['grammarCorrections'],['original','corrected','explanation']),
        vocabularyUpgrades=objects(row['vocabularyUpgrades'],['original','alternative','explanation']),improvedExamples=examples,
        confidence=number(row['confidence'],1),pronunciationEvidence=input['pronunciationEvidence'],
        topic_relevance=overall_relevance,off_topic_reason=overall_reason,
        off_topic=is_off_topic,needs_review=is_off_topic)
    result['diagnostic_feedback'] = format_diagnostic_feedback(result, input)
    return quality.attach_grade(input,result)


# Official IELTS criterion names and short codes. Writing Task 1 is assessed on Task Achievement,
# Task 2 on Task Response; Speaking's first criterion is Fluency and Coherence.
IELTS_CRITERIA = {
    'ta': ('TA/TR', 'Task Achievement / Task Response'),
    'cc': ('CC', 'Coherence and Cohesion'),
    'lr': ('LR', 'Lexical Resource'),
    'gra': ('GRA', 'Grammatical Range and Accuracy'),
    'fluency': ('FC', 'Fluency and Coherence'),
    'lexical': ('LR', 'Lexical Resource'),
    'grammar': ('GRA', 'Grammatical Range and Accuracy'),
    'pronunciation': ('P', 'Pronunciation'),
}
MULTILEVEL_CRITERIA = {
    'taskCoverage': 'Task Coverage & Content',
    'content': 'Content & Task Fulfilment',
    'organization': 'Organization & Coherence',
    'grammar': 'Grammatical Accuracy & Range',
    'vocabulary': 'Lexical Resource & Vocabulary',
    'cohesion': 'Coherence & Organization',
    'ideaDevelopment': 'Idea Development & Relevance',
}


def part_label(part_id):
    """'task1:<question>' -> 'Task 1'; Multilevel writing ids use Task 1.1 / 1.2 / 2."""
    identifier = str(part_id or '')
    if identifier.startswith('task1'): return 'Task 1'
    if identifier.startswith('task2'): return 'Task 2'
    if identifier in writing_rubric.MULTILEVEL_TASK_IDS: return writing_rubric.MULTILEVEL_TASK_IDS[identifier]
    if identifier == 'speaking': return 'Speaking'
    return identifier


def criterion_name(key, part_id, multilevel):
    """Display name and short code of one rubric criterion of one part."""
    if multilevel or key not in IELTS_CRITERIA:
        return MULTILEVEL_CRITERIA.get(key, writing_rubric.MULTILEVEL_CRITERIA_LABELS.get(key, key.replace('_', ' ').title())), None
    code, name = IELTS_CRITERIA[key]
    if key == 'ta':
        label = part_label(part_id)
        if label == 'Task 1': code, name = 'TA', 'Task Achievement'
        elif label == 'Task 2': code, name = 'TR', 'Task Response'
    return f'{name} ({code})', code


def criteria_by_part(result, input=None):
    """Every part's criteria with its score and the assessor's explanation, in rubric order.
    Writing Task 1 and Task 2 are listed separately (Task 2 carries twice the weight)."""
    multilevel = bool(input) and input.get('program') == 'MULTILEVEL'
    rows = []
    for p in (result or {}).get('parts') or []:
        crit = p.get('criteria') or {}
        evid = p.get('evidence') or {}
        if not multilevel and input is None and any(k in MULTILEVEL_CRITERIA and k != 'grammar' for k in crit):
            multilevel = True
        criteria = []
        for key, value in crit.items():
            name, code = criterion_name(key, p.get('id'), multilevel)
            criteria.append(dict(key=key, code=code, criterion=name, score=value, comment=evid.get(key, '')))
        weight = 2 if str(p.get('id') or '').startswith('task2') else 1
        rows.append(dict(partId=p.get('id'), part=part_label(p.get('id')), weight=weight, criteria=criteria))
    return rows


def assessment_reviewed_job_ids(job_ids):
    """Jobs a teacher accepted or overrode (the audit trail of the review actions)."""
    from apps.legacy_schema.models import AuditLog
    ids = list(job_ids)
    if not ids: return set()
    return set(AuditLog.objects.filter(entity='AssessmentJob', entity_id__in=ids,
        action__in=('assessment.accept', 'assessment.override')).values_list('entity_id', flat=True))


def provisional_skills(latest_jobs, reviewed_ids):
    """Writing/Speaking skills whose current score is still the AI's estimate (same rule as the
    attempt's teacherConfirmed): final only once a teacher scored it, or accepted/overrode the AI result."""
    return sorted({job.skill for job in latest_jobs
        if not (job.final_score_source == 'TEACHER' or (job.status == 'SUCCEEDED' and job.id in reviewed_ids))})


def _part_corrections(result):
    rows = []
    for item in (result or {}).get('grammarCorrections') or []:
        if not isinstance(item, dict):
            continue
        original = str(item.get('original') or '').strip()
        corrected = str(item.get('corrected') or '').strip()
        if original and corrected:
            reason = str(item.get('reason') or item.get('explanation') or '\u2026').strip()
            rows.append(dict(original=original, corrected=corrected, reason=reason))
    return rows


def writing_report(result, input=None):
    """Scannable structured Writing report shared by student and teacher views."""
    if not isinstance(result, dict) or not (result.get('parts') or []):
        return None
    input = input or {}
    program = 'MULTILEVEL' if input.get('program') == 'MULTILEVEL' else 'IELTS'
    multilevel = program == 'MULTILEVEL'
    parts = result.get('parts') or []
    writing_ids = set(writing_rubric.MULTILEVEL_TASK_IDS)
    looks_writing = input.get('skill') == 'writing' or any(
        str(p.get('id') or '').startswith(('task1', 'task2')) or str(p.get('id') or '') in writing_ids
        or any(k in writing_rubric.MULTILEVEL_CRITERIA for k in (p.get('criteria') or {}))
        or any(k in ('ta', 'cc', 'lr', 'gra') for k in (p.get('criteria') or {}))
        for p in parts
    )
    if not looks_writing:
        return None
    input_parts = {p.get('id'): p for p in input.get('parts') or [] if isinstance(p, dict)}
    global_strengths = [str(s).strip() for s in result.get('overallStrengths') or [] if str(s).strip()]
    global_improvements = [str(s).strip() for s in (result.get('priorityImprovements') or []) + (result.get('recommendedPractice') or []) if str(s).strip()]
    all_corrections = _part_corrections(result)
    all_sentence_corrections = [
        {
            "original": c["original"],
            "corrected": c["corrected"],
            "reason": c["reason"],
            "category": writing_rubric._normalize_correction_category(c.get("category")),
        }
        for c in all_corrections
    ]
    all_upgraded_vocab = writing_rubric._parse_upgraded_vocabulary(result)
    tasks = []
    for part in parts:
        part_id = str(part.get('id') or '')
        criteria_raw = part.get('criteria') or {}
        evidence = part.get('evidence') or {}
        feedback = part.get('feedback') or {}
        spec = input_parts.get(part_id) or {}
        if multilevel:
            maximum = spec.get('max') or writing_rubric.MULTILEVEL_TASK_MAX.get(part_id) or max([v for v in criteria_raw.values() if isinstance(v, (int, float))] or [6])
        else:
            maximum = 9
        rows = []
        structured_criteria = {}
        for key, value in criteria_raw.items():
            name, code = criterion_name(key, part_id, multilevel)
            justification = str(evidence.get(key) or feedback.get(key) or '').strip()
            rows.append(dict(key=key, code=code, criterion=name, score=value, maxScore=maximum, justification=justification))
            structured_criteria[key] = dict(score=value, justification=justification)
        criteria_flat = {k: v for k, v in criteria_raw.items() if v is not None}
        if multilevel:
            task_score = writing_rubric.multilevel_task_score(criteria_flat, maximum)
            if task_score is None and part.get('rawScore') is not None:
                task_score = round_half(part['rawScore'])
        else:
            task_type = 'task2' if 'task2' in part_id or 'essay_task2' in part_id else 'task1'
            task_score = part.get('rawScore') if half(part.get('rawScore'), 9) else writing_rubric.ielts_task_band(criteria_flat, task_type)
            if task_score is not None:
                task_score = round_half(task_score)
        part_strengths = [str(s).strip() for s in feedback.get('strengths') or [] if str(s).strip()]
        part_improvements = [str(s).strip() for s in feedback.get('issues') or [] if str(s).strip()]
        strengths = (part_strengths + [s for s in global_strengths if s not in part_strengths])[:3]
        improvements = (part_improvements + [s for s in global_improvements if s not in part_improvements])[:4]
        part_corrections = feedback.get('corrections') if isinstance(feedback.get('corrections'), list) else None
        if part_corrections is not None:
            corrections = []
            for item in part_corrections:
                if isinstance(item, dict) and str(item.get('original') or '').strip() and str(item.get('corrected') or '').strip():
                    corrections.append(dict(original=str(item['original']).strip(), corrected=str(item['corrected']).strip(), reason=str(item.get('reason') or item.get('explanation') or '').strip()))
            task_sentence_corrections = [
                {
                    "original": c["original"],
                    "corrected": c["corrected"],
                    "reason": c["reason"],
                    "category": writing_rubric._normalize_correction_category(c.get("category")),
                }
                for c in corrections
            ]
        else:
            corrections = all_corrections
            task_sentence_corrections = all_sentence_corrections
        summary = str(part.get('summary') or result.get('summary') or feedback.get('taskCoverage') or '').strip()
        if len(parts) > 1 and result.get('summary'):
            summary = str(part.get('summary') or '').strip()
        tasks.append(dict(
            partId=part_id, part=part_label(part_id), title=part_label(part_id), taskType=part_id,
            taskScore=task_score, band=task_score, max=maximum, maxScore=maximum,
            criteria=structured_criteria, criteriaFeedback=structured_criteria, criteria_rows=rows,
            strengths=strengths, improvements=improvements,
            corrections=corrections, sentenceCorrections=task_sentence_corrections,
            upgradedVocabulary=all_upgraded_vocab, summary=summary,
        ))
    if multilevel:
        overall = writing_rubric.multilevel_writing_overall(tasks, partial=input.get('practiceMode') == 'PARTIAL')
        overall_band = None
        overall_score = overall.get('score')
        cefr_level = overall.get('cefrLevel')
        raw_total = overall.get('rawTotal')
        raw_max = overall.get('rawMax')
        level = overall.get('level')
    else:
        t1 = next((t['taskScore'] for t in tasks if 'task1' in t['partId']), None)
        t2 = next((t['taskScore'] for t in tasks if 'task2' in t['partId']), None)
        if t1 is None and t2 is None and tasks:
            t1 = tasks[0]['taskScore']
        overall_band = writing_rubric.ielts_overall_writing_band(t1, t2)
        overall_score = None
        raw_total = raw_max = level = None
        cefr_level = None
        if overall_band is not None:
            from .mock_scoring import cefr_band
            cefr_level = cefr_band(overall_band)
            if cefr_level == MULTILEVEL_BELOW_B1:
                cefr_level = 'A2'
    summary = str(result.get('summary') or '').strip()
    if not summary:
        for row in tasks:
            if row['summary']:
                summary = row['summary']
                break
    return dict(
        program=program,
        overallBand=overall_band, overall_band=overall_band,
        overallScore=overall_score, overall_score=overall_score,
        overall=overall_band if not multilevel else overall_score,
        rawTotal=raw_total, rawMax=raw_max,
        level=level, cefrLevel=cefr_level, cefr_level=cefr_level,
        tasks=tasks,
        strengths=global_strengths[:3],
        improvements=global_improvements[:4],
        corrections=all_corrections,
        sentenceCorrections=all_sentence_corrections,
        upgradedVocabulary=all_upgraded_vocab,
        summary=summary,
    )


def format_diagnostic_feedback(result, input=None):
    if not isinstance(result, dict):
        return None
    criteria_scores = []
    parts = result.get('parts') or []
    by_part = criteria_by_part(result, input)
    several = len(by_part) > 1
    for row in by_part:
        for c in row['criteria']:
            if c['score'] is None:
                continue
            criteria_scores.append({
                'criterion': f"{row['part']} · {c['criterion']}" if several else c['criterion'],
                'code': c['code'],
                'part': row['part'],
                'score': c['score'],
                'comment': c['comment'],
            })
    if not criteria_scores and parts:
        p = parts[0]
        if p.get('rawScore') is not None:
            criteria_scores.append({
                'criterion': 'Overall Demonstrated Score',
                'score': p.get('rawScore'),
                'comment': p.get('feedback', {}).get('taskCoverage', '')
            })

    mistakes_and_fixes = []
    for item in result.get('grammarCorrections') or []:
        mistakes_and_fixes.append({
            'original': item.get('original', ''),
            'corrected': item.get('corrected', ''),
            'explanation': item.get('explanation', '')
        })

    vocabulary_upgrades = []
    for item in result.get('vocabularyUpgrades') or []:
        vocabulary_upgrades.append({
            'original': item.get('original', ''),
            'alternative': item.get('alternative', ''),
            'explanation': item.get('explanation', '')
        })

    action_plan = []
    for item in result.get('priorityImprovements') or []:
        if item and item not in action_plan:
            action_plan.append(item)
    for item in result.get('recommendedPractice') or []:
        if item and item not in action_plan:
            action_plan.append(item)

    improved = result.get('improvedExamples') or []
    band_8_rewrite = "\n\n".join(e.get('text', '') for e in improved if e.get('text'))
    if not band_8_rewrite and parts:
        band_8_rewrite = parts[0].get('feedback', {}).get('register', '')

    topic_relevance = result.get('topic_relevance') or result.get('topicRelevance') or 'on_topic'
    off_topic_reason = str(result.get('off_topic_reason') or result.get('offTopicReason') or '').strip()
    off_topic = bool(result.get('off_topic') or result.get('offTopic') or topic_relevance in ('off_topic', 'memorized_or_irrelevant'))
    stored_report = result.get('writingReport') if isinstance(result.get('writingReport'), dict) else None
    report = stored_report or writing_report(result, input)
    stored_speaking_report = (
        result.get('speakingReport')
        if isinstance(result.get('speakingReport'), dict)
        else result.get('speaking_report')
        if isinstance(result.get('speaking_report'), dict)
        else None
    )
    return {
        'criteria_scores': criteria_scores,
        'criteria_by_part': by_part,
        'mistakes_and_fixes': mistakes_and_fixes,
        'vocabulary_upgrades': vocabulary_upgrades,
        'action_plan': action_plan,
        'band_8_rewrite': band_8_rewrite,
        'topic_relevance': topic_relevance,
        'topicRelevance': topic_relevance,
        'off_topic': off_topic,
        'offTopic': off_topic,
        'off_topic_reason': off_topic_reason,
        'offTopicReason': off_topic_reason,
        **({'writingReport': report, 'writing_report': report} if report else {}),
        **({'speakingReport': stored_speaking_report, 'speaking_report': stored_speaking_report} if stored_speaking_report else {}),
        'strengths': [s for s in (result.get('overallStrengths') or []) if s],
        'improvements': [s for s in (result.get('priorityImprovements') or []) if s],
    }

def fail(message):raise ContractAPIException('ASSESSMENT_INVALID_SCORE',message,400)
def score(input,result):
    by_id={p['id']:p for p in result['parts']}
    if len(by_id)!=len(input['parts']) or len(result['parts'])!=len(input['parts']):fail('Incomplete rubric')
    parts=[]
    for part in input['parts']:
        rated=by_id.get(part['id'])
        if rated is None:fail('Missing rubric part')
        if input['program']=='MULTILEVEL':
            value=rated['rawScore']
            if input['skill']=='writing' and value is None:
                criteria = rated.get('criteria') or {}
                if all(k in criteria for k in writing_rubric.MULTILEVEL_CRITERIA):
                    value = writing_rubric.multilevel_task_score(criteria, part['max'])
            if not half(value,part['max']):fail('Raw score must use half points within the task maximum')
        else:
            required=['ta','cc','lr','gra'] if input['skill']=='writing' else ['fluency','lexical','grammar','pronunciation']
            if input['skill']=='speaking' and rated['criteria'].get('pronunciation','missing') is None:value=None
            else:
                if not all(half(rated['criteria'].get(k),9) for k in required):fail('Four criterion bands are required')
                if input['skill']=='writing':
                    if rated.get('taskScoreOverride') and half(rated.get('rawScore'),9):
                        value=round_half(rated['rawScore'])
                    else:
                        value=round_half(sum(rated['criteria'][k] for k in required)/4)
                else:
                    if rated.get('taskScoreOverride') and half(rated.get('rawScore'),9):
                        value=round_half(rated['rawScore'])
                    else:
                        value=round_half(sum(rated['criteria'][k] for k in required)/4)
        parts.append(dict(id=part['id'],score=value))
    if any(p['score'] is None for p in parts):return dict(score=None,rawTotal=None,level=None,parts=parts)
    if input['program']=='MULTILEVEL':
        raw=sum(p['score'] for p in parts)
        if input.get('practiceMode')=='PARTIAL':return dict(score=raw,rawTotal=raw,level=None,parts=parts)
        value=convert_expert(input['skill'],raw)
        scored=dict(score=value,rawTotal=raw,level=multilevel_level(value),parts=parts)
        if input['skill']=='writing':scored['cefrLevel']=writing_cefr_level(value)
        return scored
    if input['skill']=='writing':
        bands = [p['score'] for p in parts]
        if len(parts)==1:
            overall = writing_rubric.ielts_overall_writing_band(bands[0], None)
        else:
            weights=[p.get('weight',2 if p['id'].startswith('task2') else 1) for p in input['parts']]
            overall = round_half(sum(p['score']*w for p,w in zip(parts,weights))/sum(weights))
        return dict(score=overall,rawTotal=None,level=None,parts=parts)
    weights=[1 for _ in input['parts']]
    return dict(score=round_half(sum(p['score']*w for p,w in zip(parts,weights))/sum(weights)),rawTotal=None,level=None,parts=parts)


def writing_cefr_level(standard_score):
    """Display CEFR band A2/B1/B2/C1 for a Multilevel Writing standard score."""
    level = multilevel_level(float(standard_score))
    return 'A2' if level == MULTILEVEL_BELOW_B1 else level

def combine(a,b,input):
    from .assessment_quality import worst_topic_relevance
    result=copy.deepcopy(b);result['confidence']=min(a['confidence'],b['confidence'])
    result['topic_relevance'] = worst_topic_relevance(a.get('topic_relevance', 'on_topic'), b.get('topic_relevance', 'on_topic'))
    reasons = [str(x or '').strip() for x in (a.get('off_topic_reason'), b.get('off_topic_reason')) if str(x or '').strip()]
    result['off_topic_reason'] = ' '.join(dict.fromkeys(reasons))
    for part in result['parts']:
        previous=next((p for p in a['parts'] if p['id']==part['id']),None)
        if previous is None:invalid()
        def mean(x,y):return None if x is None or y is None else js_round(x+y)/2
        part['rawScore']=mean(previous['rawScore'],part['rawScore'])
        part['criteria']={k:mean(previous['criteria'][k],v) for k,v in part['criteria'].items()}
        part['topic_relevance'] = worst_topic_relevance(previous.get('topic_relevance', 'on_topic'), part.get('topic_relevance', 'on_topic'))
        p_reasons = [str(x or '').strip() for x in (previous.get('off_topic_reason'), part.get('off_topic_reason')) if str(x or '').strip()]
        part['off_topic_reason'] = ' '.join(dict.fromkeys(p_reasons))
    return validate(result,input)

def empty(input):
    return dict(parts=[dict(id=p['id'],rawScore=0 if input['program']=='MULTILEVEL' else None,criteria={},evidence={},
        feedback=dict(**{k:'' for k in TEXT},**{k:[] for k in LISTS},forCovered=None,againstCovered=None)) for p in input['parts']],
        **{k:[] for k in TOP},grammarCorrections=[],vocabularyUpgrades=[],improvedExamples=[],confidence=0,pronunciationEvidence='UNAVAILABLE')

def feedback_edit(value,base):
    """Validate editable feedback without manufacturing manual rubric evidence."""
    if isinstance(value, dict):
        ignored = {'diagnostic_feedback', 'writingReport', 'writing_report', 'speakingReport', 'speaking_report', 'summary'}
        value = {k: v for k, v in value.items() if k not in ignored}
    optional_top = [k for k in RELEVANCE_OPTIONAL_TOP if isinstance(value, dict) and (k in value or k in base)]
    row=exact(value,RESULT+(['practiceGrade'] if 'practiceGrade' in base else [])+[k for k in optional_top if k in value]);parts=array(row['parts'],20)
    if row.get('practiceGrade')!=base.get('practiceGrade'):invalid()
    if len(parts)!=len(base['parts']):invalid()
    seen=set();rated=[]
    for part in parts:
        original=next((p for p in base['parts'] if p['id']==part.get('id')),None) if isinstance(part,dict) else None
        optional_part = [k for k in RELEVANCE_OPTIONAL_PART if isinstance(part, dict) and k in part]
        teacher_flags = [k for k in ('taskScoreOverride',) if isinstance(part, dict) and k in part and original and k in original]
        exact(part,['id','rawScore','criteria','evidence','feedback']+(['evidenceQuotes'] if original and 'evidenceQuotes' in original else [])+optional_part+teacher_flags);identifier=text(part['id'])
        if original and part.get('evidenceQuotes')!=original.get('evidenceQuotes'):invalid()
        if identifier in seen or not any(p['id']==identifier for p in base['parts']):invalid()
        seen.add(identifier);fb=exact(part['feedback'],[*TEXT,*LISTS,'forCovered','againstCovered'])
        feedback={k:text(fb[k]) for k in TEXT};feedback.update({k:texts(fb[k]) for k in LISTS})
        for key in ('forCovered','againstCovered'):
            if fb[key] is not None and type(fb[key]) is not bool:invalid()
            feedback[key]=fb[key]
        preserved = {k: original[k] for k in ('taskScoreOverride',) if original and original.get(k) is not None}
        rated.append(dict(part, **preserved, feedback=feedback))
    examples=objects(row['improvedExamples'],['partId','text'])
    if any(e['partId'] not in seen for e in examples):invalid()
    return dict(row,parts=rated,**{k:texts(row[k]) for k in TOP},
        grammarCorrections=objects(row['grammarCorrections'],['original','corrected','explanation']),
        vocabularyUpgrades=objects(row['vocabularyUpgrades'],['original','alternative','explanation']),improvedExamples=examples)

def _teacher_part_score(part, override, original, input):
    """Apply a teacher override to one part and keep the native rubric consistent."""
    program = input['program']
    skill = input['skill']
    if program == 'MULTILEVEL':
        if skill == 'speaking' and isinstance(override.get('criteria'), dict) and override['criteria']:
            from . import speaking_rubric

            try:
                criteria = speaking_rubric.normalize_criteria(
                    override['criteria'], speaking_rubric.MULTILEVEL_SPEAKING_CRITERIA,
                    maximum=part['max'], require_all=True,
                )
            except ValueError:
                fail('Five Multilevel speaking criteria must use half points within the part maximum')
            raw = override.get('rawScore')
            derived = speaking_rubric.multilevel_speaking_part_score(
                criteria, part['max'], part_id=part['id'], raw_score=None,
                for_covered=override.get('forCovered', (original.get('feedback') or {}).get('forCovered')),
                against_covered=override.get('againstCovered', (original.get('feedback') or {}).get('againstCovered')),
            )
            if derived is None:
                fail('Complete Multilevel speaking criteria are required')
            if raw is None:
                raw = derived
            elif not half(raw, part['max']):
                fail('Raw score must use half points within the task maximum')
            return dict(original, rawScore=raw, criteria=criteria)
        if skill == 'writing' and isinstance(override.get('criteria'), dict) and override['criteria']:
            try:
                criteria = writing_rubric.normalize_criteria(
                    override['criteria'], writing_rubric.MULTILEVEL_CRITERIA,
                    maximum=part['max'], require_all=True,
                )
            except ValueError:
                fail('Four Multilevel writing criteria must use half points within the task maximum')
            derived = writing_rubric.multilevel_task_score(criteria, part['max'])
            if override.get('rawScore') is not None:
                raw = override['rawScore']
                if not half(raw, part['max']):
                    fail('Raw score must use half points within the task maximum')
            else:
                raw = derived
            return dict(original, rawScore=raw, criteria=criteria)
        return dict(original, rawScore=override.get('rawScore'), criteria=override.get('criteria') or original['criteria'])
    if skill == 'writing':
        criteria = copy.deepcopy(override.get('criteria') or original.get('criteria') or {})
        if not criteria:
            fail('Four criterion bands are required')
        try:
            normalized = writing_rubric.normalize_criteria(
                criteria, writing_rubric.IELTS_CRITERIA_KEYS, maximum=9, require_all=True,
            )
        except ValueError:
            fail('Four criterion bands are required')
        explicit_raw = override.get('rawScore')
        if explicit_raw is not None:
            if not half(explicit_raw, 9):
                fail('Task band must use half-band increments')
            return dict(original, rawScore=explicit_raw, criteria=normalized, taskScoreOverride=True)
        raw = writing_rubric.ielts_task_band(normalized)
        updated = dict(original, rawScore=raw, criteria=normalized)
        updated.pop('taskScoreOverride', None)
        return updated
    if skill == 'speaking':
        from . import speaking_rubric

        criteria = copy.deepcopy(original.get('criteria') or {})
        override_criteria = override.get('criteria')
        if isinstance(override_criteria, dict) and override_criteria:
            try:
                normalized_keys = speaking_rubric.normalize_criteria(
                    override_criteria, speaking_rubric.IELTS_SPEAKING_CRITERIA, maximum=9, require_all=False
                )
            except ValueError:
                fail('Four IELTS speaking criteria must use half-band increments between 0 and 9')
            if not normalized_keys:
                fail('Four IELTS speaking criteria must use half-band increments between 0 and 9')
            for display_key, value in normalized_keys.items():
                internal = speaking_rubric.IELTS_DISPLAY_TO_KEY.get(display_key, display_key)
                criteria[internal] = value
        if not criteria or any(key not in criteria for key in speaking_rubric.IELTS_SPEAKING_KEYS):
            fail('Four IELTS speaking criteria are required')
        try:
            normalized_internal = speaking_rubric.normalize_criteria(
                criteria, speaking_rubric.IELTS_SPEAKING_KEYS, maximum=9, require_all=True
            )
        except ValueError:
            fail('Four IELTS speaking criteria must use half-band increments between 0 and 9')
        explicit_speaking_raw = override.get('rawScore')
        if explicit_speaking_raw is not None:
            if not half(explicit_speaking_raw, 9):
                fail('Speaking band must use half-band increments')
            return dict(original, rawScore=explicit_speaking_raw, criteria=normalized_internal, taskScoreOverride=True)
        updated_speaking = dict(original, rawScore=None, criteria=normalized_internal)
        updated_speaking.pop('taskScoreOverride', None)
        return updated_speaking
    return dict(original, rawScore=None, criteria=override.get('criteria') or {})


def teacher_result(input,base,parts):
    if len(parts)!=len(input['parts']) or len({p['id'] for p in parts})!=len(parts):fail('Provide each formal part once')
    result=copy.deepcopy(base);rated=[]
    for part in input['parts']:
        override=next((p for p in parts if p['id']==part['id']),None);original=next((p for p in base['parts'] if p['id']==part['id']),None)
        if override is None or original is None:fail('Unknown rubric part')
        rated.append(_teacher_part_score(part, override, original, input))
    result['parts']=rated
    if input['program']!='MULTILEVEL' and input['skill']=='speaking':result['pronunciationEvidence']='ACOUSTIC'
    try:
        complete = score(input,result)['score']
    except ProviderError:
        complete = None
    if complete is None:fail('A complete teacher score is required')
    from .assessment_quality import attach_grade
    return attach_grade(input,result)

def adjudicate(input,result,threshold=.85):
    if result['confidence']<threshold:return True
    value=score(input,result)['score']
    return input['program']=='MULTILEVEL' and value is not None and any(abs(value-boundary)<=1 for boundary in (38,51,65))

def schema(input):
    from .assessment_quality import TOPIC_RELEVANCE_VALUES, enabled
    string=dict(type='string',maxLength=8000);strings=dict(type='array',maxItems=30,items=string)
    def obj(properties):return dict(type='object',additionalProperties=False,properties=properties,required=list(properties))
    def rows(required):return dict(type='array',maxItems=30,items=obj({k:string for k in required}))
    maximum=6 if input['program']=='MULTILEVEL' else 9
    criteria={k:dict(type='null') if k=='pronunciation' and input['pronunciationEvidence']=='UNAVAILABLE' else dict(type='number',minimum=0,maximum=maximum,multipleOf=.5) for k in keys(input)}
    anchors=dict(evidenceQuotes=dict(type='array',maxItems=50,items=obj(dict(criterion=dict(type='string',enum=keys(input)),responseIndex=dict(type='integer',minimum=0),quote=dict(type='string',minLength=1,maxLength=500))))) if enabled(input) else {}
    relevance_fields = dict(
        topic_relevance=dict(type='string', enum=list(TOPIC_RELEVANCE_VALUES)),
        off_topic_reason=string,
    )
    part_schema=dict(id=dict(type='string',enum=[p['id'] for p in input['parts']]),rawScore=dict(type=['number','null'],minimum=0,maximum=maximum),
        criteria=obj(criteria),evidence=obj({k:string for k in keys(input)}),feedback=obj(dict(**{k:string for k in TEXT},**{k:strings for k in LISTS},forCovered=dict(type=['boolean','null']),againstCovered=dict(type=['boolean','null']))),**relevance_fields,**anchors)
    return obj(dict(parts=dict(type='array',minItems=len(input['parts']),maxItems=len(input['parts']),items=obj(part_schema)),
        **{k:strings for k in TOP},grammarCorrections=rows(['original','corrected','explanation']),vocabularyUpgrades=rows(['original','alternative','explanation']),
        improvedExamples=rows(['partId','text']),confidence=dict(type='number',minimum=0,maximum=1),pronunciationEvidence=dict(type='string',enum=[input['pronunciationEvidence']]),**relevance_fields))
