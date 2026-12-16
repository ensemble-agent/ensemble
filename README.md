<img src="assets/icon.svg" width="64" height="64" alt="">

# Ensemble

**Ensemble** is a ChatGPT, LibreChat, and Apple-animation-inspired web workspace that connects to **official AI coding harnesses via the Agent Client Protocol (ACP)** — alongside your existing LibreChat-style OpenAI/Anthropic/Ollama API endpoints — without token scraping or unofficial OAuth proxies.

## Why ACP + Per-Session Containers?

Connecting tools like LibreChat directly to Claude Code or Antigravity by extracting internal OAuth tokens risks violating terms of service and triggering account bans.

Instead, Ensemble acts as a **real ACP Client** (`@agentclientprotocol/sdk` over `stdio` JSON-RPC 2.0) running inside Docker:
- **Containerized Control Plane (`ensemble-web`):** The React UI, SQLite persistence, and ACP WebSocket bridge run inside a dedicated Docker container (`ghcr.io/ensemble-agent/ensemble:latest`, [Dockerfile](Dockerfile), [compose.yaml](compose.yaml)).
- **Separate Lightweight Container per ACP Session:** Every ACP session spawns its own isolated, ephemeral Docker container (`ghcr.io/ensemble-agent/ensemble-acp-session:latest`, [Dockerfile.acp-session](Dockerfile.acp-session)) with memory/CPU limits and scoped workspace mounts, communicating directly via `stdio` JSON-RPC 2.0.
- **Official Harnesses Stay Official:** Spawns local ACP adapters (`@agentclientprotocol/claude-agent-acp`, `@zed-industries/codex-acp`, `opencode acp`, `gemini --acp`, `antigravity-acp`, or any custom ACP binary) using their own sanctioned auth.
- **Full Protocol Capabilities:** Streams `agent_thought_chunk`, `agent_message_chunk`, `plan` steps, `tool_call` progress, `available_commands_update`, `modes`, `configOptions`, `fs/read_text_file`, `fs/write_text_file`, `terminal/*`, and interactive `session/request_permission` approval sheets.
- **Unified with Direct APIs:** Also supports OpenAI-compatible (OpenAI, OpenRouter, LiteLLM, Ollama) and Anthropic API endpoints for your own API keys.

## Quick Start (Docker / GHCR)

```bash
# Pull prebuilt images from GitHub Container Registry and start Ensemble
docker pull ghcr.io/ensemble-agent/ensemble-acp-session:latest
docker compose pull
docker compose up -d
```

Or build locally from source:

```bash
docker build -t ensemble-acp-session:latest -f Dockerfile.acp-session .
ENSEMBLE_SESSION_IMAGE=ensemble-acp-session:latest docker compose up -d --build
```

Open `http://localhost:3001` in your browser.

### Local Development (Optional)

```bash
npm install
npm run dev
```

### Run ACP Integration Test

```bash
npm test
```
