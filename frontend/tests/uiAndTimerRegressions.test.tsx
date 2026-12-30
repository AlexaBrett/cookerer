import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MantineProvider } from '@mantine/core';
import { ModalsProvider, modals } from '@mantine/modals';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '../src/api/client';
import { ChatPanel, type ChatPanelProps } from '../src/components/ChatPanel';
import { CookModeView } from '../src/components/CookModeView';
import { CookChatDrawer } from '../src/components/cook/CookChatDrawer';
import { CookPrepStage } from '../src/components/cook/CookPrepStage';
import { CookStepsStage } from '../src/components/cook/CookStepsStage';
import { TimerPill } from '../src/components/cook/CustomTimersBar';
import { ImportSourceForm } from '../src/components/import/ImportSourceForm';
import { RecipeDetailLeftColumn } from '../src/components/recipe/RecipeDetailLeftColumn';
import { RecipeEditor } from '../src/components/RecipeEditor';
import { MobileShareCard } from '../src/components/settings/MobileShareCard';
import { confirmAction, ParityWarningBanner } from '../src/components/ui';
import { useKitchenTimers, useScreenWakeLock } from '../src/hooks/useKitchenTimer';
import { useProviderTest } from '../src/hooks/useProviderTest';
import { useStreamingChat } from '../src/hooks/useStreamingChat';
import { SettingsPage } from '../src/pages/SettingsPage';
import { theme } from '../src/theme';
import type { ChatMessageOut, RecipeData, RecipeDetailOut, SettingsOut, VersionDetailOut } from '../src/types/recipe';
import { buildPrepAsYouGoPlan, groupInlinePrepTasks, groupPrepTasksByBowl } from '../src/utils/prepBowls';
import { useMiseEnPlacePreference } from '../src/utils/prepModePreference';
import { groupIngredients } from '../src/utils/recipeHelpers';
import { makeCookStepsStageProps } from './renderCookStepsStage';

afterEach(() => {
  vi.useRealTimers();
});

const SAMPLE_RECIPE: RecipeData = {
  title: 'Tomato Pasta',
  description: '',
  servings: '2',
  prep_time_minutes: 10,
  cook_time_minutes: 15,
  tags: [],
  ingredients: [{ id: 'i1', item: 'pasta', amount: '200', unit: 'g', notes: '', group: '' }],
  prep_tasks: [],
  steps: [{ id: 's1', text: 'Boil pasta.', timer_minutes: 1 }],
  cookbook_steps: [],
  mode_sync_stale: '',
};

describe('useProviderTest', () => {
  it('populates items/status on success, clears on error, and resets cleanly', async () => {
    const { result } = renderHook(() => useProviderTest<string>('Fallback fail'));

    await act(async () => {
      await result.current.run(async () => ({ items: ['m1', 'm2'], message: 'Connected' }));
    });
    expect(result.current.items).toEqual(['m1', 'm2']);
    expect(result.current.status).toEqual({ ok: true, msg: 'Connected' });

    await act(async () => {
      await result.current.run(async () => { throw new Error('Bad key'); });
    });
    expect(result.current.items).toEqual([]);
    expect(result.current.status).toEqual({ ok: false, msg: 'Bad key' });

    act(() => result.current.reset());
    expect(result.current.status).toBeNull();
  });
});

