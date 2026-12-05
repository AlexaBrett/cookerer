import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ClipboardPaste, FilePenLine, Globe, Loader2, Sparkles } from 'lucide-react';
import { api } from '../api/client';
import { RecipeEditor } from '../components/RecipeEditor';
import type { RecipeData } from '../types/recipe';

const EMPTY_RECIPE: RecipeData = {
  title: '',
  description: '',
  servings: '',
  prep_time_minutes: null,
  cook_time_minutes: null,
  tags: [],
  ingredients: [{ id: '', item: '', amount: '', unit: '', notes: '', group: '' }],
  prep_tasks: [],
  steps: [{ id: '', text: '', timer_minutes: null }],
};

export function ImportRecipePage() {
  const navigate = useNavigate();
  const [mode, setMode] = useState<'paste' | 'url' | 'manual'>('paste');
  const [rawText, setRawText] = useState('');
  const [pasteSourceUrl, setPasteSourceUrl] = useState('');
  const [scrapeUrl, setScrapeUrl] = useState('');
  const [parsing, setParsing] = useState(false);
  const [parseError, setParseError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const parseAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      parseAbortRef.current?.abort();
    };
  }, []);

  const [parsedDraft, setParsedDraft] = useState<{
    data: RecipeData;
    sourceType: 'paste' | 'url' | 'manual';
    sourceUrl: string | null;
    sourceRaw: string;
    extractionMethod: string;
  } | null>(null);

  const handleParse = async (e: React.FormEvent) => {
    e.preventDefault();
    parseAbortRef.current?.abort();
    const controller = new AbortController();
    parseAbortRef.current = controller;

    setParseError(null);
    setParsing(true);
    try {
      const resp = await api.parseIngest(
        mode === 'url'
          ? { url: scrapeUrl.trim() }
          : { text: rawText.trim(), url: pasteSourceUrl.trim() },
        controller.signal
      );
      if (controller.signal.aborted) return;
      setParsedDraft({
        data: resp.data,
        sourceType: resp.source_type,
        sourceUrl: resp.source_url,
        sourceRaw: resp.source_raw,
        extractionMethod: resp.extraction_method,
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      if (!controller.signal.aborted) {
        setParseError(err instanceof Error ? err.message : 'Failed to parse recipe.');
      }
    } finally {
      if (parseAbortRef.current === controller) {
        setParsing(false);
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
          Paste an Instagram caption, food blog post, or URL — Ollama extracts clean ingredients,
          steps, and Mise en Place prep tasks for you to review before saving v1.
        </p>
      </div>

      {/* Mode Switcher */}
      {!parsedDraft && (
        <div className="grid grid-cols-3 gap-2 rounded-2xl border border-[#E5DDD2] bg-white p-1.5">
          {[
            { id: 'paste', label: 'Paste Text / IG', icon: ClipboardPaste },
            { id: 'url', label: 'From URL', icon: Globe },
            { id: 'manual', label: 'Manual Entry', icon: FilePenLine },
          ].map((tab) => {
            const Icon = tab.icon;
            const active = mode === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  parseAbortRef.current?.abort();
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
            <div>
              <label
                htmlFor="scrape-recipe-url"
                className="block text-xs font-semibold uppercase tracking-wider text-[#6B6056]"
              >
                Recipe URL
              </label>
              <input
                id="scrape-recipe-url"
                type="url"
                value={scrapeUrl}
                onChange={(e) => setScrapeUrl(e.target.value)}
                placeholder="https://www.seriouseats.com/..."
                className="mt-1.5 w-full rounded-xl border border-[#E5DDD2] bg-[#FAF7F2] px-3.5 py-3 text-sm focus:border-[#C8553D] focus:bg-white focus:outline-none"
                required
              />
              <p className="mt-2 text-xs text-[#6B6056]">
                Reads Schema.org recipe metadata when available, or extracts page text for Ollama.
                For Instagram/TikTok posts, copy the caption into the <strong>Paste Text</strong>{' '}
                tab.
              </p>
            </div>
          )}

          {parseError && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
              {parseError}
            </div>
          )}

          <div className="flex items-center justify-between pt-1">
            <button
              type="button"
              onClick={() => {
                parseAbortRef.current?.abort();
                setParsing(false);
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
                  Extracting with Ollama...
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
                onClick={() => setParsedDraft(null)}
                className="font-semibold underline hover:text-[#1F1B18]"
              >
                Re-paste
              </button>
            </div>
          )}

          <RecipeEditor
            key={parsedDraft ? `draft-${parsedDraft.extractionMethod}-${parsedDraft.data.title}` : 'manual'}
            initialData={parsedDraft?.data ?? EMPTY_RECIPE}
            submitLabel="Save Recipe as v1"
            submitting={saving}
            onSubmit={handleSave}
            onCancel={() => {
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
