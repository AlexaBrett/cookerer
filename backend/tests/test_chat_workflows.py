from __future__ import annotations

import json

import httpx
import pytest
from fastapi.testclient import TestClient

from app.config import LLMConfig
from app.models import ChatMessage, Recipe, RecipeVersion
from app.routers import chat as chat_router
from app.schemas import IngredientItem, RecipeData
from app.services import llm_client, ollama_client, openai_compat_client
from app.services.context_builder import strip_chat_action_tags
from tests.conftest import parse_sse_events, sample_recipe_payload as _sample_recipe_payload, seed_recipe


def test_streaming_chat_error_handling_and_draft_version(client: TestClient, monkeypatch):
    r_create = client.post("/api/recipes", json=_sample_recipe_payload())
    recipe_id = r_create.json()["id"]
    v1 = r_create.json()["active_version"]

    client.post(
        f"/api/recipes/{recipe_id}/notes",
        json={"version_id": v1["id"], "content": "Needs lemon zest at the end", "rating": 4},
    )

    captured_messages = []

    async def fake_chat_stream(base_url, model, messages, temperature=0.6):
        captured_messages.extend(messages)
        for tok in ["Great idea! ", "Adding lemon zest ", "brightens the garlic butter."]:
            yield tok

    monkeypatch.setattr(ollama_client, "chat_stream", fake_chat_stream)

    with client.stream(
        "POST",
        f"/api/recipes/{recipe_id}/chat",
        json={"message": "What should I tweak based on my v1 note?"},
    ) as resp:
        assert resp.status_code == 200
        events = parse_sse_events("\n".join(resp.iter_lines()))

    assert any(e["type"] == "start" for e in events)
    tokens = [e["token"] for e in events if e["type"] == "token"]
    assert "".join(tokens) == "Great idea! Adding lemon zest brightens the garlic butter."
    assert any(e["type"] == "done" for e in events)
    assert "Needs lemon zest at the end" in captured_messages[0]["content"]

    # Empty stream must emit SSE error and NOT persist an empty assistant row
    async def empty_stream(base_url, model, messages, temperature=0.6):
        if False:
            yield ""

    monkeypatch.setattr(ollama_client, "chat_stream", empty_stream)
    with client.stream("POST", f"/api/recipes/{recipe_id}/chat", json={"message": "Hello?"}) as resp:
        err_events = parse_sse_events("\n".join(resp.iter_lines()))
    assert any(e["type"] == "error" for e in err_events)
    hist = client.get(f"/api/recipes/{recipe_id}/chat").json()
    assert all(m["content"] != "" for m in hist["messages"])

    # AI Draft Next Version
    async def fake_draft_structured(base_url, model, messages, response_model, temperature=0.2):
        proposed = RecipeData.model_validate(v1["data"])
        proposed.ingredients.append(
            IngredientItem(id="", item="lemon zest", amount="1", unit="tsp", notes="freshly grated")
        )
        return response_model(
            change_summary="Added fresh lemon zest based on v1 cook note",
            proposed_data=proposed,
        )

    monkeypatch.setattr(ollama_client, "chat_structured", fake_draft_structured)

    r_draft = client.post(
        f"/api/recipes/{recipe_id}/versions/draft",
        json={"instruction": "Apply my v1 note"},
    )
    assert r_draft.status_code == 200
    draft = r_draft.json()
    assert draft["base_version_number"] == 1
    assert draft["diff"]["stats"]["ingredients_added"] == 1
    assert "lemon zest" in draft["change_summary"].lower()


@pytest.mark.asyncio
async def test_ollama_chat_stream_error_and_truncation_transport():
    # Mid-stream {"error": ...} raises OllamaError
    def error_handler(_req: httpx.Request) -> httpx.Response:
        body = (
            json.dumps({"message": {"content": "Partial "}, "done": False}) + "\n"
            + json.dumps({"error": "model out of memory"}) + "\n"
        )
        return httpx.Response(200, text=body)

    with pytest.raises(ollama_client.OllamaError, match="out of memory"):
        async for _ in ollama_client.chat_stream(
            "http://192.168.1.50:11434",
            "qwen4:32b",
            [{"role": "user", "content": "hi"}],
            transport=httpx.MockTransport(error_handler),
        ):
            pass

    # Stream ending without done:true raises OllamaError even if tokens were yielded
    def truncated_handler(_req: httpx.Request) -> httpx.Response:
        body = json.dumps({"message": {"content": "Half sentence"}, "done": False}) + "\n"
        return httpx.Response(200, text=body)

    with pytest.raises(ollama_client.OllamaError, match="terminated unexpectedly"):
        async for _ in ollama_client.chat_stream(
            "http://192.168.1.50:11434",
            "qwen4:32b",
            [{"role": "user", "content": "hi"}],
            transport=httpx.MockTransport(truncated_handler),
        ):
            pass


