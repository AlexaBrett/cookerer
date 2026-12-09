# Cookerer

A self-hosted cooking app powered by your local **Ollama** LLM or **Google Gemini API**, packaged as a **single Unraid-friendly Docker container** (Vite + React + TypeScript frontend + Python FastAPI backend + SQLite).

## Features

* **Paste-Anything & Social Reels Ingestion:** Paste messy Instagram captions, food blog URLs, or share **Instagram Reels / TikTok / YouTube Shorts** directly from your phone. Cookerer pulls captions via `yt-dlp`, transcribes spoken audio via an external GPU Whisper server or Gemini's native audio input, and extracts structured ingredients, steps, timers, and **Mise en Place** prep tasks.
* **Versioned Recipes + Structured Diffs:** Every recipe version (`v1`, `v2`, `v3`…) saves a full normalized snapshot **and** computes a structured diff against its parent using stable ingredient/step IDs (with fuzzy fallback matching). Inspect inline word-level diffs or compare *any* two versions.
* **Version-Pinned Cook Notes:** Attach cooking notes, dates, and 1–5 star ratings to specific recipe versions (`v1`, `v2`). Both you and the LLM see exactly which version each note applies to.
* **Version-Aware Chef Chat:** Real-time streaming chat with your local Ollama or Google Gemini model that automatically reads the active recipe, its version diff history, and all version-pinned notes.
* **AI Draft `v(N+1)`:** One-click button in Notes or Chat to propose an improved next version and preview the exact diff before saving.
* **Cook Mode & Mise en Place:** Two-stage kitchen mode with Screen Wake Lock — check off chopping/measuring/preheating tasks in **Mise en Place** first, then switch to large-type **Cook** steps with built-in countdown timers.

---

## Deploying on Unraid

Every push to `main` runs backend/frontend checks and automatically publishes a fresh `linux/amd64` image to GitHub Container Registry:

```text
ghcr.io/alexabrett/cookerer:latest
```

### GHCR Auth on Unraid *(for private repositories)*
The published image lives at **GitHub Container Registry (GHCR)**: `https://github.com/AlexaBrett/cookerer/pkgs/container/cookerer`.

* **Simplest option:** Set the `cookerer` package visibility to **Public** (GitHub → Packages → `cookerer` → Package settings → Change visibility) so Unraid pulls and updates with zero credentials.
* **Keeping the package Private:** Because Unraid's `/root/.docker/config.json` runs in RAM and resets on reboot, persist login across reboots by adding a **User Scripts** script (*At Startup of Array*) or adding this line to `/boot/config/go` using a Classic PAT with **only** the `read:packages` scope:

```bash
echo "<YOUR_READ_PACKAGES_PAT>" | docker login ghcr.io -u AlexaBrett --password-stdin
```

*(Or build locally from a cloned repo with `docker build -t ghcr.io/alexabrett/cookerer:latest .`.)*

### Option A: Unraid Docker Compose Manager
Use `docker-compose.yml` and update the volume & AI provider settings:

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
      - OLLAMA_BASE_URL=http://192.168.1.x:11434
      - OLLAMA_MODEL=qwen4:32b
```

### Option B: Unraid Native Docker UI ("Add Container")
* **Repository:** `ghcr.io/alexabrett/cookerer:latest`
* **Port:** Container `8000` → Host `8000`
* **Path:** Container `/data` → Host `/mnt/user/appdata/cookerer`
* **Variables:**
  * `PUID` = `99`, `PGID` = `100` (Unraid default `nobody:users`; the entrypoint adjusts `/data` ownership and drops privileges via `gosu`)
  * `OLLAMA_BASE_URL` = `http://<unraid-ip>:11434` (or `http://ollama:11434` if on the same custom Docker bridge network as Ollama; if targeting `host.docker.internal`, add `--add-host=host.docker.internal:host-gateway` to Extra Parameters)
  * `OLLAMA_MODEL` = `qwen4:32b` (you can also switch models live inside the **Settings** tab!)
  * *(Optional — Google Gemini API)* `LLM_PROVIDER` = `ollama` or `gemini`, `GEMINI_API_KEY` = your Google AI Studio key, `GEMINI_MODEL` = `gemini-2.5-flash` (all configurable live inside **Settings** without restarting — and Gemini can also transcribe spoken Reels directly without Whisper!)
  * *(Optional)* `WHISPER_BASE_URL` = `http://<unraid-ip>:8001` (OpenAI-compatible Whisper container such as `ghcr.io/speaches-ai/speaches:latest-cuda` for transcribing spoken Reels/TikToks)
  * *(Optional)* `WHISPER_MODEL` = `Systran/faster-whisper-small`
  * *(Optional)* Place a Netscape-format `cookies.txt` at `/mnt/user/appdata/cookerer/cookies.txt` if Instagram rate-limits anonymous Reel fetches.

### Automatic Updates on Unraid
* **Option B (Native Unraid Docker UI):** Click **Check for Updates** → **apply update**, or install the **CA Auto Update Applications** plugin on Unraid to pull new `:latest` builds automatically on a schedule.
* **Option A (Docker Compose Manager):** Click **Update Stack**, run `watchtower`, or schedule a **User Script** running `docker compose pull && docker compose up -d`.

### Sharing Reels from Your Phone
* **iOS (Apple Shortcut):** Open **Settings → Share Reels from Your Phone** in Cookerer to copy your host's deep-link URL (`https://<your-cookerer>/import?text=`), then create a Shortcut enabled for the Share Sheet (*URL Encode Shortcut Input → Open URLs* using that template + encoded input). Supports both Reel URLs and plain recipe text.
* **Android (PWA Share Target):** Open Cookerer over HTTPS (e.g., via Tailscale Serve or reverse proxy) in Chrome and tap **Install App / Add to Home Screen**. Cookerer will appear directly in Android's native Share Sheet.

---

## Local Development

### Backend (FastAPI)
```bash
cd backend
uv venv .venv
uv pip install --python .venv/bin/python -e ".[dev]"
.venv/bin/uvicorn app.main:app --reload --port 8000
```

Run backend tests (from `backend/`):
```bash
.venv/bin/pytest -v tests
```

### Frontend (Vite + React)
```bash
cd frontend
npm install
npm run dev
```
Open `http://localhost:5173` (Vite proxies `/api` to `http://127.0.0.1:8000`).
