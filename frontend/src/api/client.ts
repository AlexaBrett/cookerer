import type {
  ChatContextSummary,
  ChatHistoryOut,
  ChatMessageOut,
  ChatTurn,
  CompareVersionsOut,
  DraftVersionResponse,
  GeminiModelInfo,
  HealthResponse,
  IngestParseResponse,
  LLMProvider,
  NoteOut,
  OllamaModelInfo,
  PrepTaskItem,
  RecipeData,
  RecipeDetailOut,
  RecipeDiff,
  RecipeListItemOut,
  SettingsOut,
  StepItem,
  VersionDetailOut,
} from '../types/recipe';

const enc = encodeURIComponent;

function extractErrorMessage(rawText: string, status: number): string {
  const fallback = `HTTP ${status}`;
  if (!rawText) return fallback;
  try {
    const parsed = JSON.parse(rawText);
    if (typeof parsed?.detail === 'string' && parsed.detail) return parsed.detail;
    if (Array.isArray(parsed?.detail)) {
      const joined = parsed.detail
        .map((d: { msg?: string; loc?: unknown[] }) => d?.msg)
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
  if (init?.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  const resp = await fetch(`/api${path}`, {
    ...init,
    headers: {
      ...headers,
      ...(init?.headers as Record<string, string> | undefined),
    },
  });
  if (!resp.ok) {
    const raw = await resp.text();
    throw new Error(extractErrorMessage(raw, resp.status));
  }
  if (resp.status === 204) {
    return undefined as T;
  }
  return resp.json() as Promise<T>;
}

async function uploadRawImage<T>(path: string, file: File, signal?: AbortSignal): Promise<T> {
  const resp = await fetch(`/api${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': file.type || 'application/octet-stream',
    },
    body: file,
    signal,
  });

  if (!resp.ok) {
    const raw = await resp.text().catch(() => '');
    throw new Error(extractErrorMessage(raw, resp.status));
  }
  return (await resp.json()) as T;
}

export const api = {
  health: (signal?: AbortSignal) => request<HealthResponse>('/health', { signal }),

  getSettings: () => request<SettingsOut>('/settings'),
  updateSettings: (payload: {
    llm_provider?: LLMProvider;
    ollama_base_url?: string;
    ollama_model?: string;
    gemini_api_key?: string;
    gemini_model?: string;
    whisper_base_url?: string;
    whisper_model?: string;
  }) => request<SettingsOut>('/settings', { method: 'PUT', body: JSON.stringify(payload) }),
  listOllamaModels: (baseUrl?: string, signal?: AbortSignal) =>
    request<{ base_url: string; models: OllamaModelInfo[] }>(
      baseUrl ? `/settings/models?base_url=${enc(baseUrl)}` : '/settings/models',
      { signal }
    ),
  testGemini: (apiKey?: string, signal?: AbortSignal) =>
    request<{ reachable: boolean; models: GeminiModelInfo[] }>('/settings/gemini/test', {
      method: 'POST',
      body: JSON.stringify(apiKey ? { api_key: apiKey } : {}),
      signal,
    }),
  testWhisper: (baseUrl?: string, signal?: AbortSignal) =>
    request<{ base_url: string; reachable: boolean; models: string[] }>(
      baseUrl ? `/settings/whisper/test?base_url=${enc(baseUrl)}` : '/settings/whisper/test',
      { signal }
    ),

  parseIngest: (
    payload: { text?: string; url?: string; transcribe_mode?: 'auto' | 'always' | 'never' },
    signal?: AbortSignal
  ) =>
    request<IngestParseResponse>('/ingest/parse', {
      method: 'POST',
      body: JSON.stringify(payload),
      signal,
    }),

  generateMiseEnPlace: (recipeId: string, versionId?: string, signal?: AbortSignal) =>
    request<{
      prep_tasks: PrepTaskItem[];
      steps?: StepItem[] | null;
      cookbook_steps?: StepItem[] | null;
      parity_verified?: boolean;
      parity_notes?: string[];
    }>(`/recipes/${enc(recipeId)}/mise-en-place/generate`, {
      method: 'POST',
      body: JSON.stringify({ version_id: versionId ?? null }),
      signal,
    }),

  syncModes: (
    payload: { data: RecipeData; source_mode: 'cookbook' | 'mise_en_place' },
    signal?: AbortSignal
  ) =>
    request<{
      data: RecipeData;
      parity_verified: boolean;
      parity_notes: string[];
    }>('/recipes/sync-modes', {
      method: 'POST',
      body: JSON.stringify(payload),
      signal,
    }),

  listRecipes: (q = '', tag = '', signal?: AbortSignal) => {
    const params = new URLSearchParams();
    if (q) params.set('q', q);
    if (tag) params.set('tag', tag);
    const qs = params.toString();
    return request<RecipeListItemOut[]>(`/recipes${qs ? `?${qs}` : ''}`, { signal });
  },

  createRecipe: (payload: {
    source_url?: string | null;
    source_type: 'paste' | 'url' | 'manual';
    source_raw: string;
    image_filename?: string | null;
    label?: string;
    data: RecipeData;
  }) =>
    request<RecipeDetailOut>('/recipes', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getRecipe: (recipeId: string, versionId?: string, signal?: AbortSignal) =>
    request<RecipeDetailOut>(
      versionId
        ? `/recipes/${enc(recipeId)}?version_id=${enc(versionId)}`
        : `/recipes/${enc(recipeId)}`,
      { signal }
    ),

  deleteRecipe: (recipeId: string) =>
    request<void>(`/recipes/${enc(recipeId)}`, { method: 'DELETE' }),

  fetchRecipeThumbnail: (
    recipeId: string,
    payload: { source_url?: string | null } = {},
    signal?: AbortSignal
  ) =>
    request<RecipeDetailOut>(`/recipes/${enc(recipeId)}/thumbnail/fetch`, {
      method: 'POST',
      body: JSON.stringify(payload),
      signal,
    }),

  uploadRecipeThumbnail: (recipeId: string, file: File, signal?: AbortSignal) =>
    uploadRawImage<RecipeDetailOut>(`/recipes/${enc(recipeId)}/thumbnail/upload`, file, signal),

  deleteRecipeThumbnail: (recipeId: string, signal?: AbortSignal) =>
    request<RecipeDetailOut>(`/recipes/${enc(recipeId)}/thumbnail`, {
      method: 'DELETE',
      signal,
    }),

  uploadStandaloneImage: (file: File, signal?: AbortSignal) =>
    uploadRawImage<{ image_filename: string; image_url: string }>('/images/upload', file, signal),

  fetchStandaloneImage: (sourceUrl: string, signal?: AbortSignal) =>
    request<{ image_filename: string; image_url: string }>('/images/fetch', {
      method: 'POST',
      body: JSON.stringify({ source_url: sourceUrl }),
      signal,
    }),

  createVersion: (
    recipeId: string,
    payload: {
      parent_version_id?: string | null;
      label?: string;
      change_summary?: string;
      data: RecipeData;
      set_as_current?: boolean;
    },
    signal?: AbortSignal
  ) =>
    request<VersionDetailOut>(`/recipes/${enc(recipeId)}/versions`, {
      method: 'POST',
      body: JSON.stringify(payload),
      signal,
    }),

  activateVersion: (recipeId: string, versionId: string) =>
    request<VersionDetailOut>(`/recipes/${enc(recipeId)}/versions/${enc(versionId)}/activate`, {
      method: 'POST',
    }),

  deleteVersion: (recipeId: string, versionId: string) =>
    request<{ deleted_version_id: string; current_version_id: string | null }>(
      `/recipes/${enc(recipeId)}/versions/${enc(versionId)}`,
      { method: 'DELETE' }
    ),

  compareVersions: (recipeId: string, fromId: string, toId: string, signal?: AbortSignal) =>
    request<CompareVersionsOut>(
      `/recipes/${enc(recipeId)}/compare?from=${enc(fromId)}&to=${enc(toId)}`,
      { signal }
    ),

  draftNextVersion: (
    recipeId: string,
    payload: {
      base_version_id?: string | null;
      instruction?: string;
      include_notes?: boolean;
      include_chat?: boolean;
      draft_data?: RecipeData | null;
      chat_history?: ChatTurn[] | null;
    },
    signal?: AbortSignal
  ) =>
    request<DraftVersionResponse>(`/recipes/${enc(recipeId)}/versions/draft`, {
      method: 'POST',
      body: JSON.stringify(payload),
      signal,
    }),

  previewVersionDiff: (
    recipeId: string,
    payload: {
      base_version_id?: string | null;
      proposed_data: RecipeData;
    },
    signal?: AbortSignal
  ) =>
    request<{ base_version_id: string; base_version_number: number; diff: RecipeDiff }>(
      `/recipes/${enc(recipeId)}/versions/diff-preview`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
        signal,
      }
    ),

  createNote: (
    recipeId: string,
    payload: {
      version_id: string;
      content: string;
      rating?: number | null;
      cooked_at?: string | null;
    }
  ) =>
    request<NoteOut>(`/recipes/${enc(recipeId)}/notes`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  deleteNote: (noteId: string) => request<void>(`/notes/${enc(noteId)}`, { method: 'DELETE' }),

  getChatHistory: (recipeId: string, versionId?: string, signal?: AbortSignal) =>
    request<ChatHistoryOut>(
      versionId
        ? `/recipes/${enc(recipeId)}/chat?version_id=${enc(versionId)}`
        : `/recipes/${enc(recipeId)}/chat`,
      { signal }
    ),

  clearChatHistory: (recipeId: string) =>
    request<void>(`/recipes/${enc(recipeId)}/chat`, { method: 'DELETE' }),

  async streamChat(
    recipeId: string,
    payload: { message: string; version_id?: string; draft_data?: RecipeData | null },
    callbacks: {
      onStart?: (userMessage: ChatMessageOut, contextSummary: ChatContextSummary) => void;
      onToken: (token: string) => void;
      onDone?: (assistantMessage: ChatMessageOut) => void;
      onError?: (error: string) => void;
    },
    signal?: AbortSignal
  ): Promise<void> {
    return streamChatSse(`/api/recipes/${enc(recipeId)}/chat`, payload, callbacks, signal);
  },

  async streamUpdateChat(
    recipeId: string,
    payload: {
      message: string;
      version_id?: string;
      draft_data?: RecipeData | null;
      history: ChatTurn[];
    },
    callbacks: {
      onStart?: (userMessage: ChatMessageOut, contextSummary: ChatContextSummary) => void;
      onToken: (token: string) => void;
      onDone?: (assistantMessage: ChatMessageOut) => void;
      onError?: (error: string) => void;
    },
    signal?: AbortSignal
  ): Promise<void> {
    return streamChatSse(`/api/recipes/${enc(recipeId)}/chat/update`, payload, callbacks, signal);
  },
};

async function streamChatSse(
  url: string,
  payload: unknown,
  callbacks: {
    onStart?: (userMessage: ChatMessageOut, contextSummary: ChatContextSummary) => void;
    onToken: (token: string) => void;
    onDone?: (assistantMessage: ChatMessageOut) => void;
    onError?: (error: string) => void;
  },
  signal?: AbortSignal
): Promise<void> {
  let resp: Response;
  try {
    resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal,
    });
  } catch (err) {
    if (signal?.aborted) return;
    if (err instanceof DOMException && err.name === 'AbortError') return;
    callbacks.onError?.(err instanceof Error ? err.message : 'Network error connecting to chat.');
    return;
  }

  if (!resp.ok || !resp.body) {
    const raw = await resp.text().catch(() => '');
    if (signal?.aborted) return;
    callbacks.onError?.(extractErrorMessage(raw, resp.status));
    return;
  }

  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let terminalReceived = false;

  const processLine = (line: string) => {
    if (signal?.aborted) return;
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) return;
    const jsonStr = trimmed.slice(5).trim();
    if (!jsonStr) return;
    try {
      const evt = JSON.parse(jsonStr);
      if (evt.type === 'start') {
        callbacks.onStart?.(evt.user_message, evt.context_summary);
      } else if (evt.type === 'token') {
        callbacks.onToken(evt.token);
      } else if (evt.type === 'done') {
        terminalReceived = true;
        callbacks.onDone?.(evt.assistant_message);
      } else if (evt.type === 'error') {
        terminalReceived = true;
        callbacks.onError?.(evt.error);
      }
    } catch {
      // ignore malformed partial JSON chunk
    }
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        buffer += decoder.decode();
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        processLine(line);
      }
    }

    // Flush any trailing buffered line without newline
    if (!signal?.aborted && buffer.trim()) {
      for (const line of buffer.split('\n')) {
        processLine(line);
      }
    }

    if (!terminalReceived && !signal?.aborted) {
      callbacks.onError?.('Chat stream ended unexpectedly before completing.');
    }
  } catch (err) {
    if (signal?.aborted || terminalReceived) return;
    if (err instanceof DOMException && err.name === 'AbortError') return;
    callbacks.onError?.(err instanceof Error ? err.message : 'Chat stream interrupted.');
  } finally {
    reader.releaseLock();
  }
}
