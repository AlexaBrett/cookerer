import { useCallback, useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useForm, type UseFormRegisterReturn } from 'react-hook-form';
import {
  Check, CheckCircle2, ChefHat, Copy, Database, KeyRound, Mic, RefreshCw,
  Server, Smartphone, Sparkles, Trash2, XCircle,
} from 'lucide-react';
import { api } from '../api/client';
import { queryKeys } from '../api/queryClient';
import {
  Alert, Badge, Button, Card, Field, INPUT_BASE_CLS, INPUT_CLS, MiseEnPlaceToggle, ProgressBar,
} from '../components/ui';
import { useProviderTest, type StatusMsg } from '../hooks/useProviderTest';
import type { GeminiModelInfo, LLMProvider, OllamaModelInfo, SettingsOut } from '../types/recipe';
import { hasStepBowlRefs } from '../utils/prepBowls';
import { useMiseEnPlacePreference } from '../utils/prepModePreference';
import { buildPrepVersionPayload, buildSyncVersionPayload, errMsg, isAbortError } from '../utils/recipeHelpers';

interface SettingsFormValues {
  provider: LLMProvider;
  baseUrl: string;
  model: string;
  geminiApiKeyInput: string;
  geminiModel: string;
  whisperBaseUrl: string;
  whisperModel: string;
}

