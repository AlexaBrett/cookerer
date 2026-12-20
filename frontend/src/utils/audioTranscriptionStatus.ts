import type { LLMProvider } from '../types/recipe';

export interface AudioTranscriptionSummary {
  tone: 'sage' | 'neutral';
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

export function describeAudioTranscriptionMode(opts: {
  provider: LLMProvider;
  openaiBaseUrl: string;
  whisperBaseUrl: string;
}): AudioTranscriptionSummary {
  if (opts.whisperBaseUrl.trim()) {
    return {
      tone: 'sage',
      text: 'Custom transcription endpoint configured — used for spoken Instagram Reels, TikToks, and YouTube Shorts.',
    };
  }
  if (opts.provider === 'gemini') {
    return {
      tone: 'sage',
      text: 'Handled automatically by Google Gemini (once your API key is set) — spoken Reels are transcribed natively with no extra setup. Leave blank unless you prefer a custom endpoint.',
    };
  }
  if (opts.provider === 'openai_compatible') {
    const host = extractHttpsHost(opts.openaiBaseUrl);
    if (host === 'api.openai.com') {
      return {
        tone: 'sage',
        text: 'Handled automatically by your OpenAI API key (whisper-1) once saved — no extra setup needed. Leave blank unless you prefer a different endpoint.',
      };
    }
    if (host === 'api.groq.com') {
      return {
        tone: 'sage',
        text: 'Handled automatically by your Groq API key (whisper-large-v3-turbo) once saved — no extra setup needed. Leave blank unless you prefer a different endpoint.',
      };
    }
  }
  return {
    tone: 'neutral',
    text: 'This AI provider does not transcribe raw audio natively. Reels with written captions still work; pick a preset below (Groq, OpenAI, or local Whisper) to transcribe spoken-only Reels.',
  };
}
