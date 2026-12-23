import { useRef, useState } from 'react';
import { Badge, Button, Paper, Popover, TextInput } from '@mantine/core';
import { useTimeout } from '@mantine/hooks';
import { Check, Copy, Database, Info, Smartphone } from 'lucide-react';
import { useMountedRef } from '../../hooks/useMountedRef';
import type { SettingsOut } from '../../types/recipe';

function copyFromInputElement(input: HTMLInputElement | null): boolean {
  if (!input) return false;
  input.focus();
  input.select();
  input.setSelectionRange?.(0, input.value.length);
  try {
    return typeof document.execCommand === 'function' && Boolean(document.execCommand('copy'));
  } catch {
    return false;
  }
}

export function MobileShareCard() {
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const mountedRef = useMountedRef();
  const { start: scheduleResetCopied, clear: clearResetCopied } = useTimeout(() => setCopied(false), 2500);
  const inputRef = useRef<HTMLInputElement>(null);
  const shortcutUrlTemplate = `${window.location.origin}/import?text=`;

  const markCopied = () => {
    setCopyFailed(false);
    setCopied(true);
    scheduleResetCopied();
  };

  const markCopyFailed = () => {
    setCopied(false);
    setCopyFailed(true);
    inputRef.current?.focus();
    inputRef.current?.select();
    if (inputRef.current) inputRef.current.setSelectionRange?.(0, inputRef.current.value.length);
  };

  const handleCopy = async () => {
    clearResetCopied();
    if (!navigator.clipboard?.writeText) {
      if (copyFromInputElement(inputRef.current)) markCopied();
      else markCopyFailed();
      return;
    }
    try {
      await navigator.clipboard.writeText(shortcutUrlTemplate);
      if (mountedRef.current) markCopied();
      return;
    } catch {
      if (!mountedRef.current) return;
      if (copyFromInputElement(inputRef.current)) markCopied();
      else markCopyFailed();
    }
  };

  return (
    <Paper withBorder p="lg" className="space-y-4">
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
          <TextInput
            ref={inputRef}
            readOnly
            aria-label="Cookerer iOS Shortcut URL template"
            value={shortcutUrlTemplate}
            onFocus={(e) => e.target.select()}
            size="xs"
            className="min-w-0 flex-1"
            classNames={{ input: 'bg-cream font-mono text-xs' }}
          />
          <Button
            variant="default"
            size="xs"
            onClick={() => void handleCopy()}
            leftSection={copied ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
          >
            {copied ? 'Copied' : 'Copy'}
          </Button>
          <span className="sr-only" role="status" aria-live="polite">
            {copied
              ? 'Shortcut URL template copied to clipboard.'
              : copyFailed
                ? 'Could not access clipboard. Template selected — press Copy manually.'
                : ''}
          </span>
        </div>
        {copyFailed && (
          <p className="text-2xs font-medium text-amber-800">
            Clipboard unavailable — URL selected above; copy it manually.
          </p>
        )}
      </div>
      <div className="space-y-1 border-t border-sand pt-3 text-xs text-ink-muted">
        <p className="font-semibold text-ink">Android (PWA Share Sheet)</p>
        <p>Open Cookerer over HTTPS (e.g. via Tailscale Serve or reverse proxy) in Chrome and tap <strong>Install App / Add to Home Screen</strong>. Cookerer will appear directly in Instagram&apos;s and TikTok&apos;s Share menu.</p>
      </div>
    </Paper>
  );
}

function CookiesStatusBadge({ present, cookiesPath }: { present: boolean; cookiesPath: string }) {
  return (
    <Popover width={320} position="top-end">
      <Popover.Target>
        <Badge
          component="button"
          type="button"
          variant="light"
          color={present ? 'teal' : 'ink'}
          size="sm"
          rightSection={<Info className="h-3 w-3 opacity-75" aria-hidden="true" />}
          className="min-h-6 cursor-pointer focus-ring"
        >
          {present ? 'cookies.txt detected' : 'No cookies.txt'}
        </Badge>
      </Popover.Target>
      <Popover.Dropdown className="space-y-2 border-border-warm text-xs text-ink-muted">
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
      </Popover.Dropdown>
    </Popover>
  );
}

export function ContainerEnvironmentCard({ settings }: { settings: SettingsOut }) {
  return (
    <Paper withBorder p="md" className="space-y-2 bg-white/75 text-xs text-ink-muted">
      <div className="flex items-center gap-2 font-semibold text-ink">
        <Database className="h-4 w-4 text-sage" aria-hidden="true" /> Storage &amp; Container Environment
      </div>
      <div>SQLite database: <code className="font-mono text-ink">{settings.database_path}</code></div>
      <div className="flex flex-col items-start gap-2 sm:flex-row sm:items-center sm:justify-between">
        <span>Cookies file path: <code className="break-all font-mono text-ink">{settings.ytdlp_cookies_path}</code></span>
        <CookiesStatusBadge present={settings.cookies_file_present} cookiesPath={settings.ytdlp_cookies_path} />
      </div>
      <div>
        Env defaults: <code className="font-mono">{settings.env_defaults.llm_provider ?? 'ollama'}</code> ·{' '}
        <code className="font-mono">{settings.env_defaults.ollama_base_url}</code> ·{' '}
        <code className="font-mono">{settings.env_defaults.ollama_model}</code>
        {settings.env_defaults.gemini_model && <> · <code className="font-mono">{settings.env_defaults.gemini_model}</code></>}
        {settings.env_defaults.anthropic_model && <> · <code className="font-mono">{settings.env_defaults.anthropic_model}</code></>}
        {settings.env_defaults.openai_model && <> · <code className="font-mono">{settings.env_defaults.openai_model}</code></>}
      </div>
    </Paper>
  );
}
