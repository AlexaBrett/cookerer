import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useForm, type UseFormRegisterReturn } from 'react-hook-form';
import {
  Bot, Check, CheckCircle2, ChefHat, Copy, Database, Globe, KeyRound, Mic, RefreshCw,
  Server, Smartphone, Sparkles, Trash2, XCircle,
} from 'lucide-react';
import { api } from '../api/client';
import { queryKeys } from '../api/queryClient';
import {
  Alert, Badge, Button, Card, Field, INPUT_BASE_CLS, INPUT_CLS, MiseEnPlaceToggle, ProgressBar,
} from '../components/ui';
import { useProviderTest, type StatusMsg } from '../hooks/useProviderTest';
import type {
  AnthropicModelInfo, GeminiModelInfo, LLMProvider, OllamaModelInfo, OpenAIModelInfo, SettingsOut,
} from '../types/recipe';
import { hasStepBowlRefs } from '../utils/prepBowls';
import { useMiseEnPlacePreference } from '../utils/prepModePreference';
import { buildPrepVersionPayload, buildSyncVersionPayload, errMsg, isAbortError } from '../utils/recipeHelpers';

interface SettingsFormValues {
  provider: LLMProvider;
  baseUrl: string;
  model: string;
  geminiApiKeyInput: string;
  geminiModel: string;
  openaiBaseUrl: string;
  openaiApiKeyInput: string;
  openaiModel: string;
  anthropicApiKeyInput: string;
  anthropicModel: string;
  whisperBaseUrl: string;
  whisperModel: string;
}

