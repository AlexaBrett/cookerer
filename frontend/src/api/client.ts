import type {
  AnthropicModelInfo, ChatContextSummary, ChatHistoryOut, ChatMessageOut, ChatTurn, CompareVersionsOut,
  CookModeContext, DraftVersionResponse, GeminiModelInfo, GeneratedPrepPayload, HealthResponse,
  IngestParseResponse, LLMProvider, NoteOut, OllamaModelInfo, OpenAIModelInfo, RecipeData,
  RecipeDetailOut, RecipeDiff, RecipeListItemOut, SettingsOut, StandaloneImageOut, VersionDetailOut,
} from '../types/recipe';
import { isAbortError } from '../utils/recipeHelpers';

const enc = encodeURIComponent;

export function extractErrorMessage(rawText: string, status: number): string {
  const fallback = `HTTP ${status}`;
  if (!rawText) return fallback;
  try {
    const parsed = JSON.parse(rawText);
    if (typeof parsed?.detail === 'string' && parsed.detail) return parsed.detail;
    if (Array.isArray(parsed?.detail)) {
      const joined = parsed.detail
        .map((d: { loc?: unknown[]; msg?: string }) => {
          if (!d?.msg) return '';
          const field = Array.isArray(d.loc) ? d.loc.filter((part) => part !== 'body').join('.') : '';
          return field ? `${field}: ${d.msg}` : d.msg;
        })
        .filter(Boolean)
        .join('; ');
      if (joined) return joined;
    }
    if (typeof parsed?.message === 'string' && parsed.message) return parsed.message;
  } catch {
    return rawText.slice(0, 240);
  }
  return fallback;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = {};
  if (init?.body !== undefined && !(init.body instanceof File)) headers['Content-Type'] = 'application/json';
  const resp = await fetch(`/api${path}`, { ...init, headers: { ...headers, ...(init?.headers as Record<string, string> | undefined) } });
  if (!resp.ok) throw new Error(extractErrorMessage(await resp.text().catch(() => ''), resp.status));
  return resp.status === 204 ? (undefined as T) : ((await resp.json()) as T);
}

const get = <T>(path: string, signal?: AbortSignal) => request<T>(path, { signal });
const post = <T>(path: string, body?: unknown, signal?: AbortSignal) =>
  request<T>(path, { method: 'POST', ...(body !== undefined ? { body: JSON.stringify(body) } : {}), signal });
const put = <T>(path: string, body: unknown, signal?: AbortSignal) =>
  request<T>(path, { method: 'PUT', body: JSON.stringify(body), signal });
const del = <T = void>(path: string, signal?: AbortSignal) => request<T>(path, { method: 'DELETE', signal });
const uploadRawImage = <T>(path: string, file: File, signal?: AbortSignal) =>
  request<T>(path, { method: 'POST', headers: { 'Content-Type': file.type || 'application/octet-stream' }, body: file, signal });

export interface StreamChatCallbacks {
  onStart?: (userMessage: ChatMessageOut, contextSummary: ChatContextSummary) => void;
  onStatus?: (status: string | null) => void;
  onThought?: (thought: string) => void;
  onToken: (token: string) => void;
  onDone?: (assistantMessage: ChatMessageOut) => void;
  onError?: (error: string) => void;
}

function isChatMessage(v: unknown): v is ChatMessageOut {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const o = v as Record<string, unknown>;
  return typeof o.id === 'string' && (o.role === 'user' || o.role === 'assistant') && typeof o.content === 'string';
}

function isContextSummary(v: unknown): v is ChatContextSummary {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  return typeof (v as Record<string, unknown>).active_version_number === 'number';
}

function handleStartEvent(evt: Record<string, unknown>, callbacks: StreamChatCallbacks): void {
  if (isChatMessage(evt.user_message) && isContextSummary(evt.context_summary)) {
    callbacks.onStart?.(evt.user_message, evt.context_summary);
  }
}

function handleDoneEvent(evt: Record<string, unknown>, callbacks: StreamChatCallbacks): true {
  if (isChatMessage(evt.assistant_message)) callbacks.onDone?.(evt.assistant_message);
  else callbacks.onError?.('Chat stream returned an invalid response.');
  return true;
}

function handleStatusEvent(evt: Record<string, unknown>, callbacks: StreamChatCallbacks): void {
  callbacks.onStatus?.(typeof evt.status === 'string' && evt.status.trim() ? evt.status.trim() : null);
}

function handleThoughtEvent(evt: Record<string, unknown>, callbacks: StreamChatCallbacks): void {
  if (typeof evt.thought === 'string' && evt.thought) callbacks.onThought?.(evt.thought);
}

function handleErrorEvent(evt: Record<string, unknown>, callbacks: StreamChatCallbacks): true {
  callbacks.onError?.(typeof evt.error === 'string' && evt.error ? evt.error : 'Chat stream error.');
  return true;
}

