from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import StreamingResponse
from sqlalchemy.orm import Session

import app.db as db_module
from app.config import LLMConfig, get_effective_llm_config, settings
from app.db import get_db
from app.models import ChatMessage, Recipe, RecipeVersion, new_id, utcnow
from app.schemas import ChatHistoryOut, ChatMessageOut, ChatRequest, RecipeData, UpdateChatRequest
from app.services import chat_url_context, llm_client
from app.services.context_builder import (
    build_chat_draft_action_instructions,
    build_recipe_system_prompt,
    format_cook_context_block,
    format_recipe_markdown,
    strip_chat_action_tags,
)
from app.services.diff_engine import compute_recipe_diff, format_diff_for_llm
from app.services.kitchen_math import compute_verified_kitchen_math, format_live_scale_context
from app.services.prep_planner import ensure_item_ids
from app.services.recipe_repo import load_recipe_and_version

router = APIRouter(prefix="/recipes/{recipe_id}/chat", tags=["chat"])
logger = logging.getLogger(__name__)
_SSE_HEADERS = {"Cache-Control": "no-cache", "Connection": "keep-alive", "X-Accel-Buffering": "no"}


def _to_chat_out(msg: ChatMessage) -> ChatMessageOut:
    return ChatMessageOut(
        id=msg.id, recipe_id=msg.recipe_id, version_id=msg.version_id,
        role="assistant" if msg.role == "assistant" else "user",
        content=msg.content, model_used=msg.model_used, created_at=msg.created_at,
    )


def _ephemeral_chat_out(
    recipe_id: str, version_id: str, role: Literal["user", "assistant"], content: str, model: str
) -> dict:
    return ChatMessageOut(
        id=f"update-{role}-{uuid.uuid4().hex}", recipe_id=recipe_id, version_id=version_id,
        role=role, content=content, model_used=model, created_at=utcnow(),
    ).model_dump(mode="json")


def _append_draft_context(
    system_prompt: str, active_ver, base_data: RecipeData, clean_draft: RecipeData | None
) -> str:
    if clean_draft is None:
        return system_prompt
    draft_diff = compute_recipe_diff(base_data, clean_draft)
    if draft_diff.has_changes:
        return (
            f"{system_prompt}\n\n## Unsaved Working Draft (User is updating this recipe right now)\n"
            "The user is editing an unsaved draft of the next version in the Update Recipe editor.\n"
            f"{format_diff_for_llm(draft_diff, from_label=f'v{active_ver.version_number}', to_label='Working Draft')}\n\n"
            f"Current working draft contents:\n{format_recipe_markdown(clean_draft, active_ver.version_number, 'Working Draft')}\n"
            "When answering, account for these unsaved draft edits (not just the saved base version)."
        )
    return (
        f"{system_prompt}\n\n## Update Mode\nThe user is on the Update Recipe page preparing a new version from "
        f"v{active_ver.version_number} (no unsaved edits yet)."
    )


@dataclass(frozen=True)
class _PreparedTurn:
    llm_cfg: LLMConfig
    model: str
    recipe_id: str
    version_id: str
    messages: list[dict[str, str]]
    user_out: dict
    summary: dict
    user_text: str
    user_msg_id: str = ""
    user_created_at: datetime = field(default_factory=utcnow)


def _clean_history_turns(turns) -> list[dict[str, str]]:
    out: list[dict[str, str]] = []
    for t in turns:
        cleaned = strip_chat_action_tags(t.content) if t.role == "assistant" else t.content.strip()
        if cleaned:
            out.append({"role": t.role, "content": cleaned})
    return out


