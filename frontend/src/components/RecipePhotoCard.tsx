import { useEffect, useRef, useState } from 'react';
import { Button, FileButton, TextInput } from '@mantine/core';
import { ImagePlus, Link2, Loader2, RefreshCw, Upload, X } from 'lucide-react';

export type PhotoAction = 'upload' | 'source' | 'url' | 'remove' | null;

interface RecipePhotoCardProps {
  imageUrl: string | null;
  alt: string;
  variant?: 'cover' | 'compact';
  busyAction: PhotoAction;
  disabled?: boolean;
  canFetchFromSource?: boolean;
  onUploadFile: (file: File) => void;
  onValidationError?: (msg: string) => void;
  onFetchFromSource?: () => void;
  onFetchFromUrl: (url: string) => void;
  onCancelUrlFetch?: () => void;
  onRemove?: () => void;
  emptyLabel?: string;
  resetKey?: string | number;
}

const IMAGE_ACCEPT = 'image/jpeg,image/png,image/webp,image/gif';
const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
const OVERLAY_BTN =
  'inline-flex items-center gap-1 rounded-lg border border-white/60 bg-cream/90 px-2.5 py-1 text-xs font-medium shadow-xs backdrop-blur-xs focus-ring disabled:opacity-50';

function CoverPhotoBanner({
  imageUrl, alt, busyAction, disabled, canFetchFromSource, onUploadFile, onFetchFromSource, onRemove, onError,
}: {
  imageUrl: string; alt: string; busyAction: PhotoAction; disabled: boolean; canFetchFromSource: boolean;
  onUploadFile: (file: File | null) => void; onFetchFromSource?: () => void; onRemove?: () => void; onError: () => void;
}) {
  const resetRef = useRef<() => void>(null);
  const busy = disabled || busyAction !== null;
  const hoverVis = busyAction !== null
    ? 'opacity-100'
    : 'opacity-95 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:focus-within:opacity-100';
  return (
    <div className="group relative overflow-hidden rounded-2xl border border-border-warm bg-sand shadow-2xs">
      <img src={imageUrl} alt={alt} onError={onError} className="h-56 w-full object-cover sm:h-64" />
      <div className={`absolute right-3 top-3 flex items-center gap-1.5 transition ${hoverVis}`}>
        <FileButton resetRef={resetRef} accept={IMAGE_ACCEPT} onChange={(f) => { resetRef.current?.(); onUploadFile(f); }}>
          {(props) => (
            <button type="button" {...props} disabled={busy} title="Change recipe photo" aria-label="Change recipe photo" className={`${OVERLAY_BTN} text-ink hover:bg-white`}>
              {busyAction === 'upload' ? <Loader2 className="h-3 w-3 animate-spin" /> : <Upload className="h-3 w-3" />} Change
            </button>
          )}
        </FileButton>
        {canFetchFromSource && onFetchFromSource && (
          <button type="button" onClick={onFetchFromSource} disabled={busy} title="Refresh thumbnail from source URL" aria-label="Refresh recipe thumbnail" className={`${OVERLAY_BTN} text-ink hover:bg-white`}>
            <RefreshCw className={`h-3 w-3 ${busyAction === 'source' ? 'animate-spin' : ''}`} /> Refresh
          </button>
        )}
        {onRemove && (
          <button type="button" onClick={onRemove} disabled={busy} title="Remove thumbnail" aria-label="Remove recipe thumbnail" className={`${OVERLAY_BTN} text-ink-muted hover:bg-rose-50 hover:text-rose-700`}>
            {busyAction === 'remove' ? <Loader2 className="h-3 w-3 animate-spin" /> : <X className="h-3.5 w-3.5" />} Remove
          </button>
        )}
      </div>
    </div>
  );
}

function PhotoUrlForm({
  busyAction, disabled, urlInput, onUrlChange, onSubmit, onCancel,
}: {
  busyAction: PhotoAction; disabled: boolean; urlInput: string; onUrlChange: (v: string) => void; onSubmit: () => void; onCancel: () => void;
}) {
  const busy = disabled || busyAction !== null;
  return (
    <form onSubmit={(e) => { e.preventDefault(); onSubmit(); }} className="flex flex-wrap items-center gap-2 pt-1">
      <TextInput
        type="url" required aria-label="Recipe webpage or direct image URL" value={urlInput} onChange={(e) => onUrlChange(e.currentTarget.value)}
        disabled={busy} placeholder="https://... (recipe page, Reel, or direct image URL)" size="xs"
        className="min-w-0 flex-1" classNames={{ input: 'bg-white text-xs' }}
      />
      <Button type="submit" size="compact-xs" loading={busyAction === 'url'} disabled={busy || !urlInput.trim()}>Grab</Button>
      <Button variant="default" size="compact-xs" onClick={onCancel}>Cancel</Button>
    </form>
  );
}

