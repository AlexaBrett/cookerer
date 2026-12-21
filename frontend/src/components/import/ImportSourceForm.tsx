import { ClipboardPaste, FilePenLine, Globe, Mic, Sparkles } from 'lucide-react';
import { isSocialVideoUrl } from '../../utils/importUrlHelpers';
import { Alert, Button, Card, Field, Input, SegmentedTabs, Textarea, type TabItem } from '../ui';

export type ImportMode = 'paste' | 'url' | 'manual';
export type TranscribeMode = 'auto' | 'always' | 'never';

const MODE_TABS: TabItem<ImportMode>[] = [
  { id: 'paste', label: 'Paste Text / IG', icon: <ClipboardPaste className="h-4 w-4" aria-hidden="true" /> },
  { id: 'url', label: 'URL / Reel', icon: <Globe className="h-4 w-4" aria-hidden="true" /> },
  { id: 'manual', label: 'Manual Entry', icon: <FilePenLine className="h-4 w-4" aria-hidden="true" /> },
];

const TRANSCRIBE_TABS: TabItem<TranscribeMode>[] = [
  { id: 'auto', label: 'Auto' },
  { id: 'always', label: 'Always' },
  { id: 'never', label: 'Off' },
];

export function ImportModeTabs({ mode, onSelect }: { mode: ImportMode; onSelect: (m: ImportMode) => void }) {
  return (
    <SegmentedTabs
      items={MODE_TABS}
      value={mode}
      onChange={onSelect}
      size="lg"
      tone="dark"
      surface="white"
      ariaLabel="Import mode"
      className="grid grid-cols-3 gap-2"
    />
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
              <Textarea
                id="paste-recipe-text"
                surface="cream"
                rows={10}
                value={rawText}
                onChange={(e) => onChangeRawText(e.target.value)}
                placeholder="Paste anything here — messy captions, emoji lists, transcripts, blog text..."
                className="p-3.5 leading-relaxed"
                required
              />
            </Field>
            <Field label="Source Link (optional, saved for reference)" htmlFor="paste-source-url">
              <Input
                id="paste-source-url"
                surface="white"
                type="url"
                value={pasteSourceUrl}
                onChange={(e) => onChangePasteSourceUrl(e.target.value)}
                placeholder="https://instagram.com/p/..."
              />
            </Field>
          </>
        ) : (
          <div className="space-y-4">
            <Field
              label="Recipe or Social Video URL"
              htmlFor="scrape-recipe-url"
              hint={<>Supports <strong>Instagram Reels</strong>, <strong>TikTok</strong>, <strong>YouTube Shorts</strong> (caption + automatic Gemini / OpenAI / Groq or custom Whisper audio transcription), and standard food blogs. Share captions with a link also work.</>}
            >
              <Input
                id="scrape-recipe-url"
                type="text"
                inputMode="url"
                value={scrapeUrl}
                onChange={(e) => onChangeScrapeUrl(e.target.value)}
                placeholder="https://www.instagram.com/reel/... or https://www.seriouseats.com/..."
                className="px-3.5 py-3"
                required
              />
            </Field>
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border-warm bg-cream px-3.5 py-2.5">
              <span id="reel-audio-transcription-label" className="inline-flex items-center gap-1.5 text-xs font-semibold text-ink">
                <Mic className="h-3.5 w-3.5 text-terracotta" aria-hidden="true" /> Reel Audio Transcription
              </span>
              <SegmentedTabs
                items={TRANSCRIBE_TABS}
                value={transcribeMode}
                onChange={onChangeTranscribeMode}
                size="sm"
                tone="dark"
                surface="white"
                ariaLabelledBy="reel-audio-transcription-label"
              />
            </div>
          </div>
        )}

        {parseError && <Alert tone="error">{parseError}</Alert>}

        <div className="flex items-center justify-between pt-1">
          <button type="button" onClick={onSwitchManual} className="text-xs font-medium text-ink-muted underline hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-terracotta">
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
