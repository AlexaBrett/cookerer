import { useState } from 'react';
import { Calendar, Sparkles, Star, Trash2 } from 'lucide-react';
import type { NoteOut } from '../types/recipe';

interface NotesPanelProps {
  notes: NoteOut[];
  activeVersionId: string;
  activeVersionNumber: number;
  onAddNote: (payload: {
    version_id: string;
    content: string;
    rating: number | null;
    cooked_at: string | null;
  }) => Promise<void>;
  onDeleteNote: (noteId: string) => Promise<void>;
  onDraftFromNotes: () => void;
  drafting?: boolean;
}

export function NotesPanel({
  notes,
  activeVersionId,
  activeVersionNumber,
  onAddNote,
  onDeleteNote,
  onDraftFromNotes,
  drafting = false,
}: NotesPanelProps) {
  const [content, setContent] = useState('');
  const [rating, setRating] = useState<number | null>(null);
  const [cookedAt, setCookedAt] = useState(() => new Date().toISOString().slice(0, 10));
  const [saving, setSaving] = useState(false);
  const [filterMode, setFilterMode] = useState<'all' | 'current'>('all');

  const visibleNotes =
    filterMode === 'current'
      ? notes.filter((n) => n.version_id === activeVersionId)
      : notes;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!content.trim()) return;
    setSaving(true);
    try {
      await onAddNote({
        version_id: activeVersionId,
        content: content.trim(),
        rating,
        cooked_at: cookedAt || null,
      });
      setContent('');
      setRating(null);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex h-full flex-col gap-4">
      {/* Add Note Composer */}
      <form
        onSubmit={handleSubmit}
        className="space-y-3 rounded-xl border border-[#E5DDD2] bg-[#FAF7F2] p-3.5"
      >
        <div className="flex items-center justify-between text-xs">
          <span className="font-semibold text-[#1F1B18]">
            Log a note against{' '}
            <span className="rounded bg-[#FDF1EE] px-1.5 py-0.5 font-mono text-[#C8553D]">
              v{activeVersionNumber}
            </span>
          </span>
          <span className="text-[#6B6056]">AI reads all version notes</span>
        </div>

        <textarea
          rows={3}
          value={content}
          onChange={(e) => setContent(e.target.value)}
          placeholder="How did it turn out? e.g. 'Too salty — use low-sodium soy next time and simmer 5m longer.'"
          className="w-full rounded-lg border border-[#E5DDD2] bg-white px-3 py-2 text-sm focus:border-[#C8553D] focus:outline-none"
        />

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-3">
            {/* Star Rating */}
            <div className="flex items-center gap-0.5" title="Optional rating">
              {[1, 2, 3, 4, 5].map((star) => (
                <button
                  key={star}
                  type="button"
                  onClick={() => setRating((r) => (r === star ? null : star))}
                  className="p-0.5 text-amber-500 hover:scale-110 transition"
                >
                  <Star
                    className={`h-4 w-4 ${
                      rating && star <= rating ? 'fill-amber-400 text-amber-500' : 'text-[#D6CEC2]'
                    }`}
                  />
                </button>
              ))}
            </div>

            <label className="inline-flex items-center gap-1 text-xs text-[#6B6056]">
              <Calendar className="h-3.5 w-3.5" />
              <input
                type="date"
                value={cookedAt}
                onChange={(e) => setCookedAt(e.target.value)}
                className="rounded border border-[#E5DDD2] bg-white px-1.5 py-0.5 text-xs text-[#1F1B18]"
              />
            </label>
          </div>

          <button
            type="submit"
            disabled={saving || !content.trim()}
            className="rounded-lg bg-[#1F1B18] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#3A332D] disabled:opacity-40"
          >
            {saving ? 'Saving...' : 'Save Note'}
          </button>
        </div>
      </form>

      {/* Filter & Draft Next Version CTA */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex rounded-lg border border-[#E5DDD2] bg-[#FAF7F2] p-0.5 text-xs">
          <button
            type="button"
            onClick={() => setFilterMode('all')}
            className={`rounded-md px-2.5 py-1 font-medium ${
              filterMode === 'all' ? 'bg-white text-[#1F1B18] shadow-xs' : 'text-[#6B6056]'
            }`}
          >
            All versions ({notes.length})
          </button>
          <button
            type="button"
            onClick={() => setFilterMode('current')}
            className={`rounded-md px-2.5 py-1 font-medium ${
              filterMode === 'current' ? 'bg-white text-[#1F1B18] shadow-xs' : 'text-[#6B6056]'
            }`}
          >
            Only v{activeVersionNumber}
          </button>
        </div>

        {notes.length > 0 && (
          <button
            type="button"
            onClick={onDraftFromNotes}
            disabled={drafting}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#C8553D]/30 bg-[#FDF1EE] px-2.5 py-1.5 text-xs font-semibold text-[#C8553D] hover:bg-[#F9E3DD] disabled:opacity-50"
          >
            <Sparkles className="h-3.5 w-3.5" />
            {drafting ? 'Drafting...' : `Draft v${activeVersionNumber + 1} from notes`}
          </button>
        )}
      </div>

      {/* Notes Timeline */}
      <div className="flex-1 space-y-2.5 overflow-y-auto pr-0.5">
        {visibleNotes.length === 0 ? (
          <p className="rounded-xl border border-dashed border-[#E5DDD2] px-4 py-6 text-center text-xs text-[#6B6056]">
            No cook notes yet. Add notes after cooking so both you and your AI chef remember what to
            adjust next time.
          </p>
        ) : (
          visibleNotes.map((note) => (
            <article
              key={note.id}
              className="group rounded-xl border border-[#E5DDD2] bg-white p-3.5 shadow-xs"
            >
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span
                    className={`rounded-md px-1.5 py-0.5 font-mono font-semibold ${
                      note.version_id === activeVersionId
                        ? 'bg-[#FDF1EE] text-[#C8553D]'
                        : 'bg-[#F2ECE3] text-[#6B6056]'
                    }`}
                  >
                    v{note.version_number ?? '?'}
                  </span>
                  {note.rating != null && (
                    <span className="inline-flex items-center gap-0.5 text-amber-600 font-medium">
                      <Star className="h-3 w-3 fill-amber-400 text-amber-500" />
                      {note.rating}/5
                    </span>
                  )}
                  {note.cooked_at && <span className="text-[#6B6056]">{note.cooked_at}</span>}
                </div>
                <button
                  type="button"
                  onClick={() => onDeleteNote(note.id)}
                  className="opacity-0 group-hover:opacity-100 rounded p-1 text-[#6B6056] hover:bg-rose-50 hover:text-rose-700 transition"
                  title="Delete note"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
              <p className="whitespace-pre-wrap text-sm leading-relaxed text-[#1F1B18]">
                {note.content}
              </p>
            </article>
          ))
        )}
      </div>
    </div>
  );
}
