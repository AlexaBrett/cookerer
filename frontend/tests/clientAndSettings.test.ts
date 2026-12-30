import { describe, expect, it, vi } from 'vitest';
import { api, extractErrorMessage } from '../src/api/client';
import type { ChatContextSummary, ChatMessageOut, SettingsOut } from '../src/types/recipe';
import { extractParityWarnings } from '../src/utils/recipeHelpers';
import { buildSettingsPayload, DEFAULT_SETTINGS_FORM, toFormValues, toOrigin } from '../src/utils/settingsForm';
import { clampCustomTimerSeconds, formatSeconds, makeIdleTimer, tickTimers, toggleTimerState } from '../src/utils/timerState';

function makeSseStream(chunks: string[]) {
  const enc = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) controller.enqueue(enc.encode(c));
      controller.close();
    },
  });
}

describe('API client, settingsForm, and timerState', () => {
  it('extractErrorMessage parses FastAPI detail strings, validation arrays, messages, and plain text', () => {
    expect(extractErrorMessage(JSON.stringify({ detail: 'Recipe not found' }), 404)).toBe('Recipe not found');
    expect(
      extractErrorMessage(
        JSON.stringify({ detail: [{ loc: ['body', 'data', 'title'], msg: 'Field required' }, { msg: 'Must be >= 0' }] }),
        422
      )
    ).toBe('data.title: Field required; Must be >= 0');
    expect(extractErrorMessage(JSON.stringify({ message: 'Upstream timeout' }), 504)).toBe('Upstream timeout');
    expect(extractErrorMessage('Bad Gateway', 502)).toBe('Bad Gateway');
    expect(extractErrorMessage('', 500)).toBe('HTTP 500');
  });

  it('api HTTP client handles query params, 204 responses, error propagation, uploads, notes, and compareVersions', async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      calls.push({ url, init });
      if (url.includes('/recipes/r1') && init?.method === 'DELETE') {
        return new Response(null, { status: 204 });
      }
      if (url.includes('/recipes/missing')) {
        return new Response(JSON.stringify({ detail: 'Not found' }), { status: 404 });
      }
      if (url.includes('/images/upload')) {
        return new Response(JSON.stringify({ image_filename: 'pic.jpg', image_url: '/api/images/pic.jpg' }), { status: 201 });
      }
      if (url.includes('/notes')) {
        return new Response(JSON.stringify({ id: 'n1', content: 'Great!' }), { status: 201 });
      }
      if (url.includes('/compare')) {
        return new Response(JSON.stringify({ diff: { has_changes: true } }), { status: 200 });
      }
      return new Response(JSON.stringify([]), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });

    await api.listRecipes('pasta', 'weeknight');
    expect(calls[0].url).toBe('/api/recipes?q=pasta&tag=weeknight');

    expect(await api.deleteRecipe('r1')).toBeUndefined();
    await expect(api.getRecipe('missing')).rejects.toThrow(/Not found/);

    // uploadRawImage preserves raw File body & MIME header (does not send application/json)
    const imgFile = new File([new Uint8Array([0xff, 0xd8, 0xff])], 'dish.jpg', { type: 'image/jpeg' });
    const uploaded = await api.uploadStandaloneImage(imgFile);
    expect(uploaded.image_filename).toBe('pic.jpg');
    const uploadCall = calls.find((c) => c.url === '/api/images/upload');
    expect(uploadCall?.init?.body).toBe(imgFile);
    expect((uploadCall?.init?.headers as Record<string, string>)['Content-Type']).toBe('image/jpeg');

    // createNote sends JSON POST payload
    await api.createNote('r1', { version_id: 'v1', content: 'Great!', rating: 5, cooked_at: '2026-01-02' });
    const noteCall = calls.find((c) => c.url === '/api/recipes/r1/notes');
    expect(noteCall?.init?.method).toBe('POST');
    expect(JSON.parse(String(noteCall?.init?.body))).toEqual({ version_id: 'v1', content: 'Great!', rating: 5, cooked_at: '2026-01-02' });

    // compareVersions encodes query params properly
    await api.compareVersions('r/1', 'v 1', 'v 2');
    expect(calls[calls.length - 1].url).toBe('/api/recipes/r%2F1/compare?from=v%201&to=v%202');
  });

  it('api.streamChat parses chunked SSE events across chunk boundaries', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        makeSseStream([
          'data: {"type":"start","user_message":{"id":"u1","role":"user","content":"hi"},"context_summary":{"active_version_number":1}}\n',
          'data: {"type":"status","status":"Thinking..."}\n',
          'data: {"type":"thought","thought":"Checking ingredients..."}\n',
          'data: {"type":"token","to',
          'ken":"Hello "}\ndata: {"type":"token","token":"chef"}\n',
          'data: {"type":"done","assistant_message":{"id":"a1","role":"assistant","content":"Hello chef"}}\n',
        ]),
        { status: 200 }
      )
    );

    const events: {
      started: { u: ChatMessageOut; s: ChatContextSummary } | null;
      statuses: (string | null)[];
      thoughts: string[];
      tokens: string[];
      done: ChatMessageOut | null;
      error: string | null;
    } = { started: null, statuses: [], thoughts: [], tokens: [], done: null, error: null };

    await api.streamChat('r1', { message: 'hi' }, {
      onStart: (u, s) => { events.started = { u, s }; },
      onStatus: (st) => { events.statuses.push(st); },
      onThought: (th) => { events.thoughts.push(th); },
      onToken: (t) => { events.tokens.push(t); },
      onDone: (a) => { events.done = a; },
      onError: (e) => { events.error = e; },
    });
    expect(events.started?.u.id).toBe('u1');
    expect(events.statuses).toEqual(['Thinking...']);
    expect(events.thoughts).toEqual(['Checking ingredients...']);
    expect(events.tokens.join('')).toBe('Hello chef');
    expect(events.done?.id).toBe('a1');
    expect(events.error).toBeNull();
  });

  it('api.parseIngestStream streams status, thought, result, and error SSE events', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        makeSseStream([
          'data: {"type":"status","status":"Extracting ingredients, prep bowls & steps..."}\n\n',
          'data: {"type":"thought","thought":"**Parsing ingredients**\\nFound garlic."}\n\n',
          'data: {"type":"result","result":{"source_type":"paste","source_url":null,"source_raw":"garlic","extraction_method":"gemini","data":{"title":"Garlic Pasta","ingredients":[],"steps":[]}}}\n\n',
        ]),
        { status: 200 }
      )
    );
    const statuses: string[] = [];
    const thoughts: string[] = [];
    const res = await api.parseIngestStream(
      { text: 'garlic' },
      { onStatus: (s) => statuses.push(s), onThought: (t) => thoughts.push(t) }
    );
    expect(statuses).toEqual(['Extracting ingredients, prep bowls & steps...']);
    expect(thoughts).toEqual(['**Parsing ingredients**\nFound garlic.']);
    expect(res.data.title).toBe('Garlic Pasta');

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(makeSseStream(['data: {"type":"error","error":"Gemini unavailable"}\n\n']), { status: 200 })
    );
    await expect(api.parseIngestStream({ text: 'garlic' })).rejects.toThrow(/Gemini unavailable/);

    const ac = new AbortController();
    const abortedThoughts: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        makeSseStream([
          'data: {"type":"thought","thought":"First chunk"}\n\n',
          'data: {"type":"thought","thought":"Should not fire"}\n\n',
        ]),
        { status: 200 }
      )
    );
    await expect(
      api.parseIngestStream(
        { text: 'garlic' },
        {
          onThought: (t) => {
            abortedThoughts.push(t);
            ac.abort();
          },
        },
        ac.signal
      )
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(abortedThoughts).toEqual(['First chunk']);
  });

  it('api.streamUpdateChat posts to /chat/update and dispatches tokens and done', async () => {
    let updateUrl = '';
    vi.spyOn(globalThis, 'fetch').mockImplementationOnce(async (input) => {
      updateUrl = String(input);
      return new Response(
        makeSseStream([
          'data: {"type":"token","token":"Updated"}\n',
          'data: {"type":"done","assistant_message":{"id":"u_a1","role":"assistant","content":"Updated"}}\n',
        ]),
        { status: 200 }
      );
    });
    let updateDone: ChatMessageOut | null = null;
    await api.streamUpdateChat('r1', { message: 'less salt', history: [] }, {
      onToken: () => {},
      onDone: (a) => { updateDone = a; },
    });
    expect(updateUrl).toBe('/api/recipes/r1/chat/update');
    expect((updateDone as ChatMessageOut | null)?.id).toBe('u_a1');
  });

  it('api.streamChat handles CRLF error events and trailing lines without a final newline', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        makeSseStream([
          'data: {"type":"token","token":"partial"}\r\n',
          'data: {"type":"error","error":"Model overloaded"}\r\n',
        ]),
        { status: 200 }
      )
    );
    let midStreamErr: string | null = null;
    await api.streamChat('r1', { message: 'hi' }, { onToken: () => {}, onError: (e) => { midStreamErr = e; } });
    expect(midStreamErr).toBe('Model overloaded');

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        makeSseStream([
          'data: {"type":"token","token":"ok"}\r\n',
          'data: {"type":"done","assistant_message":{"id":"a2","role":"assistant","content":"ok"}}',
        ]),
        { status: 200 }
      )
    );
    let trailingDone: ChatMessageOut | null = null;
    let trailingErr: string | null = null;
    await api.streamChat('r1', { message: 'hi' }, {
      onToken: () => {},
      onDone: (a) => { trailingDone = a; },
      onError: (e) => { trailingErr = e; },
    });
    expect((trailingDone as ChatMessageOut | null)?.id).toBe('a2');
    expect(trailingErr).toBeNull();
  });

  it('api.streamChat rejects malformed start/done SSE payloads instead of delivering undefined messages', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        makeSseStream([
          'data: {"type":"start","user_message":null,"context_summary":{}}\n\n',
          'data: {"type":"done","assistant_message":null}\n\n',
        ]),
        { status: 200 }
      )
    );
    const onStart = vi.fn();
    const onDone = vi.fn();
    const onError = vi.fn();
    await api.streamChat('r1', { message: 'hi' }, { onStart, onToken: () => {}, onDone, onError });
    expect(onStart).not.toHaveBeenCalled();
    expect(onDone).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledWith('Chat stream returned an invalid response.');
  });

  it('api.streamChat surfaces truncated streams, HTTP errors, null bodies, and suppresses AbortError', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(makeSseStream(['data: {"type":"token","token":"partial"}\n']), { status: 200 })
    );
    let eofErr: string | null = null;
    await api.streamChat('r1', { message: 'hi' }, { onToken: () => {}, onError: (e) => { eofErr = e; } });
    expect(eofErr ?? '').toMatch(/ended unexpectedly/i);

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ detail: 'LLM offline' }), { status: 503 })
    );
    let httpErr: string | null = null;
    await api.streamChat('r1', { message: 'hi' }, { onToken: () => {}, onError: (e) => { httpErr = e; } });
    expect(httpErr).toBe('LLM offline');

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(null, { status: 200 }));
    let nullBodyErr: string | null = null;
    await api.streamChat('r1', { message: 'hi' }, { onToken: () => {}, onError: (e) => { nullBodyErr = e; } });
    expect(nullBodyErr).toMatch(/unavailable/i);

    const ac = new AbortController();
    ac.abort();
    vi.spyOn(globalThis, 'fetch').mockImplementationOnce(async (_url, init) => {
      if (init?.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      return new Response('', { status: 200 });
    });
    let abortErr: string | null = null;
    await api.streamChat('r1', { message: 'hi' }, { onToken: () => {}, onError: (e) => { abortErr = e; } }, ac.signal);
    expect(abortErr).toBeNull();
  });

  it('extractParityWarnings returns null when verified, cleaned notes when unverified, and fallback when notes are empty', () => {
    expect(extractParityWarnings({ parity_verified: true, parity_notes: ['ignored'] })).toBeNull();
    expect(extractParityWarnings({})).toBeNull();
    expect(extractParityWarnings({ parity_verified: false, parity_notes: ['  Missing simmer note  ', ''] })).toEqual([
      'Missing simmer note',
    ]);
    const fallback = extractParityWarnings({ parity_verified: false, parity_notes: ['   '] });
    expect(fallback).toHaveLength(1);
    expect(fallback?.[0]).toMatch(/parity check/i);
  });

  it('settingsForm helpers map tabs, origins, and update payloads accurately', () => {
    expect(toOrigin('https://api.openai.com/v1/chat')).toBe('https://api.openai.com');
    expect(toOrigin('ftp://invalid.local')).toBe('');
    expect(toOrigin('not-a-url')).toBe('');

    const settings: SettingsOut = {
      llm_provider: 'openai_compatible',
      ollama_base_url: 'http://localhost:11434',
      ollama_model: 'qwen4:32b',
      gemini_api_key_set: false,
      gemini_model: 'gemini-2.5-flash',
      openai_base_url: 'https://api.openai.com/v1',
      openai_api_key_set: true,
      openai_model: 'gpt-4o-mini',
      anthropic_api_key_set: false,
      anthropic_model: 'claude-sonnet-4-5',
      whisper_base_url: '',
      whisper_api_key_set: false,
      whisper_model: '',
      cookies_file_present: false,
      ytdlp_cookies_path: '/data/cookies.txt',
      database_path: '/data/cookerer.db',
      env_defaults: {
        llm_provider: 'ollama',
        ollama_base_url: 'http://localhost:11434',
        ollama_model: 'qwen4:32b',
        gemini_model: 'gemini-2.5-flash',
        openai_base_url: 'https://api.openai.com/v1',
        openai_model: 'gpt-4o-mini',
        anthropic_model: 'claude-sonnet-4-5',
        whisper_base_url: '',
        whisper_model: 'Systran/faster-whisper-small',
      },
    };
    const form = toFormValues(settings);
    expect(form.providerTab).toBe('chatgpt');

    const chatgptPayload = buildSettingsPayload({
      ...form,
      openaiApiKeyInput: '  sk-test  ',
      whisperBaseUrl: '   ',
      whisperApiKeyInput: 'should-not-send',
    });
    expect(chatgptPayload.llm_provider).toBe('openai_compatible');
    expect(chatgptPayload.openai_base_url).toBe('https://api.openai.com/v1');
    expect(chatgptPayload.openai_api_key).toBe('sk-test');
    expect(chatgptPayload.whisper_base_url).toBe('');
    expect('whisper_api_key' in chatgptPayload).toBe(false);

    const geminiPayload = buildSettingsPayload({
      ...DEFAULT_SETTINGS_FORM,
      providerTab: 'gemini',
      geminiModel: 'gemini-2.5-pro',
      geminiApiKeyInput: 'AIza123',
      whisperBaseUrl: 'https://api.groq.com/openai/v1',
      whisperApiKeyInput: 'gsk_123',
      whisperModel: 'whisper-large-v3-turbo',
    });
    expect(geminiPayload.llm_provider).toBe('gemini');
    expect(geminiPayload.gemini_api_key).toBe('AIza123');
    expect(geminiPayload.whisper_api_key).toBe('gsk_123');
    expect(geminiPayload.whisper_model).toBe('whisper-large-v3-turbo');
    expect('anthropic_thinking_budget' in geminiPayload).toBe(false);

    const claudeForm = toFormValues({ ...settings, llm_provider: 'anthropic', anthropic_thinking_budget: 4096 });
    expect(claudeForm.anthropicThinkingBudget).toBe(4096);
    const claudePayload = buildSettingsPayload({ ...claudeForm, anthropicThinkingBudget: 2048 });
    expect(claudePayload.llm_provider).toBe('anthropic');
    expect(claudePayload.anthropic_thinking_budget).toBe(2048);
  });

  it('timerState helpers format, clamp, toggle, and tick kitchen timers deterministically', () => {
    expect(formatSeconds(0)).toBe('00:00');
    expect(formatSeconds(-5)).toBe('00:00');
    expect(formatSeconds(65)).toBe('01:05');

    expect(clampCustomTimerSeconds(5)).toBe(15);
    expect(clampCustomTimerSeconds(999999)).toBe(480 * 60);
    expect(clampCustomTimerSeconds(120.4)).toBe(120);

    const idle = makeIdleTimer(2);
    expect(idle).toEqual({ remainingSec: 120, endsAt: null, finished: false, ringing: false });

    const started = toggleTimerState(idle, 2, 10_000);
    expect(started.endsAt).toBe(130_000);
    expect(started.remainingSec).toBe(120);

    const paused = toggleTimerState(started, 2, 40_000);
    expect(paused.endsAt).toBeNull();
    expect(paused.remainingSec).toBe(90);

    const ticked = tickTimers({ step1: started, idle: makeIdleTimer(1) }, 129_500);
    expect(ticked.step1.remainingSec).toBe(1);
    expect(ticked.step1.ringing).toBe(false);

    const done = tickTimers(ticked, 130_000);
    expect(done.step1.remainingSec).toBe(0);
    expect(done.step1.endsAt).toBeNull();
    expect(done.step1.finished).toBe(true);
    expect(done.step1.ringing).toBe(true);

    expect(tickTimers(done, 135_000)).toBe(done);

    const restarted = toggleTimerState(done.step1, 2, 140_000);
    expect(restarted.remainingSec).toBe(120);
    expect(restarted.endsAt).toBe(260_000);
    expect(restarted.finished).toBe(false);
  });
});
