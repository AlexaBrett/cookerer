import { describe, expect, it } from 'vitest';
import {
  describeAudioTranscriptionMode,
  isOfficialOpenAIBaseUrl,
  OPENAI_OFFICIAL_BASE_URL,
  resolveInitialProviderTab,
  resolveOpenAITabSwitch,
} from '../src/utils/audioTranscriptionStatus';
import type { ProviderTabId } from '../src/utils/audioTranscriptionStatus';

describe('audioTranscriptionStatus', () => {
  it('resolveInitialProviderTab maps official OpenAI endpoint to chatgpt tab and others to openai_compatible', () => {
    expect(isOfficialOpenAIBaseUrl('https://api.openai.com/v1')).toBe(true);
    expect(isOfficialOpenAIBaseUrl('https://api.openai.com/v1/')).toBe(true);
    expect(isOfficialOpenAIBaseUrl('http://api.openai.com/v1')).toBe(false);
    expect(isOfficialOpenAIBaseUrl('https://api.openai.com:8443/v1')).toBe(false);
    expect(isOfficialOpenAIBaseUrl('https://user:pass@api.openai.com/v1')).toBe(false);

    expect(resolveInitialProviderTab('openai_compatible', 'https://api.openai.com/v1')).toBe('chatgpt');
    expect(resolveInitialProviderTab('openai_compatible', 'https://api.groq.com/openai/v1')).toBe('openai_compatible');
    expect(resolveInitialProviderTab('gemini', 'https://api.openai.com/v1')).toBe('gemini');
  });

  it('resolveOpenAITabSwitch cleanly transitions between ChatGPT and OpenAI API tabs', () => {
    expect(
      resolveOpenAITabSwitch({
        targetTab: 'openai_compatible',
        currentBaseUrl: OPENAI_OFFICIAL_BASE_URL,
        savedBaseUrl: OPENAI_OFFICIAL_BASE_URL,
        savedModel: 'gpt-4o-mini',
      })
    ).toEqual({ openaiBaseUrl: '', openaiModel: '' });

    expect(
      resolveOpenAITabSwitch({
        targetTab: 'openai_compatible',
        currentBaseUrl: OPENAI_OFFICIAL_BASE_URL,
        savedBaseUrl: 'https://api.groq.com/openai/v1',
        savedModel: 'llama-3.3-70b-versatile',
      })
    ).toEqual({ openaiBaseUrl: 'https://api.groq.com/openai/v1', openaiModel: 'llama-3.3-70b-versatile' });

    expect(
      resolveOpenAITabSwitch({
        targetTab: 'chatgpt',
        currentBaseUrl: 'https://api.groq.com/openai/v1',
        savedBaseUrl: OPENAI_OFFICIAL_BASE_URL,
        savedModel: 'gpt-4o',
      })
    ).toEqual({ openaiBaseUrl: OPENAI_OFFICIAL_BASE_URL, openaiModel: 'gpt-4o' });

    expect(
      resolveOpenAITabSwitch({
        targetTab: 'chatgpt',
        currentBaseUrl: 'https://api.groq.com/openai/v1',
        savedBaseUrl: 'https://api.groq.com/openai/v1',
        savedModel: 'llama-3.3-70b-versatile',
      })
    ).toEqual({ openaiBaseUrl: OPENAI_OFFICIAL_BASE_URL, openaiModel: 'gpt-4o-mini' });

    expect(
      resolveOpenAITabSwitch({
        targetTab: 'gemini',
        currentBaseUrl: OPENAI_OFFICIAL_BASE_URL,
        savedBaseUrl: OPENAI_OFFICIAL_BASE_URL,
        savedModel: 'gpt-4o-mini',
      })
    ).toBeNull();
  });

  it('describeAudioTranscriptionMode sets builtInLabel for collapsible providers and null otherwise', () => {
    const custom = describeAudioTranscriptionMode({
      providerTab: 'gemini',
      openaiBaseUrl: 'https://api.openai.com/v1',
      whisperBaseUrl: 'https://api.groq.com/openai/v1',
    });
    expect(custom.tone).toBe('sage');
    expect(custom.builtInLabel).toBeNull();

    const gemini = describeAudioTranscriptionMode({
      providerTab: 'gemini',
      openaiBaseUrl: '',
      whisperBaseUrl: '',
    });
    expect(gemini.tone).toBe('sage');
    expect(gemini.builtInLabel).toBe('Built-in · Gemini');

    const chatgpt = describeAudioTranscriptionMode({
      providerTab: 'chatgpt',
      openaiBaseUrl: 'https://api.openai.com/v1',
      whisperBaseUrl: '',
    });
    expect(chatgpt.tone).toBe('sage');
    expect(chatgpt.builtInLabel).toBe('Built-in · OpenAI Whisper');

    const groq = describeAudioTranscriptionMode({
      providerTab: 'openai_compatible',
      openaiBaseUrl: 'https://api.groq.com/openai/v1',
      whisperBaseUrl: '',
    });
    expect(groq.tone).toBe('sage');
    expect(groq.builtInLabel).toBe('Built-in · Groq Whisper');

    const nonBuiltIn: [ProviderTabId, string][] = [
      ['ollama', 'https://api.openai.com/v1'],
      ['anthropic', 'https://api.openai.com/v1'],
      ['openai_compatible', 'https://openrouter.ai/api/v1'],
      ['openai_compatible', 'http://api.openai.com/v1'],
      ['openai_compatible', 'https://api.openai.com:8443/v1'],
      ['openai_compatible', 'https://user:pass@api.openai.com/v1'],
    ];
    for (const [tab, url] of nonBuiltIn) {
      const res = describeAudioTranscriptionMode({
        providerTab: tab,
        openaiBaseUrl: url,
        whisperBaseUrl: '',
      });
      expect(res.tone).toBe('neutral');
      expect(res.builtInLabel).toBeNull();
    }
  });
});