function parseSseEvent(line: string): Record<string, unknown> | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith('data:')) return null;
  const jsonStr = trimmed.slice(5).trim();
  if (!jsonStr) return null;
  try {
    const parsed: unknown = JSON.parse(jsonStr);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function dispatchSseLine(line: string, callbacks: StreamChatCallbacks, signal?: AbortSignal): boolean {
  if (signal?.aborted) return false;
  const evt = parseSseEvent(line);
  if (!evt) return false;
  switch (evt.type) {
    case 'start':
      handleStartEvent(evt, callbacks);
      return false;
    case 'status':
      handleStatusEvent(evt, callbacks);
      return false;
    case 'thought':
      handleThoughtEvent(evt, callbacks);
      return false;
    case 'token':
      callbacks.onToken(typeof evt.token === 'string' ? evt.token : '');
      return false;
    case 'done':
      return handleDoneEvent(evt, callbacks);
    case 'error':
      return handleErrorEvent(evt, callbacks);
    default:
      return false;
  }
}

function dispatchLines(lines: string[], callbacks: StreamChatCallbacks, signal?: AbortSignal): boolean {
  for (const line of lines) {
    if (dispatchSseLine(line, callbacks, signal)) return true;
  }
  return false;
}

function reportStreamError(err: unknown, callbacks: StreamChatCallbacks, suppress: boolean): void {
  if (suppress || isAbortError(err)) return;
  callbacks.onError?.(err instanceof Error ? err.message : 'Chat stream interrupted.');
}

async function consumeChatStream(
  body: ReadableStream<Uint8Array>,
  callbacks: StreamChatCallbacks,
  signal?: AbortSignal
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let streamDone = false;
  let terminalReceived = false;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        streamDone = true;
        buffer += decoder.decode();
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      if (dispatchLines(lines, callbacks, signal)) {
        terminalReceived = true;
        break;
      }
    }
    if (!terminalReceived && !signal?.aborted && buffer.trim()) {
      terminalReceived = dispatchLines(buffer.split('\n'), callbacks, signal);
    }
    if (!terminalReceived && !signal?.aborted) {
      callbacks.onError?.('Chat stream ended unexpectedly before completing.');
    }
  } catch (err) {
    reportStreamError(err, callbacks, Boolean(signal?.aborted || terminalReceived));
  } finally {
    if (!streamDone) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

async function streamChatSse(url: string, payload: unknown, callbacks: StreamChatCallbacks, signal?: AbortSignal): Promise<void> {
  let resp: Response;
  try {
    resp = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal });
  } catch (err) {
    if (signal?.aborted || isAbortError(err)) return;
    callbacks.onError?.(err instanceof Error ? err.message : 'Network error connecting to chat.');
    return;
  }
  if (!resp.ok || !resp.body) {
    const raw = await resp.text().catch(() => '');
    if (!signal?.aborted) {
      callbacks.onError?.(resp.ok ? 'Streaming response body was unavailable.' : extractErrorMessage(raw, resp.status));
    }
    return;
  }
  await consumeChatStream(resp.body, callbacks, signal);
}

export interface ParseIngestStreamCallbacks {
  onStatus?: (status: string) => void;
  onThought?: (thought: string) => void;
}

interface ParseSseState {
  result: IngestParseResponse | null;
  error: string | null;
}

function dispatchParseSseLine(
  line: string,
  callbacks: ParseIngestStreamCallbacks,
  state: ParseSseState,
  signal?: AbortSignal
): boolean {
  if (signal?.aborted) return true;
  const evt = parseSseEvent(line);
  if (!evt) return false;
  if (evt.type === 'status' && typeof evt.status === 'string') {
    callbacks.onStatus?.(evt.status.trim());
    return false;
  }
  if (evt.type === 'thought' && typeof evt.thought === 'string' && evt.thought) {
    callbacks.onThought?.(evt.thought);
    return false;
  }
  if (evt.type === 'result' && evt.result && typeof evt.result === 'object') {
    state.result = evt.result as IngestParseResponse;
    return true;
  }
  if (evt.type === 'error') {
    state.error = typeof evt.error === 'string' && evt.error ? evt.error : 'Failed to parse recipe.';
    return true;
  }
  return false;
}

function dispatchParseLines(
  lines: string[],
  callbacks: ParseIngestStreamCallbacks,
  state: ParseSseState,
  signal?: AbortSignal
): boolean {
  for (const line of lines) {
    if (dispatchParseSseLine(line, callbacks, state, signal)) return true;
  }
  return false;
}