describe('useKitchenTimers & useScreenWakeLock', () => {
  it('toggles, counts down to ringing, dismisses, and creates/removes custom timers', () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useKitchenTimers(SAMPLE_RECIPE.steps));

    act(() => result.current.toggleTimer('s1', 1));
    expect(result.current.runningTimerCount).toBe(1);

    act(() => { vi.advanceTimersByTime(61_000); });
    expect(result.current.ringingTimerCount).toBe(1);

    act(() => result.current.dismissAllRinging());
    expect(result.current.ringingTimerCount).toBe(0);

    let customId = '';
    act(() => { customId = result.current.startCustomTimer(30, 'Rest sauce'); });
    expect(result.current.customTimers).toHaveLength(1);
    act(() => result.current.removeCustomTimer(customId));
    expect(result.current.customTimers).toHaveLength(0);
  });

  it('refreshes untouched idle timer when timer_minutes changes on a preserved step ID without disturbing running timers', () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(
      ({ steps }) => useKitchenTimers(steps),
      {
        initialProps: {
          steps: [
            { id: 's_idle', text: 'Simmer', timer_minutes: 5 },
            { id: 's_run', text: 'Boil', timer_minutes: 10 },
          ],
        },
      }
    );
    expect(result.current.timers.s_idle.remainingSec).toBe(300);
    act(() => result.current.toggleTimer('s_run', 10));
    act(() => { vi.advanceTimersByTime(10_000); });
    const runningBefore = result.current.timers.s_run.remainingSec;

    rerender({
      steps: [
        { id: 's_idle', text: 'Simmer longer', timer_minutes: 12 },
        { id: 's_run', text: 'Boil longer', timer_minutes: 15 },
      ],
    });
    expect(result.current.timers.s_idle.remainingSec).toBe(720);
    expect(result.current.timers.s_run.endsAt).not.toBeNull();
    expect(result.current.timers.s_run.remainingSec).toBeLessThanOrEqual(runningBefore);
  });

  it('acquires wake lock on mount and releases on unmount', async () => {
    const prevDescriptor = Object.getOwnPropertyDescriptor(navigator, 'wakeLock');
    const release = vi.fn(async () => {});
    const request = vi.fn(async () => ({ release, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    Object.defineProperty(navigator, 'wakeLock', { value: { request }, configurable: true });
    try {
      const { result, unmount } = renderHook(() => useScreenWakeLock());
      await act(async () => { await Promise.resolve(); });
      expect(request).toHaveBeenCalledWith('screen');
      expect(result.current).toBe(true);

      unmount();
      await act(async () => { await Promise.resolve(); });
      expect(release).toHaveBeenCalled();
    } finally {
      if (prevDescriptor) Object.defineProperty(navigator, 'wakeLock', prevDescriptor);
      else delete (navigator as unknown as Record<string, unknown>).wakeLock;
    }
  });
});

describe('UI accessibility & busy-state regressions', () => {
  it('RecipeEditor disables all form inputs via fieldset while disabled prop is true', () => {
    render(
      <MantineProvider theme={theme}>
        <RecipeEditor initialData={SAMPLE_RECIPE} submitLabel="Save" disabled={true} onSubmit={() => {}} />
      </MantineProvider>
    );
    const titleInput = screen.getByLabelText(/Title/i) as HTMLInputElement;
    expect(titleInput.closest('fieldset')?.disabled).toBe(true);
    expect(screen.getByRole('button', { name: 'Save' }).hasAttribute('disabled')).toBe(true);
  });

  it('ParityWarningBanner and CookChatDrawer expose accessible close button labels', () => {
    render(
      <MantineProvider theme={theme}>
        <ParityWarningBanner notes={['Check salt']} onDismiss={() => {}} />
        <CookChatDrawer
          opened={true}
          modalOpen={false}
          contextStatusNote="Step 1"
          onSend={async () => {}}
          onStartTimer={() => {}}
          onClose={() => {}}
          chat={{
            messages: [], contextSummary: null, streamingText: '', isStreaming: false,
            error: null, onSend: async () => {}, onClear: () => {},
          }}
        />
      </MantineProvider>
    );
    expect(screen.getByRole('button', { name: 'Dismiss parity warning' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Close Chef Chat' })).toBeTruthy();
  });

  it('ChatPanel stays silent on initial history hydration & stream abort, and announces stream completions & update summaries', () => {
    const history: ChatMessageOut[] = [
      { id: 'u1', recipe_id: 'r1', version_id: 'v1', role: 'user', content: 'Hi', model_used: '', created_at: '2026-01-01T00:00:00Z' },
      { id: 'a1', recipe_id: 'r1', version_id: 'v1', role: 'assistant', content: 'Old history reply', model_used: 'm', created_at: '2026-01-01T00:00:01Z' },
    ];
    const renderPanel = (messages: ChatMessageOut[], isStreaming: boolean) => (
      <MantineProvider theme={theme}>
        <ChatPanel
          messages={messages} contextSummary={null} streamingText="" isStreaming={isStreaming}
          error={null} onSend={async () => {}} onClear={() => {}}
        />
      </MantineProvider>
    );

    const { container, rerender } = render(renderPanel([], false));
    const live = () => container.querySelector('[aria-live="polite"]')?.textContent ?? '';
    expect(live()).toBe('');

    // Async DB history hydration must not announce old assistant reply
    rerender(renderPanel(history, false));
    expect(live()).toBe('');

    // Stream start -> abort rolling back to old history must NOT re-announce old assistant reply
    rerender(renderPanel([...history, { ...history[0], id: 'temp-u2', content: 'Next' }], true));
    rerender(renderPanel(history, false));
    expect(live()).toBe('');

    // Real streamed completion announces new assistant reply
    const reply2: ChatMessageOut = { ...history[1], id: 'a2', content: 'Fresh streamed answer' };
    rerender(renderPanel([...history, { ...history[0], id: 'u2', content: 'Next' }], true));
    rerender(renderPanel([...history, { ...history[0], id: 'u2', content: 'Next' }, reply2], false));
    expect(live()).toBe('Fresh streamed answer');

    // Non-streaming update-summary message also announces
    const summary: ChatMessageOut = { ...history[1], id: 'update-summary-1', content: 'Applied garlic update' };
    rerender(renderPanel([...history, summary], false));
    expect(live()).toBe('Applied garlic update');
  });

  it('CookStepsStage and CookPrepStage disable Generate buttons while savingPrep is true', () => {
    render(
      <MantineProvider theme={theme}>
        <CookStepsStage
          {...makeCookStepsStageProps({
            ingredients: SAMPLE_RECIPE.ingredients,
            activeSteps: SAMPLE_RECIPE.steps,
            useCookbookProse: false,
            prepUnsaved: true,
            savePrepButton: <button type="button" disabled>Saving...</button>,
            canGeneratePrep: true,
            savingPrep: true,
          })}
        />
        <CookPrepStage
          prepPercent={0} prepError={null}
          savePrepButton={<button type="button" disabled>Saving...</button>}
          canGeneratePrep={true} generatingPrep={false} savingPrep={true} onGeneratePrep={() => {}}
          effectivePrepTasks={[]} prepBowlGroups={[]} hasBowls={false}
          checkedPrep={{}} checkedIngredients={{}} groupedIngredients={[]} ingredientBowls={new Map()}
          onTogglePrepTask={() => {}} onToggleBowlTasks={() => {}} onToggleIngredient={() => {}}
          onStartCookSteps={() => {}}
        />
      </MantineProvider>
    );
    expect(screen.getByRole('button', { name: /Plan Prep-as-You-Go with AI/i }).hasAttribute('disabled')).toBe(true);
    expect(screen.getByRole('button', { name: /Generate with AI/i }).hasAttribute('disabled')).toBe(true);
  });

  it('useMiseEnPlacePreference reads stored false synchronously on render 1 without flashing true', () => {
    window.localStorage.setItem('cookerer:mise-en-place-enabled', 'false');
    const seen: boolean[] = [];
    function Probe() {
      const [enabled] = useMiseEnPlacePreference();
      seen.push(enabled);
      return <span>{String(enabled)}</span>;
    }
    try {
      render(<Probe />);
      expect(seen[0]).toBe(false);
    } finally {
      window.localStorage.removeItem('cookerer:mise-en-place-enabled');
    }
  });

  it('real chunked SSE stream onDone announces live-region reply once with zero duplicate bubbles', async () => {
    const enc = new TextEncoder();
    const userMsg: ChatMessageOut = { id: 'u1', recipe_id: 'r1', version_id: 'v1', role: 'user', content: 'Hi', model_used: '', created_at: '2026-01-01T00:00:00Z' };
    const assistantMsg: ChatMessageOut = { id: 'a1', recipe_id: 'r1', version_id: 'v1', role: 'assistant', content: 'Streamed final answer', model_used: 'm', created_at: '2026-01-01T00:00:01Z' };

    let releaseEof!: () => void;
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        controller.enqueue(enc.encode(`data: ${JSON.stringify({ type: 'start', user_message: userMsg, context_summary: { active_version_number: 1, versions_count: 1, diffs_count: 0, notes_count: 0 } })}\n\n`));
        controller.enqueue(enc.encode(`data: ${JSON.stringify({ type: 'token', token: 'Streamed final answer' })}\n\n`));
        controller.enqueue(enc.encode(`data: ${JSON.stringify({ type: 'done', assistant_message: assistantMsg })}\n\n`));
        await new Promise<void>((r) => { releaseEof = r; });
        controller.close();
      },
      cancel() {
        releaseEof?.();
      },
    });
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(stream, { status: 200 }));

    function Harness() {
      const chat = useStreamingChat();
      return (
        <MantineProvider theme={theme}>
          <ChatPanel
            messages={chat.messages}
            contextSummary={chat.contextSummary}
            streamingText={chat.streamingText}
            streamingStatus={chat.streamingStatus}
            isStreaming={chat.isStreaming}
            error={chat.error}
            onSend={(msg) => chat.sendTurn('r1', 'v1', msg, (h, s) => api.streamChat('r1', { message: msg }, h, s))}
            onClear={() => {}}
          />
        </MantineProvider>
      );
    }

    const { container } = render(<Harness />);
    try {
      fireEvent.change(screen.getByLabelText('Message to Chef Chat'), { target: { value: 'Hi' } });
      fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

      await waitFor(() => {
        expect(container.querySelector('[aria-live="polite"]')?.textContent).toBe('Streamed final answer');
      });
      expect(within(screen.getByRole('log')).getAllByText('Streamed final answer')).toHaveLength(1);
    } finally {
      await act(async () => { releaseEof?.(); });
    }
  });

  it('ChatPanel shows live Gemini thought summaries while thinking, auto-collapses when answer arrives, and keeps a toggle on completion', () => {
    const userMsg: ChatMessageOut = { id: 'u1', recipe_id: 'r1', version_id: 'v1', role: 'user', content: 'Cream swap?', model_used: '', created_at: '2026-01-01T00:00:00Z' };
    const assistantMsg: ChatMessageOut = { id: 'a1', recipe_id: 'r1', version_id: 'v1', role: 'assistant', content: 'Use crème fraîche.', model_used: 'gemini-2.5-flash', created_at: '2026-01-01T00:00:01Z' };

    const renderState = (props: Partial<ChatPanelProps>) => (
      <MantineProvider theme={theme}>
        <ChatPanel
          messages={[userMsg]}
          contextSummary={null}
          streamingText=""
          streamingThought=""
          isStreaming={true}
          error={null}
          onSend={async () => {}}
          onClear={() => {}}
          {...props}
        />
      </MantineProvider>
    );

    // 1. Live thinking phase: thought summary is expanded and visible
    const { container, rerender } = render(renderState({ streamingThought: '**Evaluating cream swap**\nComparing fat ratios.' }));
    const thinkingBtn = screen.getByRole('button', { name: /Thinking\.\.\./i });
    expect(thinkingBtn.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText(/Comparing fat ratios\./i)).toBeTruthy();

    // 2. Answer starts streaming: thought panel auto-collapses to "Thought process"
    rerender(renderState({ streamingThought: '**Evaluating cream swap**\nComparing fat ratios.', streamingText: 'Use crème fraîche.' }));
    const collapsedBtn = screen.getByRole('button', { name: /Thought process/i });
    expect(collapsedBtn.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText(/Comparing fat ratios\./i)).toBeNull();
    expect(screen.getByText(/Use crème fraîche\./i)).toBeTruthy();

    // 3. Stream completes: thought summary stays accessible via collapsed toggle and is never spoken by aria-live
    rerender(renderState({
      messages: [userMsg, assistantMsg],
      isStreaming: false,
      streamingText: '',
      streamingThought: '',
      thoughtsByMessageId: { a1: '**Evaluating cream swap**\nComparing fat ratios.' },
    }));
    expect(container.querySelector('[aria-live="polite"]')?.textContent).toBe('Use crème fraîche.');
    const doneToggle = screen.getByRole('button', { name: /Thought process/i });
    expect(doneToggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(doneToggle);
    expect(doneToggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText(/Comparing fat ratios\./i)).toBeTruthy();
  });

  it('ImportSourceForm blocks form submit and disables inputs while parsing, keeping Skip AI clickable', () => {
    const onSubmit = vi.fn();
    const onSwitchManual = vi.fn();
    render(
      <MantineProvider theme={theme}>
        <ImportSourceForm
          mode="url"
          rawText=""
          pasteSourceUrl=""
          scrapeUrl="https://example.com/recipe"
          transcribeMode="auto"
          parsing={true}
          parseError={null}
          onChangeRawText={() => {}}
          onChangePasteSourceUrl={() => {}}
          onChangeScrapeUrl={() => {}}
          onChangeTranscribeMode={() => {}}
          onSwitchManual={onSwitchManual}
          onSubmit={onSubmit}
        />
      </MantineProvider>
    );

    const urlInput = screen.getByLabelText(/Recipe or Social Video URL/i) as HTMLInputElement;
    expect(urlInput.closest('fieldset')?.disabled).toBe(true);
    fireEvent.submit(urlInput.closest('form')!);
    expect(onSubmit).not.toHaveBeenCalled();

    const skipBtn = screen.getByRole('button', { name: /Skip AI & enter manually/i });
    expect(skipBtn.closest('fieldset')).toBeNull();
    fireEvent.click(skipBtn);
    expect(onSwitchManual).toHaveBeenCalledOnce();
  });

  it('ImportSourceForm renders live thinking summary and Cancel button while parsing', () => {
    const onCancel = vi.fn();
    render(
      <MantineProvider theme={theme}>
        <ImportSourceForm
          mode="paste"
          rawText="1 lb spaghetti, boil 9 min"
          pasteSourceUrl=""
          scrapeUrl=""
          transcribeMode="auto"
          parsing={true}
          parseStatus="Extracting ingredients, prep bowls & steps..."
          parseThought="**Parsing ingredients**\nFound spaghetti and boiling timer."
          parseError={null}
          onChangeRawText={() => {}}
          onChangePasteSourceUrl={() => {}}
          onChangeScrapeUrl={() => {}}
          onChangeTranscribeMode={() => {}}
          onSwitchManual={() => {}}
          onCancel={onCancel}
          onSubmit={() => {}}
        />
      </MantineProvider>
    );

    const toggle = screen.getByRole('button', { name: /Extracting ingredients, prep bowls & steps\.\.\./i });
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText(/Found spaghetti and boiling timer\./i)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /^Cancel$/i }));
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it('SettingsPage disables provider & whisper fields while loading and saving', async () => {
    const sampleSettings: SettingsOut = {
      llm_provider: 'ollama', ollama_base_url: 'http://localhost:11434', ollama_model: 'qwen',
      gemini_model: 'gemini-2.5-flash', gemini_api_key_set: false,
      openai_base_url: 'https://api.openai.com/v1', openai_model: 'gpt-4o-mini', openai_api_key_set: false,
      anthropic_model: 'claude-sonnet-4-5', anthropic_api_key_set: false,
      whisper_base_url: '', whisper_model: '', whisper_api_key_set: false,
      cookies_file_present: false, ytdlp_cookies_path: '/data/cookies.txt', database_path: '/data/cookerer.db',
      env_defaults: {
        llm_provider: 'ollama', ollama_base_url: 'http://localhost:11434', ollama_model: 'qwen',
        gemini_model: 'gemini-2.5-flash', openai_base_url: 'https://api.openai.com/v1',
        openai_model: 'gpt-4o-mini', anthropic_model: 'claude-sonnet-4-5',
        whisper_base_url: '', whisper_model: 'Systran/faster-whisper-small',
      },
    };
    let resolveLoad!: (s: SettingsOut) => void;
    let resolveSave!: (s: SettingsOut) => void;
    vi.spyOn(api, 'getSettings').mockImplementationOnce(() => new Promise((r) => { resolveLoad = r; }));
    vi.spyOn(api, 'listOllamaModels').mockResolvedValue({ base_url: 'http://localhost:11434', models: [] });
    vi.spyOn(api, 'updateSettings').mockImplementationOnce(() => new Promise((r) => { resolveSave = r; }));

    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false, gcTime: Infinity } },
    });
    try {
      render(
        <MantineProvider theme={theme}>
          <QueryClientProvider client={qc}>
            <SettingsPage />
          </QueryClientProvider>
        </MantineProvider>
      );

      const ollamaUrl = screen.getByLabelText(/Ollama Base URL/i) as HTMLInputElement;
      expect(ollamaUrl.closest('fieldset')?.disabled).toBe(true);

      await act(async () => { resolveLoad(sampleSettings); });
      await waitFor(() => expect(ollamaUrl.closest('fieldset')?.disabled).toBe(false));

      fireEvent.click(screen.getByRole('button', { name: /Save Settings/i }));
      await waitFor(() => expect(ollamaUrl.closest('fieldset')?.disabled).toBe(true));
      const savingBtn = screen.getByRole('button', { name: /Saving\.\.\./i });
      expect(savingBtn.getAttribute('aria-busy')).toBe('true');
      expect(savingBtn.hasAttribute('data-loading')).toBe(false);

      await act(async () => { resolveSave(sampleSettings); });
      await waitFor(() => expect(ollamaUrl.closest('fieldset')?.disabled).toBe(false));
    } finally {
      qc.clear();
    }
  });

  it('MobileShareCard shows fallback hint when clipboard write fails and clears error on retry', async () => {
    const prevClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    const writeText = vi.fn()
      .mockRejectedValueOnce(new Error('Permission denied'))
      .mockResolvedValueOnce(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    try {
      render(
        <MantineProvider theme={theme}>
          <MobileShareCard />
        </MantineProvider>
      );
      const copyBtn = screen.getByRole('button', { name: /^Copy$/i });
      fireEvent.click(copyBtn);
      await waitFor(() => expect(screen.getByText(/Clipboard unavailable/i)).toBeTruthy());

      fireEvent.click(copyBtn);
      await waitFor(() => expect(screen.getByRole('button', { name: /^Copied$/i })).toBeTruthy());
      expect(screen.queryByText(/Clipboard unavailable/i)).toBeNull();
    } finally {
      if (prevClipboard) Object.defineProperty(navigator, 'clipboard', prevClipboard);
      else delete (navigator as unknown as Record<string, unknown>).clipboard;
    }
  });

  it('MobileShareCard uses synchronous execCommand fallback on HTTP LAN and re-selects on repeat failure', async () => {
    const prevClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    const prevExec = Object.getOwnPropertyDescriptor(document, 'execCommand');
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
    const execSpy = vi.fn().mockReturnValueOnce(true).mockReturnValueOnce(false).mockReturnValueOnce(false);
    Object.defineProperty(document, 'execCommand', { value: execSpy, configurable: true });
    try {
      render(
        <MantineProvider theme={theme}>
          <MobileShareCard />
        </MantineProvider>
      );
      const input = screen.getByLabelText('Cookerer iOS Shortcut URL template') as HTMLInputElement;
      const selectSpy = vi.spyOn(input, 'select');

      fireEvent.click(screen.getByRole('button', { name: /^Copy$/i }));
      expect(execSpy).toHaveBeenCalledWith('copy');
      expect(screen.getByRole('button', { name: /^Copied$/i })).toBeTruthy();

      // Repeat clicks when copy fails re-select the input every time
      selectSpy.mockClear();
      fireEvent.click(screen.getByRole('button', { name: /^Copied$/i }));
      await waitFor(() => expect(screen.getByText(/Clipboard unavailable/i)).toBeTruthy());
      const selectsAfterFirstFail = selectSpy.mock.calls.length;
      expect(selectsAfterFirstFail).toBeGreaterThanOrEqual(1);

      fireEvent.click(screen.getByRole('button', { name: /^Copy$/i }));
      expect(selectSpy.mock.calls.length).toBeGreaterThan(selectsAfterFirstFail);
    } finally {
      if (prevClipboard) Object.defineProperty(navigator, 'clipboard', prevClipboard);
      else delete (navigator as unknown as Record<string, unknown>).clipboard;
      if (prevExec) Object.defineProperty(document, 'execCommand', prevExec);
      else delete (document as unknown as Record<string, unknown>).execCommand;
    }
  });

  it('confirmAction resolves true/false, resolves false on re-entrant open, and recovers after close', async () => {
    render(
      <MantineProvider theme={theme}>
        <ModalsProvider>
          <div />
        </ModalsProvider>
      </MantineProvider>
    );

    let firstPromise!: Promise<boolean>;
    let secondResult!: boolean;
    await act(async () => {
      firstPromise = confirmAction({ title: 'Delete recipe?', message: 'Cannot be undone.', confirmLabel: 'Delete', tone: 'danger' });
      secondResult = await confirmAction({ title: 'Duplicate?', message: 'Ignored.' });
    });
    expect(secondResult).toBe(false);

    const confirmBtn = await screen.findByRole('button', { name: 'Delete' });
    fireEvent.click(confirmBtn);
    expect(await firstPromise).toBe(true);

    // Subsequent open works cleanly after lock release
    let thirdPromise!: Promise<boolean>;
    await act(async () => {
      thirdPromise = confirmAction({ title: 'Discard changes?', message: 'Sure?', cancelLabel: 'Stay' });
    });
    const cancelBtn = await screen.findByRole('button', { name: 'Stay' });
    fireEvent.click(cancelBtn);
    expect(await thirdPromise).toBe(false);
  });

  it('ImportSourceForm and RecipeEditor keep busy progress labels visible (aria-busy, no data-loading)', () => {
    const { rerender } = render(
      <MantineProvider theme={theme}>
        <ImportSourceForm
          mode="url"
          rawText=""
          pasteSourceUrl=""
          scrapeUrl="https://www.instagram.com/reel/abc/"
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
    const extractBtn = screen.getByRole('button', { name: /Fetching Reel & extracting recipe\.\.\./i });
    expect(extractBtn.getAttribute('aria-busy')).toBe('true');
    expect(extractBtn.hasAttribute('data-loading')).toBe(false);
    expect((extractBtn as HTMLButtonElement).disabled).toBe(true);

    rerender(
      <MantineProvider theme={theme}>
        <RecipeEditor initialData={SAMPLE_RECIPE} submitLabel="Save Recipe" submitting={true} onSubmit={() => {}} />
      </MantineProvider>
    );
    const saveBtn = screen.getByRole('button', { name: /Saving\.\.\./i });
    expect(saveBtn.getAttribute('aria-busy')).toBe('true');
    expect(saveBtn.hasAttribute('data-loading')).toBe(false);
  });

  it('TimerPill gives primary Start/Pause/Silence button an accessible timer name', () => {
    render(
      <MantineProvider theme={theme}>
        <TimerPill
          id="s1"
          ariaPrefix="step 1"
          minutes={5}
          timer={{ remainingSec: 300, endsAt: null, finished: false, ringing: false }}
          onToggle={() => {}}
          onReset={() => {}}
          onDismissRinging={() => {}}
        />
      </MantineProvider>
    );
    expect(screen.getByRole('button', { name: 'Start step 1 timer' })).toBeTruthy();
  });

  it('useMiseEnPlacePreference preserves toggle across remounts when localStorage throws', () => {
    window.localStorage.removeItem('cookerer:mise-en-place-enabled');
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Quota exceeded', 'QuotaExceededError');
    });

    const first = renderHook(() => useMiseEnPlacePreference());
    expect(first.result.current[0]).toBe(true);
    act(() => { first.result.current[1](false); });
    expect(first.result.current[0]).toBe(false);
    first.unmount();

    // Remounting another route keeps the in-memory preference instead of flipping back to true
    const second = renderHook(() => useMiseEnPlacePreference());
    expect(second.result.current[0]).toBe(false);
  });

  it('confirmAction releases its lock if modals.openConfirmModal throws synchronously', async () => {
    render(
      <MantineProvider theme={theme}>
        <ModalsProvider>
          <div />
        </ModalsProvider>
      </MantineProvider>
    );

    const openSpy = vi.spyOn(modals, 'openConfirmModal').mockImplementationOnce(() => {
      throw new Error('modal store unavailable');
    });
    expect(await confirmAction({ title: 'Broken open', message: 'Throws' })).toBe(false);
    openSpy.mockRestore();

    // Lock must be released so the next confirmAction opens normally
    let nextPromise!: Promise<boolean>;
    await act(async () => {
      nextPromise = confirmAction({ title: 'After throw', message: 'Works again', confirmLabel: 'Confirm' });
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm' }));
    expect(await nextPromise).toBe(true);
  });

  it('CookModeView attaches flex-col to Modal.Content without leaking it onto .mantine-Modal-inner and restores focus on exit', async () => {
    const renderView = (open: boolean) => (
      <MantineProvider theme={theme}>
        <ModalsProvider>
          <button type="button">Launch Cook Mode</button>
          {open && (
            <CookModeView
              recipeTitle="Tomato Pasta"
              versionNumber={1}
              data={SAMPLE_RECIPE}
              scaleFactor={1}
              onScaleChange={() => {}}
              stage="cook"
              onStageChange={() => {}}
              miseEnPlaceEnabled={true}
              onToggleMiseEnPlace={() => {}}
              onClose={() => {}}
            />
          )}
        </ModalsProvider>
      </MantineProvider>
    );

    const view = render(renderView(false));
    const trigger = screen.getByRole('button', { name: 'Launch Cook Mode' });
    trigger.focus();
    expect(document.activeElement).toBe(trigger);

    view.rerender(renderView(true));

    const inner = document.querySelector('.mantine-Modal-inner');
    const content = document.querySelector('.mantine-Modal-content');
    expect(inner).not.toBeNull();
    expect(content).not.toBeNull();
    expect(inner?.classList.contains('flex-col')).toBe(false);
    expect(content?.classList.contains('flex-col')).toBe(true);

    // Move focus inside the modal, then unmount CookModeView -> focus returns to trigger button
    screen.getByRole('button', { name: 'Exit cook mode' }).focus();
    expect(document.activeElement).not.toBe(trigger);

    view.rerender(renderView(false));
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it('RecipeDetailLeftColumn renders Prepare First below Method and toggles its collapsible body', async () => {
    const recipeData: RecipeData = {
      ...SAMPLE_RECIPE,
      prep_tasks: [
        { id: 'p1', text: 'Mince 2 cloves garlic', bowl: 'Bowl A: Aromatics', ingredient_ids: [] },
      ],
    };
    const activeVer: VersionDetailOut = {
      id: 'v1',
      recipe_id: 'r1',
      version_number: 1,
      parent_version_id: null,
      label: 'Original',
      change_summary: '',
      created_at: '2026-01-01T00:00:00Z',
      data: recipeData,
      diff_from_parent: null,
    };
    const detail: RecipeDetailOut = {
      id: 'r1',
      title: recipeData.title,
      description: '',
      source_type: 'paste',
      source_url: null,
      source_raw: '',
      image_url: null,
      current_version_id: 'v1',
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
      active_version: activeVer,
      versions: [],
      notes: [],
    };
    const prepBowlData = groupPrepTasksByBowl(recipeData.prep_tasks);
    const prepAsYouGoPlan = buildPrepAsYouGoPlan(recipeData.prep_tasks, recipeData.steps);
    const onGeneratePrep = vi.fn();

    render(
      <MantineProvider theme={theme}>
        <RecipeDetailLeftColumn
          detail={detail}
          activeVer={activeVer}
          parentVer={null}
          safeSourceUrl={null}
          derived={{
            scaledData: recipeData,
            groupedIngredients: groupIngredients(recipeData.ingredients),
            prepBowlData,
            prepAsYouGoPlan,
            upfrontInlineGroups: groupInlinePrepTasks(prepAsYouGoPlan.upfrontTasks, prepAsYouGoPlan.bowlBadgeByTaskId),
          }}
          scale={{ factor: 1, onChange: () => {}, onDraft: () => {} }}
          view={{ miseEnPlaceEnabled: true, useCookbookProse: false, showInlineDiff: false, showRawSource: false, onToggleRawSource: () => {} }}
          actions={{
            thumbAction: null,
            generatingPrep: false,
            syncingModes: false,
            onSetActionError: () => {},
            onUploadPhoto: () => {},
            onFetchSourcePhoto: () => {},
            onFetchUrlPhoto: () => {},
            onRemovePhoto: () => {},
            onAbortThumbnail: () => {},
            onGeneratePrep,
            onSyncStaleMode: () => {},
            onOpenCookMode: () => {},
          }}
        />
      </MantineProvider>
    );

    const methodHeading = screen.getByRole('heading', { name: 'Method' });
    const prepHeading = screen.getByRole('heading', { name: /^Prepare First/ });
    expect(methodHeading.compareDocumentPosition(prepHeading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    const toggleButton = within(prepHeading).getByRole('button');
    expect(toggleButton.className).toContain('cursor-pointer');
    expect(toggleButton.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('Mince 2 cloves garlic')).toBeNull();

    fireEvent.click(toggleButton);
    expect(toggleButton.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('Mince 2 cloves garlic')).not.toBeNull();

    fireEvent.click(toggleButton);
    expect(toggleButton.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('Mince 2 cloves garlic')).toBeNull();

    expect(screen.queryByRole('menuitem', { name: "Something doesn't look right?" })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Prepare First options' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: "Something doesn't look right?" }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('How Prepare First generation works')).not.toBeNull();
    expect(onGeneratePrep).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Regenerate with AI' }));
    expect(onGeneratePrep).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(toggleButton.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('Mince 2 cloves garlic')).not.toBeNull();
  });
});
