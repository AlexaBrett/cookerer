import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  Bot,
  ChefHat,
  Clock,
  ExternalLink,
  GitBranch,
  GitCompare,
  History,
  ListChecks,
  MessageSquareText,
  Plus,
  Sparkles,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { api } from '../api/client';
import { ChatPanel } from '../components/ChatPanel';
import { CookModeView } from '../components/CookModeView';
import { DiffViewer } from '../components/DiffViewer';
import { NotesPanel } from '../components/NotesPanel';
import { RecipeEditor } from '../components/RecipeEditor';
import { VersionTimeline } from '../components/VersionTimeline';
import type {
  ChatContextSummary,
  ChatMessageOut,
  CompareVersionsOut,
  DraftVersionResponse,
  IngredientItem,
  PrepTaskItem,
  RecipeData,
  RecipeDetailOut,
} from '../types/recipe';

export function RecipeDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();

  const [detail, setDetail] = useState<RecipeDetailOut | null>(null);
  const [viewedVersionId, setViewedVersionId] = useState<string | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [rightTab, setRightTab] = useState<'chat' | 'notes' | 'history'>('chat');
  const [showInlineDiff, setShowInlineDiff] = useState(false);
  const [showRawSource, setShowRawSource] = useState(false);
  const [cookModeOpen, setCookModeOpen] = useState(false);

  // Version editing & AI drafting state
  const [editingNewVersion, setEditingNewVersion] = useState(false);
  const [savingVersion, setSavingVersion] = useState(false);
  const [aiDraft, setAiDraft] = useState<DraftVersionResponse | null>(null);
  const [draftingAi, setDraftingAi] = useState(false);
  const [generatingPrep, setGeneratingPrep] = useState(false);

  // Arbitrary Version Comparison Modal
  const [compareOpen, setCompareOpen] = useState(false);
  const [compareFromId, setCompareFromId] = useState('');
  const [compareToId, setCompareToId] = useState('');
  const [compareResult, setCompareResult] = useState<CompareVersionsOut | null>(null);

  // Chat state
  const [chatMessages, setChatMessages] = useState<ChatMessageOut[]>([]);
  const [contextSummary, setContextSummary] = useState<ChatContextSummary | null>(null);
  const [streamingText, setStreamingText] = useState('');
  const [isStreaming, setIsStreaming] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);

  const loadRecipe = useCallback(
    async (targetVersionId?: string) => {
      if (!id) return;
      try {
        const res = await api.getRecipe(id, targetVersionId);
        setDetail(res);
        setViewedVersionId(res.active_version.id);
        setError(null);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load recipe.');
      } finally {
        setLoading(false);
      }
    },
    [id]
  );

  const loadChat = useCallback(
    async (targetVersionId?: string) => {
      if (!id) return;
      try {
        const hist = await api.getChatHistory(id, targetVersionId);
        setChatMessages(hist.messages);
        setContextSummary(hist.context_summary);
      } catch {
        // non-fatal
      }
    },
    [id]
  );

  useEffect(() => {
    setLoading(true);
    loadRecipe();
    loadChat();
  }, [loadRecipe, loadChat]);

  const handleSelectVersion = async (versionId: string) => {
    setViewedVersionId(versionId);
    await loadRecipe(versionId);
    await loadChat(versionId);
  };

  const handleActivateVersion = async (versionId: string) => {
    if (!id) return;
    await api.activateVersion(id, versionId);
    await loadRecipe(versionId);
    await loadChat(versionId);
  };

  const handleSaveNewVersion = async ({
    data,
    label,
    changeSummary,
  }: {
    data: RecipeData;
    label: string;
    changeSummary: string;
  }) => {
    if (!id || !detail) return;
    setSavingVersion(true);
    try {
      const created = await api.createVersion(id, {
        parent_version_id: aiDraft?.base_version_id ?? detail.active_version.id,
        label,
        change_summary: changeSummary,
        data,
        set_as_current: true,
      });
      setEditingNewVersion(false);
      setAiDraft(null);
      setShowInlineDiff(true);
      await loadRecipe(created.id);
      await loadChat(created.id);
    } finally {
      setSavingVersion(false);
    }
  };

  const handleDraftWithAi = async (source: 'notes' | 'chat') => {
    if (!id || !detail) return;
    setDraftingAi(true);
    setError(null);
    try {
      const instruction =
        source === 'notes'
          ? 'Incorporate the cook notes into an improved next version of this recipe.'
          : 'Incorporate our recent chat discussion and cook notes into an improved next version of this recipe.';
      const draft = await api.draftNextVersion(id, {
        base_version_id: detail.active_version.id,
        instruction,
        include_notes: true,
        include_chat: source === 'chat',
      });
      setAiDraft(draft);
      setEditingNewVersion(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not draft next version with Ollama.');
    } finally {
      setDraftingAi(false);
    }
  };

  const handleGenerateMiseEnPlace = async (): Promise<PrepTaskItem[] | null> => {
    if (!id || !detail) return null;
    setGeneratingPrep(true);
    setError(null);
    try {
      const res = await api.generateMiseEnPlace(id, detail.active_version.id);
      return res.prep_tasks;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to generate Mise en Place tasks.');
      return null;
    } finally {
      setGeneratingPrep(false);
    }
  };

  const handleGenerateAndSaveMiseEnPlace = async () => {
    if (!id || !detail) return;
    const tasks = await handleGenerateMiseEnPlace();
    if (!tasks || tasks.length === 0) return;
    const updatedData: RecipeData = { ...detail.active_version.data, prep_tasks: tasks };
    const created = await api.createVersion(id, {
      parent_version_id: detail.active_version.id,
      label: detail.active_version.label || `v${detail.active_version.version_number + 1}`,
      change_summary: 'Added AI-generated Mise en Place prep checklist',
      data: updatedData,
      set_as_current: true,
    });
    await loadRecipe(created.id);
    await loadChat(created.id);
  };

  const handleOpenCompare = async (fromId: string, toId: string) => {
    if (!id) return;
    setCompareFromId(fromId);
    setCompareToId(toId);
    setCompareOpen(true);
    try {
      const res = await api.compareVersions(id, fromId, toId);
      setCompareResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to compare versions.');
    }
  };

  const handleAddNote = async (payload: {
    version_id: string;
    content: string;
    rating: number | null;
    cooked_at: string | null;
  }) => {
    if (!id) return;
    await api.createNote(id, payload);
    await loadRecipe(viewedVersionId);
    await loadChat(viewedVersionId);
  };

  const handleDeleteNote = async (noteId: string) => {
    await api.deleteNote(noteId);
    await loadRecipe(viewedVersionId);
    await loadChat(viewedVersionId);
  };

  const handleSendChat = async (message: string) => {
    if (!id || !detail) return;
    setChatError(null);
    setIsStreaming(true);
    setStreamingText('');

    const optimisticUser: ChatMessageOut = {
      id: `temp-${Date.now()}`,
      recipe_id: id,
      version_id: detail.active_version.id,
      role: 'user',
      content: message,
      model_used: '',
      created_at: new Date().toISOString(),
    };
    setChatMessages((prev) => [...prev, optimisticUser]);

    await api.streamChat(
      id,
      { message, version_id: detail.active_version.id },
      {
        onStart: (persistedUser, summary) => {
          setContextSummary(summary);
          setChatMessages((prev) =>
            prev.map((m) => (m.id === optimisticUser.id ? persistedUser : m))
          );
        },
        onToken: (tok) => {
          setStreamingText((prev) => prev + tok);
        },
        onDone: (assistantMsg) => {
          setIsStreaming(false);
          setStreamingText('');
          setChatMessages((prev) => [...prev, assistantMsg]);
        },
        onError: (errMsg) => {
          setIsStreaming(false);
          setStreamingText('');
          setChatError(errMsg);
        },
      }
    );
  };

  const handleClearChat = async () => {
    if (!id) return;
    await api.clearChatHistory(id);
    setChatMessages([]);
  };

  const handleDeleteRecipe = async () => {
    if (!id || !detail) return;
    if (!window.confirm(`Delete "${detail.title}" and all its versions & notes?`)) return;
    await api.deleteRecipe(id);
    navigate('/');
  };

  const activeVer = detail?.active_version;
  const parentVer = useMemo(() => {
    if (!detail || !activeVer?.parent_version_id) return null;
    return detail.versions.find((v) => v.id === activeVer.parent_version_id) ?? null;
  }, [detail, activeVer]);

  const groupedIngredients = useMemo(() => {
    if (!activeVer) return [];
    const map = new Map<string, IngredientItem[]>();
    for (const ing of activeVer.data.ingredients) {
      const grp = ing.group.trim() || 'Ingredients';
      const arr = map.get(grp) ?? [];
      arr.push(ing);
      map.set(grp, arr);
    }
    return Array.from(map.entries());
  }, [activeVer]);

  if (loading) {
    return (
      <div className="space-y-4">
        <div className="h-10 w-64 animate-pulse rounded-xl bg-[#E5DDD2]/60" />
        <div className="h-96 animate-pulse rounded-2xl border border-[#E5DDD2] bg-white" />
      </div>
    );
  }

  if (!detail || !activeVer) {
    return (
      <div className="rounded-2xl border border-rose-200 bg-rose-50 p-6 text-rose-900">
        <p className="font-medium">{error || 'Recipe not found.'}</p>
        <Link to="/" className="mt-3 inline-block text-sm underline">
          Back to Cookbook
        </Link>
      </div>
    );
  }

  const data = activeVer.data;

  return (
    <div className="space-y-6">
      {/* Full-screen Cook & Mise en Place Mode */}
      {cookModeOpen && (
        <CookModeView
          recipeTitle={data.title}
          versionNumber={activeVer.version_number}
          data={data}
          generatingPrep={generatingPrep}
          onGenerateMiseEnPlace={handleGenerateMiseEnPlace}
          onClose={() => setCookModeOpen(false)}
        />
      )}

      {/* Top Navigation & Actions */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1.5">
          <Link
            to="/"
            className="inline-flex items-center gap-1 text-xs font-medium text-[#6B6056] hover:text-[#1F1B18]"
          >
            <ArrowLeft className="h-3.5 w-3.5" /> Back to Cookbook
          </Link>

          <div className="flex flex-wrap items-center gap-3">
            <h1 className="font-display text-3xl font-semibold text-[#1F1B18]">{data.title}</h1>
            <select
              value={activeVer.id}
              onChange={(e) => handleSelectVersion(e.target.value)}
              className="rounded-xl border border-[#E5DDD2] bg-white px-3 py-1.5 font-mono text-xs font-semibold text-[#C8553D] shadow-2xs focus:border-[#C8553D] focus:outline-none"
            >
              {detail.versions.map((v) => (
                <option key={v.id} value={v.id}>
                  v{v.version_number}
                  {v.label ? ` — ${v.label}` : ''}
                  {v.id === detail.current_version_id ? ' (Active)' : ''}
                </option>
              ))}
            </select>
          </div>
          {data.description && <p className="max-w-2xl text-sm text-[#6B6056]">{data.description}</p>}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setCookModeOpen(true)}
            className="inline-flex items-center gap-2 rounded-xl bg-[#3D6B56] px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-[#2E5443]"
          >
            <ChefHat className="h-4 w-4" /> Cook &amp; Mise en Place
          </button>

          <button
            type="button"
            onClick={() => {
              setAiDraft(null);
              setEditingNewVersion(true);
            }}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#C8553D] px-3.5 py-2 text-sm font-semibold text-white shadow-sm hover:bg-[#A9422D]"
          >
            <Plus className="h-4 w-4" /> New Version
          </button>

          {activeVer.diff_from_parent && (
            <button
              type="button"
              onClick={() => setShowInlineDiff((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-sm font-medium transition ${
                showInlineDiff
                  ? 'border-[#C8553D] bg-[#FDF1EE] text-[#C8553D]'
                  : 'border-[#E5DDD2] bg-white text-[#1F1B18] hover:bg-[#F2ECE3]'
              }`}
            >
              <GitBranch className="h-4 w-4" />
              {showInlineDiff ? 'Hide Changes' : 'Show Changes'}
            </button>
          )}

          {detail.versions.length >= 2 && (
            <button
              type="button"
              onClick={() => {
                const first = detail.versions[0];
                const last = detail.versions[detail.versions.length - 1];
                handleOpenCompare(first.id, last.id);
              }}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#E5DDD2] bg-white px-3 py-2 text-sm font-medium text-[#1F1B18] hover:bg-[#F2ECE3]"
            >
              <GitCompare className="h-4 w-4" /> Compare
            </button>
          )}

          <button
            type="button"
            onClick={handleDeleteRecipe}
            className="rounded-xl border border-[#E5DDD2] bg-white p-2 text-[#6B6056] hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700"
            title="Delete recipe"
          >
            <Trash2 className="h-4 w-4" />
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {error}
        </div>
      )}

      {/* New Version / AI Draft Editor Modal */}
      {editingNewVersion && (
        <div className="rounded-2xl border-2 border-[#C8553D]/40 bg-white p-6 shadow-lg space-y-5">
          <div className="flex items-center justify-between border-b border-[#E5DDD2] pb-3">
            <div>
              <h2 className="font-display text-2xl font-semibold text-[#1F1B18]">
                {aiDraft
                  ? `Review AI Draft for v${detail.versions.length + 1}`
                  : `Create v${detail.versions.length + 1} (from v${activeVer.version_number})`}
              </h2>
              <p className="text-xs text-[#6B6056]">
                Changes are automatically stored as a structured diff against v
                {aiDraft?.base_version_number ?? activeVer.version_number}.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setEditingNewVersion(false);
                setAiDraft(null);
              }}
              className="rounded-lg p-1.5 text-[#6B6056] hover:bg-[#F2ECE3]"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          {aiDraft && (
            <div className="rounded-xl border border-[#E5DDD2] bg-[#FAF7F2] p-4">
              <DiffViewer
                diff={aiDraft.diff}
                fromLabel={`v${aiDraft.base_version_number}`}
                toLabel={`Proposed v${detail.versions.length + 1}`}
                changeSummary={aiDraft.change_summary}
                compact
              />
            </div>
          )}

          <RecipeEditor
            initialData={aiDraft?.proposed_data ?? data}
            submitLabel={`Save as v${detail.versions.length + 1}`}
            submitting={savingVersion}
            showVersionFields
            initialLabel={aiDraft ? 'AI-refined' : ''}
            initialChangeSummary={aiDraft?.change_summary ?? ''}
            onSubmit={handleSaveNewVersion}
            onCancel={() => {
              setEditingNewVersion(false);
              setAiDraft(null);
            }}
          />
        </div>
      )}

      {/* Compare Any Two Versions Panel */}
      {compareOpen && (
        <div className="rounded-2xl border border-[#E5DDD2] bg-white p-5 shadow-md space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E5DDD2] pb-3">
            <div className="flex flex-wrap items-center gap-2">
              <GitCompare className="h-4 w-4 text-[#C8553D]" />
              <span className="font-display text-lg font-semibold">Compare Versions</span>
              <select
                value={compareFromId}
                onChange={(e) => handleOpenCompare(e.target.value, compareToId)}
                className="rounded-lg border border-[#E5DDD2] bg-[#FAF7F2] px-2.5 py-1 font-mono text-xs"
              >
                {detail.versions.map((v) => (
                  <option key={v.id} value={v.id}>
                    v{v.version_number} {v.label ? `(${v.label})` : ''}
                  </option>
                ))}
              </select>
              <span className="text-xs text-[#6B6056]">to</span>
              <select
                value={compareToId}
                onChange={(e) => handleOpenCompare(compareFromId, e.target.value)}
                className="rounded-lg border border-[#E5DDD2] bg-[#FAF7F2] px-2.5 py-1 font-mono text-xs"
              >
                {detail.versions.map((v) => (
                  <option key={v.id} value={v.id}>
                    v{v.version_number} {v.label ? `(${v.label})` : ''}
                  </option>
                ))}
              </select>
            </div>
            <button
              type="button"
              onClick={() => setCompareOpen(false)}
              className="rounded-lg p-1 text-[#6B6056] hover:bg-[#F2ECE3]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          {compareResult && (
            <DiffViewer
              diff={compareResult.diff}
              fromLabel={`v${compareResult.from_version.version_number}`}
              toLabel={`v${compareResult.to_version.version_number}`}
            />
          )}
        </div>
      )}

      {/* Main Two-Column Workspace */}
      <div className="grid gap-6 lg:grid-cols-12">
        {/* Left: Recipe Content */}
        <div className="space-y-6 lg:col-span-7">
          {/* Metadata Bar */}
          <div className="flex flex-wrap items-center gap-4 rounded-2xl border border-[#E5DDD2] bg-white px-5 py-3.5 text-sm">
            {data.servings && (
              <span className="inline-flex items-center gap-1.5 text-[#1F1B18]">
                <Users className="h-4 w-4 text-[#C8553D]" />
                <strong>{data.servings}</strong>
              </span>
            )}
            {data.prep_time_minutes != null && (
              <span className="inline-flex items-center gap-1.5 text-[#1F1B18]">
                <Clock className="h-4 w-4 text-[#3D6B56]" />
                Prep: <strong>{data.prep_time_minutes}m</strong>
              </span>
            )}
            {data.cook_time_minutes != null && (
              <span className="inline-flex items-center gap-1.5 text-[#1F1B18]">
                <Clock className="h-4 w-4 text-[#C8553D]" />
                Cook: <strong>{data.cook_time_minutes}m</strong>
              </span>
            )}
            {detail.source_url && (
              <a
                href={detail.source_url}
                target="_blank"
                rel="noreferrer"
                className="ml-auto inline-flex items-center gap-1 text-xs font-medium text-[#C8553D] hover:underline"
              >
                Source <ExternalLink className="h-3 w-3" />
              </a>
            )}
          </div>

          {/* Inline Diff vs Parent */}
          {showInlineDiff && activeVer.diff_from_parent && (
            <div className="rounded-2xl border border-[#C8553D]/30 bg-white p-5 shadow-2xs">
              <DiffViewer
                diff={activeVer.diff_from_parent}
                fromLabel={parentVer ? `v${parentVer.version_number}` : 'Previous'}
                toLabel={`v${activeVer.version_number}`}
                changeSummary={activeVer.change_summary}
              />
            </div>
          )}

          {/* Ingredients */}
          <section className="rounded-2xl border border-[#E5DDD2] bg-white p-6 shadow-2xs space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-xl font-semibold text-[#1F1B18]">Ingredients</h2>
              <span className="font-mono text-xs text-[#6B6056]">
                {data.ingredients.length} items
              </span>
            </div>

            {groupedIngredients.map(([group, items]) => (
              <div key={group} className="space-y-2">
                {groupedIngredients.length > 1 && (
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-[#6B6056]">
                    {group}
                  </h3>
                )}
                <ul className="divide-y divide-[#F2ECE3]">
                  {items.map((ing) => {
                    const qty = [ing.amount, ing.unit].filter(Boolean).join(' ');
                    return (
                      <li key={ing.id} className="flex items-baseline justify-between gap-3 py-2 text-sm">
                        <span>
                          {qty && <strong className="font-semibold text-[#1F1B18]">{qty} </strong>}
                          <span className="text-[#1F1B18]">{ing.item}</span>
                        </span>
                        {ing.notes && (
                          <span className="text-right text-xs italic text-[#6B6056]">
                            {ing.notes}
                          </span>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </section>

          {/* Mise en Place Preview Card */}
          <section className="rounded-2xl border border-[#3D6B56]/25 bg-[#EFF5F2]/60 p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ListChecks className="h-5 w-5 text-[#3D6B56]" />
                <h2 className="font-display text-lg font-semibold text-[#1F1B18]">
                  Mise en Place (Prep Checklist)
                </h2>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleGenerateAndSaveMiseEnPlace}
                  disabled={generatingPrep}
                  className="inline-flex items-center gap-1 rounded-lg border border-[#3D6B56]/30 bg-white px-2.5 py-1 text-xs font-semibold text-[#2E5443] hover:bg-[#EFF5F2] disabled:opacity-50"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  {generatingPrep
                    ? 'Generating...'
                    : data.prep_tasks.length > 0
                    ? 'Regenerate with AI'
                    : 'Generate with AI'}
                </button>
                <button
                  type="button"
                  onClick={() => setCookModeOpen(true)}
                  className="rounded-lg bg-[#3D6B56] px-2.5 py-1 text-xs font-semibold text-white hover:bg-[#2E5443]"
                >
                  Start Prep Mode
                </button>
              </div>
            </div>

            {data.prep_tasks.length === 0 ? (
              <p className="text-xs text-[#2E5443]">
                No saved prep tasks yet — click <strong>Generate with AI</strong> or launch{' '}
                <strong>Cook &amp; Mise en Place</strong> to prep from ingredient notes.
              </p>
            ) : (
              <ol className="space-y-1.5 text-sm text-[#1F1B18]">
                {data.prep_tasks.map((task, idx) => (
                  <li key={task.id} className="flex items-start gap-2.5">
                    <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-white font-mono text-[11px] font-semibold text-[#3D6B56]">
                      {idx + 1}
                    </span>
                    <span>{task.text}</span>
                  </li>
                ))}
              </ol>
            )}
          </section>

          {/* Steps */}
          <section className="rounded-2xl border border-[#E5DDD2] bg-white p-6 shadow-2xs space-y-4">
            <h2 className="font-display text-xl font-semibold text-[#1F1B18]">Method</h2>
            <ol className="space-y-4">
              {data.steps.map((step, idx) => (
                <li key={step.id} className="flex items-start gap-3.5">
                  <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#FAF7F2] font-mono text-xs font-semibold text-[#C8553D] border border-[#E5DDD2]">
                    {idx + 1}
                  </span>
                  <div className="space-y-1">
                    <p className="text-sm leading-relaxed text-[#1F1B18]">{step.text}</p>
                    {step.timer_minutes != null && step.timer_minutes > 0 && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-[#FAF7F2] px-2 py-0.5 font-mono text-[11px] text-[#6B6056] border border-[#E5DDD2]">
                        <Clock className="h-3 w-3" /> {step.timer_minutes} min
                      </span>
                    )}
                  </div>
                </li>
              ))}
            </ol>
          </section>

          {/* Raw Source Drawer */}
          {detail.source_raw && (
            <div className="rounded-2xl border border-[#E5DDD2] bg-white/70 px-5 py-3">
              <button
                type="button"
                onClick={() => setShowRawSource((v) => !v)}
                className="text-xs font-semibold text-[#6B6056] hover:text-[#1F1B18]"
              >
                {showRawSource ? 'Hide original pasted source' : 'View original pasted source'}
              </button>
              {showRawSource && (
                <pre className="mt-3 max-h-64 overflow-auto whitespace-pre-wrap rounded-xl bg-[#FAF7F2] p-3 text-xs text-[#6B6056]">
                  {detail.source_raw}
                </pre>
              )}
            </div>
          )}
        </div>

        {/* Right: Chef Chat, Cook Notes, Version History */}
        <aside className="lg:col-span-5">
          <div className="sticky top-6 rounded-2xl border border-[#E5DDD2] bg-white p-4 shadow-2xs">
            <div className="mb-4 grid grid-cols-3 gap-1 rounded-xl border border-[#E5DDD2] bg-[#FAF7F2] p-1">
              {[
                { id: 'chat', label: 'Chef Chat', icon: Bot, count: chatMessages.length },
                { id: 'notes', label: 'Notes', icon: MessageSquareText, count: detail.notes.length },
                { id: 'history', label: 'Versions', icon: History, count: detail.versions.length },
              ].map((t) => {
                const Icon = t.icon;
                const active = rightTab === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setRightTab(t.id as 'chat' | 'notes' | 'history')}
                    className={`flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-semibold transition ${
                      active
                        ? 'bg-white text-[#1F1B18] shadow-xs'
                        : 'text-[#6B6056] hover:text-[#1F1B18]'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    <span>{t.label}</span>
                    {t.count > 0 && (
                      <span className="rounded-full bg-[#F2ECE3] px-1.5 py-0.5 font-mono text-[10px]">
                        {t.count}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            {rightTab === 'chat' && (
              <ChatPanel
                messages={chatMessages}
                contextSummary={contextSummary}
                streamingText={streamingText}
                isStreaming={isStreaming}
                error={chatError}
                onSend={handleSendChat}
                onClear={handleClearChat}
                onDraftFromChat={() => handleDraftWithAi('chat')}
                drafting={draftingAi}
              />
            )}

            {rightTab === 'notes' && (
              <NotesPanel
                notes={detail.notes}
                activeVersionId={activeVer.id}
                activeVersionNumber={activeVer.version_number}
                onAddNote={handleAddNote}
                onDeleteNote={handleDeleteNote}
                onDraftFromNotes={() => handleDraftWithAi('notes')}
                drafting={draftingAi}
              />
            )}

            {rightTab === 'history' && (
              <VersionTimeline
                versions={detail.versions}
                viewedVersionId={activeVer.id}
                currentVersionId={detail.current_version_id}
                onSelectVersion={handleSelectVersion}
                onActivateVersion={handleActivateVersion}
                onCompareVersions={handleOpenCompare}
              />
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