const OPENAI_PRESETS = [
  { label: 'OpenAI', url: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  { label: 'OpenRouter', url: 'https://openrouter.ai/api/v1', model: 'anthropic/claude-sonnet-4.5' },
  { label: 'Groq', url: 'https://api.groq.com/openai/v1', model: 'llama-3.3-70b-versatile' },
  { label: 'DeepSeek', url: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  { label: 'Mistral', url: 'https://api.mistral.ai/v1', model: 'mistral-large-latest' },
  { label: 'xAI', url: 'https://api.x.ai/v1', model: 'grok-3-mini' },
  { label: 'LM Studio', url: 'http://192.168.1.50:1234/v1', model: '' },
  { label: 'vLLM', url: 'http://192.168.1.50:8000/v1', model: '' },
  { label: 'llama.cpp', url: 'http://192.168.1.50:8080/v1', model: '' },
] as const;

const toOrigin = (raw: string | undefined): string => {
  try {
    const u = new URL((raw ?? '').trim());
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.origin.toLowerCase() : '';
  } catch {
    return '';
  }
};

const toFormValues = (s: SettingsOut): SettingsFormValues => ({
  provider: s.llm_provider || 'ollama',
  baseUrl: s.ollama_base_url,
  model: s.ollama_model,
  geminiApiKeyInput: '',
  geminiModel: s.gemini_model || 'gemini-2.5-flash',
  openaiBaseUrl: s.openai_base_url || 'https://api.openai.com/v1',
  openaiApiKeyInput: '',
  openaiModel: s.openai_model || 'gpt-4o-mini',
  anthropicApiKeyInput: '',
  anthropicModel: s.anthropic_model || 'claude-sonnet-4-5',
  whisperBaseUrl: s.whisper_base_url || '',
  whisperModel: s.whisper_model || '',
});

function StatusBanner({ status }: { status: StatusMsg }) {
  if (!status) return null;
  return (
    <Alert tone={status.ok ? 'success' : 'error'} size="sm" live>
      <div className="flex items-start gap-2">
        {status.ok ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" /> : <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />}
        <span>{status.msg}</span>
      </div>
    </Alert>
  );
}

function ModelPickerField({
  id, label, selectAriaLabel, value, onSelectOption, registration, options, placeholder, required = false,
}: {
  id: string; label: string; selectAriaLabel: string; value: string;
  onSelectOption: (v: string) => void; registration: UseFormRegisterReturn;
  options: { value: string; label: string }[]; placeholder: string; required?: boolean;
}) {
  const known = options.some((o) => o.value === value);
  return (
    <Field label={label} htmlFor={id}>
      {options.length > 0 && (
        <select
          aria-label={selectAriaLabel}
          value={known ? value : '__custom__'}
          onChange={(e) => e.target.value !== '__custom__' && onSelectOption(e.target.value)}
          className="mb-2 w-full rounded-xl border border-[#E5DDD2] bg-white px-3.5 py-2.5 font-mono text-sm focus:border-[#C8553D] focus:outline-none"
        >
          {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          {!known && <option value="__custom__">Custom: {value.trim() || '(default)'}</option>}
        </select>
      )}
      <input id={id} type="text" placeholder={placeholder} className={`${INPUT_CLS} font-mono`} required={required} {...registration} />
    </Field>
  );
}

function ApiKeyRow({
  id, label, keySet, optional = false, placeholder, registration, saving, onClear, action, hint,
}: {
  id: string; label: string; keySet: boolean; optional?: boolean; placeholder: string;
  registration: UseFormRegisterReturn; saving: boolean; onClear: () => void; action?: ReactNode; hint: ReactNode;
}) {
  return (
    <div>
      <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
        <label htmlFor={id} className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-[#6B6056]">
          <KeyRound className="h-3.5 w-3.5 text-[#C8553D]" aria-hidden="true" /> {label}
          {optional && <span className="font-normal normal-case tracking-normal">(optional for local servers)</span>}
        </label>
        <div className="flex items-center gap-2">
          <Badge tone={keySet ? 'emerald' : optional ? 'neutral' : 'amber'}>{keySet ? 'API key saved' : 'No key saved'}</Badge>
          {keySet && (
            <Button variant="textDanger" size="xs" onClick={onClear} disabled={saving} icon={<Trash2 className="h-3 w-3" />}>
              Clear key
            </Button>
          )}
        </div>
      </div>
      <div className="flex flex-col gap-2 sm:flex-row">
        <input
          id={id} type="password" autoComplete="new-password" required={!optional && !keySet}
          placeholder={keySet ? 'Saved (enter a new key only to replace it)' : placeholder}
          className={`${INPUT_BASE_CLS} min-w-0 flex-1 px-3.5 py-2.5 font-mono text-sm`}
          {...registration}
        />
        {action}
      </div>
      <p className="mt-1.5 text-xs text-[#6B6056]">{hint}</p>
    </div>
  );
}

export function SettingsPage() {
  const queryClient = useQueryClient();
  const [miseEnPlaceEnabled, setMiseEnPlaceEnabled] = useMiseEnPlacePreference();

  const { register, handleSubmit, reset, setValue, watch, formState } = useForm<SettingsFormValues>({
    defaultValues: {
      provider: 'ollama', baseUrl: '', model: '', geminiApiKeyInput: '', geminiModel: 'gemini-2.5-flash',
      openaiBaseUrl: 'https://api.openai.com/v1', openaiApiKeyInput: '', openaiModel: 'gpt-4o-mini',
      anthropicApiKeyInput: '', anthropicModel: 'claude-sonnet-4-5', whisperBaseUrl: '', whisperModel: '',
    },
  });
  const values = watch();

  const ollamaTest = useProviderTest<OllamaModelInfo>('Could not connect to Ollama.');
  const geminiTest = useProviderTest<GeminiModelInfo>('Could not connect to Gemini API.');
  const openaiTest = useProviderTest<OpenAIModelInfo>('Could not connect to OpenAI-compatible endpoint.');
  const anthropicTest = useProviderTest<AnthropicModelInfo>('Could not connect to Anthropic API.');
  const whisperTest = useProviderTest<string>('Could not connect to Whisper server.');

  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedToast, setSavedToast] = useState(false);
  const [copiedShortcut, setCopiedShortcut] = useState(false);
  const [backfillIncludeUpdated, setBackfillIncludeUpdated] = useState(false);
  const [backfillState, setBackfillState] = useState<{
    running: boolean; total: number; processed: number; updated: number; skipped: number;
    currentTitle: string; errors: string[]; cancelled: boolean;
  } | null>(null);

  const mountedRef = useRef(true);
  const hydratedAtRef = useRef(0);
  const backfillAbortRef = useRef<AbortController | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const shortcutInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      backfillAbortRef.current?.abort();
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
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
    (url: string) => {
      const cleaned = url.trim();
      if (!cleaned) { whisperTest.reset(); return; }
      void whisperTest.run(async (sig) => {
        const res = await api.testWhisper(cleaned, sig);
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
  const geminiApiKeySet = Boolean(settings?.gemini_api_key_set);
  const openaiApiKeySet = Boolean(settings?.openai_api_key_set);
  const anthropicApiKeySet = Boolean(settings?.anthropic_api_key_set);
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
    if (active === 'gemini') { if (s.gemini_api_key_set) void testGeminiConnection(); }
    else if (active === 'anthropic') { if (s.anthropic_api_key_set) void testAnthropicConnection(); }
    else if (active === 'openai_compatible') { if (s.openai_base_url) void testOpenAIConnection(s.openai_base_url); }
    else void loadModels(s.ollama_base_url);
    if (s.whisper_base_url) testWhisperConnection(s.whisper_base_url);
  }, [hasSettings, loadModels, testGeminiConnection, testOpenAIConnection, testAnthropicConnection, testWhisperConnection]);

  type ClearKeyTarget = 'gemini_api_key' | 'openai_api_key' | 'anthropic_api_key';
  const clearKeyMutation = useMutation({
    mutationFn: (field: ClearKeyTarget) => api.updateSettings({ [field]: '' }),
    onMutate: (field) => {
      setSaveError(null);
      if (field === 'gemini_api_key') geminiTest.abort();
      else if (field === 'anthropic_api_key') anthropicTest.abort();
      else openaiTest.abort();
    },
    onSuccess: (updated, field) => {
      queryClient.setQueryData(queryKeys.settings, updated);
      hydratedAtRef.current = queryClient.getQueryState(queryKeys.settings)?.dataUpdatedAt ?? 0;
      void queryClient.invalidateQueries({ queryKey: queryKeys.health });
      if (!mountedRef.current) return;
      if (field === 'gemini_api_key') { geminiTest.reset(); setValue('geminiApiKeyInput', ''); }
      else if (field === 'anthropic_api_key') { anthropicTest.reset(); setValue('anthropicApiKeyInput', ''); }
      else { openaiTest.reset(); setValue('openaiApiKeyInput', ''); }
    },
    onError: (err) => { if (mountedRef.current) setSaveError(errMsg(err, 'Failed to clear API key.')); },
  });

  const saveMutation = useMutation({
    mutationFn: (formData: SettingsFormValues) =>
      api.updateSettings({
        llm_provider: formData.provider,
        whisper_base_url: formData.whisperBaseUrl.trim(),
        ...(formData.provider === 'ollama'
          ? {
              ...(formData.baseUrl.trim() ? { ollama_base_url: formData.baseUrl.trim() } : {}),
              ...(formData.model.trim() ? { ollama_model: formData.model.trim() } : {}),
            }
          : formData.provider === 'gemini'
            ? {
                ...(formData.geminiModel.trim() ? { gemini_model: formData.geminiModel.trim() } : {}),
                ...(formData.geminiApiKeyInput.trim() ? { gemini_api_key: formData.geminiApiKeyInput.trim() } : {}),
              }
            : formData.provider === 'anthropic'
              ? {
                  ...(formData.anthropicModel.trim() ? { anthropic_model: formData.anthropicModel.trim() } : {}),
                  ...(formData.anthropicApiKeyInput.trim() ? { anthropic_api_key: formData.anthropicApiKeyInput.trim() } : {}),
                }
              : {
                  ...(formData.openaiBaseUrl.trim() ? { openai_base_url: formData.openaiBaseUrl.trim() } : {}),
                  ...(formData.openaiModel.trim() ? { openai_model: formData.openaiModel.trim() } : {}),
                  ...(formData.openaiApiKeyInput.trim() ? { openai_api_key: formData.openaiApiKeyInput.trim() } : {}),
                }),
        ...(formData.whisperModel.trim() ? { whisper_model: formData.whisperModel.trim() } : {}),
      }),
    onSuccess: (updated, formData) => {
      const prev = queryClient.getQueryData<SettingsOut>(queryKeys.settings);
      const replacedGemini = formData.provider === 'gemini' && Boolean(formData.geminiApiKeyInput.trim());
      const replacedAnthropic = formData.provider === 'anthropic' && Boolean(formData.anthropicApiKeyInput.trim());
      const replacedOpenAI = formData.provider === 'openai_compatible' && Boolean(formData.openaiApiKeyInput.trim());
      queryClient.setQueryData(queryKeys.settings, updated);
      void queryClient.invalidateQueries({ queryKey: queryKeys.health });
      if (!mountedRef.current) return;
      hydratedAtRef.current = queryClient.getQueryState(queryKeys.settings)?.dataUpdatedAt ?? 0;
      reset(toFormValues(updated));
      setSavedToast(true);

      if (updated.llm_provider === 'ollama' && (!prev || prev.llm_provider !== 'ollama' || prev.ollama_base_url !== updated.ollama_base_url)) {
        void loadModels(updated.ollama_base_url);
      }
      if (updated.llm_provider === 'gemini' && updated.gemini_api_key_set && (!prev || prev.llm_provider !== 'gemini' || replacedGemini || geminiTest.items.length === 0)) {
        void testGeminiConnection();
      }
      if (updated.llm_provider === 'anthropic' && updated.anthropic_api_key_set && (!prev || prev.llm_provider !== 'anthropic' || replacedAnthropic || anthropicTest.items.length === 0)) {
        void testAnthropicConnection();
      }
      if (updated.llm_provider === 'openai_compatible' && (!prev || prev.llm_provider !== 'openai_compatible' || prev.openai_base_url !== updated.openai_base_url || replacedOpenAI || openaiTest.items.length === 0)) {
        void testOpenAIConnection(updated.openai_base_url);
      }
      if (!updated.whisper_base_url) whisperTest.reset();
      else if (prev?.whisper_base_url !== updated.whisper_base_url) testWhisperConnection(updated.whisper_base_url);

      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = window.setTimeout(() => mountedRef.current && setSavedToast(false), 3000);
    },
    onError: (err) => { if (mountedRef.current) setSaveError(errMsg(err, 'Failed to save settings.')); },
  });

  const saving = saveMutation.isPending || clearKeyMutation.isPending;

  const handleBackfillPrepBowls = async () => {
    if (backfillState?.running) return;
    backfillAbortRef.current?.abort();
    const controller = new AbortController();
    backfillAbortRef.current = controller;
    const isActive = () => !controller.signal.aborted && mountedRef.current && backfillAbortRef.current === controller;
    setBackfillState({ running: true, total: 0, processed: 0, updated: 0, skipped: 0, currentTitle: 'Loading recipes…', errors: [], cancelled: false });

    try {
      const recipes = await api.listRecipes('', '', controller.signal);
      if (!mountedRef.current || backfillAbortRef.current !== controller) return;
      if (controller.signal.aborted) {
        setBackfillState((prev) => (prev ? { ...prev, running: false, cancelled: true } : null));
        return;
      }

      let updated = 0;
      let skipped = 0;
      const errors: string[] = [];
      for (let idx = 0; idx < recipes.length; idx += 1) {
        if (!isActive()) break;
        const item = recipes[idx];
        setBackfillState({ running: true, total: recipes.length, processed: idx, updated, skipped, currentTitle: item.title, errors: [...errors], cancelled: false });
        try {
          const detail = await api.getRecipe(item.id, undefined, controller.signal);
          if (!isActive()) break;
          const { id: baseVerId, data: baseData } = detail.active_version;
          const hasBowlsAndRefs = baseData.prep_tasks.some((t) => Boolean(t.bowl?.trim())) && (baseData.steps.length === 0 || hasStepBowlRefs(baseData.steps));
          const hasCookbook = Boolean(baseData.cookbook_steps?.length);
          if (!backfillIncludeUpdated && hasBowlsAndRefs && hasCookbook && !baseData.mode_sync_stale) { skipped += 1; continue; }

          const syncSource =
            baseData.mode_sync_stale === 'mise_en_place' && hasCookbook ? ('cookbook' as const)
              : baseData.mode_sync_stale === 'cookbook' && hasBowlsAndRefs ? ('mise_en_place' as const) : null;

          if (syncSource) {
            const synced = await api.syncModes({ data: baseData, source_mode: syncSource }, controller.signal);
            if (!isActive()) break;
            await api.createVersion(item.id, buildSyncVersionPayload(baseVerId, syncSource, synced.data), controller.signal);
            updated += 1;
            continue;
          }

          const res = await api.generateMiseEnPlace(item.id, baseVerId, controller.signal);
          if (!isActive()) break;
          if (res.prep_tasks.length > 0 || res.cookbook_steps?.length) {
            await api.createVersion(item.id, buildPrepVersionPayload(baseVerId, baseData, res), controller.signal);
            updated += 1;
          } else {
            skipped += 1;
          }
        } catch (err) {
          if (controller.signal.aborted || isAbortError(err)) break;
          errors.push(`${item.title}: ${errMsg(err, 'Failed to update recipe.')}`);
        }
      }

      if (updated > 0) {
        void queryClient.invalidateQueries({ queryKey: queryKeys.recipesAll });
        void queryClient.invalidateQueries({ queryKey: queryKeys.recipeRoot });
        void queryClient.invalidateQueries({ queryKey: queryKeys.chatRoot });
      }
      if (mountedRef.current && backfillAbortRef.current === controller) {
        setBackfillState({
          running: false, total: recipes.length,
          processed: controller.signal.aborted ? updated + skipped + errors.length : recipes.length,
          updated, skipped, currentTitle: '', errors, cancelled: controller.signal.aborted,
        });
      }
    } catch (err) {
      if (!mountedRef.current || backfillAbortRef.current !== controller) return;
      if (controller.signal.aborted || isAbortError(err)) {
        setBackfillState((prev) => (prev ? { ...prev, running: false, cancelled: true } : null));
        return;
      }
      setBackfillState({ running: false, total: 0, processed: 0, updated: 0, skipped: 0, currentTitle: '', errors: [errMsg(err, 'Failed to load recipes.')], cancelled: false });
    }
  };

  const onSave = handleSubmit((formData) => {
    if (saving || settings === null) return;
    if (formData.provider === 'gemini' && !geminiApiKeySet && !formData.geminiApiKeyInput.trim()) {
      setSaveError('Enter a Google Gemini API key before activating Gemini.');
      return;
    }
    if (formData.provider === 'anthropic' && !anthropicApiKeySet && !formData.anthropicApiKeyInput.trim()) {
      setSaveError('Enter an Anthropic API key before activating Claude.');
      return;
    }
    setSaveError(null);
    setSavedToast(false);
    saveMutation.mutate(formData);
  });

  const shortcutUrlTemplate = `${window.location.origin}/import?text=`;

  const handleCopyShortcutUrl = async () => {
    let copied = false;
    try {
      if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(shortcutUrlTemplate); copied = true; }
    } catch { copied = false; }
    if (!copied && shortcutInputRef.current) {
      try { shortcutInputRef.current.focus(); shortcutInputRef.current.select(); copied = document.execCommand('copy'); } catch { copied = false; }
    }
    if (!mountedRef.current || !copied) return;
    setCopiedShortcut(true);
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => mountedRef.current && setCopiedShortcut(false), 2500);
  };

  const displayError = saveError ?? (settingsQuery.error ? errMsg(settingsQuery.error, 'Failed to load settings.') : null);
  const urlInputCls = `${INPUT_BASE_CLS} min-w-0 flex-1 px-3.5 py-2.5 font-mono text-sm`;
  const savedOpenaiOrigin = toOrigin(settings?.openai_base_url);
  const openaiOriginMatchesSaved = Boolean(savedOpenaiOrigin) && toOrigin(values.openaiBaseUrl) === savedOpenaiOrigin;
  const effectiveOpenaiKeySet = openaiApiKeySet && openaiOriginMatchesSaved;

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div>
        <h1 className="font-display text-3xl font-semibold text-[#1F1B18]">Settings</h1>
        <p className="mt-1 text-sm text-[#6B6056]">
          Switch live between local LLMs (Ollama, LM Studio, vLLM, llama.cpp) and cloud APIs (Gemini, Claude, OpenAI, OpenRouter, Groq) without restarting.
        </p>
      </div>

      <Card padding="lg">
        <form onSubmit={onSave} className="space-y-5">
          <div className="space-y-3 border-b border-[#E5DDD2] pb-4">
            <div className="flex items-center gap-2">
              <Sparkles className="h-5 w-5 text-[#C8553D]" />
              <h2 id="ai-provider-heading" className="font-display text-lg font-semibold text-[#1F1B18]">AI Provider</h2>
            </div>
            <div role="group" aria-labelledby="ai-provider-heading" className="grid grid-cols-2 gap-1.5 rounded-xl border border-[#E5DDD2] bg-[#FAF7F2] p-1 sm:grid-cols-4">
              {([
                { id: 'ollama', label: 'Ollama', icon: Server },
                { id: 'gemini', label: 'Gemini', icon: Sparkles },
                { id: 'anthropic', label: 'Claude', icon: Bot },
                { id: 'openai_compatible', label: 'OpenAI API', icon: Globe },
              ] as const).map(({ id: pId, label, icon: Icon }) => (
                <button
                  key={pId}
                  type="button"
                  aria-pressed={values.provider === pId}
                  disabled={saving || settings === null}
                  onClick={() => {
                    if (pId !== 'ollama') ollamaTest.abort();
                    if (pId !== 'gemini') geminiTest.abort();
                    if (pId !== 'anthropic') anthropicTest.abort();
                    if (pId !== 'openai_compatible') openaiTest.abort();
                    setSaveError(null);
                    setValue('provider', pId, { shouldDirty: true });
                  }}
                  className={`flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-semibold transition disabled:opacity-50 ${
                    values.provider === pId ? 'bg-[#1F1B18] text-white shadow-xs' : 'text-[#6B6056] hover:text-[#1F1B18]'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span className="truncate">{label}</span>
                </button>
              ))}
            </div>
          </div>

          {displayError && <Alert tone="error" size="sm">{displayError}</Alert>}

          {values.provider === 'ollama' && (
            <div key="ollama" className="space-y-4">
              <Field
                label="Ollama Base URL"
                htmlFor="ollama-base-url"
                hint={<>On Unraid: use your server LAN IP (e.g. <code className="font-mono">http://192.168.1.x:11434</code>) or container name (<code className="font-mono">http://ollama:11434</code>).</>}
              >
                <div className="flex flex-col gap-2 sm:flex-row">
                  <input id="ollama-base-url" type="url" placeholder="http://192.168.1.50:11434" className={urlInputCls} required {...register('baseUrl')} />
                  <Button variant="secondary" size="sm" onClick={() => void loadModels(values.baseUrl.trim())} disabled={ollamaTest.testing || saving || !values.baseUrl.trim()} icon={<RefreshCw className={`h-3.5 w-3.5 ${ollamaTest.testing ? 'animate-spin' : ''}`} />}>
                    Test &amp; Refresh
                  </Button>
                </div>
              </Field>
              <StatusBanner status={ollamaTest.status} />
              <ModelPickerField
                id="ollama-model" label="Active Ollama Model" selectAriaLabel="Select installed Ollama model"
                value={values.model} onSelectOption={(v) => setValue('model', v, { shouldDirty: true })} registration={register('model')}
                placeholder="qwen4:32b" required
                options={ollamaTest.items.map((m) => ({
                  value: m.name,
                  label: `${m.name}${m.parameter_size ? ` (${m.parameter_size})` : ''}${m.quantization_level ? ` · ${m.quantization_level}` : ''}`,
                }))}
              />
            </div>
          )}

          {values.provider === 'gemini' && (
            <div key="gemini" className="space-y-4">
              <ApiKeyRow
                id="gemini-api-key" label="Gemini API Key" keySet={geminiApiKeySet} saving={saving}
                placeholder="AIza... (from Google AI Studio)" registration={register('geminiApiKeyInput')}
                onClear={() => !saving && clearKeyMutation.mutate('gemini_api_key')}
                action={
                  <Button variant="secondary" size="sm" onClick={() => void testGeminiConnection(values.geminiApiKeyInput)} disabled={geminiTest.testing || saving || (!values.geminiApiKeyInput.trim() && !geminiApiKeySet)} icon={<RefreshCw className={`h-3.5 w-3.5 ${geminiTest.testing ? 'animate-spin' : ''}`} />}>
                    Test &amp; Load Models
                  </Button>
                }
                hint="Stored server-side and never sent back to the browser. Bonus: when Gemini is active and no Whisper server is set, spoken Instagram Reels are automatically transcribed via Gemini's native audio input."
              />
              <StatusBanner status={geminiTest.status} />
              <ModelPickerField
                id="gemini-model" label="Active Gemini Model" selectAriaLabel="Select available Gemini model"
                value={values.geminiModel} onSelectOption={(v) => setValue('geminiModel', v, { shouldDirty: true })} registration={register('geminiModel')}
                placeholder="gemini-2.5-flash" required
                options={geminiTest.items.map((m) => ({
                  value: m.name,
                  label: `${m.name}${m.display_name && m.display_name !== m.name ? ` (${m.display_name})` : ''}`,
                }))}
              />
            </div>
          )}

          {values.provider === 'anthropic' && (
            <div key="anthropic" className="space-y-4">
              <ApiKeyRow
                id="anthropic-api-key" label="Anthropic API Key" keySet={anthropicApiKeySet} saving={saving}
                placeholder="sk-ant-... (from console.anthropic.com)" registration={register('anthropicApiKeyInput')}
                onClear={() => !saving && clearKeyMutation.mutate('anthropic_api_key')}
                action={
                  <Button variant="secondary" size="sm" onClick={() => void testAnthropicConnection(values.anthropicApiKeyInput)} disabled={anthropicTest.testing || saving || (!values.anthropicApiKeyInput.trim() && !anthropicApiKeySet)} icon={<RefreshCw className={`h-3.5 w-3.5 ${anthropicTest.testing ? 'animate-spin' : ''}`} />}>
                    Test &amp; Load Models
                  </Button>
                }
                hint="Stored server-side and never sent back to the browser. Uses Anthropic's Messages API with structured tool output."
              />
              <StatusBanner status={anthropicTest.status} />
              <ModelPickerField
                id="anthropic-model" label="Active Claude Model" selectAriaLabel="Select available Claude model"
                value={values.anthropicModel} onSelectOption={(v) => setValue('anthropicModel', v, { shouldDirty: true })} registration={register('anthropicModel')}
                placeholder="claude-sonnet-4-5" required
                options={anthropicTest.items.map((m) => ({
                  value: m.name,
                  label: `${m.name}${m.display_name && m.display_name !== m.name ? ` (${m.display_name})` : ''}`,
                }))}
              />
            </div>
          )}

          {values.provider === 'openai_compatible' && (
            <div key="openai_compatible" className="space-y-4">
              <div className="space-y-1.5">
                <span className="block text-xs font-semibold uppercase tracking-wider text-[#6B6056]">Quick Presets</span>
                <div className="flex flex-wrap gap-1.5">
                  {OPENAI_PRESETS.map((preset) => {
                    const active = values.openaiBaseUrl.trim().replace(/\/+$/, '').toLowerCase() === preset.url.toLowerCase();
                    return (
                      <button
                        key={preset.label}
                        type="button"
                        disabled={saving}
                        onClick={() => {
                          openaiTest.reset();
                          setValue('openaiBaseUrl', preset.url, { shouldDirty: true });
                          if (preset.model) setValue('openaiModel', preset.model, { shouldDirty: true });
                        }}
                        className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
                          active
                            ? 'border-[#1F1B18] bg-[#1F1B18] text-white'
                            : 'border-[#E5DDD2] bg-[#FAF7F2] text-[#6B6056] hover:border-[#C8553D]/40 hover:text-[#1F1B18]'
                        }`}
                      >
                        {preset.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <Field
                label="OpenAI-Compatible Base URL"
                htmlFor="openai-base-url"
                hint={<>Works with OpenAI, OpenRouter, Groq, DeepSeek, Mistral, xAI, LM Studio, vLLM, llama.cpp, LocalAI, and LiteLLM (include <code className="font-mono">/v1</code>).</>}
              >
                <div className="flex flex-col gap-2 sm:flex-row">
                  <input id="openai-base-url" type="url" placeholder="https://api.openai.com/v1" className={urlInputCls} required {...register('openaiBaseUrl')} />
                  <Button variant="secondary" size="sm" onClick={() => void testOpenAIConnection(values.openaiBaseUrl, values.openaiApiKeyInput)} disabled={openaiTest.testing || saving || !values.openaiBaseUrl.trim()} icon={<RefreshCw className={`h-3.5 w-3.5 ${openaiTest.testing ? 'animate-spin' : ''}`} />}>
                    Test &amp; Load Models
                  </Button>
                </div>
              </Field>

              <ApiKeyRow
                id="openai-api-key" label="API Key" keySet={effectiveOpenaiKeySet} optional saving={saving}
                placeholder="sk-... (leave blank for keyless local servers)" registration={register('openaiApiKeyInput')}
                onClear={() => !saving && clearKeyMutation.mutate('openai_api_key')}
                hint={
                  openaiApiKeySet && !openaiOriginMatchesSaved
                    ? 'Endpoint host changed — saving without entering a new key will clear the previously saved key so it is never sent to a different server.'
                    : 'Stored server-side and never sent back to the browser. Saved keys are only sent to the matching saved endpoint host.'
                }
              />

              <StatusBanner status={openaiTest.status} />
              <ModelPickerField
                id="openai-model" label="Active Model" selectAriaLabel="Select available model"
                value={values.openaiModel} onSelectOption={(v) => setValue('openaiModel', v, { shouldDirty: true })} registration={register('openaiModel')}
                placeholder="gpt-4o-mini" required
                options={openaiTest.items.map((m) => ({
                  value: m.name,
                  label: `${m.name}${m.owned_by ? ` (${m.owned_by})` : ''}`,
                }))}
              />
            </div>
          )}

          <div className="space-y-4 border-t border-[#E5DDD2] pt-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Mic className="h-5 w-5 text-[#3D6B56]" />
                <h2 className="font-display text-lg font-semibold text-[#1F1B18]">
                  Whisper Audio Transcription <span className="text-xs font-normal text-[#6B6056]">(Optional)</span>
                </h2>
              </div>
              {settings && (
                <Badge tone={settings.cookies_file_present ? 'emerald' : 'neutral'}>
                  {settings.cookies_file_present ? 'cookies.txt detected' : 'No cookies.txt mounted'}
                </Badge>
              )}
            </div>

            <Field
              label="Whisper Server Base URL"
              htmlFor="whisper-base-url"
              hint={<>Point to an OpenAI-compatible Whisper container (e.g. <code className="font-mono">speaches</code> or <code className="font-mono">faster-whisper-server</code>) to transcribe spoken Instagram Reels &amp; TikToks.</>}
            >
              <div className="flex flex-col gap-2 sm:flex-row">
                <input id="whisper-base-url" type="url" placeholder="http://192.168.1.50:8001 (leave blank to disable)" className={urlInputCls} {...register('whisperBaseUrl')} />
                <Button variant="secondary" size="sm" onClick={() => testWhisperConnection(values.whisperBaseUrl)} disabled={whisperTest.testing || !values.whisperBaseUrl.trim()} icon={<RefreshCw className={`h-3.5 w-3.5 ${whisperTest.testing ? 'animate-spin' : ''}`} />}>
                  Test Whisper
                </Button>
              </div>
            </Field>
            <StatusBanner status={whisperTest.status} />
            <ModelPickerField
              id="whisper-model" label="Whisper Model" selectAriaLabel="Select Whisper model"
              value={values.whisperModel} onSelectOption={(v) => setValue('whisperModel', v, { shouldDirty: true })} registration={register('whisperModel')}
              placeholder="Systran/faster-whisper-small"
              options={whisperTest.items.map((m) => ({ value: m, label: m }))}
            />
          </div>

          <div className="flex items-center justify-between pt-2">
            {savedToast ? <span role="status" aria-live="polite" className="text-xs font-semibold text-emerald-700">Settings saved!</span> : <span />}
            <Button type="submit" variant="primary" size="cta" disabled={saving || settings === null}>
              {saving ? 'Saving...' : 'Save Settings'}
            </Button>
          </div>
        </form>
      </Card>

      <Card padding="lg" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <ChefHat className="h-5 w-5 text-[#3D6B56]" />
            <div>
              <h2 className="font-display text-lg font-semibold text-[#1F1B18]">Cooking Workflow</h2>
              <p className="text-xs text-[#6B6056]">
                Choose whether recipes open in Prepare First mode (lettered prep bowls) or Cookbook mode (flowing cookbook-style steps).
              </p>
            </div>
          </div>
          <MiseEnPlaceToggle enabled={miseEnPlaceEnabled} onChange={setMiseEnPlaceEnabled} />
        </div>

        <p className="text-xs text-[#6B6056]">
          {miseEnPlaceEnabled
            ? 'Prepare First is active: Cook Mode opens on your color-coded lettered prep bowls (Bowl A, Bowl B…) first, recipe steps highlight matching (Bowl A) tags, and Back from Cook returns to Prepare before returning to the recipe.'
            : 'Cookbook mode is active: recipes render as flowing numbered cookbook-style steps (hiding bowl letters and prep cards), with marinades and prep woven naturally in order.'}
        </p>

        <div className="space-y-2.5 border-t border-[#F2ECE3] pt-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-xs font-semibold text-[#1F1B18]">Update Existing Recipes with Prep Bowls &amp; Cookbook Prose</p>
              <p className="text-[11px] text-[#6B6056]">
                Runs your active AI provider over saved recipes to organize 1-bowl-per-card prep, add inline <code className="font-mono">(Bowl A)</code> references, and generate parity-verified Cookbook prose steps.
              </p>
            </div>
            {backfillState?.running ? (
              <Button variant="danger" size="sm" onClick={() => backfillAbortRef.current?.abort()}>Cancel</Button>
            ) : (
              <Button variant="softSage" size="sm" onClick={() => void handleBackfillPrepBowls()} icon={<Sparkles className="h-3.5 w-3.5" />}>
                Update Existing Recipes
              </Button>
            )}
          </div>

          <label className="inline-flex items-center gap-2 text-xs text-[#6B6056]">
            <input type="checkbox" checked={backfillIncludeUpdated} disabled={Boolean(backfillState?.running)} onChange={(e) => setBackfillIncludeUpdated(e.target.checked)} className="rounded border-[#C8BEB0] accent-[#3D6B56]" />
            Also re-generate recipes that already have Prep Bowls &amp; Cookbook prose
          </label>

          {backfillState && (
            <div role="status" aria-live="polite" className="space-y-1.5 rounded-xl border border-[#E5DDD2] bg-[#FAF7F2] px-3.5 py-2.5 text-xs">
              {backfillState.running ? (
                <>
                  <div className="flex items-center justify-between gap-2 font-medium text-[#1F1B18]">
                    <span className="truncate">
                      {backfillState.total > 0 ? `Processing ${Math.min(backfillState.processed + 1, backfillState.total)}/${backfillState.total}: ${backfillState.currentTitle}` : backfillState.currentTitle}
                    </span>
                    <span className="shrink-0 font-mono text-[11px] text-[#2E5443]">{backfillState.updated} updated · {backfillState.skipped} skipped</span>
                  </div>
                  {backfillState.total > 0 && <ProgressBar label="Updating existing recipes" percent={(backfillState.processed / backfillState.total) * 100} height="sm" />}
                </>
              ) : (
                <div className="font-medium text-[#2E5443]">
                  {backfillState.cancelled ? 'Cancelled — ' : 'Done — '}Updated <strong>{backfillState.updated}</strong> recipe{backfillState.updated === 1 ? '' : 's'}
                  {backfillState.skipped > 0 ? `, skipped ${backfillState.skipped}` : ''}
                  {backfillState.errors.length > 0 ? `, ${backfillState.errors.length} failed` : ''}.
                </div>
              )}
              {backfillState.errors.length > 0 && (
                <ul className="space-y-0.5 text-[11px] text-rose-800">
                  {backfillState.errors.map((m, idx) => <li key={idx}>• {m}</li>)}
                </ul>
              )}
            </div>
          )}
        </div>
      </Card>

      <Card padding="lg" className="space-y-4">
        <div className="flex items-center gap-2 border-b border-[#E5DDD2] pb-3">
          <Smartphone className="h-5 w-5 text-[#C8553D]" />
          <h2 className="font-display text-lg font-semibold text-[#1F1B18]">Share Reels from Your Phone</h2>
        </div>
        <div className="space-y-2 text-xs text-[#6B6056]">
          <p className="font-semibold text-[#1F1B18]">iOS (Apple Shortcuts — 30-second setup)</p>
          <ol className="list-decimal space-y-1 pl-4">
            <li>Open the <strong>Shortcuts</strong> app → create a new Shortcut named <strong>Save to Cookerer</strong> and enable <em>Show in Share Sheet</em> for <em>URLs</em> and <em>Text</em>.</li>
            <li>Add <strong>URL Encode</strong> on <em>Shortcut Input</em>, then add <strong>Open URLs</strong> with the template below + the encoded input:</li>
          </ol>
          <div className="flex items-center gap-2 pt-1">
            <input ref={shortcutInputRef} type="text" readOnly aria-label="Cookerer iOS Shortcut URL template" value={shortcutUrlTemplate} onFocus={(e) => e.target.select()} className="min-w-0 flex-1 rounded-xl border border-[#E5DDD2] bg-[#FAF7F2] px-3 py-2 font-mono text-xs text-[#1F1B18]" />
            <Button variant="secondary" size="sm" onClick={() => void handleCopyShortcutUrl()} icon={copiedShortcut ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}>
              {copiedShortcut ? 'Copied' : 'Copy'}
            </Button>
            <span className="sr-only" role="status" aria-live="polite">{copiedShortcut ? 'Shortcut URL template copied to clipboard.' : ''}</span>
          </div>
        </div>
        <div className="space-y-1 border-t border-[#F2ECE3] pt-3 text-xs text-[#6B6056]">
          <p className="font-semibold text-[#1F1B18]">Android (PWA Share Sheet)</p>
          <p>Open Cookerer over HTTPS (e.g. via Tailscale Serve or reverse proxy) in Chrome and tap <strong>Install App / Add to Home Screen</strong>. Cookerer will appear directly in Instagram&apos;s and TikTok&apos;s Share menu.</p>
        </div>
      </Card>

      {settings && (
        <Card tone="translucent" className="space-y-2 text-xs text-[#6B6056]">
          <div className="flex items-center gap-2 font-semibold text-[#1F1B18]">
            <Database className="h-4 w-4 text-[#3D6B56]" /> Storage &amp; Container Environment
          </div>
          <div>SQLite database: <code className="font-mono text-[#1F1B18]">{settings.database_path}</code></div>
          <div>Cookies file path: <code className="font-mono text-[#1F1B18]">{settings.ytdlp_cookies_path}</code></div>
          <div>
            Env defaults: <code className="font-mono">{settings.env_defaults.llm_provider ?? 'ollama'}</code> ·{' '}
            <code className="font-mono">{settings.env_defaults.ollama_base_url}</code> ·{' '}
            <code className="font-mono">{settings.env_defaults.ollama_model}</code>
            {settings.env_defaults.gemini_model && <> · <code className="font-mono">{settings.env_defaults.gemini_model}</code></>}
            {settings.env_defaults.anthropic_model && <> · <code className="font-mono">{settings.env_defaults.anthropic_model}</code></>}
            {settings.env_defaults.openai_model && <> · <code className="font-mono">{settings.env_defaults.openai_model}</code></>}
          </div>
        </Card>
      )}
    </div>
  );
}
