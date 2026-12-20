import { useEffect, useRef, useState } from 'react';
import { Check, Copy, Database, Smartphone } from 'lucide-react';
import type { SettingsOut } from '../../types/recipe';
import { Button, Card } from '../ui';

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

export function ContainerEnvironmentCard({ settings }: { settings: SettingsOut }) {
  return (
    <Card tone="translucent" className="space-y-2 text-xs text-ink-muted">
      <div className="flex items-center gap-2 font-semibold text-ink">
        <Database className="h-4 w-4 text-sage" /> Storage &amp; Container Environment
      </div>
      <div>SQLite database: <code className="font-mono text-ink">{settings.database_path}</code></div>
      <div>Cookies file path: <code className="font-mono text-ink">{settings.ytdlp_cookies_path}</code></div>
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
