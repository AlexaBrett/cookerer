"""Recipe ingestion, social audio resolution, and Mise en Place generation orchestration."""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
import logging

from fastapi import HTTPException
from pydantic import BaseModel, Field

import app.db as db_module
from app.config import (
    LLMConfig,
    get_effective_llm_config,
    get_effective_whisper_api_key,
    get_effective_whisper_config,
    settings,
)
from app.schemas import (
    IngestParseRequest,
    IngestParseResponse,
    MiseEnPlaceGenerateRequest,
    MiseEnPlaceGenerateResponse,
    PrepTaskItem,
    RecipeData,
    StepItem,
)
from app.services import (
    gemini_client,
    image_store,
    llm_client,
    mode_parity,
    scraper,
    social_extractor,
    whisper_client,
)
from app.services.context_builder import format_recipe_markdown
from app.services.prep_planner import ensure_item_ids, get_bowl_letter_map, sanitize_step_bowl_refs
from app.services.safe_http import parse_http_url
from app.services.prompts import (
    BOWL_STEP_REF_RULE,
    COOKBOOK_PROSE_RULES,
    JIT_PREP_RULES,
    PREP_BOWL_RULES,
)
from app.services.recipe_repo import load_recipe_and_version

logger = logging.getLogger(__name__)

_PARSE_SYSTEM_PROMPT = (
    "You are a precise culinary recipe extractor.\n"
    "Convert the user's raw recipe text (Instagram caption, blog post, notes, or scraped webpage) into clean, "
    "structured recipe JSON matching the schema.\n\n"
    "Rules:\n"
    "- Split every ingredient cleanly into `amount`, `unit`, `item`, `notes`, and optional `group`. Leave `id` empty.\n"
    f"- Extract `prep_tasks` for Mise en Place organized by **individual physical Prep Bowls / containers**:\n{PREP_BOWL_RULES}\n"
    "- Set `ingredient_ids` on each prep task to the 1-based ingredient numbers (e.g. `['1', '3']`) of the ingredients used in that task.\n"
    "- Also set **Prep-as-You-Go** fields on every prep task (when `jit_placement` is `'during_step'`, set "
    f"`jit_step_id` to that earlier passive step's 1-based step number like `'2'`):\n{JIT_PREP_RULES}\n"
    f"- Keep `steps` clear, concise, and actionable with `timer_minutes` on timed steps. {BOWL_STEP_REF_RULE}\n"
    f"- ALSO generate `cookbook_steps`:\n{COOKBOOK_PROSE_RULES}\n"
    "- Generate 2-5 concise lowercase `tags`. Do not invent ingredients absent from the source."
)

_GENERATE_PREP_PROMPT = (
    "Generate a practical Mise en Place checklist organized by **individual physical Prep Bowls / containers** "
    "(chopping, mincing, measuring, marinating, soaking, preheating) to complete BEFORE active cooking.\n"
    f"CRITICAL BOWL RULES:\n{PREP_BOWL_RULES}\n"
    "- Reference exact ingredient IDs (`ing_xxxx`) in `ingredient_ids` for each task.\n"
    "- ALSO return `steps`: copy EVERY existing step in the exact same order, keeping each step's exact `id` "
    f"(`step_xxxx`), `timer_minutes`, and instructions, updating ONLY the `(Bowl A)`, `(Bowl B)` markers. {BOWL_STEP_REF_RULE}\n"
    "- Also set **Prep-as-You-Go** timing on every task (when `jit_placement` is `'during_step'`, set `jit_step_id` "
    f"to that earlier passive step's exact `step_xxxx` ID):\n{JIT_PREP_RULES}\n"
    f"- ALSO return `cookbook_steps`:\n{COOKBOOK_PROSE_RULES}"
)

_AUTO_AUDIO_MODEL_BY_HOST: dict[str, str] = {
    "api.openai.com": "whisper-1",
    "api.groq.com": "whisper-large-v3-turbo",
}


class _PrepTasksEnvelope(BaseModel):
    prep_tasks: list[PrepTaskItem] = Field(default_factory=list)
    steps: list[StepItem] = Field(default_factory=list)
    cookbook_steps: list[StepItem] = Field(default_factory=list)


