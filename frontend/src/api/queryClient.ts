import { QueryClient } from '@tanstack/react-query';

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: false,
      staleTime: 30_000,
      retry: 1,
    },
  },
});

export const queryKeys = {
  health: ['health'] as const,
  settings: ['settings'] as const,
  recipesAll: ['recipes'] as const,
  recipes: (q: string, tag = '') => ['recipes', q, tag] as const,
  recipeRoot: ['recipe'] as const,
  recipeAll: (id: string) => ['recipe', id] as const,
  recipe: (id: string, versionId?: string) => ['recipe', id, versionId ?? 'current'] as const,
  chatRoot: ['chat'] as const,
  chatAll: (id: string) => ['chat', id] as const,
  chat: (id: string, versionId?: string) => ['chat', id, versionId ?? 'current'] as const,
  compareAll: (id: string) => ['compare', id] as const,
  compare: (id: string, fromId: string, toId: string) => ['compare', id, fromId, toId] as const,
};
