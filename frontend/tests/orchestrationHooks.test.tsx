import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MantineProvider } from '@mantine/core';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { api } from '../src/api/client';
import { RecipeBackfillSection } from '../src/components/settings/RecipeBackfillSection';
import { useRecipeDetailActions } from '../src/hooks/useRecipeDetailActions';
import { useStreamingChat } from '../src/hooks/useStreamingChat';
import { useUpdateDraft } from '../src/hooks/useUpdateDraft';
import { theme } from '../src/theme';
import type { DraftVersionResponse, RecipeData, RecipeDetailOut, RecipeDiff, VersionDetailOut } from '../src/types/recipe';

const EMPTY_DIFF: RecipeDiff = {
  has_changes: true,
  metadata: [],
  tags: { added: [], removed: [] },
  ingredients: { added: [], removed: [], modified: [], reordered: false },
  prep_tasks: { added: [], removed: [], modified: [], reordered: false },
  steps: { added: [], removed: [], modified: [], reordered: false },
  stats: {
    ingredients_added: 0, ingredients_removed: 0, ingredients_modified: 0,
    prep_added: 0, prep_removed: 0, prep_modified: 0,
    steps_added: 0, steps_removed: 0, steps_modified: 0,
  },
};

function makeRecipeData(overrides: Partial<RecipeData> = {}): RecipeData {
  return {
    title: 'Tomato Pasta',
    description: '',
    servings: '2 servings',
    prep_time_minutes: 10,
    cook_time_minutes: 15,
    tags: [],
    ingredients: [{ id: 'ing_1', item: 'pasta', amount: '200', unit: 'g', notes: '', group: '' }],
    prep_tasks: [],
    steps: [{ id: 'step_1', text: 'Boil pasta.', timer_minutes: 10 }],
    cookbook_steps: [],
    mode_sync_stale: '',
    ...overrides,
  };
}

function makeVersion(overrides: Partial<VersionDetailOut> = {}): VersionDetailOut {
  return {
    id: 'ver_1',
    recipe_id: 'rec_1',
    version_number: 1,
    label: 'Original',
    parent_version_id: null,
    change_summary: 'Initial',
    data: makeRecipeData(),
    diff_from_parent: null,
    created_at: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

function makeRecipeDetail(dataOverrides: Partial<RecipeData> = {}): RecipeDetailOut {
  const active = makeVersion({ data: makeRecipeData(dataOverrides) });
  return {
    id: 'rec_1',
    title: active.data.title,
    description: '',
    source_url: 'https://example.com/pasta',
    source_type: 'url',
    source_raw: 'raw',
    image_url: null,
    current_version_id: active.id,
    created_at: active.created_at,
    updated_at: active.created_at,
    active_version: active,
    versions: [{
      id: active.id, recipe_id: 'rec_1', version_number: 1, label: active.label, parent_version_id: null,
      change_summary: active.change_summary, diff_stats: {}, notes_count: 0, created_at: active.created_at,
    }],
    notes: [],
  };
}

function makeQueryWrapper() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false, gcTime: Infinity } },
  });
  return ({ children }: { children: ReactNode }) => (
    <MantineProvider theme={theme}>
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    </MantineProvider>
  );
}