def _prepare_turn(recipe_id: str, payload: ChatRequest, *, isolated: bool) -> _PreparedTurn:
    with db_module.db_session() as db:
        recipe, versions, active_ver = load_recipe_and_version(db, recipe_id, payload.version_id, include_notes=True)
        base_data = RecipeData.model_validate(active_ver.data_json)
        clean_draft = ensure_item_ids(payload.draft_data) if payload.draft_data is not None else None
        system_prompt, summary = build_recipe_system_prompt(
            recipe, versions, recipe.notes, active_ver, active_data=base_data
        )
        system_prompt = _append_draft_context(system_prompt, active_ver, base_data, clean_draft)
        user_text = payload.message.strip()
        active_recipe_data = clean_draft if clean_draft is not None else base_data
        if not isolated:
            system_prompt += format_cook_context_block(payload.cook_context)
            system_prompt += format_live_scale_context(active_recipe_data, payload.scale_factor)
        system_prompt += compute_verified_kitchen_math(
            user_text,
            active_recipe_data,
            active_scale_factor=None if isolated else payload.scale_factor,
        )
        system_prompt += build_chat_draft_action_instructions(in_update_mode=isolated or (clean_draft is not None))
        llm_cfg = get_effective_llm_config(db)
        model = llm_cfg.active_model

        if isolated:
            history = payload.history[-20:] if isinstance(payload, UpdateChatRequest) else []
            user_out = _ephemeral_chat_out(recipe.id, active_ver.id, "user", user_text, model)
            messages = [
                {"role": "system", "content": system_prompt},
                *_clean_history_turns(history),
                {"role": "user", "content": user_text},
            ]
            return _PreparedTurn(
                llm_cfg=llm_cfg, model=model, recipe_id=recipe.id, version_id=active_ver.id,
                messages=messages, user_out=user_out, summary=summary.model_dump(), user_text=user_text,
            )

        user_msg_id = new_id()
        user_created_at = utcnow()
        user_out = ChatMessageOut(
            id=user_msg_id, recipe_id=recipe.id, version_id=active_ver.id,
            role="user", content=user_text, model_used=model, created_at=user_created_at,
        ).model_dump(mode="json")
        recent = list(reversed(
            db.query(ChatMessage)
            .filter(ChatMessage.recipe_id == recipe.id)
            .order_by(ChatMessage.created_at.desc(), ChatMessage.id.desc())
            .limit(19)
            .all()
        ))
        messages = [
            {"role": "system", "content": system_prompt},
            *_clean_history_turns(recent),
            {"role": "user", "content": user_text},
        ]
        return _PreparedTurn(
            llm_cfg=llm_cfg, model=model, recipe_id=recipe.id, version_id=active_ver.id,
            messages=messages, user_out=user_out, summary=summary.model_dump(),
            user_text=user_text, user_msg_id=user_msg_id, user_created_at=user_created_at,
        )


def _persist_chat_turn(
    recipe_id: str,
    version_id: str,
    user_msg_id: str,
    user_text: str,
    user_created_at: datetime,
    assistant_content: str,
    model: str,
) -> dict:
    """Persist the user and assistant messages atomically once streaming succeeds."""
    with db_module.db_session() as db:
        resolved_version_id = version_id if (version_id and db.get(RecipeVersion, version_id)) else None
        user_msg = ChatMessage(
            id=user_msg_id, recipe_id=recipe_id, version_id=resolved_version_id,
            role="user", content=user_text, model_used=model, created_at=user_created_at,
        )
        assistant_created_at = max(utcnow(), user_created_at + timedelta(microseconds=1))
        assistant_msg = ChatMessage(
            recipe_id=recipe_id, version_id=resolved_version_id,
            role="assistant", content=assistant_content, model_used=model, created_at=assistant_created_at,
        )
        db.add_all([user_msg, assistant_msg])
        db.commit()
        db.refresh(assistant_msg)
        return _to_chat_out(assistant_msg).model_dump(mode="json")


def _sse(payload: dict) -> str:
    return f"data: {json.dumps(payload)}\n\n"


def _format_stream_item(item: str | llm_client.ThoughtDelta, collected: list[str]) -> str | None:
    if isinstance(item, llm_client.ThoughtDelta):
        return _sse({"type": "thought", "thought": item.text}) if item.text else None
    collected.append(item)
    return _sse({"type": "token", "token": item})


