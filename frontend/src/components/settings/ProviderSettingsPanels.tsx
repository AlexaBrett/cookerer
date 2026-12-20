import { useEffect, useState, type ReactNode } from 'react';
import type { UseFormRegister, UseFormRegisterReturn, UseFormSetValue } from 'react-hook-form';
import { AlertCircle, CheckCircle2, ChevronDown, ChevronUp, KeyRound, Mic, RefreshCw, Trash2, XCircle } from 'lucide-react';
import type { StatusMsg } from '../../hooks/useProviderTest';
import type {
  AnthropicModelInfo, GeminiModelInfo, OllamaModelInfo, OpenAIModelInfo, SettingsOut,
} from '../../types/recipe';
import {
  describeAudioTranscriptionMode,
  OPENAI_OFFICIAL_BASE_URL,
  resolveInitialProviderTab,
  type ProviderTabId,
} from '../../utils/audioTranscriptionStatus';
import { Alert, Badge, Button, Field, HoverCard, INPUT_BASE_CLS, INPUT_CLS } from '../ui';

export interface SettingsFormValues {
  providerTab: ProviderTabId;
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
  whisperApiKeyInput: string;
  whisperModel: string;
}

export const DEFAULT_SETTINGS_FORM: SettingsFormValues = {
  providerTab: 'ollama', baseUrl: '', model: '', geminiApiKeyInput: '', geminiModel: 'gemini-2.5-flash',
  openaiBaseUrl: OPENAI_OFFICIAL_BASE_URL, openaiApiKeyInput: '', openaiModel: 'gpt-4o-mini',
  anthropicApiKeyInput: '', anthropicModel: 'claude-sonnet-4-5', whisperBaseUrl: '', whisperApiKeyInput: '', whisperModel: '',
};