def read_ingest_configs() -> tuple[LLMConfig, str, str, str]:
    with db_module.db_session() as db:
        whisper_url, whisper_model = get_effective_whisper_config(db)
        return get_effective_llm_config(db), whisper_url, whisper_model, get_effective_whisper_api_key(db)


def _merge_bowl_annotated_steps(
    original_steps: list[StepItem], proposed_steps: list[StepItem], valid_letters: set[str]
) -> list[StepItem] | None:
    """Safely merge AI-annotated step texts onto existing steps without losing IDs, timers, or order."""
    if not original_steps or not proposed_steps:
        return None
    proposed_by_id = {s.id.strip(): s for s in proposed_steps if s.id and s.id.strip()}
    if all(orig.id in proposed_by_id for orig in original_steps):
        paired = [(orig, proposed_by_id[orig.id]) for orig in original_steps]
    elif len(proposed_steps) == len(original_steps):
        paired = list(zip(original_steps, proposed_steps, strict=True))
    else:
        return None
    return [
        orig.model_copy(
            update={"text": (sanitize_step_bowl_refs(prop.text, valid_letters) if prop.text.strip() else orig.text) or orig.text}
        )
        for orig, prop in paired
    ]


def _match_auto_audio_model(base_url: str) -> str:
    """Return auto-transcription model only for strict HTTPS standard-port OpenAI/Groq origins."""
    try:
        _, parsed, port = parse_http_url(base_url)
    except ValueError:
        return ""
    if parsed.scheme != "https" or port not in (None, 443):
        return ""
    host = (parsed.hostname or "").lower().rstrip(".")
    return _AUTO_AUDIO_MODEL_BY_HOST.get(host, "")


def resolve_social_audio_config(
    llm_cfg: LLMConfig,
    whisper_base_url: str,
    whisper_model: str,
    whisper_api_key: str,
) -> tuple[str, str, str, str]:
    """Return (whisper_url, whisper_model, whisper_key, gemini_key) for social audio transcription."""
    if whisper_base_url:
        return whisper_base_url, whisper_model, whisper_api_key, ""
    if llm_cfg.provider == "gemini" and llm_cfg.gemini_api_key:
        return "", "", "", llm_cfg.gemini_api_key
    if llm_cfg.provider == "openai_compatible" and llm_cfg.openai_api_key:
        if auto_model := _match_auto_audio_model(llm_cfg.openai_base_url):
            return llm_cfg.openai_base_url, auto_model, llm_cfg.openai_api_key, ""
    return "", "", "", ""


def _load_recipe_for_prep(recipe_id: str, version_id: str | None) -> tuple[RecipeData, str, LLMConfig]:
    with db_module.db_session() as db:
        _, _, version = load_recipe_and_version(db, recipe_id, version_id or None)
        data = RecipeData.model_validate(version.data_json)
        return data, format_recipe_markdown(data, version.version_number, version.label), get_effective_llm_config(db)


