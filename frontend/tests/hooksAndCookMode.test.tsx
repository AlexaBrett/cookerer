import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { MantineProvider } from '@mantine/core';
import { describe, expect, it, vi } from 'vitest';
import { AssistantMessageActions } from '../src/components/chat/ChatActionCards';
import { CookStepsStage } from '../src/components/cook/CookStepsStage';
import { useCookPrepState } from '../src/components/cook/useCookSession';
import { ImportSourceForm } from '../src/components/import/ImportSourceForm';
import { RecipeScaleControls } from '../src/components/recipe/RecipeScaleControls';
import { useAbortableTask } from '../src/hooks/useAbortableTask';
import { useStreamingChat } from '../src/hooks/useStreamingChat';
import { theme } from '../src/theme';
import type { ChatMessageOut, RecipeData } from '../src/types/recipe';
import { makeCookStepsStageProps, renderCookStepsStage } from './renderCookStepsStage';

function makeRecipe(overrides: Partial<RecipeData> = {}): RecipeData {
  return {
    title: 'Pasta',
    description: '',
    servings: '2',
    prep_time_minutes: 10,
    cook_time_minutes: 15,
    tags: [],
    ingredients: [{ id: 'i1', item: 'pasta', amount: '200', unit: 'g', notes: '', group: '' }],
    prep_tasks: [],
    steps: [{ id: 's1', text: 'Boil pasta.', timer_minutes: 10 }],
    cookbook_steps: [{ id: 'cs1', text: 'Boil pasta in salted water.', timer_minutes: 10 }],
    mode_sync_stale: '',
    ...overrides,
  };
}

describe('useAbortableTask', () => {
  it('aborts superseded runs and ignores stale onFinally callbacks', async () => {
    const { result } = renderHook(() => useAbortableTask());
    let firstSignal: AbortSignal | undefined;
    let resolveFirst: ((v: string) => void) | undefined;
    const onFinallyFirst = vi.fn();

    let p1!: Promise<unknown>;
    act(() => {
      p1 = result.current.run(
        (sig) => {
          firstSignal = sig;
          return new Promise<string>((resolve) => { resolveFirst = resolve; });
        },
        { onFinally: onFinallyFirst }
      );
    });
    expect(result.current.running).toBe(true);

    let secondRes: unknown;
    await act(async () => {
      secondRes = await result.current.run(async () => 'fresh');
      resolveFirst?.('stale');
    });
    expect(firstSignal?.aborted).toBe(true);
    expect(await p1).toEqual({ aborted: true });
    expect(onFinallyFirst).not.toHaveBeenCalled();
    expect(secondRes).toEqual({ aborted: false, ok: true, value: 'fresh' });
    expect(result.current.running).toBe(false);
  });

  it('invokes onError/onFinally on failures, suppresses AbortError, and aborts on unmount', async () => {
    const { result, unmount } = renderHook(() => useAbortableTask());
    const onError = vi.fn();
    const onFinally = vi.fn();
    let errRes: unknown;
    await act(async () => {
      errRes = await result.current.run(async () => { throw new Error('boom'); }, { onError, onFinally });
    });
    expect(onError).toHaveBeenCalledOnce();
    expect(onFinally).toHaveBeenCalledOnce();
    expect(errRes).toMatchObject({ aborted: false, ok: false });

    const onAbortErr = vi.fn();
    let abortRes: unknown;
    await act(async () => {
      abortRes = await result.current.run(
        async () => { throw new DOMException('Aborted', 'AbortError'); },
        { onError: onAbortErr }
      );
    });
    expect(onAbortErr).not.toHaveBeenCalled();
    expect(abortRes).toEqual({ aborted: true });

    let unmountSignal: AbortSignal | undefined;
    act(() => {
      void result.current.run((sig) => {
        unmountSignal = sig;
        return new Promise<void>(() => {});
      });
    });
    unmount();
    expect(unmountSignal?.aborted).toBe(true);
  });
});