def test_chat_draft_action_tag_prompt_and_stripping(client: TestClient, monkeypatch):
    # Basic, backtick-wrapped, multiline, multiple tags, nested brackets, adjacent inline code,
    # empty tags, and unclosed/truncated trailing tags.
    assert (
        strip_chat_action_tags(
            "Key changes:\n* Sugar: 2 tbsp\n\n[[DRAFT_VERSION: Increase sugar to 2 tbsp]]"
        )
        == "Key changes:\n* Sugar: 2 tbsp"
    )
    assert (
        strip_chat_action_tags("Try this:\n`[[draft_version: Add 45 g ground almonds]]`")
        == "Try this:"
    )
    assert (
        strip_chat_action_tags(
            "Use `180°C`[[DRAFT_VERSION: Bake at 180°C for 20 min]] for crisp edges."
        )
        == "Use `180°C` for crisp edges."
    )
    assert (
        strip_chat_action_tags(
            "Summary:\n[[DRAFT_VERSION: Increase sugar [2 tbsp]\nfor balance]]"
        )
        == "Summary:"
    )
    assert (
        strip_chat_action_tags(
            "Step 1 [[DRAFT_VERSION: First]] and step 2 [[DRAFT_VERSION: Second]]"
        )
        == "Step 1  and step 2"
    )
    assert strip_chat_action_tags("[[DRAFT_VERSION:   ]]") == ""
    assert (
        strip_chat_action_tags("Bump heat to `190°C`[[DRAFT_VERSION: Increase temp to 190°C]")
        == "Bump heat to `190°C`"
    )
    assert (
        strip_chat_action_tags("Cut passata\n[[DRAFT_VERSION: Cut passata to 350 g")
        == "Cut passata"
    )

    created = client.post("/api/recipes", json=_sample_recipe_payload()).json()
    recipe_id = created["id"]
    v1_id = created["active_version"]["id"]
    v1_data = created["active_version"]["data"]

    captured_system_prompts: list[str] = []
    chat_replies = iter(
        [
            "- **Sugar:** 1 tbsp -> 2 tbsp\n\n[[DRAFT_VERSION: Increase sugar to 2 tbsp for a sweeter finish]]",
            "[[DRAFT_VERSION: Add 2 extra cloves of garlic]]",
        ]
    )

    async def fake_chat_stream(base_url, model, messages, temperature=0.6):
        captured_system_prompts.append(messages[0]["content"])
        yield next(chat_replies)

    monkeypatch.setattr(ollama_client, "chat_stream", fake_chat_stream)

    # 1) Recipe detail chat includes Open Update Screen action guidance
    r_detail_chat = client.post(
        f"/api/recipes/{recipe_id}/chat",
        json={"message": "Draft the next version with more sugar", "version_id": v1_id},
    )
    assert r_detail_chat.status_code == 200
    assert "[[DRAFT_VERSION:" in captured_system_prompts[-1]
    assert "Open Update Screen & Draft" in captured_system_prompts[-1]

    # 2) Update page chat switches action guidance to Apply to Draft (and returns a tag-only reply)
    r_update_chat = client.post(
        f"/api/recipes/{recipe_id}/chat",
        json={
            "message": "Also bump garlic",
            "version_id": v1_id,
            "draft_data": v1_data,
        },
    )
    assert r_update_chat.status_code == 200
    assert "[[DRAFT_VERSION:" in captured_system_prompts[-1]
    assert "Apply to Draft" in captured_system_prompts[-1]

    # 3) Draft endpoint strips [[DRAFT_VERSION:...]] from chat history, omits tag-only assistant
    # messages, and does not inject chat action instructions into structured draft system_prompt
    captured_draft_messages: list[dict] = []

    async def fake_draft_structured(base_url, model, messages, response_model, temperature=0.2):
        captured_draft_messages.extend(messages)
        proposed = json.loads(json.dumps(v1_data))
        return response_model(
            change_summary="Increased sugar to 2 tbsp.",
            proposed_data=RecipeData.model_validate(proposed),
        )

    monkeypatch.setattr(ollama_client, "chat_structured", fake_draft_structured)
    r_draft = client.post(
        f"/api/recipes/{recipe_id}/versions/draft",
        json={
            "base_version_id": v1_id,
            "instruction": "Increase sugar to 2 tbsp",
            "include_notes": True,
            "include_chat": True,
        },
    )
    assert r_draft.status_code == 200
    assert "[[DRAFT_VERSION:" not in captured_draft_messages[0]["content"]
    assert "[[DRAFT_VERSION:" not in captured_draft_messages[-1]["content"]
    assert "Sugar:** 1 tbsp -> 2 tbsp" in captured_draft_messages[-1]["content"]
    # Tag-only assistant turn should be omitted rather than leaving an empty "ASSISTANT: " line
    assert "ASSISTANT: \n" not in captured_draft_messages[-1]["content"]
    assert not captured_draft_messages[-1]["content"].rstrip().endswith("ASSISTANT:")


