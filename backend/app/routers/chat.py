from __future__ import annotations

import asyncio
import json
import uuid

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import StreamingResponse
from sqlalchemy.orm import Session, selectinload

import app.db as db_module
from app.config import get_effective_llm_config
from app.db import get_db
from app.models import ChatMessage, Recipe, utcnow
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


def _load_recipe_context(db: Session, recipe_id: str, version_id: str | None = None):
    recipe = (
        db.query(Recipe)
        .options(selectinload(Recipe.versions), selectinload(Recipe.notes))
        .filter(Recipe.id == recipe_id)
        .first()
    )
    if not recipe:
        raise HTTPException(status_code=404, detail="Recipe not found.")
    versions = sorted(recipe.versions, key=lambda v: v.version_number)
    if not versions:
        raise HTTPException(status_code=400, detail="Recipe has no versions.")

    ver_by_id = {v.id: v for v in versions}
    if version_id is not None:
        active = ver_by_id.get(version_id)
        if not active:
            raise HTTPException(status_code=404, detail="Recipe version not found.")
    else:
        active = ver_by_id.get(recipe.current_version_id or "") or versions[-1]

    system_prompt, summary = build_recipe_system_prompt(recipe, versions, recipe.notes, active)
    return recipe, active, system_prompt, summary


def _append_draft_context(system_prompt: str, active_ver, draft_data: RecipeData | None) -> str:
    if draft_data is None:
        return system_prompt
    base_data = RecipeData.model_validate(active_ver.data_json)
    clean_draft = ensure_item_ids(draft_data)
    draft_diff = compute_recipe_diff(base_data, clean_draft)
    if draft_diff.has_changes:
        diff_txt = format_diff_for_llm(
            draft_diff,
            from_label=f"v{active_ver.version_number}",
            to_label="Working Draft",
        )
        draft_md = format_recipe_markdown(
            clean_draft, active_ver.version_number, "Working Draft"
        )
        return (
            system_prompt
            + "\n\n## Unsaved Working Draft (User is updating this recipe right now)\n"
            "The user is editing an unsaved draft of the next version in the Update Recipe editor.\n"
            f"{diff_txt}\n\n"
            "Current working draft contents:\n"
            f"{draft_md}\n"
            "When answering, account for these unsaved draft edits (not just the saved base version)."
        )
    return (
        system_prompt
        + f"\n\n## Update Mode\n"
        f"The user is currently on the Update Recipe page preparing a new version from "
        f"v{active_ver.version_number} (no unsaved edits yet)."
    )


def _prepare_chat_turn(recipe_id: str, payload: ChatRequest):
    db = db_module.SessionLocal()
    try:
        recipe, active_ver, system_prompt, summary = _load_recipe_context(
            db, recipe_id, version_id=payload.version_id
        )
        system_prompt = _append_draft_context(system_prompt, active_ver, payload.draft_data)
        system_prompt += build_chat_draft_action_instructions(
            in_update_mode=payload.draft_data is not None
        )
        llm_cfg = get_effective_llm_config(db)
        active_model = llm_cfg.active_model

        user_msg = ChatMessage(
            recipe_id=recipe.id,
            version_id=active_ver.id,
            role="user",
            content=payload.message.strip(),
            model_used=active_model,
        )
        db.add(user_msg)
        db.commit()
        db.refresh(user_msg)

        recent_turns = (
            db.query(ChatMessage)
            .filter(ChatMessage.recipe_id == recipe.id)
            .order_by(ChatMessage.created_at.desc(), ChatMessage.id.desc())
            .limit(20)
            .all()
        )
        recent_turns.reverse()

        chat_messages = [{"role": "system", "content": system_prompt}] + [
            {"role": m.role, "content": m.content} for m in recent_turns
        ]

        return (
            llm_cfg,
            active_model,
            recipe.id,
            active_ver.id,
            chat_messages,
            _to_chat_out(user_msg).model_dump(mode="json"),
            summary.model_dump(),
        )
    finally:
        db.close()


def _prepare_update_chat_turn(recipe_id: str, payload: UpdateChatRequest):
    """Prepare a stateless Update Studio chat turn completely separate from in-recipe chat history."""
    db = db_module.SessionLocal()
    try:
        recipe, active_ver, system_prompt, summary = _load_recipe_context(
            db, recipe_id, version_id=payload.version_id
        )
        system_prompt = _append_draft_context(system_prompt, active_ver, payload.draft_data)
        system_prompt += build_chat_draft_action_instructions(in_update_mode=True)

        llm_cfg = get_effective_llm_config(db)
        active_model = llm_cfg.active_model
        now = utcnow()
        user_content = payload.message.strip()

        user_msg_out = ChatMessageOut(
            id=f"update-user-{uuid.uuid4().hex}",
            recipe_id=recipe.id,
            version_id=active_ver.id,
            role="user",
            content=user_content,
            model_used=active_model,
            created_at=now,
        )

        recent_history = payload.history[-20:]
        chat_messages = (
            [{"role": "system", "content": system_prompt}]
            + [{"role": t.role, "content": t.content} for t in recent_history]
            + [{"role": "user", "content": user_content}]
        )

        return (
            llm_cfg,
            active_model,
            recipe.id,
            active_ver.id,
            chat_messages,
            user_msg_out.model_dump(mode="json"),
            summary.model_dump(),
        )
    finally:
        db.close()


