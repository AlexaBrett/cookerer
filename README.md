# Cookerer

A self-hosted AI cooking lab with versioned recipes, word-level diffs, lettered prep bowls, Cookbook prose mode, and social Reels/blog import — packaged as a **single Unraid-friendly Docker container** (Vite + React + TypeScript frontend + Python FastAPI backend + SQLite).

Works with local LLMs (**Ollama**, **LM Studio**, **vLLM**, **llama.cpp**) and cloud APIs (**Google Gemini**, **Anthropic Claude**, **OpenAI**, **OpenRouter**, **Groq**, **DeepSeek**, **Mistral**, **xAI**), all switchable live in **Settings** without restarting.

## Features

* **Paste-Anything, Blog & Social Reels Ingestion:** Paste messy captions, scrape food blogs (with automatic cover photo extraction), or share **Instagram Reels / TikTok / YouTube Shorts** directly from your phone. Pulls captions via `yt-dlp`, transcribes spoken audio via an optional Whisper server or Gemini's native audio input, and extracts structured ingredients, steps, timers, and prep tasks.
* **Dual Cooking Views (Prepare First & Cookbook Mode):** Toggle cleanly between **Prepare First** (color-coded lettered prep bowls like `(Bowl A)`, `(Bowl B)` with ingredient auto-ticking) and **Cookbook Mode** (flowing numbered cookbook-style prose with marinades and prep woven naturally in order), with optional AI parity verification when editing.
* **Versioned Recipes + Structured Diffs:** Every recipe version (`v1`, `v2`, `v3`…) saves a full normalized snapshot and computes a structured diff against its parent using stable ingredient/step IDs. Inspect inline word-level diffs or compare *any* two versions.
* **Dedicated Recipe Update Screen & Update Chat:** Brainstorm recipe tweaks in a dedicated update chat (separate from cooking chat), preview live diffs, edit manually or let AI apply targeted changes, and commit with indicative version labels.
* **Version-Pinned Cook Notes & Chef Chat:** Attach notes, cook dates, and 1–5 star ratings to specific versions (`v1`, `v2`). Real-time streaming Chef Chat reads the active version, diff history, and cook notes—and can suggest jumping straight to the Update screen when you agree on a tweak.
* **Cook Mode:** Full-screen kitchen mode with Screen Wake Lock, audible timer alarms, Prep-as-You-Go scheduling, inline Chef Chat drawer, and quick-peek ingredients.
* **Dish Photos:** Automatically grabs thumbnails on URL import, or upload/fetch/replace a cover photo on any recipe anytime.

---

## Deploying on Unraid

Every push to `main` runs the test suite, build, and complexity checks and publishes a fresh `linux/amd64` image to GitHub Container Registry:

```text
ghcr.io/alexabrett/cookerer:latest
```

### Option A: Unraid Template (Recommended)

Cookerer includes a ready-to-use Unraid DockerMan v2 template at [`unraid/cookerer.xml`](unraid/cookerer.xml). See [`docs/UNRAID_CA.md`](docs/UNRAID_CA.md) for testing the template locally or submitting to Community Applications.

To install directly on Unraid before Community Applications listing:

```bash
curl -fsSL https://raw.githubusercontent.com/AlexaBrett/cookerer/main/unraid/cookerer.xml \
  -o /boot/config/plugins/dockerMan/templates-user/my-cookerer.xml
```

Then open Unraid WebGUI → **Docker** → **Add Container** → select **`cookerer`** from the *Template* dropdown.

### Option B: Docker Compose (Unraid Compose Manager / Any Docker Host)

Use [`docker-compose.yml`](docker-compose.yml) (change `./data` to `/mnt/user/appdata/cookerer` on Unraid):

