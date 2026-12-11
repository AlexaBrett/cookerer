import { useEffect, useRef, useState } from 'react';
import { ImagePlus, Link2, Loader2, RefreshCw, Upload, X } from 'lucide-react';
import { Button } from './ui';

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

export function RecipePhotoCard({
  imageUrl,
  alt,
  variant = 'cover',
  busyAction,
  canFetchFromSource = false,
  onUploadFile,
  onFetchFromSource,
  onFetchFromUrl,
  onCancelUrlFetch,
  onRemove,
  emptyLabel = 'Add a dish photo for your cookbook',
  resetKey,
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

  const busy = busyAction !== null;
  const loadFailed = Boolean(imageUrl && loadFailedForUrl === imageUrl);

  const handleCancelUrl = () => {
    if (busyAction === 'url') onCancelUrlFetch?.();
    setShowUrlForm(false);
    setUrlInput('');
  };

  const handleSubmitUrl = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = urlInput.trim();
    if (!trimmed) return;
    onFetchFromUrl(trimmed);
  };

  const fileInput = (
    <input
      ref={fileInputRef}
      type="file"
      accept="image/jpeg,image/png,image/webp,image/gif"
      className="hidden"
      aria-label="Upload recipe photo"
      onChange={(e) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (file) onUploadFile(file);
      }}
    />
  );

  const urlForm = showUrlForm && (
    <form onSubmit={handleSubmitUrl} className="flex flex-wrap items-center gap-2 pt-1">
      <input
        type="url"
        required
        aria-label="Recipe webpage or direct image URL"
        value={urlInput}
        onChange={(e) => setUrlInput(e.target.value)}
        disabled={busy}
        placeholder="https://... (recipe page, Reel, or direct image URL)"
        className="min-w-0 flex-1 rounded-lg border border-[#E5DDD2] bg-white px-3 py-1.5 text-xs focus:border-[#C8553D] focus:outline-none disabled:opacity-50"
      />
      <Button type="submit" variant="primary" size="xs" loading={busyAction === 'url'} disabled={busy || !urlInput.trim()}>
        Grab
      </Button>
      <Button variant="secondary" size="xs" onClick={handleCancelUrl}>
        Cancel
      </Button>
    </form>
  );

  if (variant === 'cover' && imageUrl && !loadFailed) {
    return (
      <>
        {fileInput}
        <div className="group relative overflow-hidden rounded-2xl border border-[#E5DDD2] bg-[#F2ECE3] shadow-2xs">
          <img
            src={imageUrl}
            alt={alt}
            onError={() => setLoadFailedForUrl(imageUrl)}
            className="h-56 w-full object-cover sm:h-64"
          />
          <div
            className={`absolute right-3 top-3 flex items-center gap-1.5 transition ${
              busy
                ? 'opacity-100'
                : 'opacity-95 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:focus-within:opacity-100'
            }`}
          >
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={busy}
              title="Upload a new photo"
              aria-label="Upload a new recipe photo"
              className="inline-flex items-center gap-1 rounded-lg border border-white/60 bg-[#FAF7F2]/90 px-2.5 py-1 text-xs font-medium text-[#1F1B18] shadow-xs backdrop-blur-xs hover:bg-white disabled:opacity-50"
            >
              {busyAction === 'upload' ? <Loader2 className="h-3 w-3 animate-spin" /> : <Upload className="h-3 w-3" />}
              Change
            </button>
            {canFetchFromSource && onFetchFromSource && (
              <button
                type="button"
                onClick={onFetchFromSource}
                disabled={busy}
                title="Refresh thumbnail from source URL"
                aria-label="Refresh recipe thumbnail"
                className="inline-flex items-center gap-1 rounded-lg border border-white/60 bg-[#FAF7F2]/90 px-2.5 py-1 text-xs font-medium text-[#1F1B18] shadow-xs backdrop-blur-xs hover:bg-white disabled:opacity-50"
              >
                <RefreshCw className={`h-3 w-3 ${busyAction === 'source' ? 'animate-spin' : ''}`} />
                Refresh
              </button>
            )}
            {onRemove && (
              <button
                type="button"
                onClick={onRemove}
                disabled={busy}
                title="Remove thumbnail"
                aria-label="Remove recipe thumbnail"
                className="inline-flex items-center gap-1 rounded-lg border border-white/60 bg-[#FAF7F2]/90 px-2.5 py-1 text-xs font-medium text-[#6B6056] shadow-xs backdrop-blur-xs hover:bg-rose-50 hover:text-rose-700 disabled:opacity-50"
              >
                {busyAction === 'remove' ? <Loader2 className="h-3 w-3 animate-spin" /> : <X className="h-3.5 w-3.5" />}
                Remove
              </button>
            )}
          </div>
        </div>
      </>
    );
  }

  return (
    <>
      {fileInput}
      <div className="space-y-2.5 rounded-2xl border border-dashed border-[#DFD5C7] bg-white/70 px-4 py-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-3">
            {variant === 'compact' && imageUrl && !loadFailed ? (
              <img
                src={imageUrl}
                alt={alt}
                onError={() => setLoadFailedForUrl(imageUrl)}
                className="h-14 w-20 shrink-0 rounded-xl border border-[#E5DDD2] object-cover"
              />
            ) : null}
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#6B6056]">
              <ImagePlus className="h-3.5 w-3.5 shrink-0 text-[#C8553D]" />
              {loadFailed
                ? 'Dish photo unavailable — upload a new one or remove it'
                : imageUrl
                ? 'Dish photo ready for your cookbook'
                : emptyLabel}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              variant="secondary"
              size="xs"
              loading={busyAction === 'upload'}
              disabled={busy}
              icon={<Upload className="h-3 w-3 text-[#C8553D]" />}
              onClick={() => fileInputRef.current?.click()}
            >
              {imageUrl && !loadFailed ? 'Replace' : 'Upload photo'}
            </Button>
            {canFetchFromSource && onFetchFromSource && (
              <Button
                variant="secondary"
                size="xs"
                disabled={busy}
                icon={<RefreshCw className={`h-3 w-3 text-[#3D6B56] ${busyAction === 'source' ? 'animate-spin' : ''}`} />}
                onClick={onFetchFromSource}
              >
                Grab from source
              </Button>
            )}
            <Button
              variant="secondary"
              size="xs"
              aria-expanded={showUrlForm}
              disabled={busy}
              icon={<Link2 className="h-3 w-3" />}
              onClick={() => setShowUrlForm((v) => !v)}
            >
              From URL
            </Button>
            {imageUrl && onRemove && (
              <Button
                variant="danger"
                size="xs"
                loading={busyAction === 'remove'}
                disabled={busy}
                icon={<X className="h-3 w-3" />}
                onClick={onRemove}
              >
                Remove
              </Button>
            )}
          </div>
        </div>
        {urlForm}
      </div>
    </>
  );
}
