<p align="center">
  <img src="frontend/public/icon-512.png" alt="Cookerer" width="88" />
</p>

<h1 align="center">Cookerer</h1>

<p align="center">
  <strong>Self-hosted recipe manager &amp; kitchen notebook</strong><br />
  Packaged as a single Unraid-friendly Docker container (Vite + React + TypeScript + FastAPI + SQLite)
</p>

---

Cookerer helps you collect recipes, cook from them cleanly, and track how they evolve over time — with versioned recipes, word-level diffs, lettered prep bowls, Cookbook prose mode, Cook Mode timers, deterministic Scale & Convert, and social Reels/blog import.

Works with local LLMs (**Ollama**, **LM Studio**, **vLLM**, **llama.cpp**) and cloud APIs (**Google Gemini**, **Anthropic Claude**, **ChatGPT / OpenAI**, **OpenRouter**, **Groq**, **DeepSeek**, **Mistral**, **xAI**), all switchable live in **Settings** without restarting.

## Screenshots

| Recipe View, Inline Diffs & 1-Click Chef Chat Actions | Cook Mode with Scale & Convert + Kitchen Timers |
| :---: | :---: |
| ![Recipe View](docs/screenshots/recipe-view.png) | ![Cook Mode](docs/screenshots/cook-mode.png) |

<details>
<summary>5-Tab AI Provider & Audio Transcription Settings</summary>

![Settings](docs/screenshots/settings.png)

</details>

## Features

* **Paste-Anything, Blog & Social Reels Ingestion:** Paste messy captions, scrape food blogs (with automatic cover photo extraction), or share **Instagram Reels / TikTok / YouTube Shorts** directly from your phone. Pulls captions via `yt-dlp`, transcribes spoken audio automatically via **Gemini** / **OpenAI** / **Groq** or an optional self-hosted **Whisper** server, and extracts structured ingredients, steps, timers, and prep tasks.
* **Dual Cooking Views (Prepare First & Cookbook Mode):** Toggle cleanly between **Prepare First** (color-coded lettered prep bowls like `(Bowl A)`, `(Bowl B)` with ingredient auto-ticking) and **Cookbook Mode** (flowing numbered cookbook-style prose with marinades and prep woven naturally in order), with optional AI parity verification when editing.
* **Versioned Recipes + Structured Diffs:** Every recipe version (`v1`, `v2`, `v3`…) saves a full normalized snapshot and computes a structured diff against its parent using stable ingredient/step IDs. Inspect inline word-level diffs or compare *any* two versions.
* **Dedicated Recipe Update Screen & Update Chat:** Brainstorm recipe tweaks in a dedicated update chat (separate from cooking chat), preview live diffs, edit manually or let AI apply targeted changes, and commit with indicative version labels.
* **Version-Pinned Cook Notes & Chef Chat:** Attach notes, cook dates, and 1–5 star ratings to specific versions (`v1`, `v2`). Real-time streaming Chef Chat reads the active version, diff history, and cook notes—and can offer **1-click timer pills**, **1-click cook note cards**, and jump straight to the Update screen when you agree on a tweak.
* **Cook Mode with Live AI Context:** Full-screen kitchen mode with Screen Wake Lock, audible timer alarms (including custom chat-started timers), Prep-as-You-Go scheduling, quick-peek ingredients, and an inline Chef Chat drawer that knows your current stage, checked-off step, and active timers in real time.
* **Deterministic Scale & Convert:** Instant recipe scaling (presets or custom servings, with 1-click "Draft scaled version") and weight / US & UK volume / temperature / ingredient-density converter—both as a Cook Mode & recipe-page panel and pre-computed deterministically for Chef Chat & AI version drafting so LLMs never hallucinate kitchen math.
* **Dish Photos:** Automatically grabs thumbnails on URL import, or upload/fetch/replace a cover photo on any recipe anytime.

---

## Deploying on Unraid

