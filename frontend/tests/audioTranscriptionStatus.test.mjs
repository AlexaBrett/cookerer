import test from 'node:test';
import assert from 'node:assert/strict';

import {
  describeAudioTranscriptionMode,
  isOfficialOpenAIBaseUrl,
  OPENAI_OFFICIAL_BASE_URL,
  resolveInitialProviderTab,
  resolveOpenAITabSwitch,
} from '../src/utils/audioTranscriptionStatus.ts';

test('resolveInitialProviderTab maps official OpenAI endpoint to chatgpt tab and others to openai_compatible', () => {
  assert.equal(isOfficialOpenAIBaseUrl('https://api.openai.com/v1'), true);
  assert.equal(isOfficialOpenAIBaseUrl('https://api.openai.com/v1/'), true);
  assert.equal(isOfficialOpenAIBaseUrl('http://api.openai.com/v1'), false);
  assert.equal(isOfficialOpenAIBaseUrl('https://api.openai.com:8443/v1'), false);
  assert.equal(isOfficialOpenAIBaseUrl('https://user:pass@api.openai.com/v1'), false);

  assert.equal(resolveInitialProviderTab('openai_compatible', 'https://api.openai.com/v1'), 'chatgpt');
  assert.equal(resolveInitialProviderTab('openai_compatible', 'https://api.groq.com/openai/v1'), 'openai_compatible');
  assert.equal(resolveInitialProviderTab('gemini', 'https://api.openai.com/v1'), 'gemini');
});

test('resolveOpenAITabSwitch cleanly transitions between ChatGPT and OpenAI API tabs', () => {
  // Switching to OpenAI API when current URL is default official OpenAI clears it so user picks a preset/URL
  assert.deepEqual(
    resolveOpenAITabSwitch({
      targetTab: 'openai_compatible',
      currentBaseUrl: OPENAI_OFFICIAL_BASE_URL,
      savedBaseUrl: OPENAI_OFFICIAL_BASE_URL,
      savedModel: 'gpt-4o-mini',
    }),
    { openaiBaseUrl: '', openaiModel: '' },
  );

  // Switching back to OpenAI API restores a saved custom endpoint and model
  assert.deepEqual(
    resolveOpenAITabSwitch({
      targetTab: 'openai_compatible',
      currentBaseUrl: OPENAI_OFFICIAL_BASE_URL,
      savedBaseUrl: 'https://api.groq.com/openai/v1',
      savedModel: 'llama-3.3-70b-versatile',
    }),
    { openaiBaseUrl: 'https://api.groq.com/openai/v1', openaiModel: 'llama-3.3-70b-versatile' },
  );

  // Switching to ChatGPT from a custom endpoint sets official URL and restores saved OpenAI model or default
  assert.deepEqual(
    resolveOpenAITabSwitch({
      targetTab: 'chatgpt',
      currentBaseUrl: 'https://api.groq.com/openai/v1',
      savedBaseUrl: OPENAI_OFFICIAL_BASE_URL,
      savedModel: 'gpt-4o',
    }),
    { openaiBaseUrl: OPENAI_OFFICIAL_BASE_URL, openaiModel: 'gpt-4o' },
  );
  assert.deepEqual(
    resolveOpenAITabSwitch({
      targetTab: 'chatgpt',
      currentBaseUrl: 'https://api.groq.com/openai/v1',
      savedBaseUrl: 'https://api.groq.com/openai/v1',
      savedModel: 'llama-3.3-70b-versatile',
    }),
    { openaiBaseUrl: OPENAI_OFFICIAL_BASE_URL, openaiModel: 'gpt-4o-mini' },
  );

  // Non-OpenAI tabs return null
  assert.equal(
    resolveOpenAITabSwitch({
      targetTab: 'gemini',
      currentBaseUrl: OPENAI_OFFICIAL_BASE_URL,
      savedBaseUrl: OPENAI_OFFICIAL_BASE_URL,
      savedModel: 'gpt-4o-mini',
    }),
    null,
  );
});

test('describeAudioTranscriptionMode sets builtInLabel for collapsible providers and null otherwise', () => {
  const custom = describeAudioTranscriptionMode({
    providerTab: 'gemini',
    openaiBaseUrl: 'https://api.openai.com/v1',
    whisperBaseUrl: 'https://api.groq.com/openai/v1',
  });
  assert.equal(custom.tone, 'sage');
  assert.equal(custom.builtInLabel, null);

  const gemini = describeAudioTranscriptionMode({
    providerTab: 'gemini',
    openaiBaseUrl: '',
    whisperBaseUrl: '',
  });
  assert.equal(gemini.tone, 'sage');
  assert.equal(gemini.builtInLabel, 'Built-in · Gemini');

  const chatgpt = describeAudioTranscriptionMode({
    providerTab: 'chatgpt',
    openaiBaseUrl: 'https://api.openai.com/v1',
    whisperBaseUrl: '',
  });
  assert.equal(chatgpt.tone, 'sage');
  assert.equal(chatgpt.builtInLabel, 'Built-in · OpenAI Whisper');

  const groq = describeAudioTranscriptionMode({
    providerTab: 'openai_compatible',
    openaiBaseUrl: 'https://api.groq.com/openai/v1',
    whisperBaseUrl: '',
  });
  assert.equal(groq.tone, 'sage');
  assert.equal(groq.builtInLabel, 'Built-in · Groq Whisper');

  for (const [tab, url] of [
    ['ollama', 'https://api.openai.com/v1'],
    ['anthropic', 'https://api.openai.com/v1'],
    ['openai_compatible', 'https://openrouter.ai/api/v1'],
    ['openai_compatible', 'http://api.openai.com/v1'],
    ['openai_compatible', 'https://api.openai.com:8443/v1'],
    ['openai_compatible', 'https://user:pass@api.openai.com/v1'],
  ]) {
    const res = describeAudioTranscriptionMode({
      providerTab: tab,
      openaiBaseUrl: url,
      whisperBaseUrl: '',
    });
    assert.equal(res.tone, 'neutral');
    assert.equal(res.builtInLabel, null);
  }
});
