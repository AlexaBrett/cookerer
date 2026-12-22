import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Alert, Paper } from '@mantine/core';
import { api } from '../api/client';
import { queryKeys } from '../api/queryClient';
import { RecipeEditor } from '../components/RecipeEditor';
import { RecipePhotoCard, type PhotoAction } from '../components/RecipePhotoCard';
import { ImportModeTabs, ImportSourceForm, type ImportMode, type TranscribeMode } from '../components/import/ImportSourceForm';
import type { RecipeData } from '../types/recipe';
import { parseShareTargetParams } from '../utils/importUrlHelpers';
import { useMiseEnPlacePreference } from '../utils/prepModePreference';
import { errMsg, isAbortError } from '../utils/recipeHelpers';

const EMPTY_RECIPE: RecipeData = {
  title: '', description: '', servings: '', prep_time_minutes: null, cook_time_minutes: null, tags: [],
  ingredients: [{ id: '', item: '', amount: '', unit: '', notes: '', group: '' }],
  prep_tasks: [], steps: [], cookbook_steps: [], mode_sync_stale: '',
};

interface ParsedDraftState {
  data: RecipeData;
  sourceType: 'paste' | 'url' | 'manual';
  sourceUrl: string | null;
  sourceRaw: string;
  extractionMethod: string;
  imageFilename: string | null;
  imageUrl: string | null;
}

function resolveActiveImportImage(
  parsedDraft: ParsedDraftState | null,
  manualImage: { filename: string; url: string } | null
): { filename: string; url: string } | null {
  if (!parsedDraft) return manualImage;
  return parsedDraft.imageFilename && parsedDraft.imageUrl
    ? { filename: parsedDraft.imageFilename, url: parsedDraft.imageUrl }
    : null;
}