function PhotoCardActions({
  hasVisibleImage, hasImageUrl, busyAction, disabled, canFetchFromSource, showUrlForm,
  onUploadFile, onFetchFromSource, onToggleUrlForm, onRemove,
}: {
  hasVisibleImage: boolean; hasImageUrl: boolean; busyAction: PhotoAction; disabled: boolean; canFetchFromSource: boolean; showUrlForm: boolean;
  onUploadFile: (file: File | null) => void; onFetchFromSource?: () => void; onToggleUrlForm: () => void; onRemove?: () => void;
}) {
  const resetRef = useRef<() => void>(null);
  const busy = disabled || busyAction !== null;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <FileButton resetRef={resetRef} accept={IMAGE_ACCEPT} onChange={(f) => { resetRef.current?.(); onUploadFile(f); }}>
        {(props) => (
          <Button {...props} variant="default" size="compact-xs" loading={busyAction === 'upload'} disabled={busy} leftSection={<Upload className="h-3 w-3 text-terracotta" />}>
            {hasVisibleImage ? 'Replace' : 'Upload photo'}
          </Button>
        )}
      </FileButton>
      {canFetchFromSource && onFetchFromSource && (
        <Button variant="default" size="compact-xs" disabled={busy} leftSection={<RefreshCw className={`h-3 w-3 text-sage ${busyAction === 'source' ? 'animate-spin' : ''}`} />} onClick={onFetchFromSource}>
          Grab from source
        </Button>
      )}
      <Button variant="default" size="compact-xs" aria-expanded={showUrlForm} disabled={busy} leftSection={<Link2 className="h-3 w-3" />} onClick={onToggleUrlForm}>
        From URL
      </Button>
      {hasImageUrl && onRemove && (
        <Button variant="outline" color="red" size="compact-xs" loading={busyAction === 'remove'} disabled={busy} leftSection={<X className="h-3 w-3" />} onClick={onRemove}>Remove</Button>
      )}
    </div>
  );
}

export function RecipePhotoCard({
  imageUrl, alt, variant = 'cover', busyAction, disabled = false, canFetchFromSource = false,
  onUploadFile, onValidationError, onFetchFromSource, onFetchFromUrl, onCancelUrlFetch, onRemove,
  emptyLabel = 'Add a dish photo for your cookbook', resetKey,
}: RecipePhotoCardProps) {
  const [loadFailedForUrl, setLoadFailedForUrl] = useState<string | null>(null);
  const [showUrlForm, setShowUrlForm] = useState(false);
  const [urlInput, setUrlInput] = useState('');

  useEffect(() => {
    setShowUrlForm(false);
    setUrlInput('');
    setLoadFailedForUrl(null);
  }, [imageUrl, resetKey]);

  const handleFile = (file: File | null) => {
    if (!file || disabled || busyAction !== null) return;
    if (file.size > MAX_PHOTO_BYTES) {
      onValidationError?.('Photo must be 5 MB or smaller.');
      return;
    }
    onUploadFile(file);
  };
  const loadFailed = Boolean(imageUrl && loadFailedForUrl === imageUrl);
  const hasVisibleImage = Boolean(imageUrl && !loadFailed);
  const statusText = loadFailed
    ? 'Dish photo unavailable — upload a new one or remove it'
    : imageUrl ? 'Dish photo ready for your cookbook' : emptyLabel;

  if (variant === 'cover' && hasVisibleImage && imageUrl) {
    return (
      <CoverPhotoBanner
        imageUrl={imageUrl} alt={alt} busyAction={busyAction} disabled={disabled} canFetchFromSource={canFetchFromSource}
        onUploadFile={handleFile} onFetchFromSource={onFetchFromSource}
        onRemove={onRemove} onError={() => setLoadFailedForUrl(imageUrl)}
      />
    );
  }

  return (
    <div className="space-y-2.5 rounded-2xl border border-dashed border-border-muted bg-white/70 px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-3">
          {variant === 'compact' && hasVisibleImage && imageUrl && (
            <img src={imageUrl} alt={alt} onError={() => setLoadFailedForUrl(imageUrl)} className="h-14 w-20 shrink-0 rounded-xl border border-border-warm object-cover" />
          )}
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-ink-muted">
            <ImagePlus className="h-3.5 w-3.5 shrink-0 text-terracotta" />
            {statusText}
          </span>
        </div>
        <PhotoCardActions
          hasVisibleImage={hasVisibleImage}
          hasImageUrl={Boolean(imageUrl)}
          busyAction={busyAction}
          disabled={disabled}
          canFetchFromSource={canFetchFromSource}
          showUrlForm={showUrlForm}
          onUploadFile={handleFile}
          onFetchFromSource={onFetchFromSource}
          onToggleUrlForm={() => setShowUrlForm((v) => !v)}
          onRemove={onRemove}
        />
      </div>
      {showUrlForm && (
        <PhotoUrlForm
          busyAction={busyAction} disabled={disabled} urlInput={urlInput} onUrlChange={setUrlInput}
          onSubmit={() => { if (disabled || busyAction !== null) return; const t = urlInput.trim(); if (t) onFetchFromUrl(t); }}
          onCancel={() => { if (busyAction === 'url') onCancelUrlFetch?.(); setShowUrlForm(false); setUrlInput(''); }}
        />
      )}
    </div>
  );
}
