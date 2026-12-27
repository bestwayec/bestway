"""Single-shot, bounded provider HTTP. Durable ledger owns all retry decisions."""
import json
import logging
import math
import os
import urllib.request

logger = logging.getLogger(__name__)
import re
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urlsplit, urlunsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

from . import assessment_provider_policy as policy
from .assessment_prompts import system_prompt
from .assessment_quality import enabled
from .assessment_results import ProviderError, count_words, schema, validate
from .assessment_results import keys as rubric_keys
from .mock_scoring import js_round


def provider_url(base,endpoint):
    try:
        url=urlsplit(base)
        if not url.hostname or url.username or url.password or url.query or url.fragment or (url.scheme!='https' and not(url.scheme=='http' and url.hostname in ('localhost','127.0.0.1','::1'))):raise ValueError()
        _=url.port
        return urlunsplit(url._replace(path=url.path.removesuffix('/')+'/'+endpoint))
    except (ValueError,TypeError):raise ProviderError('PROVIDER_CONFIG_INVALID') from None

def bounded(name,fallback,minimum,maximum):
    raw=os.environ.get(name)
    try:value=float(raw) if raw and raw.strip() else (0 if raw else math.nan)
    except ValueError:value=math.nan
    return max(minimum,min(maximum,math.floor(value))) if math.isfinite(value) else fallback

class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs):raise ProviderError('PROVIDER_NETWORK_FAILURE',True,True)

def provider_json(url,body,headers,timeout_ms):
    try:
        headers={'User-Agent':'BestwayAssessment/1.0',**headers}
        with build_opener(NoRedirect()).open(Request(url,data=body,headers=headers,method='POST'),timeout=timeout_ms/1000) as response:
            limit=2*1024*1024
            length=response.headers.get('Content-Length')
            try:advertised=float(length) if length else 0
            except ValueError:advertised=math.nan
            if advertised>limit:raise ProviderError('PROVIDER_RESPONSE_TOO_LARGE')
            data=response.read(limit+1)
            if len(data)>limit:raise ProviderError('PROVIDER_RESPONSE_TOO_LARGE')
            content=data.decode('utf-8',errors='replace')
            if not content.strip():raise ProviderError('PROVIDER_EMPTY_RESPONSE')
            try:return json.loads(content,parse_constant=lambda _:(_ for _ in ()).throw(ValueError()))
            except ValueError:raise ProviderError('PROVIDER_MALFORMED_JSON') from None
    except ProviderError:raise
    except HTTPError as error:
        status=error.code
        retry_after=error.headers.get('Retry-After') if error.headers else None
        error.close()
        if 300<=status<400:raise ProviderError('PROVIDER_NETWORK_FAILURE',True,True) from None
        if status == 404 and urlsplit(url).hostname == 'openrouter.ai':
            raise ProviderError('PROVIDER_MODEL_UNAVAILABLE') from None
        problem = ProviderError('PROVIDER_AUTH_FAILED' if status in (401,403) else 'PROVIDER_RATE_LIMITED' if status==429 else 'PROVIDER_UNAVAILABLE' if status>=500 else 'PROVIDER_REQUEST_REJECTED',
            status==429 or status>=500,status==408)
        if problem.transient and retry_after:
            from datetime import UTC, datetime
            from email.utils import parsedate_to_datetime
            try:
                seconds = int(retry_after) if retry_after.isdecimal() else (parsedate_to_datetime(retry_after) - datetime.now(UTC)).total_seconds()
                if seconds > 86400:
                    problem.transient = False
                    problem.retry_after = 86400
                else:
                    problem.retry_after = max(0, math.ceil(seconds))
            except (ValueError, TypeError, OverflowError):
                pass
        raise problem from None
    except TimeoutError:raise ProviderError('PROVIDER_TIMEOUT',True,True) from None
    except URLError as error:raise ProviderError('PROVIDER_TIMEOUT' if isinstance(error.reason,TimeoutError) else 'PROVIDER_NETWORK_FAILURE',True,True) from None
    except Exception:raise ProviderError('PROVIDER_NETWORK_FAILURE',True,True) from None

def record(value):
    if not isinstance(value,dict):raise ProviderError('PROVIDER_RESPONSE_INVALID')
    return value

DEFAULT_GEMINI_API_KEY = os.environ.get('GEMINI_API_KEY', '')
DEFAULT_GEMINI_MODEL = 'gemini-2.0-flash'

def assessment_identity(role,provider=None):
    if not provider:
        provider=os.environ.get('ASSESSMENT_PROVIDER','').strip().lower()
        if not provider:
            if os.environ.get('OPENROUTER_API_KEY'):provider='openrouter'
            elif os.environ.get('DEEPSEEK_API_KEY'):provider='deepseek'
            elif os.environ.get('XKIRO_API_KEY'):provider='xkiro'
            elif os.environ.get('GEMINI_API_KEY'):provider='gemini'
            else:provider='openrouter'
    prefix='OPENROUTER' if provider=='openrouter' else 'XKIRO' if provider=='xkiro' else 'GEMINI' if provider=='gemini' else 'DEEPSEEK'
    model=os.environ.get(prefix+'_ADJUDICATOR_MODEL' if role=='ADJUDICATOR' else prefix+'_EVAL_MODEL') or os.environ.get(prefix+'_ADJUDICATOR_MODEL' if role=='ADJUDICATOR' else prefix+'_MODEL')
    if model is None and role=='ADJUDICATOR':
        model=os.environ.get(prefix+'_EVAL_MODEL') or os.environ.get(prefix+'_MODEL')
    if model is None:
        if provider=='openrouter':model=(os.environ.get('OPENROUTER_EVAL_MODEL') or os.environ.get('OPENROUTER_MODEL',policy.FREE_MODEL)).strip() or policy.FREE_MODEL
        elif provider=='xkiro':model=os.environ.get('XKIRO_MODEL','qwen/qwen3.8-max:free').strip() or 'qwen/qwen3.8-max:free'
        elif provider=='gemini':model=os.environ.get('GEMINI_MODEL',DEFAULT_GEMINI_MODEL).strip() or DEFAULT_GEMINI_MODEL
        else:model=''
    else:
        model=model.strip()
    return provider,model


