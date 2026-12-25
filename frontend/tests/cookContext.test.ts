import { describe, expect, it } from 'vitest';
import type { CookModeContext, StepItem } from '../src/types/recipe';
import {
  buildCookChatStatusNote,
  buildLiveCookContext,
  collectActiveTimerContexts,
  computeCookStepProgress,
  getTimerStatus,
} from '../src/utils/cookContext';

describe('cookContext', () => {
  it('getTimerStatus and collectActiveTimerContexts handle all timer states and cross-mode timers', () => {
    const pausedLong = { remainingSec: 36 * 3600, endsAt: null, finished: false, ringing: false };
    expect(getTimerStatus(pausedLong, 48 * 3600)).toBe('paused');
    expect(getTimerStatus({ remainingSec: 600, endsAt: null, finished: false, ringing: false }, 600)).toBeNull();
    expect(getTimerStatus({ remainingSec: 0, endsAt: null, finished: true, ringing: true }, 600)).toBe('ringing');
    expect(getTimerStatus({ remainingSec: 0, endsAt: null, finished: true, ringing: false }, 600)).toBe('finished');

    const activeSteps = [
      { id: 's0', text: 'Preheat oven', timer_minutes: null },
      { id: 's1', text: 'Brine overnight', timer_minutes: 48 * 60 },
    ];
    const otherSteps = [
      { id: 'cb0', text: 'Prep aromatics', timer_minutes: null },
      { id: 'cb_idle', text: 'Idle simmer', timer_minutes: 10 },
      { id: 'cb1', text: 'Cookbook simmer', timer_minutes: 15 },
    ];
    const customTimers = [{ id: 'custom-timer-1', label: 'Rest steak', totalSec: 300 }];
    const timers = {
      s1: pausedLong,
      cb_idle: { remainingSec: 600, endsAt: null, finished: false, ringing: false },
      cb1: { remainingSec: 300, endsAt: Date.now() + 300_000, finished: false, ringing: false },
      'custom-timer-1': { remainingSec: 180, endsAt: Date.now() + 180_000, finished: false, ringing: false },
    };

    const collected = collectActiveTimerContexts(activeSteps, [...activeSteps, ...otherSteps], timers, customTimers);
    expect(collected).toHaveLength(3);
    expect(collected[0]).toEqual({ label: 'Step 2', remaining_seconds: 86400, total_seconds: 86400, status: 'paused' });
    expect(collected[1]).toEqual({ label: 'Other view timer 1', remaining_seconds: 300, total_seconds: 900, status: 'running' });
    expect(collected[2]).toEqual({ label: 'Rest steak', remaining_seconds: 180, total_seconds: 300, status: 'running' });
  });

  it('buildLiveCookContext matches prep counts per mode and omits current step during Prepare stage', () => {
    const steps = [{ id: 's1', text: 'Heat oil', timer_minutes: null }, { id: 's2', text: 'Simmer', timer_minutes: 10 }];

    const prep = buildLiveCookContext({
      stage: 'prep', miseEnPlaceEnabled: true, useCookbookProse: false,
      donePrepChecklist: 3, totalPrepChecklist: 10, donePrepTasks: 2, totalPrepTasks: 4,
      activeSteps: steps, allTimerSteps: steps, checkedSteps: {}, timers: {},
    });
    expect(prep.mode).toBe('prepare_first');
    expect(prep.done_prep_count).toBe(3);
    expect(prep.total_prep_count).toBe(10);
    expect(prep.current_step_number).toBeNull();
    expect(prep.current_step_text).toBeNull();

    const prose = buildLiveCookContext({
      stage: 'prep', miseEnPlaceEnabled: false, useCookbookProse: true,
      donePrepChecklist: 0, totalPrepChecklist: 14, donePrepTasks: 0, totalPrepTasks: 4,
      activeSteps: steps, allTimerSteps: steps, checkedSteps: { s1: true }, timers: {},
    });
    expect(prose.stage).toBe('cook');
    expect(prose.mode).toBe('cookbook_prose');
    expect(prose.done_prep_count).toBe(0);
    expect(prose.total_prep_count).toBe(0);
    expect(prose.current_step_number).toBe(2);

    const payg = buildLiveCookContext({
      stage: 'cook', miseEnPlaceEnabled: false, useCookbookProse: false,
      donePrepChecklist: 3, totalPrepChecklist: 12, donePrepTasks: 3, totalPrepTasks: 4,
      activeSteps: steps, allTimerSteps: steps, checkedSteps: {}, timers: {},
    });
    expect(payg.mode).toBe('prep_as_you_go');
    expect(payg.done_prep_count).toBe(3);
    expect(payg.total_prep_count).toBe(4);
  });

  it('buildCookChatStatusNote surfaces ringing, finished, and running timers', () => {
    const baseCook: CookModeContext = {
      stage: 'cook', mode: 'prepare_first', done_prep_count: 4, total_prep_count: 4,
      done_steps_count: 1, total_steps_count: 5, current_step_number: 2, current_step_text: 'Simmer', active_timers: [],
    };
    expect(
      buildCookChatStatusNote(baseCook, { runningTimerCount: 0, finishedTimerCount: 1, ringingTimerCount: 1 })
    ).toBe('Step 2/5 · 1 timer ringing!');
    expect(
      buildCookChatStatusNote(
        { ...baseCook, current_step_number: null },
        { runningTimerCount: 0, finishedTimerCount: 1, ringingTimerCount: 0 }
      )
    ).toBe('All steps done · 1 timer done');
    expect(
      buildCookChatStatusNote(
        { ...baseCook, stage: 'prep', done_prep_count: 2, total_prep_count: 6, current_step_number: null },
        { runningTimerCount: 2, finishedTimerCount: 0, ringingTimerCount: 0 }
      )
    ).toBe('Prepare 2/6 · 2 timers running');
  });

  it('computeCookStepProgress tracks the first unchecked step in lockstep with buildLiveCookContext', () => {
    const steps = [
      { id: 's1', text: 'Heat oil', timer_minutes: null },
      { id: 's2', text: 'Saute onions', timer_minutes: 5 },
      { id: 's3', text: 'Simmer sauce', timer_minutes: 15 },
    ];
    const cases: Array<{
      activeSteps: StepItem[];
      checkedSteps: Record<string, boolean>;
      expectedIdx: number;
      expectedDone: number;
    }> = [
      { activeSteps: steps, checkedSteps: {}, expectedIdx: 0, expectedDone: 0 },
      { activeSteps: steps, checkedSteps: { s1: true }, expectedIdx: 1, expectedDone: 1 },
      { activeSteps: steps, checkedSteps: { s1: true, s2: true }, expectedIdx: 2, expectedDone: 2 },
      // Explicit false from unchecking a previously completed step
      { activeSteps: steps, checkedSteps: { s1: false, s2: true }, expectedIdx: 0, expectedDone: 1 },
      // Out-of-order completion still highlights the earliest unchecked step
      { activeSteps: steps, checkedSteps: { s2: true }, expectedIdx: 0, expectedDone: 1 },
      // Stale keys from another version or mode are ignored
      { activeSteps: steps, checkedSteps: { old_step: true, s1: true }, expectedIdx: 1, expectedDone: 1 },
      // All checked or empty list returns -1
      { activeSteps: steps, checkedSteps: { s1: true, s2: true, s3: true }, expectedIdx: -1, expectedDone: 3 },
      { activeSteps: [], checkedSteps: {}, expectedIdx: -1, expectedDone: 0 },
    ];

    for (const { activeSteps, checkedSteps, expectedIdx, expectedDone } of cases) {
      const progress = computeCookStepProgress(activeSteps, checkedSteps);
      expect(progress.currentStepIdx).toBe(expectedIdx);
      expect(progress.doneStepsCount).toBe(expectedDone);
      expect(progress.currentStepNumber).toBe(expectedIdx >= 0 ? expectedIdx + 1 : null);

      const live = buildLiveCookContext({
        stage: 'cook', miseEnPlaceEnabled: true, useCookbookProse: false,
        donePrepChecklist: 0, totalPrepChecklist: 0, donePrepTasks: 0, totalPrepTasks: 0,
        activeSteps, allTimerSteps: activeSteps, checkedSteps, timers: {},
      });
      expect(live.current_step_number).toBe(progress.currentStepNumber);
      expect(live.current_step_text).toBe(expectedIdx >= 0 ? activeSteps[expectedIdx].text : null);
      expect(live.done_steps_count).toBe(expectedDone);
    }
  });
});
