import type { LLMProvider } from '../types/recipe';

export type ProviderTabId = 'gemini' | 'anthropic' | 'chatgpt' | 'ollama' | 'openai_compatible';

export const OPENAI_OFFICIAL_BASE_URL = 'https://api.openai.com/v1';

export interface AudioTranscriptionSummary {
  tone: 'sage' | 'neutral';
  builtInLabel: string | null;
  text: string;
}

function extractHttpsHost(rawUrl: string): string {
  try {
    const u = new URL(rawUrl.trim());
    if (u.protocol !== 'https:' || (u.port !== '' && u.port !== '443')) return '';
    if (u.username || u.password) return '';
    return u.hostname.toLowerCase().replace(/\.+$/, '');
  } catch {
    return '';
  }
}

export function isOfficialOpenAIBaseUrl(rawUrl: string | undefined): boolean {
  try {
    const u = new URL((rawUrl ?? '').trim());
    if (u.protocol !== 'https:' || (u.port !== '' && u.port !== '443')) return false;
    if (u.username || u.password) return false;
    const host = u.hostname.toLowerCase().replace(/\.+$/, '');
    const path = u.pathname.replace(/\/+$/, '').toLowerCase();
    return host === 'api.openai.com' && (path === '' || path === '/v1');
  } catch {
    return false;
  }
}

export function resolveInitialProviderTab(provider: LLMProvider, openaiBaseUrl: string): ProviderTabId {
  if (provider === 'openai_compatible' && isOfficialOpenAIBaseUrl(openaiBaseUrl)) return 'chatgpt';
  return provider;
}

export interface OpenAITabSwitchResult {
  openaiBaseUrl: string;
  openaiModel: string;
}

export function resolveOpenAITabSwitch(opts: {
  targetTab: ProviderTabId;
  currentBaseUrl: string;
  savedBaseUrl?: string;
  savedModel?: string;
}): OpenAITabSwitchResult | null {
  if (opts.targetTab === 'chatgpt' && !isOfficialOpenAIBaseUrl(opts.currentBaseUrl)) {
    const savedIsOfficial = isOfficialOpenAIBaseUrl(opts.savedBaseUrl);
    return {
      openaiBaseUrl: OPENAI_OFFICIAL_BASE_URL,
      openaiModel: savedIsOfficial && opts.savedModel ? opts.savedModel : 'gpt-4o-mini',
    };
  }
  if (opts.targetTab === 'openai_compatible' && isOfficialOpenAIBaseUrl(opts.currentBaseUrl)) {
    const savedCustomUrl = opts.savedBaseUrl && !isOfficialOpenAIBaseUrl(opts.savedBaseUrl)
      ? opts.savedBaseUrl
      : '';
    return {
      openaiBaseUrl: savedCustomUrl,
      openaiModel: savedCustomUrl ? (opts.savedModel || '') : '',
    };
  }
  return null;
}

export function describeAudioTranscriptionMode(opts: {
  providerTab: ProviderTabId;
  openaiBaseUrl: string;
  whisperBaseUrl: string;
}): AudioTranscriptionSummary {
  if (opts.whisperBaseUrl.trim()) {
    return {
      tone: 'sage',
      builtInLabel: null,
      text: 'Custom transcription endpoint configured — used for spoken Instagram Reels, TikToks, and YouTube Shorts.',
    };
  }
  if (opts.providerTab === 'gemini') {
    return {
      tone: 'sage',
      builtInLabel: 'Built-in · Gemini',
      text: 'Spoken Reels are transcribed automatically via Google Gemini once your API key is saved.',
    };
  }
  if (opts.providerTab === 'chatgpt') {
    return {
      tone: 'sage',
      builtInLabel: 'Built-in · OpenAI Whisper',
      text: 'Spoken Reels are transcribed automatically via OpenAI Whisper (whisper-1) using your ChatGPT API key.',
    };
  }
  if (opts.providerTab === 'openai_compatible') {
    const host = extractHttpsHost(opts.openaiBaseUrl);
    if (host === 'api.openai.com') {
      return {
        tone: 'sage',
        builtInLabel: 'Built-in · OpenAI Whisper',
        text: 'Spoken Reels are transcribed automatically via OpenAI Whisper (whisper-1) using your API key.',
      };
    }
    if (host === 'api.groq.com') {
      return {
        tone: 'sage',
        builtInLabel: 'Built-in · Groq Whisper',
        text: 'Spoken Reels are transcribed automatically via Groq Whisper (whisper-large-v3-turbo) using your API key.',
      };
    }
  }
  return {
    tone: 'neutral',
    builtInLabel: null,
    text: 'This AI provider does not transcribe raw audio natively. Reels with written captions still work; pick a preset below (Groq, OpenAI, or local Whisper) to transcribe spoken-only Reels.',
  };
}
