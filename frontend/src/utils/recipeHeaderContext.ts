import { createContext, useContext } from 'react';

export interface RecipeHeaderActions {
  onStartCooking: () => void;
}

export const RecipeHeaderContext = createContext<
  (actions: RecipeHeaderActions | null) => void
>(() => {});

export function useSetRecipeHeaderActions() {
  return useContext(RecipeHeaderContext);
}