describe('useStreamingChat', () => {
  const confirmedUser: ChatMessageOut = {
    id: 'u1', recipe_id: 'r1', version_id: 'v1', role: 'user',
    content: 'Can I swap cream?', model_used: '', created_at: '2026-01-01T00:00:00Z',
  };
  const assistantMsg: ChatMessageOut = {
    id: 'a1', recipe_id: 'r1', version_id: 'v1', role: 'assistant',
    content: 'Use crème fraîche.', model_used: 'test', created_at: '2026-01-01T00:00:01Z',
  };

  it('commits optimistic user + streamed assistant messages on completion', async () => {
    const { result } = renderHook(() => useStreamingChat());
    const onDone = vi.fn();
    let completed = false;
    await act(async () => {
      completed = await result.current.sendTurn(
        'r1', 'v1', 'Can I swap cream?',
        async (handlers) => {
          handlers.onStart?.(confirmedUser, { active_version_number: 1, versions_count: 1, diffs_count: 0, notes_count: 0 });
          handlers.onStatus?.('Thinking...');
          handlers.onThought?.('Checking fat content ');
          handlers.onThought?.('of heavy cream.');
          handlers.onToken('Use crème ');
          handlers.onToken('fraîche.');
          handlers.onDone(assistantMsg);
        },
        onDone
      );
    });
    expect(completed).toBe(true);
    expect(result.current.isStreaming).toBe(false);
    expect(result.current.streamingThought).toBe('');
    expect(result.current.thoughtsByMessageId).toEqual({ a1: 'Checking fat content of heavy cream.' });
    expect(result.current.messages).toEqual([confirmedUser, assistantMsg]);
    expect(onDone).toHaveBeenCalledWith(assistantMsg, confirmedUser, expect.objectContaining({ active_version_number: 1 }));

    act(() => result.current.reset());
    expect(result.current.thoughtsByMessageId).toEqual({});
  });

  it('rolls back failed and aborted turns while keeping prior history intact', async () => {
    const { result } = renderHook(() => useStreamingChat());
    act(() => result.current.setMessages([confirmedUser, assistantMsg]));

    let failedCompleted = true;
    await act(async () => {
      failedCompleted = await result.current.sendTurn('r1', 'v1', 'Bad turn', async (handlers) => {
        handlers.onError('Provider offline');
      });
    });
    expect(failedCompleted).toBe(false);
    expect(result.current.error).toBe('Provider offline');
    expect(result.current.messages).toEqual([confirmedUser, assistantMsg]);

    let resolvePending!: () => void;
    let abortedPromise!: Promise<boolean>;
    act(() => {
      abortedPromise = result.current.sendTurn('r1', 'v1', 'Abort me', async (handlers) => {
        handlers.onToken('partial');
        await new Promise<void>((r) => { resolvePending = r; });
      });
    });
    expect(result.current.isStreaming).toBe(true);
    expect(result.current.messages).toHaveLength(3);

    await act(async () => {
      result.current.abort();
      resolvePending();
      await abortedPromise;
    });
    expect(result.current.isStreaming).toBe(false);
    expect(result.current.streamingText).toBe('');
    expect(result.current.messages).toEqual([confirmedUser, assistantMsg]);
  });
});

