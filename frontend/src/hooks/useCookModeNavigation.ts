import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import type { CookStage } from '../components/CookModeView';

interface CookHistoryState {
  cookOrigin?: 'recipe' | 'direct';
  cookDepth?: number;
  pushedFromPrep?: boolean;
}

function parseCookHistoryState(raw: unknown): CookHistoryState {
  if (!raw || typeof raw !== 'object') return {};
  const obj = raw as Record<string, unknown>;
  return {
    cookOrigin: obj.cookOrigin === 'recipe' || obj.cookOrigin === 'direct' ? obj.cookOrigin : undefined,
    cookDepth:
      typeof obj.cookDepth === 'number' && Number.isInteger(obj.cookDepth) && obj.cookDepth >= 0
        ? obj.cookDepth
        : undefined,
    pushedFromPrep: typeof obj.pushedFromPrep === 'boolean' ? obj.pushedFromPrep : undefined,
  };
}

const getRouterHistoryIdx = () =>
  typeof window.history.state?.idx === 'number' ? window.history.state.idx : 0;

/**
 * Manages ?mode=prep|cook URL state and Back-button history stack:
 * Back from Cook -> Prepare (when Mise en Place is On) -> Recipe.
 */
export function useCookModeNavigation(
  miseEnPlaceEnabled: boolean,
  setMiseEnPlaceEnabled: (enabled: boolean) => void,
  onBeforeClose?: () => void
) {
  const navigate = useNavigate();
  const location = useLocation();

  const cookStage: CookStage | null = useMemo(() => {
    const mode = new URLSearchParams(location.search).get('mode');
    return mode === 'prep' || mode === 'cook' ? mode : null;
  }, [location.search]);

  const cookModeOpen = cookStage !== null;
  const cookHistory = useMemo(() => parseCookHistoryState(location.state), [location.state]);

  const buildModeUrl = useCallback(
    (mode: CookStage | null) => {
      const params = new URLSearchParams(location.search);
      if (mode) params.set('mode', mode);
      else params.delete('mode');
      const search = params.toString();
      return `${location.pathname}${search ? `?${search}` : ''}${location.hash}`;
    },
    [location.pathname, location.search, location.hash]
  );

  const pendingNavKeyRef = useRef<string | null>(null);
  useEffect(() => {
    pendingNavKeyRef.current = null;
  }, [location.key]);

  const exitCookHistory = useCallback(() => {
    const depth = cookHistory.cookDepth ?? 0;
    if (cookHistory.cookOrigin === 'recipe' && depth > 0 && getRouterHistoryIdx() >= depth) {
      navigate(-depth);
    } else {
      navigate(buildModeUrl(null), { replace: true });
    }
  }, [cookHistory, navigate, buildModeUrl]);

  const openCookMode = useCallback(() => {
    if (cookModeOpen || pendingNavKeyRef.current === location.key) return;
    pendingNavKeyRef.current = location.key;
    navigate(buildModeUrl(miseEnPlaceEnabled ? 'prep' : 'cook'), {
      state: { cookOrigin: 'recipe', cookDepth: 1, pushedFromPrep: false } satisfies CookHistoryState,
    });
  }, [cookModeOpen, miseEnPlaceEnabled, location.key, navigate, buildModeUrl]);

  const toggleMiseEnPlace = useCallback(
    (enabled: boolean) => {
      setMiseEnPlaceEnabled(enabled);
      if (!enabled && cookStage === 'prep') {
        if (pendingNavKeyRef.current === location.key) return;
        pendingNavKeyRef.current = location.key;
        navigate(buildModeUrl('cook'), {
          replace: true,
          state: {
            cookOrigin: cookHistory.cookOrigin ?? 'direct',
            cookDepth: cookHistory.cookDepth ?? 0,
            pushedFromPrep: false,
          } satisfies CookHistoryState,
        });
      }
    },
    [setMiseEnPlaceEnabled, cookStage, cookHistory, location.key, navigate, buildModeUrl]
  );

  const changeCookStage = useCallback(
    (nextStage: CookStage) => {
      if (nextStage === cookStage || pendingNavKeyRef.current === location.key) return;
      pendingNavKeyRef.current = location.key;
      if (nextStage === 'cook') {
        navigate(buildModeUrl('cook'), {
          state: {
            cookOrigin: cookHistory.cookOrigin ?? 'direct',
            cookDepth: (cookHistory.cookDepth ?? 0) + 1,
            pushedFromPrep: true,
          } satisfies CookHistoryState,
        });
        return;
      }
      if (cookHistory.pushedFromPrep && getRouterHistoryIdx() >= 1) {
        navigate(-1);
      } else {
        navigate(buildModeUrl('prep'), {
          replace: true,
          state: {
            cookOrigin: cookHistory.cookOrigin ?? 'direct',
            cookDepth: cookHistory.cookDepth ?? 0,
          } satisfies CookHistoryState,
        });
      }
    },
    [cookStage, cookHistory, location.key, navigate, buildModeUrl]
  );

  const closeCookMode = useCallback(() => {
    if (pendingNavKeyRef.current === location.key) return;
    pendingNavKeyRef.current = location.key;
    onBeforeClose?.();
    exitCookHistory();
  }, [location.key, onBeforeClose, exitCookHistory]);

  // Reconcile ?mode=prep when Mise en Place is Off (mid-cook toggle + browser Back or direct URL)
  const prevStageRef = useRef<CookStage | null>(cookStage);
  useEffect(() => {
    const prevStage = prevStageRef.current;
    prevStageRef.current = cookStage;
    if (cookStage === 'prep' && !miseEnPlaceEnabled && pendingNavKeyRef.current !== location.key) {
      pendingNavKeyRef.current = location.key;
      if (prevStage === 'cook') {
        exitCookHistory();
      } else {
        navigate(buildModeUrl('cook'), {
          replace: true,
          state: {
            cookOrigin: cookHistory.cookOrigin ?? 'direct',
            cookDepth: cookHistory.cookDepth ?? 0,
            pushedFromPrep: false,
          } satisfies CookHistoryState,
        });
      }
    }
  }, [cookStage, miseEnPlaceEnabled, cookHistory, location.key, navigate, buildModeUrl, exitCookHistory]);

  // Trigger cleanup if Cook Mode closes via browser Back
  const prevOpenRef = useRef(cookModeOpen);
  useEffect(() => {
    if (prevOpenRef.current && !cookModeOpen) onBeforeClose?.();
    prevOpenRef.current = cookModeOpen;
  }, [cookModeOpen, onBeforeClose]);

  return {
    cookStage,
    cookModeOpen,
    openCookMode,
    toggleMiseEnPlace,
    changeCookStage,
    closeCookMode,
  };
}
