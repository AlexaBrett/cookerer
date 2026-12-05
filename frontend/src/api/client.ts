import type {
  ChatContextSummary,
  ChatHistoryOut,
  ChatMessageOut,
  CompareVersionsOut,
  DraftVersionResponse,
  HealthResponse,
  IngestParseResponse,
  NoteOut,
  OllamaModelInfo,
  PrepTaskItem,
  RecipeData,
  RecipeDetailOut,
  RecipeListItemOut,
  SettingsOut,
  VersionDetailOut,
} from '../types/recipe';

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const resp = await fetch(`/api${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
  if (!resp.ok) {
    let message = `HTTP ${resp.status}`;
    try {
      const errBody = await resp.json();
      message = errBody.detail || errBody.message || message;
    } catch {
      const text = await resp.text();
      if (text) message = text.slice(0, 240);
    }
    throw new Error(message);
  }
  if (resp.status === 204) {
    return undefined as T;
  }
  return resp.json() as Promise<T>;
}

export const api = {
  health: () => request<HealthResponse>('/health'),

  getSettings: () => request<SettingsOut>('/settings'),
  updateSettings: (payload: { ollama_base_url?: string; ollama_model?: string }) =>
    request<SettingsOut>('/settings', { method: 'PUT', body: JSON.stringify(payload) }),
  listOllamaModels: (baseUrl?: string) =>
    request<{ base_url: string; models: OllamaModelInfo[] }>(
      baseUrl ? `/settings/models?base_url=${encodeURIComponent(baseUrl)}` : '/settings/models'
    ),

  parseIngest: (payload: { text?: string; url?: string }) =>
    request<IngestParseResponse>('/ingest/parse', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  generateMiseEnPlace: (recipeId: string, versionId?: string) =>
    request<{ prep_tasks: PrepTaskItem[] }>(`/recipes/${recipeId}/mise-en-place/generate`, {
      method: 'POST',
      body: JSON.stringify({ version_id: versionId ?? null }),
    }),

  listRecipes: (q = '', tag = '') => {
    const params = new URLSearchParams();
    if (q) params.set('q', q);
    if (tag) params.set('tag', tag);
    const qs = params.toString();
    return request<RecipeListItemOut[]>(`/recipes${qs ? `?${qs}` : ''}`);
  },

  createRecipe: (payload: {
    source_url?: string | null;
    source_type: 'paste' | 'url' | 'manual';
    source_raw: string;
    label?: string;
    data: RecipeData;
  }) =>
    request<RecipeDetailOut>('/recipes', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getRecipe: (recipeId: string, versionId?: string) =>
    request<RecipeDetailOut>(
      versionId
        ? `/recipes/${recipeId}?version_id=${encodeURIComponent(versionId)}`
        : `/recipes/${recipeId}`
    ),

  deleteRecipe: (recipeId: string) =>
    request<void>(`/recipes/${recipeId}`, { method: 'DELETE' }),

  createVersion: (
    recipeId: string,
    payload: {
      parent_version_id?: string | null;
      label?: string;
      change_summary?: string;
      data: RecipeData;
      set_as_current?: boolean;
    }
  ) =>
    request<VersionDetailOut>(`/recipes/${recipeId}/versions`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  activateVersion: (recipeId: string, versionId: string) =>
    request<VersionDetailOut>(`/recipes/${recipeId}/versions/${versionId}/activate`, {
      method: 'POST',
    }),

  compareVersions: (recipeId: string, fromId: string, toId: string) =>
    request<CompareVersionsOut>(
      `/recipes/${recipeId}/compare?from=${encodeURIComponent(fromId)}&to=${encodeURIComponent(toId)}`
    ),

  draftNextVersion: (
    recipeId: string,
    payload: {
      base_version_id?: string | null;
      instruction?: string;
      include_notes?: boolean;
      include_chat?: boolean;
    }
  ) =>
    request<DraftVersionResponse>(`/recipes/${recipeId}/versions/draft`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  createNote: (
    recipeId: string,
    payload: {
      version_id: string;
      content: string;
      rating?: number | null;
      cooked_at?: string | null;
    }
  ) =>
    request<NoteOut>(`/recipes/${recipeId}/notes`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  deleteNote: (noteId: string) => request<void>(`/notes/${noteId}`, { method: 'DELETE' }),

  getChatHistory: (recipeId: string, versionId?: string) =>
    request<ChatHistoryOut>(
      versionId
        ? `/recipes/${recipeId}/chat?version_id=${encodeURIComponent(versionId)}`
        : `/recipes/${recipeId}/chat`
    ),

  clearChatHistory: (recipeId: string) =>
    request<void>(`/recipes/${recipeId}/chat`, { method: 'DELETE' }),

  async streamChat(
    recipeId: string,
    payload: { message: string; version_id?: string },
    callbacks: {
      onStart?: (userMessage: ChatMessageOut, contextSummary: ChatContextSummary) => void;
      onToken: (token: string) => void;
      onDone?: (assistantMessage: ChatMessageOut) => void;
      onError?: (error: string) => void;
    }
  ): Promise<void> {
    const resp = await fetch(`/api/recipes/${recipeId}/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!resp.ok || !resp.body) {
      let msg = `HTTP ${resp.status}`;
      try {
        const j = await resp.json();
        msg = j.detail || msg;
      } catch {
        // ignore
      }
      callbacks.onError?.(msg);
      return;
    }

    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data: ')) continue;
        try {
          const evt = JSON.parse(trimmed.slice(6));
          if (evt.type === 'start') {
            callbacks.onStart?.(evt.user_message, evt.context_summary);
          } else if (evt.type === 'token') {
            callbacks.onToken(evt.token);
          } else if (evt.type === 'done') {
            callbacks.onDone?.(evt.assistant_message);
          } else if (evt.type === 'error') {
            callbacks.onError?.(evt.error);
          }
        } catch {
          // ignore malformed partial chunk
        }
      }
    }
  },
};
