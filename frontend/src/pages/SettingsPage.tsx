import { useCallback, useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { Bot, Globe, MessageSquare, Server, Sparkles } from 'lucide-react';
import { api } from '../api/client';
import { queryKeys } from '../api/queryClient';
import { ContainerEnvironmentCard, MobileShareCard } from '../components/settings/MobileShareCard';
import {
  AnthropicPanel, buildSettingsPayload, ChatGPTPanel, DEFAULT_SETTINGS_FORM, GeminiPanel, OllamaPanel,
  OpenAIPanel, toFormValues, toOrigin, WhisperSection, type SettingsFormValues,
} from '../components/settings/ProviderSettingsPanels';
import { RecipeBackfillSection } from '../components/settings/RecipeBackfillSection';
import { Alert, Button, Card } from '../components/ui';
import { useProviderTest } from '../hooks/useProviderTest';
import type {
  AnthropicModelInfo, GeminiModelInfo, OllamaModelInfo, OpenAIModelInfo, SettingsOut,
} from '../types/recipe';
import { OPENAI_OFFICIAL_BASE_URL, resolveOpenAITabSwitch, type ProviderTabId } from '../utils/audioTranscriptionStatus';
import { errMsg } from '../utils/recipeHelpers';

const PROVIDER_TABS = [
  { id: 'gemini', label: 'Gemini', icon: Sparkles },
  { id: 'anthropic', label: 'Claude', icon: Bot },
  { id: 'chatgpt', label: 'ChatGPT', icon: MessageSquare },
  { id: 'ollama', label: 'Ollama', icon: Server },
  { id: 'openai_compatible', label: 'OpenAI API', icon: Globe },
] as const;

type ClearKeyTarget = 'gemini_api_key' | 'openai_api_key' | 'anthropic_api_key' | 'whisper_api_key';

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

export function SettingsPage() {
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

  const mountedRef = useRef(true);
  const hydratedAtRef = useRef(0);
  const toastTimerRef = useRef<number | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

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

  const settingsQuery = useQuery({
    queryKey: queryKeys.settings,
    queryFn: ({ signal }) => api.getSettings(signal),
  });
  const settings = settingsQuery.data ?? null;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const hasSettings = Boolean(settings);

  useEffect(() => {
    if (!settings || settingsQuery.dataUpdatedAt === hydratedAtRef.current) return;
    if (hydratedAtRef.current !== 0 && formState.isDirty) return;
    hydratedAtRef.current = settingsQuery.dataUpdatedAt;
    reset(toFormValues(settings));
  }, [settings, settingsQuery.dataUpdatedAt, formState.isDirty, reset]);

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

  const shouldRefreshProvider = (prev: SettingsOut | undefined, updated: SettingsOut, formData: SettingsFormValues): boolean => {
    const switched = !prev || prev.llm_provider !== updated.llm_provider;
    if (updated.llm_provider === 'ollama') return switched || prev.ollama_base_url !== updated.ollama_base_url;
    if (updated.llm_provider === 'gemini') return updated.gemini_api_key_set && (switched || Boolean(formData.geminiApiKeyInput.trim()) || geminiTest.items.length === 0);
    if (updated.llm_provider === 'anthropic') return updated.anthropic_api_key_set && (switched || Boolean(formData.anthropicApiKeyInput.trim()) || anthropicTest.items.length === 0);
    return switched || prev.openai_base_url !== updated.openai_base_url || Boolean(formData.openaiApiKeyInput.trim()) || openaiTest.items.length === 0;
  };

  const refreshActiveProviderAfterSave = (prev: SettingsOut | undefined, updated: SettingsOut, formData: SettingsFormValues) => {
    if (shouldRefreshProvider(prev, updated, formData)) {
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
    onError: (err) => { if (mountedRef.current) setSaveError(errMsg(err, 'Failed to clear API key.')); },
  });

  const saveMutation = useMutation({
    mutationFn: (formData: SettingsFormValues) => api.updateSettings(buildSettingsPayload(formData)),
    onSuccess: (updated, formData) => {
      const prev = queryClient.getQueryData<SettingsOut>(queryKeys.settings);
      queryClient.setQueryData(queryKeys.settings, updated);
      void queryClient.invalidateQueries({ queryKey: queryKeys.health });
      if (!mountedRef.current) return;
      hydratedAtRef.current = queryClient.getQueryState(queryKeys.settings)?.dataUpdatedAt ?? 0;
      reset(toFormValues(updated));
      setSavedToast(true);
      refreshActiveProviderAfterSave(prev, updated, formData);
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = window.setTimeout(() => mountedRef.current && setSavedToast(false), 3000);
    },
    onError: (err) => { if (mountedRef.current) setSaveError(errMsg(err, 'Failed to save settings.')); },
  });

  const saving = saveMutation.isPending || clearKeyMutation.isPending;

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

  const displayError = saveError ?? (settingsQuery.error ? errMsg(settingsQuery.error, 'Failed to load settings.') : null);

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div>
        <h1 className="font-display text-3xl font-semibold text-ink">Settings</h1>
        <p className="mt-1 text-sm text-ink-muted">
          Switch live between cloud AI providers (Gemini, Claude, ChatGPT, OpenRouter, Groq) and local LLMs (Ollama, LM Studio, vLLM, llama.cpp) without restarting.
        </p>
      </div>

      <Card padding="lg">
        <form onSubmit={onSave} className="space-y-5">
          <div className="space-y-3 border-b border-border-warm pb-4">
            <div className="flex items-center gap-2">
              <Sparkles className="h-5 w-5 text-terracotta" aria-hidden="true" />
              <h2 id="ai-provider-heading" className="font-display text-lg font-semibold text-ink">AI Provider</h2>
            </div>
            <div role="group" aria-labelledby="ai-provider-heading" className="grid grid-cols-2 gap-1.5 rounded-xl border border-border-warm bg-cream p-1 sm:grid-cols-5">
              {PROVIDER_TABS.map(({ id: pId, label, icon: Icon }) => (
                <button
                  key={pId}
                  type="button"
                  aria-pressed={values.providerTab === pId}
                  disabled={saving || settings === null}
                  onClick={() => handleSelectProvider(pId)}
                  className={`flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-semibold transition disabled:opacity-50 ${
                    values.providerTab === pId ? 'bg-ink text-white shadow-xs' : 'text-ink-muted hover:text-ink'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span className="truncate">{label}</span>
                </button>
              ))}
            </div>
          </div>

          {displayError && <Alert tone="error" size="sm">{displayError}</Alert>}

          {values.providerTab === 'gemini' && (
            <GeminiPanel
              values={values} register={register} setValue={setValue} saving={saving}
              keySet={Boolean(settings?.gemini_api_key_set)} testing={geminiTest.testing}
              status={geminiTest.status} items={geminiTest.items}
              onTest={() => void testGeminiConnection(values.geminiApiKeyInput)}
              onClearKey={() => !saving && clearKeyMutation.mutate('gemini_api_key')}
            />
          )}

          {values.providerTab === 'anthropic' && (
            <AnthropicPanel
              values={values} register={register} setValue={setValue} saving={saving}
              keySet={Boolean(settings?.anthropic_api_key_set)} testing={anthropicTest.testing}
              status={anthropicTest.status} items={anthropicTest.items}
              onTest={() => void testAnthropicConnection(values.anthropicApiKeyInput)}
              onClearKey={() => !saving && clearKeyMutation.mutate('anthropic_api_key')}
            />
          )}

          {values.providerTab === 'chatgpt' && (
            <ChatGPTPanel
              values={values} register={register} setValue={setValue} saving={saving}
              openaiApiKeySet={Boolean(settings?.openai_api_key_set)} savedOpenaiBaseUrl={settings?.openai_base_url}
              testing={openaiTest.testing} status={openaiTest.status} items={openaiTest.items}
              onTest={() => void testOpenAIConnection(OPENAI_OFFICIAL_BASE_URL, values.openaiApiKeyInput)}
              onClearKey={() => !saving && clearKeyMutation.mutate('openai_api_key')}
            />
          )}

          {values.providerTab === 'ollama' && (
            <OllamaPanel
              values={values} register={register} setValue={setValue} saving={saving}
              testing={ollamaTest.testing} status={ollamaTest.status} items={ollamaTest.items}
              onTest={() => void loadModels(values.baseUrl.trim())}
            />
          )}

          {values.providerTab === 'openai_compatible' && (
            <OpenAIPanel
              values={values} register={register} setValue={setValue} saving={saving}
              openaiApiKeySet={Boolean(settings?.openai_api_key_set)} savedOpenaiBaseUrl={settings?.openai_base_url}
              testing={openaiTest.testing} status={openaiTest.status} items={openaiTest.items}
              onResetTest={openaiTest.reset}
              onTest={() => void testOpenAIConnection(values.openaiBaseUrl, values.openaiApiKeyInput)}
              onClearKey={() => !saving && clearKeyMutation.mutate('openai_api_key')}
            />
          )}

          <WhisperSection
            values={values} register={register} setValue={setValue} saving={saving} settings={settings}
            testing={whisperTest.testing} status={whisperTest.status} items={whisperTest.items}
            onResetTest={whisperTest.reset}
            onTest={() => testWhisperConnection(values.whisperBaseUrl, values.whisperApiKeyInput)}
            onClearKey={() => !saving && clearKeyMutation.mutate('whisper_api_key')}
          />

          <div className="flex items-center justify-between pt-2">
            {savedToast ? <span role="status" aria-live="polite" className="text-xs font-semibold text-emerald-700">Settings saved!</span> : <span />}
            <Button type="submit" variant="primary" size="cta" disabled={saving || settings === null}>
              {saving ? 'Saving...' : 'Save Settings'}
            </Button>
          </div>
        </form>
      </Card>

      <RecipeBackfillSection />
      <MobileShareCard />
      {settings && <ContainerEnvironmentCard settings={settings} />}
    </div>
  );
}