const OPENAI_COMPAT_PRESETS = [
  { label: 'OpenRouter', url: 'https://openrouter.ai/api/v1', model: 'anthropic/claude-sonnet-4.5' },
  { label: 'Groq', url: 'https://api.groq.com/openai/v1', model: 'llama-3.3-70b-versatile' },
  { label: 'DeepSeek', url: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  { label: 'Mistral', url: 'https://api.mistral.ai/v1', model: 'mistral-large-latest' },
  { label: 'xAI', url: 'https://api.x.ai/v1', model: 'grok-3-mini' },
  { label: 'LM Studio', url: 'http://192.168.1.50:1234/v1', model: '' },
  { label: 'vLLM', url: 'http://192.168.1.50:8000/v1', model: '' },
  { label: 'llama.cpp', url: 'http://192.168.1.50:8080/v1', model: '' },
] as const;

const WHISPER_PRESETS = [
  { label: 'Default / Auto', url: '', model: '' },
  { label: 'Groq Whisper', url: 'https://api.groq.com/openai/v1', model: 'whisper-large-v3-turbo' },
  { label: 'OpenAI Whisper', url: 'https://api.openai.com/v1', model: 'whisper-1' },
  { label: 'Local Whisper (Speaches)', url: 'http://192.168.1.50:8001', model: 'Systran/faster-whisper-small' },
] as const;

const URL_INPUT_CLS = `${INPUT_BASE_CLS} min-w-0 flex-1 px-3.5 py-2.5 font-mono text-sm`;

export function toOrigin(raw: string | undefined): string {
  try {
    const u = new URL((raw ?? '').trim());
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.origin.toLowerCase() : '';
  } catch {
    return '';
  }
}

export function toFormValues(s: SettingsOut): SettingsFormValues {
  const provider = s.llm_provider || 'ollama';
  const openaiBaseUrl = s.openai_base_url || OPENAI_OFFICIAL_BASE_URL;
  return {
    providerTab: resolveInitialProviderTab(provider, openaiBaseUrl),
    baseUrl: s.ollama_base_url,
    model: s.ollama_model,
    geminiApiKeyInput: '',
    geminiModel: s.gemini_model || 'gemini-2.5-flash',
    openaiBaseUrl,
    openaiApiKeyInput: '',
    openaiModel: s.openai_model || 'gpt-4o-mini',
    anthropicApiKeyInput: '',
    anthropicModel: s.anthropic_model || 'claude-sonnet-4-5',
    whisperBaseUrl: s.whisper_base_url || '',
    whisperApiKeyInput: '',
    whisperModel: s.whisper_model || '',
  };
}

function addIfNonEmpty(target: Record<string, string>, key: string, raw: string) {
  const trimmed = raw.trim();
  if (trimmed) target[key] = trimmed;
}

export function buildSettingsPayload(formData: SettingsFormValues): Record<string, string> {
  const whisperUrl = formData.whisperBaseUrl.trim();
  const backendProvider = formData.providerTab === 'chatgpt' ? 'openai_compatible' : formData.providerTab;
  const payload: Record<string, string> = {
    llm_provider: backendProvider,
    whisper_base_url: whisperUrl,
  };
  addIfNonEmpty(payload, 'whisper_model', formData.whisperModel);
  if (whisperUrl) addIfNonEmpty(payload, 'whisper_api_key', formData.whisperApiKeyInput);

  if (formData.providerTab === 'ollama') {
    addIfNonEmpty(payload, 'ollama_base_url', formData.baseUrl);
    addIfNonEmpty(payload, 'ollama_model', formData.model);
  } else if (formData.providerTab === 'gemini') {
    addIfNonEmpty(payload, 'gemini_model', formData.geminiModel);
    addIfNonEmpty(payload, 'gemini_api_key', formData.geminiApiKeyInput);
  } else if (formData.providerTab === 'anthropic') {
    addIfNonEmpty(payload, 'anthropic_model', formData.anthropicModel);
    addIfNonEmpty(payload, 'anthropic_api_key', formData.anthropicApiKeyInput);
  } else if (formData.providerTab === 'chatgpt') {
    payload.openai_base_url = OPENAI_OFFICIAL_BASE_URL;
    addIfNonEmpty(payload, 'openai_model', formData.openaiModel);
    addIfNonEmpty(payload, 'openai_api_key', formData.openaiApiKeyInput);
  } else {
    addIfNonEmpty(payload, 'openai_base_url', formData.openaiBaseUrl);
    addIfNonEmpty(payload, 'openai_model', formData.openaiModel);
    addIfNonEmpty(payload, 'openai_api_key', formData.openaiApiKeyInput);
  }
  return payload;
}

export function StatusBanner({ status }: { status: StatusMsg }) {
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

function DisconnectedModelIndicator({
  connectionFailed,
  connectHint,
}: {
  connectionFailed: boolean;
  connectHint: string;
}) {
  return (
    <HoverCard
      align="field"
      width="md"
      triggerAriaLabel={connectionFailed ? 'Provider connection failed — view details' : 'Provider not connected — view details'}
      trigger={<AlertCircle className="h-4 w-4 text-rose-600" aria-hidden="true" />}
    >
      <div className="space-y-1.5">
        <p className="font-semibold text-ink">
          {connectionFailed ? 'Provider connection failed' : 'Provider not connected'}
        </p>
        <p>
          Models appear as a dropdown once this provider is connected. {connectHint}
        </p>
        <p className="border-t border-sand pt-1.5 text-[11px]">
          Until connected, you can still type any model name manually below.
        </p>
      </div>
    </HoverCard>
  );
}

export function ModelPickerField({
  id, label, selectAriaLabel, value, onSelectOption, registration, options, placeholder, required = false,
  testing = false, status, connectHint,
}: {
  id: string; label: string; selectAriaLabel: string; value: string;
  onSelectOption: (v: string) => void; registration: UseFormRegisterReturn;
  options: { value: string; label: string }[]; placeholder: string; required?: boolean;
  testing?: boolean; status?: StatusMsg; connectHint?: string;
}) {
  const known = options.some((o) => o.value === value);
  const showDisconnected = Boolean(connectHint) && !testing && !status?.ok;
  return (
    <Field
      label={label}
      htmlFor={id}
      labelSuffix={
        showDisconnected && connectHint ? (
          <DisconnectedModelIndicator connectionFailed={status?.ok === false} connectHint={connectHint} />
        ) : undefined
      }
    >
      {options.length > 0 && (
        <select
          aria-label={selectAriaLabel}
          value={known ? value : '__custom__'}
          onChange={(e) => e.target.value !== '__custom__' && onSelectOption(e.target.value)}
          className="mb-2 w-full rounded-xl border border-border-warm bg-white px-3.5 py-2.5 font-mono text-sm focus:border-terracotta focus:outline-none"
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
        <label htmlFor={id} className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-ink-muted">
          <KeyRound className="h-3.5 w-3.5 text-terracotta" aria-hidden="true" /> {label}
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
          className={URL_INPUT_CLS}
          {...registration}
        />
        {action}
      </div>
      <p className="mt-1.5 text-xs text-ink-muted">{hint}</p>
    </div>
  );
}

interface ProviderPanelBase {
  values: SettingsFormValues;
  register: UseFormRegister<SettingsFormValues>;
  setValue: UseFormSetValue<SettingsFormValues>;
  saving: boolean;
}

export function OllamaPanel({
  values, register, setValue, saving, testing, status, items, onTest,
}: ProviderPanelBase & { testing: boolean; status: StatusMsg; items: OllamaModelInfo[]; onTest: () => void }) {
  return (
    <div className="space-y-4">
      <Field
        label="Ollama Base URL"
        htmlFor="ollama-base-url"
        hint={<>On Unraid: use your server LAN IP (e.g. <code className="font-mono">http://192.168.1.x:11434</code>) or container name (<code className="font-mono">http://ollama:11434</code>).</>}
      >
        <div className="flex flex-col gap-2 sm:flex-row">
          <input id="ollama-base-url" type="url" placeholder="http://192.168.1.50:11434" className={URL_INPUT_CLS} required {...register('baseUrl')} />
          <Button variant="secondary" size="sm" onClick={onTest} disabled={testing || saving || !values.baseUrl.trim()} icon={<RefreshCw className={`h-3.5 w-3.5 ${testing ? 'animate-spin' : ''}`} />}>
            Test &amp; Refresh
          </Button>
        </div>
      </Field>
      <StatusBanner status={status} />
      <ModelPickerField
        id="ollama-model" label="Active Ollama Model" selectAriaLabel="Select installed Ollama model"
        value={values.model} onSelectOption={(v) => setValue('model', v, { shouldDirty: true })} registration={register('model')}
        placeholder="qwen4:32b" required testing={testing} status={status}
        connectHint="Check your Ollama Base URL above and click Test & Refresh (or Save Settings) to fetch installed models."
        options={items.map((m) => ({
          value: m.name,
          label: `${m.name}${m.parameter_size ? ` (${m.parameter_size})` : ''}${m.quantization_level ? ` · ${m.quantization_level}` : ''}`,
        }))}
      />
    </div>
  );
}

export function GeminiPanel({
  values, register, setValue, saving, keySet, testing, status, items, onTest, onClearKey,
}: ProviderPanelBase & { keySet: boolean; testing: boolean; status: StatusMsg; items: GeminiModelInfo[]; onTest: () => void; onClearKey: () => void }) {
  return (
    <div className="space-y-4">
      <ApiKeyRow
        id="gemini-api-key" label="Gemini API Key" keySet={keySet} saving={saving}
        placeholder="AIza... (from Google AI Studio)" registration={register('geminiApiKeyInput')} onClear={onClearKey}
        action={
          <Button variant="secondary" size="sm" onClick={onTest} disabled={testing || saving || (!values.geminiApiKeyInput.trim() && !keySet)} icon={<RefreshCw className={`h-3.5 w-3.5 ${testing ? 'animate-spin' : ''}`} />}>
            Test &amp; Load Models
          </Button>
        }
        hint="Stored server-side and never sent back to the browser. Includes built-in audio transcription for spoken Reels."
      />
      <StatusBanner status={status} />
      <ModelPickerField
        id="gemini-model" label="Active Gemini Model" selectAriaLabel="Select available Gemini model"
        value={values.geminiModel} onSelectOption={(v) => setValue('geminiModel', v, { shouldDirty: true })} registration={register('geminiModel')}
        placeholder="gemini-2.5-flash" required testing={testing} status={status}
        connectHint="Enter your Gemini API key above and click Test & Load Models (or Save Settings)."
        options={items.map((m) => ({
          value: m.name,
          label: `${m.name}${m.display_name && m.display_name !== m.name ? ` (${m.display_name})` : ''}`,
        }))}
      />
    </div>
  );
}

export function AnthropicPanel({
  values, register, setValue, saving, keySet, testing, status, items, onTest, onClearKey,
}: ProviderPanelBase & { keySet: boolean; testing: boolean; status: StatusMsg; items: AnthropicModelInfo[]; onTest: () => void; onClearKey: () => void }) {
  return (
    <div className="space-y-4">
      <ApiKeyRow
        id="anthropic-api-key" label="Anthropic API Key" keySet={keySet} saving={saving}
        placeholder="sk-ant-... (from console.anthropic.com)" registration={register('anthropicApiKeyInput')} onClear={onClearKey}
        action={
          <Button variant="secondary" size="sm" onClick={onTest} disabled={testing || saving || (!values.anthropicApiKeyInput.trim() && !keySet)} icon={<RefreshCw className={`h-3.5 w-3.5 ${testing ? 'animate-spin' : ''}`} />}>
            Test &amp; Load Models
          </Button>
        }
        hint="Stored server-side and never sent back to the browser. Uses Anthropic's Messages API with structured tool output."
      />
      <StatusBanner status={status} />
      <ModelPickerField
        id="anthropic-model" label="Active Claude Model" selectAriaLabel="Select available Claude model"
        value={values.anthropicModel} onSelectOption={(v) => setValue('anthropicModel', v, { shouldDirty: true })} registration={register('anthropicModel')}
        placeholder="claude-sonnet-4-5" required testing={testing} status={status}
        connectHint="Enter your Anthropic API key above and click Test & Load Models (or Save Settings)."
        options={items.map((m) => ({
          value: m.name,
          label: `${m.name}${m.display_name && m.display_name !== m.name ? ` (${m.display_name})` : ''}`,
        }))}
      />
    </div>
  );
}

export function ChatGPTPanel({
  values, register, setValue, saving, openaiApiKeySet, savedOpenaiBaseUrl, testing, status, items, onTest, onClearKey,
}: ProviderPanelBase & {
  openaiApiKeySet: boolean; savedOpenaiBaseUrl?: string; testing: boolean; status: StatusMsg;
  items: OpenAIModelInfo[]; onTest: () => void; onClearKey: () => void;
}) {
  const savedIsOpenAI = toOrigin(savedOpenaiBaseUrl) === toOrigin(OPENAI_OFFICIAL_BASE_URL);
  const keySet = openaiApiKeySet && savedIsOpenAI;

  return (
    <div className="space-y-4">
      <ApiKeyRow
        id="chatgpt-api-key" label="OpenAI API Key" keySet={keySet} saving={saving}
        placeholder="sk-... (from platform.openai.com)" registration={register('openaiApiKeyInput')} onClear={onClearKey}
        action={
          <Button variant="secondary" size="sm" onClick={onTest} disabled={testing || saving || (!values.openaiApiKeyInput.trim() && !keySet)} icon={<RefreshCw className={`h-3.5 w-3.5 ${testing ? 'animate-spin' : ''}`} />}>
            Test &amp; Load Models
          </Button>
        }
        hint="Stored server-side and never sent back to the browser. Includes built-in Whisper audio transcription for spoken Reels."
      />
      <StatusBanner status={status} />
      <ModelPickerField
        id="chatgpt-model" label="Active ChatGPT Model" selectAriaLabel="Select available ChatGPT model"
        value={values.openaiModel} onSelectOption={(v) => setValue('openaiModel', v, { shouldDirty: true })} registration={register('openaiModel')}
        placeholder="gpt-4o-mini" required testing={testing} status={status}
        connectHint="Enter your OpenAI API key above and click Test & Load Models (or Save Settings)."
        options={items.map((m) => ({
          value: m.name,
          label: `${m.name}${m.owned_by ? ` (${m.owned_by})` : ''}`,
        }))}
      />
    </div>
  );
}

export function OpenAIPanel({
  values, register, setValue, saving, openaiApiKeySet, savedOpenaiBaseUrl, testing, status, items, onResetTest, onTest, onClearKey,
}: ProviderPanelBase & {
  openaiApiKeySet: boolean; savedOpenaiBaseUrl?: string; testing: boolean; status: StatusMsg;
  items: OpenAIModelInfo[]; onResetTest: () => void; onTest: () => void; onClearKey: () => void;
}) {
  const savedOrigin = toOrigin(savedOpenaiBaseUrl);
  const originMatches = Boolean(savedOrigin) && toOrigin(values.openaiBaseUrl) === savedOrigin;
  const effectiveKeySet = openaiApiKeySet && originMatches;

  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <span className="block text-xs font-semibold uppercase tracking-wider text-ink-muted">Quick Presets</span>
        <div className="flex flex-wrap gap-1.5">
          {OPENAI_COMPAT_PRESETS.map((preset) => {
            const active = values.openaiBaseUrl.trim().replace(/\/+$/, '').toLowerCase() === preset.url.toLowerCase();
            return (
              <button
                key={preset.label}
                type="button"
                aria-pressed={active}
                disabled={saving}
                onClick={() => {
                  const originChanged = toOrigin(values.openaiBaseUrl) !== toOrigin(preset.url);
                  onResetTest();
                  setValue('openaiBaseUrl', preset.url, { shouldDirty: true });
                  if (originChanged) setValue('openaiApiKeyInput', '');
                  if (preset.model) setValue('openaiModel', preset.model, { shouldDirty: true });
                }}
                className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
                  active ? 'border-ink bg-ink text-white' : 'border-border-warm bg-cream text-ink-muted hover:border-terracotta/40 hover:text-ink'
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
        hint={<>Works with OpenRouter, Groq, DeepSeek, Mistral, xAI, LM Studio, vLLM, llama.cpp, LocalAI, and LiteLLM (include <code className="font-mono">/v1</code>).</>}
      >
        <div className="flex flex-col gap-2 sm:flex-row">
          <input id="openai-base-url" type="url" placeholder="https://openrouter.ai/api/v1" className={URL_INPUT_CLS} required {...register('openaiBaseUrl')} />
          <Button variant="secondary" size="sm" onClick={onTest} disabled={testing || saving || !values.openaiBaseUrl.trim()} icon={<RefreshCw className={`h-3.5 w-3.5 ${testing ? 'animate-spin' : ''}`} />}>
            Test &amp; Load Models
          </Button>
        </div>
      </Field>

      <ApiKeyRow
        id="openai-api-key" label="API Key" keySet={effectiveKeySet} optional saving={saving}
        placeholder="sk-... (leave blank for keyless local servers)" registration={register('openaiApiKeyInput')} onClear={onClearKey}
        hint={
          openaiApiKeySet && !originMatches
            ? 'Endpoint host changed — saving without entering a new key will clear the previously saved key so it is never sent to a different server.'
            : 'Stored server-side and never sent back to the browser. Saved keys are only sent to the matching saved endpoint host.'
        }
      />

      <StatusBanner status={status} />
      <ModelPickerField
        id="openai-model" label="Active Model" selectAriaLabel="Select available model"
        value={values.openaiModel} onSelectOption={(v) => setValue('openaiModel', v, { shouldDirty: true })} registration={register('openaiModel')}
        placeholder="llama-3.3-70b-versatile" required testing={testing} status={status}
        connectHint="Pick a preset or enter a Base URL above, then click Test & Load Models (or Save Settings)."
        options={items.map((m) => ({
          value: m.name,
          label: `${m.name}${m.owned_by ? ` (${m.owned_by})` : ''}`,
        }))}
      />
    </div>
  );
}

function WhisperCustomControls({
  values, register, setValue, saving, settings, testing, status, items, onResetTest, onTest, onClearKey, onKeepExpanded,
}: ProviderPanelBase & {
  settings: SettingsOut | null; testing: boolean; status: StatusMsg; items: string[];
  onResetTest: () => void; onTest: () => void; onClearKey: () => void; onKeepExpanded: () => void;
}) {
  const hasCustomUrl = Boolean(values.whisperBaseUrl.trim());
  const savedOrigin = toOrigin(settings?.whisper_base_url);
  const originMatches = Boolean(savedOrigin) && toOrigin(values.whisperBaseUrl) === savedOrigin;
  const whisperApiKeySet = Boolean(settings?.whisper_api_key_set);
  const effectiveKeySet = whisperApiKeySet && originMatches;

  return (
    <div id="whisper-custom-controls" className="space-y-4">
      <div className="space-y-1.5">
        <span className="block text-xs font-semibold uppercase tracking-wider text-ink-muted">Transcription Presets</span>
        <div className="flex flex-wrap gap-1.5">
          {WHISPER_PRESETS.map((preset) => {
            const normCur = values.whisperBaseUrl.trim().replace(/\/+$/, '').toLowerCase();
            const active = normCur === preset.url.toLowerCase();
            return (
              <button
                key={preset.label}
                type="button"
                aria-pressed={active}
                disabled={saving}
                onClick={() => {
                  const originChanged = toOrigin(values.whisperBaseUrl) !== toOrigin(preset.url);
                  onResetTest();
                  setValue('whisperBaseUrl', preset.url, { shouldDirty: true });
                  if (!preset.url || originChanged) setValue('whisperApiKeyInput', '');
                  if (preset.model) setValue('whisperModel', preset.model, { shouldDirty: true });
                }}
                className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
                  active ? 'border-ink bg-ink text-white' : 'border-border-warm bg-cream text-ink-muted hover:border-terracotta/40 hover:text-ink'
                }`}
              >
                {preset.label}
              </button>
            );
          })}
        </div>
      </div>

      <Field
        label="Custom Transcription Base URL"
        htmlFor="whisper-base-url"
        hint={<>Leave blank for automatic / captions-only, or point to Groq, OpenAI, or a local <code className="font-mono">speaches</code> / <code className="font-mono">faster-whisper-server</code> container.</>}
      >
        <div className="flex flex-col gap-2 sm:flex-row">
          <input
            id="whisper-base-url"
            type="url"
            placeholder="Leave blank for automatic / captions-only"
            className={URL_INPUT_CLS}
            {...register('whisperBaseUrl', {
              onChange: (e) => {
                if (!e.target.value.trim()) {
                  onKeepExpanded();
                  onResetTest();
                  setValue('whisperApiKeyInput', '');
                }
              },
            })}
          />
          <Button variant="secondary" size="sm" onClick={onTest} disabled={testing || saving || !hasCustomUrl} icon={<RefreshCw className={`h-3.5 w-3.5 ${testing ? 'animate-spin' : ''}`} />}>
            Test Endpoint
          </Button>
        </div>
      </Field>

      {hasCustomUrl && (
        <>
          <ApiKeyRow
            id="whisper-api-key" label="Transcription API Key" keySet={effectiveKeySet} optional saving={saving}
            placeholder="gsk_... or sk-... (leave blank for local Whisper)" registration={register('whisperApiKeyInput')} onClear={onClearKey}
            hint={
              whisperApiKeySet && !originMatches
                ? 'Endpoint host changed — saving without entering a new key will clear the previously saved key.'
                : 'Required for Groq / OpenAI Whisper; leave blank for keyless local Whisper servers.'
            }
          />
          <StatusBanner status={status} />
          <ModelPickerField
            id="whisper-model" label="Transcription Model" selectAriaLabel="Select transcription model"
            value={values.whisperModel} onSelectOption={(v) => setValue('whisperModel', v, { shouldDirty: true })} registration={register('whisperModel')}
            placeholder="whisper-large-v3-turbo or Systran/faster-whisper-small"
            testing={testing} status={status}
            connectHint="Click Test Endpoint above (or Save Settings) to verify the server and load available transcription models."
            options={items.map((m) => ({ value: m, label: m }))}
          />
        </>
      )}
    </div>
  );
}

export function WhisperSection(props: ProviderPanelBase & {
  settings: SettingsOut | null; testing: boolean; status: StatusMsg; items: string[];
  onResetTest: () => void; onTest: () => void; onClearKey: () => void;
}) {
  const [overrideOpen, setOverrideOpen] = useState(false);

  useEffect(() => {
    setOverrideOpen(false);
  }, [props.values.providerTab, props.settings?.whisper_base_url]);

  const summary = describeAudioTranscriptionMode({
    providerTab: props.values.providerTab,
    openaiBaseUrl: props.values.openaiBaseUrl,
    whisperBaseUrl: props.values.whisperBaseUrl,
  });
  const canCollapse = summary.builtInLabel !== null && !props.values.whisperBaseUrl.trim();
  const isExpanded = !canCollapse || overrideOpen;

  return (
    <div className="space-y-3 border-t border-border-warm pt-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Mic className="h-5 w-5 text-sage" aria-hidden="true" />
          <h2 className="font-display text-lg font-semibold text-ink">
            Audio Transcription
          </h2>
          {summary.builtInLabel && <Badge tone="sage">{summary.builtInLabel}</Badge>}
        </div>
        {canCollapse && (
          <Button
            variant="ghost"
            size="xs"
            aria-expanded={overrideOpen}
            aria-controls="whisper-custom-controls"
            onClick={() => setOverrideOpen((v) => !v)}
            icon={overrideOpen ? <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" /> : <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />}
          >
            {overrideOpen ? 'Hide' : 'Override'}
          </Button>
        )}
      </div>

      <p className={`rounded-xl border px-3.5 py-2.5 text-xs ${
        summary.tone === 'sage'
          ? 'border-sage/30 bg-sage-soft/50 text-sage-deep'
          : 'border-border-warm bg-cream text-ink-muted'
      }`}>
        {summary.text}
      </p>

      {isExpanded && <WhisperCustomControls {...props} onKeepExpanded={() => setOverrideOpen(true)} />}
    </div>
  );
}