describe('useUpdateDraft orchestration', () => {
  const proposed = makeRecipeData({ title: 'Spicier Tomato Pasta' });
  const draftResp: DraftVersionResponse = {
    base_version_id: 'ver_1',
    base_version_number: 1,
    suggested_label: 'Spicier Batch',
    change_summary: 'Added chili flakes.',
    proposed_data: proposed,
    diff: EMPTY_DIFF,
    parity_verified: false,
    parity_notes: ['Double-check chili timing'],
  };

  it('applies AI draft, surfaces/dismisses parity warnings, and preserves user-customized labels', async () => {
    const activeVer = makeVersion();
    const setActionError = vi.fn();
    const onFocusChatTab = vi.fn();
    const draftSpy = vi.spyOn(api, 'draftNextVersion').mockResolvedValueOnce(draftResp);

    const { result } = renderHook(() => {
      const chat = useStreamingChat();
      const draft = useUpdateDraft({
        id: 'rec_1', activeVer, nextVersionNumber: 2, savingVersion: false,
        chat, setActionError, onFocusChatTab,
      });
      return { chat, draft };
    });

    await act(async () => { await result.current.draft.applyAiUpdate({ source: 'notes' }); });
    expect(draftSpy).toHaveBeenCalledOnce();
    expect(onFocusChatTab).toHaveBeenCalledOnce();
    expect(result.current.draft.draftSeedData?.title).toBe('Spicier Tomato Pasta');
    expect(result.current.draft.draftSeedLabel).toBe('Spicier Batch');
    expect(result.current.draft.draftParityWarning).toEqual(['Double-check chili timing']);
    expect(result.current.chat.messages).toHaveLength(1);

    act(() => result.current.draft.dismissDraftParityWarning());
    expect(result.current.draft.draftParityWarning).toBeNull();

    act(() => {
      result.current.draft.handleDraftChange({
        data: proposed, label: 'My Custom Title', changeSummary: 'Mine', isDirty: true,
      });
    });
    draftSpy.mockResolvedValueOnce({ ...draftResp, suggested_label: 'Should Not Overwrite', parity_verified: true, parity_notes: [] });
    await act(async () => {
      await result.current.draft.applyAiUpdate({ source: 'suggestion', customInstruction: 'More garlic' });
    });
    expect(result.current.draft.draftSeedLabel).toBe('My Custom Title');
  });

  it('rolls back pending replacement message and surfaces error when draft fails', async () => {
    const activeVer = makeVersion();
    const setActionError = vi.fn();
    vi.spyOn(api, 'draftNextVersion').mockRejectedValueOnce(new Error('Provider timeout'));

    const { result } = renderHook(() => {
      const chat = useStreamingChat();
      const draft = useUpdateDraft({
        id: 'rec_1', activeVer, nextVersionNumber: 2, savingVersion: false,
        chat, setActionError, onFocusChatTab: vi.fn(),
      });
      return { chat, draft };
    });

    act(() => {
      result.current.chat.setMessages([
        { id: 'pending-apply', recipe_id: 'rec_1', version_id: 'ver_1', role: 'assistant', content: 'Applying...', model_used: '', created_at: '2026-01-01T00:00:02Z' },
      ]);
    });
    await act(async () => {
      await result.current.draft.applyAiUpdate({ source: 'update_chat', customInstruction: 'Fail', replaceMessageId: 'pending-apply' });
    });
    expect(result.current.chat.messages.some((m) => m.id === 'pending-apply')).toBe(false);
    expect(setActionError).toHaveBeenCalledWith('Provider timeout');
  });

  it('auto-chains [[APPLY_DRAFT]] from sendUpdateChat into draftNextVersion and replaces pending message with summary', async () => {
    const activeVer = makeVersion();
    const proposed = makeRecipeData({ title: 'Extra Chili Pasta' });
    vi.spyOn(api, 'streamUpdateChat').mockImplementationOnce(async (_id, _payload, callbacks) => {
      callbacks.onDone?.({
        id: 'update-assistant-1',
        recipe_id: 'rec_1',
        version_id: 'ver_1',
        role: 'assistant',
        content: 'On it! [[APPLY_DRAFT: Add 1 tsp chili flakes]]',
        model_used: 'm',
        created_at: '2026-01-01T00:00:02Z',
      });
    });
    const draftSpy = vi.spyOn(api, 'draftNextVersion').mockResolvedValueOnce({
      base_version_id: 'ver_1',
      base_version_number: 1,
      proposed_data: proposed,
      suggested_label: 'Chili Boost',
      change_summary: 'Added 1 tsp chili flakes.',
      diff: EMPTY_DIFF,
      incremental_diff: null,
      parity_verified: true,
      parity_notes: [],
    });

    const { result } = renderHook(() => {
      const chat = useStreamingChat();
      const draft = useUpdateDraft({
        id: 'rec_1', activeVer, nextVersionNumber: 2, savingVersion: false,
        chat, setActionError: vi.fn(), onFocusChatTab: vi.fn(),
      });
      return { chat, draft };
    });

    await act(async () => {
      await result.current.draft.sendUpdateChat('Make it spicier');
    });

    await waitFor(() => expect(draftSpy).toHaveBeenCalledOnce());
    expect(draftSpy.mock.calls[0][1].instruction).toBe('Add 1 tsp chili flakes');
    await waitFor(() => expect(result.current.draft.draftSeedData?.title).toBe('Extra Chili Pasta'));
    expect(result.current.chat.messages.some((m) => m.id.startsWith('update-summary-'))).toBe(true);
    expect(result.current.chat.messages.some((m) => m.id === 'update-assistant-1')).toBe(false);
  });
});

describe('useRecipeDetailActions orchestration', () => {
  function setupActions() {
    const detail = makeRecipeDetail();
    const spies = {
      setViewedVersionId: vi.fn(),
      setActionError: vi.fn(),
      setParityWarning: vi.fn(),
      setShowInlineDiff: vi.fn(),
      setComparePair: vi.fn(),
      onDeletedRecipe: vi.fn(),
      onResetScale: vi.fn(),
    };
    const hook = renderHook(
      () => {
        const chat = useStreamingChat();
        const actions = useRecipeDetailActions({
          id: 'rec_1', detail, viewedVersionId: 'ver_1', scaleFactor: 1, chat, ...spies,
        });
        return { chat, actions };
      },
      { wrapper: makeQueryWrapper() }
    );
    return { detail, spies, ...hook };
  }

  it('guards in-flight clearChat against duplicate clicks', async () => {
    const { result } = setupActions();
    let resolveClear!: () => void;
    const clearSpy = vi.spyOn(api, 'clearChatHistory').mockImplementation(
      () => new Promise<void>((r) => { resolveClear = r; })
    );
    act(() => {
      result.current.chat.setMessages([
        { id: 'm1', recipe_id: 'rec_1', version_id: 'ver_1', role: 'user', content: 'Hi', model_used: '', created_at: '2026-01-01T00:00:00Z' },
      ]);
    });

    act(() => result.current.actions.handleClearChat());
    await waitFor(() => expect(result.current.actions.clearingChat).toBe(true));
    act(() => result.current.actions.handleClearChat());
    expect(clearSpy).toHaveBeenCalledTimes(1);

    await act(async () => { resolveClear(); });
    await waitFor(() => expect(result.current.chat.messages).toEqual([]));
  });

  it('updates viewedVersionId on prep save and surfaces parity warnings from AI prep generation', async () => {
    const { detail, spies, result } = setupActions();
    vi.spyOn(api, 'createVersion').mockResolvedValueOnce(makeVersion({ id: 'ver_2', version_number: 2, label: 'Prep Bowls' }));
    await act(async () => {
      await result.current.actions.handleSaveMiseEnPlaceTasks({
        prep_tasks: [{ id: 'p1', text: 'Chop herbs', ingredient_ids: [], bowl: 'Herbs' }],
      });
    });
    expect(spies.setViewedVersionId).toHaveBeenCalledWith('ver_2');

    vi.spyOn(api, 'generateMiseEnPlace').mockResolvedValueOnce({
      prep_tasks: [{ id: 'p1', text: 'Chop herbs', ingredient_ids: [], bowl: 'Herbs' }],
      steps: detail.active_version.data.steps,
      cookbook_steps: [{ id: 'cs1', text: 'Boil pasta and add herbs.', timer_minutes: 10 }],
      parity_verified: false,
      parity_notes: ['Check herb garnish timing'],
    });
    vi.spyOn(api, 'createVersion').mockResolvedValueOnce(makeVersion({ id: 'ver_3', version_number: 3 }));
    await act(async () => { await result.current.actions.handleGenerateAndSaveMiseEnPlace(); });
    expect(spies.setParityWarning).toHaveBeenCalledWith(['Check herb garnish timing']);
  });

  it('locks uploadThumbnail while busy and surfaces errors cleanly', async () => {
    const { spies, result } = setupActions();
    let rejectThumb!: (err: Error) => void;
    const uploadSpy = vi
      .spyOn(api, 'uploadRecipeThumbnail')
      .mockImplementation(() => new Promise<RecipeDetailOut>((_res, rej) => { rejectThumb = rej; }));
    const sampleFile = new File(['img'], 'photo.jpg', { type: 'image/jpeg' });
    act(() => { void result.current.actions.uploadThumbnail(sampleFile); });
    await waitFor(() => expect(result.current.actions.thumbAction).toBe('upload'));
    act(() => { void result.current.actions.uploadThumbnail(sampleFile); });
    expect(uploadSpy).toHaveBeenCalledTimes(1);

    await act(async () => { rejectThumb(new Error('Image too large')); });
    await waitFor(() => expect(result.current.actions.thumbAction).toBeNull());
    expect(spies.setActionError).toHaveBeenCalledWith('Image too large');
  });
});

describe('RecipeBackfillSection orchestration', () => {
  it('processes eligible recipes and aggregates parity warnings & per-recipe errors', async () => {
    const Wrapper = makeQueryWrapper();
    vi.spyOn(api, 'listRecipes').mockResolvedValueOnce([
      {
        id: 'r_gen', title: 'Chili', description: '', source_type: 'manual', image_url: null,
        current_version_id: 'ver_1', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
        current_version_number: 1, versions_count: 1, notes_count: 0, latest_rating: null,
        tags: [], prep_time_minutes: 10, cook_time_minutes: 30,
      },
      {
        id: 'r_fail', title: 'Risotto', description: '', source_type: 'manual', image_url: null,
        current_version_id: 'ver_1', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
        current_version_number: 1, versions_count: 1, notes_count: 0, latest_rating: null,
        tags: [], prep_time_minutes: 10, cook_time_minutes: 25,
      },
    ]);
    vi.spyOn(api, 'getRecipe').mockImplementation(async (recipeId) => {
      if (recipeId === 'r_fail') throw new Error('Backend 502');
      return makeRecipeDetail({ title: 'Chili' });
    });
    vi.spyOn(api, 'generateMiseEnPlace').mockResolvedValueOnce({
      prep_tasks: [{ id: 'p1', text: 'Dice onion', ingredient_ids: [], bowl: 'Onion' }],
      steps: [{ id: 's1', text: 'Fry onion (Bowl A).', timer_minutes: 5 }],
      cookbook_steps: [{ id: 'cs1', text: 'Dice and fry onion.', timer_minutes: 5 }],
      parity_verified: false,
      parity_notes: ['Check simmer lid'],
    });
    vi.spyOn(api, 'createVersion').mockResolvedValueOnce(makeVersion({ id: 'ver_2', version_number: 2 }));

    render(<Wrapper><RecipeBackfillSection /></Wrapper>);
    fireEvent.click(screen.getByRole('button', { name: /Update Existing Recipes/i }));

    await waitFor(() => expect(screen.getByText(/Done — Updated 1 recipe, 1 with parity warning, 1 failed\./i)).toBeTruthy());
    expect(screen.getByText(/Chili: saved with parity warning — Check simmer lid/i)).toBeTruthy();
    expect(screen.getByText(/Risotto: Backend 502/i)).toBeTruthy();
  });

  it('aborts an in-flight backfill cleanly when Cancel is clicked', async () => {
    const Wrapper = makeQueryWrapper();
    vi.spyOn(api, 'listRecipes').mockImplementationOnce(
      (_q, _t, sig) => new Promise((_res, rej) => {
        sig?.addEventListener('abort', () => rej(new DOMException('Aborted', 'AbortError')));
      })
    );

    render(<Wrapper><RecipeBackfillSection /></Wrapper>);
    fireEvent.click(screen.getByRole('button', { name: /Update Existing Recipes/i }));
    fireEvent.click(await screen.findByRole('button', { name: /^Cancel$/i }));
    await waitFor(() => expect(screen.getByText(/Cancelled — Updated 0 recipes\./i)).toBeTruthy());
  });
});
