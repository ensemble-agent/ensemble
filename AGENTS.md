# AGENTS.md — Repository Rules & Engineering Guidelines

These rules apply to all contributors and coding agents working on **Ensemble**.

## 1. Pull Request Workflow (Required for Every Change)
- **For every change, create a PR.** Do not commit or push directly to `main`.
- Always branch from an up-to-date `main` (or the active stacked base branch during review), make focused commits, and open a Pull Request.
- Ensure all CI checks in [`.github/workflows/ci.yml`](.github/workflows/ci.yml) (`npm run check` and Docker image/smoke tests) pass before merging.

## 2. Multi-User Security & Data Separation
Ensemble is built for **multiple users** and **online deployment**. Every backend endpoint, WebSocket message, database query, and ACP/container integration must treat inputs as untrusted and enforce strict tenant isolation:

- **Strict Data Separation:**
  - Scope all user data (`conversations`, `messages`, `port_forwards`, preferences, and runtime sessions) by authenticated `user_id` / tenant ID.
  - Every REST endpoint and WebSocket handler must verify authentication and resource ownership before reading, mutating, streaming, or deleting records. Never leak another user's chats, workspaces, secrets, or container metadata.
- **ACP & Container Isolation:**
  - Each ACP session runs in an isolated, lightweight container with strict CPU/memory limits, no host root access, and scoped workspace mounts.
  - Never allow one user's ACP session or `fs/*` / `terminal/*` handler to access host credentials, other users' workspaces, or arbitrary host paths.
- **Online Deployment Hardening:**
  - Authenticate both HTTP requests and WebSocket (`/ws`) upgrades, enforce role-based access control (`admin` vs `user`), encrypt stored provider credentials at rest (`aes-256-gcm`), validate all payloads, and apply secure HTTP headers.

## 3. Admin Panel Coverage for Every New Feature
- **Everything must be configurable through the Admin Panel.** Never require operators to manually edit SQLite databases or hardcode flags to manage site features.
- **For every new feature, add a corresponding Admin Panel tab, button, or menu:**
  - Expose feature toggles, quotas/limits, default policies, provider/harness registry installation, per-account OAuth login, and operational management controls directly inside the Admin Panel UI.
  - Back every Admin Panel control with an admin-authorized API endpoint so configuration is persisted and enforced server-side.

## 4. Animations, Gestures & UI Motion (Apple-Style Spring Standards)
Ensemble pairs ChatGPT's layout simplicity with fluid Apple-inspired spring transitions across all interactive controls:

- **Shared Sliding-Pill Transitions (`layoutId`):**
  - Use a shared `motion.span` with `layoutId` and spring physics (`{ type: 'spring', stiffness: 450, damping: 34 }`) for all segmented mode/tab bars, including AI session modes (`composerModePill` in `src/App.tsx`), Admin Panel tabs (`adminTabPill` in `src/components/AdminPanel.tsx`), and ACP auth method pills (`authMethodPill` in `src/components/AdminPanel.tsx`).
- **Continuous FLIP Composer Positioning (`layout="position"`):**
  - Keep a **single persistent mounted node** for layout-shifting chrome such as the chat composer (`<motion.div layout="position" transition={{ type: 'spring', stiffness: 320, damping: 32, mass: 0.9 }}>`) inside a unified flex column so empty <-> active chat switches glide smoothly between centered and bottom-docked states without teleporting.
- **Zero-Jump Popovers & Viewport-Bounded Modals:**
  - Floating overlays above inputs (e.g., `/` slash-command suggestions) must be positioned outside document flow (`absolute inset-x-0 bottom-full`) so toggling them never shifts surrounding UI.
  - Dialogs and modals must constrain height (`max-h-[90dvh]`) with `flex-col` internal scrollable bodies, spring enter/exit (`scale: 0.96 -> 1`, `opacity: 0 -> 1`), and collapsed/scrollable long values (like OAuth URLs).
- **Mobile Touch Gestures & Themed Popups:**
  - Support native mobile touch gestures (`drag="x"` with `dragDirectionLock` on the mobile sidebar drawer and `touch-pan-y` swipe-to-open/close on `<main>`).
  - Never use browser-native `<select>`, `alert()`, `confirm()`, or `prompt()`; always use animated themed components (`ThemedSelect`, `ConfirmDialog`).
