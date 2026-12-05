import { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, Database, RefreshCw, Server, XCircle } from 'lucide-react';
import { api } from '../api/client';
import { HEALTH_REFRESH_EVENT } from '../App';
import type { OllamaModelInfo, SettingsOut } from '../types/recipe';

export function SettingsPage() {
  const [settings, setSettings] = useState<SettingsOut | null>(null);
  const [baseUrl, setBaseUrl] = useState('');
  const [model, setModel] = useState('');
  const [models, setModels] = useState<OllamaModelInfo[]>([]);
  const [testing, setTesting] = useState(false);
  const [testStatus, setTestStatus] = useState<{ ok: boolean; msg: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedToast, setSavedToast] = useState(false);

  const testAbortRef = useRef<AbortController | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      testAbortRef.current?.abort();
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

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
      if (testAbortRef.current === controller) {
        setTesting(false);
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
        setBaseUrl(s.ollama_base_url);
        setModel(s.ollama_model);
        loadModels(s.ollama_base_url);
      })
      .catch((err) => {
        if (!mounted) return;
        setSaveError(err instanceof Error ? err.message : 'Failed to load settings.');
      });
    return () => {
      mounted = false;
    };
  }, [loadModels]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    setSaveError(null);
    setSavedToast(false);
    try {
      const updated = await api.updateSettings({
        ollama_base_url: baseUrl.trim(),
        ollama_model: model.trim(),
      });
      const prevUrl = settings?.ollama_base_url;
      setSettings(updated);
      setBaseUrl(updated.ollama_base_url);
      setModel(updated.ollama_model);
      setSavedToast(true);
      window.dispatchEvent(new Event(HEALTH_REFRESH_EVENT));
      if (prevUrl !== updated.ollama_base_url) {
        loadModels(updated.ollama_base_url);
      }
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      toastTimerRef.current = window.setTimeout(() => setSavedToast(false), 3000);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Failed to save settings.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div>
        <h1 className="font-display text-3xl font-semibold text-[#1F1B18]">Settings</h1>
        <p className="mt-1 text-sm text-[#6B6056]">
          Point Cookerer at your Unraid Ollama instance and switch models live without restarting
          the container.
        </p>
      </div>

      <form
        onSubmit={handleSave}
        className="space-y-5 rounded-2xl border border-[#E5DDD2] bg-white p-6 shadow-2xs"
      >
        <div className="flex items-center gap-2 border-b border-[#E5DDD2] pb-3">
          <Server className="h-5 w-5 text-[#C8553D]" />
          <h2 className="font-display text-lg font-semibold text-[#1F1B18]">Ollama Connection</h2>
        </div>

        {saveError && (
          <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800">
            {saveError}
          </div>
        )}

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
              disabled={testing || !baseUrl.trim()}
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
            Active Model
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
                <option value="__custom__">Custom: {model}</option>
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

        <div className="flex items-center justify-between pt-2">
          {savedToast ? (
            <span className="text-xs font-semibold text-emerald-700">Settings saved!</span>
          ) : (
            <span />
          )}
          <button
            type="submit"
            disabled={saving}
            className="rounded-xl bg-[#C8553D] px-5 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-[#A9422D] disabled:opacity-50"
          >
            {saving ? 'Saving...' : 'Save Settings'}
          </button>
        </div>
      </form>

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
            Env defaults:{' '}
            <code className="font-mono">{settings.env_defaults.ollama_base_url}</code> ·{' '}
            <code className="font-mono">{settings.env_defaults.ollama_model}</code>
          </div>
        </div>
      )}
    </div>
  );
}
