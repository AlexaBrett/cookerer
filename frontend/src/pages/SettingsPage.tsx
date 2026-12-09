import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  ChefHat,
  Copy,
  Database,
  KeyRound,
  Mic,
  RefreshCw,
  Server,
  Smartphone,
  Sparkles,
  Trash2,
  XCircle,
} from 'lucide-react';
import { api } from '../api/client';
import { HEALTH_REFRESH_EVENT } from '../App';
import type { GeminiModelInfo, LLMProvider, OllamaModelInfo, SettingsOut } from '../types/recipe';
import { hasStepBowlRefs } from '../utils/prepBowls';
import { useMiseEnPlacePreference } from '../utils/prepModePreference';

export function SettingsPage() {
  const [miseEnPlaceEnabled, setMiseEnPlaceEnabled] = useMiseEnPlacePreference();
  const [settings, setSettings] = useState<SettingsOut | null>(null);
  const [provider, setProvider] = useState<LLMProvider>('ollama');
  const [baseUrl, setBaseUrl] = useState('');
  const [model, setModel] = useState('');
  const [models, setModels] = useState<OllamaModelInfo[]>([]);
  const [testing, setTesting] = useState(false);
  const [testStatus, setTestStatus] = useState<{ ok: boolean; msg: string } | null>(null);

  const [geminiApiKeyInput, setGeminiApiKeyInput] = useState('');
  const [geminiApiKeySet, setGeminiApiKeySet] = useState(false);
  const [geminiModel, setGeminiModel] = useState('gemini-2.5-flash');
  const [geminiModels, setGeminiModels] = useState<GeminiModelInfo[]>([]);
  const [geminiTesting, setGeminiTesting] = useState(false);
  const [geminiStatus, setGeminiStatus] = useState<{ ok: boolean; msg: string } | null>(null);

  const [whisperBaseUrl, setWhisperBaseUrl] = useState('');
  const [whisperModel, setWhisperModel] = useState('');
  const [whisperModels, setWhisperModels] = useState<string[]>([]);
  const [whisperTesting, setWhisperTesting] = useState(false);
  const [whisperStatus, setWhisperStatus] = useState<{ ok: boolean; msg: string } | null>(null);

  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedToast, setSavedToast] = useState(false);
  const [copiedShortcut, setCopiedShortcut] = useState(false);

  const [backfillIncludeUpdated, setBackfillIncludeUpdated] = useState(false);
  const [backfillState, setBackfillState] = useState<{
    running: boolean;
    total: number;
    processed: number;
    updated: number;
    skipped: number;
    currentTitle: string;
    errors: string[];
    cancelled: boolean;
  } | null>(null);

  const mountedRef = useRef(true);
  const testAbortRef = useRef<AbortController | null>(null);
  const geminiAbortRef = useRef<AbortController | null>(null);
  const whisperAbortRef = useRef<AbortController | null>(null);
  const backfillAbortRef = useRef<AbortController | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const shortcutInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      testAbortRef.current?.abort();
      geminiAbortRef.current?.abort();
      whisperAbortRef.current?.abort();
      backfillAbortRef.current?.abort();
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const handleBackfillPrepBowls = async () => {
    if (backfillState?.running) return;
    backfillAbortRef.current?.abort();
    const controller = new AbortController();
    backfillAbortRef.current = controller;

    setBackfillState({
      running: true,
      total: 0,
      processed: 0,
      updated: 0,
      skipped: 0,
      currentTitle: 'Loading recipes…',
      errors: [],
      cancelled: false,
    });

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

      setBackfillState({
        running: true,
        total: recipes.length,
        processed: 0,
        updated: 0,
        skipped: 0,
        currentTitle: recipes[0]?.title ?? '',
        errors: [],
        cancelled: false,
      });

      for (let idx = 0; idx < recipes.length; idx += 1) {
        if (controller.signal.aborted || !mountedRef.current || backfillAbortRef.current !== controller) {
          break;
        }
        const item = recipes[idx];
        setBackfillState({
          running: true,
          total: recipes.length,
          processed: idx,
          updated,
          skipped,
          currentTitle: item.title,
          errors: [...errors],
          cancelled: false,
        });

        try {
          const detail = await api.getRecipe(item.id, undefined, controller.signal);
          if (controller.signal.aborted || !mountedRef.current || backfillAbortRef.current !== controller) {
            break;
          }
          const baseVer = detail.active_version;
          const baseData = baseVer.data;

          const hasBowlsAndRefs =
            baseData.prep_tasks.some((t) => Boolean(t.bowl?.trim())) &&
            (baseData.steps.length === 0 || hasStepBowlRefs(baseData.steps));
          const hasCookbook = Boolean(baseData.cookbook_steps && baseData.cookbook_steps.length > 0);
          const alreadyUpToDate = hasBowlsAndRefs && hasCookbook && !baseData.mode_sync_stale;

          if (!backfillIncludeUpdated && alreadyUpToDate) {
            skipped += 1;
            continue;
          }

          // Respect stale direction so batch updates never clobber fresh edits from the authoritative mode
          if (baseData.mode_sync_stale === 'mise_en_place' && hasCookbook) {
            const synced = await api.syncModes(
              { data: baseData, source_mode: 'cookbook' },
              controller.signal
            );
            if (controller.signal.aborted || !mountedRef.current || backfillAbortRef.current !== controller) {
              break;
            }
            await api.createVersion(
              item.id,
              {
                parent_version_id: baseVer.id,
                label: 'Synced Prep Bowls',
                change_summary: 'Synced Prep Bowls & steps to match Cookbook prose',
                data: synced.data,
                set_as_current: true,
              },
              controller.signal
            );
            updated += 1;
            continue;
          }
          if (baseData.mode_sync_stale === 'cookbook' && hasBowlsAndRefs) {
            const synced = await api.syncModes(
              { data: baseData, source_mode: 'mise_en_place' },
              controller.signal
            );
            if (controller.signal.aborted || !mountedRef.current || backfillAbortRef.current !== controller) {
              break;
            }
            await api.createVersion(
              item.id,
              {
                parent_version_id: baseVer.id,
                label: 'Synced Cookbook',
                change_summary: 'Synced Cookbook prose to match Prep Bowls & steps',
                data: synced.data,
                set_as_current: true,
              },
              controller.signal
            );
            updated += 1;
            continue;
          }

          const res = await api.generateMiseEnPlace(item.id, baseVer.id, controller.signal);
          if (controller.signal.aborted || !mountedRef.current || backfillAbortRef.current !== controller) {
            break;
          }

          if (res.prep_tasks.length > 0 || (res.cookbook_steps && res.cookbook_steps.length > 0)) {
            const hasStepsUpdate = Boolean(res.steps && res.steps.length > 0);
            const hasCookbookUpdate = Boolean(res.cookbook_steps && res.cookbook_steps.length > 0);
            await api.createVersion(
              item.id,
              {
                parent_version_id: baseVer.id,
                label: 'Prep Bowls & Cookbook',
                change_summary: hasCookbookUpdate
                  ? 'Updated lettered Prep Bowls, step references, and Cookbook prose method'
                  : hasStepsUpdate
                  ? 'Updated lettered Prep Bowls and step references'
                  : 'Updated lettered Prep Bowls',
                data: {
                  ...baseData,
                  prep_tasks: res.prep_tasks.length > 0 ? res.prep_tasks : baseData.prep_tasks,
                  ...(hasStepsUpdate ? { steps: res.steps! } : {}),
                  ...(hasCookbookUpdate ? { cookbook_steps: res.cookbook_steps! } : {}),
                  mode_sync_stale: '',
                },
                set_as_current: true,
              },
              controller.signal
            );
            updated += 1;
          } else {
            skipped += 1;
          }
        } catch (err) {
          if (controller.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
            break;
          }
          errors.push(
            `${item.title}: ${err instanceof Error ? err.message : 'Failed to update recipe.'}`
          );
        }
      }

      if (mountedRef.current && backfillAbortRef.current === controller) {
        setBackfillState({
          running: false,
          total: recipes.length,
          processed: controller.signal.aborted ? updated + skipped + errors.length : recipes.length,
          updated,
          skipped,
          currentTitle: '',
          errors,
          cancelled: controller.signal.aborted,
        });
      }
    } catch (err) {
      if (!mountedRef.current || backfillAbortRef.current !== controller) return;
      if (controller.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
        setBackfillState((prev) => (prev ? { ...prev, running: false, cancelled: true } : null));
        return;
      }
      setBackfillState({
        running: false,
        total: 0,
        processed: 0,
        updated: 0,
        skipped: 0,
        currentTitle: '',
        errors: [err instanceof Error ? err.message : 'Failed to load recipes.'],
        cancelled: false,
      });
    }
  };

  const loadModels = useCallback(async (urlToTest: string) => {
    testAbortRef.current?.abort();
    const controller = new AbortController();
    testAbortRef.current = controller;

    setTesting(true);
    setTestStatus(null);
    try {
      const res = await api.listOllamaModels(urlToTest, controller.signal);
      if (controller.signal.aborted) return;
      setModels(res.models);
      setTestStatus({
        ok: true,
        msg: `Connected to ${res.base_url} — found ${res.models.length} model(s).`,
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      if (controller.signal.aborted) return;
      setModels([]);
      setTestStatus({
        ok: false,
        msg: err instanceof Error ? err.message : 'Could not connect to Ollama.',
      });
    } finally {
      if (mountedRef.current && testAbortRef.current === controller) {
        setTesting(false);
      }
    }
  }, []);

  const testWhisperConnection = useCallback(async (urlToTest: string) => {
    const cleaned = urlToTest.trim();
    whisperAbortRef.current?.abort();
    if (!cleaned) {
      setWhisperTesting(false);
      setWhisperStatus(null);
      setWhisperModels([]);
      return;
    }
    const controller = new AbortController();
    whisperAbortRef.current = controller;

    setWhisperTesting(true);
    setWhisperStatus(null);
    try {
      const res = await api.testWhisper(cleaned, controller.signal);
      if (!mountedRef.current || controller.signal.aborted) return;
      setWhisperModels(res.models);
      setWhisperStatus({
        ok: true,
        msg:
          res.models.length > 0
            ? `Connected to ${res.base_url} — ${res.models.length} model(s) listed.`
            : `Connected to ${res.base_url}.`,
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      if (!mountedRef.current || controller.signal.aborted) return;
      setWhisperModels([]);
      setWhisperStatus({
        ok: false,
        msg: err instanceof Error ? err.message : 'Could not connect to Whisper server.',
      });
    } finally {
      if (mountedRef.current && whisperAbortRef.current === controller) {
        setWhisperTesting(false);
      }
    }
  }, []);

  const testGeminiConnection = useCallback(async (overrideKey?: string) => {
    geminiAbortRef.current?.abort();
    const controller = new AbortController();
    geminiAbortRef.current = controller;

    setGeminiTesting(true);
    setGeminiStatus(null);
    try {
      const res = await api.testGemini(overrideKey?.trim() || undefined, controller.signal);
      if (!mountedRef.current || controller.signal.aborted) return;
      setGeminiModels(res.models);
      setGeminiStatus({
        ok: true,
        msg: `Connected to Google Gemini API — found ${res.models.length} model(s).`,
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      if (!mountedRef.current || controller.signal.aborted) return;
      setGeminiModels([]);
      setGeminiStatus({
        ok: false,
        msg: err instanceof Error ? err.message : 'Could not connect to Gemini API.',
      });
    } finally {
      if (mountedRef.current && geminiAbortRef.current === controller) {
        setGeminiTesting(false);
      }
    }
  }, []);

  useEffect(() => {
    let mounted = true;
    api
      .getSettings()
      .then((s) => {
        if (!mounted) return;
        setSettings(s);
        setProvider(s.llm_provider || 'ollama');
        setBaseUrl(s.ollama_base_url);
        setModel(s.ollama_model);
        setGeminiApiKeySet(Boolean(s.gemini_api_key_set));
        setGeminiModel(s.gemini_model || 'gemini-2.5-flash');
        setWhisperBaseUrl(s.whisper_base_url || '');
        setWhisperModel(s.whisper_model || '');
        if ((s.llm_provider || 'ollama') === 'gemini') {
          if (s.gemini_api_key_set) {
            testGeminiConnection();
          }
        } else {
          loadModels(s.ollama_base_url);
        }
        if (s.whisper_base_url) {
          testWhisperConnection(s.whisper_base_url);
        }
      })
      .catch((err) => {
        if (!mounted) return;
        setSaveError(err instanceof Error ? err.message : 'Failed to load settings.');
      });
    return () => {
      mounted = false;
    };
  }, [loadModels, testGeminiConnection, testWhisperConnection]);

  const handleClearGeminiKey = async () => {
    if (saving) return;
    setSaving(true);
    setSaveError(null);
    geminiAbortRef.current?.abort();
    setGeminiTesting(false);
    try {
      const updated = await api.updateSettings({ gemini_api_key: '' });
      if (!mountedRef.current) return;
      geminiAbortRef.current?.abort();
      setGeminiTesting(false);
      setGeminiStatus(null);
      setGeminiModels([]);
      setSettings(updated);
      setGeminiApiKeySet(Boolean(updated.gemini_api_key_set));
      setGeminiApiKeyInput('');
      window.dispatchEvent(new Event(HEALTH_REFRESH_EVENT));
    } catch (err) {
      if (mountedRef.current) {
        setSaveError(err instanceof Error ? err.message : 'Failed to clear Gemini API key.');
      }
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving || settings === null) return;
    if (provider === 'gemini' && !geminiApiKeySet && !geminiApiKeyInput.trim()) {
      setSaveError('Enter a Google Gemini API key before activating Gemini.');
      return;
    }

    setSaving(true);
    setSaveError(null);
    setSavedToast(false);
    try {
      const payload: {
        llm_provider: LLMProvider;
        ollama_base_url?: string;
        ollama_model?: string;
        gemini_api_key?: string;
        gemini_model?: string;
        whisper_base_url: string;
        whisper_model?: string;
      } = {
        llm_provider: provider,
        whisper_base_url: whisperBaseUrl.trim(),
      };
      if (provider === 'ollama') {
        if (baseUrl.trim()) payload.ollama_base_url = baseUrl.trim();
        if (model.trim()) payload.ollama_model = model.trim();
      } else {
        if (geminiModel.trim()) payload.gemini_model = geminiModel.trim();
        if (geminiApiKeyInput.trim()) payload.gemini_api_key = geminiApiKeyInput.trim();
      }
      if (whisperModel.trim()) payload.whisper_model = whisperModel.trim();

      const updated = await api.updateSettings(payload);
      if (!mountedRef.current) return;
      const prevProvider = settings.llm_provider;
      const prevUrl = settings.ollama_base_url;
      const prevWhisperUrl = settings.whisper_base_url;
      const replacedGeminiKey = provider === 'gemini' && Boolean(geminiApiKeyInput.trim());

      setSettings(updated);
      setProvider(updated.llm_provider);
      setBaseUrl(updated.ollama_base_url);
      setModel(updated.ollama_model);
      setGeminiModel(updated.gemini_model);
      setGeminiApiKeySet(Boolean(updated.gemini_api_key_set));
      if (provider === 'gemini') {
        setGeminiApiKeyInput('');
      }
      setWhisperBaseUrl(updated.whisper_base_url || '');
      setWhisperModel(updated.whisper_model || '');
      setSavedToast(true);
      window.dispatchEvent(new Event(HEALTH_REFRESH_EVENT));

      if (
        updated.llm_provider === 'ollama' &&
        (prevProvider !== 'ollama' || prevUrl !== updated.ollama_base_url)
      ) {
        loadModels(updated.ollama_base_url);
      }
      if (
        updated.llm_provider === 'gemini' &&
        updated.gemini_api_key_set &&
        (prevProvider !== 'gemini' || replacedGeminiKey || geminiModels.length === 0)
      ) {
        testGeminiConnection();
      }
      if (!updated.whisper_base_url) {
        whisperAbortRef.current?.abort();
        setWhisperTesting(false);
        setWhisperStatus(null);
        setWhisperModels([]);
      } else if (prevWhisperUrl !== updated.whisper_base_url) {
        testWhisperConnection(updated.whisper_base_url);
      }
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      toastTimerRef.current = window.setTimeout(() => {
        if (mountedRef.current) setSavedToast(false);
      }, 3000);
    } catch (err) {
      if (mountedRef.current) {
        setSaveError(err instanceof Error ? err.message : 'Failed to save settings.');
      }
    } finally {
      if (mountedRef.current) {
        setSaving(false);
      }
    }
  };

  const shortcutUrlTemplate = `${window.location.origin}/import?text=`;

  const handleCopyShortcutUrl = async () => {
    let copied = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(shortcutUrlTemplate);
        copied = true;
      }
    } catch {
      copied = false;
    }

    if (!copied && shortcutInputRef.current) {
      try {
        shortcutInputRef.current.focus();
        shortcutInputRef.current.select();
        copied = document.execCommand('copy');
      } catch {
        copied = false;
      }
    }

    if (!mountedRef.current || !copied) return;
    setCopiedShortcut(true);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      if (mountedRef.current) setCopiedShortcut(false);
    }, 2500);
  };

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div>
        <h1 className="font-display text-3xl font-semibold text-[#1F1B18]">Settings</h1>
        <p className="mt-1 text-sm text-[#6B6056]">
          Switch live between your local Unraid Ollama server and Google Gemini API without
          restarting the container.
        </p>
      </div>

      <form
        onSubmit={handleSave}
        className="space-y-5 rounded-2xl border border-[#E5DDD2] bg-white p-6 shadow-2xs"
      >
        <div className="space-y-3 border-b border-[#E5DDD2] pb-4">
          <div className="flex items-center gap-2">
            <Sparkles className="h-5 w-5 text-[#C8553D]" />
            <h2 id="ai-provider-heading" className="font-display text-lg font-semibold text-[#1F1B18]">
              AI Provider
            </h2>
          </div>

          <div
            role="group"
            aria-labelledby="ai-provider-heading"
            className="grid grid-cols-2 gap-2 rounded-xl border border-[#E5DDD2] bg-[#FAF7F2] p-1"
          >
            <button
              type="button"
              aria-pressed={provider === 'ollama'}
              disabled={saving || settings === null}
              onClick={() => {
                geminiAbortRef.current?.abort();
                setGeminiTesting(false);
                setSaveError(null);
                setProvider('ollama');
              }}
              className={`flex items-center justify-center gap-2 rounded-lg py-2 text-xs font-semibold transition disabled:opacity-50 ${
                provider === 'ollama'
                  ? 'bg-[#1F1B18] text-white shadow-xs'
                  : 'text-[#6B6056] hover:text-[#1F1B18]'
              }`}
            >
              <Server className="h-3.5 w-3.5" aria-hidden="true" />
              Local Ollama
            </button>
            <button
              type="button"
              aria-pressed={provider === 'gemini'}
              disabled={saving || settings === null}
              onClick={() => {
                testAbortRef.current?.abort();
                setTesting(false);
                setSaveError(null);
                setProvider('gemini');
              }}
              className={`flex items-center justify-center gap-2 rounded-lg py-2 text-xs font-semibold transition disabled:opacity-50 ${
                provider === 'gemini'
                  ? 'bg-[#1F1B18] text-white shadow-xs'
                  : 'text-[#6B6056] hover:text-[#1F1B18]'
              }`}
            >
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
              Google Gemini API
            </button>
          </div>
        </div>

        {saveError && (
          <div
            role="alert"
            className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800"
          >
            {saveError}
          </div>
        )}

        {provider === 'ollama' ? (
          <div className="space-y-4">
            <div>
              <label
                htmlFor="ollama-base-url"
                className="block text-xs font-semibold uppercase tracking-wider text-[#6B6056]"
              >
                Ollama Base URL
              </label>
              <div className="mt-1.5 flex flex-col gap-2 sm:flex-row">
                <input
                  id="ollama-base-url"
                  type="url"
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  placeholder="http://192.168.1.50:11434"
                  className="min-w-0 flex-1 rounded-xl border border-[#E5DDD2] bg-[#FAF7F2] px-3.5 py-2.5 font-mono text-sm focus:border-[#C8553D] focus:bg-white focus:outline-none"
                  required
                />
                <button
                  type="button"
                  onClick={() => loadModels(baseUrl.trim())}
                  disabled={testing || saving || !baseUrl.trim()}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[#E5DDD2] bg-white px-3.5 py-2 text-xs font-semibold text-[#1F1B18] hover:bg-[#F2ECE3] disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${testing ? 'animate-spin' : ''}`} />
                  Test &amp; Refresh
                </button>
              </div>
              <p className="mt-1.5 text-xs text-[#6B6056]">
                On Unraid: use your server LAN IP (e.g.{' '}
                <code className="font-mono">http://192.168.1.x:11434</code>) or container name (
                <code className="font-mono">http://ollama:11434</code>) if sharing a custom Docker
                bridge network.
              </p>
            </div>

            {testStatus && (
              <div
                role="status"
                aria-live="polite"
                className={`flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-xs ${
                  testStatus.ok
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                    : 'border-rose-200 bg-rose-50 text-rose-800'
                }`}
              >
                {testStatus.ok ? (
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
                ) : (
                  <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
                )}
                <span>{testStatus.msg}</span>
              </div>
            )}

            <div>
              <label
                htmlFor="ollama-model"
                className="block text-xs font-semibold uppercase tracking-wider text-[#6B6056]"
              >
                Active Ollama Model
              </label>
              {models.length > 0 && (
                <select
                  aria-label="Select installed Ollama model"
                  value={models.some((m) => m.name === model) ? model : '__custom__'}
                  onChange={(e) => {
                    if (e.target.value !== '__custom__') setModel(e.target.value);
                  }}
                  className="mt-1.5 w-full rounded-xl border border-[#E5DDD2] bg-white px-3.5 py-2.5 font-mono text-sm focus:border-[#C8553D] focus:outline-none"
                >
                  {models.map((m) => (
                    <option key={m.name} value={m.name}>
                      {m.name}
                      {m.parameter_size ? ` (${m.parameter_size})` : ''}
                      {m.quantization_level ? ` · ${m.quantization_level}` : ''}
                    </option>
                  ))}
                  {!models.some((m) => m.name === model) && (
                    <option value="__custom__">Custom: {model || '(default)'}</option>
                  )}
                </select>
              )}
              <input
                id="ollama-model"
                type="text"
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder="qwen4:32b"
                className="mt-2 w-full rounded-xl border border-[#E5DDD2] bg-[#FAF7F2] px-3.5 py-2 font-mono text-sm focus:border-[#C8553D] focus:bg-white focus:outline-none"
                required
              />
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label
                  htmlFor="gemini-api-key"
                  className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-[#6B6056]"
                >
                  <KeyRound className="h-3.5 w-3.5 text-[#C8553D]" aria-hidden="true" />
                  Gemini API Key
                </label>
                <div className="flex items-center gap-2">
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                      geminiApiKeySet
                        ? 'bg-emerald-50 text-emerald-800'
                        : 'bg-amber-50 text-amber-900'
                    }`}
                  >
                    {geminiApiKeySet ? 'API key saved' : 'No key saved'}
                  </span>
                  {geminiApiKeySet && (
                    <button
                      type="button"
                      onClick={handleClearGeminiKey}
                      disabled={saving}
                      className="inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[11px] font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50"
                    >
                      <Trash2 className="h-3 w-3" aria-hidden="true" /> Clear key
                    </button>
                  )}
                </div>
              </div>
              <div className="mt-1.5 flex flex-col gap-2 sm:flex-row">
                <input
                  id="gemini-api-key"
                  type="password"
                  autoComplete="new-password"
                  required={!geminiApiKeySet}
                  value={geminiApiKeyInput}
                  onChange={(e) => setGeminiApiKeyInput(e.target.value)}
                  placeholder={
                    geminiApiKeySet
                      ? 'Saved (enter a new key only to replace it)'
                      : 'AIza... (from Google AI Studio)'
                  }
                  className="min-w-0 flex-1 rounded-xl border border-[#E5DDD2] bg-[#FAF7F2] px-3.5 py-2.5 font-mono text-sm focus:border-[#C8553D] focus:bg-white focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => testGeminiConnection(geminiApiKeyInput)}
                  disabled={geminiTesting || saving || (!geminiApiKeyInput.trim() && !geminiApiKeySet)}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[#E5DDD2] bg-white px-3.5 py-2 text-xs font-semibold text-[#1F1B18] hover:bg-[#F2ECE3] disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${geminiTesting ? 'animate-spin' : ''}`} />
                  Test &amp; Load Models
                </button>
              </div>
              <p className="mt-1.5 text-xs text-[#6B6056]">
                Stored server-side and never sent back to the browser. Bonus: when Gemini is active
                and no Whisper server is set, spoken Instagram Reels are automatically transcribed
                via Gemini&apos;s native audio input.
              </p>
            </div>

            {geminiStatus && (
              <div
                role="status"
                aria-live="polite"
                className={`flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-xs ${
                  geminiStatus.ok
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                    : 'border-rose-200 bg-rose-50 text-rose-800'
                }`}
              >
                {geminiStatus.ok ? (
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
                ) : (
                  <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
                )}
                <span>{geminiStatus.msg}</span>
              </div>
            )}

            <div>
              <label
                htmlFor="gemini-model"
                className="block text-xs font-semibold uppercase tracking-wider text-[#6B6056]"
              >
                Active Gemini Model
              </label>
              {geminiModels.length > 0 && (
                <select
                  aria-label="Select available Gemini model"
                  value={geminiModels.some((m) => m.name === geminiModel) ? geminiModel : '__custom__'}
                  onChange={(e) => {
                    if (e.target.value !== '__custom__') setGeminiModel(e.target.value);
                  }}
                  className="mt-1.5 w-full rounded-xl border border-[#E5DDD2] bg-white px-3.5 py-2.5 font-mono text-sm focus:border-[#C8553D] focus:outline-none"
                >
                  {geminiModels.map((m) => (
                    <option key={m.name} value={m.name}>
                      {m.name}
                      {m.display_name && m.display_name !== m.name ? ` (${m.display_name})` : ''}
                    </option>
                  ))}
                  {!geminiModels.some((m) => m.name === geminiModel) && (
                    <option value="__custom__">Custom: {geminiModel || '(default)'}</option>
                  )}
                </select>
              )}
              <input
                id="gemini-model"
                type="text"
                value={geminiModel}
                onChange={(e) => setGeminiModel(e.target.value)}
                placeholder="gemini-2.5-flash"
                className="mt-2 w-full rounded-xl border border-[#E5DDD2] bg-[#FAF7F2] px-3.5 py-2 font-mono text-sm focus:border-[#C8553D] focus:bg-white focus:outline-none"
                required
              />
            </div>
          </div>
        )}

        {/* Optional External Whisper Section for Spoken Reels/TikToks */}
        <div className="space-y-4 border-t border-[#E5DDD2] pt-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Mic className="h-5 w-5 text-[#3D6B56]" />
              <h2 className="font-display text-lg font-semibold text-[#1F1B18]">
                Whisper Audio Transcription <span className="text-xs font-normal text-[#6B6056]">(Optional)</span>
              </h2>
            </div>
            {settings && (
              <span
                className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                  settings.cookies_file_present
                    ? 'bg-emerald-50 text-emerald-800'
                    : 'bg-[#FAF7F2] text-[#6B6056]'
                }`}
              >
                {settings.cookies_file_present
                  ? 'cookies.txt detected'
                  : 'No cookies.txt mounted'}
              </span>
            )}
          </div>

          <div>
            <label
              htmlFor="whisper-base-url"
              className="block text-xs font-semibold uppercase tracking-wider text-[#6B6056]"
            >
              Whisper Server Base URL
            </label>
            <div className="mt-1.5 flex flex-col gap-2 sm:flex-row">
              <input
                id="whisper-base-url"
                type="url"
                value={whisperBaseUrl}
                onChange={(e) => setWhisperBaseUrl(e.target.value)}
                placeholder="http://192.168.1.50:8001 (leave blank to disable)"
                className="min-w-0 flex-1 rounded-xl border border-[#E5DDD2] bg-[#FAF7F2] px-3.5 py-2.5 font-mono text-sm focus:border-[#C8553D] focus:bg-white focus:outline-none"
              />
              <button
                type="button"
                onClick={() => testWhisperConnection(whisperBaseUrl)}
                disabled={whisperTesting || !whisperBaseUrl.trim()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[#E5DDD2] bg-white px-3.5 py-2 text-xs font-semibold text-[#1F1B18] hover:bg-[#F2ECE3] disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${whisperTesting ? 'animate-spin' : ''}`} />
                Test Whisper
              </button>
            </div>
            <p className="mt-1.5 text-xs text-[#6B6056]">
              Point to an OpenAI-compatible Whisper container on your Unraid GPU (e.g.{' '}
              <code className="font-mono">speaches</code> or{' '}
              <code className="font-mono">faster-whisper-server</code>) to automatically transcribe
              spoken Instagram Reels &amp; TikToks when the caption doesn&apos;t list the recipe.
            </p>
          </div>

          {whisperStatus && (
            <div
              role="status"
              aria-live="polite"
              className={`flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-xs ${
                whisperStatus.ok
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                  : 'border-rose-200 bg-rose-50 text-rose-800'
              }`}
            >
              {whisperStatus.ok ? (
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
              ) : (
                <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
              )}
              <span>{whisperStatus.msg}</span>
            </div>
          )}

          <div>
            <label
              htmlFor="whisper-model"
              className="block text-xs font-semibold uppercase tracking-wider text-[#6B6056]"
            >
              Whisper Model
            </label>
            {whisperModels.length > 0 && (
              <select
                aria-label="Select Whisper model"
                value={whisperModels.includes(whisperModel) ? whisperModel : '__custom__'}
                onChange={(e) => {
                  if (e.target.value !== '__custom__') setWhisperModel(e.target.value);
                }}
                className="mt-1.5 w-full rounded-xl border border-[#E5DDD2] bg-white px-3.5 py-2 font-mono text-sm focus:border-[#C8553D] focus:outline-none"
              >
                {whisperModels.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
                {!whisperModels.includes(whisperModel) && (
                  <option value="__custom__">
                    Custom: {whisperModel.trim() || '(default)'}
                  </option>
                )}
              </select>
            )}
            <input
              id="whisper-model"
              type="text"
              value={whisperModel}
              onChange={(e) => setWhisperModel(e.target.value)}
              placeholder="Systran/faster-whisper-small"
              className="mt-2 w-full rounded-xl border border-[#E5DDD2] bg-[#FAF7F2] px-3.5 py-2 font-mono text-sm focus:border-[#C8553D] focus:bg-white focus:outline-none"
            />
          </div>
        </div>

        <div className="flex items-center justify-between pt-2">
          {savedToast ? (
            <span role="status" aria-live="polite" className="text-xs font-semibold text-emerald-700">
              Settings saved!
            </span>
          ) : (
            <span />
          )}
          <button
            type="submit"
            disabled={saving || settings === null}
            className="rounded-xl bg-[#C8553D] px-5 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-[#A9422D] disabled:opacity-50"
          >
            {saving ? 'Saving...' : 'Save Settings'}
          </button>
        </div>
      </form>

      {/* Cooking Workflow Preference */}
      <div className="space-y-3 rounded-2xl border border-[#E5DDD2] bg-white p-6 shadow-2xs">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <ChefHat className="h-5 w-5 text-[#3D6B56]" />
            <div>
              <h2 className="font-display text-lg font-semibold text-[#1F1B18]">
                Cooking Workflow
              </h2>
              <p className="text-xs text-[#6B6056]">
                Choose whether recipes open in Prepare First mode (lettered prep bowls) or Cookbook
                mode (flowing cookbook-style steps).
              </p>
            </div>
          </div>

          <button
            type="button"
            role="switch"
            aria-label="Mise en Place"
            aria-checked={miseEnPlaceEnabled}
            onClick={() => setMiseEnPlaceEnabled(!miseEnPlaceEnabled)}
            className={`inline-flex items-center gap-2.5 rounded-xl border px-3.5 py-2 text-xs font-semibold transition ${
              miseEnPlaceEnabled
                ? 'border-[#3D6B56]/30 bg-[#EFF5F2] text-[#2E5443] hover:bg-[#E1EDE7]'
                : 'border-[#C8553D]/30 bg-[#FDF1EE] text-[#C8553D] hover:bg-[#F9E3DD]'
            }`}
          >
            <span>Mise en Place</span>
            <span
              aria-hidden="true"
              className={`relative inline-flex h-5 w-9 items-center rounded-full transition ${
                miseEnPlaceEnabled ? 'bg-[#3D6B56]' : 'bg-[#C8BEB0]'
              }`}
            >
              <span
                className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow-2xs transition ${
                  miseEnPlaceEnabled ? 'translate-x-4.5' : 'translate-x-1'
                }`}
              />
            </span>
          </button>
        </div>

        <p className="text-xs text-[#6B6056]">
          {miseEnPlaceEnabled
            ? 'Prepare First is active: Cook Mode opens on your color-coded lettered prep bowls (Bowl A, Bowl B…) first, recipe steps highlight matching (Bowl A) tags, and Back from Cook returns to Prepare before returning to the recipe.'
            : 'Cookbook mode is active: recipes render as flowing numbered cookbook-style steps (hiding bowl letters and prep cards), with marinades and prep woven naturally in order.'}
        </p>

        {/* Batch Upgrade Existing Recipes */}
        <div className="space-y-2.5 border-t border-[#F2ECE3] pt-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-xs font-semibold text-[#1F1B18]">
                Update Existing Recipes with Prep Bowls &amp; Cookbook Prose
              </p>
              <p className="text-[11px] text-[#6B6056]">
                Runs your active AI provider over saved recipes to organize 1-bowl-per-card prep,
                add inline <code className="font-mono">(Bowl A)</code> references, and generate
                parity-verified Cookbook prose steps (saved as a new version so nothing is lost).
              </p>
            </div>
            <div className="flex items-center gap-2">
              {backfillState?.running ? (
                <button
                  type="button"
                  onClick={() => backfillAbortRef.current?.abort()}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-800 hover:bg-rose-100"
                >
                  Cancel
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleBackfillPrepBowls}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[#3D6B56]/30 bg-[#EFF5F2] px-3 py-1.5 text-xs font-semibold text-[#2E5443] hover:bg-[#E1EDE7]"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  Update Existing Recipes
                </button>
              )}
            </div>
          </div>

          <label className="inline-flex items-center gap-2 text-xs text-[#6B6056]">
            <input
              type="checkbox"
              checked={backfillIncludeUpdated}
              disabled={Boolean(backfillState?.running)}
              onChange={(e) => setBackfillIncludeUpdated(e.target.checked)}
              className="rounded border-[#C8BEB0] accent-[#3D6B56]"
            />
            Also re-generate recipes that already have Prep Bowls &amp; Cookbook prose
          </label>

          {backfillState && (
            <div
              role="status"
              aria-live="polite"
              className="space-y-1.5 rounded-xl border border-[#E5DDD2] bg-[#FAF7F2] px-3.5 py-2.5 text-xs"
            >
              {backfillState.running ? (
                <>
                  <div className="flex items-center justify-between gap-2 font-medium text-[#1F1B18]">
                    <span className="truncate">
                      {backfillState.total > 0
                        ? `Processing ${Math.min(backfillState.processed + 1, backfillState.total)}/${backfillState.total}: ${backfillState.currentTitle}`
                        : backfillState.currentTitle}
                    </span>
                    <span className="shrink-0 font-mono text-[11px] text-[#2E5443]">
                      {backfillState.updated} updated · {backfillState.skipped} skipped
                    </span>
                  </div>
                  {backfillState.total > 0 && (
                    <div
                      role="progressbar"
                      aria-label="Updating existing recipes"
                      aria-valuenow={Math.round(
                        (backfillState.processed / backfillState.total) * 100
                      )}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      className="h-1.5 w-full overflow-hidden rounded-full bg-white"
                    >
                      <div
                        className="h-full rounded-full bg-[#3D6B56] transition-all"
                        style={{
                          width: `${Math.round(
                            (backfillState.processed / backfillState.total) * 100
                          )}%`,
                        }}
                      />
                    </div>
                  )}
                </>
              ) : (
                <div className="font-medium text-[#2E5443]">
                  {backfillState.cancelled ? 'Cancelled — ' : 'Done — '}
                  Updated <strong>{backfillState.updated}</strong> recipe
                  {backfillState.updated === 1 ? '' : 's'}
                  {backfillState.skipped > 0 ? `, skipped ${backfillState.skipped}` : ''}
                  {backfillState.errors.length > 0
                    ? `, ${backfillState.errors.length} failed`
                    : ''}
                  .
                </div>
              )}
              {backfillState.errors.length > 0 && (
                <ul className="space-y-0.5 text-[11px] text-rose-800">
                  {backfillState.errors.map((errMsg, idx) => (
                    <li key={idx}>• {errMsg}</li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Phone Share Setup (iOS Shortcut + Android PWA) */}
      <div className="space-y-4 rounded-2xl border border-[#E5DDD2] bg-white p-6 shadow-2xs">
        <div className="flex items-center gap-2 border-b border-[#E5DDD2] pb-3">
          <Smartphone className="h-5 w-5 text-[#C8553D]" />
          <h2 className="font-display text-lg font-semibold text-[#1F1B18]">
            Share Reels from Your Phone
          </h2>
        </div>

        <div className="space-y-2 text-xs text-[#6B6056]">
          <p className="font-semibold text-[#1F1B18]">iOS (Apple Shortcuts — 30-second setup)</p>
          <ol className="list-decimal space-y-1 pl-4">
            <li>
              Open the <strong>Shortcuts</strong> app → create a new Shortcut named{' '}
              <strong>Save to Cookerer</strong> and enable <em>Show in Share Sheet</em> for{' '}
              <em>URLs</em> and <em>Text</em>.
            </li>
            <li>
              Add <strong>URL Encode</strong> on <em>Shortcut Input</em>, then add{' '}
              <strong>Open URLs</strong> with the template below + the encoded input:
            </li>
          </ol>
          <div className="flex items-center gap-2 pt-1">
            <input
              ref={shortcutInputRef}
              type="text"
              readOnly
              aria-label="Cookerer iOS Shortcut URL template"
              value={shortcutUrlTemplate}
              onFocus={(e) => e.target.select()}
              className="min-w-0 flex-1 rounded-xl border border-[#E5DDD2] bg-[#FAF7F2] px-3 py-2 font-mono text-xs text-[#1F1B18]"
            />
            <button
              type="button"
              onClick={handleCopyShortcutUrl}
              className="inline-flex items-center gap-1 rounded-xl border border-[#E5DDD2] bg-white px-3 py-2 text-xs font-semibold text-[#1F1B18] hover:bg-[#F2ECE3]"
            >
              {copiedShortcut ? (
                <>
                  <Check className="h-3.5 w-3.5 text-emerald-600" /> Copied
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" /> Copy
                </>
              )}
            </button>
            <span className="sr-only" role="status" aria-live="polite">
              {copiedShortcut ? 'Shortcut URL template copied to clipboard.' : ''}
            </span>
          </div>
        </div>

        <div className="space-y-1 border-t border-[#F2ECE3] pt-3 text-xs text-[#6B6056]">
          <p className="font-semibold text-[#1F1B18]">Android (PWA Share Sheet)</p>
          <p>
            Open Cookerer over HTTPS (e.g. via Tailscale Serve or reverse proxy) in Chrome and tap{' '}
            <strong>Install App / Add to Home Screen</strong>. Cookerer will appear directly in
            Instagram&apos;s and TikTok&apos;s Share menu.
          </p>
        </div>
      </div>

      {settings && (
        <div className="space-y-2 rounded-2xl border border-[#E5DDD2] bg-white/80 p-5 text-xs text-[#6B6056]">
          <div className="flex items-center gap-2 font-semibold text-[#1F1B18]">
            <Database className="h-4 w-4 text-[#3D6B56]" /> Storage &amp; Container Environment
          </div>
          <div>
            SQLite database:{' '}
            <code className="font-mono text-[#1F1B18]">{settings.database_path}</code>
          </div>
          <div>
            Cookies file path:{' '}
            <code className="font-mono text-[#1F1B18]">{settings.ytdlp_cookies_path}</code>
          </div>
          <div>
            Env defaults:{' '}
            <code className="font-mono">{settings.env_defaults.llm_provider ?? 'ollama'}</code> ·{' '}
            <code className="font-mono">{settings.env_defaults.ollama_base_url}</code> ·{' '}
            <code className="font-mono">{settings.env_defaults.ollama_model}</code>
            {settings.env_defaults.gemini_model && (
              <>
                {' '}
                · <code className="font-mono">{settings.env_defaults.gemini_model}</code>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