Pre-built `linux/amd64` images are published to GitHub Container Registry on every stable release cut (`vX.Y.Z`; see [Release Cuts & Image Tags](#release-cuts--image-tags-latest-vs-edge)):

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
```

Then open `http://<host>:8000/settings` to pick your AI provider (Ollama, Gemini, Claude, or OpenAI-compatible) and optional Whisper server live — no container restart needed.

### Option C: Unraid Native Docker UI ("Add Container")

* **Repository:** `ghcr.io/alexabrett/cookerer:latest`
* **Port:** Container `8000` → Host `8000`
* **Path:** Container `/data` → Host `/mnt/user/appdata/cookerer`
* **Icon URL:** `https://raw.githubusercontent.com/AlexaBrett/cookerer/main/frontend/public/icon-512.png`
* **WebUI:** `http://[IP]:[PORT:8000]/`
* **Extra Parameters:** `--add-host=host.docker.internal:host-gateway`
* **Variables:** `PUID` = `99`, `PGID` = `100` (Unraid default `nobody:users`)

All AI providers, API keys, models, and Whisper settings are configured inside **Settings** once running (and persisted in `/data/cookerer.db`). Optional first-boot env var overrides (`LLM_PROVIDER`, `OLLAMA_*`, `GEMINI_*`, `ANTHROPIC_*`, `OPENAI_*`, `WHISPER_*`, `YTDLP_COOKIES_PATH`) are also supported via [`docker-compose.yml`](docker-compose.yml) for headless setups. If Instagram rate-limits anonymous Reel fetches, drop a Netscape-format `cookies.txt` at `/mnt/user/appdata/cookerer/cookies.txt`.

### Automatic Updates on Unraid

* **Unraid Docker UI / Template:** Click **Check for Updates** → **apply update**, or use the **CA Auto Update Applications** plugin.
* **Docker Compose:** Run `docker compose pull && docker compose up -d` (or click **Update Stack** in Compose Manager).

### Release Cuts & Image Tags (`:latest` vs `:edge`)

Merging PRs to `main` runs CI tests only and does **not** automatically publish a new Docker image. Images are published to `ghcr.io/alexabrett/cookerer` only on explicit release cuts (each publish also pushes an immutable `:sha-<short>` tag):

* **Stable release (`:latest` + `:X.Y.Z` + `:X.Y`):** **Publish** a GitHub Release (or push a SemVer tag) like `v0.2.0` (saving a Draft does not create a tag). Unraid's `:latest` template updates only when a stable release is cut. You can also run **Actions → Build and Publish Docker Image → Run workflow** with `channel: latest` on `main` to rebuild `:latest` without a new tag.
* **Pre-release (`:edge` + `:X.Y.Z-rc.1`):** **Publish** a GitHub Pre-release (or push a pre-release tag) with a hyphenated SemVer suffix like `v0.2.0-rc.1` or `v0.2.0-beta.1`, or run **Actions → Build and Publish Docker Image → Run workflow** with `channel: edge` (works on `main` or any branch). Point a test container at `ghcr.io/alexabrett/cookerer:edge` to test changes without affecting `:latest`. *(Channel routing is determined by the SemVer tag format `vX.Y.Z` vs `vX.Y.Z-<pre>`, not GitHub's pre-release checkbox.)*

### Installing as a Phone / iPad App (PWA) & Tailscale HTTPS

Cookerer ships as a full Progressive Web App (standalone home-screen app, icons, service worker, and Android Share Target).

> **Why browsers say "This app cannot be installed" on a local IP:** Chrome on Android (and Screen Wake Lock / Android Share Sheet) require **HTTPS with a trusted certificate** — plain `http://192.168.x.x:8000` is blocked from PWA installation.

#### Recommended: Enable Tailscale HTTPS directly in Unraid 7+
1. **One-time setup:** Install the official **Tailscale** plugin from Community Apps (**Settings → Tailscale**), and enable **MagicDNS** and **HTTPS Certificates** in the [Tailscale Admin Console → DNS](https://login.tailscale.com/admin/dns).
2. **Edit the `cookerer` container** in Unraid → **Docker** (toggle **Advanced View** top-right if needed):
   * **Use Tailscale:** `On`
   * **Tailscale Hostname:** `cookerer` (creates `https://cookerer.<your-tailnet>.ts.net`)
   * **Tailscale Serve:** `Serve` / `HTTPS` (proxies port `443` to Cookerer's internal port `8000` with an automatic Let's Encrypt certificate)
3. Click **Apply**, open **cookerer → Logs**, and visit the Tailscale login URL printed there to approve the device.

*(Alternatively, put Cookerer behind Nginx Proxy Manager, Caddy, SWAG, or a Cloudflare Tunnel with a valid HTTPS certificate.)*

#### Install on Mobile / Tablet
* **iPhone / iPad (Safari):** Open your Cookerer URL → tap **Share** → **Add to Home Screen**. Works standalone over HTTPS (with Cook Mode **Screen Wake Lock**) or plain LAN HTTP (without Wake Lock).
* **Android (Chrome):** Open your HTTPS URL → **⋮** → **Install app**. Once installed over HTTPS, Cookerer appears directly in Instagram's and TikTok's native Share menu. *(Over plain HTTP, use **⋮ → Add to Home screen → Create shortcut** for a basic bookmark icon.)*

### Sharing Reels from Your Phone

* **iOS (Apple Shortcuts):** Open **Settings → Share Reels from Your Phone** in Cookerer to copy your host's deep-link template (`https://<your-cookerer>/import?text=`), then create a Shortcut enabled for the Share Sheet (*URL Encode Shortcut Input → Open URLs*).
* **Android (PWA Share Target):** Install Cookerer over HTTPS in Chrome (above) to share Reels/TikToks straight from the system Share sheet.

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

## Support & License

If Cookerer has been useful in your kitchen, you can [buy me a coffee](https://buymeacoffee.com/alexab).

Released under the [MIT License](LICENSE).
