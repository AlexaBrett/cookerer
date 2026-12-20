import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildCookChatStatusNote,
  buildLiveCookContext,
  collectActiveTimerContexts,
  getTimerStatus,
} from '../src/utils/cookContext.ts';

test('getTimerStatus and collectActiveTimerContexts handle >24h paused timers and cross-mode timers', () => {
  const pausedLong = { remainingSec: 36 * 3600, endsAt: null, finished: false, ringing: false };
  // Must compare against unclamped 48h total before clamping payload to 86400s
  assert.equal(getTimerStatus(pausedLong, 48 * 3600), 'paused');

  const activeSteps = [{ id: 's1', text: 'Brine overnight', timer_minutes: 48 * 60 }];
  const otherSteps = [{ id: 'cb1', text: 'Cookbook simmer', timer_minutes: 15 }];
  const timers = {
    s1: pausedLong,
    cb1: { remainingSec: 300, endsAt: Date.now() + 300_000, finished: false, ringing: false },
  };

  const collected = collectActiveTimerContexts(activeSteps, [...activeSteps, ...otherSteps], timers);
  assert.equal(collected.length, 2);
  assert.deepEqual(collected[0], { label: 'Step 1', remaining_seconds: 86400, total_seconds: 86400, status: 'paused' });
  assert.deepEqual(collected[1], { label: 'Timer 2', remaining_seconds: 300, total_seconds: 900, status: 'running' });
});

test('buildLiveCookContext matches prep counts per mode and omits current step during Prepare stage', () => {
  const steps = [{ id: 's1', text: 'Heat oil', timer_minutes: null }, { id: 's2', text: 'Simmer', timer_minutes: 10 }];

  // Prepare stage omits current step
  const prep = buildLiveCookContext({
    stage: 'prep', miseEnPlaceEnabled: true, useCookbookProse: false,
    donePrepChecklist: 3, totalPrepChecklist: 10, donePrepTasks: 2, totalPrepTasks: 4,
    activeSteps: steps, allTimerSteps: steps, checkedSteps: {}, timers: {},
  });
  assert.equal(prep.context.mode, 'prepare_first');
  assert.equal(prep.context.done_prep_count, 3);
  assert.equal(prep.context.total_prep_count, 10);
  assert.equal(prep.context.current_step_number, null);
  assert.equal(prep.context.current_step_text, null);

  // Cookbook prose reports 0/0 prep (no prep checklist UI)
  const prose = buildLiveCookContext({
    stage: 'cook', miseEnPlaceEnabled: false, useCookbookProse: true,
    donePrepChecklist: 0, totalPrepChecklist: 14, donePrepTasks: 0, totalPrepTasks: 4,
    activeSteps: steps, allTimerSteps: steps, checkedSteps: { s1: true }, timers: {},
  });
  assert.equal(prose.context.mode, 'cookbook_prose');
  assert.equal(prose.context.done_prep_count, 0);
  assert.equal(prose.context.total_prep_count, 0);
  assert.equal(prose.context.current_step_number, 2);

  // Prep as You Go reports checkable prep tasks only (not read-only ingredients)
  const payg = buildLiveCookContext({
    stage: 'cook', miseEnPlaceEnabled: false, useCookbookProse: false,
    donePrepChecklist: 3, totalPrepChecklist: 12, donePrepTasks: 3, totalPrepTasks: 4,
    activeSteps: steps, allTimerSteps: steps, checkedSteps: {}, timers: {},
  });
  assert.equal(payg.context.mode, 'prep_as_you_go');
  assert.equal(payg.context.done_prep_count, 3);
  assert.equal(payg.context.total_prep_count, 4);
});

test('buildCookChatStatusNote surfaces ringing, finished, and running timers', () => {
  assert.equal(
    buildCookChatStatusNote({
      stage: 'cook', miseEnPlaceEnabled: true, donePrep: 4, totalPrep: 4,
      currentStepNumber: 2, totalSteps: 5, runningTimerCount: 0, finishedTimerCount: 1, ringingTimerCount: 1,
    }),
    'Step 2/5 · 1 timer ringing!'
  );
  assert.equal(
    buildCookChatStatusNote({
      stage: 'cook', miseEnPlaceEnabled: true, donePrep: 4, totalPrep: 4,
      currentStepNumber: null, totalSteps: 5, runningTimerCount: 0, finishedTimerCount: 1, ringingTimerCount: 0,
    }),
    'All steps done · 1 timer done'
  );
  assert.equal(
    buildCookChatStatusNote({
      stage: 'prep', miseEnPlaceEnabled: true, donePrep: 2, totalPrep: 6,
      currentStepNumber: 1, totalSteps: 5, runningTimerCount: 2, finishedTimerCount: 0, ringingTimerCount: 0,
    }),
    'Prepare 2/6 · 2 timers running'
  );
});
