// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockAttemptDetail, MockExamDetail } from '@/lib/types';

const hooks = vi.hoisted(() => ({
  save: vi.fn(async () => ({ saved: 1 })), submit: vi.fn(async () => ({ status: 'completed' })), other: vi.fn(async () => ({})),
  exam: undefined as MockExamDetail | undefined,
}));
vi.mock('next-intl', () => ({ useTranslations: () => (key: string, values?: Record<string, unknown>) => (values ? `${key}:${JSON.stringify(values)}` : key) }));
vi.mock('@/hooks/use-mock', () => ({
  useMockExam: () => ({ data: hooks.exam }),
  useAudioTimestamps: () => ({ data: null }),
  useBulkMockAnswers: () => ({ isPending: false, mutate: vi.fn(), mutateAsync: hooks.save }),
  useSubmitMock: () => ({ isPending: false, mutateAsync: hooks.submit }),
  useAdvanceMockSection: () => ({ isPending: false, mutateAsync: hooks.other }),
  useFlagMockCheat: () => ({ mutate: hooks.other }),
  useReportLiveRoomProgress: () => ({ isPending: false, mutate: hooks.other }),
  useUploadMockSpeaking: () => ({ isPending: false, mutate: hooks.other }),
}));
vi.mock('@/lib/durable-recordings', () => ({ hasPendingRecordings: async () => false, hasActiveRecording: () => false }));
import { MockRunner } from './mock-runner';

let host: HTMLDivElement;
let root: Root;
const tick = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
const timer = () => host.querySelector('[role="timer"]')!;
async function mount(skill: 'reading' | 'writing' | 'listening', secondsLeft: number) {
  const type = skill === 'writing' ? 'essay_task1' : 'short_answer';
  hooks.exam = {
    id: 'exam', title: 'Timer', type: 'ielts_academic', questionCount: 1,
    sections: [{ id: skill, skill, groups: [{ id: 'g', title: 'Part', questions: [{ id: 'q', number: 1, type, prompt: 'Q?', response: 'x' }] }] }],
  } as unknown as MockExamDetail;
  const attempt = {
    id: 'att', examId: 'exam', mode: 'timed', flowMode: 'single_skill', currentSkill: skill,
    deadlineAt: new Date(Date.now() + secondsLeft * 1000).toISOString(), serverTime: new Date().toISOString(),
    specificationVersion: null, sections: hooks.exam.sections,
  } as unknown as MockAttemptDetail;
  await act(async () => root.render(React.createElement(MockRunner, { attempt })));
  await tick(1000);
}
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-13T10:00:00Z'));
  hooks.submit.mockClear(); localStorage.clear(); Element.prototype.scrollIntoView = () => {};
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.useRealTimers(); });

describe('exam timer', () => {
  it.each(['reading', 'writing', 'listening'] as const)('%s: calm notice at 5:00 and 1:00, warning colour under 5 minutes, danger in the last minute', async (skill) => {
    await mount(skill, 5 * 60 + 3);
    expect(timer().getAttribute('data-timer-alert')).toBe('none');
    expect(timer().getAttribute('data-timer-tone')).toBe('normal');
    await tick(3000);
    expect(timer().getAttribute('data-timer-alert')).toBe('five');
    expect(timer().getAttribute('data-timer-tone')).toBe('warning');
    expect(host.textContent).toContain('timeWarning:{"minutes":5}');
    await tick(11_000);
    expect(timer().getAttribute('data-timer-alert')).toBe('none');
    await tick((4 * 60 - 14) * 1000 + 3000);
    expect(timer().getAttribute('data-timer-alert')).toBe('one');
    expect(timer().getAttribute('data-timer-tone')).toBe('danger');
    expect(host.textContent).toContain('timeWarningOne');
    // Nothing flashes.
    expect(timer().className).not.toContain('animate-pulse');
  });

  it('time is counted from the server deadline: a reload does not give time back', async () => {
    await mount('reading', 600);
    await act(async () => root.unmount()); root = createRoot(host);
    vi.setSystemTime(new Date('2026-11-13T10:05:00Z'));
    const attempt = {
      id: 'att', examId: 'exam', mode: 'timed', flowMode: 'single_skill', currentSkill: 'reading',
      deadlineAt: '2026-11-13T10:10:01.000Z', serverTime: new Date().toISOString(), specificationVersion: null, sections: hooks.exam!.sections,
    } as unknown as MockAttemptDetail;
    await act(async () => root.render(React.createElement(MockRunner, { attempt })));
    await tick(1000);
    expect(timer().textContent).toBe('05:00');
  });

  it('hands the section in automatically when the time is up', async () => {
    await mount('reading', 3);
    await tick(4000);
    expect(hooks.submit).toHaveBeenCalled();
  });
});

describe('full mock section timer', () => {
  function fullExam() {
    const section = (skill: 'listening' | 'reading' | 'writing' | 'speaking', durationMinutes: number | null) => ({
      id: skill,
      skill,
      durationMinutes,
      groups: [{
        id: `${skill}-g`,
        title: skill,
        questions: skill === 'writing'
          ? [{ id: `${skill}-q`, number: 1, type: 'essay_task1', prompt: 'Write', response: '' }]
          : [{ id: `${skill}-q`, number: 1, type: 'short_answer', prompt: 'Answer', response: '' }],
      }],
    });
    return {
      id: 'exam-full',
      title: 'Full Mock',
      type: 'ielts_academic',
      questionCount: 4,
      sections: [section('listening', 30), section('reading', 60), section('writing', 60), section('speaking', null)],
    } as unknown as MockExamDetail;
  }

  function fullAttempt(currentSkill: string) {
    return {
      id: 'att-full',
      examId: 'exam-full',
      mode: 'timed',
      flowMode: 'full_test',
      currentSkill,
      deadlineAt: null,
      overallDeadlineAt: null,
      serverTime: new Date().toISOString(),
      specificationVersion: null,
      sectionDeadlines: {
        listening: '2026-11-13T10:30:00.000Z',
        reading: '2026-11-13T11:30:00.000Z',
        writing: '2026-11-13T12:30:00.000Z',
      },
      sections: hooks.exam!.sections,
    } as unknown as MockAttemptDetail;
  }

  it('resets the countdown to each new section duration when advancing early', async () => {
    hooks.exam = fullExam();
    await act(async () => root.render(React.createElement(MockRunner, { attempt: fullAttempt('listening') })));
    await tick(1000);
    expect(timer().textContent).toBe('29:59');

    // Listening was finished after 5 minutes; the server's cumulative Reading
    // deadline is still 11:30, but Reading starts from its own 60:00.
    vi.setSystemTime(new Date('2026-11-13T10:05:00Z'));
    await act(async () => root.render(React.createElement(MockRunner, { attempt: fullAttempt('reading') })));
    await tick(1000);
    expect(timer().textContent).toBe('59:59');

    vi.setSystemTime(new Date('2026-11-13T10:20:00Z'));
    await act(async () => root.render(React.createElement(MockRunner, { attempt: fullAttempt('writing') })));
    await tick(1000);
    expect(timer().textContent).toBe('59:59');
    expect(host.textContent).not.toContain('01:');
    expect(host.textContent).not.toContain('02:');
  });
});