async function consumeParseIngestBody(
  body: ReadableStream<Uint8Array>,
  callbacks: ParseIngestStreamCallbacks,
  signal?: AbortSignal
): Promise<ParseSseState> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const state: ParseSseState = { result: null, error: null };
  let buffer = '';
  let streamDone = false;
  let terminal = false;

  try {
    while (!terminal && !signal?.aborted) {
      const { value, done } = await reader.read();
      if (done) {
        streamDone = true;
        buffer += decoder.decode();
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      terminal = dispatchParseLines(lines, callbacks, state, signal);
    }
    if (!terminal && !signal?.aborted && buffer.trim()) {
      dispatchParseLines(buffer.split('\n'), callbacks, state, signal);
    }
  } finally {
    if (!streamDone) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  return state;
}

async function streamParseIngestSse(
  payload: { text?: string; url?: string; transcribe_mode?: 'auto' | 'always' | 'never' },
  callbacks: ParseIngestStreamCallbacks,
  signal?: AbortSignal
): Promise<IngestParseResponse> {
  const resp = await fetch('/api/ingest/parse/stream', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });
  if (!resp.ok || !resp.body) {
    const raw = await resp.text().catch(() => '');
    throw new Error(resp.ok ? 'Streaming response body was unavailable.' : extractErrorMessage(raw, resp.status));
  }
  const state = await consumeParseIngestBody(resp.body, callbacks, signal);
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  if (state.error) throw new Error(state.error);
  if (!state.result) throw new Error('Recipe extraction stream ended unexpectedly before completing.');
  return state.result;
}

export interface SettingsUpdatePayload {
  llm_provider?: LLMProvider;
  ollama_base_url?: string;
  ollama_model?: string;
  gemini_api_key?: string;
  gemini_model?: string;
  openai_base_url?: string;
  openai_api_key?: string;
  openai_model?: string;
  anthropic_api_key?: string;
  anthropic_model?: string;
  anthropic_thinking_budget?: number;
  whisper_base_url?: string;
  whisper_api_key?: string;
  whisper_model?: string;
}

