import { useEffect, useState, type ReactNode } from 'react';
import type { UseFormRegister, UseFormRegisterReturn, UseFormSetValue } from 'react-hook-form';
import { Alert, Badge, Button, HoverCard, NativeSelect, PasswordInput, TextInput } from '@mantine/core';
import { AlertCircle, CheckCircle2, ChevronDown, ChevronUp, Info, KeyRound, Mic, RefreshCw, Trash2, XCircle } from 'lucide-react';
import type { SettingsUpdatePayload } from '../../api/client';
import type { StatusMsg } from '../../hooks/useProviderTest';
import type { OllamaModelInfo, OpenAIModelInfo, SettingsOut } from '../../types/recipe';
import {
  describeAudioTranscriptionMode,
  OPENAI_OFFICIAL_BASE_URL,
  resolveInitialProviderTab,
  type ProviderTabId,
} from '../../utils/audioTranscriptionStatus';
import { parseUrl } from '../../utils/recipeHelpers';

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

export function toOrigin(raw: string | undefined): string {
  const u = parseUrl(raw);
  return u && (u.protocol === 'http:' || u.protocol === 'https:') ? u.origin.toLowerCase() : '';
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

type StringSettingKey = Exclude<keyof SettingsUpdatePayload, 'llm_provider'>;

function addIfNonEmpty(target: SettingsUpdatePayload, key: StringSettingKey, raw: string) {
  const trimmed = raw.trim();
  if (trimmed) target[key] = trimmed;
}

export function buildSettingsPayload(formData: SettingsFormValues): SettingsUpdatePayload {
  const whisperUrl = formData.whisperBaseUrl.trim();
  const backendProvider = formData.providerTab === 'chatgpt' ? 'openai_compatible' : formData.providerTab;
  const payload: SettingsUpdatePayload = {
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

function PresetChips<T extends { label: string; url: string }>({
  heading, presets, currentUrl, disabled = false, onSelect,
}: { heading: string; presets: readonly T[]; currentUrl: string; disabled?: boolean; onSelect: (p: T) => void }) {
  const cur = currentUrl.trim().replace(/\/+$/, '');
  return (
    <div>
      <p className="mb-1.5 text-xs font-semibold uppercase tracking-wider text-ink-muted">{heading}</p>
      <div className="flex flex-wrap gap-1.5">
        {presets.map((p) => {
          const active = cur === p.url;
          return (
            <Button
              key={p.label}
              size="compact-xs"
              variant={active ? 'filled' : 'default'}
              color={active ? 'ink.9' : undefined}
              disabled={disabled}
              aria-pressed={active}
              onClick={() => onSelect(p)}
            >
              {p.label}
            </Button>
          );
        })}
      </div>
    </div>
  );
}

export function StatusBanner({ status }: { status: StatusMsg }) {
  if (!status) return null;
  return (
    <Alert color={status.ok ? 'teal' : 'red'} p="sm" role={status.ok ? 'status' : 'alert'} aria-live={status.ok ? 'polite' : undefined}>
      <div className="flex items-start gap-2 text-xs">
        {status.ok ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" /> : <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />}
        <span>{status.msg}</span>
      </div>
    </Alert>
  );
}

function DisconnectedModelIndicator({ connectionFailed, connectHint }: { connectionFailed: boolean; connectHint: string }) {
  return (
    <HoverCard width={288} position="top-start">
      <HoverCard.Target>
        <button
          type="button"
          aria-label={connectionFailed ? 'Provider connection failed — view details' : 'Provider not yet tested — view details'}
          className="inline-flex cursor-help items-center rounded-full focus-ring"
        >
          {connectionFailed ? <AlertCircle className="h-4 w-4 text-rose-600" aria-hidden="true" /> : <Info className="h-4 w-4 text-ink-muted" aria-hidden="true" />}
        </button>
      </HoverCard.Target>
      <HoverCard.Dropdown className="space-y-1.5 border-border-warm text-xs text-ink-muted">
        <p className="font-semibold text-ink">{connectionFailed ? 'Provider connection failed' : 'Provider not connected yet'}</p>
        <p>Models appear as a dropdown once this provider is connected. {connectHint}</p>
        <p className="border-t border-sand pt-1.5 text-2xs">Until connected, you can still type any model name manually below.</p>
      </HoverCard.Dropdown>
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
    <div>
      <div className="mb-1 flex items-center gap-1.5">
        <label htmlFor={id} className="block text-xs font-semibold uppercase tracking-wider text-ink-muted">{label}</label>
        {showDisconnected && connectHint && <DisconnectedModelIndicator connectionFailed={status?.ok === false} connectHint={connectHint} />}
      </div>
      {options.length > 0 && (
        <NativeSelect
          aria-label={selectAriaLabel}
          value={known ? value : '__custom__'}
          onChange={(e) => e.currentTarget.value !== '__custom__' && onSelectOption(e.currentTarget.value)}
          data={known ? options : [...options, { value: '__custom__', label: `Custom: ${value.trim() || '(default)'}` }]}
          className="mb-2"
          classNames={{ input: 'bg-white font-mono' }}
        />
      )}
      <TextInput id={id} placeholder={placeholder} required={required} classNames={{ input: 'font-mono' }} {...registration} />
    </div>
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
          <Badge variant="light" color={keySet ? 'teal' : optional ? 'ink' : 'yellow'} size="sm">{keySet ? 'API key saved' : 'No key saved'}</Badge>
          {keySet && (
            <Button variant="subtle" color="red" size="compact-xs" onClick={onClear} disabled={saving} leftSection={<Trash2 className="h-3 w-3" />}>
              Clear key
            </Button>
          )}
        </div>
      </div>
      <div className="flex flex-col gap-2 sm:flex-row">
        <PasswordInput
          id={id} autoComplete="new-password" required={!optional && !keySet}
          placeholder={keySet ? 'Saved (enter a new key only to replace it)' : placeholder}
          className="min-w-0 flex-1"
          classNames={{ innerInput: 'font-mono' }}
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

export interface CloudProviderSpec {
  keyFieldId: string;
  keyLabel: string;
  keyPlaceholder: string;
  keyInputName: 'geminiApiKeyInput' | 'anthropicApiKeyInput' | 'openaiApiKeyInput';
  keyHint: string;
  modelFieldId: string;
  modelLabel: string;
  modelSelectAriaLabel: string;
  modelName: 'geminiModel' | 'anthropicModel' | 'openaiModel';
  modelPlaceholder: string;
  connectHint: string;
}

export function CloudApiKeyProviderPanel({
  spec, values, register, setValue, saving, keySet, testing, status, options, onTest, onClearKey,
}: ProviderPanelBase & {
  spec: CloudProviderSpec;
  keySet: boolean;
  testing: boolean;
  status: StatusMsg;
  options: { value: string; label: string }[];
  onTest: () => void;
  onClearKey: () => void;
}) {
  const keyInputValue = values[spec.keyInputName];
  const modelValue = values[spec.modelName];
  return (
    <div className="space-y-4">
      <ApiKeyRow
        id={spec.keyFieldId}
        label={spec.keyLabel}
        keySet={keySet}
        saving={saving}
        placeholder={spec.keyPlaceholder}
        registration={register(spec.keyInputName)}
        onClear={onClearKey}
        action={
          <Button
            variant="default"
            size="sm"
            onClick={onTest}
            disabled={testing || saving || (!keyInputValue.trim() && !keySet)}
            leftSection={<RefreshCw className={`h-3.5 w-3.5 ${testing ? 'animate-spin' : ''}`} />}
          >
            Test &amp; Load Models
          </Button>
        }
        hint={spec.keyHint}
      />
      <StatusBanner status={status} />
      <ModelPickerField
        id={spec.modelFieldId}
        label={spec.modelLabel}
        selectAriaLabel={spec.modelSelectAriaLabel}
        value={modelValue}
        onSelectOption={(v) => setValue(spec.modelName, v, { shouldDirty: true })}
        registration={register(spec.modelName)}
        placeholder={spec.modelPlaceholder}
        required
        testing={testing}
        status={status}
        connectHint={spec.connectHint}
        options={options}
      />
    </div>
  );
}

export function OllamaPanel({
  values, register, setValue, saving, testing, status, items, onTest,
}: ProviderPanelBase & { testing: boolean; status: StatusMsg; items: OllamaModelInfo[]; onTest: () => void }) {
  return (
    <div className="space-y-4">
      <div>
        <label htmlFor="ollama-base-url" className="mb-1 block text-xs font-semibold uppercase tracking-wider text-ink-muted">Ollama Base URL</label>
        <div className="flex flex-col gap-2 sm:flex-row">
          <TextInput id="ollama-base-url" type="url" placeholder="http://192.168.1.50:11434" className="min-w-0 flex-1" classNames={{ input: 'font-mono' }} required {...register('baseUrl')} />
          <Button variant="default" size="sm" onClick={onTest} disabled={testing || saving || !values.baseUrl.trim()} leftSection={<RefreshCw className={`h-3.5 w-3.5 ${testing ? 'animate-spin' : ''}`} />}>
            Test &amp; Refresh
          </Button>
        </div>
        <p className="mt-1 text-xs text-ink-muted">On Unraid: use your server LAN IP (e.g. <code className="font-mono">http://192.168.1.x:11434</code>) or container name (<code className="font-mono">http://ollama:11434</code>).</p>
      </div>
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
      <PresetChips
        heading="Quick Presets"
        presets={OPENAI_COMPAT_PRESETS}
        currentUrl={values.openaiBaseUrl}
        disabled={saving}
        onSelect={(preset) => {
          const originChanged = toOrigin(values.openaiBaseUrl) !== toOrigin(preset.url);
          onResetTest();
          setValue('openaiBaseUrl', preset.url, { shouldDirty: true });
          if (originChanged) setValue('openaiApiKeyInput', '');
          if (preset.model) setValue('openaiModel', preset.model, { shouldDirty: true });
        }}
      />

      <div>
        <label htmlFor="openai-base-url" className="mb-1 block text-xs font-semibold uppercase tracking-wider text-ink-muted">OpenAI-Compatible Base URL</label>
        <div className="flex flex-col gap-2 sm:flex-row">
          <TextInput id="openai-base-url" type="url" placeholder="https://openrouter.ai/api/v1" className="min-w-0 flex-1" classNames={{ input: 'font-mono' }} required {...register('openaiBaseUrl')} />
          <Button variant="default" size="sm" onClick={onTest} disabled={testing || saving || !values.openaiBaseUrl.trim()} leftSection={<RefreshCw className={`h-3.5 w-3.5 ${testing ? 'animate-spin' : ''}`} />}>
            Test &amp; Load Models
          </Button>
        </div>
        <p className="mt-1 text-xs text-ink-muted">Works with OpenRouter, Groq, DeepSeek, Mistral, xAI, LM Studio, vLLM, llama.cpp, LocalAI, and LiteLLM (include <code className="font-mono">/v1</code>).</p>
      </div>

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
      <PresetChips
        heading="Transcription Presets"
        presets={WHISPER_PRESETS}
        currentUrl={values.whisperBaseUrl}
        disabled={saving}
        onSelect={(preset) => {
          const originChanged = toOrigin(values.whisperBaseUrl) !== toOrigin(preset.url);
          onResetTest();
          setValue('whisperBaseUrl', preset.url, { shouldDirty: true });
          if (!preset.url || originChanged) setValue('whisperApiKeyInput', '');
          if (preset.model) setValue('whisperModel', preset.model, { shouldDirty: true });
        }}
      />

      <div>
        <label htmlFor="whisper-base-url" className="mb-1 block text-xs font-semibold uppercase tracking-wider text-ink-muted">Custom Transcription Base URL</label>
        <div className="flex flex-col gap-2 sm:flex-row">
          <TextInput
            id="whisper-base-url"
            type="url"
            placeholder="Leave blank for automatic / captions-only"
            className="min-w-0 flex-1"
            classNames={{ input: 'font-mono' }}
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
          <Button variant="default" size="sm" onClick={onTest} disabled={testing || saving || !hasCustomUrl} leftSection={<RefreshCw className={`h-3.5 w-3.5 ${testing ? 'animate-spin' : ''}`} />}>
            Test Endpoint
          </Button>
        </div>
        <p className="mt-1 text-xs text-ink-muted">Leave blank for automatic / captions-only, or point to Groq, OpenAI, or a local <code className="font-mono">speaches</code> / <code className="font-mono">faster-whisper-server</code> container.</p>
      </div>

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
          <h2 className="font-display text-lg font-semibold text-ink">Audio Transcription</h2>
          {summary.builtInLabel && <Badge variant="light" color="sage" size="sm">{summary.builtInLabel}</Badge>}
        </div>
        {canCollapse && (
          <Button
            variant="subtle"
            color="ink"
            size="compact-xs"
            aria-expanded={overrideOpen}
            aria-controls="whisper-custom-controls"
            onClick={() => setOverrideOpen((v) => !v)}
            leftSection={overrideOpen ? <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" /> : <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />}
          >
            {overrideOpen ? 'Hide' : 'Override'}
          </Button>
        )}
      </div>

      <Alert color={summary.tone === 'sage' ? 'sage' : 'ink'} p="sm" className="text-xs">{summary.text}</Alert>

      {isExpanded && <WhisperCustomControls {...props} onKeepExpanded={() => setOverrideOpen(true)} />}
    </div>
  );
}