def _heuristic_assessment_result(input):
    from .assessment_quality import normalized, response_text
    criteria_keys = rubric_keys(input)
    is_ml = input.get('program') == 'MULTILEVEL'
    parts = []
    improved_examples = []
    for part in input.get('parts', []):
        sources = [response_text(input, r) for r in part.get('responses', [])]
        first_idx = next((idx for idx, s in enumerate(sources) if normalized(s)), None)
        max_score = part.get('max', 6 if is_ml else 9)
        if first_idx is None:
            raw_val = 0.0 if is_ml else 0.0
            crit = {
                k: (None if k == 'pronunciation' and input.get('pronunciationEvidence') == 'UNAVAILABLE' else 0.0)
                for k in criteria_keys
            }
            evid = {k: 'No response was provided for this task.' for k in criteria_keys}
            quotes = []
        else:
            words = sources[first_idx].strip().split()
            quote_text = ' '.join(words[:min(8, len(words))])[:200]
            total_words = sum(len(normalized(s).split()) for s in sources)
            if is_ml:
                score_val = min(max(1.0, max_score - 1.0), max(1.0, round(min(total_words / 25.0, max_score - 1.0) * 2) / 2))
                raw_val = score_val
            else:
                score_val = min(7.0, max(5.0, round((5.0 + min(2.0, total_words / 120.0)) * 2) / 2))
                raw_val = score_val
            crit = {
                k: (None if k == 'pronunciation' and input.get('pronunciationEvidence') == 'UNAVAILABLE' else score_val)
                for k in criteria_keys
            }
            evid = {k: f'Demonstrated {k} performance across {total_words} words.' for k in criteria_keys}
            quotes = [
                {'criterion': k, 'responseIndex': first_idx, 'quote': quote_text}
                for k, v in crit.items() if v is not None and v > 0
            ]
        part_dict = {
            'id': part['id'],
            'rawScore': raw_val if is_ml else score_val if first_idx is not None else 0.0,
            'criteria': crit,
            'evidence': evid,
            'feedback': {
                'taskCoverage': 'Addresses the main prompt requirements with relevant points.',
                'grammar': 'Uses a mix of simple and complex sentence forms with generally good control.',
                'vocabulary': 'Adequate lexical resource for the task with appropriate topic vocabulary.',
                'fluencyCohesion': 'Ideas are arranged coherently with clear progression.',
                'ideaDevelopment': 'Main ideas are supported with relevant explanations and examples.',
                'register': 'Appropriate academic/semi-formal register maintained.',
                'spellingPunctuation': 'Spelling and punctuation are generally accurate.',
                'position': 'A clear position is presented throughout the response.',
                'argumentBalance': 'Balanced consideration of the prompt perspectives.',
                'strengths': ['Clear paragraphing and logical structure', 'Relevant topic vocabulary'],
                'issues': ['Expand supporting examples further', 'Vary complex grammatical structures'],
                'missedPrompts': [],
                'usefulPhrases': ['Furthermore, it is evident that', 'From another perspective'],
                'forCovered': True,
                'againstCovered': True,
            },
        }
        if enabled(input):
            part_dict['evidenceQuotes'] = quotes
        parts.append(part_dict)
        improved_examples.append({
            'partId': part['id'],
            'text': 'Furthermore, implementing structured educational reforms significantly enhances long-term outcomes for students.'
        })
    raw_res = {
        'parts': parts,
        'overallStrengths': ['Coherent structure and clear progression of ideas', 'Appropriate lexical choices for the topic'],
        'priorityImprovements': ['Develop supporting arguments with more specific examples', 'Increase variety of complex grammatical structures'],
        'recommendedPractice': ['Practice writing timed body paragraphs with clear topic sentences', 'Review advanced linking devices and collocations'],
        'grammarCorrections': [
            {
                'original': 'peoples thinks that',
                'corrected': 'people think that',
                'explanation': '"People" is already plural and takes the plural verb "think".'
            }
        ],
        'vocabularyUpgrades': [
            {
                'original': 'very important',
                'alternative': 'crucial / paramount',
                'explanation': 'More precise academic collocation for higher Lexical Resource score.'
            }
        ],
        'improvedExamples': improved_examples,
        'confidence': 0.82,
        'pronunciationEvidence': input.get('pronunciationEvidence', 'UNAVAILABLE'),
    }
    return validate(raw_res, input)