def _stream_chat_response(
    llm_cfg: LLMConfig,
    chat_messages: list[dict[str, str]],
    user_msg_out: dict,
    summary_dict: dict,
    finalize_reply: Callable[[str], Awaitable[dict]],
    *,
    user_text: str = "",
    finalize_error: str = "Failed to save chat reply.",
) -> StreamingResponse:
    async def event_stream():
        yield _sse({"type": "start", "user_message": user_msg_out, "context_summary": summary_dict})
        collected: list[str] = []
        try:
            detected_urls, total_urls = chat_url_context.extract_urls_with_total(user_text)
            if detected_urls:
                status_msg = (
                    f"Reading {len(detected_urls)} linked recipes..."
                    if len(detected_urls) > 1
                    else "Reading linked recipe..."
                )
                yield _sse({"type": "status", "status": status_msg})
                url_block = await chat_url_context.fetch_referenced_urls_context(
                    detected_urls,
                    total_urls_found=total_urls,
                    cookies_path=settings.ytdlp_cookies_path,
                )
                if url_block and chat_messages and chat_messages[0].get("role") == "system":
                    chat_messages[0]["content"] += url_block
                yield _sse({"type": "status", "status": ""})
            async with contextlib.aclosing(llm_client.chat_stream(config=llm_cfg, messages=chat_messages)) as items:
                async for item in items:
                    if (frame := _format_stream_item(item, collected)) is not None:
                        yield frame
        except llm_client.LLMError as exc:
            yield _sse({"type": "error", "error": str(exc)})
            return
        except Exception:
            logger.exception("Unexpected error during chat stream")
            yield _sse({"type": "error", "error": "Unexpected error while streaming reply."})
            return

        if not (full_reply := "".join(collected).strip()):
            yield _sse({"type": "error", "error": "AI provider returned an empty reply."})
            return
        try:
            assistant_out = await finalize_reply(full_reply)
        except Exception:
            logger.exception("Failed to finalize chat reply")
            yield _sse({"type": "error", "error": finalize_error})
            return
        yield _sse({"type": "done", "assistant_message": assistant_out})

    return StreamingResponse(event_stream(), media_type="text/event-stream", headers=_SSE_HEADERS)


@router.get("", response_model=ChatHistoryOut)
def get_chat_history(recipe_id: str, version_id: str | None = None, db: Session = Depends(get_db)):
    recipe, versions, active = load_recipe_and_version(db, recipe_id, version_id, include_notes=True)
    _, summary = build_recipe_system_prompt(recipe, versions, recipe.notes, active)
    messages = (
        db.query(ChatMessage)
        .filter(ChatMessage.recipe_id == recipe_id)
        .order_by(ChatMessage.created_at.asc(), ChatMessage.id.asc())
        .all()
    )
    return ChatHistoryOut(messages=[_to_chat_out(m) for m in messages], context_summary=summary)


@router.delete("", status_code=204)
def clear_chat_history(recipe_id: str, db: Session = Depends(get_db)):
    if not db.get(Recipe, recipe_id):
        raise HTTPException(status_code=404, detail="Recipe not found.")
    db.query(ChatMessage).filter(ChatMessage.recipe_id == recipe_id).delete()
    db.commit()


@router.post("")
async def send_chat_message(recipe_id: str, payload: ChatRequest):
    turn = await asyncio.to_thread(_prepare_turn, recipe_id, payload, isolated=False)
    return _stream_chat_response(
        turn.llm_cfg, turn.messages, turn.user_out, turn.summary,
        lambda reply: asyncio.to_thread(
            _persist_chat_turn,
            turn.recipe_id, turn.version_id, turn.user_msg_id, turn.user_text, turn.user_created_at, reply, turn.model,
        ),
        user_text=turn.user_text,
    )


@router.post("/update")
async def send_update_chat_message(recipe_id: str, payload: UpdateChatRequest):
    """Stream an isolated Update Studio chat turn without reading/writing recipe cooking chat history."""
    turn = await asyncio.to_thread(_prepare_turn, recipe_id, payload, isolated=True)

    async def _ephemeral_reply(reply: str) -> dict:
        return _ephemeral_chat_out(turn.recipe_id, turn.version_id, "assistant", reply, turn.model)

    return _stream_chat_response(
        turn.llm_cfg, turn.messages, turn.user_out, turn.summary, _ephemeral_reply,
        user_text=turn.user_text,
        finalize_error="Failed to finalize chat reply.",
    )
