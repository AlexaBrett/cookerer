import { Alert, Button, Paper, SegmentedControl, Textarea, TextInput } from '@mantine/core';
import { ClipboardPaste, FilePenLine, Globe, Loader2, Mic, Sparkles } from 'lucide-react';
import { extractFirstHttpUrl, isSocialVideoUrl } from '../../utils/importUrlHelpers';
import { ThoughtSummaryPanel } from '../chat/ChatMessageBubble';

export type ImportMode = 'paste' | 'url' | 'manual';
export type TranscribeMode = 'auto' | 'always' | 'never';

const MODE_TABS = [
  { value: 'paste', label: <span className="inline-flex items-center gap-1.5"><ClipboardPaste className="h-4 w-4" aria-hidden="true" />Paste Text / IG</span> },
  { value: 'url', label: <span className="inline-flex items-center gap-1.5"><Globe className="h-4 w-4" aria-hidden="true" />URL / Reel</span> },
  { value: 'manual', label: <span className="inline-flex items-center gap-1.5"><FilePenLine className="h-4 w-4" aria-hidden="true" />Manual Entry</span> },
];

const TRANSCRIBE_TABS = [
  { value: 'auto', label: 'Auto' },
  { value: 'always', label: 'Always' },
  { value: 'never', label: 'Off' },
];

export function ImportModeTabs({ mode, disabled = false, onSelect }: { mode: ImportMode; disabled?: boolean; onSelect: (m: ImportMode) => void }) {
  return (
    <SegmentedControl
      fullWidth
      size="md"
      color="ink.9"
      disabled={disabled}
      data={MODE_TABS}
      value={mode}
      onChange={(v) => onSelect(v as ImportMode)}
      aria-label="Import mode"
      classNames={{ root: 'bg-white' }}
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
  parseStatus?: string | null;
  parseThought?: string;
  parseError: string | null;
  onChangeRawText: (v: string) => void;
  onChangePasteSourceUrl: (v: string) => void;
  onChangeScrapeUrl: (v: string) => void;
  onChangeTranscribeMode: (v: TranscribeMode) => void;
  onSwitchManual: () => void;
  onCancel?: () => void;
  onSubmit: () => void;
}

function ImportProgressBanner({
  parsing, parseStatus, parseThought,
}: {
  parsing: boolean; parseStatus?: string | null; parseThought?: string;
}) {
  if (!parsing) return null;
  if (parseThought?.trim()) {
    return (
      <ThoughtSummaryPanel
        text={parseThought}
        isThinking={true}
        label={parseStatus || 'Thinking...'}
        className="mb-0"
      />
    );
  }
  if (!parseStatus) return null;
  return (
    <div className="flex items-center gap-2 rounded-xl border border-border-warm/80 bg-cream/70 px-3 py-2 text-xs text-ink-muted">
      <Sparkles className="h-3.5 w-3.5 shrink-0 animate-pulse text-terracotta" aria-hidden="true" />
      <span>{parseStatus}</span>
    </div>
  );
}

export function ImportSourceForm({
  mode, rawText, pasteSourceUrl, scrapeUrl, transcribeMode, parsing, parseStatus, parseThought, parseError,
  onChangeRawText, onChangePasteSourceUrl, onChangeScrapeUrl, onChangeTranscribeMode, onSwitchManual, onCancel, onSubmit,
}: ImportSourceFormProps) {
  const resolvedUrl = extractFirstHttpUrl(scrapeUrl) ?? scrapeUrl.trim();
  const canSubmit = mode === 'paste' ? Boolean(rawText.trim()) : Boolean(scrapeUrl.trim());
  const submitLabel = !parsing
    ? 'Extract Recipe'
    : mode === 'url' && isSocialVideoUrl(resolvedUrl)
      ? 'Fetching Reel & extracting recipe...'
      : 'Extracting recipe...';

  return (
    <Paper withBorder p="lg">
      <form onSubmit={(e) => { e.preventDefault(); if (parsing || !canSubmit) return; onSubmit(); }} className="space-y-4">
        <fieldset disabled={parsing} className="min-w-0 space-y-4">
          {mode === 'paste' ? (
            <>
              <Textarea
                id="paste-recipe-text"
                label="Paste Recipe Text (Instagram caption, website, notes...)"
                rows={10}
                value={rawText}
                onChange={(e) => onChangeRawText(e.currentTarget.value)}
                placeholder="Paste anything here — messy captions, emoji lists, transcripts, blog text..."
                required
              />
              <TextInput
                id="paste-source-url"
                label="Source Link (optional, saved for reference)"
                type="url"
                value={pasteSourceUrl}
                onChange={(e) => onChangePasteSourceUrl(e.currentTarget.value)}
                placeholder="https://instagram.com/p/..."
              />
            </>
          ) : (
            <div className="space-y-4">
              <TextInput
                id="scrape-recipe-url"
                label="Recipe or Social Video URL"
                description={<>Supports <strong>Instagram Reels</strong>, <strong>TikTok</strong>, <strong>YouTube Shorts</strong> (caption + automatic Gemini / OpenAI / Groq or custom Whisper audio transcription), and standard food blogs. Share captions with a link also work.</>}
                size="md"
                type="text"
                inputMode="url"
                value={scrapeUrl}
                onChange={(e) => onChangeScrapeUrl(e.currentTarget.value)}
                placeholder="https://www.instagram.com/reel/... or https://www.seriouseats.com/..."
                required
              />
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border-warm bg-cream px-3.5 py-2.5">
                <span id="reel-audio-transcription-label" className="inline-flex items-center gap-1.5 text-xs font-semibold text-ink">
                  <Mic className="h-3.5 w-3.5 text-terracotta" aria-hidden="true" /> Reel Audio Transcription
                </span>
                <SegmentedControl
                  size="xs"
                  color="ink.9"
                  disabled={parsing}
                  data={TRANSCRIBE_TABS}
                  value={transcribeMode}
                  onChange={(v) => onChangeTranscribeMode(v as TranscribeMode)}
                  aria-labelledby="reel-audio-transcription-label"
                  classNames={{ root: 'bg-white' }}
                />
              </div>
            </div>
          )}
        </fieldset>

        <ImportProgressBanner parsing={parsing} parseStatus={parseStatus} parseThought={parseThought} />

        {parseError && <Alert color="red" role="alert">{parseError}</Alert>}

        <div className="flex items-center justify-between gap-2 pt-1">
          <button type="button" onClick={onSwitchManual} className="inline-flex min-h-6 items-center rounded-sm text-xs font-medium text-ink-muted underline hover:text-ink focus-ring">
            Skip AI &amp; enter manually
          </button>
          <div className="flex items-center gap-2">
            {parsing && onCancel && (
              <Button type="button" variant="outline" color="red" size="md" onClick={onCancel}>
                Cancel
              </Button>
            )}
            <Button
              type="submit"
              size="md"
              disabled={parsing || !canSubmit}
              aria-busy={parsing || undefined}
              leftSection={parsing ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Sparkles className="h-4 w-4" aria-hidden="true" />}
            >
              {submitLabel}
            </Button>
          </div>
        </div>
      </form>
    </Paper>
  );
}
