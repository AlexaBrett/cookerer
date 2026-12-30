import type { SettingsUpdatePayload } from '../api/client';
import type { SettingsOut } from '../types/recipe';
import { OPENAI_OFFICIAL_BASE_URL, resolveInitialProviderTab, type ProviderTabId } from './audioTranscriptionStatus';
import { parseUrl } from './recipeHelpers';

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
  anthropicThinkingBudget: number;
  whisperBaseUrl: string;
  whisperApiKeyInput: string;
  whisperModel: string;
}

export const DEFAULT_SETTINGS_FORM: SettingsFormValues = {
  providerTab: 'ollama', baseUrl: '', model: '', geminiApiKeyInput: '', geminiModel: 'gemini-2.5-flash',
  openaiBaseUrl: OPENAI_OFFICIAL_BASE_URL, openaiApiKeyInput: '', openaiModel: 'gpt-4o-mini',
  anthropicApiKeyInput: '', anthropicModel: 'claude-sonnet-4-5', anthropicThinkingBudget: 0, whisperBaseUrl: '', whisperApiKeyInput: '', whisperModel: '',
};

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
    anthropicThinkingBudget: s.anthropic_thinking_budget ?? 0,
    whisperBaseUrl: s.whisper_base_url || '',
    whisperApiKeyInput: '',
    whisperModel: s.whisper_model || '',
  };
}

type StringSettingKey = Exclude<keyof SettingsUpdatePayload, 'llm_provider' | 'anthropic_thinking_budget'>;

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
    payload.anthropic_thinking_budget = formData.anthropicThinkingBudget;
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
