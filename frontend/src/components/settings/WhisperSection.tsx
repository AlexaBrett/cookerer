import { useEffect, useState } from 'react';
import { Alert, Badge, Button, TextInput } from '@mantine/core';
import { ChevronDown, ChevronUp, Mic, RefreshCw } from 'lucide-react';
import type { StatusMsg } from '../../hooks/useProviderTest';
import type { SettingsOut } from '../../types/recipe';
import { describeAudioTranscriptionMode } from '../../utils/audioTranscriptionStatus';
import { parseUrl } from '../../utils/recipeHelpers';
import { ApiKeyRow, ModelPickerField, PresetChips, StatusBanner, type ProviderPanelBase } from './ProviderSharedFields';

const WHISPER_PRESETS = [
  { label: 'Default / Auto', url: '', model: '' },
  { label: 'Groq Whisper', url: 'https://api.groq.com/openai/v1', model: 'whisper-large-v3-turbo' },
  { label: 'OpenAI Whisper', url: 'https://api.openai.com/v1', model: 'whisper-1' },
  { label: 'Local Whisper (Speaches)', url: 'http://192.168.1.50:8001', model: 'Systran/faster-whisper-small' },
] as const;

function toOrigin(raw: string | undefined): string {
  const u = parseUrl(raw);
  return u && (u.protocol === 'http:' || u.protocol === 'https:') ? u.origin.toLowerCase() : '';
}

function WhisperCustomControls({
  values, register, setValue, saving, settings, testing, status, items, onResetTest, onTest, onClearKey, onKeepExpanded,
}: ProviderPanelBase & {
  settings: SettingsOut | null; testing: boolean; status: StatusMsg; items: string[];
  onResetTest: () => void; onTest: () => void; onClearKey: () => void; onKeepExpanded: () => void;
}) {
  const hasCustomUrl = Boolean(values.whisperBaseUrl.trim());
  const savedOrigin = toOrigin(settings?.whisper_base_url);
  const originMatches = Boolean(savedOrigin) && toOrigin(values.whisperBaseUrl) === savedOrigin;
  const whisperApiKeySet = Boolean(settings?.whisper_api_key_set);
  const effectiveKeySet = whisperApiKeySet && originMatches;

  return (
    <div id="whisper-custom-controls" className="space-y-4">
      <PresetChips
        heading="Transcription Presets"
        presets={WHISPER_PRESETS}
        currentUrl={values.whisperBaseUrl}
        disabled={saving}
        onSelect={(preset) => {
          const originChanged = toOrigin(values.whisperBaseUrl) !== toOrigin(preset.url);
          if (!preset.url) onKeepExpanded();
          onResetTest();
          setValue('whisperBaseUrl', preset.url, { shouldDirty: true });
          if (!preset.url || originChanged) setValue('whisperApiKeyInput', '');
          if (preset.model) setValue('whisperModel', preset.model, { shouldDirty: true });
        }}
      />

      <div>
        <label htmlFor="whisper-base-url" className="mb-1 block text-xs font-semibold uppercase tracking-wider text-ink-muted">Custom Transcription Base URL</label>
        <div className="flex flex-col gap-2 sm:flex-row">
          <TextInput
            id="whisper-base-url"
            type="url"
            placeholder="Leave blank for automatic / captions-only"
            className="min-w-0 flex-1"
            classNames={{ input: 'font-mono' }}
            {...register('whisperBaseUrl', {
              onChange: (e) => {
                if (!e.target.value.trim()) {
                  onKeepExpanded();
                  onResetTest();
                  setValue('whisperApiKeyInput', '');
                }
              },
            })}
          />
          <Button variant="default" size="sm" onClick={onTest} disabled={testing || saving || !hasCustomUrl} leftSection={<RefreshCw className={`h-3.5 w-3.5 ${testing ? 'animate-spin' : ''}`} />}>
            Test Endpoint
          </Button>
        </div>
        <p className="mt-1 text-xs text-ink-muted">Leave blank for automatic / captions-only, or point to Groq, OpenAI, or a local <code className="font-mono">speaches</code> / <code className="font-mono">faster-whisper-server</code> container.</p>
      </div>

      {hasCustomUrl && (
        <>
          <ApiKeyRow
            id="whisper-api-key" label="Transcription API Key" keySet={effectiveKeySet} optional saving={saving}
            placeholder="gsk_... or sk-... (leave blank for local Whisper)" registration={register('whisperApiKeyInput')} onClear={onClearKey}
            hint={
              whisperApiKeySet && !originMatches
                ? 'Endpoint host changed — saving without entering a new key will clear the previously saved key.'
                : 'Required for Groq / OpenAI Whisper; leave blank for keyless local Whisper servers.'
            }
          />
          <StatusBanner status={status} />
          <ModelPickerField
            id="whisper-model" label="Transcription Model" selectAriaLabel="Select transcription model"
            value={values.whisperModel} onSelectOption={(v) => setValue('whisperModel', v, { shouldDirty: true })} registration={register('whisperModel')}
            placeholder="whisper-large-v3-turbo or Systran/faster-whisper-small"
            testing={testing} status={status}
            connectHint="Click Test Endpoint above (or Save Settings) to verify the server and load available transcription models."
            options={items.map((m) => ({ value: m, label: m }))}
          />
        </>
      )}
    </div>
  );
}

export function WhisperSection(props: ProviderPanelBase & {
  settings: SettingsOut | null; testing: boolean; status: StatusMsg; items: string[];
  onResetTest: () => void; onTest: () => void; onClearKey: () => void;
}) {
  const [overrideOpen, setOverrideOpen] = useState(false);

  useEffect(() => {
    setOverrideOpen(false);
  }, [props.values.providerTab, props.settings?.whisper_base_url]);

  const summary = describeAudioTranscriptionMode({
    providerTab: props.values.providerTab,
    openaiBaseUrl: props.values.openaiBaseUrl,
    whisperBaseUrl: props.values.whisperBaseUrl,
  });
  const canCollapse = summary.builtInLabel !== null && !props.values.whisperBaseUrl.trim();
  const isExpanded = !canCollapse || overrideOpen;

  return (
    <div className="space-y-3 border-t border-border-warm pt-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Mic className="h-5 w-5 text-sage" aria-hidden="true" />
          <h2 className="font-display text-lg font-semibold text-ink">Audio Transcription</h2>
          {summary.builtInLabel && <Badge variant="light" color="sage" size="sm">{summary.builtInLabel}</Badge>}
        </div>
        {canCollapse && (
          <Button
            variant="subtle"
            color="ink"
            size="compact-xs"
            aria-expanded={overrideOpen}
            aria-controls="whisper-custom-controls"
            onClick={() => setOverrideOpen((v) => !v)}
            leftSection={overrideOpen ? <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" /> : <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />}
          >
            {overrideOpen ? 'Hide' : 'Override'}
          </Button>
        )}
      </div>

      <Alert color={summary.tone === 'sage' ? 'sage' : 'ink'} role="note" p="sm" className="text-xs">{summary.text}</Alert>

      {isExpanded && <WhisperCustomControls {...props} onKeepExpanded={() => setOverrideOpen(true)} />}
    </div>
  );
}