def _persist_assistant_turn(recipe_id: str, version_id: str, content: str, model: str) -> dict:
    save_db = db_module.SessionLocal()
    try:
        assistant_msg = ChatMessage(
            recipe_id=recipe_id,
            version_id=version_id,
            role="assistant",
            content=content,
            model_used=model,
        )
        save_db.add(assistant_msg)
        save_db.commit()
        save_db.refresh(assistant_msg)
        return _to_chat_out(assistant_msg).model_dump(mode="json")
    except Exception:
        save_db.rollback()
        raise
    finally:
        save_db.close()


@router.get("", response_model=ChatHistoryOut)
def get_chat_history(recipe_id: str, version_id: str | None = None, db: Session = Depends(get_db)):
    _, _, _, summary = _load_recipe_context(db, recipe_id, version_id=version_id)
    messages = (
        db.query(ChatMessage)
        .filter(ChatMessage.recipe_id == recipe_id)
        .order_by(ChatMessage.created_at.asc(), ChatMessage.id.asc())
        .all()
    )
    return ChatHistoryOut(
        messages=[_to_chat_out(m) for m in messages],
        context_summary=summary,
    )


@router.delete("", status_code=204)
def clear_chat_history(recipe_id: str, db: Session = Depends(get_db)):
    recipe = db.get(Recipe, recipe_id)
    if not recipe:
        raise HTTPException(status_code=404, detail="Recipe not found.")
    db.query(ChatMessage).filter(ChatMessage.recipe_id == recipe_id).delete()
    db.commit()


@router.post("")
async def send_chat_message(recipe_id: str, payload: ChatRequest):
    # Offload sync SQLite read/write to a worker thread and close DB before streaming
    (
        llm_cfg,
        model,
        recipe_id_val,
        active_ver_id,
        chat_messages,
        user_msg_out,
        summary_dict,
    ) = await asyncio.to_thread(_prepare_chat_turn, recipe_id, payload)

    async def event_stream():
        yield f"data: {json.dumps({'type': 'start', 'user_message': user_msg_out, 'context_summary': summary_dict})}\n\n"

        collected: list[str] = []
        try:
            async for token in llm_client.chat_stream(
                config=llm_cfg,
                messages=chat_messages,
            ):
                collected.append(token)
                yield f"data: {json.dumps({'type': 'token', 'token': token})}\n\n"
        except llm_client.LLMError as exc:
            yield f"data: {json.dumps({'type': 'error', 'error': str(exc)})}\n\n"
            return
        except Exception as exc:
            yield f"data: {json.dumps({'type': 'error', 'error': f'Unexpected stream error: {type(exc).__name__}'})}\n\n"
            return

        full_reply = "".join(collected).strip()
        if not full_reply:
            yield f"data: {json.dumps({'type': 'error', 'error': 'AI provider returned an empty reply.'})}\n\n"
            return

        try:
            assistant_out = await asyncio.to_thread(
                _persist_assistant_turn, recipe_id_val, active_ver_id, full_reply, model
            )
        except Exception as exc:
            yield f"data: {json.dumps({'type': 'error', 'error': f'Failed to save reply: {type(exc).__name__}'})}\n\n"
            return

        yield f"data: {json.dumps({'type': 'done', 'assistant_message': assistant_out})}\n\n"

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.post("/update")
async def send_update_chat_message(recipe_id: str, payload: UpdateChatRequest):
    """Stream an isolated Update Studio chat turn without reading/writing recipe cooking chat history."""
    (
        llm_cfg,
        model,
        recipe_id_val,
        active_ver_id,
        chat_messages,
        user_msg_out,
        summary_dict,
    ) = await asyncio.to_thread(_prepare_update_chat_turn, recipe_id, payload)

    async def event_stream():
        yield f"data: {json.dumps({'type': 'start', 'user_message': user_msg_out, 'context_summary': summary_dict})}\n\n"

        collected: list[str] = []
        try:
            async for token in llm_client.chat_stream(
                config=llm_cfg,
                messages=chat_messages,
            ):
                collected.append(token)
                yield f"data: {json.dumps({'type': 'token', 'token': token})}\n\n"
        except llm_client.LLMError as exc:
            yield f"data: {json.dumps({'type': 'error', 'error': str(exc)})}\n\n"
            return
        except Exception as exc:
            yield f"data: {json.dumps({'type': 'error', 'error': f'Unexpected stream error: {type(exc).__name__}'})}\n\n"
            return

        full_reply = "".join(collected).strip()
        if not full_reply:
            yield f"data: {json.dumps({'type': 'error', 'error': 'AI provider returned an empty reply.'})}\n\n"
            return

        assistant_out = ChatMessageOut(
            id=f"update-assistant-{uuid.uuid4().hex}",
            recipe_id=recipe_id_val,
            version_id=active_ver_id,
            role="assistant",
            content=full_reply,
            model_used=model,
            created_at=utcnow(),
        ).model_dump(mode="json")

        yield f"data: {json.dumps({'type': 'done', 'assistant_message': assistant_out})}\n\n"

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )
