export type PrepBowlColor = '' | 'terracotta' | 'amber' | 'sage' | 'teal' | 'sky' | 'indigo' | 'plum' | 'rose';
export type PrepJitPlacement = '' | 'upfront' | 'during_step';
export type ModeSyncStale = '' | 'mise_en_place' | 'cookbook';
export type RecipeEditMode = 'cookbook' | 'mise_en_place';
export type LLMProvider = 'ollama' | 'gemini' | 'openai_compatible' | 'anthropic';

export interface IngredientItem {
  id: string; item: string; amount: string; unit: string; notes: string; group: string;
}

export interface PrepTaskItem {
  id: string; text: string; ingredient_ids: string[];
  bowl?: string; bowl_color?: PrepBowlColor; estimated_minutes?: number | null;
  jit_placement?: PrepJitPlacement; jit_step_id?: string;
}

export interface StepItem {
  id: string; text: string; timer_minutes: number | null;
}

export interface RecipeData {
  title: string; description: string; servings: string;
  prep_time_minutes: number | null; cook_time_minutes: number | null;
  tags: string[]; ingredients: IngredientItem[]; prep_tasks: PrepTaskItem[];
  steps: StepItem[]; cookbook_steps?: StepItem[]; mode_sync_stale?: ModeSyncStale;
}

export interface FieldChange { field: string; before: unknown; after: unknown; }
export interface TagDiff { added: string[]; removed: string[]; }
export interface TextDiffToken { op: 'equal' | 'delete' | 'insert'; text: string; }
export interface ListDiff<TItem, TMod> { added: TItem[]; removed: TItem[]; modified: TMod[]; reordered: boolean; }

export interface IngredientModification {
  id: string; before: IngredientItem; after: IngredientItem;
  changes: Record<string, { before: string; after: string }>;
}

export interface PrepTaskModification {
  id: string; before: PrepTaskItem; after: PrepTaskItem; tokens: TextDiffToken[];
  ingredient_ids_changed?: { added: string[]; removed: string[] } | null;
  bowl_changed?: { before: string; after: string } | null;
  bowl_color_changed?: { before: string; after: string } | null;
  schedule_changed?: { before: string; after: string } | null;
}

export interface StepModification {
  id: string; before_index: number; after_index: number; before: StepItem; after: StepItem;
  tokens: TextDiffToken[]; timer_changed: { before: number | null; after: number | null } | null;
}

export type IngredientDiff = ListDiff<IngredientItem, IngredientModification>;
export type PrepTaskDiff = ListDiff<PrepTaskItem, PrepTaskModification>;
export type StepDiff = ListDiff<StepItem, StepModification>;

export interface RecipeDiff {
  has_changes: boolean; metadata: FieldChange[]; tags: TagDiff;
  ingredients: IngredientDiff; prep_tasks: PrepTaskDiff; steps: StepDiff;
  cookbook_steps?: StepDiff; stats: Record<string, number>;
}

export interface NoteOut {
  id: string; recipe_id: string; version_id: string; version_number: number | null;
  content: string; rating: number | null; cooked_at: string | null;
  target_type: string; target_id: string | null; created_at: string;
}

interface VersionBase {
  id: string; recipe_id: string; version_number: number; label: string;
  parent_version_id: string | null; change_summary: string; created_at: string;
}

export interface VersionSummaryOut extends VersionBase {
  diff_stats: Record<string, number>; notes_count: number;
}

export interface VersionDetailOut extends VersionBase {
  data: RecipeData; diff_from_parent: RecipeDiff | null;
}

interface RecipeBase {
  id: string; title: string; description: string; source_type: string;
  image_url?: string | null; current_version_id: string | null;
  created_at: string; updated_at: string;
}

export interface RecipeListItemOut extends RecipeBase {
  current_version_number: number; versions_count: number; notes_count: number;
  latest_rating: number | null; tags: string[];
  prep_time_minutes: number | null; cook_time_minutes: number | null;
}

export interface RecipeDetailOut extends RecipeBase {
  source_url: string | null; source_raw: string;
  active_version: VersionDetailOut; versions: VersionSummaryOut[]; notes: NoteOut[];
}

export interface CompareVersionsOut {
  from_version: VersionSummaryOut; to_version: VersionSummaryOut; diff: RecipeDiff; summary_text: string;
}

export interface IngestParseResponse {
  source_type: 'paste' | 'url'; source_url: string | null; source_raw: string;
  extraction_method: string; image_filename?: string | null; image_url?: string | null; data: RecipeData;
  parity_verified?: boolean; parity_notes?: string[];
}

export interface GeneratedPrepPayload {
  prep_tasks: PrepTaskItem[];
  steps?: StepItem[] | null;
  cookbook_steps?: StepItem[] | null;
  parity_verified?: boolean;
  parity_notes?: string[];
}

export interface StandaloneImageOut {
  image_filename: string;
  image_url: string;
}

export interface DraftVersionResponse {
  base_version_id: string; base_version_number: number; proposed_data: RecipeData;
  suggested_label?: string; change_summary: string; diff: RecipeDiff; incremental_diff?: RecipeDiff | null;
  parity_verified?: boolean; parity_notes?: string[];
}

export interface ChatTurn { role: 'user' | 'assistant'; content: string; }

export interface ChatMessageOut {
  id: string; recipe_id: string | null; version_id: string | null;
  role: 'user' | 'assistant'; content: string; model_used: string; created_at: string;
}

export interface ChatContextSummary {
  active_version_number: number; versions_count: number; diffs_count: number; notes_count: number;
}

export interface ChatHistoryOut { messages: ChatMessageOut[]; context_summary: ChatContextSummary; }

interface HealthTarget {
  model: string; reachable: boolean; models_count: number; model_available: boolean; error: string | null;
}

export interface HealthResponse {
  status: string;
  llm: HealthTarget & { provider: LLMProvider; target: string };
}

export interface SettingsOut {
  llm_provider: LLMProvider; ollama_base_url: string; ollama_model: string;
  gemini_model: string; gemini_api_key_set: boolean;
  openai_base_url: string; openai_model: string; openai_api_key_set: boolean;
  anthropic_model: string; anthropic_api_key_set: boolean; anthropic_thinking_budget?: number;
  whisper_base_url: string; whisper_model: string; whisper_api_key_set: boolean;
  cookies_file_present: boolean; ytdlp_cookies_path: string; database_path: string;
  env_defaults: {
    llm_provider: LLMProvider; ollama_base_url: string; ollama_model: string;
    gemini_model: string; openai_base_url: string; openai_model: string; anthropic_model: string;
    anthropic_thinking_budget?: number;
    whisper_base_url: string; whisper_model: string;
  };
}

export interface GeminiModelInfo {
  name: string; display_name: string; description: string;
  input_token_limit: number | null; output_token_limit: number | null;
}

export interface OpenAIModelInfo {
  name: string; owned_by: string;
}

export interface AnthropicModelInfo {
  name: string; display_name: string;
}

export interface OllamaModelInfo {
  name: string; size: number | null; modified_at: string | null;
  parameter_size: string | null; quantization_level: string | null;
}

export interface ActiveTimerContext {
  label: string;
  remaining_seconds: number;
  total_seconds: number;
  status: 'running' | 'paused' | 'finished' | 'ringing';
}

export interface CookModeContext {
  stage: 'prep' | 'cook';
  mode: 'prepare_first' | 'prep_as_you_go' | 'cookbook_prose';
  done_prep_count: number;
  total_prep_count: number;
  done_steps_count: number;
  total_steps_count: number;
  current_step_number: number | null;
  current_step_text: string | null;
  active_timers: ActiveTimerContext[];
}