def test_isolated_update_chat_and_incremental_diff(client: TestClient, monkeypatch):
    assert (
        strip_chat_action_tags(
            "Use `180°C`[[DRAFT_VERSION: First]] then `[[APPLY_DRAFT: Second]]`"
        )
        == "Use `180°C` then"
    )

    created = client.post("/api/recipes", json=_sample_recipe_payload()).json()
    recipe_id = created["id"]
    v1_id = created["active_version"]["id"]
    v1_data = created["active_version"]["data"]

    # Seed cooking chat with a message that must NOT leak into Update Chat
    async def fake_cooking_chat(base_url, model, messages, temperature=0.6):
        yield "Cooking chat reply: roast at 200°C."

    monkeypatch.setattr(ollama_client, "chat_stream", fake_cooking_chat)
    r_cook = client.post(
        f"/api/recipes/{recipe_id}/chat",
        json={"message": "Cooking question: how hot?", "version_id": v1_id},
    )
    assert r_cook.status_code == 200
    assert len(client.get(f"/api/recipes/{recipe_id}/chat").json()["messages"]) == 2

    # Working draft already modified servings -> 6
    working_draft = json.loads(json.dumps(v1_data))
    working_draft["servings"] = "6"

    captured_update_chat: list[dict] = []

    async def fake_update_chat(base_url, model, messages, temperature=0.6):
        captured_update_chat.extend(messages)
        yield "Updating the draft now.\n[[APPLY_DRAFT: Bump cook time to 45 min]]"

    monkeypatch.setattr(ollama_client, "chat_stream", fake_update_chat)
    r_upd = client.post(
        f"/api/recipes/{recipe_id}/chat/update",
        json={
            "message": "Update the draft to cook for 45 min",
            "version_id": v1_id,
            "draft_data": working_draft,
            "history": [
                {"role": "assistant", "content": "**Drafted v2 from v1**\nBumped servings to 6."},
            ],
        },
    )
    assert r_upd.status_code == 200
    assert "[[APPLY_DRAFT:" in captured_update_chat[0]["content"]
    assert "Working Draft" in captured_update_chat[0]["content"]
    # Isolated from cooking chat: no cooking chat message in payload, and DB chat_messages untouched
    all_update_text = "\n".join(m["content"] for m in captured_update_chat)
    assert "Cooking question: how hot?" not in all_update_text
    assert "Bumped servings to 6." in all_update_text
    assert len(client.get(f"/api/recipes/{recipe_id}/chat").json()["messages"]) == 2

    # Draft update using chat_history (isolated from DB chat) returns incremental_diff vs working_draft
    captured_draft_msgs: list[dict] = []

    async def fake_draft_structured(base_url, model, messages, response_model, temperature=0.2):
        captured_draft_msgs.extend(messages)
        proposed = json.loads(json.dumps(working_draft))
        proposed["cook_time_minutes"] = 45
        return response_model(
            change_summary="Extended cook time to 45 minutes.",
            proposed_data=RecipeData.model_validate(proposed),
        )

    monkeypatch.setattr(ollama_client, "chat_structured", fake_draft_structured)
    r_draft = client.post(
        f"/api/recipes/{recipe_id}/versions/draft",
        json={
            "base_version_id": v1_id,
            "instruction": "Bump cook time to 45 min",
            "include_notes": True,
            "include_chat": False,
            "draft_data": working_draft,
            "chat_history": [
                {"role": "assistant", "content": "Bumped servings to 6. [[APPLY_DRAFT: old]]"},
                {"role": "user", "content": "Update the draft to cook for 45 min"},
            ],
        },
    )
    assert r_draft.status_code == 200
    body = r_draft.json()
    # Cumulative diff vs v1 includes BOTH servings and cook_time_minutes
    assert {m["field"] for m in body["diff"]["metadata"]} == {"servings", "cook_time_minutes"}
    # Incremental diff vs working_draft includes ONLY cook_time_minutes
    assert body["incremental_diff"] is not None
    assert {m["field"] for m in body["incremental_diff"]["metadata"]} == {"cook_time_minutes"}
    # Draft prompt saw Update Chat history (tag-stripped) and NOT cooking chat
    assert "Bumped servings to 6." in captured_draft_msgs[-1]["content"]
    assert "[[APPLY_DRAFT:" not in captured_draft_msgs[-1]["content"]
    assert "Cooking question: how hot?" not in captured_draft_msgs[-1]["content"]


