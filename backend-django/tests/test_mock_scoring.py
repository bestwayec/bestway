"""Direct differential calls to the unchanged compiled Nest pure functions."""
import json
import subprocess
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace

import pytest

from apps.core import mock_scoring as score
from apps.core.mock_submissions import assert_complete
from common.api.exceptions import ContractAPIException

ROOT = Path(__file__).resolve().parents[2]


def nest_band(skill, exam, raw, maximum):
    """What the unchanged NestJS reference answers: the plain table row, with no "below 4.0" rule.

    Owner decision 2026-11-17: below the lowest raw mark ielts.org gives a band for (Listening 11, Academic
    Reading 10, General Training Reading 15 of 40) the Python scorer returns 3.5 (shown as "below 4.0") instead
    of the table's 3.5/3/2.5/2 rows. That is the only place it differs from Nest, so the Nest comparison below
    is made against this function, and test_python_differs_from_nest_only_below_the_published_range pins the
    divergence without needing the Nest build."""
    key = score.band_table_key(skill, exam)
    table = dict(listening=score.LISTENING, readingAcademic=score.ACADEMIC, readingGeneral=score.GENERAL)[key]
    scaled = score.scaled_raw(raw, maximum)
    return next((band for minimum, band in table if scaled >= minimum), 0)


def test_python_differs_from_nest_only_below_the_published_range():
    differing = 0
    for exam in ('ielts_academic', 'ielts_general'):
        for skill in ('reading', 'listening'):
            for maximum in (1, 7, 35, 40):
                for raw in range(maximum + 1):
                    ours, nest = score.band_from_raw(skill, exam, raw, maximum), nest_band(skill, exam, raw, maximum)
                    if score.below_official_range(skill, exam, raw, maximum):
                        assert ours == 3.5
                        differing += ours != nest
                    else:
                        assert ours == nest, (skill, exam, raw, maximum)
    assert differing > 0      # the rule is not a no-op: Nest's table gives 3 / 2.5 / 2 down there


def test_reference_arithmetic_and_answers():
    cases, expected = [], []
    def add(function, args, value, module='mock-scoring'):
        cases.append(dict(module=module,function=function,args=args)); expected.append(value)
    for exam in ('ielts_academic','ielts_general'):
        for skill in ('reading','listening'):
            for maximum in (1,7,35,40):
                for raw in range(maximum+1):
                    add('bandFromRaw',[skill,exam,raw,maximum],nest_band(skill,exam,raw,maximum))
            add('bandFromRaw',[skill,exam,0,40,None,False],0)
    for value in (0, .25, .75, 6.25,6.625,6.75,9):
        add('roundHalfBand',[value],score.round_half(value))
    for maximum in (1,7,35,40):
        for raw in range(maximum+1):
            add('estimateObjective',[raw,maximum],score.estimate_objective(raw,maximum),'multilevel-specification')
    for skill, table in [('writing',score.WRITING),('speaking',score.SPEAKING)]:
        for index in range(len(table)):
            add('convertExpertScore',[skill,index/2],score.convert_expert(skill,index/2),'multilevel-specification')
    for table in ([[[0,2],[10,4],[10,9]]], [[[0,0],[40,9]]]):
        add('parseBandTable',table,[list(row) for row in score.parse_band_table(table[0])])
    fixtures = [
        ('short_answer','The twenty',['20'],{}), ('short_answer','twenty',['20'],{}),
        ('short_answer','ice–cream',['ice cream'],{}), ('short_answer','colour',['color'],dict(acceptedVariants=['colour'])),
        ('short_answer','a house',['house'],dict(answerRule='ONE_WORD')),
        ('short_answer','house',['HOUSE'],dict(answerRule='ONE_WORD')),
        ('short_answer','two words',['two words'],dict(wordLimit=1)),
        ('true_false_notgiven','TRUE',['YES'],{}), ('yes_no_notgiven','NG',['NOT GIVEN'],{}),
        ('multiple_choice','A',['first'],dict(options=['first','second'])),
        ('multi_select','["A","B"]',['A','B'],dict(options=['first','second'])),
        ('multi_select','A A B',['A','B'],dict(options=['first','second'])),
        ('matching','first',['A'],dict(options=['first','second'])),
        ('matching_headings','ii',['B'],dict(options=['first','second'])),
        ('map_labelling','B',['second'],dict(options=['first','second'])),
        ('sentence_completion','the station',['station'],{}),
        ('note_completion','', ['station'],{}), ('summary_completion','station',['station'],{}),
    ]
    for kind,response,keys,options in fixtures:
        kwargs = {dict(acceptedVariants='accepted_variants',wordLimit='word_limit',answerRule='answer_rule').get(k,k):v for k,v in options.items()}
        add('isAnswerCorrect',[kind,response,keys,options],score.correct(kind,response,keys,**kwargs),'mock-answer')
    for value in ('\ufeffhouse\ufeff','a\u0085house','one\u001ctwo','İSTANBUL','１２','١٢','house²','well–known','a 1','a b','+12.5%',"mother’s"):
        add('normalize',[value],score.normalize(value),'mock-answer')
        for rule in ('ONE_WORD','ONE_WORD_AND_OR_NUMBER'):
            add('isAnswerCorrect',['short_answer',value,[value],dict(answerRule=rule)],score.correct('short_answer',value,[value],answer_rule=rule),'mock-answer')
    if not (ROOT / 'backend' / 'dist').exists():
        pytest.skip("Legacy NestJS dist not present")
    script = "const fs=require('fs');const cases=JSON.parse(fs.readFileSync(0,'utf8'));process.stdout.write(JSON.stringify(cases.map(c=>{const m=require('./dist/mock/'+c.module+'.js');const a=c.args;if(c.function==='bandFromRaw'&&a[4]===null)a[4]=undefined;return m[c.function](...a)})));"
    result = subprocess.run(['node','-e',script],cwd=ROOT/'backend',input=json.dumps(cases),text=True,encoding='utf-8',capture_output=True,check=True)
    actual = json.loads(result.stdout)
    assert len(actual)==len(expected)==578
    for case,want,got in zip(cases,expected,actual):
        assert got==want, case


