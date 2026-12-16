# AGENTS.md — Repository Rules & Engineering Guidelines

These rules apply to all contributors and coding agents working on **Ensemble**.

## 1. Pull Request Workflow (Required for Every Change)
- **For every change, create a PR.** Do not commit or push directly to `main`.
- Always branch from an up-to-date `main` (e.g., `feat/...`, `fix/...`, `docs/...`), make focused commits, and open a Pull Request against `main`.
- Ensure all CI checks in [`.github/workflows/ci.yml`](.github/workflows/ci.yml) (`npm run check` and Docker image/smoke tests) pass before merging.

## 2. Multi-User Security & Data Separation
Ensemble is built for **multiple users** and **online deployment**. Every backend endpoint, WebSocket message, database query, and ACP/container integration must treat inputs as untrusted and enforce strict tenant isolation:

- **Strict Data Separation:**
  - Scope all user data (`conversations`, `messages`, custom `harnesses`, API keys/endpoints, preferences, and runtime sessions) by authenticated `user_id` / tenant ID.
  - Every REST endpoint and WebSocket handler must verify authentication and resource ownership before reading, mutating, streaming, or deleting records. Never leak another user's chats, harnesses, secrets, or container metadata.
- **ACP & Container Isolation:**
  - Each ACP session runs in an isolated, lightweight container with strict CPU/memory limits and scoped filesystem access.
  - Never allow one user's ACP session or `fs/*` / `terminal/*` handler to mount or access host credentials, other users' workspaces, or arbitrary host paths.
- **Online Deployment Hardening:**
  - Authenticate both HTTP requests and WebSocket (`/ws`) upgrades, enforce role-based access control (`admin` vs `user`), redact/encrypt stored API keys, validate all payloads, and apply rate limits, CORS restrictions, and secure HTTP headers.

## 3. Admin Panel Coverage for Every New Feature
- **Everything must be configurable through the Admin Panel.** Never require operators to manually edit SQLite databases or hardcode flags to manage site features.
- **For every new feature, add a corresponding Admin Panel tab, button, or menu:**
  - Expose feature toggles, quotas/limits, default policies, provider/harness controls, and operational management controls directly inside the Admin Panel UI.
  - Back every Admin Panel control with an admin-authorized API endpoint so configuration is persisted and enforced server-side.