def test_chat_history_strips_action_tags_and_skips_tag_only_assistant_turns(client: TestClient, monkeypatch):
    created = client.post("/api/recipes", json=_sample_recipe_payload()).json()
    rid = created["id"]
    vid = created["active_version"]["id"]

    seen_histories: list[list[dict[str, str]]] = []
    replies = iter([
        "Add extra garlic! [[DRAFT_VERSION: Add 2 extra cloves of garlic]]",
        "[[DRAFT_VERSION: Switch to rigatoni]]",
        "All set!",
    ])

    async def fake_stream(config, messages, temperature=0.6):
        seen_histories.append([m for m in messages if m["role"] != "system"])
        yield next(replies)

    monkeypatch.setattr(llm_client, "chat_stream", fake_stream)

    assert client.post(f"/api/recipes/{rid}/chat", json={"message": "More garlic?", "version_id": vid}).status_code == 200
    assert client.post(f"/api/recipes/{rid}/chat", json={"message": "Pasta swap?", "version_id": vid}).status_code == 200
    assert client.post(f"/api/recipes/{rid}/chat", json={"message": "Ready?", "version_id": vid}).status_code == 200

    # Turn 3 must receive cleaned text from Turn 1 and completely omit Turn 2's tag-only assistant turn
    turn3_history = seen_histories[2]
    assert all("[[DRAFT_VERSION:" not in m["content"] for m in turn3_history)
    assistant_turns = [m["content"] for m in turn3_history if m["role"] == "assistant"]
    assert assistant_turns == ["Add extra garlic!"]


def test_chat_atomic_persistence_rollback_and_midstream_deleted_version(
    client_with_session, monkeypatch: pytest.MonkeyPatch
):
    tc, SessionLocal = client_with_session
    rid, vid = seed_recipe(tc)

    async def failing_stream(**_kwargs):
        raise llm_client.LLMError("Provider offline")
        yield ""  # pragma: no cover

    monkeypatch.setattr(llm_client, "chat_stream", failing_stream)
    resp = tc.post(f"/api/recipes/{rid}/chat", json={"message": "Any tips?", "version_id": vid})
    assert resp.status_code == 200
    assert "Provider offline" in resp.text
    with SessionLocal() as db:
        assert db.query(ChatMessage).filter(ChatMessage.recipe_id == rid).count() == 0

    async def ok_stream(**_kwargs):
        yield "Add a pinch of sugar."

    monkeypatch.setattr(llm_client, "chat_stream", ok_stream)
    ok_resp = tc.post(f"/api/recipes/{rid}/chat", json={"message": "Balance acidity?", "version_id": ""})
    assert ok_resp.status_code == 200
    assert "Add a pinch of sugar." in ok_resp.text
    with SessionLocal() as db:
        msgs = (
            db.query(ChatMessage)
            .filter(ChatMessage.recipe_id == rid)
            .order_by(ChatMessage.created_at.asc())
            .all()
        )
        assert [m.role for m in msgs] == ["user", "assistant"]
        assert msgs[1].created_at > msgs[0].created_at

    # Mid-stream deleted version falls back to version_id=None instead of FK IntegrityError
    v2 = tc.post(
        f"/api/recipes/{rid}/versions",
        json={"data": {"title": "Tomato Soup v2", "ingredients": [], "steps": [{"text": "Boil"}]}, "change_summary": "v2"},
    )
    assert v2.status_code == 201
    v2_id = v2.json()["id"]

    async def delete_v2_mid_stream(**_kwargs):
        with SessionLocal() as db:
            rec = db.get(Recipe, rid)
            if rec:
                rec.current_version_id = vid
            v2_obj = db.get(RecipeVersion, v2_id)
            if v2_obj:
                db.delete(v2_obj)
            db.commit()
        yield "Still saved cleanly."

    monkeypatch.setattr(llm_client, "chat_stream", delete_v2_mid_stream)
    res_del = tc.post(f"/api/recipes/{rid}/chat", json={"message": "Still ok?", "version_id": v2_id})
    assert res_del.status_code == 200
    assert "Still saved cleanly." in res_del.text
    assert '"type": "done"' in res_del.text
    with SessionLocal() as db:
        msgs = (
            db.query(ChatMessage)
            .filter(ChatMessage.recipe_id == rid)
            .order_by(ChatMessage.created_at.asc())
            .all()
        )
        assert [m.role for m in msgs[-2:]] == ["user", "assistant"]
        assert all(m.version_id is None for m in msgs[-2:])