def section(skill, questions, **group):
    return dict(skill=skill,groups=[dict(questions=questions,**group)])


def question(id,kind='short_answer',points=1,**fields):
    return dict(id=id,type=kind,points=points,correctAnswers=['yes'],**fields)


def test_pending_manual_is_not_fabricated():
    sections=[section('reading',[question('r')]),section('writing',[question('w','essay_task1',5)],maxScore=5)]
    result, projection=score.calculate('multilevel',sections,dict(r=dict(response='yes')),versioned=True)
    assert result['status']=='grading'
    assert result['overallScore'] is None
    assert 'writing' not in result['standardScores']
    assert projection=={'r':dict(isCorrect=True,score=1,isGraded=True)}
    assert result['rawScores']['writing']==dict(score=0,max=5)


def test_ielts_task_two_weight_and_full_test_divisor():
    sections=[section('writing',[question('w1','essay_task1',9),question('w2','essay_task2',9)])]
    answers={q:dict(response='original',isGraded=True,score=s) for q,s in [('w1',6),('w2',7.5)]}
    result,_=score.calculate('ielts_academic',sections,answers)
    assert result['sectionBands']==dict(writing=7)
    assert result['overallBand']==7
    assert score.calculate('ielts_academic',sections,answers,full_test=True)[0]['overallBand']==2


def test_matching_duplicate_choices_both_zero():
    sections=[section('reading',[question('a','matching',options=['yes','no']),question('b','matching',options=['yes','no'])],optionsReusable=False)]
    result,projection=score.calculate('multilevel',sections,{q:dict(response='A') for q in ('a','b')})
    assert result['rawScores']['reading']['score']==0
    assert all(p['isCorrect'] is False for p in projection.values())


def test_speaking_holistic_average_rounded_half():
    sections=[section('speaking',[question(str(i),'speaking_task',5) for i in range(3)],maxScore=5)]
    answers={str(i):dict(response='',isGraded=True,score=s) for i,s in enumerate([3,3.5,4])}
    result,_=score.calculate('multilevel',sections,answers,versioned=True)
    assert result['rawScores']['speaking']==dict(score=3.5,max=5)
    assert result['standardScores']['speaking']['estimatedStandardScore']==21


def test_timeout_completeness_and_unreachable_sections():
    now=datetime(2026,10,8,tzinfo=UTC)
    attempt=SimpleNamespace(overall_deadline_at=now,deadline_at=None,section_deadlines={},flow_mode='single_skill',current_skill=None)
    sections=[section('reading',[question('q')])]
    # Graceful partial submission: assert_complete allows submitting even when incomplete
    assert_complete(attempt,sections,{},now)
    attempt.overall_deadline_at=now+timedelta(seconds=1)
    assert_complete(attempt,sections,{},now)
    attempt.flow_mode='full_test'; attempt.current_skill='listening'
    assert_complete(attempt,sections,{},now)