describe('CookStepsStage & useCookPrepState regressions', () => {
  it('CookStepsStage does not render a phantom green banner in Cookbook mode when savePrepButton is null', () => {
    const recipe = makeRecipe();
    renderCookStepsStage({
      ingredients: recipe.ingredients,
      activeSteps: recipe.cookbook_steps ?? [],
      useCookbookProse: true,
      prepUnsaved: false,
      savePrepButton: null,
    });

    expect(screen.queryByText(/Generated verified Cookbook prose/i)).toBeNull();
    expect(screen.getByText(/Boil pasta in salted water/i)).toBeTruthy();
  });

  it('CookStepsStage avoids contradictory "verified" wording when hasParityWarning is true', () => {
    const recipe = makeRecipe();
    renderCookStepsStage({
      ingredients: recipe.ingredients,
      activeSteps: recipe.cookbook_steps ?? [],
      useCookbookProse: true,
      prepUnsaved: true,
      hasParityWarning: true,
      savePrepButton: <button type="button">Save Prep</button>,
    });

    expect(screen.queryByText(/Generated verified Cookbook prose/i)).toBeNull();
    expect(screen.getByText(/review parity warnings above/i)).toBeTruthy();
  });

  it('CookStepsStage highlights the current step across rerenders and only toggles via explicit step checkboxes', () => {
    const recipe = makeRecipe();
    const steps = [
      { id: 's1', text: 'Boil salted water', timer_minutes: null },
      { id: 's2', text: 'Cook pasta until al dente', timer_minutes: 9 },
      { id: 's3', text: 'Toss with sauce and serve', timer_minutes: null },
    ];
    const onToggleStep = vi.fn();
    const baseProps = makeCookStepsStageProps({
      ingredients: recipe.ingredients,
      activeSteps: steps,
      onToggleStep,
    });
    const renderTree = (checkedSteps: Record<string, boolean>) => (
      <MantineProvider theme={theme}>
        <CookStepsStage {...baseProps} checkedSteps={checkedSteps} />
      </MantineProvider>
    );

    const { rerender } = render(renderTree({}));

    const step1Box = screen.getByRole('checkbox', { name: 'Step 1 done' });
    const step2Box = screen.getByRole('checkbox', { name: 'Step 2 done' });
    const step3Box = screen.getByRole('checkbox', { name: 'Step 3 done' });
    const step1DescId = step1Box.getAttribute('aria-describedby') ?? '';
    expect(step1Box.tagName).toBe('BUTTON');
    expect(step1Box.getAttribute('type')).toBe('button');
    expect(step1Box.getAttribute('aria-checked')).toBe('false');
    expect(document.getElementById(step1DescId)?.textContent).toBe('Boil salted water');
    expect(step1Box.closest('li')?.getAttribute('aria-current')).toBe('step');
    expect(step2Box.closest('li')?.getAttribute('aria-current')).toBeNull();
    expect(step3Box.closest('li')?.getAttribute('aria-current')).toBeNull();
    expect(screen.getAllByText('Current')).toHaveLength(1);

    // Tapping step text itself must NOT accidentally toggle the step
    fireEvent.click(screen.getByText('Boil salted water'));
    expect(onToggleStep).not.toHaveBeenCalled();

    // Tapping the explicit checkbox toggles the step
    fireEvent.click(step1Box);
    expect(onToggleStep).toHaveBeenCalledWith('s1');

    // Out-of-order completion keeps Step 1 highlighted as Current and preserves useId across memo rerender
    rerender(renderTree({ s2: true }));
    expect(screen.getByRole('checkbox', { name: 'Step 1 done' }).getAttribute('aria-describedby')).toBe(step1DescId);
    expect(screen.getByRole('checkbox', { name: 'Step 1 done' }).closest('li')?.getAttribute('aria-current')).toBe('step');
    expect(screen.getByRole('checkbox', { name: 'Step 2 done' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('checkbox', { name: 'Step 2 done' }).closest('li')?.getAttribute('aria-current')).toBeNull();
    expect(screen.getAllByText('Current')).toHaveLength(1);
    expect(screen.getAllByText('Done')).toHaveLength(1);

    // Checking Step 1 advances Current highlight in-place to Step 3
    rerender(renderTree({ s1: true, s2: true }));
    expect(screen.getByRole('checkbox', { name: 'Step 1 done' }).closest('li')?.getAttribute('aria-current')).toBeNull();
    expect(screen.getByRole('checkbox', { name: 'Step 3 done' }).closest('li')?.getAttribute('aria-current')).toBe('step');
    expect(screen.getAllByText('Done')).toHaveLength(2);
    expect(screen.getAllByText('Current')).toHaveLength(1);

    // Explicit false uncheck moves Current highlight back to Step 1
    rerender(renderTree({ s1: false, s2: true }));
    expect(screen.getByRole('checkbox', { name: 'Step 1 done' }).closest('li')?.getAttribute('aria-current')).toBe('step');
    expect(screen.getByRole('checkbox', { name: 'Step 3 done' }).closest('li')?.getAttribute('aria-current')).toBeNull();

    // When all steps are done, no Current badge or aria-current remains
    rerender(renderTree({ s1: true, s2: true, s3: true }));
    expect(screen.queryByText('Current')).toBeNull();
    expect(screen.getAllByText('Done')).toHaveLength(3);
    expect(screen.getByRole('checkbox', { name: 'Step 3 done' }).closest('li')?.getAttribute('aria-current')).toBeNull();
  });

  it('ScaleNumberInput sets data-mantine-stop-propagation on dirty draft and clears it on Escape', () => {
    render(
      <MantineProvider theme={theme}>
        <RecipeScaleControls servings="4 servings" scaleFactor={1} onScaleChange={() => {}} />
      </MantineProvider>
    );

    const servingsInput = screen.getByLabelText('Target servings');
    expect(servingsInput.getAttribute('data-mantine-stop-propagation')).toBeNull();
    fireEvent.focus(servingsInput);
    fireEvent.change(servingsInput, { target: { value: 'abc' } });
    expect(servingsInput.getAttribute('data-mantine-stop-propagation')).toBe('true');
    fireEvent.keyDown(servingsInput, { key: 'Escape' });
    expect(servingsInput.getAttribute('data-mantine-stop-propagation')).toBeNull();
  });

  it('ImportSourceForm detects social Reel URLs embedded inside share captions', () => {
    render(
      <MantineProvider theme={theme}>
        <ImportSourceForm
          mode="url"
          rawText=""
          pasteSourceUrl=""
          scrapeUrl="Check out this pasta! https://www.instagram.com/reel/ABC123/"
          transcribeMode="auto"
          parsing={true}
          parseError={null}
          onChangeRawText={() => {}}
          onChangePasteSourceUrl={() => {}}
          onChangeScrapeUrl={() => {}}
          onChangeTranscribeMode={() => {}}
          onSwitchManual={() => {}}
          onSubmit={() => {}}
        />
      </MantineProvider>
    );

    expect(screen.getByText(/Fetching Reel & extracting recipe/i)).toBeTruthy();
  });

  it('SaveNoteActionCard guards rapid double-clicks and re-enables when removed from savedNoteContents', async () => {
    let resolveSave!: () => void;
    const onSaveNote = vi.fn(() => new Promise<void>((r) => { resolveSave = r; }));

    const renderActions = (saved: Set<string>) => (
      <MantineProvider theme={theme}>
        <AssistantMessageActions
          messageId="m1"
          activeVersionId="v1"
          timerActions={[]}
          noteAction="Add extra lemon zest"
          savedNoteContents={saved}
          activeSuggestion={null}
          activeVersionNumber={1}
          draftSuggestionTitle="Draft"
          draftSuggestionActionLabel="Draft"
          drafting={false}
          isStreaming={false}
          onSaveNote={onSaveNote}
        />
      </MantineProvider>
    );

    const { rerender } = render(renderActions(new Set()));

    const saveBtn = screen.getByRole('button', { name: /Save cook note to v1/i });
    fireEvent.click(saveBtn);
    fireEvent.click(saveBtn);
    expect(onSaveNote).toHaveBeenCalledTimes(1);

    await act(async () => { resolveSave(); });

    rerender(renderActions(new Set(['Add extra lemon zest'])));
    expect(screen.getByText(/Saved to v1 notes/i)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Save cook note/i })).toBeNull();

    rerender(renderActions(new Set()));
    expect(screen.getByRole('button', { name: /Save cook note to v1/i })).toBeTruthy();
  });

  it('useCookPrepState preserves saved prep tasks across stale v1 refetches and keeps parity warnings across own v1 -> v2 save', async () => {
    const initialV1 = makeRecipe();
    const generatedTask = { id: 'p1', text: 'Grate parmesan', ingredient_ids: [], bowl: 'Cheese', bowl_color: 'amber' as const };
    const generatedCookbook = [{ id: 'cs_gen', text: 'Boil pasta and fold in parmesan.', timer_minutes: 10 }];

    const onGenerate = vi.fn(async () => ({
      aborted: false as const,
      ok: true as const,
      value: {
        prep_tasks: [generatedTask],
        steps: initialV1.steps,
        cookbook_steps: generatedCookbook,
        parity_verified: false,
        parity_notes: ['Double-check salt timing in Cookbook view'],
      },
    }));
    const onSave = vi.fn(async () => {});

    const { result, rerender } = renderHook(
      ({ data, versionKey }: { data: RecipeData; versionKey: string }) =>
        useCookPrepState(data, versionKey, onGenerate, onSave),
      { initialProps: { data: initialV1, versionKey: 'ver_1' } }
    );

    await act(async () => {
      await result.current.handleGeneratePrep();
    });
    expect(result.current.prepUnsaved).toBe(true);
    expect(result.current.localPrepTasks).toEqual([generatedTask]);
    expect(result.current.prepParityWarning).toEqual(['Double-check salt timing in Cookbook view']);

    await act(async () => {
      await result.current.handleSavePrep();
    });
    expect(result.current.prepUnsaved).toBe(false);

    // Stale refetch arriving while still on ver_1 must NOT wipe saved localPrepTasks or parity warning
    rerender({ data: makeRecipe(), versionKey: 'ver_1' });
    expect(result.current.localPrepTasks).toEqual([generatedTask]);
    expect(result.current.prepParityWarning).toEqual(['Double-check salt timing in Cookbook view']);

    // When parent advances to ver_2 from this own save, new v2 data loads AND parity warning survives
    const savedV2 = makeRecipe({ prep_tasks: [generatedTask], cookbook_steps: generatedCookbook });
    rerender({ data: savedV2, versionKey: 'ver_2' });
    expect(result.current.localPrepTasks).toEqual([generatedTask]);
    expect(result.current.prepParityWarning).toEqual(['Double-check salt timing in Cookbook view']);

    // Navigating to an unrelated version (ver_3) clears the old parity warning
    rerender({ data: makeRecipe(), versionKey: 'ver_3' });
    expect(result.current.prepParityWarning).toBeNull();
  });
});
