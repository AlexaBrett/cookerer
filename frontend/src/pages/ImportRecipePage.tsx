import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  ClipboardPaste,
  FilePenLine,
  Globe,
  Image as ImageIcon,
  ImagePlus,
  Link2,
  Loader2,
  Mic,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import { api } from '../api/client';
import { RecipeEditor } from '../components/RecipeEditor';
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
  const candidate = match[0].replace(/[.,)!?;:'"]+$/, '');
  try {
    const parsed = new URL(candidate);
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
    if (host === 'instagram.com' || host === 'www.instagram.com' || host === 'm.instagram.com') {
      if (['/reel/', '/reels/', '/p/', '/tv/', '/share/'].some((p) => path.startsWith(p))) {
        return true;
      }
      return /^\/[a-z0-9._]{1,64}\/(?:reel|reels|p|tv)\//i.test(path);
    }
    if (
      host === 'tiktok.com' ||
      host === 'www.tiktok.com' ||
      host === 'm.tiktok.com' ||
      host === 'vm.tiktok.com' ||
      host === 'vt.tiktok.com'
    ) {
      return true;
    }
    if (
      (host === 'youtube.com' || host === 'www.youtube.com' || host === 'm.youtube.com') &&
      path.startsWith('/shorts/')
    ) {
      return true;
    }
    return false;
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
  const [photoAction, setPhotoAction] = useState<'upload' | 'url' | null>(null);
  const photoBusy = photoAction !== null;
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [showPhotoUrlForm, setShowPhotoUrlForm] = useState(false);
  const [photoUrlValue, setPhotoUrlValue] = useState('');
  const mountedRef = useRef(true);
  const parseAbortRef = useRef<AbortController | null>(null);
  const photoAbortRef = useRef<AbortController | null>(null);
  const photoSessionRef = useRef(0);
  const photoFileInputRef = useRef<HTMLInputElement | null>(null);

  const resetPhotoState = useCallback(() => {
    photoSessionRef.current += 1;
    photoAbortRef.current?.abort();
    photoAbortRef.current = null;
    setPhotoAction(null);
    setPhotoError(null);
    setShowPhotoUrlForm(false);
    setPhotoUrlValue('');
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      parseAbortRef.current?.abort();
      parseAbortRef.current = null;
      photoAbortRef.current?.abort();
      photoAbortRef.current = null;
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
      // Allow plain-text shares arriving in ?text= (or ?url= without a URI scheme)
      const safeFallbackUrlText =
        urlParam && !/^[a-z][a-z0-9+.-]*:/i.test(urlParam) ? urlParam : '';
      const combinedText = [titleParam, textParam, safeFallbackUrlText].filter(Boolean).join('\n\n');
      if (combinedText) {
        parseAbortRef.current?.abort();
        resetPhotoState();
        setPendingAutoUrl(null);
        setParsing(false);
        setMode('paste');
        setRawText(combinedText);
        setParsedDraft(null);
        setParseError(null);
      }
    }
    setSearchParams({}, { replace: true });
  }, [searchParams, setSearchParams, resetPhotoState]);

  useEffect(() => {
    if (!pendingAutoUrl) return;
    runParse('url', '', pendingAutoUrl, 'auto');
  }, [pendingAutoUrl, runParse]);

  const handleParse = async (e: React.FormEvent) => {
    e.preventDefault();
    if (mode === 'manual') return;
    await runParse(
      mode,
      rawText,
      mode === 'url' ? scrapeUrl : pasteSourceUrl,
      transcribeMode
    );
  };

  const activeImportImage = parsedDraft
    ? parsedDraft.imageFilename && parsedDraft.imageUrl
      ? { filename: parsedDraft.imageFilename, url: parsedDraft.imageUrl }
      : null
    : manualImage;

  const setImportImage = (next: { filename: string; url: string } | null) => {
    if (parsedDraft) {
      setParsedDraft((prev) =>
        prev
          ? {
              ...prev,
              imageFilename: next?.filename ?? null,
              imageUrl: next?.url ?? null,
            }
          : prev
      );
    } else {
      setManualImage(next);
    }
  };

  const handleImportPhotoUpload = async (file: File) => {
    if (photoBusy) return;
    if (file.size > 5 * 1024 * 1024) {
      setPhotoError('Photo must be 5 MB or smaller.');
      return;
    }
    photoAbortRef.current?.abort();
    const controller = new AbortController();
    photoAbortRef.current = controller;
    const session = photoSessionRef.current;
    const targetDraft = parsedDraft;

    setPhotoAction('upload');
    setPhotoError(null);
    try {
      const res = await api.uploadStandaloneImage(file, controller.signal);
      if (
        controller.signal.aborted ||
        !mountedRef.current ||
        photoSessionRef.current !== session
      ) {
        return;
      }
      if (targetDraft) {
        setParsedDraft((prev) =>
          prev === targetDraft
            ? { ...prev, imageFilename: res.image_filename, imageUrl: res.image_url }
            : prev
        );
      } else {
        setManualImage({ filename: res.image_filename, url: res.image_url });
      }
      setShowPhotoUrlForm(false);
      setPhotoUrlValue('');
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      if (
        !controller.signal.aborted &&
        mountedRef.current &&
        photoSessionRef.current === session
      ) {
        setPhotoError(err instanceof Error ? err.message : 'Could not upload photo.');
      }
    } finally {
      if (mountedRef.current && photoAbortRef.current === controller) {
        photoAbortRef.current = null;
        setPhotoAction(null);
      }
    }
  };

  const handleImportPhotoFetchUrl = async (targetUrl: string) => {
    const trimmed = targetUrl.trim();
    if (!trimmed || photoBusy) return;
    photoAbortRef.current?.abort();
    const controller = new AbortController();
    photoAbortRef.current = controller;
    const session = photoSessionRef.current;
    const targetDraft = parsedDraft;

    setPhotoAction('url');
    setPhotoError(null);
    try {
      const res = await api.fetchStandaloneImage(trimmed, controller.signal);
      if (
        controller.signal.aborted ||
        !mountedRef.current ||
        photoSessionRef.current !== session
      ) {
        return;
      }
      if (targetDraft) {
        setParsedDraft((prev) =>
          prev === targetDraft
            ? { ...prev, imageFilename: res.image_filename, imageUrl: res.image_url }
            : prev
        );
      } else {
        setManualImage({ filename: res.image_filename, url: res.image_url });
      }
      setShowPhotoUrlForm(false);
      setPhotoUrlValue('');
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      if (
        !controller.signal.aborted &&
        mountedRef.current &&
        photoSessionRef.current === session
      ) {
        setPhotoError(err instanceof Error ? err.message : 'Could not grab photo from URL.');
      }
    } finally {
      if (mountedRef.current && photoAbortRef.current === controller) {
        photoAbortRef.current = null;
        setPhotoAction(null);
      }
    }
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

      {/* Mode Switcher */}
      {!parsedDraft && (
        <div className="grid grid-cols-3 gap-2 rounded-2xl border border-[#E5DDD2] bg-white p-1.5">
          {[
            { id: 'paste', label: 'Paste Text / IG', icon: ClipboardPaste },
            { id: 'url', label: 'URL / Reel', icon: Globe },
            { id: 'manual', label: 'Manual Entry', icon: FilePenLine },
          ].map((tab) => {
            const Icon = tab.icon;
            const active = mode === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  parseAbortRef.current?.abort();
                  resetPhotoState();
                  setPendingAutoUrl(null);
                  setParsing(false);
                  setMode(tab.id as 'paste' | 'url' | 'manual');
                  setParseError(null);
                }}
                className={`flex items-center justify-center gap-2 rounded-xl py-2.5 text-sm font-semibold transition ${
                  active
                    ? 'bg-[#1F1B18] text-white shadow-xs'
                    : 'text-[#6B6056] hover:bg-[#FAF7F2] hover:text-[#1F1B18]'
                }`}
              >
                <Icon className="h-4 w-4" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
      )}

      {/* Paste / URL Input Form */}
      {!parsedDraft && mode !== 'manual' && (
        <form
          onSubmit={handleParse}
          className="space-y-4 rounded-2xl border border-[#E5DDD2] bg-white p-6 shadow-2xs"
        >
          {mode === 'paste' ? (
            <>
              <div>
                <label
                  htmlFor="paste-recipe-text"
                  className="block text-xs font-semibold uppercase tracking-wider text-[#6B6056]"
                >
                  Paste Recipe Text (Instagram caption, website, notes...)
                </label>
                <textarea
                  id="paste-recipe-text"
                  rows={10}
                  value={rawText}
                  onChange={(e) => setRawText(e.target.value)}
                  placeholder="Paste anything here — messy captions, emoji lists, transcripts, blog text..."
                  className="mt-1.5 w-full rounded-xl border border-[#E5DDD2] bg-[#FAF7F2] p-3.5 text-sm leading-relaxed focus:border-[#C8553D] focus:bg-white focus:outline-none"
                  required
                />
              </div>
              <div>
                <label
                  htmlFor="paste-source-url"
                  className="block text-xs font-semibold uppercase tracking-wider text-[#6B6056]"
                >
                  Source Link (optional, saved for reference)
                </label>
                <input
                  id="paste-source-url"
                  type="url"
                  value={pasteSourceUrl}
                  onChange={(e) => setPasteSourceUrl(e.target.value)}
                  placeholder="https://instagram.com/p/..."
                  className="mt-1.5 w-full rounded-xl border border-[#E5DDD2] bg-white px-3.5 py-2 text-sm focus:border-[#C8553D] focus:outline-none"
                />
              </div>
            </>
          ) : (
            <div className="space-y-4">
              <div>
                <label
                  htmlFor="scrape-recipe-url"
                  className="block text-xs font-semibold uppercase tracking-wider text-[#6B6056]"
                >
                  Recipe or Social Video URL
                </label>
                <input
                  id="scrape-recipe-url"
                  type="url"
                  value={scrapeUrl}
                  onChange={(e) => setScrapeUrl(e.target.value)}
                  placeholder="https://www.instagram.com/reel/... or https://www.seriouseats.com/..."
                  className="mt-1.5 w-full rounded-xl border border-[#E5DDD2] bg-[#FAF7F2] px-3.5 py-3 text-sm focus:border-[#C8553D] focus:bg-white focus:outline-none"
                  required
                />
                <p className="mt-2 text-xs text-[#6B6056]">
                  Supports <strong>Instagram Reels</strong>, <strong>TikTok</strong>,{' '}
                  <strong>YouTube Shorts</strong> (caption + Whisper or Gemini audio transcription),
                  and standard food blogs (Schema.org JSON-LD / page text).
                </p>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#E5DDD2] bg-[#FAF7F2] px-3.5 py-2.5">
                <span
                  id="reel-audio-transcription-label"
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#1F1B18]"
                >
                  <Mic className="h-3.5 w-3.5 text-[#C8553D]" />
                  Reel Audio Transcription
                </span>
                <div
                  role="group"
                  aria-labelledby="reel-audio-transcription-label"
                  className="flex items-center gap-1"
                >
                  {(
                    [
                      { id: 'auto', label: 'Auto' },
                      { id: 'always', label: 'Always' },
                      { id: 'never', label: 'Off' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      aria-pressed={transcribeMode === opt.id}
                      onClick={() => setTranscribeMode(opt.id)}
                      className={`rounded-lg px-2.5 py-1 text-xs font-semibold transition ${
                        transcribeMode === opt.id
                          ? 'bg-[#1F1B18] text-white'
                          : 'bg-white text-[#6B6056] hover:text-[#1F1B18]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}

          {parseError && (
            <div
              role="alert"
              className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800"
            >
              {parseError}
            </div>
          )}

          <div className="flex items-center justify-between pt-1">
            <button
              type="button"
              onClick={() => {
                parseAbortRef.current?.abort();
                resetPhotoState();
                setPendingAutoUrl(null);
                setParsing(false);
                setParseError(null);
                setMode('manual');
              }}
              className="text-xs font-medium text-[#6B6056] underline hover:text-[#1F1B18]"
            >
              Skip AI &amp; enter manually
            </button>
            <button
              type="submit"
              disabled={parsing || (mode === 'paste' ? !rawText.trim() : !scrapeUrl.trim())}
              className="inline-flex items-center gap-2 rounded-xl bg-[#C8553D] px-5 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-[#A9422D] disabled:opacity-50"
            >
              {parsing ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  {mode === 'url' && isSocialVideoUrl(scrapeUrl.trim())
                    ? 'Fetching Reel & extracting recipe...'
                    : 'Extracting recipe...'}
                </>
              ) : (
                <>
                  <Sparkles className="h-4 w-4" />
                  Extract Recipe
                </>
              )}
            </button>
          </div>
        </form>
      )}

      {/* Manual Entry OR Parsed Preview Editor */}
      {(mode === 'manual' || parsedDraft) && (
        <div className="space-y-5 rounded-2xl border border-[#E5DDD2] bg-white p-6 shadow-2xs">
          {parsedDraft && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#3D6B56]/30 bg-[#EFF5F2] px-4 py-3 text-xs text-[#2E5443]">
              <span>
                <strong>Extracted via {parsedDraft.extractionMethod}.</strong> Review or tweak
                anything below before saving as <span className="font-mono font-semibold">v1</span>.
              </span>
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
            </div>
          )}

          <input
            ref={photoFileInputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp,image/gif"
            className="hidden"
            aria-label="Upload recipe photo"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) {
                void handleImportPhotoUpload(file);
              }
            }}
          />

          {activeImportImage ? (
            <div className="flex flex-wrap items-center gap-3 rounded-xl border border-[#E5DDD2] bg-[#FAF7F2] p-3">
              <img
                src={activeImportImage.url}
                alt={parsedDraft?.data.title || 'Recipe thumbnail preview'}
                onError={() => setImportImage(null)}
                className="h-16 w-24 shrink-0 rounded-lg border border-[#E5DDD2] object-cover"
              />
              <div className="min-w-0 flex-1">
                <p className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#1F1B18]">
                  <ImageIcon className="h-3.5 w-3.5 text-[#3D6B56]" />
                  Recipe photo ready
                </p>
                <p className="mt-0.5 text-[11px] text-[#6B6056]">
                  Saved locally so it works offline on your cookbook grid.
                </p>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => photoFileInputRef.current?.click()}
                  disabled={photoBusy}
                  className="inline-flex items-center gap-1 rounded-lg border border-[#E5DDD2] bg-white px-2.5 py-1.5 text-xs font-medium text-[#1F1B18] hover:bg-[#F2ECE3] disabled:opacity-50"
                >
                  {photoAction === 'upload' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Upload className="h-3.5 w-3.5" />
                  )}
                  Change
                </button>
                <button
                  type="button"
                  onClick={() => setImportImage(null)}
                  disabled={photoBusy}
                  className="inline-flex items-center gap-1 rounded-lg border border-[#E5DDD2] bg-white px-2.5 py-1.5 text-xs font-medium text-[#6B6056] hover:bg-rose-50 hover:text-rose-700 disabled:opacity-50"
                >
                  <X className="h-3.5 w-3.5" />
                  Remove
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-2.5 rounded-xl border border-dashed border-[#DFD5C7] bg-[#FAF7F2]/60 px-3.5 py-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#6B6056]">
                  <ImagePlus className="h-3.5 w-3.5 text-[#C8553D]" />
                  Optional dish photo
                </span>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => photoFileInputRef.current?.click()}
                    disabled={photoBusy}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#E5DDD2] bg-white px-2.5 py-1 text-xs font-medium text-[#1F1B18] hover:bg-[#F2ECE3] disabled:opacity-50"
                  >
                    {photoAction === 'upload' ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <Upload className="h-3 w-3 text-[#C8553D]" />
                    )}
                    Upload photo
                  </button>
                  <button
                    type="button"
                    aria-expanded={showPhotoUrlForm}
                    onClick={() => setShowPhotoUrlForm((v) => !v)}
                    disabled={photoBusy}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#E5DDD2] bg-white px-2.5 py-1 text-xs font-medium text-[#6B6056] hover:bg-[#F2ECE3] hover:text-[#1F1B18] disabled:opacity-50"
                  >
                    <Link2 className="h-3 w-3" />
                    From URL
                  </button>
                </div>
              </div>

              {showPhotoUrlForm && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void handleImportPhotoFetchUrl(photoUrlValue);
                  }}
                  className="flex flex-wrap items-center gap-2"
                >
                  <input
                    type="url"
                    required
                    aria-label="Recipe page or direct image URL"
                    value={photoUrlValue}
                    onChange={(e) => setPhotoUrlValue(e.target.value)}
                    disabled={photoBusy}
                    placeholder="https://... (recipe page, Reel, or direct image URL)"
                    className="min-w-0 flex-1 rounded-lg border border-[#E5DDD2] bg-white px-3 py-1.5 text-xs focus:border-[#C8553D] focus:outline-none disabled:opacity-50"
                  />
                  <button
                    type="submit"
                    disabled={photoBusy || !photoUrlValue.trim()}
                    className="inline-flex items-center gap-1 rounded-lg bg-[#C8553D] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#A9422D] disabled:opacity-50"
                  >
                    {photoAction === 'url' ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
                    Grab
                  </button>
                  <button
                    type="button"
                    onClick={resetPhotoState}
                    className="rounded-lg border border-[#E5DDD2] bg-white px-2.5 py-1.5 text-xs font-medium text-[#6B6056] hover:bg-[#F2ECE3]"
                  >
                    Cancel
                  </button>
                </form>
              )}
            </div>
          )}

          {photoError && (
            <div
              role="alert"
              className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs text-rose-800"
            >
              {photoError}
            </div>
          )}

          <RecipeEditor
            key={parsedDraft ? `draft-${parsedDraft.extractionMethod}-${parsedDraft.data.title}` : 'manual'}
            initialData={parsedDraft?.data ?? EMPTY_RECIPE}
            submitLabel="Save Recipe as v1"
            submitting={saving}
            defaultEditMode={miseEnPlaceEnabled ? 'mise_en_place' : 'cookbook'}
            defaultSyncOtherMode={mode !== 'manual'}
            onSyncModes={async (draftData, sourceMode, signal) => {
              const res = await api.syncModes(
                { data: draftData, source_mode: sourceMode },
                signal
              );
              return res.data;
            }}
            onSubmit={handleSave}
            onCancel={() => {
              resetPhotoState();
              if (parsedDraft) {
                setParsedDraft(null);
              } else {
                navigate('/');
              }
            }}
          />
        </div>
      )}
    </div>
  );
}
