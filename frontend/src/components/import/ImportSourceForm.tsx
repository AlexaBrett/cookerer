import { ClipboardPaste, FilePenLine, Globe, Mic, Sparkles } from 'lucide-react';
import { isSocialVideoUrl } from '../../utils/importUrlHelpers';
import { Alert, Button, Card, Field, INPUT_BASE_CLS, INPUT_WHITE_CLS } from '../ui';

export type ImportMode = 'paste' | 'url' | 'manual';
export type TranscribeMode = 'auto' | 'always' | 'never';

const MODE_TABS = [
  { id: 'paste', label: 'Paste Text / IG', icon: ClipboardPaste },
  { id: 'url', label: 'URL / Reel', icon: Globe },
  { id: 'manual', label: 'Manual Entry', icon: FilePenLine },
] as const;

export function ImportModeTabs({ mode, onSelect }: { mode: ImportMode; onSelect: (m: ImportMode) => void }) {
  return (
    <div className="grid grid-cols-3 gap-2 rounded-2xl border border-border-warm bg-white p-1.5">
      {MODE_TABS.map(({ id: tabId, label, icon: Icon }) => (
        <button
          key={tabId}
          type="button"
          aria-pressed={mode === tabId}
          onClick={() => onSelect(tabId)}
          className={`flex items-center justify-center gap-2 rounded-xl py-2.5 text-sm font-semibold transition ${
            mode === tabId ? 'bg-ink text-white shadow-xs' : 'text-ink-muted hover:bg-cream hover:text-ink'
          }`}
        >
          <Icon className="h-4 w-4" />
          <span>{label}</span>
        </button>
      ))}
    </div>
  );
}

interface ImportSourceFormProps {
  mode: 'paste' | 'url';
  rawText: string;
  pasteSourceUrl: string;
  scrapeUrl: string;
  transcribeMode: TranscribeMode;
  parsing: boolean;
  parseError: string | null;
  onChangeRawText: (v: string) => void;
  onChangePasteSourceUrl: (v: string) => void;
  onChangeScrapeUrl: (v: string) => void;
  onChangeTranscribeMode: (v: TranscribeMode) => void;
  onSwitchManual: () => void;
  onSubmit: () => void;
}

export function ImportSourceForm({
  mode, rawText, pasteSourceUrl, scrapeUrl, transcribeMode, parsing, parseError,
  onChangeRawText, onChangePasteSourceUrl, onChangeScrapeUrl, onChangeTranscribeMode, onSwitchManual, onSubmit,
}: ImportSourceFormProps) {
  const canSubmit = mode === 'paste' ? Boolean(rawText.trim()) : Boolean(scrapeUrl.trim());
  const submitLabel = !parsing
    ? 'Extract Recipe'
    : mode === 'url' && isSocialVideoUrl(scrapeUrl.trim())
      ? 'Fetching Reel & extracting recipe...'
      : 'Extracting recipe...';

  return (
    <Card padding="lg">
      <form onSubmit={(e) => { e.preventDefault(); onSubmit(); }} className="space-y-4">
        {mode === 'paste' ? (
          <>
            <Field label="Paste Recipe Text (Instagram caption, website, notes...)" htmlFor="paste-recipe-text">
              <textarea
                id="paste-recipe-text"
                rows={10}
                value={rawText}
                onChange={(e) => onChangeRawText(e.target.value)}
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
                onChange={(e) => onChangePasteSourceUrl(e.target.value)}
                placeholder="https://instagram.com/p/..."
                className={INPUT_WHITE_CLS}
              />
            </Field>
          </>
        ) : (
          <div className="space-y-4">
            <Field
              label="Recipe or Social Video URL"
              htmlFor="scrape-recipe-url"
              hint={<>Supports <strong>Instagram Reels</strong>, <strong>TikTok</strong>, <strong>YouTube Shorts</strong> (caption + automatic Gemini / OpenAI / Groq or custom Whisper audio transcription), and standard food blogs.</>}
            >
              <input
                id="scrape-recipe-url"
                type="url"
                value={scrapeUrl}
                onChange={(e) => onChangeScrapeUrl(e.target.value)}
                placeholder="https://www.instagram.com/reel/... or https://www.seriouseats.com/..."
                className={`${INPUT_BASE_CLS} px-3.5 py-3 text-sm`}
                required
              />
            </Field>
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border-warm bg-cream px-3.5 py-2.5">
              <span id="reel-audio-transcription-label" className="inline-flex items-center gap-1.5 text-xs font-semibold text-ink">
                <Mic className="h-3.5 w-3.5 text-terracotta" /> Reel Audio Transcription
              </span>
              <div role="group" aria-labelledby="reel-audio-transcription-label" className="flex items-center gap-1">
                {(['auto', 'always', 'never'] as const).map((opt) => (
                  <button
                    key={opt}
                    type="button"
                    aria-pressed={transcribeMode === opt}
                    onClick={() => onChangeTranscribeMode(opt)}
                    className={`rounded-lg px-2.5 py-1 text-xs font-semibold capitalize transition ${
                      transcribeMode === opt ? 'bg-ink text-white' : 'bg-white text-ink-muted hover:text-ink'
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
          <button type="button" onClick={onSwitchManual} className="text-xs font-medium text-ink-muted underline hover:text-ink">
            Skip AI &amp; enter manually
          </button>
          <Button type="submit" variant="primary" size="cta" loading={parsing} disabled={parsing || !canSubmit} icon={<Sparkles className="h-4 w-4" />}>
            {submitLabel}
          </Button>
        </div>
      </form>
    </Card>
  );
}
