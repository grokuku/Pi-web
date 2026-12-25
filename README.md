# ⚡ Pi-Web

A web interface for the [Pi Coding Agent](https://github.com/nicoulaj/pi-coding-agent) — a terminal-based AI coding assistant powered by the Pi SDK.

Pi-Web wraps Pi in a browser UI with multi-project support, persistent sessions, an integrated terminal, and a file explorer. It's designed for people who want to run Pi on a server and access it remotely from a browser.

## What it does

- **Multi-project workspace** — manage multiple codebases side by side, each with its own Pi session
- **Persistent sessions** — Pi sessions survive browser disconnects and reconnect automatically
- **Integrated terminal** — full xterm.js terminal with auto-restart on exit
- **File explorer** — browse project directories, preview text files and images
- **Git integration** — commit, push, and pull with AI-generated commit messages
- **Model switching** — swap between models and providers on the fly (OpenAI, Anthropic, Ollama, etc.)
- **Slash commands** — `/new`, `/compact`, `/model`, `/clear`, `/help` from the sidebar or the input
- **Resizable panels** — drag to resize the sidebar, project list, and file tree
- **Zoom controls** — adjust UI scale from 60% to 150%

## Tech stack

- **Backend:** Node.js, Express, WebSocket, node-pty, Pi SDK
- **Frontend:** React, TypeScript, Vite, Tailwind CSS, xterm.js, ReactMarkdown

## Requirements

- Node.js 20+
- A Pi-compatible AI provider API key (OpenAI, Anthropic, etc.) or a local Ollama instance
- Git (for repository operations)

## Quick start with Docker

The image `ghcr.io/grokuku/pi-web` is **built and published by GitHub Actions**
(`.github/workflows/ci.yml`) — nothing is built on your server, you only pull it.

```bash
git clone https://github.com/grokuku/Pi-web.git && cd Pi-web
docker network create dockercustom   # once (or adapt the compose file)
docker compose pull
docker compose up -d
```

Edit `docker-compose.yml` volumes to match your setup before the first start.
The default tag is `:test`, i.e. the latest CI build of `main` (pushed on every
`main` push). For a reproducible deployment, pin an immutable `:sha-<7>` tag by
overriding `PI_WEB_IMAGE` (e.g.
`PI_WEB_IMAGE=ghcr.io/grokuku/pi-web:sha-1021300 docker compose up -d`).
`:latest` does not exist yet (no release has been published); it will appear once
the `Release image` workflow is run.

Open `http://localhost:3005` and add your first project.

Update: `docker compose pull && docker compose up -d`.

On Windows, deploy the published image under WSL2: see [`docs/wsl.md`](docs/wsl.md).

## Running locally (development)

```bash
# Backend
cd backend
npm install
npm run dev

# Frontend (in another terminal)
cd frontend
npm install
npm run dev
```

The frontend dev server runs on `http://localhost:5173` and proxies API/WebSocket requests to the backend on port 3000.

For production builds:

```bash
npm run build  # in both backend/ and frontend/
node backend/dist/index.js
```

## Configuration

### API keys

Provider API keys are configured through the **Model Library** modal (⚙ button in the header or `Ctrl+L`). Keys are stored encrypted on the server.

### Ollama

If you run Ollama locally, make sure it's accessible from the Pi-Web container. For Docker, you can use `host.docker.internal` as the base URL instead of `localhost`.

### Thinking levels

Use `Shift+Tab` or the sidebar commands to cycle through thinking levels (off → minimal → low → medium → high).

### Skills

Pi-Web ships three built-in skills in `skills/` (Pi-Web UI conventions, CBM graph pitfalls, the Blood language). On startup they are installed into `~/.pi/agent/skills/` **only if not already present** — your local copies are never overwritten, edit them freely. Skills that depend on other ecosystem repositories (e.g. the `holaf-lib` library) are intentionally **not** shipped here. See `docs/skills.md` (French) for details, customization, and how to restore a bundled skill.

### Blood (programming language)

The image ships the **Blood** compiler ([`anomalyco/blood`](https://github.com/anomalyco/blood), **pre-alpha** — the language will break between versions) plus `clang-16`/`lld-16`, so the agent can write, check, build and run `.blood` programs:

- compiler installed at `/opt/blood` (pinned version, `blood` on `PATH`); `blood guide` prints the offline language/CLI guides (`blood guide list`)
- `BLOOD_DB=/tmp/.blood-db` and `BLOOD_PKG_CACHE=/tmp/.blood-pkgs`: in the agent's disk sandbox `/tmp` is a **per-project** directory that persists, so the incremental store survives between commands
- `BLOOD_TOOLCHAIN=local`: the compiler from the image is the only one used (no download at run time)
- `blood test --engine vm` runs tests without Clang; `blood build` / `blood run` use the bundled Clang 16+

**Upgrading Blood** — two ways, no checksum to copy:

1. **GitHub Actions (no file to edit):** Actions → `CI image (validate & publish :test)` → *Run workflow* → fill `blood_version` (e.g. `0.0.23`) → the build receives `--build-arg BLOOD_VERSION=…`.
2. **In the repo:** change `ARG BLOOD_VERSION=` in the `Dockerfile` (single source of truth) and push to `main`.

The release's `SHA256SUMS.txt` is downloaded and verified before extraction (a missing asset name or a tampered archive fails the build), and `blood --version` runs at the end of the image build. The bundled skill `skills/blood/` comes from the same release (`share/skill/` in the archive): copy it over when you bump the version, otherwise it describes the previous syntax.

## Keyboard shortcuts

| Shortcut | Action |
|----------|--------|
| `Ctrl+L` | Open model library |
| `Ctrl+T` | Toggle thinking blocks |
| `Ctrl+O` | Toggle tool output |
| `Esc` | Abort streaming |
| `Shift+Tab` | Cycle thinking level |

## ⚠️ A note on how this was built

This project is **100% vibe-coded**. I worked with an AI coding assistant throughout the entire development process — architecture decisions, code, debugging, the lot. While I reviewed and directed everything, I'm not going to pretend I hand-wrote every line.

**Use it at your own risk.** This is a hobby project that works well enough for my needs, but it hasn't gone through the kind of rigorous review, testing, or security audit that production software requires. There are likely bugs, edge cases, and rough edges I haven't found yet. If you're thinking about deploying this somewhere sensitive, please review the code first.

That said — **if this project inspires you to build something similar, or to improve on it, go for it.** Fork it, borrow ideas, take the good parts and leave the rest. That's what open source is for.

## License

MIT