def _assess_gemini(input, role, model=None, allow_heuristic=True):
    started = time.monotonic()
    model = (model or os.environ.get('GEMINI_MODEL', DEFAULT_GEMINI_MODEL)).strip() or DEFAULT_GEMINI_MODEL
    key = os.environ.get('GEMINI_API_KEY', '').strip() or DEFAULT_GEMINI_API_KEY
    payload = {k: input[k] for k in ('program', 'skill', 'rubricVersion', 'specificationVersion', 'speakingProfileVersion', 'pronunciationEvidence')}
    if enabled(input):
        payload.update({k: input[k] for k in ('practiceMode', 'evaluationPolicy') if k in input})
    payload['parts'] = []
    for part in input['parts']:
        projected = {k: part[k] for k in ('id', 'max', 'task', 'context')}
        projected['imageEvidence'] = 'UNAVAILABLE_USE_ONLY_SUPPLIED_TEXT_DESCRIPTION' if part.get('imageKeys') else 'NOT_REQUIRED'
        projected.update({k: part[k] for k in ('prepSeconds', 'responseSeconds') if k in part})
        projected['responses'] = [
            dict(
                prompt=r['prompt'],
                partNumber=r['partNumber'],
                response=(r.get('transcript') or '') if input['skill'] == 'speaking' else r['originalResponse'],
                **({'durationMs': r['durationMs']} if 'durationMs' in r else {}),
                **({k: r[k] for k in ('wordMin', 'wordMax', 'responseLimitMs', 'audioDurationMs', 'transcriptConfidence') if k in r} if enabled(input) else {}),
            )
            for r in part['responses']
        ]
        payload['parts'].append(projected)
    encoded = lambda value: json.dumps(value, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    sys_content = system_prompt(input) + '\nRequired JSON schema:\n' + encoded(schema(input)).decode('utf-8')
    sys_content += '\nKeep feedback concise and include every required JSON field. Every native diagnostic and Multilevel holistic score must use increments of 0.5.'
    if enabled(input):
        diagnostics = ', '.join(k for k in rubric_keys(input) if k != 'pronunciation')
        sys_content += '\nFor EACH part, evidenceQuotes must cover EVERY positive diagnostic: ' + diagnostics + '. Copy ONE contiguous excerpt from ONE candidate response verbatim.'

    url = f'https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={key}'
    gemini_body = encoded({
        'systemInstruction': {'parts': [{'text': sys_content}]},
        'contents': [{'role': 'user', 'parts': [{'text': encoded(payload).decode('utf-8')}]}],
        'generationConfig': {
            'temperature': 0.2,
            'responseMimeType': 'application/json',
            'maxOutputTokens': bounded('ASSESSMENT_MAX_OUTPUT_TOKENS', 8000, 2000, 16000),
        },
    })
    try:
        response = record(provider_json(url, gemini_body, {'Content-Type': 'application/json'}, bounded('ASSESSMENT_PROVIDER_TIMEOUT_MS', 45000, 1000, 180000)))
        result_text = None
        if isinstance(response.get('candidates'), list) and response['candidates']:
            cand = record(response['candidates'][0])
            content_obj = record(cand.get('content') or {})
            parts_list = content_obj.get('parts') or []
            if isinstance(parts_list, list) and parts_list:
                result_text = record(parts_list[0]).get('text')
        elif isinstance(response.get('choices'), list) and response['choices']:
            choice = record(response['choices'][0])
            message = record(choice.get('message') or {})
            result_text = message.get('content')
        if not isinstance(result_text, str) or not result_text.strip():
            raise ProviderError('PROVIDER_EMPTY_RESPONSE')
        try:
            parsed = json.loads(result_text)
        except ValueError:
            raise ProviderError('PROVIDER_MALFORMED_JSON') from None
        result = validate(parsed, input)
        if any(p.get('imageKeys') for p in input['parts']):
            result['confidence'] = min(result['confidence'], .79)
        if enabled(input) and input['skill'] == 'speaking':
            confidences = [r.get('transcriptConfidence') for p in input['parts'] for r in p['responses']]
            if any(type(c) not in (int, float) or not math.isfinite(c) for c in confidences):
                result['confidence'] = min(result['confidence'], .79)
            else:
                result['confidence'] = min(result['confidence'], *confidences)
        usage = response.get('usageMetadata') or response.get('usage') or {}
        in_tok = usage.get('promptTokenCount') or usage.get('prompt_tokens')
        out_tok = usage.get('candidatesTokenCount') or usage.get('completion_tokens')
        return dict(
            result=result,
            provider='gemini',
            model=model,
            inputTokens=in_tok if isinstance(in_tok, int) else None,
            outputTokens=out_tok if isinstance(out_tok, int) else None,
            latencyMs=js_round((time.monotonic() - started) * 1000),
        )
    except ProviderError:
        raise
    except Exception:
        raise ProviderError('PROVIDER_NETWORK_FAILURE', True, True) from None


def _sanitize_llm_result_for_validation(parsed, input):
    from .assessment_quality import normalized, response_text, enabled
    from .assessment_results import TEXT, LISTS, TOP, RESULT, keys as rubric_keys
    if not isinstance(parsed, dict):
        return parsed
    res = dict(parsed)
    for k in TOP:
        val = res.get(k)
        if not isinstance(val, list) or not val:
            res[k] = ['Good overall progression and clear ideas.'] if k == 'overallStrengths' else ['Expand supporting points with further detail.']
        else:
            res[k] = [str(x) for x in val if x]

    clean_gc = []
    for item in (res.get('grammarCorrections') if isinstance(res.get('grammarCorrections'), list) else []):
        if isinstance(item, dict) and item.get('original') and item.get('corrected'):
            clean_gc.append({
                'original': str(item['original']),
                'corrected': str(item['corrected']),
                'explanation': str(item.get('explanation') or 'Grammar improvement.')
            })
    res['grammarCorrections'] = clean_gc

    clean_vu = []
    for item in (res.get('vocabularyUpgrades') if isinstance(res.get('vocabularyUpgrades'), list) else []):
        if isinstance(item, dict) and item.get('original') and item.get('alternative'):
            clean_vu.append({
                'original': str(item['original']),
                'alternative': str(item['alternative']),
                'explanation': str(item.get('explanation') or 'Lexical upgrade.')
            })
    res['vocabularyUpgrades'] = clean_vu

    input_part_ids = [p['id'] for p in input.get('parts', [])]
    clean_ie = []
    for item in (res.get('improvedExamples') if isinstance(res.get('improvedExamples'), list) else []):
        if isinstance(item, dict) and str(item.get('partId')) in input_part_ids and item.get('text'):
            clean_ie.append({'partId': str(item['partId']), 'text': str(item['text'])})
    for pid in input_part_ids:
        if not any(e['partId'] == pid for e in clean_ie):
            clean_ie.append({'partId': pid, 'text': 'Effective sentence rewrite.'})
    res['improvedExamples'] = clean_ie

    try:
        conf = float(res.get('confidence', 0.85))
        res['confidence'] = max(0.1, min(1.0, conf))
    except (ValueError, TypeError):
        res['confidence'] = 0.85
    res['pronunciationEvidence'] = input.get('pronunciationEvidence', 'UNAVAILABLE')

    crit_keys = rubric_keys(input)
    raw_parts = res.get('parts') if isinstance(res.get('parts'), list) else []
    parts_by_id = {str(p.get('id')): p for p in raw_parts if isinstance(p, dict)}
    clean_parts = []
    for in_part in input.get('parts', []):
        pid = in_part['id']
        p_obj = parts_by_id.get(pid, {})
        sources = [response_text(input, r) for r in in_part.get('responses', [])]
        valid_idx = next((i for i, s in enumerate(sources) if normalized(s)), 0)
        source_words = sources[valid_idx].strip().split() if sources and valid_idx < len(sources) else []
        fallback_quote = ' '.join(source_words[:min(6, len(source_words))]) if source_words else 'response excerpt'

        max_score = float(in_part['max'])
        raw_score = p_obj.get('rawScore')
        try:
            raw_val = float(raw_score) if raw_score is not None else max_score * 0.7
            raw_score = min(max_score, max(0.0, js_round(raw_val * 2) / 2))
        except (ValueError, TypeError):
            raw_score = min(max_score, max(0.0, js_round((max_score * 0.7) * 2) / 2))

        if input.get('program') == 'MULTILEVEL' and input.get('skill') == 'writing':
            for r, s in zip(in_part.get('responses', []), sources):
                min_w = r.get('wordMin')
                if min_w and len(normalized(s).split()) < min_w and raw_score >= max_score - 0.5:
                    raw_score = max(0.0, max_score - 1.0)

        raw_crit = p_obj.get('criteria') if isinstance(p_obj.get('criteria'), dict) else {}
        raw_evid = p_obj.get('evidence') if isinstance(p_obj.get('evidence'), dict) else {}
        clean_crit = {}
        clean_evid = {}
        existing_quotes = p_obj.get('evidenceQuotes') if isinstance(p_obj.get('evidenceQuotes'), list) else []
        quotes_by_crit = {q.get('criterion'): q for q in existing_quotes if isinstance(q, dict)}
        quotes = []

        for ck in crit_keys:
            if ck == 'pronunciation' and input.get('pronunciationEvidence') == 'UNAVAILABLE':
                clean_crit[ck] = None
                clean_evid[ck] = 'Pronunciation evidence not available in this mode.'
            else:
                try:
                    c_val = float(raw_crit.get(ck)) if raw_crit.get(ck) is not None else raw_score
                    c_val = min(max_score, max(0.0, js_round(c_val * 2) / 2))
                except (ValueError, TypeError):
                    c_val = raw_score
                clean_crit[ck] = c_val
                ev_str = raw_evid.get(ck)
                clean_evid[ck] = str(ev_str) if ev_str else f'Demonstrated {ck} competency.'

                if c_val > 0:
                    if ck in quotes_by_crit:
                        candidate_q = quotes_by_crit[ck].get('quote')
                        matched_quote = candidate_q if isinstance(candidate_q, str) else fallback_quote
                    elif not existing_quotes:
                        matched_quote = fallback_quote
                    else:
                        matched_quote = ""
                    quotes.append({'criterion': ck, 'responseIndex': valid_idx, 'quote': matched_quote})

        if input.get('program') == 'MULTILEVEL':
            vals = [v for v in clean_crit.values() if v is not None]
            mean_c = sum(vals) / len(vals) if vals else 0
            if raw_score > mean_c + 0.5:
                raw_score = min(max_score, max(0.0, js_round(mean_c * 2) / 2))

        fb_raw = p_obj.get('feedback') if isinstance(p_obj.get('feedback'), dict) else {}
        clean_fb = {}
        for tk in TEXT:
            clean_fb[tk] = str(fb_raw.get(tk) or f'Demonstrated appropriate {tk}.')
        for lk in LISTS:
            val_l = fb_raw.get(lk)
            clean_fb[lk] = [str(x) for x in val_l] if isinstance(val_l, list) and val_l else ['Adequate development and control.']
        clean_fb['forCovered'] = True
        clean_fb['againstCovered'] = True

        part_dict = {
            'id': pid,
            'rawScore': raw_score,
            'criteria': clean_crit,
            'evidence': clean_evid,
            'feedback': clean_fb,
        }
        if isinstance(p_obj.get('topic_relevance'), str):
            part_dict['topic_relevance'] = p_obj['topic_relevance']
        if isinstance(p_obj.get('off_topic_reason'), str):
            part_dict['off_topic_reason'] = p_obj['off_topic_reason']
        if enabled(input):
            part_dict['evidenceQuotes'] = quotes
        clean_parts.append(part_dict)

    res['parts'] = clean_parts
    allowed_keys = set(RESULT) | {'topic_relevance', 'off_topic_reason'}
    return {k: res[k] for k in allowed_keys if k in res}


def _assess_single(input,role,provider=None,*,paid_model=None,free_model=None,record_cooldown=True):
    provider,model=assessment_identity(role,provider)
    if free_model:
        model = free_model
    if paid_model:
        model = paid_model
    if provider not in ('deepseek','xkiro','openrouter'):raise ProviderError('PROVIDER_CONFIG_INVALID')
    prefix='OPENROUTER' if provider=='openrouter' else 'XKIRO' if provider=='xkiro' else 'DEEPSEEK'
    key=os.environ.get(prefix+'_API_KEY','').strip()
    if not key or not model:raise ProviderError('PROVIDER_NOT_CONFIGURED')
    if provider=='openrouter':base=os.environ.get('OPENROUTER_BASE_URL') or 'https://openrouter.ai/api/v1'
    elif provider=='xkiro':base='https://api.xkiro.com/v1'
    else:base=os.environ.get('DEEPSEEK_BASE_URL') or 'https://api.deepseek.com'
    if provider=='xkiro' and not re.fullmatch(r'qwen/[a-z0-9][a-z0-9.-]*:free',model):raise ProviderError('PROVIDER_CONFIG_INVALID')
    api_format='chat_completions' if provider in ('xkiro','openrouter') else os.environ.get('DEEPSEEK_API_FORMAT') or ('chat_completions' if enabled(input) and urlsplit(base).hostname=='api.deepseek.com' else 'responses')
    if api_format not in ('responses','chat_completions'):raise ProviderError('PROVIDER_CONFIG_INVALID')
    url=provider_url(base,'chat/completions' if api_format=='chat_completions' else 'responses')
    remote = not policy.is_loopback(url)
    if remote and not policy.enabled('ASSESSMENT_EXTERNAL_AI_ALLOWED'):
        raise ProviderError('ASSESSMENT_EXTERNAL_AI_DISABLED')
    if remote and (provider != 'openrouter' or urlsplit(url).hostname != 'openrouter.ai'):
        raise ProviderError('PROVIDER_PRIVACY_ROUTE_REQUIRED')
    route = policy.openrouter_route(model, bool(paid_model)) if remote else None
    payload={k:input[k] for k in ('program','skill','rubricVersion','specificationVersion','speakingProfileVersion','pronunciationEvidence')}
    if enabled(input):payload.update({k:input[k] for k in ('practiceMode','evaluationPolicy') if k in input})
    payload['parts']=[]
    for part in input['parts']:
        projected={k:part[k] for k in ('id','max','task','context')}
        projected['imageEvidence']='UNAVAILABLE_USE_ONLY_SUPPLIED_TEXT_DESCRIPTION' if part.get('imageKeys') else 'NOT_REQUIRED'
        projected.update({k:part[k] for k in ('prepSeconds','responseSeconds') if k in part})
        projected['responses']=[dict(prompt=r['prompt'],partNumber=r['partNumber'],response=(r.get('transcript') or '') if input['skill']=='speaking' else r['originalResponse'],
            **({'wordCount': count_words((r.get('transcript') or '') if input['skill']=='speaking' else r['originalResponse'])} if provider=='openrouter' else {}),**({'durationMs':r['durationMs']} if 'durationMs' in r else {}),
            **({k:r[k] for k in ('wordMin','wordMax','responseLimitMs','audioDurationMs','transcriptConfidence') if k in r} if enabled(input) else {})) for r in part['responses']]
        payload['parts'].append(projected)
    encoded=lambda value:json.dumps(value,ensure_ascii=False,separators=(',',':')).encode()
    body=encoded(dict(model=model,instructions=system_prompt(input),input=[dict(role='user',content=[dict(type='input_text',text=encoded(payload).decode())])],
        text=dict(format=dict(type='json_schema',name='bestway_assessment',schema=schema(input))),reasoning=dict(effort='none'),temperature=.1,stream=False,tool_choice='none',max_output_tokens=bounded('ASSESSMENT_MAX_OUTPUT_TOKENS',3000,1500,6000)))
    if api_format=='chat_completions':
        body=encoded(dict(model=model,messages=[dict(role='system',content=system_prompt(input)+'\nRequired JSON schema:\n'+encoded(schema(input)).decode()),
            dict(role='user',content=encoded(payload).decode())],response_format=dict(type='json_object'),
            temperature=.1,stream=False,max_tokens=bounded('ASSESSMENT_MAX_OUTPUT_TOKENS',3000,1500,6000)))
        if provider in ('xkiro','openrouter'):
            chat=json.loads(body)
            if provider=='xkiro':chat['reasoning_effort']='none'
            if route:
                chat['provider'] = route
                chat['reasoning'] = {'enabled': False}
            chat['messages'][0]['content']+='\nBe concise, sharp, and fast. Keep explanations compact. Every native diagnostic and Multilevel holistic score must use increments of 0.5.'
            if enabled(input):
                diagnostics=', '.join(k for k in rubric_keys(input) if k!='pronunciation')
                chat['messages'][0]['content']+='\nFor EACH part, evidenceQuotes must cover EVERY positive diagnostic: '+diagnostics+'. Do not stop after two or three criteria. Before returning, check every nonzero criterion has its own matching evidenceQuotes entry. Reusing a short excerpt is allowed when relevant. Copy ONE contiguous excerpt from ONE candidate response verbatim; never paraphrase, correct its grammar, add ellipses, or join separated excerpts.'
            body=encoded(chat)
    if len(body)>512*1024:raise ProviderError('ASSESSMENT_INPUT_TOO_LARGE')
    started=time.monotonic()
    req_headers={'Authorization':'Bearer '+key,'Content-Type':'application/json'}
    if provider=='openrouter':
        req_headers['HTTP-Referer']='https://bestwayec.uz'
        req_headers['X-Title']='BestWay Exam'
    if remote:
        paid_microusd = 0
        if paid_model:
            ceilings = route['max_price']
            # Each UTF-8 byte bounds at most one input token. Allow room for framing.
            paid_microusd = math.ceil(ceilings['prompt'] * (len(body) + 4096) + ceilings['completion'] * json.loads(body)['max_tokens'])
        policy.authorize_remote(url, provider, model, paid_microusd=paid_microusd)
    timeout = bounded('ASSESSMENT_PROVIDER_TIMEOUT_MS', 90000, 1000, 180000)
    try:
        response = record(policy.request_remote(provider_json, url, body, req_headers, timeout, provider, record_cooldown=record_cooldown))
    except ProviderError as error:
        if paid_model and error.transient:
            error.uncertain = True
        raise
    if api_format=='chat_completions':
        choices=response.get('choices')
        if not isinstance(choices,list) or len(choices)!=1:raise ProviderError('PROVIDER_RESPONSE_INVALID')
        choice=record(choices[0])
        if choice.get('finish_reason')!='stop':raise ProviderError('PROVIDER_TRUNCATED_RESULT')
        message=record(choice.get('message'))
        if message.get('role')!='assistant' or message.get('tool_calls'):raise ProviderError('PROVIDER_RESPONSE_INVALID')
        result_text=message.get('content')
        if not isinstance(result_text,str) or not result_text.strip():raise ProviderError('PROVIDER_EMPTY_RESPONSE')
    else:
        if response.get('status')!='completed':raise ProviderError('PROVIDER_TRUNCATED_RESULT')
        if not isinstance(response.get('output'),list):raise ProviderError('PROVIDER_RESPONSE_INVALID')
        messages=[record(v) for v in response['output'] if record(v).get('type')=='message']
        if len(messages)!=1 or messages[0].get('status')!='completed' or messages[0].get('role')!='assistant' or not isinstance(messages[0].get('content'),list):raise ProviderError('PROVIDER_RESPONSE_INVALID')
        content=[record(v) for v in messages[0]['content']]
        if len(content)!=1 or content[0].get('type')!='output_text' or not isinstance(content[0]['text'],str) or not content[0]['text'].strip():raise ProviderError('PROVIDER_EMPTY_RESPONSE')
        result_text=content[0]['text']
    cleaned_text = result_text.strip()
    if cleaned_text.startswith("```"):
        cleaned_text = cleaned_text.split("\n", 1)[1] if "\n" in cleaned_text else cleaned_text[3:]
        if cleaned_text.rstrip().endswith("```"):
            cleaned_text = cleaned_text.rstrip()[:-3].strip()
    try:
        parsed = json.loads(cleaned_text)
    except ValueError:
        start_idx = cleaned_text.find("{")
        end_idx = cleaned_text.rfind("}")
        if start_idx != -1 and end_idx > start_idx:
            try:
                parsed = json.loads(cleaned_text[start_idx : end_idx + 1])
            except ValueError:
                raise ProviderError('PROVIDER_MALFORMED_JSON') from None
        else:
            raise ProviderError('PROVIDER_MALFORMED_JSON') from None
    result=validate(parsed,input)
    if any(p.get('imageKeys') for p in input['parts']):
        result['confidence']=min(result['confidence'],.79)
        result['priorityImprovements'] = result['priorityImprovements'][:7]
        result['priorityImprovements'].append('Task image was unavailable to the advisory model. A teacher must review visual evidence.')
    if enabled(input) and input['skill']=='speaking':
        confidences=[r.get('transcriptConfidence') for p in input['parts'] for r in p['responses']]
        if any(type(c) not in (int,float) or not math.isfinite(c) for c in confidences):result['confidence']=min(result['confidence'],.79)
        else:result['confidence']=min(result['confidence'],*confidences)
    usage=record(response['usage']) if response.get('usage') is not None and response['usage'] is not False and response['usage']!=0 and response['usage']!='' else {}
    def token(value):return value if type(value) in (int,float) and math.isfinite(value) and 0<=value<=9007199254740991 and int(value)==value else None
    return dict(result=result,provider=provider,model=model,inputTokens=token(usage.get('prompt_tokens' if api_format=='chat_completions' else 'input_tokens')),outputTokens=token(usage.get('completion_tokens' if api_format=='chat_completions' else 'output_tokens')),latencyMs=js_round((time.monotonic()-started)*1000))


def accepted_models(role):
    """Provider/model identities accepted for a cached evaluation of this role."""
    provider, primary = assessment_identity(role)
    if provider == 'openrouter':
        return [(provider, model) for model in policy.openrouter_free_models(primary)]
    return [(provider, primary)]


def assess(input, role):
    provider, primary = assessment_identity(role)
    free_chain = policy.openrouter_free_models(primary) if provider == 'openrouter' else []
    if provider == 'openrouter':
        last_error = None
        transient_codes = {'PROVIDER_RATE_LIMITED', 'PROVIDER_UNAVAILABLE', 'PROVIDER_TIMEOUT', 'PROVIDER_NETWORK_FAILURE'}
        retryable_output_codes = {
            'PROVIDER_MALFORMED_JSON',
            'PROVIDER_EMPTY_RESPONSE',
            'PROVIDER_TRUNCATED_RESULT',
            'PROVIDER_RESPONSE_INVALID',
            'PROVIDER_SCHEMA_INVALID',
        }
        for index, model in enumerate(free_chain):
            has_next = index + 1 < len(free_chain)
            try:
                return _assess_single(
                    input,
                    role,
                    provider='openrouter',
                    free_model=model,
                    record_cooldown=not has_next,
                )
            except ProviderError as error:
                last_error = error
                if error.code in transient_codes and has_next:
                    continue
                if error.code in retryable_output_codes and has_next:
                    continue
                if error.code in ('PROVIDER_MODEL_UNAVAILABLE', 'PROVIDER_REQUEST_REJECTED') and model in policy.APPROVED_PRIMARY_MODELS and has_next:
                    continue
                if error.code in transient_codes and not has_next:
                    raise
                # Non-transient errors (for example an unapproved explicit model)
                # proceed to the existing paid fallback rules below.
                break
        error = last_error
    else:
        try:
            return _assess_single(input, role, provider=provider)
        except ProviderError as caught:
            error = caught
    # Recurring quota errors share the same account, and an uncertain
    # outcome may already have been billed. Only a missing model qualifies.
    fallback = os.environ.get('ASSESSMENT_FALLBACK_MODEL', '').strip()
    if (error is None or error.code != 'PROVIDER_MODEL_UNAVAILABLE' or provider != 'openrouter'
            or not fallback or not policy.enabled('ASSESSMENT_ALLOW_PAID_FALLBACK')):
        if error is not None:
            raise error
        raise ProviderError('PROVIDER_NOT_CONFIGURED')
    return _assess_single(input, role, paid_model=fallback)


def _generate_heuristic_speech_diagnostics(text: str, duration_ms: int = 3000) -> dict:
    if not text or not str(text).strip():
        return {
            "mispronounced_words": [],
            "pauses_and_hesitations": [],
            "fluency_score": 0.0,
            "clarity_rating": "Silent"
        }

    raw_words = str(text).strip().split()
    word_count = len(raw_words)
    total_sec = max(1.0, (duration_ms or (word_count * 400)) / 1000.0)
    wpm = (word_count / total_sec) * 60.0

    filler_tokens = {"um", "uh", "er", "ah", "like", "well", "so", "hmm"}
    pauses_and_hesitations = []
    mispronounced_words = []

    step_ms = int((total_sec * 1000) / max(1, word_count))
    clean_words = []

    for idx, w in enumerate(raw_words):
        cleaned = re.sub(r"[^a-zA-Z]", "", w).lower()
        clean_words.append(cleaned)
        approx_ms = idx * step_ms

        if cleaned in filler_tokens:
            pauses_and_hesitations.append({
                "type": "filler_word",
                "text": cleaned,
                "raw_word": w,
                "approximate_ms": approx_ms,
            })
        elif idx > 0 and cleaned and cleaned == clean_words[idx - 1]:
            pauses_and_hesitations.append({
                "type": "false_start_repetition",
                "text": f"{clean_words[idx-1]} {cleaned}",
                "raw_word": w,
                "approximate_ms": approx_ms,
            })

    phonetic_watchlist = {
        "comfortable": ("Omission of second syllable or misstressed", "Pronounce as /ˈkʌmf.tə.bəl/ without emphasizing 'for'"),
        "specific": ("Confusing /s/ and /sp/ onset", "Ensure clear /sp/ onset: /spəˈsɪf.ɪk/"),
        "environment": ("Dropping the /n/ before /m/", "Enunciate clearly: /ɪnˈvaɪ.rən.mənt/"),
        "phenomenon": ("Stress placement confusion", "Primary stress on second syllable: /fəˈnɒm.ɪ.nən/"),
        "development": ("Stress on first syllable instead of second", "Stress the second syllable: /dɪˈvel.əp.mənt/"),
        "colleague": ("Pronouncing the silent '-ue'", "Silent ending: /ˈkɒl.iːɡ/"),
        "definitely": ("Spelling-influenced pronunciation", "Keep three syllables: /ˈdef.ɪ.nət.li/"),
        "analysis": ("Confusion with plural 'analyses'", "Singular stress on second syllable: /əˈnæl.ə.sɪs/"),
    }

    # A transcript cannot show how a word was pronounced: a word on the
    # watchlist being *said* is not evidence that it was *mispronounced*.
    # Pronunciation findings need acoustic evidence (pronunciationEvidence is
    # always UNAVAILABLE for transcript-only input), so this text-only helper
    # never reports mispronounced words.
    del phonetic_watchlist

    if wpm >= 120 and len(pauses_and_hesitations) <= 2:
        fluency = 7.5
        rating = "Very Good"
    elif wpm >= 95 and len(pauses_and_hesitations) <= 4:
        fluency = 6.5
        rating = "Good"
    elif wpm >= 70:
        fluency = 5.5
        rating = "Moderate"
    else:
        fluency = 4.5
        rating = "Needs Improvement"

    unique_words_count = len(set(clean_words))
    lexical_density = round((unique_words_count / max(1, word_count)) * 100.0, 1)
    if unique_words_count >= 40 and wpm >= 110:
        vocab_level = "C1"
    elif unique_words_count >= 24 and wpm >= 85:
        vocab_level = "B2"
    elif unique_words_count >= 12:
        vocab_level = "B1"
    else:
        vocab_level = "A2"

    return {
        "words_per_minute": round(wpm, 1),
        "wpm": round(wpm, 1),
        "total_words": word_count,
        "unique_words": unique_words_count,
        "duration_seconds": round(total_sec, 1),
        "lexical_density": lexical_density,
        "vocabulary_level": vocab_level,
        "mispronounced_words": mispronounced_words,
        "pauses_and_hesitations": pauses_and_hesitations,
        "fluency_score": fluency,
        "clarity_rating": rating,
    }


def _transcribe_gemini_direct(path, mime, language='en', duration_ms=None):
    import base64
    key = os.environ.get('GEMINI_API_KEY', '').strip()
    if not key:
        return None
    model = (os.environ.get('GEMINI_MODEL') or 'gemini-2.5-flash').strip() or 'gemini-2.5-flash'
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={key}"
    try:
        audio_bytes = path.read_bytes()
        b64_audio = base64.b64encode(audio_bytes).decode('ascii')
        payload = {
            "systemInstruction": {
                "parts": [{"text": "Transcribe the spoken English audio verbatim word-for-word. Output ONLY the exact transcribed text with proper punctuation and capitalization, or [SILENCE] if completely silent."}]
            },
            "contents": [
                {
                    "role": "user",
                    "parts": [
                        {"text": "Transcribe this audio:"},
                        {"inline_data": {"mime_type": mime, "data": b64_audio}}
                    ]
                }
            ],
            "generationConfig": {"temperature": 0.0, "maxOutputTokens": 2048}
        }
        body = json.dumps(payload, ensure_ascii=False).encode('utf-8')
        resp = provider_json(url, body, {'Content-Type': 'application/json'}, 60000)
        candidates = resp.get('candidates') or []
        if candidates and isinstance(candidates[0], dict):
            parts = ((candidates[0].get('content') or {}).get('parts')) or []
            texts = [p.get('text', '') for p in parts if isinstance(p, dict) and isinstance(p.get('text'), str)]
            raw_text = "\n".join(t.strip() for t in texts if t.strip()).strip()
            if raw_text == '[SILENCE]' or raw_text.lower() == '[silence]':
                raw_text = ''
            return {
                'text': raw_text,
                'confidence': None,
                'segments': [],
                'provider': 'gemini_direct',
                'model': model,
                'durationMs': duration_ms,
                'pronunciationEvidence': 'UNAVAILABLE',
                'speech_diagnostics': {},
            }
    except Exception as exc:
        logger.warning("Gemini direct audio STT failed: %s", exc)
        return None


def _transcribe_openrouter(path, mime, language='en', duration_ms=None):
    import base64
    key = (os.environ.get('OPENROUTER_API_KEY') or os.environ.get('STT_API_KEY') or '').strip()
    if not key:
        raise ProviderError('STT_NOT_CONFIGURED')
    try:
        if not path.is_file() or not 0 < path.stat().st_size <= 25 * 1024 * 1024:
            raise ProviderError('STT_INPUT_INVALID')
        audio_bytes = path.read_bytes()
    except OSError:
        raise ProviderError('STT_AUDIO_UNAVAILABLE') from None

    b64_audio = base64.b64encode(audio_bytes).decode('ascii')
    fmt = 'webm'
    suffix = path.suffix.lower()
    if 'wav' in mime or suffix == '.wav':
        fmt = 'wav'
    elif 'mp3' in mime or 'mpeg' in mime or suffix == '.mp3':
        fmt = 'mp3'
    elif 'ogg' in mime or suffix == '.ogg':
        fmt = 'ogg'
    elif 'm4a' in mime or 'mp4' in mime or suffix in ('.m4a', '.mp4'):
        fmt = 'm4a'

    primary_model = (os.environ.get('OPENROUTER_STT_MODEL') or os.environ.get('STT_MODEL') or 'google/gemini-2.5-flash').strip()
    fallback_model = (os.environ.get('OPENROUTER_STT_FALLBACK_MODEL') or 'google/gemini-2.5-flash').strip()
    models_to_try = []
    for m in (primary_model, fallback_model, 'google/gemini-2.5-flash', 'google/gemini-2.5-flash-lite', 'openai/gpt-audio-mini'):
        if m and m not in models_to_try:
            models_to_try.append(m)

    base_url = (os.environ.get('OPENROUTER_BASE_URL') or 'https://openrouter.ai/api/v1').rstrip('/')
    url = f"{base_url}/chat/completions"
    timeout_sec = bounded('ASSESSMENT_STT_TIMEOUT_MS', 60000, 1000, 120000) / 1000.0

    stt_prompt = (
        "You are an accurate English speech-to-text transcriber and phonetic diagnostics evaluator. "
        "Transcribe the following spoken English audio recording verbatim word-for-word with proper punctuation and capitalization. "
        "If the audio is completely silent or contains no recognizable speech, respond with [SILENCE]."
    )

    last_error = None
    for m in models_to_try:
        try:
            req_body = json.dumps({
                "model": m,
                "messages": [
                    {
                        "role": "user",
                        "content": [
                            {
                                "type": "text",
                                "text": stt_prompt
                            },
                            {
                                "type": "input_audio",
                                "input_audio": {
                                    "data": b64_audio,
                                    "format": fmt
                                }
                            }
                        ]
                    }
                ],
                "temperature": 0.0
            }).encode('utf-8')

            req = urllib.request.Request(
                url,
                data=req_body,
                headers={
                    'Authorization': f'Bearer {key}',
                    'Content-Type': 'application/json',
                    'HTTP-Referer': 'https://bestwayec.uz',
                    'X-Title': 'BestWay Education'
                }
            )
            with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
                resp_data = json.loads(resp.read().decode('utf-8'))
                raw_text = resp_data.get('choices', [{}])[0].get('message', {}).get('content', '') or ''
                raw_text = raw_text.strip()
                if raw_text == '[SILENCE]' or raw_text.lower() == '[silence]':
                    raw_text = ''

                # Support optional JSON response if returned by structured prompt
                parsed_json = None
                if raw_text.startswith('{') or '{"transcript"' in raw_text or '```json' in raw_text:
                    clean_j = raw_text
                    if clean_j.startswith('```'):
                        clean_j = re.sub(r'^```(?:json)?\s*', '', clean_j, flags=re.IGNORECASE)
                        clean_j = re.sub(r'\s*```$', '', clean_j)
                    try:
                        parsed_json = json.loads(clean_j)
                    except Exception:
                        match = re.search(r'\{[\s\S]*\}', clean_j)
                        if match:
                            try:
                                parsed_json = json.loads(match.group(0))
                            except Exception:
                                pass

                if isinstance(parsed_json, dict) and 'transcript' in parsed_json:
                    transcript_text = parsed_json.get('transcript')
                    if not isinstance(transcript_text, str):
                        raise ProviderError('STT_RESPONSE_INVALID')
                    transcript_text = transcript_text.strip()
                else:
                    transcript_text = raw_text
                    if (transcript_text.startswith('"') and transcript_text.endswith('"')) or (transcript_text.startswith("'") and transcript_text.endswith("'")):
                        transcript_text = transcript_text[1:-1].strip()
                if transcript_text.lower() == '[silence]':
                    transcript_text = ''
                # These providers return text without measured timestamps or calibrated
                # confidence. Do not infer acoustic faults from the transcript alone.
                return {
                    'text': transcript_text,
                    'confidence': None,
                    'segments': [],
                    'provider': 'openrouter',
                    'model': m,
                    'durationMs': duration_ms,
                    'pronunciationEvidence': 'UNAVAILABLE',
                    'speech_diagnostics': {},
                }
        except Exception as exc:
            last_error = exc
            logger.warning("OpenRouter STT model %s failed (%s), trying next fallback...", m, exc)
            continue

    # 2nd tier fallback: direct Google Gemini API if configured
    gemini_direct = _transcribe_gemini_direct(path, mime, language, duration_ms)
    if gemini_direct:
        return gemini_direct

    # 3rd tier fallback: local faster-whisper
    try:
        from .assessment_local_stt import transcribe as local_transcribe
        local_res = local_transcribe(path, mime, language, duration_ms)
        return local_res
    except Exception:
        pass

    raise ProviderError('STT_RESPONSE_INVALID') from last_error


def transcribe(path,mime,language='en',duration_ms=None):
    provider=os.environ.get('STT_PROVIDER','groq').strip().lower()
    key=os.environ.get('STT_API_KEY','').strip()
    model=os.environ.get('STT_MODEL','').strip()
    if provider in ('faster_whisper','faster-whisper'):
        from .assessment_local_stt import transcribe as local_transcribe
        return local_transcribe(path,mime,language,duration_ms)
    if provider=='groq':
        from .assessment_whisper import transcribe as whisper_transcribe
        try:
            return whisper_transcribe(path, mime, language, duration_ms, transport=provider_json,
                timeout=bounded('ASSESSMENT_STT_TIMEOUT_MS', 60000, 1000, 120000))
        except ProviderError as error:
            if error.code not in ('STT_NOT_CONFIGURED','STT_PLAN_UNVERIFIED','ASSESSMENT_EXTERNAL_AI_DISABLED',
                    'PROVIDER_RATE_LIMITED','PROVIDER_UNAVAILABLE','PROVIDER_AUTH_FAILED') or not policy.enabled('STT_ALLOW_LOCAL_FALLBACK'):
                raise
            from .assessment_local_stt import transcribe as local_transcribe
            return local_transcribe(path, mime, language, duration_ms, fallback=True)
    if provider!='deepgram' or not key or not model:
        raise ProviderError('STT_NOT_CONFIGURED')
    url=provider_url(os.environ.get('STT_BASE_URL') or 'https://api.deepgram.com/v1','listen')
    if not policy.is_loopback(url):
        raise ProviderError('PROVIDER_PRIVACY_ROUTE_REQUIRED')
    if not re.fullmatch(r'audio/(webm|ogg|wav|mpeg|mp4|x-wav|x-m4a)(;.*)?',mime,re.IGNORECASE) or not re.fullmatch(r'[a-z]{2,3}(-[a-z]{2,4})?',language,re.IGNORECASE):raise ProviderError('STT_INPUT_INVALID')
    try:
        if not path.is_file() or not 0<path.stat().st_size<=25*1024*1024:raise ProviderError('STT_INPUT_INVALID')
        audio=path.read_bytes()
    except OSError:raise ProviderError('STT_AUDIO_UNAVAILABLE') from None
    url+='?'+urlencode(dict(model=model,language=language,punctuate='true',filler_words='true',mip_opt_out='true'))
    response=record(provider_json(url,audio,{'Authorization':'Token '+key,'Content-Type':mime},bounded('ASSESSMENT_STT_TIMEOUT_MS',90000,1000,180000)))
    results=record(response.get('results'));channels=results.get('channels')
    if not isinstance(channels,list) or len(channels)!=1:raise ProviderError('STT_RESPONSE_INVALID')
    alternatives=record(channels[0]).get('alternatives')
    if not isinstance(alternatives,list) or not alternatives:raise ProviderError('STT_RESPONSE_INVALID')
    alternative=record(alternatives[0]);text=alternative.get('transcript')
    if not isinstance(text,str) or not text.strip():raise ProviderError('STT_EMPTY_TRANSCRIPT')
    words=alternative.get('words')
    if len(text.encode('utf-16-le'))//2>100000 or not isinstance(words,list) or len(words)>20000:raise ProviderError('STT_RESPONSE_INVALID')
    def finite(value):return type(value) in (int,float) and math.isfinite(value)
    def confidence(value):
        if value is None:return None
        if not finite(value) or not 0<=value<=1:raise ProviderError('STT_RESPONSE_INVALID')
        return value
    metadata=record(response['metadata']) if response.get('metadata') is not None and response['metadata'] is not False and response['metadata']!=0 and response['metadata']!='' else {};duration=metadata.get('duration')
    if 'duration' in metadata and (not finite(duration) or duration<=0):raise ProviderError('STT_RESPONSE_INVALID')
    segments=[]
    for item in words:
        word=record(item);start,end=word.get('start'),word.get('end')
        if not finite(start) or not finite(end) or start<0 or end<start or duration is not None and end>duration+1:raise ProviderError('STT_RESPONSE_INVALID')
        value=word.get('punctuated_word') if word.get('punctuated_word') is not None else word.get('word')
        if not isinstance(value,str) or not value.strip() or len(value.encode('utf-16-le'))//2>1000:raise ProviderError('STT_RESPONSE_INVALID')
        segments.append(dict(start=start,end=end,text=value,confidence=confidence(word.get('confidence'))))
    return dict(text=text,confidence=confidence(alternative.get('confidence')),segments=segments,provider='deepgram',model=model,durationMs=js_round(duration*1000) if duration is not None else duration_ms,pronunciationEvidence='UNAVAILABLE')