```yaml
services:
  cookerer:
    image: ghcr.io/alexabrett/cookerer:latest
    container_name: cookerer
    restart: unless-stopped
    ports:
      - "8000:8000"
    volumes:
      - /mnt/user/appdata/cookerer:/data
    extra_hosts:
      - "host.docker.internal:host-gateway"
    environment:
      - PUID=99
      - PGID=100
      - LLM_PROVIDER=ollama
      - OLLAMA_BASE_URL=http://host.docker.internal:11434 # or e.g. http://192.168.1.50:11434
      - OLLAMA_MODEL=qwen4:32b
```

### Option C: Unraid Native Docker UI ("Add Container")

* **Repository:** `ghcr.io/alexabrett/cookerer:latest`
* **Port:** Container `8000` → Host `8000`
* **Path:** Container `/data` → Host `/mnt/user/appdata/cookerer`
* **Icon URL:** `https://raw.githubusercontent.com/AlexaBrett/cookerer/main/frontend/public/icon-512.png`
* **WebUI:** `http://[IP]:[PORT:8000]/`
* **Extra Parameters:** `--add-host=host.docker.internal:host-gateway`
* **Variables (all AI providers & Whisper can also be configured live inside Settings):**
  * `PUID` = `99`, `PGID` = `100` (Unraid default `nobody:users`)
  * `LLM_PROVIDER` = `ollama` | `gemini` | `anthropic` | `openai_compatible`
  * **Ollama:** `OLLAMA_BASE_URL`, `OLLAMA_MODEL`
  * **Google Gemini:** `GEMINI_API_KEY`, `GEMINI_MODEL` (default `gemini-2.5-flash`; also transcribes spoken Reels natively without Whisper)
  * **Anthropic Claude:** `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL` (default `claude-sonnet-4-5`)
  * **OpenAI-Compatible (OpenAI, OpenRouter, Groq, DeepSeek, Mistral, xAI, LM Studio, vLLM, llama.cpp):** `OPENAI_BASE_URL`, `OPENAI_API_KEY`, `OPENAI_MODEL`
  * **Optional Whisper Audio Transcription:** `WHISPER_BASE_URL` (e.g. `speaches` or `faster-whisper-server`), `WHISPER_MODEL`
  * **Optional Instagram Cookies:** place a Netscape-format `cookies.txt` at `/mnt/user/appdata/cookerer/cookies.txt` if Instagram rate-limits anonymous Reel fetches.

### Automatic Updates on Unraid

* **Unraid Docker UI / Template:** Click **Check for Updates** → **apply update**, or use the **CA Auto Update Applications** plugin.
* **Docker Compose:** Run `docker compose pull && docker compose up -d` (or click **Update Stack** in Compose Manager).

### Sharing Reels from Your Phone

* **iOS (Apple Shortcuts):** Open **Settings → Share Reels from Your Phone** in Cookerer to copy your host's deep-link template (`https://<your-cookerer>/import?text=`), then create a Shortcut enabled for the Share Sheet (*URL Encode Shortcut Input → Open URLs*).
* **Android (PWA Share Target):** Open Cookerer over HTTPS (e.g. Tailscale Serve or reverse proxy) in Chrome and tap **Install App / Add to Home Screen**.

---

## Local Development

### Backend (FastAPI + SQLite)

```bash
cd backend
uv venv .venv
uv pip install --python .venv/bin/python -e ".[dev]"
.venv/bin/uvicorn app.main:app --reload --port 8000
```

### Frontend (Vite + React 19 + Tailwind CSS v4)

```bash
cd frontend
npm install
npm run dev
```

Open `http://localhost:5173` (Vite proxies `/api` to `http://127.0.0.1:8000`).

### Tests & Code Quality Checks

```bash
# Backend unit & API workflow tests
backend/.venv/bin/pytest -q backend/tests

# Frontend type-check, production build, and unit tests (Node 24+)
npm --prefix frontend run build
npm --prefix frontend test

# Cyclomatic complexity gate (enforces CC <= 15 across Python & TypeScript)
python3 scripts/check_complexity.py --max-cc 15
```

---

## License

Released under the [MIT License](LICENSE).
