import { Button, TextInput } from '@mantine/core';
import { Bot, Globe, MessageSquare, RefreshCw, Server, Sparkles } from 'lucide-react';
import type { useForm } from 'react-hook-form';
import type { SettingsUpdatePayload } from '../../api/client';
import type { StatusMsg, useProviderTest } from '../../hooks/useProviderTest';
import type {
  AnthropicModelInfo, GeminiModelInfo, OllamaModelInfo, OpenAIModelInfo, SettingsOut,
} from '../../types/recipe';
import {
  OPENAI_OFFICIAL_BASE_URL,
  resolveInitialProviderTab,
} from '../../utils/audioTranscriptionStatus';
import { parseUrl } from '../../utils/recipeHelpers';
import {
  ApiKeyRow,
  ModelPickerField,
  PresetChips,
  StatusBanner,
  type ClearKeyTarget,
  type ProviderPanelBase,
  type SettingsFormValues,
} from './ProviderSharedFields';

export type { ClearKeyTarget, SettingsFormValues };

export const DEFAULT_SETTINGS_FORM: SettingsFormValues = {
  providerTab: 'ollama', baseUrl: '', model: '', geminiApiKeyInput: '', geminiModel: 'gemini-2.5-flash',
  openaiBaseUrl: OPENAI_OFFICIAL_BASE_URL, openaiApiKeyInput: '', openaiModel: 'gpt-4o-mini',
  anthropicApiKeyInput: '', anthropicModel: 'claude-sonnet-4-5', whisperBaseUrl: '', whisperApiKeyInput: '', whisperModel: '',
};

export const PROVIDER_TABS = [
  { value: 'gemini', label: <span className="inline-flex items-center gap-1.5"><Sparkles className="h-3.5 w-3.5" aria-hidden="true" />Gemini</span> },
  { value: 'anthropic', label: <span className="inline-flex items-center gap-1.5"><Bot className="h-3.5 w-3.5" aria-hidden="true" />Claude</span> },
  { value: 'chatgpt', label: <span className="inline-flex items-center gap-1.5"><MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />ChatGPT</span> },
  { value: 'ollama', label: <span className="inline-flex items-center gap-1.5"><Server className="h-3.5 w-3.5" aria-hidden="true" />Ollama</span> },
  { value: 'openai_compatible', label: <span className="inline-flex items-center gap-1.5"><Globe className="h-3.5 w-3.5" aria-hidden="true" />OpenAI API</span> },
];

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

interface CloudProviderSpec {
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

function CloudApiKeyProviderPanel({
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

function OllamaPanel({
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

function OpenAIPanel({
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

export interface ActiveProviderPanelProps {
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

export function ActiveProviderPanel({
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