export const api = {
  health: (signal?: AbortSignal) => get<HealthResponse>('/health', signal),
  getSettings: (signal?: AbortSignal) => get<SettingsOut>('/settings', signal),
  updateSettings: (payload: SettingsUpdatePayload) => put<SettingsOut>('/settings', payload),
  listOllamaModels: (baseUrl?: string, signal?: AbortSignal) =>
    get<{ base_url: string; models: OllamaModelInfo[] }>(baseUrl ? `/settings/models?base_url=${enc(baseUrl)}` : '/settings/models', signal),
  testGemini: (apiKey?: string, signal?: AbortSignal) =>
    post<{ reachable: boolean; models: GeminiModelInfo[] }>('/settings/gemini/test', apiKey ? { api_key: apiKey } : {}, signal),
  testOpenAI: (payload: { base_url?: string; api_key?: string } = {}, signal?: AbortSignal) =>
    post<{ base_url: string; reachable: boolean; models: OpenAIModelInfo[] }>('/settings/openai/test', payload, signal),
  testAnthropic: (apiKey?: string, signal?: AbortSignal) =>
    post<{ reachable: boolean; models: AnthropicModelInfo[] }>('/settings/anthropic/test', apiKey ? { api_key: apiKey } : {}, signal),
  testWhisper: (payload: { base_url?: string; api_key?: string } = {}, signal?: AbortSignal) =>
    post<{ base_url: string; reachable: boolean; models: string[] }>('/settings/whisper/test', payload, signal),

  parseIngest: (payload: { text?: string; url?: string; transcribe_mode?: 'auto' | 'always' | 'never' }, signal?: AbortSignal) =>
    post<IngestParseResponse>('/ingest/parse', payload, signal),
  parseIngestStream: (
    payload: { text?: string; url?: string; transcribe_mode?: 'auto' | 'always' | 'never' },
    callbacks: ParseIngestStreamCallbacks = {},
    signal?: AbortSignal
  ) => streamParseIngestSse(payload, callbacks, signal),
  generateMiseEnPlace: (recipeId: string, versionId?: string, signal?: AbortSignal) =>
    post<GeneratedPrepPayload>(
      `/recipes/${enc(recipeId)}/mise-en-place/generate`, { version_id: versionId ?? null }, signal
    ),
  syncModes: (payload: { data: RecipeData; source_mode: 'cookbook' | 'mise_en_place' }, signal?: AbortSignal) =>
    post<{ data: RecipeData; parity_verified: boolean; parity_notes: string[] }>('/recipes/sync-modes', payload, signal),

  listRecipes: (q = '', tag = '', signal?: AbortSignal) => {
    const params = new URLSearchParams();
    if (q) params.set('q', q);
    if (tag) params.set('tag', tag);
    const qs = params.toString();
    return get<RecipeListItemOut[]>(`/recipes${qs ? `?${qs}` : ''}`, signal);
  },
  createRecipe: (payload: {
    source_url?: string | null; source_type: 'paste' | 'url' | 'manual'; source_raw: string;
    image_filename?: string | null; label?: string; data: RecipeData;
  }) => post<RecipeDetailOut>('/recipes', payload),
  getRecipe: (recipeId: string, versionId?: string, signal?: AbortSignal) =>
    get<RecipeDetailOut>(versionId ? `/recipes/${enc(recipeId)}?version_id=${enc(versionId)}` : `/recipes/${enc(recipeId)}`, signal),
  deleteRecipe: (recipeId: string) => del(`/recipes/${enc(recipeId)}`),

  fetchRecipeThumbnail: (recipeId: string, payload: { source_url?: string | null } = {}, signal?: AbortSignal) =>
    post<RecipeDetailOut>(`/recipes/${enc(recipeId)}/thumbnail/fetch`, payload, signal),
  uploadRecipeThumbnail: (recipeId: string, file: File, signal?: AbortSignal) =>
    uploadRawImage<RecipeDetailOut>(`/recipes/${enc(recipeId)}/thumbnail/upload`, file, signal),
  deleteRecipeThumbnail: (recipeId: string, signal?: AbortSignal) => del<RecipeDetailOut>(`/recipes/${enc(recipeId)}/thumbnail`, signal),
  uploadStandaloneImage: (file: File, signal?: AbortSignal) => uploadRawImage<StandaloneImageOut>('/images/upload', file, signal),
  fetchStandaloneImage: (sourceUrl: string, signal?: AbortSignal) => post<StandaloneImageOut>('/images/fetch', { source_url: sourceUrl }, signal),

  createVersion: (
    recipeId: string,
    payload: { parent_version_id?: string | null; label?: string; change_summary?: string; data: RecipeData; set_as_current?: boolean },
    signal?: AbortSignal
  ) => post<VersionDetailOut>(`/recipes/${enc(recipeId)}/versions`, payload, signal),
  activateVersion: (recipeId: string, versionId: string) => post<VersionDetailOut>(`/recipes/${enc(recipeId)}/versions/${enc(versionId)}/activate`),
  deleteVersion: (recipeId: string, versionId: string) =>
    del<{ deleted_version_id: string; current_version_id: string | null }>(`/recipes/${enc(recipeId)}/versions/${enc(versionId)}`),
  compareVersions: (recipeId: string, fromId: string, toId: string, signal?: AbortSignal) =>
    get<CompareVersionsOut>(`/recipes/${enc(recipeId)}/compare?from=${enc(fromId)}&to=${enc(toId)}`, signal),
  draftNextVersion: (
    recipeId: string,
    payload: { base_version_id?: string | null; instruction?: string; include_notes?: boolean; include_chat?: boolean; draft_data?: RecipeData | null; chat_history?: ChatTurn[] | null },
    signal?: AbortSignal
  ) => post<DraftVersionResponse>(`/recipes/${enc(recipeId)}/versions/draft`, payload, signal),
  previewVersionDiff: (recipeId: string, payload: { base_version_id?: string | null; proposed_data: RecipeData }, signal?: AbortSignal) =>
    post<{ base_version_id: string; base_version_number: number; diff: RecipeDiff }>(`/recipes/${enc(recipeId)}/versions/diff-preview`, payload, signal),

  createNote: (recipeId: string, payload: { version_id: string; content: string; rating?: number | null; cooked_at?: string | null }) =>
    post<NoteOut>(`/recipes/${enc(recipeId)}/notes`, payload),
  deleteNote: (noteId: string) => del(`/notes/${enc(noteId)}`),

  getChatHistory: (recipeId: string, versionId?: string, signal?: AbortSignal) =>
    get<ChatHistoryOut>(versionId ? `/recipes/${enc(recipeId)}/chat?version_id=${enc(versionId)}` : `/recipes/${enc(recipeId)}/chat`, signal),
  clearChatHistory: (recipeId: string) => del(`/recipes/${enc(recipeId)}/chat`),
  streamChat: (
    recipeId: string,
    payload: {
      message: string; version_id?: string; draft_data?: RecipeData | null;
      cook_context?: CookModeContext | null; scale_factor?: number | null;
    },
    callbacks: StreamChatCallbacks,
    signal?: AbortSignal
  ) =>
    streamChatSse(`/api/recipes/${enc(recipeId)}/chat`, payload, callbacks, signal),
  streamUpdateChat: (
    recipeId: string,
    payload: { message: string; version_id?: string; draft_data?: RecipeData | null; history: ChatTurn[] },
    callbacks: StreamChatCallbacks,
    signal?: AbortSignal
  ) => streamChatSse(`/api/recipes/${enc(recipeId)}/chat/update`, payload, callbacks, signal),
};
