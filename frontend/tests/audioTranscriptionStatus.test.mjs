import test from 'node:test';
import assert from 'node:assert/strict';

import { describeAudioTranscriptionMode } from '../src/utils/audioTranscriptionStatus.ts';

test('describeAudioTranscriptionMode reports custom endpoint, built-in Gemini/OpenAI/Groq, and manual fallback', () => {
  const custom = describeAudioTranscriptionMode({
    provider: 'anthropic',
    openaiBaseUrl: 'https://api.openai.com/v1',
    whisperBaseUrl: 'https://api.groq.com/openai/v1',
  });
  assert.equal(custom.tone, 'sage');
  assert.match(custom.text, /Custom transcription endpoint/);

  const gemini = describeAudioTranscriptionMode({
    provider: 'gemini',
    openaiBaseUrl: '',
    whisperBaseUrl: '',
  });
  assert.equal(gemini.tone, 'sage');
  assert.match(gemini.text, /Google Gemini/);

  const openai = describeAudioTranscriptionMode({
    provider: 'openai_compatible',
    openaiBaseUrl: 'https://api.openai.com/v1',
    whisperBaseUrl: '',
  });
  assert.equal(openai.tone, 'sage');
  assert.match(openai.text, /whisper-1/);

  const groq = describeAudioTranscriptionMode({
    provider: 'openai_compatible',
    openaiBaseUrl: 'https://api.groq.com/openai/v1',
    whisperBaseUrl: '',
  });
  assert.equal(groq.tone, 'sage');
  assert.match(groq.text, /whisper-large-v3-turbo/);

  const ollama = describeAudioTranscriptionMode({
    provider: 'ollama',
    openaiBaseUrl: 'https://api.openai.com/v1',
    whisperBaseUrl: '',
  });
  assert.equal(ollama.tone, 'neutral');
  assert.match(ollama.text, /does not transcribe raw audio natively/);

  const openrouter = describeAudioTranscriptionMode({
    provider: 'openai_compatible',
    openaiBaseUrl: 'https://openrouter.ai/api/v1',
    whisperBaseUrl: '',
  });
  assert.equal(openrouter.tone, 'neutral');

  const insecureOpenai = describeAudioTranscriptionMode({
    provider: 'openai_compatible',
    openaiBaseUrl: 'http://api.openai.com/v1',
    whisperBaseUrl: '',
  });
  assert.equal(insecureOpenai.tone, 'neutral');

  const customPortOpenai = describeAudioTranscriptionMode({
    provider: 'openai_compatible',
    openaiBaseUrl: 'https://api.openai.com:8443/v1',
    whisperBaseUrl: '',
  });
  assert.equal(customPortOpenai.tone, 'neutral');
});