const toFormValues = (s: SettingsOut): SettingsFormValues => ({
  provider: s.llm_provider || 'ollama',
  baseUrl: s.ollama_base_url,
  model: s.ollama_model,
  geminiApiKeyInput: '',
  geminiModel: s.gemini_model || 'gemini-2.5-flash',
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

export function SettingsPage() {
  const queryClient = useQueryClient();
  const [miseEnPlaceEnabled, setMiseEnPlaceEnabled] = useMiseEnPlacePreference();

  const { register, handleSubmit, reset, setValue, watch, formState } = useForm<SettingsFormValues>({
    defaultValues: {
      provider: 'ollama', baseUrl: '', model: '', geminiApiKeyInput: '',
      geminiModel: 'gemini-2.5-flash', whisperBaseUrl: '', whisperModel: '',
    },
  });
  const values = watch();

  const ollamaTest = useProviderTest<OllamaModelInfo>('Could not connect to Ollama.');
  const geminiTest = useProviderTest<GeminiModelInfo>('Could not connect to Gemini API.');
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
    if ((s.llm_provider || 'ollama') === 'gemini') {
      if (s.gemini_api_key_set) void testGeminiConnection();
    } else {
      void loadModels(s.ollama_base_url);
    }
    if (s.whisper_base_url) testWhisperConnection(s.whisper_base_url);
  }, [hasSettings, loadModels, testGeminiConnection, testWhisperConnection]);

  const clearKeyMutation = useMutation({
    mutationFn: () => api.updateSettings({ gemini_api_key: '' }),
    onMutate: () => { setSaveError(null); geminiTest.abort(); },
    onSuccess: (updated) => {
      queryClient.setQueryData(queryKeys.settings, updated);
      hydratedAtRef.current = queryClient.getQueryState(queryKeys.settings)?.dataUpdatedAt ?? 0;
      void queryClient.invalidateQueries({ queryKey: queryKeys.health });
      if (!mountedRef.current) return;
      geminiTest.reset();
      setValue('geminiApiKeyInput', '');
    },
    onError: (err) => { if (mountedRef.current) setSaveError(errMsg(err, 'Failed to clear Gemini API key.')); },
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
          : {
              ...(formData.geminiModel.trim() ? { gemini_model: formData.geminiModel.trim() } : {}),
              ...(formData.geminiApiKeyInput.trim() ? { gemini_api_key: formData.geminiApiKeyInput.trim() } : {}),
            }),
        ...(formData.whisperModel.trim() ? { whisper_model: formData.whisperModel.trim() } : {}),
      }),
    onSuccess: (updated, formData) => {
      const prev = queryClient.getQueryData<SettingsOut>(queryKeys.settings);
      const replacedKey = formData.provider === 'gemini' && Boolean(formData.geminiApiKeyInput.trim());
      queryClient.setQueryData(queryKeys.settings, updated);
      void queryClient.invalidateQueries({ queryKey: queryKeys.health });
      if (!mountedRef.current) return;
      hydratedAtRef.current = queryClient.getQueryState(queryKeys.settings)?.dataUpdatedAt ?? 0;
      reset(toFormValues(updated));
      setSavedToast(true);

      if (updated.llm_provider === 'ollama' && (!prev || prev.llm_provider !== 'ollama' || prev.ollama_base_url !== updated.ollama_base_url)) {
        void loadModels(updated.ollama_base_url);
      }
      if (updated.llm_provider === 'gemini' && updated.gemini_api_key_set && (!prev || prev.llm_provider !== 'gemini' || replacedKey || geminiTest.items.length === 0)) {
        void testGeminiConnection();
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

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div>
        <h1 className="font-display text-3xl font-semibold text-[#1F1B18]">Settings</h1>
        <p className="mt-1 text-sm text-[#6B6056]">
          Switch live between your local Unraid Ollama server and Google Gemini API without restarting the container.
        </p>
      </div>

      <Card padding="lg">
        <form onSubmit={onSave} className="space-y-5">
          <div className="space-y-3 border-b border-[#E5DDD2] pb-4">
            <div className="flex items-center gap-2">
              <Sparkles className="h-5 w-5 text-[#C8553D]" />
              <h2 id="ai-provider-heading" className="font-display text-lg font-semibold text-[#1F1B18]">AI Provider</h2>
            </div>
            <div role="group" aria-labelledby="ai-provider-heading" className="grid grid-cols-2 gap-2 rounded-xl border border-[#E5DDD2] bg-[#FAF7F2] p-1">
              {([
                { id: 'ollama', label: 'Local Ollama', icon: Server },
                { id: 'gemini', label: 'Google Gemini API', icon: Sparkles },
              ] as const).map(({ id: pId, label, icon: Icon }) => (
                <button
                  key={pId}
                  type="button"
                  aria-pressed={values.provider === pId}
                  disabled={saving || settings === null}
                  onClick={() => {
                    if (pId === 'ollama') geminiTest.abort(); else ollamaTest.abort();
                    setSaveError(null);
                    setValue('provider', pId, { shouldDirty: true });
                  }}
                  className={`flex items-center justify-center gap-2 rounded-lg py-2 text-xs font-semibold transition disabled:opacity-50 ${
                    values.provider === pId ? 'bg-[#1F1B18] text-white shadow-xs' : 'text-[#6B6056] hover:text-[#1F1B18]'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                  {label}
                </button>
              ))}
            </div>
          </div>

          {displayError && <Alert tone="error" size="sm">{displayError}</Alert>}

          {values.provider === 'ollama' ? (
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
          ) : (
            <div key="gemini" className="space-y-4">
              <div>
                <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                  <label htmlFor="gemini-api-key" className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-[#6B6056]">
                    <KeyRound className="h-3.5 w-3.5 text-[#C8553D]" aria-hidden="true" /> Gemini API Key
                  </label>
                  <div className="flex items-center gap-2">
                    <Badge tone={geminiApiKeySet ? 'emerald' : 'amber'}>{geminiApiKeySet ? 'API key saved' : 'No key saved'}</Badge>
                    {geminiApiKeySet && (
                      <Button variant="textDanger" size="xs" onClick={() => !saving && clearKeyMutation.mutate()} disabled={saving} icon={<Trash2 className="h-3 w-3" />}>
                        Clear key
                      </Button>
                    )}
                  </div>
                </div>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <input
                    id="gemini-api-key" type="password" autoComplete="new-password" required={!geminiApiKeySet}
                    placeholder={geminiApiKeySet ? 'Saved (enter a new key only to replace it)' : 'AIza... (from Google AI Studio)'}
                    className={urlInputCls} {...register('geminiApiKeyInput')}
                  />
                  <Button variant="secondary" size="sm" onClick={() => void testGeminiConnection(values.geminiApiKeyInput)} disabled={geminiTest.testing || saving || (!values.geminiApiKeyInput.trim() && !geminiApiKeySet)} icon={<RefreshCw className={`h-3.5 w-3.5 ${geminiTest.testing ? 'animate-spin' : ''}`} />}>
                    Test &amp; Load Models
                  </Button>
                </div>
                <p className="mt-1.5 text-xs text-[#6B6056]">
                  Stored server-side and never sent back to the browser. Bonus: when Gemini is active and no Whisper server is set, spoken Instagram Reels are automatically transcribed via Gemini&apos;s native audio input.
                </p>
              </div>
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
          </div>
        </Card>
      )}
    </div>
  );
}
