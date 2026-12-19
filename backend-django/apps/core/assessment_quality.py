"""Versioned evidence checks for AI Writing/Speaking assessment."""
import copy
import math
import re

PROMPT_VERSION = 'BESTWAY_ASSESSMENT_PROMPT_2026_V3'
EVIDENCE_POLICY = 'EVIDENCE_V2'

TOPIC_RELEVANCE_VALUES = (
    'on_topic',
    'partially_off_topic',
    'off_topic',
    'memorized_or_irrelevant',
)
TOPIC_RELEVANCE_SEVERITY = {
    'on_topic': 0,
    'partially_off_topic': 1,
    'off_topic': 2,
    'memorized_or_irrelevant': 3,
}
OFF_TOPIC_SEVERE = ('off_topic', 'memorized_or_irrelevant')


def enabled(input):
    return input.get('evaluationPolicy') == EVIDENCE_POLICY


def manual_result_skills(attempt):
    """Writing/Speaking sections of a Multilevel attempt that carry a result (these get the internal result
    certificate, and only once a teacher has confirmed them). The score is always the AI's or teacher's own."""
    return {skill:raw for skill,raw in (getattr(attempt,'raw_scores',None) or {}).items()
        if skill in ('writing','speaking') and isinstance(raw,dict)}


def normalized(value):
    return ' '.join(re.findall(r"[\w]+(?:['’][\w]+)?", value.casefold()))


def response_text(input, response):
    return response.get('transcript', '') if input['skill'] == 'speaking' else response.get('originalResponse', '')


def worst_topic_relevance(*values):
    chosen = 'on_topic'
    best_rank = 0
    for val in values:
        if val in TOPIC_RELEVANCE_SEVERITY and TOPIC_RELEVANCE_SEVERITY[val] > best_rank:
            chosen = val
            best_rank = TOPIC_RELEVANCE_SEVERITY[val]
    return chosen


def _is_gibberish_or_completely_unrelated(sources):
    """Detect pure gibberish, keyboard mash, or empty/trivially repetitive responses."""
    combined = ' '.join(normalized(s) for s in sources if isinstance(s, str)).strip()
    if not combined:
        return True
    tokens = combined.split()
    if len(tokens) < 5:
        return True
    # Repeated single word spamming (e.g. "test test test test test test")
    unique_ratio = len(set(tokens)) / len(tokens)
    if len(tokens) >= 8 and unique_ratio < 0.2:
        return True
    # Keyboard mash / vowel-less random consonant strings or repeated characters
    vowels = set('aeiouy')
    gibberish_tokens = 0
    for tok in tokens:
        if re.search(r'(.)\1{3,}', tok):
            gibberish_tokens += 1
        elif len(tok) >= 6 and not any(ch in vowels for ch in tok):
            gibberish_tokens += 1
    if gibberish_tokens / len(tokens) >= 0.5:
        return True
    return False


def _floor_half(value):
    return max(0.0, math.floor(float(value) * 2.0 + 1e-9) / 2.0)


def enforce_topic_relevance_part_caps(input, part_spec, rated):
    """Apply deterministic server-side score caps for off-topic / partially off-topic responses.

    Never relies solely on the LLM to lower scores:
    - IELTS Writing / Speaking:
      * off_topic / memorized_or_irrelevant: cap TA/TR (or criteria) & task band <= 3.5 (<= 2.0 if gibberish/empty),
        flag off_topic=True and needs_review=True.
      * partially_off_topic: cap TA/TR (Writing) or fluency/coherence (Speaking) <= 5.0.
    - Multilevel (CEFR) Writing / Speaking:
      * off_topic / memorized_or_irrelevant: cap rawScore and taskCoverage <= 25% of maxScore (rounded down to 0.5;
        e.g. max 5 -> <= 1.0, max 6 -> <= 1.5; <= 0.5 if gibberish), flag off_topic=True and needs_review=True.
      * partially_off_topic: cap rawScore and taskCoverage <= 50% of maxScore (rounded down to 0.5).
    """
    relevance = rated.get('topic_relevance') or 'on_topic'
    if relevance not in TOPIC_RELEVANCE_SEVERITY:
        relevance = 'on_topic'
    reason = str(rated.get('off_topic_reason') or '').strip()

    if relevance == 'on_topic':
        rated['topic_relevance'] = 'on_topic'
        rated['off_topic_reason'] = reason
        rated['off_topic'] = False
        rated['needs_review'] = False
        return rated

    sources = [response_text(input, r) for r in (part_spec.get('responses') or [])]
    gibberish = _is_gibberish_or_completely_unrelated(sources)
    criteria = rated.get('criteria') or {}
    part_max = float(part_spec.get('max') or (6 if input['program'] == 'MULTILEVEL' else 9))

    if input['program'] == 'MULTILEVEL':
        if relevance in OFF_TOPIC_SEVERE:
            cap = _floor_half(part_max * 0.25)
            if gibberish:
                cap = min(cap, 0.5)
            if rated.get('rawScore') is not None:
                rated['rawScore'] = min(float(rated['rawScore']), cap)
            for coverage_key in ('taskCoverage', 'content'):
                if criteria.get(coverage_key) is not None:
                    criteria[coverage_key] = min(float(criteria[coverage_key]), cap)
            # Keep diagnostic criteria bounded so memorized language cannot inflate task scores
            for k, v in list(criteria.items()):
                if v is not None and k == 'ideaDevelopment':
                    criteria[k] = min(float(v), cap)
            rated['off_topic'] = True
            rated['needs_review'] = True
        else:  # partially_off_topic
            cap = _floor_half(part_max * 0.50)
            if rated.get('rawScore') is not None:
                rated['rawScore'] = min(float(rated['rawScore']), cap)
            for coverage_key in ('taskCoverage', 'content'):
                if criteria.get(coverage_key) is not None:
                    criteria[coverage_key] = min(float(criteria[coverage_key]), cap)
            rated['off_topic'] = False
            rated['needs_review'] = False
    else:
        # IELTS Academic / General Training (Writing & Speaking)
        if relevance in OFF_TOPIC_SEVERE:
            cap = 2.0 if gibberish else 3.5
            for k, v in list(criteria.items()):
                if v is not None:
                    criteria[k] = min(float(v), cap)
            if None in criteria.values():
                rated['rawScore'] = None
            elif criteria:
                rated['rawScore'] = sum(criteria.values()) / len(criteria)
            rated['off_topic'] = True
            rated['needs_review'] = True
        else:  # partially_off_topic
            target_key = 'ta' if input['skill'] == 'writing' else 'fluency'
            if criteria.get(target_key) is not None:
                criteria[target_key] = min(float(criteria[target_key]), 5.0)
            if None in criteria.values():
                rated['rawScore'] = None
            elif criteria:
                rated['rawScore'] = sum(criteria.values()) / len(criteria)
            rated['off_topic'] = False
            rated['needs_review'] = False

    rated['topic_relevance'] = relevance
    rated['off_topic_reason'] = reason
    rated['criteria'] = criteria
    return rated