def test_skipped_sections_do_not_auto_zero_overall_score():
    # A full Listening section (35 questions): only full sections get a standard score.
    sections = [
        section('listening', [question(f'l{i}', points=1) for i in range(1, 36)]),
        section('reading', [question('r1', points=1)]),
        section('writing', [question('w1', 'essay_task1', points=5)], maxScore=5),
        section('speaking', [question('s1', 'speaking_task', points=5)], maxScore=5),
    ]
    # Candidate answered only Listening correctly; Reading, Writing, Speaking were skipped/unanswered
    answers = {
        **{f'l{i}': dict(response='yes') for i in range(1, 36)},
        'r1': dict(response='', isGraded=True, score=0.0),
        'w1': dict(response='', isGraded=True, score=0.0),
        's1': dict(response='', isGraded=True, score=0.0),
    }
    result, _ = score.calculate('multilevel', sections, answers, versioned=True)
    assert result['status'] == 'completed'
    standards = result['standardScores']
    assert standards['listening']['estimatedStandardScore'] == 75
    assert standards['listening']['status'] == 'COMPLETED'
    assert standards['reading']['status'] == 'SKIPPED'
    assert standards['reading']['estimatedStandardScore'] is None
    assert standards['writing']['status'] == 'SKIPPED'
    assert standards['writing']['estimatedStandardScore'] is None
    assert standards['speaking']['status'] == 'SKIPPED'
    assert standards['speaking']['estimatedStandardScore'] is None
    # Overall score should be strictly based on the completed section (75), not dragged down to 18.75 or 0!
    assert result['overallScore'] == 75.0


# Owner decision 2026-11-12: no band / level for short or partial sets; full sections use the official tables.

def _objective(skill, total, correct):
    qs = [question(f'{skill[0]}{i}') for i in range(total)]
    answers = {q['id']: dict(response='yes' if i < correct else 'no') for i, q in enumerate(qs)}
    return section(skill, qs), answers


def test_short_ielts_practice_shows_no_band():
    sec, answers = _objective('listening', 1, 1)
    result, _ = score.calculate('ielts_academic', [sec], answers)
    assert result['sectionBands']['listening'] is None
    assert result['rawScores']['listening'] == dict(score=1, max=1)
    assert result['overallBand'] is None and result['cefrLevel'] is None


def test_full_ielts_section_band_comes_from_the_official_table():
    sec, answers = _objective('reading', 40, 30)
    result, _ = score.calculate('ielts_academic', [sec], answers)
    assert result['sectionBands']['reading'] == score.band_from_raw('reading', 'ielts_academic', 30, 40)
    assert result['sectionBands']['reading'] == next(b for minimum, b in score.ACADEMIC if 30 >= minimum)


def test_short_multilevel_practice_shows_raw_result_only():
    sec, answers = _objective('reading', 6, 5)
    result, _ = score.calculate('multilevel', [sec], answers, versioned=True)
    item = result['standardScores']['reading']
    assert item['estimatedStandardScore'] is None and item['level'] is None and item['cefrLevel'] is None
    assert (item['rawScore'], item['rawMax'], item['scoreMethod']) == (5, 6, 'RAW_ONLY')
    assert result['overallScore'] is None and result['cefrLevel'] is None


def test_full_multilevel_section_uses_the_official_conversion():
    sec, answers = _objective('listening', 35, 20)
    result, _ = score.calculate('multilevel', [sec], answers, versioned=True)
    item = result['standardScores']['listening']
    expected = score.estimate_objective(20, 35)['estimatedStandardScore']
    assert item['estimatedStandardScore'] == expected
    assert item['level'] == score.multilevel_level(expected)


def test_single_ielts_writing_task_uses_that_task_band():
    sections = [section('writing', [question('w1', 'essay_task1', points=9)])]
    answers = {'w1': dict(response='essay', isGraded=True, score=6.0)}
    result, _ = score.calculate('ielts_academic', sections, answers)
    assert result['sectionBands']['writing'] == 6.0


def test_a_mock_with_a_short_section_has_no_overall_band():
    lis, a1 = _objective('listening', 40, 30)
    rea, a2 = _objective('reading', 3, 3)
    result, _ = score.calculate('ielts_academic', [lis, rea], {**a1, **a2})
    assert result['sectionBands']['listening'] is not None and result['sectionBands']['reading'] is None
    assert result['overallBand'] is None and result['cefrLevel'] is None