async def _extract_url_source(
    url: str,
    transcribe_mode: str,
    llm_cfg: LLMConfig,
    whisper_base_url: str,
    whisper_model: str,
    whisper_api_key: str,
) -> tuple[str, dict | None, str | None, str | None]:
    """Fetch recipe text + optional JSON-LD/social method/thumbnail candidate from a URL."""
    try:
        if social_extractor.is_social_video_url(url):
            eff_w_url, eff_w_model, eff_w_key, eff_g_key = resolve_social_audio_config(
                llm_cfg, whisper_base_url, whisper_model, whisper_api_key
            )
            social_res = await social_extractor.extract_social_recipe_text(
                url,
                whisper_base_url=eff_w_url,
                whisper_model=eff_w_model,
                whisper_api_key=eff_w_key,
                gemini_api_key=eff_g_key,
                gemini_model=llm_cfg.gemini_model,
                transcribe_mode=transcribe_mode,
                cookies_path=settings.ytdlp_cookies_path,
            )
            return social_res.text, None, social_res.extraction_method, social_res.thumbnail_url
        raw_text, jsonld_node, candidate_image_url = await scraper.fetch_url_with_image(url)
        return raw_text, jsonld_node, None, candidate_image_url
    except (whisper_client.WhisperError, gemini_client.GeminiError) as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    except (social_extractor.SocialTimeoutError, scraper.ScrapeTimeoutError) as exc:
        raise HTTPException(status_code=504, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except social_extractor.DependencyUnavailableError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except social_extractor.CookiesReadError as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


async def _fetch_thumbnail_best_effort(
    candidate_image_url: str | None, source_url: str | None, source_type: str
) -> str | None:
    await asyncio.to_thread(image_store.prune_orphaned_images_from_db)
    try:
        if candidate_image_url:
            return await image_store.download_and_store_image(candidate_image_url, referer=source_url)
        if source_url and source_type == "paste":
            return await image_store.fetch_and_store_thumbnail_from_url(
                source_url, cookies_path=settings.ytdlp_cookies_path
            )
    except (
        ValueError,
        image_store.ImageDownloadTimeoutError,
        OSError,
        image_store.StorageError,
        social_extractor.DependencyUnavailableError,
        social_extractor.CookiesReadError,
    ) as exc:
        logger.warning("Optional thumbnail fetch failed for %s: %s", candidate_image_url or source_url, exc)
    return None


async def _cleanup_thumbnail_task(thumb_task: asyncio.Task[str | None] | None, returned_image: bool) -> None:
    if thumb_task is None:
        return
    if not thumb_task.done():
        thumb_task.cancel()
        await asyncio.gather(thumb_task, return_exceptions=True)
    if not returned_image and not thumb_task.cancelled() and not thumb_task.exception():
        if orphan := thumb_task.result():
            await asyncio.to_thread(image_store.delete_image_file, orphan)


async def _emit_status(on_status: Callable[[str], Awaitable[None]] | None, text: str) -> None:
    if on_status is not None:
        await on_status(text)


def _make_pass_thought_callbacks(
    on_thought: llm_client.ThoughtCallback | None,
) -> tuple[llm_client.ThoughtCallback | None, llm_client.ThoughtCallback | None, Callable[[], None]]:
    if on_thought is None:
        return None, None, lambda: None
    state = {"saw_pass1": False, "need_sep": False}

    async def _pass1(text: str) -> None:
        state["saw_pass1"] = True
        await on_thought(text)

    async def _pass2(text: str) -> None:
        if state["need_sep"]:
            state["need_sep"] = False
            await on_thought("\n\n")
        await on_thought(text)

    def _mark_pass2() -> None:
        state["need_sep"] = state["saw_pass1"]

    return _pass1, _pass2, _mark_pass2


async def _run_llm_parse_and_reconcile(
    llm_cfg: LLMConfig,
    raw_text: str,
    prefix: str,
    *,
    on_status: Callable[[str], Awaitable[None]] | None,
    on_thought: llm_client.ThoughtCallback | None,
) -> tuple[str, RecipeData, bool, list[str]]:
    pass1_cb, pass2_cb, mark_pass2 = _make_pass_thought_callbacks(on_thought)
    await _emit_status(on_status, "Extracting ingredients, prep bowls & steps...")
    pass1_extra = {"on_thought": pass1_cb} if pass1_cb is not None else {}
    parsed = await llm_client.chat_structured(
        config=llm_cfg,
        messages=[{"role": "system", "content": _PARSE_SYSTEM_PROMPT}, {"role": "user", "content": raw_text}],
        response_model=RecipeData,
        temperature=0.1,
        **pass1_extra,
    )
    method = f"{prefix}+{llm_cfg.provider}" if prefix else llm_cfg.provider
    if parsed.cookbook_steps:
        await _emit_status(on_status, "Verifying Mise en Place & Cookbook parity...")
        mark_pass2()
    pass2_extra = {"on_thought": pass2_cb} if pass2_cb is not None else {}
    reconciled, parity_verified, parity_notes = await mode_parity.verify_and_reconcile_modes(
        llm_cfg, parsed, original_source=raw_text, authoritative="both", **pass2_extra
    )
    return method, reconciled.model_copy(update={"mode_sync_stale": ""}), parity_verified, parity_notes


async def parse_recipe_source(
    payload: IngestParseRequest,
    *,
    on_status: Callable[[str], Awaitable[None]] | None = None,
    on_thought: llm_client.ThoughtCallback | None = None,
) -> IngestParseResponse:
    raw_text, url = payload.text.strip(), payload.url.strip()
    if not raw_text and not url:
        raise HTTPException(status_code=400, detail="Provide either recipe text or a URL to parse.")

    source_type, source_url = "paste", (url or None)
    jsonld_node: dict | None = None
    social_method: str | None = None
    candidate_image_url: str | None = None
    llm_cfg, whisper_base_url, whisper_model, whisper_api_key = await asyncio.to_thread(read_ingest_configs)

    if url and not raw_text:
        source_type = "url"
        fetch_status = (
            "Fetching Reel & transcribing audio..."
            if social_extractor.is_social_video_url(url)
            else "Fetching recipe page..."
        )
        await _emit_status(on_status, fetch_status)
        raw_text, jsonld_node, social_method, candidate_image_url = await _extract_url_source(
            url, payload.transcribe_mode, llm_cfg, whisper_base_url, whisper_model, whisper_api_key
        )

    thumb_task = (
        asyncio.create_task(_fetch_thumbnail_best_effort(candidate_image_url, source_url, source_type))
        if (candidate_image_url or (source_url and source_type == "paste"))
        else None
    )
    returned_image = False

    async def _build_response(
        method: str, data: RecipeData, *, parity_verified: bool = True, parity_notes: list[str] | None = None
    ) -> IngestParseResponse:
        nonlocal returned_image
        fname = await thumb_task if thumb_task is not None else None
        returned_image = True
        return IngestParseResponse(
            source_type="url" if source_type == "url" else "paste",
            source_url=source_url,
            source_raw=raw_text,
            extraction_method=method,
            image_filename=fname,
            image_url=image_store.image_url_for(fname),
            data=data,
            parity_verified=parity_verified,
            parity_notes=parity_notes or [],
        )

    try:
        prefix = social_method or ("jsonld" if jsonld_node else "")
        method, reconciled, parity_verified, parity_notes = await _run_llm_parse_and_reconcile(
            llm_cfg, raw_text, prefix, on_status=on_status, on_thought=on_thought
        )
        return await _build_response(
            method, reconciled, parity_verified=parity_verified, parity_notes=parity_notes
        )
    except llm_client.LLMError as exc:
        if jsonld_node is not None:
            try:
                fallback_data = scraper.jsonld_to_recipe_data(jsonld_node)
            except ValueError as fb_exc:
                raise HTTPException(
                    status_code=422, detail=f"AI provider unavailable and JSON-LD fallback failed: {fb_exc}"
                ) from fb_exc
            return await _build_response("jsonld_fallback", fallback_data, parity_verified=False)
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    finally:
        await _cleanup_thumbnail_task(thumb_task, returned_image)


async def generate_mise_en_place_for_recipe(
    recipe_id: str, payload: MiseEnPlaceGenerateRequest
) -> MiseEnPlaceGenerateResponse:
    data, recipe_md, llm_cfg = await asyncio.to_thread(_load_recipe_for_prep, recipe_id, payload.version_id)
    try:
        envelope = await llm_client.chat_structured(
            config=llm_cfg,
            messages=[{"role": "system", "content": _GENERATE_PREP_PROMPT}, {"role": "user", "content": recipe_md}],
            response_model=_PrepTasksEnvelope,
            temperature=0.2,
        )
    except llm_client.LLMError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    base = ensure_item_ids(data)
    effective_prep = (
        mode_parity.preserve_prep_task_metadata(base.prep_tasks, envelope.prep_tasks)
        if envelope.prep_tasks
        else base.prep_tasks
    )
    merged_steps = _merge_bowl_annotated_steps(base.steps, envelope.steps, set(get_bowl_letter_map(effective_prep).values()))
    candidate = base.model_copy(
        update={
            "prep_tasks": effective_prep,
            "steps": merged_steps if merged_steps is not None else base.steps,
            "cookbook_steps": (
                mode_parity.preserve_step_ids(base.cookbook_steps, envelope.cookbook_steps)
                if envelope.cookbook_steps
                else base.cookbook_steps
            ),
            "mode_sync_stale": "",
        }
    )
    reconciled, parity_verified, parity_notes = await mode_parity.verify_and_reconcile_modes(
        llm_cfg, candidate, original_source=recipe_md, authoritative="both"
    )
    return MiseEnPlaceGenerateResponse(
        prep_tasks=reconciled.prep_tasks,
        steps=reconciled.steps if (merged_steps is not None or reconciled.steps != base.steps) else None,
        cookbook_steps=reconciled.cookbook_steps if (envelope.cookbook_steps or reconciled.cookbook_steps) else None,
        parity_verified=parity_verified,
        parity_notes=parity_notes,
    )
