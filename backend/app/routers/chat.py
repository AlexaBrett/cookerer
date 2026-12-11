from __future__ import annotations

import asyncio
import json
import uuid
from collections.abc import Awaitable, Callable

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import StreamingResponse
from sqlalchemy.orm import Session

import app.db as db_module
from app.config import LLMConfig, get_effective_llm_config
from app.db import get_db
from app.models import ChatMessage, Recipe, utcnow
from app.routers.recipes import load_recipe_and_version
from app.schemas import (
    ChatHistoryOut,
    ChatMessageOut,
    ChatRequest,
    RecipeData,
    UpdateChatRequest,
    ensure_item_ids,
)
from app.services import llm_client
from app.services.context_builder import (
    build_chat_draft_action_instructions,
    build_recipe_system_prompt,
    format_recipe_markdown,
)
from app.services.diff_engine import compute_recipe_diff, format_diff_for_llm

router = APIRouter(prefix="/recipes/{recipe_id}/chat", tags=["chat"])

_SSE_HEADERS = {
    "Cache-Control": "no-cache",
    "Connection": "keep-alive",
    "X-Accel-Buffering": "no",
}


def _to_chat_out(msg: ChatMessage) -> ChatMessageOut:
    return ChatMessageOut(
        id=msg.id,
        recipe_id=msg.recipe_id,
        version_id=msg.version_id,
        role="assistant" if msg.role == "assistant" else "user",
        content=msg.content,
        model_used=msg.model_used,
        created_at=msg.created_at,
    )


def _append_draft_context(system_prompt: str, active_ver, draft_data: RecipeData | None) -> str:
    if draft_data is None:
        return system_prompt
    clean_draft = ensure_item_ids(draft_data)
    draft_diff = compute_recipe_diff(RecipeData.model_validate(active_ver.data_json), clean_draft)
    if draft_diff.has_changes:
        return (
            system_prompt
            + "\n\n## Unsaved Working Draft (User is updating this recipe right now)\n"
            "The user is editing an unsaved draft of the next version in the Update Recipe editor.\n"
            f"{format_diff_for_llm(draft_diff, from_label=f'v{active_ver.version_number}', to_label='Working Draft')}\n\n"
            f"Current working draft contents:\n{format_recipe_markdown(clean_draft, active_ver.version_number, 'Working Draft')}\n"
            "When answering, account for these unsaved draft edits (not just the saved base version)."
        )
    return (
        system_prompt
        + f"\n\n## Update Mode\nThe user is on the Update Recipe page preparing a new version from "
        f"v{active_ver.version_number} (no unsaved edits yet)."
    )


def _prepare_turn(recipe_id: str, payload: ChatRequest, *, isolated: bool):
    with db_module.db_session() as db:
        recipe, versions, active_ver = load_recipe_and_version(
            db, recipe_id, payload.version_id, include_notes=True
        )
        system_prompt, summary = build_recipe_system_prompt(recipe, versions, recipe.notes, active_ver)
        system_prompt = _append_draft_context(system_prompt, active_ver, payload.draft_data)
        system_prompt += build_chat_draft_action_instructions(
            in_update_mode=isolated or (payload.draft_data is not None)
        )
        llm_cfg = get_effective_llm_config(db)
        model = llm_cfg.active_model
        user_text = payload.message.strip()

        if isolated:
            history = payload.history[-20:] if isinstance(payload, UpdateChatRequest) else []
            user_out = ChatMessageOut(
                id=f"update-user-{uuid.uuid4().hex}",
                recipe_id=recipe.id,
                version_id=active_ver.id,
                role="user",
                content=user_text,
                model_used=model,
                created_at=utcnow(),
            )
            messages = (
                [{"role": "system", "content": system_prompt}]
                + [{"role": t.role, "content": t.content} for t in history]
                + [{"role": "user", "content": user_text}]
            )
        else:
            user_msg = ChatMessage(
                recipe_id=recipe.id, version_id=active_ver.id, role="user", content=user_text, model_used=model
            )
            db.add(user_msg)
            db.commit()
            db.refresh(user_msg)
            user_out = _to_chat_out(user_msg)
            recent = list(
                reversed(
                    db.query(ChatMessage)
                    .filter(ChatMessage.recipe_id == recipe.id)
                    .order_by(ChatMessage.created_at.desc(), ChatMessage.id.desc())
                    .limit(20)
                    .all()
                )
            )
            messages = [{"role": "system", "content": system_prompt}] + [
                {"role": m.role, "content": m.content} for m in recent
            ]

        return (
            llm_cfg,
            model,
            recipe.id,
            active_ver.id,
            messages,
            user_out.model_dump(mode="json"),
            summary.model_dump(),
        )


def _persist_assistant_turn(recipe_id: str, version_id: str, content: str, model: str) -> dict:
    with db_module.db_session() as db:
        try:
            msg = ChatMessage(
                recipe_id=recipe_id, version_id=version_id, role="assistant", content=content, model_used=model
            )
            db.add(msg)
            db.commit()
            db.refresh(msg)
            return _to_chat_out(msg).model_dump(mode="json")
        except Exception:
            db.rollback()
            raise


def _sse_event(payload: dict) -> str:
    return f"data: {json.dumps(payload)}\n\n"


def _stream_chat_response(
    llm_cfg: LLMConfig,
    chat_messages: list[dict[str, str]],
    user_msg_out: dict,
    summary_dict: dict,
    finalize_reply: Callable[[str], Awaitable[dict]],
) -> StreamingResponse:
    async def event_stream():
        yield _sse_event({"type": "start", "user_message": user_msg_out, "context_summary": summary_dict})
        collected: list[str] = []
        try:
            async for token in llm_client.chat_stream(config=llm_cfg, messages=chat_messages):
                collected.append(token)
                yield _sse_event({"type": "token", "token": token})
        except llm_client.LLMError as exc:
            yield _sse_event({"type": "error", "error": str(exc)})
            return
        except Exception as exc:
            yield _sse_event({"type": "error", "error": f"Unexpected stream error: {type(exc).__name__}"})
            return

        full_reply = "".join(collected).strip()
        if not full_reply:
            yield _sse_event({"type": "error", "error": "AI provider returned an empty reply."})
            return

        try:
            assistant_out = await finalize_reply(full_reply)
        except Exception as exc:
            yield _sse_event({"type": "error", "error": f"Failed to save reply: {type(exc).__name__}"})
            return

        yield _sse_event({"type": "done", "assistant_message": assistant_out})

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
    llm_cfg, model, rid, vid, messages, user_out, summary = await asyncio.to_thread(
        _prepare_turn, recipe_id, payload, isolated=False
    )
    return _stream_chat_response(
        llm_cfg,
        messages,
        user_out,
        summary,
        lambda reply: asyncio.to_thread(_persist_assistant_turn, rid, vid, reply, model),
    )


@router.post("/update")
async def send_update_chat_message(recipe_id: str, payload: UpdateChatRequest):
    """Stream an isolated Update Studio chat turn without reading/writing recipe cooking chat history."""
    llm_cfg, model, rid, vid, messages, user_out, summary = await asyncio.to_thread(
        _prepare_turn, recipe_id, payload, isolated=True
    )

    async def _ephemeral_reply(reply: str) -> dict:
        return ChatMessageOut(
            id=f"update-assistant-{uuid.uuid4().hex}",
            recipe_id=rid,
            version_id=vid,
            role="assistant",
            content=reply,
            model_used=model,
            created_at=utcnow(),
        ).model_dump(mode="json")

    return _stream_chat_response(llm_cfg, messages, user_out, summary, _ephemeral_reply)
