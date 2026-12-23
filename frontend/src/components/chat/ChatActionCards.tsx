import { useRef, useState } from 'react';
import { Badge, Button } from '@mantine/core';
import { useTimeout } from '@mantine/hooks';
import { ArrowRight, Check, Clock, NotebookPen, Sparkles } from 'lucide-react';
import { formatTimerDurationLabel, type ChatTimerAction } from '../../utils/chatActions';
import { errMsg } from '../../utils/recipeHelpers';

function TimerActionButton({
  action, disabled, onStart,
}: {
  action: ChatTimerAction; disabled: boolean; onStart: (seconds: number, label: string) => void;
}) {
  const [recentlyStarted, setRecentlyStarted] = useState(false);
  const { start: scheduleReset, clear: clearReset } = useTimeout(() => setRecentlyStarted(false), 2500);
  const dur = formatTimerDurationLabel(action.seconds);

  const handleClick = () => {
    onStart(action.seconds, action.label);
    setRecentlyStarted(true);
    clearReset();
    scheduleReset();
  };

  return (
    <Button
      variant={recentlyStarted ? 'light' : 'default'}
      color={recentlyStarted ? 'sage' : undefined}
      size="compact-xs"
      disabled={disabled}
      onClick={handleClick}
      leftSection={recentlyStarted ? <Check className="h-3 w-3 shrink-0 text-sage" aria-hidden="true" /> : <Clock className="h-3 w-3 shrink-0 text-terracotta" aria-hidden="true" />}
    >
      {recentlyStarted ? `Started · ${dur} (${action.label})` : `Start ${dur} timer · ${action.label}`}
    </Button>
  );
}

function SaveNoteActionCard({
  noteText, versionNumber, alreadySaved, hasSavedNoteSet, disabled, onSaveNote,
}: {
  noteText: string; versionNumber?: number; alreadySaved: boolean; hasSavedNoteSet: boolean; disabled: boolean; onSaveNote: (content: string) => Promise<void>;
}) {
  const [saving, setSaving] = useState(false);
  const [justSaved, setJustSaved] = useState(false);
  const [saveErr, setSaveErr] = useState<string | null>(null);
  const savingRef = useRef(false);
  const verLabel = versionNumber ? `v${versionNumber}` : 'this version';
  const isSaved = hasSavedNoteSet ? alreadySaved : justSaved;

  const handleSave = async () => {
    if (savingRef.current || isSaved) return;
    savingRef.current = true;
    setSaving(true);
    setSaveErr(null);
    try {
      await onSaveNote(noteText);
      setJustSaved(true);
    } catch (err) {
      setSaveErr(errMsg(err, 'Could not save note. Try again.'));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  return (
    <div className="mt-2 rounded-xl border border-sage/30 bg-sage-soft/50 p-2.5">
      <p title={noteText} className="line-clamp-3 text-xs leading-snug text-ink-soft">“{noteText}”</p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {isSaved ? (
          <Badge variant="light" color="sage" size="sm" leftSection={<Check className="h-3.5 w-3.5" aria-hidden="true" />}>
            Saved to {verLabel} notes
          </Badge>
        ) : (
          <Button
            variant="filled"
            color="sage"
            size="compact-xs"
            disabled={disabled || saving}
            aria-busy={saving || undefined}
            onClick={() => void handleSave()}
            leftSection={<NotebookPen className="h-3 w-3 shrink-0" aria-hidden="true" />}
          >
            {saving ? 'Saving note...' : `Save cook note to ${verLabel}`}
          </Button>
        )}
        {saveErr && <span className="text-2xs text-rose-700">{saveErr}</span>}
      </div>
    </div>
  );
}

function DraftSuggestionCard({
  title, actionLabel, suggestion, drafting, isStreaming, onDraft,
}: {
  title: string; actionLabel: string; suggestion: string; drafting: boolean; isStreaming: boolean; onDraft: (s: string) => void;
}) {
  return (
    <div className="mt-2.5 rounded-xl border border-terracotta/25 bg-terracotta-soft/75 p-2.5">
      <div className="flex items-start gap-1.5 text-2xs font-semibold text-terracotta-dark">
        <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-terracotta" aria-hidden="true" />
        <span>{title}</span>
      </div>
      <p title={suggestion} className="mt-1 line-clamp-3 text-xs leading-snug text-ink-soft">{suggestion}</p>
      <Button
        size="xs"
        className="mt-2"
        onClick={() => onDraft(suggestion)}
        disabled={drafting || isStreaming}
        aria-busy={drafting || undefined}
        leftSection={<Sparkles className="h-3 w-3" aria-hidden="true" />}
        rightSection={<ArrowRight className="h-3 w-3" aria-hidden="true" />}
      >
        {drafting ? 'Drafting...' : actionLabel}
      </Button>
    </div>
  );
}

export function AssistantMessageActions({
  messageId, activeVersionId, timerActions, noteAction, savedNoteContents, activeSuggestion, activeVersionNumber, draftSuggestionTitle,
  draftSuggestionActionLabel, drafting, isStreaming, onStartTimer, onSaveNote, onDraftFromChat,
}: {
  messageId: string;
  activeVersionId?: string;
  timerActions: ChatTimerAction[];
  noteAction: string | null;
  savedNoteContents?: ReadonlySet<string>;
  activeSuggestion: string | null;
  activeVersionNumber?: number;
  draftSuggestionTitle: string;
  draftSuggestionActionLabel: string;
  drafting: boolean;
  isStreaming: boolean;
  onStartTimer?: (seconds: number, label: string) => void;
  onSaveNote?: (content: string) => Promise<void>;
  onDraftFromChat?: (instruction?: string) => void;
}) {
  return (
    <>
      {timerActions.length > 0 && onStartTimer && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {timerActions.map((act) => (
            <TimerActionButton key={`${act.seconds}-${act.label}`} action={act} disabled={isStreaming} onStart={onStartTimer} />
          ))}
        </div>
      )}
      {noteAction && onSaveNote && (
        <SaveNoteActionCard
          key={`${messageId}-${activeVersionId ?? ''}`}
          noteText={noteAction}
          versionNumber={activeVersionNumber}
          alreadySaved={Boolean(savedNoteContents?.has(noteAction.trim()))}
          hasSavedNoteSet={savedNoteContents !== undefined}
          disabled={isStreaming}
          onSaveNote={onSaveNote}
        />
      )}
      {activeSuggestion && onDraftFromChat && (
        <DraftSuggestionCard
          title={draftSuggestionTitle}
          actionLabel={draftSuggestionActionLabel}
          suggestion={activeSuggestion}
          drafting={drafting}
          isStreaming={isStreaming}
          onDraft={onDraftFromChat}
        />
      )}
    </>
  );
}
