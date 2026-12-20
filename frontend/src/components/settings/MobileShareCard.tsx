import { useEffect, useId, useRef, useState } from 'react';
import { Check, Copy, Database, Info, Smartphone } from 'lucide-react';
import type { SettingsOut } from '../../types/recipe';
import { Badge, Button, Card } from '../ui';

export function MobileShareCard() {
  const [copiedShortcut, setCopiedShortcut] = useState(false);
  const mountedRef = useRef(true);
  const copyTimerRef = useRef<number | null>(null);
  const shortcutInputRef = useRef<HTMLInputElement | null>(null);
  const shortcutUrlTemplate = `${window.location.origin}/import?text=`;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const handleCopyShortcutUrl = async () => {
    let copied = false;
    try {
      if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(shortcutUrlTemplate); copied = true; }
    } catch { copied = false; }
    if (!copied && shortcutInputRef.current) {
      try { shortcutInputRef.current.focus(); shortcutInputRef.current.select(); copied = document.execCommand('copy'); } catch { copied = false; }
    }
    if (!mountedRef.current || !copied) return;
    setCopiedShortcut(true);
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => mountedRef.current && setCopiedShortcut(false), 2500);
  };

  return (
    <Card padding="lg" className="space-y-4">
      <div className="flex items-center gap-2 border-b border-border-warm pb-3">
        <Smartphone className="h-5 w-5 text-terracotta" />
        <h2 className="font-display text-lg font-semibold text-ink">Share Reels from Your Phone</h2>
      </div>
      <div className="space-y-2 text-xs text-ink-muted">
        <p className="font-semibold text-ink">iOS (Apple Shortcuts — 30-second setup)</p>
        <ol className="list-decimal space-y-1 pl-4">
          <li>Open the <strong>Shortcuts</strong> app → create a new Shortcut named <strong>Save to Cookerer</strong> and enable <em>Show in Share Sheet</em> for <em>URLs</em> and <em>Text</em>.</li>
          <li>Add <strong>URL Encode</strong> on <em>Shortcut Input</em>, then add <strong>Open URLs</strong> with the template below + the encoded input:</li>
        </ol>
        <div className="flex items-center gap-2 pt-1">
          <input ref={shortcutInputRef} type="text" readOnly aria-label="Cookerer iOS Shortcut URL template" value={shortcutUrlTemplate} onFocus={(e) => e.target.select()} className="min-w-0 flex-1 rounded-xl border border-border-warm bg-cream px-3 py-2 font-mono text-xs text-ink" />
          <Button variant="secondary" size="sm" onClick={() => void handleCopyShortcutUrl()} icon={copiedShortcut ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}>
            {copiedShortcut ? 'Copied' : 'Copy'}
          </Button>
          <span className="sr-only" role="status" aria-live="polite">{copiedShortcut ? 'Shortcut URL template copied to clipboard.' : ''}</span>
        </div>
      </div>
      <div className="space-y-1 border-t border-sand pt-3 text-xs text-ink-muted">
        <p className="font-semibold text-ink">Android (PWA Share Sheet)</p>
        <p>Open Cookerer over HTTPS (e.g. via Tailscale Serve or reverse proxy) in Chrome and tap <strong>Install App / Add to Home Screen</strong>. Cookerer will appear directly in Instagram&apos;s and TikTok&apos;s Share menu.</p>
      </div>
    </Card>
  );
}

function CookiesStatusHoverBadge({ present, cookiesPath }: { present: boolean; cookiesPath: string }) {
  const tooltipId = useId();
  const containerRef = useRef<HTMLSpanElement | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    const onPointerDown = (e: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('pointerdown', onPointerDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('pointerdown', onPointerDown);
    };
  }, [open]);

  return (
    <span
      ref={containerRef}
      className="relative inline-flex items-center"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <button
        type="button"
        aria-describedby={tooltipId}
        aria-expanded={open}
        onFocus={() => setOpen(true)}
        onClick={() => setOpen((v) => !v)}
        className="inline-flex cursor-help items-center rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-terracotta/50"
      >
        <Badge tone={present ? 'emerald' : 'neutral'}>
          {present ? 'cookies.txt detected' : 'No cookies.txt'}
          <Info className="h-3 w-3 opacity-75" aria-hidden="true" />
        </Badge>
      </button>
      <div
        id={tooltipId}
        role="tooltip"
        className={`absolute bottom-full left-0 z-30 w-80 max-w-[calc(100vw-4.5rem)] pb-2 transition-opacity duration-150 sm:right-0 sm:left-auto ${
          open ? 'pointer-events-auto visible opacity-100' : 'pointer-events-none invisible opacity-0'
        }`}
      >
        <div className="space-y-2 rounded-xl border border-border-warm bg-white p-3.5 text-left text-xs text-ink-muted shadow-lg">
          <p className="font-semibold text-ink">What is cookies.txt?</p>
          <p>
            An optional browser cookies file used by <code className="font-mono text-ink">yt-dlp</code> when Instagram,
            TikTok, or YouTube blocks anonymous Reel/Short imports behind a login wall. Public links usually work without it.
          </p>
          <div className="space-y-1 border-t border-sand pt-2">
            <p className="font-semibold text-ink">How to add it</p>
            <ol className="list-decimal space-y-1 pl-4">
              <li>Export Netscape-format cookies from your browser (e.g. via <em>Get cookies.txt LOCALLY</em>) while logged into Instagram or TikTok.</li>
              <li>Save the file to your container&apos;s appdata folder so it mounts at <code className="break-all font-mono text-ink">{cookiesPath}</code>.</li>
              <li>Cookerer detects it automatically — no restart required.</li>
            </ol>
          </div>
        </div>
      </div>
    </span>
  );
}

export function ContainerEnvironmentCard({ settings }: { settings: SettingsOut }) {
  return (
    <Card tone="translucent" className="space-y-2 text-xs text-ink-muted">
      <div className="flex items-center gap-2 font-semibold text-ink">
        <Database className="h-4 w-4 text-sage" aria-hidden="true" /> Storage &amp; Container Environment
      </div>
      <div>SQLite database: <code className="font-mono text-ink">{settings.database_path}</code></div>
      <div className="flex flex-col items-start gap-2 sm:flex-row sm:items-center sm:justify-between">
        <span>Cookies file path: <code className="break-all font-mono text-ink">{settings.ytdlp_cookies_path}</code></span>
        <CookiesStatusHoverBadge present={settings.cookies_file_present} cookiesPath={settings.ytdlp_cookies_path} />
      </div>
      <div>
        Env defaults: <code className="font-mono">{settings.env_defaults.llm_provider ?? 'ollama'}</code> ·{' '}
        <code className="font-mono">{settings.env_defaults.ollama_base_url}</code> ·{' '}
        <code className="font-mono">{settings.env_defaults.ollama_model}</code>
        {settings.env_defaults.gemini_model && <> · <code className="font-mono">{settings.env_defaults.gemini_model}</code></>}
        {settings.env_defaults.anthropic_model && <> · <code className="font-mono">{settings.env_defaults.anthropic_model}</code></>}
        {settings.env_defaults.openai_model && <> · <code className="font-mono">{settings.env_defaults.openai_model}</code></>}
      </div>
    </Card>
  );
}