@pytest.mark.asyncio
async def test_streaming_clients_and_chat_router_close_transports_immediately_with_aclosing(monkeypatch):
    class _TrackingSSETransport(httpx.AsyncBaseTransport):
        def __init__(self, body: bytes):
            self._body = body
            self.closed = 0

        async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
            return httpx.Response(200, content=self._body, headers={"content-type": "text/event-stream"})

        async def aclose(self) -> None:
            self.closed += 1

    # 1. OpenAI-compatible [DONE] must close httpx.AsyncClient immediately (no GC wait)
    ok_body = (
        b'data: {"choices":[{"delta":{"content":"Hello"}}]}\n\n'
        b'data: [DONE]\n\n'
    )
    t_done = _TrackingSSETransport(ok_body)
    tokens = [
        tok
        async for tok in openai_compat_client.chat_stream(
            "http://127.0.0.1:8080/v1", "sk-test", "gpt-4o-mini", [{"role": "user", "content": "hi"}], transport=t_done
        )
    ]
    assert tokens == ["Hello"]
    assert t_done.closed == 1

    # 2. Mid-stream provider error must also close transport immediately
    err_body = (
        b'data: {"choices":[{"delta":{"content":"Partial"}}]}\n\n'
        b'data: {"error":{"message":"rate limit"}}\n\n'
    )
    t_err = _TrackingSSETransport(err_body)
    with pytest.raises(openai_compat_client.OpenAICompatError, match="rate limit"):
        async for _ in openai_compat_client.chat_stream(
            "http://127.0.0.1:8080/v1", "sk-test", "gpt-4o-mini", [{"role": "user", "content": "hi"}], transport=t_err
        ):
            pass
    assert t_err.closed == 1

    # 3. Client disconnect mid-SSE in routers/chat.py closes upstream provider stream & transport immediately
    disconnect_body = (
        b'data: {"choices":[{"delta":{"content":"Token 1"}}]}\n\n'
        b'data: {"choices":[{"delta":{"content":"Token 2"}}]}\n\n'
        b'data: [DONE]\n\n'
    )
    t_disc = _TrackingSSETransport(disconnect_body)
    real_stream = openai_compat_client.chat_stream

    def bound_stream(base_url, api_key, model, messages, temperature=0.6):
        return real_stream(base_url, api_key, model, messages, temperature=temperature, transport=t_disc)

    monkeypatch.setattr(openai_compat_client, "chat_stream", bound_stream)
    cfg = LLMConfig(
        provider="openai_compatible",
        ollama_base_url="http://localhost:11434",
        ollama_model="qwen",
        openai_base_url="http://127.0.0.1:8080/v1",
        openai_api_key="sk-test",
        openai_model="gpt-4o-mini",
    )

    async def fake_finalize(_reply: str) -> dict:
        return {"id": "a1", "role": "assistant", "content": _reply}

    resp = chat_router._stream_chat_response(
        cfg,
        [{"role": "user", "content": "hi"}],
        {"id": "u1", "role": "user", "content": "hi"},
        {"active_version_number": 1},
        fake_finalize,
    )
    it = resp.body_iterator
    first = await anext(it)
    assert '"type": "start"' in first
    second = await anext(it)
    assert '"type": "token"' in second
    await it.aclose()
    assert t_disc.closed == 1