export function ImportRecipePage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [miseEnPlaceEnabled] = useMiseEnPlacePreference();
  const [searchParams, setSearchParams] = useSearchParams();
  const [mode, setMode] = useState<ImportMode>('paste');
  const [rawText, setRawText] = useState('');
  const [pasteSourceUrl, setPasteSourceUrl] = useState('');
  const [scrapeUrl, setScrapeUrl] = useState('');
  const [transcribeMode, setTranscribeMode] = useState<TranscribeMode>('auto');
  const [pendingAutoUrl, setPendingAutoUrl] = useState<string | null>(null);
  const [parsing, setParsing] = useState(false);
  const [parseError, setParseError] = useState<string | null>(null);
  const [manualImage, setManualImage] = useState<{ filename: string; url: string } | null>(null);
  const [photoAction, setPhotoAction] = useState<PhotoAction>(null);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [photoResetKey, setPhotoResetKey] = useState(0);
  const [parsedDraft, setParsedDraft] = useState<ParsedDraftState | null>(null);

  const mountedRef = useRef(true);
  const parseAbortRef = useRef<AbortController | null>(null);
  const photoAbortRef = useRef<AbortController | null>(null);
  const photoSessionRef = useRef(0);

  const resetPhotoState = useCallback(() => {
    photoSessionRef.current += 1;
    photoAbortRef.current?.abort();
    photoAbortRef.current = null;
    setPhotoAction(null);
    setPhotoError(null);
    setPhotoResetKey((k) => k + 1);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      parseAbortRef.current?.abort();
      photoAbortRef.current?.abort();
    };
  }, []);

  const runParse = useCallback(
    async (targetMode: 'paste' | 'url', targetText: string, targetUrl: string, targetTranscribeMode: TranscribeMode) => {
      parseAbortRef.current?.abort();
      resetPhotoState();
      const controller = new AbortController();
      parseAbortRef.current = controller;
      setParseError(null);
      setParsing(true);
      try {
        const resp = await api.parseIngest(
          targetMode === 'url' ? { url: targetUrl.trim(), transcribe_mode: targetTranscribeMode } : { text: targetText.trim(), url: targetUrl.trim() },
          controller.signal
        );
        if (controller.signal.aborted) return;
        setParsedDraft({
          data: resp.data, sourceType: resp.source_type, sourceUrl: resp.source_url, sourceRaw: resp.source_raw,
          extractionMethod: resp.extraction_method, imageFilename: resp.image_filename ?? null, imageUrl: resp.image_url ?? null,
        });
      } catch (err) {
        if (!isAbortError(err) && !controller.signal.aborted) setParseError(errMsg(err, 'Failed to parse recipe.'));
      } finally {
        if (mountedRef.current && parseAbortRef.current === controller) {
          setParsing(false);
          setPendingAutoUrl(null);
        }
      }
    },
    [resetPhotoState]
  );

  // Handle incoming iOS Shortcut / Android PWA Web Share Target query params (?url=, ?text=, ?title=)
  useEffect(() => {
    const shared = parseShareTargetParams(searchParams);
    if (shared.kind === 'none') return;
    if (shared.kind === 'url') {
      resetPhotoState();
      setParsedDraft(null);
      setParseError(null);
      setMode('url');
      setScrapeUrl(shared.url);
      setTranscribeMode('auto');
      setPendingAutoUrl(shared.url);
    } else if (shared.kind === 'text') {
      parseAbortRef.current?.abort();
      resetPhotoState();
      setParsedDraft(null);
      setParseError(null);
      setPendingAutoUrl(null);
      setParsing(false);
      setMode('paste');
      setRawText(shared.text);
    }
    setSearchParams({}, { replace: true });
  }, [searchParams, setSearchParams, resetPhotoState]);

  useEffect(() => {
    if (pendingAutoUrl) void runParse('url', '', pendingAutoUrl, 'auto');
  }, [pendingAutoUrl, runParse]);

  const activeImportImage = resolveActiveImportImage(parsedDraft, manualImage);

  const setImportImage = (next: { filename: string; url: string } | null) => {
    if (parsedDraft) {
      setParsedDraft((prev) => (prev ? { ...prev, imageFilename: next?.filename ?? null, imageUrl: next?.url ?? null } : prev));
    } else {
      setManualImage(next);
    }
  };

  const runPhotoTask = async (
    action: 'upload' | 'url',
    fn: (signal: AbortSignal) => Promise<{ image_filename: string; image_url: string }>,
    fallbackMsg: string
  ) => {
    if (photoAction !== null) return;
    photoAbortRef.current?.abort();
    const controller = new AbortController();
    photoAbortRef.current = controller;
    const session = photoSessionRef.current;
    const targetDraft = parsedDraft;
    setPhotoAction(action);
    setPhotoError(null);
    try {
      const res = await fn(controller.signal);
      if (controller.signal.aborted || !mountedRef.current || photoSessionRef.current !== session) return;
      if (targetDraft) {
        setParsedDraft((prev) => (prev === targetDraft ? { ...prev, imageFilename: res.image_filename, imageUrl: res.image_url } : prev));
      } else {
        setManualImage({ filename: res.image_filename, url: res.image_url });
      }
    } catch (err) {
      if (!isAbortError(err) && !controller.signal.aborted && mountedRef.current && photoSessionRef.current === session) {
        setPhotoError(errMsg(err, fallbackMsg));
      }
    } finally {
      if (mountedRef.current && photoAbortRef.current === controller) {
        photoAbortRef.current = null;
        setPhotoAction(null);
      }
    }
  };

  const switchMode = (nextMode: ImportMode) => {
    parseAbortRef.current?.abort();
    resetPhotoState();
    setPendingAutoUrl(null);
    setParsing(false);
    setParseError(null);
    setMode(nextMode);
  };

  const createMutation = useMutation({
    mutationFn: ({ data, label }: { data: RecipeData; label: string }) =>
      api.createRecipe({
        source_type: parsedDraft?.sourceType ?? 'manual',
        source_url: parsedDraft ? parsedDraft.sourceUrl : null,
        source_raw: parsedDraft ? parsedDraft.sourceRaw : '',
        image_filename: activeImportImage?.filename ?? null,
        label: label || 'Original',
        data,
      }),
    onSuccess: (created) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.recipesAll });
      queryClient.setQueryData(queryKeys.recipe(created.id), created);
      if (mountedRef.current) navigate(`/recipes/${created.id}`);
    },
  });

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <h1 className="font-display text-3xl font-semibold text-ink">Add a Recipe</h1>
        <p className="mt-1 text-sm text-ink-muted">
          Paste an Instagram caption, food blog post, or Reel URL — your active AI model extracts clean ingredients, steps, and prep bowl tasks for you to review before saving v1.
        </p>
      </div>

      {!parsedDraft && <ImportModeTabs mode={mode} onSelect={switchMode} />}

      {!parsedDraft && mode !== 'manual' && (
        <ImportSourceForm
          mode={mode}
          rawText={rawText}
          pasteSourceUrl={pasteSourceUrl}
          scrapeUrl={scrapeUrl}
          transcribeMode={transcribeMode}
          parsing={parsing}
          parseError={parseError}
          onChangeRawText={setRawText}
          onChangePasteSourceUrl={setPasteSourceUrl}
          onChangeScrapeUrl={setScrapeUrl}
          onChangeTranscribeMode={setTranscribeMode}
          onSwitchManual={() => switchMode('manual')}
          onSubmit={() => void runParse(mode, rawText, mode === 'url' ? scrapeUrl : pasteSourceUrl, transcribeMode)}
        />
      )}

      {(mode === 'manual' || parsedDraft) && (
        <Paper withBorder p="lg" className="space-y-5 border-border-warm">
          {parsedDraft && (
            <Alert color="sage" p="sm">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span>
                  <strong>Extracted via {parsedDraft.extractionMethod}.</strong> Review or tweak anything below before saving as <span className="font-mono font-semibold">v1</span>.
                </span>
                <button type="button" onClick={() => { resetPhotoState(); setParsedDraft(null); }} className="font-semibold underline hover:text-ink">
                  {parsedDraft.sourceType === 'url' ? 'Re-enter URL' : 'Re-paste'}
                </button>
              </div>
            </Alert>
          )}

          <RecipePhotoCard
            variant="compact"
            imageUrl={activeImportImage?.url ?? null}
            alt={parsedDraft?.data.title || 'Recipe thumbnail preview'}
            resetKey={photoResetKey}
            busyAction={photoAction}
            emptyLabel="Optional dish photo"
            onUploadFile={(file) => {
              if (file.size > 5 * 1024 * 1024) { setPhotoError('Photo must be 5 MB or smaller.'); return; }
              void runPhotoTask('upload', (sig) => api.uploadStandaloneImage(file, sig), 'Could not upload photo.');
            }}
            onFetchFromUrl={(url) => void runPhotoTask('url', (sig) => api.fetchStandaloneImage(url, sig), 'Could not grab photo from URL.')}
            onCancelUrlFetch={resetPhotoState}
            onRemove={() => { setPhotoError(null); setImportImage(null); }}
          />
          {photoError && <Alert color="red" role="alert" p="sm" className="text-xs">{photoError}</Alert>}

          <RecipeEditor
            key={parsedDraft ? `draft-${parsedDraft.extractionMethod}-${parsedDraft.data.title}` : 'manual'}
            initialData={parsedDraft?.data ?? EMPTY_RECIPE}
            submitLabel="Save Recipe as v1"
            submitting={createMutation.isPending}
            defaultEditMode={miseEnPlaceEnabled ? 'mise_en_place' : 'cookbook'}
            defaultSyncOtherMode={mode !== 'manual'}
            onSyncModes={async (draftData, sourceMode, signal) => (await api.syncModes({ data: draftData, source_mode: sourceMode }, signal)).data}
            onSubmit={async (payload) => { await createMutation.mutateAsync(payload); }}
            onCancel={() => { resetPhotoState(); if (parsedDraft) setParsedDraft(null); else navigate('/'); }}
          />
        </Paper>
      )}
    </div>
  );
}