def evidence_input(snapshot, transcripts):
    value=copy.deepcopy(snapshot)
    if value['skill']=='speaking':
        for part in value['parts']:
            for response in part['responses']:
                saved=next((t for t in transcripts if t.status=='SUCCEEDED' and
                    t.question_id==response['questionId'] and t.audio_hash==response.get('audioHash')),None)
                if saved:
                    response['transcript']=saved.text or ''
                    if enabled(value):response.update(transcriptConfidence=saved.confidence,audioDurationMs=saved.duration_ms)
    return value


def check(input, part, rated):
    """Reject fabricated support; never silently replace an inflated grade."""
    from .assessment_results import ProviderError
    sources = [response_text(input, response) for response in part['responses']]
    has_any = any(bool(normalized(source)) for source in sources)
    if not has_any:
        if (rated.get('rawScore') or 0) > 0 or any((v or 0) > 0 for v in (rated.get('criteria') or {}).values()):
            raise ProviderError('ASSESSMENT_RESPONSE_EVIDENCE_MISSING')
        return

    anchors = rated.get('evidenceQuotes')
    if not isinstance(anchors, list) or len(anchors) > 50:
        raise ProviderError('RESULT_EVIDENCE_INVALID')
    supported = set()
    for anchor in anchors:
        if not isinstance(anchor, dict) or set(anchor) != {'criterion', 'responseIndex', 'quote'}:
            raise ProviderError('RESULT_EVIDENCE_INVALID')
        index = anchor['responseIndex']; quote = anchor['quote']; criterion = anchor['criterion']
        if type(index) is not int or not 0 <= index < len(sources) or not isinstance(criterion,str) or criterion not in rated['criteria'] or not isinstance(quote, str):
            raise ProviderError('RESULT_EVIDENCE_INVALID')
        excerpt = normalized(quote)
        source_normalized = normalized(sources[index])
        if not excerpt or len(quote) > 500 or not source_normalized or (' '+excerpt+' ') not in (' '+source_normalized+' '):
            raise ProviderError('RESULT_EVIDENCE_INVALID')
        supported.add(criterion)
    if any(value is not None and value > 0 and key not in supported for key, value in rated['criteria'].items()):
        raise ProviderError('RESULT_EVIDENCE_INVALID')
    if input['program'] == 'MULTILEVEL' and (rated.get('topic_relevance') or 'on_topic') == 'on_topic':
        values = [value for value in rated['criteria'].values() if value is not None]
        mean = sum(values)/len(values) if values else 0
        coverage = rated.get('criteria', {}).get('taskCoverage')
        if rated.get('rawScore') is not None and (rated['rawScore'] > mean+.5 or (coverage is not None and rated['rawScore'] > coverage+.5)):
            raise ProviderError('RESULT_SCORE_EVIDENCE_CONFLICT')
    high = rated['rawScore'] is not None and rated['rawScore'] >= part['max']-.5
    if high:
        # A sentence fragment cannot establish upper-band language range.
        answered_sources = [s for s in sources if normalized(s)]
        if any(len(normalized(source).split()) < 5 for source in answered_sources):
            raise ProviderError('RESULT_INSUFFICIENT_RESPONSE_EVIDENCE')
        if input['skill'] == 'writing':
            for response, source in zip(part['responses'], sources):
                minimum = response.get('wordMin')
                if minimum and len(normalized(source).split()) < minimum:
                    raise ProviderError('RESULT_INSUFFICIENT_RESPONSE_EVIDENCE')


def attach_grade(input, result):
    if enabled(input):
        result=copy.deepcopy(result)
        if any(part.get('imageKeys') for part in input['parts']):result['confidence']=min(result['confidence'],.79)
        if input['skill']=='speaking':
            confidences=[response.get('transcriptConfidence') for part in input['parts'] for response in part['responses']]
            from math import isfinite
            if any(type(value) not in (int,float) or not isfinite(value) or not 0<=value<=1 for value in confidences):result['confidence']=min(result['confidence'],.79)
            else:result['confidence']=min(result['confidence'],*confidences)
    if result.get('off_topic') or result.get('needs_review'):
        result = copy.deepcopy(result)
        result['confidence'] = min(float(result.get('confidence', 0.65)), 0.65)
    return result
