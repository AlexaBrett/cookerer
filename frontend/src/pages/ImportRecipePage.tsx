import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Alert, Paper } from '@mantine/core';
import { api } from '../api/client';
import { queryKeys } from '../api/queryClient';
import { RecipeEditor } from '../components/RecipeEditor';
import { RecipePhotoCard, type PhotoAction } from '../components/RecipePhotoCard';
import { ThoughtSummaryPanel } from '../components/chat/ChatMessageBubble';
import { ImportModeTabs, ImportSourceForm, type ImportMode, type TranscribeMode } from '../components/import/ImportSourceForm';
import { ParityWarningBanner } from '../components/ui';
import { useAbortableTask } from '../hooks/useAbortableTask';
import { useMountedRef } from '../hooks/useMountedRef';
import type { RecipeData, StandaloneImageOut } from '../types/recipe';
import { extractFirstHttpUrl, parseShareTargetParams } from '../utils/importUrlHelpers';
import { useMiseEnPlacePreference } from '../utils/prepModePreference';
import { errMsg, extractParityWarnings } from '../utils/recipeHelpers';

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
  parityWarning: string[] | null;
  thoughtSummary: string;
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

function ParsedDraftReviewBanners({
  parsedDraft, disabled, onReset, onDismissParity,
}: {
  parsedDraft: ParsedDraftState; disabled: boolean; onReset: () => void; onDismissParity: () => void;
}) {
  return (
    <>
      <Alert color="sage" role="status" p="sm">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span>
            <strong>Extracted via {parsedDraft.extractionMethod}.</strong> Review or tweak anything below before saving as <span className="font-mono font-semibold">v1</span>.
          </span>
          <button type="button" disabled={disabled} onClick={onReset} className="rounded-sm font-semibold underline hover:text-ink disabled:opacity-50 focus-ring">
            {parsedDraft.sourceType === 'url' ? 'Re-enter URL' : 'Re-paste'}
          </button>
        </div>
      </Alert>
      {parsedDraft.thoughtSummary && (
        <ThoughtSummaryPanel text={parsedDraft.thoughtSummary} isThinking={false} className="mb-0" />
      )}
      <ParityWarningBanner
        notes={parsedDraft.parityWarning}
        onDismiss={onDismissParity}
        heading="Extracted views with parity warnings — please double-check:"
      />
    </>
  );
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
  const [parseStatus, setParseStatus] = useState<string | null>(null);
  const [parseThought, setParseThought] = useState('');
  const [parseError, setParseError] = useState<string | null>(null);
  const [manualImage, setManualImage] = useState<{ filename: string; url: string } | null>(null);
  const [photoAction, setPhotoAction] = useState<PhotoAction>(null);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [photoResetKey, setPhotoResetKey] = useState(0);
  const [syncingModes, setSyncingModes] = useState(false);
  const [parsedDraft, setParsedDraft] = useState<ParsedDraftState | null>(null);

  const parseTask = useAbortableTask();
  const photoTask = useAbortableTask();
  const mountedRef = useMountedRef();
  const pendingParityWarningRef = useRef<string[] | null>(null);

  const resetPhotoState = useCallback(() => {
    photoTask.abort();
    setPhotoAction(null);
    setPhotoError(null);
    setPhotoResetKey((k) => k + 1);
  }, [photoTask.abort]);

  const runParse = useCallback(
    async (targetMode: 'paste' | 'url', targetText: string, targetUrl: string, targetTranscribeMode: TranscribeMode) => {
      resetPhotoState();
      setParseError(null);
      setParseStatus(null);
      setParseThought('');
      let thoughtBuffer = '';
      const resolvedUrl = extractFirstHttpUrl(targetUrl) ?? targetUrl.trim();
      const res = await parseTask.run(
        (sig) =>
          api.parseIngestStream(
            targetMode === 'url' ? { url: resolvedUrl, transcribe_mode: targetTranscribeMode } : { text: targetText.trim(), url: resolvedUrl },
            {
              onStatus: (status) => { if (!sig.aborted) setParseStatus(status || null); },
              onThought: (thought) => {
                if (sig.aborted) return;
                thoughtBuffer += thought;
                setParseThought((prev) => prev + thought);
              },
            },
            sig
          ),
        {
          onError: (err) => setParseError(errMsg(err, 'Failed to parse recipe.')),
          onFinally: () => {
            setPendingAutoUrl(null);
            setParseStatus(null);
            setParseThought('');
          },
        }
      );
      if (!res.aborted && res.ok) {
        const resp = res.value;
        setParsedDraft({
          data: resp.data, sourceType: resp.source_type, sourceUrl: resp.source_url, sourceRaw: resp.source_raw,
          extractionMethod: resp.extraction_method, imageFilename: resp.image_filename ?? null, imageUrl: resp.image_url ?? null,
          parityWarning: extractParityWarnings(resp),
          thoughtSummary: thoughtBuffer.trim(),
        });
      }
    },
    [parseTask.run, resetPhotoState]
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
      parseTask.abort();
      resetPhotoState();
      setParsedDraft(null);
      setParseError(null);
      setPendingAutoUrl(null);
      setMode('paste');
      setRawText(shared.text);
    }
    setSearchParams({}, { replace: true });
  }, [searchParams, setSearchParams, parseTask.abort, resetPhotoState]);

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
    fn: (signal: AbortSignal) => Promise<StandaloneImageOut>,
    fallbackMsg: string
  ) => {
    if (photoAction !== null || saveOrSyncBusy) return;
    const forParsedDraft = Boolean(parsedDraft);
    setPhotoAction(action);
    setPhotoError(null);
    const res = await photoTask.run(fn, {
      onError: (err) => setPhotoError(errMsg(err, fallbackMsg)),
      onFinally: () => setPhotoAction(null),
    });
    if (res.aborted || !res.ok) return;
    if (forParsedDraft) {
      setParsedDraft((prev) => (prev ? { ...prev, imageFilename: res.value.image_filename, imageUrl: res.value.image_url } : prev));
    } else {
      setManualImage({ filename: res.value.image_filename, url: res.value.image_url });
    }
  };

  const cancelParse = useCallback(() => {
    parseTask.abort();
    setParseStatus(null);
    setParseThought('');
    setPendingAutoUrl(null);
  }, [parseTask.abort]);

  const switchMode = (nextMode: ImportMode) => {
    cancelParse();
    pendingParityWarningRef.current = null;
    resetPhotoState();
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
      if (mountedRef.current) {
        const parityWarning = pendingParityWarningRef.current;
        pendingParityWarningRef.current = null;
        navigate(`/recipes/${created.id}`, parityWarning ? { state: { parityWarning } } : undefined);
      }
    },
    onError: () => {
      pendingParityWarningRef.current = null;
    },
  });

  const saveOrSyncBusy = createMutation.isPending || syncingModes;

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <h1 className="font-display text-3xl font-semibold text-ink">Add a Recipe</h1>
        <p className="mt-1 text-sm text-ink-muted">
          Paste an Instagram caption, food blog post, or Reel URL — your active AI model extracts clean ingredients, steps, and prep bowl tasks for you to review before saving v1.
        </p>
      </div>

      {!parsedDraft && <ImportModeTabs mode={mode} disabled={saveOrSyncBusy} onSelect={switchMode} />}

      {!parsedDraft && mode !== 'manual' && (
        <ImportSourceForm
          mode={mode}
          rawText={rawText}
          pasteSourceUrl={pasteSourceUrl}
          scrapeUrl={scrapeUrl}
          transcribeMode={transcribeMode}
          parsing={parseTask.running}
          parseStatus={parseStatus}
          parseThought={parseThought}
          parseError={parseError}
          onChangeRawText={setRawText}
          onChangePasteSourceUrl={setPasteSourceUrl}
          onChangeScrapeUrl={setScrapeUrl}
          onChangeTranscribeMode={setTranscribeMode}
          onSwitchManual={() => switchMode('manual')}
          onCancel={cancelParse}
          onSubmit={() => void runParse(mode, rawText, mode === 'url' ? scrapeUrl : pasteSourceUrl, transcribeMode)}
        />
      )}

      {(mode === 'manual' || parsedDraft) && (
        <Paper withBorder p="lg" className="space-y-5">
          {parsedDraft && (
            <ParsedDraftReviewBanners
              parsedDraft={parsedDraft}
              disabled={saveOrSyncBusy}
              onReset={() => { pendingParityWarningRef.current = null; resetPhotoState(); setParsedDraft(null); }}
              onDismissParity={() => setParsedDraft((prev) => (prev ? { ...prev, parityWarning: null } : prev))}
            />
          )}

          <RecipePhotoCard
            variant="compact"
            imageUrl={activeImportImage?.url ?? null}
            alt={parsedDraft?.data.title || 'Recipe thumbnail preview'}
            resetKey={photoResetKey}
            busyAction={photoAction}
            disabled={saveOrSyncBusy}
            emptyLabel="Optional dish photo"
            onValidationError={setPhotoError}
            onUploadFile={(file) => void runPhotoTask('upload', (sig) => api.uploadStandaloneImage(file, sig), 'Could not upload photo.')}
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
            disabled={photoAction !== null}
            defaultEditMode={miseEnPlaceEnabled ? 'mise_en_place' : 'cookbook'}
            defaultSyncOtherMode={mode !== 'manual'}
            onSyncModes={async (draftData, sourceMode, signal) => {
              pendingParityWarningRef.current = null;
              setSyncingModes(true);
              try {
                const res = await api.syncModes({ data: draftData, source_mode: sourceMode }, signal);
                if (!signal?.aborted) pendingParityWarningRef.current = extractParityWarnings(res);
                return res.data;
              } finally {
                setSyncingModes(false);
              }
            }}
            onSubmit={async (payload) => { await createMutation.mutateAsync(payload); }}
            onCancel={() => { pendingParityWarningRef.current = null; resetPhotoState(); if (parsedDraft) setParsedDraft(null); else navigate('/'); }}
          />
        </Paper>
      )}
    </div>
  );
}
