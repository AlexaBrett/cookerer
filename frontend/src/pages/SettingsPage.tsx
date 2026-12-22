import { useCallback, useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { Alert, Button, Paper, SegmentedControl } from '@mantine/core';
import { Bot, Globe, MessageSquare, Server, Sparkles } from 'lucide-react';
import { api } from '../api/client';
import { queryKeys } from '../api/queryClient';
import { ContainerEnvironmentCard, MobileShareCard } from '../components/settings/MobileShareCard';
import {
  buildSettingsPayload, CloudApiKeyProviderPanel, DEFAULT_SETTINGS_FORM, OllamaPanel,
  OpenAIPanel, toFormValues, toOrigin, WhisperSection, type CloudProviderSpec, type SettingsFormValues,
} from '../components/settings/ProviderSettingsPanels';
import { RecipeBackfillSection } from '../components/settings/RecipeBackfillSection';
import { confirmAction } from '../components/ui';
import { useLatestRef } from '../hooks/useLatestRef';
import { useProviderTest } from '../hooks/useProviderTest';
import type {
  AnthropicModelInfo, GeminiModelInfo, OllamaModelInfo, OpenAIModelInfo, SettingsOut,
} from '../types/recipe';
import { OPENAI_OFFICIAL_BASE_URL, resolveOpenAITabSwitch, type ProviderTabId } from '../utils/audioTranscriptionStatus';
import { errMsg } from '../utils/recipeHelpers';

const PROVIDER_TABS = [
  { value: 'gemini', label: <span className="inline-flex items-center gap-1.5"><Sparkles className="h-3.5 w-3.5" aria-hidden="true" />Gemini</span> },
  { value: 'anthropic', label: <span className="inline-flex items-center gap-1.5"><Bot className="h-3.5 w-3.5" aria-hidden="true" />Claude</span> },
  { value: 'chatgpt', label: <span className="inline-flex items-center gap-1.5"><MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />ChatGPT</span> },
  { value: 'ollama', label: <span className="inline-flex items-center gap-1.5"><Server className="h-3.5 w-3.5" aria-hidden="true" />Ollama</span> },
  { value: 'openai_compatible', label: <span className="inline-flex items-center gap-1.5"><Globe className="h-3.5 w-3.5" aria-hidden="true" />OpenAI API</span> },
];

const GEMINI_SPEC: CloudProviderSpec = {
  keyFieldId: 'gemini-api-key', keyLabel: 'Gemini API Key', keyPlaceholder: 'AIza... (from Google AI Studio)',
  keyInputName: 'geminiApiKeyInput',
  keyHint: 'Stored server-side and never sent back to the browser. Includes built-in audio transcription for spoken Reels.',
  modelFieldId: 'gemini-model', modelLabel: 'Active Gemini Model', modelSelectAriaLabel: 'Select available Gemini model',
  modelName: 'geminiModel', modelPlaceholder: 'gemini-2.5-flash',
  connectHint: 'Enter your Gemini API key above and click Test & Load Models (or Save Settings).',
};

const ANTHROPIC_SPEC: CloudProviderSpec = {
  keyFieldId: 'anthropic-api-key', keyLabel: 'Anthropic API Key', keyPlaceholder: 'sk-ant-... (from console.anthropic.com)',
  keyInputName: 'anthropicApiKeyInput',
  keyHint: "Stored server-side and never sent back to the browser. Uses Anthropic's Messages API with structured tool output.",
  modelFieldId: 'anthropic-model', modelLabel: 'Active Claude Model', modelSelectAriaLabel: 'Select available Claude model',
  modelName: 'anthropicModel', modelPlaceholder: 'claude-sonnet-4-5',
  connectHint: 'Enter your Anthropic API key above and click Test & Load Models (or Save Settings).',
};

const CHATGPT_SPEC: CloudProviderSpec = {
  keyFieldId: 'chatgpt-api-key', keyLabel: 'OpenAI API Key', keyPlaceholder: 'sk-... (from platform.openai.com)',
  keyInputName: 'openaiApiKeyInput',
  keyHint: 'Stored server-side and never sent back to the browser. Includes built-in Whisper audio transcription for spoken Reels.',
  modelFieldId: 'chatgpt-model', modelLabel: 'Active ChatGPT Model', modelSelectAriaLabel: 'Select available ChatGPT model',
  modelName: 'openaiModel', modelPlaceholder: 'gpt-4o-mini',
  connectHint: 'Enter your OpenAI API key above and click Test & Load Models (or Save Settings).',
};

type ClearKeyTarget = 'gemini_api_key' | 'openai_api_key' | 'anthropic_api_key' | 'whisper_api_key';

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

interface ActiveProviderPanelProps {
  values: SettingsFormValues;
  settings: SettingsOut | null;
  register: ReturnType<typeof useForm<SettingsFormValues>>['register'];
  setValue: ReturnType<typeof useForm<SettingsFormValues>>['setValue'];
  saving: boolean;
  ollamaTest: ReturnType<typeof useProviderTest<OllamaModelInfo>>;
  geminiTest: ReturnType<typeof useProviderTest<GeminiModelInfo>>;
  openaiTest: ReturnType<typeof useProviderTest<OpenAIModelInfo>>;
  anthropicTest: ReturnType<typeof useProviderTest<AnthropicModelInfo>>;
  onLoadOllama: (url: string) => void;
  onTestGemini: (key?: string) => void;
  onTestAnthropic: (key?: string) => void;
  onTestOpenAI: (baseUrl: string, key?: string) => void;
  onRequestClearKey: (field: ClearKeyTarget) => void;
}

function ActiveProviderPanel({
  values, settings, register, setValue, saving, ollamaTest, geminiTest, openaiTest, anthropicTest,
  onLoadOllama, onTestGemini, onTestAnthropic, onTestOpenAI, onRequestClearKey,
}: ActiveProviderPanelProps) {
  if (values.providerTab === 'gemini') {
    return (
      <CloudApiKeyProviderPanel
        key="gemini"
        spec={GEMINI_SPEC} values={values} register={register} setValue={setValue} saving={saving}
        keySet={Boolean(settings?.gemini_api_key_set)} testing={geminiTest.testing} status={geminiTest.status}
        options={geminiTest.items.map((m) => ({ value: m.name, label: `${m.name}${m.display_name && m.display_name !== m.name ? ` (${m.display_name})` : ''}` }))}
        onTest={() => onTestGemini(values.geminiApiKeyInput)}
        onClearKey={() => onRequestClearKey('gemini_api_key')}
      />
    );
  }
  if (values.providerTab === 'anthropic') {
    return (
      <CloudApiKeyProviderPanel
        key="anthropic"
        spec={ANTHROPIC_SPEC} values={values} register={register} setValue={setValue} saving={saving}
        keySet={Boolean(settings?.anthropic_api_key_set)} testing={anthropicTest.testing} status={anthropicTest.status}
        options={anthropicTest.items.map((m) => ({ value: m.name, label: `${m.name}${m.display_name && m.display_name !== m.name ? ` (${m.display_name})` : ''}` }))}
        onTest={() => onTestAnthropic(values.anthropicApiKeyInput)}
        onClearKey={() => onRequestClearKey('anthropic_api_key')}
      />
    );
  }
  if (values.providerTab === 'chatgpt') {
    return (
      <CloudApiKeyProviderPanel
        key="chatgpt"
        spec={CHATGPT_SPEC} values={values} register={register} setValue={setValue} saving={saving}
        keySet={Boolean(settings?.openai_api_key_set) && toOrigin(settings?.openai_base_url) === toOrigin(OPENAI_OFFICIAL_BASE_URL)}
        testing={openaiTest.testing} status={openaiTest.status}
        options={openaiTest.items.map((m) => ({ value: m.name, label: `${m.name}${m.owned_by ? ` (${m.owned_by})` : ''}` }))}
        onTest={() => onTestOpenAI(OPENAI_OFFICIAL_BASE_URL, values.openaiApiKeyInput)}
        onClearKey={() => onRequestClearKey('openai_api_key')}
      />
    );
  }
  if (values.providerTab === 'ollama') {
    return (
      <OllamaPanel
        values={values} register={register} setValue={setValue} saving={saving}
        testing={ollamaTest.testing} status={ollamaTest.status} items={ollamaTest.items}
        onTest={() => onLoadOllama(values.baseUrl.trim())}
      />
    );
  }
  return (
    <OpenAIPanel
      values={values} register={register} setValue={setValue} saving={saving}
      openaiApiKeySet={Boolean(settings?.openai_api_key_set)} savedOpenaiBaseUrl={settings?.openai_base_url}
      testing={openaiTest.testing} status={openaiTest.status} items={openaiTest.items}
      onResetTest={openaiTest.reset}
      onTest={() => onTestOpenAI(values.openaiBaseUrl, values.openaiApiKeyInput)}
      onClearKey={() => onRequestClearKey('openai_api_key')}
    />
  );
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
  const settingsRef = useLatestRef(settings);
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
    if (!ok || !mountedRef.current || savingRef.current) return;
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

  const displayError = saveError ?? (settingsQuery.error ? errMsg(settingsQuery.error, 'Failed to load settings.') : null);

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div>
        <h1 className="font-display text-3xl font-semibold text-ink">Settings</h1>
        <p className="mt-1 text-sm text-ink-muted">
          Switch live between cloud AI providers (Gemini, Claude, ChatGPT, OpenRouter, Groq) and local LLMs (Ollama, LM Studio, vLLM, llama.cpp) without restarting.
        </p>
      </div>

      <Paper withBorder p="lg" className="border-border-warm">
        <form onSubmit={onSave} className="space-y-5">
          <div className="space-y-3 border-b border-border-warm pb-4">
            <div className="flex items-center gap-2">
              <Sparkles className="h-5 w-5 text-terracotta" aria-hidden="true" />
              <h2 id="ai-provider-heading" className="font-display text-lg font-semibold text-ink">AI Provider</h2>
            </div>
            <SegmentedControl
              fullWidth
              data={PROVIDER_TABS}
              value={values.providerTab}
              onChange={(v) => handleSelectProvider(v as ProviderTabId)}
              color="ink.9"
              disabled={saving || settings === null}
              aria-labelledby="ai-provider-heading"
            />
          </div>

          {displayError && <Alert color="red" role="alert" p="sm" className="text-xs">{displayError}</Alert>}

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

          <div className="flex items-center justify-between pt-2">
            {savedToast ? <span role="status" aria-live="polite" className="text-xs font-semibold text-emerald-700">Settings saved!</span> : <span />}
            <Button type="submit" size="md" loading={saving} disabled={settings === null}>
              {saving ? 'Saving...' : 'Save Settings'}
            </Button>
          </div>
        </form>
      </Paper>

      <RecipeBackfillSection />
      <MobileShareCard />
      {settings && <ContainerEnvironmentCard settings={settings} />}
    </div>
  );
}
