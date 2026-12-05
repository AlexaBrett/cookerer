from __future__ import annotations

import json

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import StreamingResponse
from sqlalchemy.orm import Session, selectinload

import app.db as db_module
from app.config import get_effective_ollama_config
from app.db import get_db
from app.models import ChatMessage, Recipe
from app.schemas import ChatHistoryOut, ChatMessageOut, ChatRequest
from app.services import ollama_client
from app.services.context_builder import build_recipe_system_prompt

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
    active = ver_by_id.get(version_id or recipe.current_version_id or "") or versions[-1]
    system_prompt, summary = build_recipe_system_prompt(recipe, versions, recipe.notes, active)
    return recipe, active, system_prompt, summary


@router.get("", response_model=ChatHistoryOut)
def get_chat_history(recipe_id: str, version_id: str | None = None, db: Session = Depends(get_db)):
    _, _, _, summary = _load_recipe_context(db, recipe_id, version_id=version_id)
    messages = (
        db.query(ChatMessage)
        .filter(ChatMessage.recipe_id == recipe_id)
        .order_by(ChatMessage.created_at.asc())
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
async def send_chat_message(recipe_id: str, payload: ChatRequest, db: Session = Depends(get_db)):
    recipe, active_ver, system_prompt, summary = _load_recipe_context(
        db, recipe_id, version_id=payload.version_id
    )
    base_url, model = get_effective_ollama_config(db)

    # Persist user turn immediately
    user_msg = ChatMessage(
        recipe_id=recipe.id,
        version_id=active_ver.id,
        role="user",
        content=payload.message.strip(),
        model_used=model,
    )
    db.add(user_msg)
    db.commit()
    db.refresh(user_msg)

    # Load last 20 turns for Ollama context
    recent_turns = (
        db.query(ChatMessage)
        .filter(ChatMessage.recipe_id == recipe.id)
        .order_by(ChatMessage.created_at.desc())
        .limit(20)
        .all()
    )
    recent_turns.reverse()

    ollama_messages = [{"role": "system", "content": system_prompt}] + [
        {"role": m.role, "content": m.content} for m in recent_turns
    ]

    user_msg_out = _to_chat_out(user_msg).model_dump(mode="json")
    active_ver_id = active_ver.id
    recipe_id_val = recipe.id

    async def event_stream():
        # Notify frontend of persisted user message & context stats
        yield f"data: {json.dumps({'type': 'start', 'user_message': user_msg_out, 'context_summary': summary.model_dump()})}\n\n"

        collected: list[str] = []
        try:
            async for token in ollama_client.chat_stream(
                base_url=base_url,
                model=model,
                messages=ollama_messages,
            ):
                collected.append(token)
                yield f"data: {json.dumps({'type': 'token', 'token': token})}\n\n"
        except ollama_client.OllamaError as exc:
            yield f"data: {json.dumps({'type': 'error', 'error': str(exc)})}\n\n"
            return

        full_reply = "".join(collected).strip()
        # Use a dedicated short-lived session to persist assistant message cleanly after streaming
        save_db = db_module.SessionLocal()
        try:
            assistant_msg = ChatMessage(
                recipe_id=recipe_id_val,
                version_id=active_ver_id,
                role="assistant",
                content=full_reply,
                model_used=model,
            )
            save_db.add(assistant_msg)
            save_db.commit()
            save_db.refresh(assistant_msg)
            assistant_out = _to_chat_out(assistant_msg).model_dump(mode="json")
        finally:
            save_db.close()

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
