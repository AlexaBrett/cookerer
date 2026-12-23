import { useCallback, useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { Alert, Button, Paper, SegmentedControl } from '@mantine/core';
import { useTimeout } from '@mantine/hooks';
import { Loader2, Sparkles } from 'lucide-react';
import { api } from '../api/client';
import { queryKeys } from '../api/queryClient';
import { ContainerEnvironmentCard, MobileShareCard } from '../components/settings/MobileShareCard';
import { ActiveProviderPanel, PROVIDER_TABS } from '../components/settings/ProviderSettingsPanels';
import type { ClearKeyTarget } from '../components/settings/ProviderSharedFields';
import { RecipeBackfillSection } from '../components/settings/RecipeBackfillSection';
import { WhisperSection } from '../components/settings/WhisperSection';
import { confirmAction } from '../components/ui';
import { useLatestRef } from '../hooks/useLatestRef';
import { useMountedRef } from '../hooks/useMountedRef';
import { useProviderTest } from '../hooks/useProviderTest';
import type {
  AnthropicModelInfo, GeminiModelInfo, OllamaModelInfo, OpenAIModelInfo, SettingsOut,
} from '../types/recipe';
import { OPENAI_OFFICIAL_BASE_URL, resolveOpenAITabSwitch, type ProviderTabId } from '../utils/audioTranscriptionStatus';
import { errMsg } from '../utils/recipeHelpers';
import {
  buildSettingsPayload, DEFAULT_SETTINGS_FORM, toFormValues, toOrigin, type SettingsFormValues,
} from '../utils/settingsForm';

const CLEAR_KEY_LABELS: Record<ClearKeyTarget, string> = {
  gemini_api_key: 'Google Gemini API key',
  anthropic_api_key: 'Anthropic API key',
  openai_api_key: 'OpenAI-compatible API key',
  whisper_api_key: 'Transcription API key',
};

function validateBeforeSave(formData: SettingsFormValues, settings: SettingsOut): string | null {
  if (formData.providerTab === 'gemini' && !settings.gemini_api_key_set && !formData.geminiApiKeyInput.trim()) {
    return 'Enter a Google Gemini API key before activating Gemini.';
  }
  if (formData.providerTab === 'anthropic' && !settings.anthropic_api_key_set && !formData.anthropicApiKeyInput.trim()) {
    return 'Enter an Anthropic API key before activating Claude.';
  }
  const savedIsOpenAI = settings.openai_api_key_set && toOrigin(settings.openai_base_url) === toOrigin(OPENAI_OFFICIAL_BASE_URL);
  if (formData.providerTab === 'chatgpt' && !savedIsOpenAI && !formData.openaiApiKeyInput.trim()) {
    return 'Enter an OpenAI API key before activating ChatGPT.';
  }
  return null;
}

function shouldRefreshProvider(
  prev: SettingsOut | undefined,
  updated: SettingsOut,
  formData: SettingsFormValues,
  modelCounts: { gemini: number; anthropic: number; openai: number }
): boolean {
  const switched = !prev || prev.llm_provider !== updated.llm_provider;
  if (updated.llm_provider === 'ollama') return switched || prev.ollama_base_url !== updated.ollama_base_url;
  if (updated.llm_provider === 'gemini') return updated.gemini_api_key_set && (switched || Boolean(formData.geminiApiKeyInput.trim()) || modelCounts.gemini === 0);
  if (updated.llm_provider === 'anthropic') return updated.anthropic_api_key_set && (switched || Boolean(formData.anthropicApiKeyInput.trim()) || modelCounts.anthropic === 0);
  return switched || prev.openai_base_url !== updated.openai_base_url || Boolean(formData.openaiApiKeyInput.trim()) || modelCounts.openai === 0;
}

function SettingsFormCard({
  settings,
  dataUpdatedAt,
  loadError,
}: {
  settings: SettingsOut | null;
  dataUpdatedAt: number;
  loadError: unknown;
}) {
  const queryClient = useQueryClient();
  const { register, handleSubmit, reset, setValue, watch, formState } = useForm<SettingsFormValues>({
    defaultValues: DEFAULT_SETTINGS_FORM,
  });
  const values = watch();

  const ollamaTest = useProviderTest<OllamaModelInfo>('Could not connect to Ollama.');
  const geminiTest = useProviderTest<GeminiModelInfo>('Could not connect to Gemini API.');
  const openaiTest = useProviderTest<OpenAIModelInfo>('Could not connect to OpenAI-compatible endpoint.');
  const anthropicTest = useProviderTest<AnthropicModelInfo>('Could not connect to Anthropic API.');
  const whisperTest = useProviderTest<string>('Could not connect to transcription server.');

  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedToast, setSavedToast] = useState(false);
  const { start: scheduleHideToast, clear: clearHideToast } = useTimeout(() => setSavedToast(false), 3000);
  const hydratedAtRef = useRef(0);
  const mountedRef = useMountedRef();

  const loadModels = useCallback(
    (url: string) =>
      ollamaTest.run(async (sig) => {
        const res = await api.listOllamaModels(url, sig);
        return { items: res.models, message: `Connected to ${res.base_url} — found ${res.models.length} model(s).` };
      }),
    [ollamaTest.run]
  );

  const testGeminiConnection = useCallback(
    (overrideKey?: string) =>
      geminiTest.run(async (sig) => {
        const res = await api.testGemini(overrideKey?.trim() || undefined, sig);
        return { items: res.models, message: `Connected to Google Gemini API — found ${res.models.length} model(s).` };
      }),
    [geminiTest.run]
  );

  const testOpenAIConnection = useCallback(
    (baseUrl: string, overrideKey?: string) =>
      openaiTest.run(async (sig) => {
        const res = await api.testOpenAI(
          { base_url: baseUrl.trim() || undefined, ...(overrideKey?.trim() ? { api_key: overrideKey.trim() } : {}) },
          sig
        );
        return { items: res.models, message: `Connected to ${res.base_url} — found ${res.models.length} model(s).` };
      }),
    [openaiTest.run]
  );

  const testAnthropicConnection = useCallback(
    (overrideKey?: string) =>
      anthropicTest.run(async (sig) => {
        const res = await api.testAnthropic(overrideKey?.trim() || undefined, sig);
        return { items: res.models, message: `Connected to Anthropic Claude API — found ${res.models.length} model(s).` };
      }),
    [anthropicTest.run]
  );

  const testWhisperConnection = useCallback(
    (url: string, overrideKey?: string) => {
      const cleaned = url.trim();
      if (!cleaned) { whisperTest.reset(); return; }
      void whisperTest.run(async (sig) => {
        const res = await api.testWhisper(
          { base_url: cleaned, ...(overrideKey?.trim() ? { api_key: overrideKey.trim() } : {}) },
          sig
        );
        return {
          items: res.models,
          message: res.models.length > 0 ? `Connected to ${res.base_url} — ${res.models.length} model(s) listed.` : `Connected to ${res.base_url}.`,
        };
      });
    },
    [whisperTest.run, whisperTest.reset]
  );

  const settingsRef = useLatestRef(settings);
  const hasSettings = Boolean(settings);

  useEffect(() => {
    if (!settings || dataUpdatedAt === hydratedAtRef.current) return;
    if (hydratedAtRef.current !== 0 && formState.isDirty) return;
    hydratedAtRef.current = dataUpdatedAt;
    reset(toFormValues(settings));
  }, [settings, dataUpdatedAt, formState.isDirty, reset]);

  useEffect(() => {
    const s = settingsRef.current;
    if (!hasSettings || !s) return;
    const active = s.llm_provider || 'ollama';
    if (active === 'gemini' && s.gemini_api_key_set) void testGeminiConnection();
    else if (active === 'anthropic' && s.anthropic_api_key_set) void testAnthropicConnection();
    else if (active === 'openai_compatible' && s.openai_base_url) void testOpenAIConnection(s.openai_base_url);
    else if (active === 'ollama') void loadModels(s.ollama_base_url);
    if (s.whisper_base_url) testWhisperConnection(s.whisper_base_url);
  }, [hasSettings, loadModels, testGeminiConnection, testOpenAIConnection, testAnthropicConnection, testWhisperConnection]);

  const refreshActiveProviderAfterSave = (prev: SettingsOut | undefined, updated: SettingsOut, formData: SettingsFormValues) => {
    const counts = { gemini: geminiTest.items.length, anthropic: anthropicTest.items.length, openai: openaiTest.items.length };
    if (shouldRefreshProvider(prev, updated, formData, counts)) {
      if (updated.llm_provider === 'ollama') void loadModels(updated.ollama_base_url);
      else if (updated.llm_provider === 'gemini') void testGeminiConnection();
      else if (updated.llm_provider === 'anthropic') void testAnthropicConnection();
      else void testOpenAIConnection(updated.openai_base_url);
    }
    if (!updated.whisper_base_url) whisperTest.reset();
    else if (prev?.whisper_base_url !== updated.whisper_base_url || Boolean(formData.whisperApiKeyInput.trim())) {
      testWhisperConnection(updated.whisper_base_url);
    }
  };

  const clearKeyMutation = useMutation({
    mutationFn: (field: ClearKeyTarget) => api.updateSettings({ [field]: '' }),
    onMutate: (field) => {
      setSaveError(null);
      ({
        gemini_api_key: geminiTest,
        anthropic_api_key: anthropicTest,
        openai_api_key: openaiTest,
        whisper_api_key: whisperTest,
      })[field].abort();
    },
    onSuccess: (updated, field) => {
      queryClient.setQueryData(queryKeys.settings, updated);
      hydratedAtRef.current = queryClient.getQueryState(queryKeys.settings)?.dataUpdatedAt ?? 0;
      void queryClient.invalidateQueries({ queryKey: queryKeys.health });
      if (!mountedRef.current) return;
      const map = {
        gemini_api_key: [geminiTest, 'geminiApiKeyInput'] as const,
        anthropic_api_key: [anthropicTest, 'anthropicApiKeyInput'] as const,
        openai_api_key: [openaiTest, 'openaiApiKeyInput'] as const,
        whisper_api_key: [whisperTest, 'whisperApiKeyInput'] as const,
      }[field];
      map[0].reset();
      setValue(map[1], '');
    },
    onError: (err) => setSaveError(errMsg(err, 'Failed to clear API key.')),
  });

  const saveMutation = useMutation({
    mutationFn: (formData: SettingsFormValues) => api.updateSettings(buildSettingsPayload(formData)),
    onSuccess: (updated, formData) => {
      const prev = queryClient.getQueryData<SettingsOut>(queryKeys.settings);
      queryClient.setQueryData(queryKeys.settings, updated);
      void queryClient.invalidateQueries({ queryKey: queryKeys.health });
      hydratedAtRef.current = queryClient.getQueryState(queryKeys.settings)?.dataUpdatedAt ?? 0;
      if (!mountedRef.current) return;
      reset(toFormValues(updated));
      setSavedToast(true);
      refreshActiveProviderAfterSave(prev, updated, formData);
      clearHideToast();
      scheduleHideToast();
    },
    onError: (err) => setSaveError(errMsg(err, 'Failed to save settings.')),
  });

  const saving = saveMutation.isPending || clearKeyMutation.isPending;

  const savingRef = useLatestRef(saving);

  const requestClearKey = async (field: ClearKeyTarget) => {
    if (savingRef.current) return;
    const label = field === 'openai_api_key' && values.providerTab === 'chatgpt'
      ? 'OpenAI API key'
      : CLEAR_KEY_LABELS[field];
    const ok = await confirmAction({
      title: 'Clear saved API key?',
      message: `Remove the saved ${label} from Cookerer?`,
      confirmLabel: 'Clear key',
      tone: 'danger',
    });
    if (!ok || savingRef.current) return;
    clearKeyMutation.mutate(field);
  };

  const handleSelectProvider = (tabId: ProviderTabId) => {
    if (tabId === values.providerTab) return;
    if (tabId !== 'ollama') ollamaTest.abort();
    if (tabId !== 'gemini') geminiTest.abort();
    if (tabId !== 'anthropic') anthropicTest.abort();
    if (tabId !== 'chatgpt' && tabId !== 'openai_compatible') openaiTest.abort();
    const openAISwitch = resolveOpenAITabSwitch({
      targetTab: tabId,
      currentBaseUrl: values.openaiBaseUrl,
      savedBaseUrl: settings?.openai_base_url,
      savedModel: settings?.openai_model,
    });
    if (openAISwitch) {
      openaiTest.reset();
      setValue('openaiApiKeyInput', '');
      setValue('openaiBaseUrl', openAISwitch.openaiBaseUrl, { shouldDirty: true });
      setValue('openaiModel', openAISwitch.openaiModel, { shouldDirty: true });
    }
    setSaveError(null);
    setValue('providerTab', tabId, { shouldDirty: true });
  };

  const onSave = handleSubmit((formData) => {
    if (saving || settings === null) return;
    const validationError = validateBeforeSave(formData, settings);
    if (validationError) { setSaveError(validationError); return; }
    setSaveError(null);
    setSavedToast(false);
    saveMutation.mutate(formData);
  });

  const displayError = saveError ?? (loadError ? errMsg(loadError, 'Failed to load settings.') : null);

  return (
    <Paper withBorder p="lg">
      <form onSubmit={onSave} className="space-y-5">
        <div className="space-y-3 border-b border-border-warm pb-4">
          <div className="flex items-center gap-2">
            <Sparkles className="h-5 w-5 text-terracotta" aria-hidden="true" />
            <h2 id="ai-provider-heading" className="font-display text-lg font-semibold text-ink">AI Provider</h2>
          </div>
          <div className="-mx-1 overflow-x-auto px-1">
            <SegmentedControl
              fullWidth
              data={PROVIDER_TABS}
              value={values.providerTab}
              onChange={(v) => handleSelectProvider(v as ProviderTabId)}
              color="ink.9"
              disabled={saving || settings === null}
              aria-labelledby="ai-provider-heading"
              classNames={{ root: 'min-w-max sm:min-w-0', label: 'px-2.5 sm:px-3' }}
            />
          </div>
        </div>

        {displayError && <Alert color="red" role="alert" p="sm" className="text-xs">{displayError}</Alert>}

        <fieldset disabled={saving || settings === null} className="min-w-0 space-y-5">
          <ActiveProviderPanel
            values={values} settings={settings} register={register} setValue={setValue} saving={saving}
            ollamaTest={ollamaTest} geminiTest={geminiTest} openaiTest={openaiTest} anthropicTest={anthropicTest}
            onLoadOllama={(url) => void loadModels(url)}
            onTestGemini={(key) => void testGeminiConnection(key)}
            onTestAnthropic={(key) => void testAnthropicConnection(key)}
            onTestOpenAI={(baseUrl, key) => void testOpenAIConnection(baseUrl, key)}
            onRequestClearKey={(field) => void requestClearKey(field)}
          />

          <WhisperSection
            values={values} register={register} setValue={setValue} saving={saving} settings={settings}
            testing={whisperTest.testing} status={whisperTest.status} items={whisperTest.items}
            onResetTest={whisperTest.reset}
            onTest={() => testWhisperConnection(values.whisperBaseUrl, values.whisperApiKeyInput)}
            onClearKey={() => void requestClearKey('whisper_api_key')}
          />
        </fieldset>

        <div className="flex items-center justify-between pt-2">
          {savedToast ? <span role="status" aria-live="polite" className="text-xs font-semibold text-emerald-700">Settings saved!</span> : <span />}
          <Button
            type="submit"
            size="md"
            disabled={saving || settings === null}
            aria-busy={saving || undefined}
            leftSection={saving ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : undefined}
          >
            {saving ? 'Saving...' : 'Save Settings'}
          </Button>
        </div>
      </form>
    </Paper>
  );
}

export function SettingsPage() {
  const settingsQuery = useQuery({
    queryKey: queryKeys.settings,
    queryFn: ({ signal }) => api.getSettings(signal),
  });
  const settings = settingsQuery.data ?? null;

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div>
        <h1 className="font-display text-3xl font-semibold text-ink">Settings</h1>
        <p className="mt-1 text-sm text-ink-muted">
          Switch live between cloud AI providers (Gemini, Claude, ChatGPT, OpenRouter, Groq) and local LLMs (Ollama, LM Studio, vLLM, llama.cpp) without restarting.
        </p>
      </div>

      <SettingsFormCard settings={settings} dataUpdatedAt={settingsQuery.dataUpdatedAt} loadError={settingsQuery.error} />
      <RecipeBackfillSection />
      <MobileShareCard />
      {settings && <ContainerEnvironmentCard settings={settings} />}
    </div>
  );
}
