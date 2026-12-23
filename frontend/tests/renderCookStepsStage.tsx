import type { ComponentProps } from 'react';
import { MantineProvider } from '@mantine/core';
import { render } from '@testing-library/react';
import { CookStepsStage } from '../src/components/cook/CookStepsStage';
import { theme } from '../src/theme';
import { buildPrepAsYouGoPlan } from '../src/utils/prepBowls';

type CookStepsProps = ComponentProps<typeof CookStepsStage>;

export function makeCookStepsStageProps(overrides: Partial<CookStepsProps> = {}): CookStepsProps {
  const activeSteps = overrides.activeSteps ?? [];
  const effectivePrepTasks = overrides.effectivePrepTasks ?? [];
  return {
    ingredients: [],
    activeSteps,
    effectivePrepTasks,
    miseEnPlaceEnabled: false,
    useCookbookProse: true,
    prepUnsaved: false,
    prepError: null,
    savePrepButton: null,
    canGeneratePrep: false,
    generatingPrep: false,
    onGeneratePrep: () => {},
    prepAsYouGoPlan: overrides.prepAsYouGoPlan ?? buildPrepAsYouGoPlan(effectivePrepTasks, activeSteps),
    ingredientBowls: new Map(),
    bowlByLetter: new Map(),
    checkedPrep: {},
    checkedSteps: {},
    timers: {},
    onTogglePrepTask: () => {},
    onToggleStep: () => {},
    onToggleTimer: () => {},
    onResetTimer: () => {},
    onDismissRingingTimer: () => {},
    ...overrides,
  };
}

export function renderCookStepsStage(overrides: Partial<CookStepsProps> = {}) {
  return render(
    <MantineProvider theme={theme}>
      <CookStepsStage {...makeCookStepsStageProps(overrides)} />
    </MantineProvider>
  );
}
