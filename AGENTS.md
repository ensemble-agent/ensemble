# AGENTS.md — Repository Rules & Engineering Guidelines

These rules apply to all contributors and coding agents working on **Ensemble**.

## 1. Pull Request Workflow (Required for Every Change)
- **For every change, create a PR.** Do not commit or push directly to `main`.
- Always branch from an up-to-date `main` (or the active stacked base branch during review), make focused commits, and open a Pull Request.
- Ensure all CI checks in [`.github/workflows/ci.yml`](.github/workflows/ci.yml) (`npm run check` and Docker image/smoke tests) pass before merging.

## 1a. `test` and `release` Branch Workflow & Local Test Builds
- **Branches:**
  - `main` — default integration branch for reviewed PRs.
  - `release` — tracks the latest stable release (`vX.Y.Z`).
  - `test` — tracks the active test branch for local-built test releases (`vX.Y.Z-test.N`).
- **When the user asks to test something in the web app:**
  1. Build the release locally on the operator/agent machine (do **not** wait on GitHub Actions to produce test builds).
  2. Push the `test` branch (and/or test image/bundle) manually and tag the test build as a GitHub prerelease (`vX.Y.Z-test.N`, `--prerelease`) when publishing release artifacts.
  3. Keep `release` and stable `vX.Y.Z` tags strictly for verified production releases promoted from `main`.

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

## 5. Admin Panel Design System & Control Normalization
Every Admin Panel view under `src/components/AdminPanel.tsx` and `src/components/admin/*` must share a unified design language:

- **Control & Geometry Normalization (`src/components/admin/adminUi.tsx`):**
  - Use a uniform **`h-8` (`32px`) height** and **`rounded-lg` radius** across all Admin buttons (`ADMIN_BTN.primary`, `ADMIN_BTN.secondary`, `ADMIN_BTN.danger`, `ADMIN_BTN.icon`, `ADMIN_BTN.iconDanger`), inputs (`ADMIN_INPUT`), and dropdowns (`<ThemedSelect size="sm" />`).
  - Never mix `rounded-full`, arbitrary vertical padding (`py-1` vs `py-2`), or ad-hoc color classes (`bg-emerald-500`, `bg-indigo-500`, `text-amber-400`) inside toolbars or rows.
  - Use `<AdminSwitch />` and `<AdminCheckbox />` instead of raw HTML `<input type="checkbox">` so toggles never inherit OS orange/browser-default accent styling. Keep `::selection` crisp slate/blue and `accent-color` neutral in `src/index.css`.
- **Clean Account & Dropdown Rows:**
  - Keep account cards on a predictable two-column responsive layout (metadata on the left, fixed `h-8` action cluster on the right) regardless of provider type.
  - Never leak raw internal enum identifiers (`env_var`, `terminal`) in visible `<ThemedSelect>` option descriptions when user-friendly labels are expected (`formatAuthMethodTypeLabel`).
- **Model Management, Permissions & Bulk Operations (`src/components/admin/ModelsTab.tsx`):**
  - Group models by provider/lab (`groupModelsByProvider`) with vector brand icons (`ModelIcon`) and an explicit manual Icon override menu.
  - Enforce 3-tier visibility/access control server-side (`accessScope`: `'all'` | `'admin_only'` | `'hidden'`), ensuring `'hidden'` stays hidden even from admin user pickers while `'admin_only'` restricts a model exclusively to admins.
  - Any per-model configuration added in the future (icons, permissions, groups, temperature, system prompts, thinking levels) must also support multi-select bulk updates (`adminBulkUpdateModels` / `adminBulkDeleteModels`).
- **User Management & Tenant Security (`src/components/admin/UsersTab.tsx`):**
  - Expose per-user account metadata, chat/message counts, running/stopped container counts, workspace disk usage, email updates, role changes, password resets (write-only hashing; never expose or look up passwords/hashes), and read-only inspection/cleanup of user chats and workspace files.

## 6. Unified Design System, Button Geometry & Viewer Consistency
Every view, panel, viewer, modal, menu, and overlay in Ensemble — explicitly including **Browser**, **Artifacts**, **Image Viewer**, **Workspace**, **Settings**, and **Admin** — must strictly follow one unified design language, flow, and theme token set:

- **Theme Tokens Only (No Ad-Hoc Chrome):**
  - Use CSS variables (`--cgpt-bg`, `--cgpt-sidebar`, `--cgpt-surface`, `--cgpt-surface-hover`, `--cgpt-popover`, `--cgpt-border`, `--cgpt-text`, `--cgpt-text-secondary`, `--cgpt-text-muted`) for panel headers, backgrounds, borders, inputs, badges, and empty/stopped/error states. Avoid harsh mismatched surfaces (e.g., inverted solid pills on light toolbars or opaque black empty states).
- **Rounded-Square Clickable Button Geometry:**
  - All clickable buttons, button-styled anchors, and segmented controls use **rounded squares**: `rounded-lg` for standard, toolbar, header, composer, modal, action, and icon-only buttons, and `rounded-md` for compact inner elements (such as active sliding indicators inside a `rounded-lg` segmented control and tiny dismiss buttons inside chips).
  - Do **not** use `rounded-full` or `rounded-none` on clickable buttons. Keep `rounded-full` strictly for non-button circular elements such as status dots, avatars, spinners, toggle switch tracks/thumbs (`AdminSwitch` / `ThemedSwitch`), range sliders, and resize handle grip pills.
  - Keep button icons unchanged inside the rounded-square hit area.
- **Uniform Toolbar Heights, Alignment & Grouping:**
  - Keep toolbar and header controls at a uniform `h-8` (`32px`) height (`h-9` only where larger mobile touch targets are required) with crisp `inline-flex items-center justify-center leading-none` alignment so icons and labels sit dead-center vertically and horizontally.
  - Do **not** alternate icon-only and icon+text buttons within the same toolbar action group. Viewer toolbars (such as **Image Viewer**) must use uniform rounded-square icon buttons (`h-8 w-8 rounded-lg`) with clear `title` and `aria-label` tooltips, separated into logical clusters by subtle vertical dividers.
- **Consistent Segmented Controls:**
  - Build mode/tab switchers (including Artifacts Preview/Code) with a `rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] p-0.5` track, uniform `h-8` height, `rounded-md` sliding `motion.span` pill (`{ type: 'spring', stiffness: 450, damping: 34 }`), and centered icon+label alignment.
