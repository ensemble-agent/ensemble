<p align="center">
  <img src="assets/banner.svg" alt="Ensemble — Many agents. One workspace." width="100%" />
</p>

<h1 align="center">Ensemble</h1>

<p align="center">
  <a href="https://github.com/ensemble-agent/ensemble/actions/workflows/ci.yml"><img src="https://github.com/ensemble-agent/ensemble/actions/workflows/ci.yml/badge.svg" alt="CI status" /></a>
  <a href="https://github.com/ensemble-agent/ensemble/actions/workflows/ghcr.yml"><img src="https://github.com/ensemble-agent/ensemble/actions/workflows/ghcr.yml/badge.svg" alt="Publish Docker images" /></a>
  <a href="https://chat.kkuczewski.xyz"><img src="https://img.shields.io/badge/live-chat.kkuczewski.xyz-06B6D4?style=flat-square" alt="Live deployment" /></a>
  <a href="https://github.com/ensemble-agent/ensemble/pkgs/container/ensemble"><img src="https://img.shields.io/badge/GHCR-ensemble-6366F1?style=flat-square" alt="GHCR image" /></a>
</p>

<p align="center"><strong>Many agents. One workspace.</strong><br />Self-hosted, multi-user AI workspace for official ACP harnesses &amp; direct APIs.</p>

<p align="center"><em>Inspired by <a href="https://github.com/pingdotgg/t3code">T3 Code</a> and <a href="https://github.com/LibreChat-AI/LibreChat">LibreChat</a>.</em></p>

## Screenshots

<p align="center">
  <img src="screenshots/chat.png" alt="Ensemble chat with ACP plan, tool calls, and workspace context" width="100%" />
</p>

| Artifacts & workspace | Admin panel |
| --- | --- |
| <img src="screenshots/artifact.png" alt="Ensemble artifact viewer beside chat" width="100%" /> | <img src="screenshots/admin.png" alt="Ensemble admin panel model management" width="100%" /> |

## Why Ensemble

- **Real ACP client** — runs official Claude Code, Codex, OpenCode, Gemini, Antigravity, or any custom ACP adapter inside isolated per-chat Docker containers.
- **Direct APIs too** — use OpenAI-compatible, Anthropic, OpenRouter, LiteLLM, or Ollama endpoints with your own keys.
- **Multi-user by design** — accounts, roles, admin panel, SQLite persistence, and strict per-user data separation.
- **Full workspace** — streamed plans and thoughts, tool diffs, terminal, workspace files, artifacts, port previews, MCP, voice, and TTS.
- **Official auth only** — no token scraping or unofficial OAuth proxies.

## Quick Start

```bash
docker pull ghcr.io/ensemble-agent/ensemble-acp-session:latest
docker compose pull
docker compose up -d
```

Open `http://localhost:3001`.

Build locally instead:

```bash
docker build -t ensemble-acp-session:latest -f Dockerfile.acp-session .
ENSEMBLE_SESSION_IMAGE=ensemble-acp-session:latest docker compose up -d --build
```

Local development: `npm install && npm run dev` · Integration tests: `npm test`

## Links

- [Native client](https://github.com/ensemble-agent/native-client) — Flutter app for desktop and Android
- [Brand guidelines](docs/branding.md) — assets, palette, typography, and voice
- [Container hardening](docs/container-hardening.md) · [Device control](docs/device-control.md)
- [GitHub Container Registry](https://github.com/ensemble-agent/ensemble/pkgs/container/ensemble)
