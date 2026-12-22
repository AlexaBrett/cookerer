import type { ReactNode } from 'react';
import type { UseFormRegister, UseFormRegisterReturn, UseFormSetValue } from 'react-hook-form';
import { Alert, Badge, Button, NativeSelect, PasswordInput, Popover, TextInput } from '@mantine/core';
import { AlertCircle, CheckCircle2, Info, KeyRound, Trash2, XCircle } from 'lucide-react';
import type { StatusMsg } from '../../hooks/useProviderTest';
import type { ProviderTabId } from '../../utils/audioTranscriptionStatus';

export type ClearKeyTarget = 'gemini_api_key' | 'openai_api_key' | 'anthropic_api_key' | 'whisper_api_key';

export interface SettingsFormValues {
  providerTab: ProviderTabId;
  baseUrl: string;
  model: string;
  geminiApiKeyInput: string;
  geminiModel: string;
  openaiBaseUrl: string;
  openaiApiKeyInput: string;
  openaiModel: string;
  anthropicApiKeyInput: string;
  anthropicModel: string;
  whisperBaseUrl: string;
  whisperApiKeyInput: string;
  whisperModel: string;
}

export interface ProviderPanelBase {
  values: SettingsFormValues;
  register: UseFormRegister<SettingsFormValues>;
  setValue: UseFormSetValue<SettingsFormValues>;
  saving: boolean;
}

export function PresetChips<T extends { label: string; url: string }>({
  heading, presets, currentUrl, disabled = false, onSelect,
}: { heading: string; presets: readonly T[]; currentUrl: string; disabled?: boolean; onSelect: (p: T) => void }) {
  const cur = currentUrl.trim().replace(/\/+$/, '');
  return (
    <div>
      <p className="mb-1.5 text-xs font-semibold uppercase tracking-wider text-ink-muted">{heading}</p>
      <div className="flex flex-wrap gap-1.5">
        {presets.map((p) => {
          const active = cur === p.url;
          return (
            <Button
              key={p.label}
              size="compact-xs"
              variant={active ? 'filled' : 'default'}
              color={active ? 'ink.9' : undefined}
              disabled={disabled}
              aria-pressed={active}
              onClick={() => onSelect(p)}
            >
              {p.label}
            </Button>
          );
        })}
      </div>
    </div>
  );
}

export function StatusBanner({ status }: { status: StatusMsg }) {
  if (!status) return null;
  return (
    <Alert color={status.ok ? 'teal' : 'red'} p="sm" role={status.ok ? 'status' : 'alert'} aria-live={status.ok ? 'polite' : undefined}>
      <div className="flex items-start gap-2 text-xs">
        {status.ok ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" /> : <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />}
        <span>{status.msg}</span>
      </div>
    </Alert>
  );
}

function DisconnectedModelIndicator({ connectionFailed, connectHint }: { connectionFailed: boolean; connectHint: string }) {
  return (
    <Popover width={288} position="top-start">
      <Popover.Target>
        <button
          type="button"
          aria-label={connectionFailed ? 'Provider connection failed — view details' : 'Provider not yet tested — view details'}
          className="inline-flex cursor-pointer items-center rounded-full focus-ring"
        >
          {connectionFailed ? <AlertCircle className="h-4 w-4 text-rose-600" aria-hidden="true" /> : <Info className="h-4 w-4 text-ink-muted" aria-hidden="true" />}
        </button>
      </Popover.Target>
      <Popover.Dropdown className="space-y-1.5 border-border-warm text-xs text-ink-muted">
        <p className="font-semibold text-ink">{connectionFailed ? 'Provider connection failed' : 'Provider not connected yet'}</p>
        <p>Models appear as a dropdown once this provider is connected. {connectHint}</p>
        <p className="border-t border-sand pt-1.5 text-2xs">Until connected, you can still type any model name manually below.</p>
      </Popover.Dropdown>
    </Popover>
  );
}

export function ModelPickerField({
  id, label, selectAriaLabel, value, onSelectOption, registration, options, placeholder, required = false,
  testing = false, status, connectHint,
}: {
  id: string; label: string; selectAriaLabel: string; value: string;
  onSelectOption: (v: string) => void; registration: UseFormRegisterReturn;
  options: { value: string; label: string }[]; placeholder: string; required?: boolean;
  testing?: boolean; status?: StatusMsg; connectHint?: string;
}) {
  const known = options.some((o) => o.value === value);
  const showDisconnected = Boolean(connectHint) && !testing && !status?.ok;
  return (
    <div>
      <div className="mb-1 flex items-center gap-1.5">
        <label htmlFor={id} className="block text-xs font-semibold uppercase tracking-wider text-ink-muted">{label}</label>
        {showDisconnected && connectHint && <DisconnectedModelIndicator connectionFailed={status?.ok === false} connectHint={connectHint} />}
      </div>
      {options.length > 0 && (
        <NativeSelect
          aria-label={selectAriaLabel}
          value={known ? value : '__custom__'}
          onChange={(e) => e.currentTarget.value !== '__custom__' && onSelectOption(e.currentTarget.value)}
          data={known ? options : [...options, { value: '__custom__', label: `Custom: ${value.trim() || '(default)'}` }]}
          className="mb-2"
          classNames={{ input: 'bg-white font-mono' }}
        />
      )}
      <TextInput id={id} placeholder={placeholder} required={required} classNames={{ input: 'font-mono' }} {...registration} />
    </div>
  );
}

export function ApiKeyRow({
  id, label, keySet, optional = false, placeholder, registration, saving, onClear, action, hint,
}: {
  id: string; label: string; keySet: boolean; optional?: boolean; placeholder: string;
  registration: UseFormRegisterReturn; saving: boolean; onClear: () => void; action?: ReactNode; hint: ReactNode;
}) {
  return (
    <div>
      <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
        <label htmlFor={id} className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-ink-muted">
          <KeyRound className="h-3.5 w-3.5 text-terracotta" aria-hidden="true" /> {label}
          {optional && <span className="font-normal normal-case tracking-normal">(optional for local servers)</span>}
        </label>
        <div className="flex items-center gap-2">
          <Badge variant="light" color={keySet ? 'teal' : optional ? 'ink' : 'yellow'} size="sm">{keySet ? 'API key saved' : 'No key saved'}</Badge>
          {keySet && (
            <Button variant="subtle" color="red" size="compact-xs" onClick={onClear} disabled={saving} leftSection={<Trash2 className="h-3 w-3" />}>
              Clear key
            </Button>
          )}
        </div>
      </div>
      <div className="flex flex-col gap-2 sm:flex-row">
        <PasswordInput
          id={id} autoComplete="new-password" required={!optional && !keySet}
          placeholder={keySet ? 'Saved (enter a new key only to replace it)' : placeholder}
          className="min-w-0 flex-1"
          classNames={{ innerInput: 'font-mono' }}
          {...registration}
        />
        {action}
      </div>
      <p className="mt-1.5 text-xs text-ink-muted">{hint}</p>
    </div>
  );
}
