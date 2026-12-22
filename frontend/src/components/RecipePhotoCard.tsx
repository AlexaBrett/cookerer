import { useEffect, useRef, useState } from 'react';
import { Button, TextInput } from '@mantine/core';
import { ImagePlus, Link2, Loader2, RefreshCw, Upload, X } from 'lucide-react';

export type PhotoAction = 'upload' | 'source' | 'url' | 'remove' | null;

interface RecipePhotoCardProps {
  imageUrl: string | null;
  alt: string;
  variant?: 'cover' | 'compact';
  busyAction: PhotoAction;
  canFetchFromSource?: boolean;
  onUploadFile: (file: File) => void;
  onFetchFromSource?: () => void;
  onFetchFromUrl: (url: string) => void;
  onCancelUrlFetch?: () => void;
  onRemove?: () => void;
  emptyLabel?: string;
  resetKey?: string | number;
}

const OVERLAY_BTN =
  'inline-flex items-center gap-1 rounded-lg border border-white/60 bg-cream/90 px-2.5 py-1 text-xs font-medium shadow-xs backdrop-blur-xs disabled:opacity-50';

function CoverPhotoBanner({
  imageUrl, alt, busyAction, canFetchFromSource, onPickFile, onFetchFromSource, onRemove, onError,
}: {
  imageUrl: string; alt: string; busyAction: PhotoAction; canFetchFromSource: boolean;
  onPickFile: () => void; onFetchFromSource?: () => void; onRemove?: () => void; onError: () => void;
}) {
  const busy = busyAction !== null;
  const hoverVis = busy
    ? 'opacity-100'
    : 'opacity-95 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:focus-within:opacity-100';
  return (
    <div className="group relative overflow-hidden rounded-2xl border border-border-warm bg-sand shadow-2xs">
      <img src={imageUrl} alt={alt} onError={onError} className="h-56 w-full object-cover sm:h-64" />
      <div className={`absolute right-3 top-3 flex items-center gap-1.5 transition ${hoverVis}`}>
        <button type="button" onClick={onPickFile} disabled={busy} title="Upload a new photo" aria-label="Upload a new recipe photo" className={`${OVERLAY_BTN} text-ink hover:bg-white`}>
          {busyAction === 'upload' ? <Loader2 className="h-3 w-3 animate-spin" /> : <Upload className="h-3 w-3" />} Change
        </button>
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
  busyAction, urlInput, onUrlChange, onSubmit, onCancel,
}: {
  busyAction: PhotoAction; urlInput: string; onUrlChange: (v: string) => void; onSubmit: () => void; onCancel: () => void;
}) {
  const busy = busyAction !== null;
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
  hasVisibleImage, hasImageUrl, busyAction, canFetchFromSource, showUrlForm,
  onPickFile, onFetchFromSource, onToggleUrlForm, onRemove,
}: {
  hasVisibleImage: boolean; hasImageUrl: boolean; busyAction: PhotoAction; canFetchFromSource: boolean; showUrlForm: boolean;
  onPickFile: () => void; onFetchFromSource?: () => void; onToggleUrlForm: () => void; onRemove?: () => void;
}) {
  const busy = busyAction !== null;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <Button variant="default" size="compact-xs" loading={busyAction === 'upload'} disabled={busy} leftSection={<Upload className="h-3 w-3 text-terracotta" />} onClick={onPickFile}>
        {hasVisibleImage ? 'Replace' : 'Upload photo'}
      </Button>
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
  imageUrl, alt, variant = 'cover', busyAction, canFetchFromSource = false,
  onUploadFile, onFetchFromSource, onFetchFromUrl, onCancelUrlFetch, onRemove,
  emptyLabel = 'Add a dish photo for your cookbook', resetKey,
}: RecipePhotoCardProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [loadFailedForUrl, setLoadFailedForUrl] = useState<string | null>(null);
  const [showUrlForm, setShowUrlForm] = useState(false);
  const [urlInput, setUrlInput] = useState('');

  useEffect(() => {
    setShowUrlForm(false);
    setUrlInput('');
    setLoadFailedForUrl(null);
  }, [imageUrl, resetKey]);

  const loadFailed = Boolean(imageUrl && loadFailedForUrl === imageUrl);
  const hasVisibleImage = Boolean(imageUrl && !loadFailed);
  const statusText = loadFailed
    ? 'Dish photo unavailable — upload a new one or remove it'
    : imageUrl ? 'Dish photo ready for your cookbook' : emptyLabel;

  const fileInput = (
    <input
      ref={fileInputRef} type="file" accept="image/jpeg,image/png,image/webp,image/gif" className="hidden" aria-label="Upload recipe photo"
      onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) onUploadFile(f); }}
    />
  );

  if (variant === 'cover' && hasVisibleImage && imageUrl) {
    return (
      <>
        {fileInput}
        <CoverPhotoBanner
          imageUrl={imageUrl} alt={alt} busyAction={busyAction} canFetchFromSource={canFetchFromSource}
          onPickFile={() => fileInputRef.current?.click()} onFetchFromSource={onFetchFromSource}
          onRemove={onRemove} onError={() => setLoadFailedForUrl(imageUrl)}
        />
      </>
    );
  }

  return (
    <>
      {fileInput}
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
            canFetchFromSource={canFetchFromSource}
            showUrlForm={showUrlForm}
            onPickFile={() => fileInputRef.current?.click()}
            onFetchFromSource={onFetchFromSource}
            onToggleUrlForm={() => setShowUrlForm((v) => !v)}
            onRemove={onRemove}
          />
        </div>
        {showUrlForm && (
          <PhotoUrlForm
            busyAction={busyAction} urlInput={urlInput} onUrlChange={setUrlInput}
            onSubmit={() => { const t = urlInput.trim(); if (t) onFetchFromUrl(t); }}
            onCancel={() => { if (busyAction === 'url') onCancelUrlFetch?.(); setShowUrlForm(false); setUrlInput(''); }}
          />
        )}
      </div>
    </>
  );
}
