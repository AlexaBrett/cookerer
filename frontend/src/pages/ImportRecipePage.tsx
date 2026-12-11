import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ClipboardPaste, FilePenLine, Globe, Mic, Sparkles } from 'lucide-react';
import { api } from '../api/client';
import { RecipeEditor } from '../components/RecipeEditor';
import { RecipePhotoCard, type PhotoAction } from '../components/RecipePhotoCard';
import { Alert, Button, Card, Field, INPUT_BASE_CLS, INPUT_CLS } from '../components/ui';
import type { RecipeData } from '../types/recipe';
import { useMiseEnPlacePreference } from '../utils/prepModePreference';

const EMPTY_RECIPE: RecipeData = {
  title: '',
  description: '',
  servings: '',
  prep_time_minutes: null,
  cook_time_minutes: null,
  tags: [],
  ingredients: [{ id: '', item: '', amount: '', unit: '', notes: '', group: '' }],
  prep_tasks: [],
  steps: [],
  cookbook_steps: [],
  mode_sync_stale: '',
};

function extractFirstHttpUrl(raw: string): string | null {
  const match = raw.match(/https?:\/\/[^\s<>"{}|\\^`[\]']+/i);
  if (!match) return null;
  try {
    const parsed = new URL(match[0].replace(/[.,)!?;:'"]+$/, ''));
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

function isSocialVideoUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    const host = parsed.hostname.toLowerCase().replace(/\.+$/, '');
    const path = parsed.pathname.toLowerCase();
    if (['instagram.com', 'www.instagram.com', 'm.instagram.com'].includes(host)) {
      return (
        ['/reel/', '/reels/', '/p/', '/tv/', '/share/'].some((p) => path.startsWith(p)) ||
        /^\/[a-z0-9._]{1,64}\/(?:reel|reels|p|tv)\//i.test(path)
      );
    }
    if (['tiktok.com', 'www.tiktok.com', 'm.tiktok.com', 'vm.tiktok.com', 'vt.tiktok.com'].includes(host)) {
      return true;
    }
    return ['youtube.com', 'www.youtube.com', 'm.youtube.com'].includes(host) && path.startsWith('/shorts/');
  } catch {
    return false;
  }
}

export function ImportRecipePage() {
  const navigate = useNavigate();
  const [miseEnPlaceEnabled] = useMiseEnPlacePreference();
  const [searchParams, setSearchParams] = useSearchParams();
  const [mode, setMode] = useState<'paste' | 'url' | 'manual'>('paste');
  const [rawText, setRawText] = useState('');
  const [pasteSourceUrl, setPasteSourceUrl] = useState('');
  const [scrapeUrl, setScrapeUrl] = useState('');
  const [transcribeMode, setTranscribeMode] = useState<'auto' | 'always' | 'never'>('auto');
  const [pendingAutoUrl, setPendingAutoUrl] = useState<string | null>(null);
  const [parsing, setParsing] = useState(false);
  const [parseError, setParseError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [manualImage, setManualImage] = useState<{ filename: string; url: string } | null>(null);
  const [photoAction, setPhotoAction] = useState<PhotoAction>(null);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [photoResetKey, setPhotoResetKey] = useState(0);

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

  const [parsedDraft, setParsedDraft] = useState<{
    data: RecipeData;
    sourceType: 'paste' | 'url' | 'manual';
    sourceUrl: string | null;
    sourceRaw: string;
    extractionMethod: string;
    imageFilename: string | null;
    imageUrl: string | null;
  } | null>(null);

  const runParse = useCallback(
    async (
      targetMode: 'paste' | 'url',
      targetText: string,
      targetUrl: string,
      targetTranscribeMode: 'auto' | 'always' | 'never'
    ) => {
      parseAbortRef.current?.abort();
      resetPhotoState();
      const controller = new AbortController();
      parseAbortRef.current = controller;

      setParseError(null);
      setParsing(true);
      try {
        const resp = await api.parseIngest(
          targetMode === 'url'
            ? { url: targetUrl.trim(), transcribe_mode: targetTranscribeMode }
            : { text: targetText.trim(), url: targetUrl.trim() },
          controller.signal
        );
        if (controller.signal.aborted) return;
        setParsedDraft({
          data: resp.data,
          sourceType: resp.source_type,
          sourceUrl: resp.source_url,
          sourceRaw: resp.source_raw,
          extractionMethod: resp.extraction_method,
          imageFilename: resp.image_filename ?? null,
          imageUrl: resp.image_url ?? null,
        });
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (!controller.signal.aborted) {
          setParseError(err instanceof Error ? err.message : 'Failed to parse recipe.');
        }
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
    const urlParam = searchParams.get('url')?.trim() || '';
    const textParam = searchParams.get('text')?.trim() || '';
    const titleParam = searchParams.get('title')?.trim() || '';
    if (!urlParam && !textParam && !titleParam) return;

    const sharedUrl =
      extractFirstHttpUrl(urlParam) || extractFirstHttpUrl(textParam) || extractFirstHttpUrl(titleParam);
    if (sharedUrl) {
      resetPhotoState();
      setMode('url');
      setScrapeUrl(sharedUrl);
      setTranscribeMode('auto');
      setParsedDraft(null);
      setParseError(null);
      setPendingAutoUrl(sharedUrl);
    } else {
      const safeFallback = urlParam && !/^[a-z][a-z0-9+.-]*:/i.test(urlParam) ? urlParam : '';
      const combined = [titleParam, textParam, safeFallback].filter(Boolean).join('\n\n');
      if (combined) {
        parseAbortRef.current?.abort();
        resetPhotoState();
        setPendingAutoUrl(null);
        setParsing(false);
        setMode('paste');
        setRawText(combined);
        setParsedDraft(null);
        setParseError(null);
      }
    }
    setSearchParams({}, { replace: true });
  }, [searchParams, setSearchParams, resetPhotoState]);

  useEffect(() => {
    if (pendingAutoUrl) void runParse('url', '', pendingAutoUrl, 'auto');
  }, [pendingAutoUrl, runParse]);

  const activeImportImage = parsedDraft
    ? parsedDraft.imageFilename && parsedDraft.imageUrl
      ? { filename: parsedDraft.imageFilename, url: parsedDraft.imageUrl }
      : null
    : manualImage;

  const setImportImage = (next: { filename: string; url: string } | null) => {
    if (parsedDraft) {
      setParsedDraft((prev) =>
        prev ? { ...prev, imageFilename: next?.filename ?? null, imageUrl: next?.url ?? null } : prev
      );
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
        setParsedDraft((prev) =>
          prev === targetDraft ? { ...prev, imageFilename: res.image_filename, imageUrl: res.image_url } : prev
        );
      } else {
        setManualImage({ filename: res.image_filename, url: res.image_url });
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      if (!controller.signal.aborted && mountedRef.current && photoSessionRef.current === session) {
        setPhotoError(err instanceof Error ? err.message : fallbackMsg);
      }
    } finally {
      if (mountedRef.current && photoAbortRef.current === controller) {
        photoAbortRef.current = null;
        setPhotoAction(null);
      }
    }
  };

  const switchMode = (nextMode: 'paste' | 'url' | 'manual') => {
    parseAbortRef.current?.abort();
    resetPhotoState();
    setPendingAutoUrl(null);
    setParsing(false);
    setParseError(null);
    setMode(nextMode);
  };

  const handleSave = async ({ data, label }: { data: RecipeData; label: string }) => {
    setSaving(true);
    try {
      const created = await api.createRecipe({
        source_type: parsedDraft?.sourceType ?? 'manual',
        source_url: parsedDraft ? parsedDraft.sourceUrl : null,
        source_raw: parsedDraft ? parsedDraft.sourceRaw : '',
        image_filename: activeImportImage?.filename ?? null,
        label: label || 'Original',
        data,
      });
      navigate(`/recipes/${created.id}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <h1 className="font-display text-3xl font-semibold text-[#1F1B18]">Add a Recipe</h1>
        <p className="mt-1 text-sm text-[#6B6056]">
          Paste an Instagram caption, food blog post, or Reel URL — your active AI model extracts
          clean ingredients, steps, and prep bowl tasks for you to review before saving v1.
        </p>
      </div>

      {!parsedDraft && (
        <div className="grid grid-cols-3 gap-2 rounded-2xl border border-[#E5DDD2] bg-white p-1.5">
          {(
            [
              { id: 'paste', label: 'Paste Text / IG', icon: ClipboardPaste },
              { id: 'url', label: 'URL / Reel', icon: Globe },
              { id: 'manual', label: 'Manual Entry', icon: FilePenLine },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            const active = mode === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                aria-pressed={active}
                onClick={() => switchMode(tab.id)}
                className={`flex items-center justify-center gap-2 rounded-xl py-2.5 text-sm font-semibold transition ${
                  active ? 'bg-[#1F1B18] text-white shadow-xs' : 'text-[#6B6056] hover:bg-[#FAF7F2] hover:text-[#1F1B18]'
                }`}
              >
                <Icon className="h-4 w-4" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
      )}

      {!parsedDraft && mode !== 'manual' && (
        <Card padding="lg">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void runParse(mode, rawText, mode === 'url' ? scrapeUrl : pasteSourceUrl, transcribeMode);
            }}
            className="space-y-4"
          >
            {mode === 'paste' ? (
              <>
                <Field label="Paste Recipe Text (Instagram caption, website, notes...)" htmlFor="paste-recipe-text">
                  <textarea
                    id="paste-recipe-text"
                    rows={10}
                    value={rawText}
                    onChange={(e) => setRawText(e.target.value)}
                    placeholder="Paste anything here — messy captions, emoji lists, transcripts, blog text..."
                    className={`${INPUT_BASE_CLS} p-3.5 text-sm leading-relaxed`}
                    required
                  />
                </Field>
                <Field label="Source Link (optional, saved for reference)" htmlFor="paste-source-url">
                  <input
                    id="paste-source-url"
                    type="url"
                    value={pasteSourceUrl}
                    onChange={(e) => setPasteSourceUrl(e.target.value)}
                    placeholder="https://instagram.com/p/..."
                    className={`${INPUT_CLS} bg-white`}
                  />
                </Field>
              </>
            ) : (
              <div className="space-y-4">
                <Field
                  label="Recipe or Social Video URL"
                  htmlFor="scrape-recipe-url"
                  hint={
                    <>
                      Supports <strong>Instagram Reels</strong>, <strong>TikTok</strong>,{' '}
                      <strong>YouTube Shorts</strong> (caption + Whisper or Gemini audio transcription), and standard food blogs.
                    </>
                  }
                >
                  <input
                    id="scrape-recipe-url"
                    type="url"
                    value={scrapeUrl}
                    onChange={(e) => setScrapeUrl(e.target.value)}
                    placeholder="https://www.instagram.com/reel/... or https://www.seriouseats.com/..."
                    className={`${INPUT_BASE_CLS} px-3.5 py-3 text-sm`}
                    required
                  />
                </Field>

                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#E5DDD2] bg-[#FAF7F2] px-3.5 py-2.5">
                  <span id="reel-audio-transcription-label" className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#1F1B18]">
                    <Mic className="h-3.5 w-3.5 text-[#C8553D]" /> Reel Audio Transcription
                  </span>
                  <div role="group" aria-labelledby="reel-audio-transcription-label" className="flex items-center gap-1">
                    {(['auto', 'always', 'never'] as const).map((opt) => (
                      <button
                        key={opt}
                        type="button"
                        aria-pressed={transcribeMode === opt}
                        onClick={() => setTranscribeMode(opt)}
                        className={`rounded-lg px-2.5 py-1 text-xs font-semibold capitalize transition ${
                          transcribeMode === opt ? 'bg-[#1F1B18] text-white' : 'bg-white text-[#6B6056] hover:text-[#1F1B18]'
                        }`}
                      >
                        {opt === 'never' ? 'Off' : opt}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {parseError && <Alert tone="error">{parseError}</Alert>}

            <div className="flex items-center justify-between pt-1">
              <button
                type="button"
                onClick={() => switchMode('manual')}
                className="text-xs font-medium text-[#6B6056] underline hover:text-[#1F1B18]"
              >
                Skip AI &amp; enter manually
              </button>
              <Button
                type="submit"
                variant="primary"
                loading={parsing}
                disabled={parsing || (mode === 'paste' ? !rawText.trim() : !scrapeUrl.trim())}
                icon={<Sparkles className="h-4 w-4" />}
                className="px-5 py-2.5"
              >
                {parsing
                  ? mode === 'url' && isSocialVideoUrl(scrapeUrl.trim())
                    ? 'Fetching Reel & extracting recipe...'
                    : 'Extracting recipe...'
                  : 'Extract Recipe'}
              </Button>
            </div>
          </form>
        </Card>
      )}

      {(mode === 'manual' || parsedDraft) && (
        <Card padding="lg" className="space-y-5">
          {parsedDraft && (
            <Alert
              tone="sage"
              size="sm"
              action={
                <button
                  type="button"
                  onClick={() => {
                    resetPhotoState();
                    setParsedDraft(null);
                  }}
                  className="font-semibold underline hover:text-[#1F1B18]"
                >
                  {parsedDraft.sourceType === 'url' ? 'Re-enter URL' : 'Re-paste'}
                </button>
              }
            >
              <strong>Extracted via {parsedDraft.extractionMethod}.</strong> Review or tweak anything below before saving as{' '}
              <span className="font-mono font-semibold">v1</span>.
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
              if (file.size > 5 * 1024 * 1024) {
                setPhotoError('Photo must be 5 MB or smaller.');
                return;
              }
              void runPhotoTask('upload', (sig) => api.uploadStandaloneImage(file, sig), 'Could not upload photo.');
            }}
            onFetchFromUrl={(url) =>
              void runPhotoTask('url', (sig) => api.fetchStandaloneImage(url, sig), 'Could not grab photo from URL.')
            }
            onCancelUrlFetch={resetPhotoState}
            onRemove={() => {
              setPhotoError(null);
              setImportImage(null);
            }}
          />

          {photoError && <Alert tone="error" size="sm">{photoError}</Alert>}

          <RecipeEditor
            key={parsedDraft ? `draft-${parsedDraft.extractionMethod}-${parsedDraft.data.title}` : 'manual'}
            initialData={parsedDraft?.data ?? EMPTY_RECIPE}
            submitLabel="Save Recipe as v1"
            submitting={saving}
            defaultEditMode={miseEnPlaceEnabled ? 'mise_en_place' : 'cookbook'}
            defaultSyncOtherMode={mode !== 'manual'}
            onSyncModes={async (draftData, sourceMode, signal) => {
              const res = await api.syncModes({ data: draftData, source_mode: sourceMode }, signal);
              return res.data;
            }}
            onSubmit={handleSave}
            onCancel={() => {
              resetPhotoState();
              if (parsedDraft) setParsedDraft(null);
              else navigate('/');
            }}
          />
        </Card>
      )}
    </div>
  );
}
