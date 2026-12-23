import { useRef, useState } from 'react';
import { ActionIcon, Alert, Button, SegmentedControl, Textarea, TextInput } from '@mantine/core';
import { Calendar, Sparkles, Star, Trash2 } from 'lucide-react';
import type { NoteOut } from '../types/recipe';
import { errMsg } from '../utils/recipeHelpers';
import { EmptyState } from './ui';

interface NotesPanelProps {
  notes: NoteOut[];
  activeVersionId: string;
  activeVersionNumber: number;
  nextVersionNumber: number;
  onAddNote: (payload: { version_id: string; content: string; rating: number | null; cooked_at: string | null }) => Promise<void>;
  onDeleteNote: (noteId: string) => Promise<void>;
  onDraftFromNotes: () => void;
  drafting?: boolean;
}

function getLocalDateString(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function NotesPanel({
  notes, activeVersionId, activeVersionNumber, nextVersionNumber, onAddNote, onDeleteNote, onDraftFromNotes, drafting = false,
}: NotesPanelProps) {
  const [content, setContent] = useState('');
  const [rating, setRating] = useState<number | null>(null);
  const [cookedAt, setCookedAt] = useState(getLocalDateString);
  const [saving, setSaving] = useState(false);
  const [deletingIds, setDeletingIds] = useState<Record<string, boolean>>({});
  const [noteError, setNoteError] = useState<string | null>(null);
  const [filterMode, setFilterMode] = useState<'all' | 'current'>('all');

  const savingRef = useRef(false);
  const deletingIdsRef = useRef<Set<string>>(new Set());

  const visibleNotes = filterMode === 'current' ? notes.filter((n) => n.version_id === activeVersionId) : notes;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingRef.current || !content.trim()) return;
    savingRef.current = true;
    setSaving(true);
    setNoteError(null);
    try {
      await onAddNote({ version_id: activeVersionId, content: content.trim(), rating, cooked_at: cookedAt || null });
      setContent('');
      setRating(null);
    } catch (err) {
      setNoteError(errMsg(err, 'Failed to save note.'));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const handleDelete = async (noteId: string) => {
    if (deletingIdsRef.current.has(noteId)) return;
    deletingIdsRef.current.add(noteId);
    setDeletingIds((prev) => ({ ...prev, [noteId]: true }));
    setNoteError(null);
    try {
      await onDeleteNote(noteId);
    } catch (err) {
      setNoteError(errMsg(err, 'Failed to delete note.'));
    } finally {
      deletingIdsRef.current.delete(noteId);
      setDeletingIds((prev) => { const { [noteId]: _, ...rest } = prev; return rest; });
    }
  };

  return (
    <div className="flex h-full flex-col gap-4">
      {noteError && <Alert color="red" role="alert" p="sm" className="text-xs">{noteError}</Alert>}

      <form onSubmit={handleSubmit} className="space-y-3 rounded-xl border border-border-warm bg-cream p-3.5">
        <div className="flex items-center justify-between text-xs">
          <span className="font-semibold text-ink">
            Log a note against <span className="rounded bg-terracotta-soft px-1.5 py-0.5 font-mono text-terracotta-dark">v{activeVersionNumber}</span>
          </span>
          <span className="text-ink-muted">AI reads all version notes</span>
        </div>
        <Textarea
          rows={3} aria-label="Cook note" value={content} onChange={(e) => setContent(e.currentTarget.value)}
          placeholder="How did it turn out? e.g. 'Too salty — use low-sodium soy next time and simmer 5m longer.'"
        />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-3">
            <div className="flex items-center gap-0.5" role="group" aria-label="Optional rating">
              {[1, 2, 3, 4, 5].map((star) => (
                <button key={star} type="button" aria-label={`Rate ${star} out of 5`} aria-pressed={rating === star} onClick={() => setRating((r) => (r === star ? null : star))} className="inline-flex items-center justify-center rounded p-1 transition hover:scale-110 focus-ring">
                  <Star className={`h-4 w-4 ${rating && star <= rating ? 'fill-amber-500 text-amber-700' : 'text-ink-muted'}`} />
                </button>
              ))}
            </div>
            <TextInput
              type="date"
              size="xs"
              aria-label="Date cooked"
              value={cookedAt}
              onChange={(e) => setCookedAt(e.currentTarget.value)}
              leftSection={<Calendar aria-hidden="true" className="h-3.5 w-3.5 text-ink-muted" />}
              leftSectionWidth={28}
              classNames={{ input: 'text-xs' }}
            />
          </div>
          <Button type="submit" color="ink.9" size="xs" disabled={saving || !content.trim()} aria-busy={saving || undefined}>{saving ? 'Saving...' : 'Save Note'}</Button>
        </div>
      </form>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <SegmentedControl
          size="xs"
          value={filterMode}
          onChange={(v) => setFilterMode(v as 'all' | 'current')}
          aria-label="Filter cook notes"
          data={[{ value: 'all', label: `All versions (${notes.length})` }, { value: 'current', label: `Only v${activeVersionNumber}` }]}
        />
        {notes.length > 0 && (
          <Button variant="light" color="terracotta" size="compact-xs" onClick={onDraftFromNotes} disabled={drafting} aria-busy={drafting || undefined} leftSection={<Sparkles className="h-3.5 w-3.5" />}>
            {drafting ? 'Drafting...' : `Draft v${nextVersionNumber} from notes`}
          </Button>
        )}
      </div>

      <div className="flex-1 space-y-2.5 overflow-y-auto pr-0.5">
        {visibleNotes.length === 0 ? (
          <EmptyState py="lg" className="text-center">
            No cook notes yet. Add notes after cooking so both you and your AI chef remember what to adjust next time.
          </EmptyState>
        ) : (
          visibleNotes.map((note) => (
            <article key={note.id} className="group rounded-xl border border-border-warm bg-white p-3.5 shadow-xs">
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className={`rounded-md px-1.5 py-0.5 font-mono font-semibold ${note.version_id === activeVersionId ? 'bg-terracotta-soft text-terracotta-dark' : 'bg-sand text-ink-muted'}`}>
                    v{note.version_number ?? '?'}
                  </span>
                  {note.rating != null && (
                    <span className="inline-flex items-center gap-0.5 font-medium text-amber-700">
                      <Star className="h-3 w-3 fill-amber-400 text-amber-500" />{note.rating}/5
                    </span>
                  )}
                  {note.cooked_at && <span className="text-ink-muted">{note.cooked_at}</span>}
                </div>
                <ActionIcon
                  variant="subtle"
                  color="red"
                  disabled={!!deletingIds[note.id]}
                  onClick={() => void handleDelete(note.id)}
                  className="focus-visible:opacity-100 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100"
                  title="Delete note"
                  aria-label="Delete note"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </ActionIcon>
              </div>
              <p className="whitespace-pre-wrap text-sm leading-relaxed text-ink">{note.content}</p>
            </article>
          ))
        )}
      </div>
    </div>
  );
}
