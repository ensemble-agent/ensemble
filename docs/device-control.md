# Remote Device Control — Spec v1 (shared by `ensemble` server and `native-client`)

## Goal
A signed-in Ensemble native client (Linux, Windows, macOS, Android) can opt in to expose its own device to the Ensemble server. Models in a conversation the device is **attached** to can then call **device tools** (shell, files, screen, input, accessibility UI tree, app launch/install) that execute on the user's device. Typical use: an agent builds an app in its container, deploys it to the user's device, and tests it there.

Freefall is **not** used. We implement our own executors.

## Trust & safety model (non-negotiable)
- Off by default on every device. Turned on per device (Settings → Remote Control) and per conversation (composer toggle "Share this device").
- Device-side enforcement is the security boundary: capability switches, approval policy, working-directory scope and approvals are checked **on the device**, never trusted from the server.
- Server-side: device tools are only exposed to conversations the device explicitly attached to, owned by the same user (strict tenant isolation, as in AGENTS.md). Admin can disable the feature site-wide.
- Kill switch: "Stop" in the client banner (and the Android notification action) cancels in-flight calls and detaches all conversations.
- Every call is logged locally in an activity log (tool, args summary, decision, result status, duration).

### Approval modes (device setting)
| Mode | id | Behaviour |
|---|---|---|
| Session grant + confirm risky (**default**) | `confirm_risky` | Read tools and input run freely. Ask for: `shell_exec` unless the command is allowlisted, contains no dangerous pattern, and `cwd` is inside the working directory; `fs_write`/`fs_download` outside the working directory; `fs_delete` always; `app_install` always. |
| Approve every action | `approve_all` | Ask for every tool except `device_info`. |
| Full trust while enabled | `full_trust` | Never ask. The banner and Stop still apply. |

Dangerous shell patterns (always ask in `confirm_risky`): `sudo`, `su `, `doas`, `rm -rf`/`rm -fr`, `mkfs`, `dd if=`, `shutdown`, `reboot`, `:(){`, `| sh`, `| bash`, `curl … |`, `wget … |`, `chmod -R 777`, `chown -R`, redirection to `/dev/sd*`, `Remove-Item -Recurse`, `Format-Volume`, `reg delete`, `del /s`, `rd /s`, `diskpart`, `bcdedit`. Implement as a list of case-insensitive regexes in one place, with unit tests.

Approval prompt options: **Allow once**, **Allow for this chat** (remembers tool + first command token for this conversation until detached), **Deny**. No answer within 120 s means deny. Denied calls return the error `denied_by_user`.

## Wire protocol (existing `/ws`, JSON with a `type` field, cookie-authenticated)
`protocolVersion: 1`. All device messages carry `deviceId` (a stable random UUID generated once per install and persisted).

### Client → server
```jsonc
{ "type": "device_register", "protocolVersion": 1, "deviceId": "uuid", "name": "Kitchen laptop",
  "platform": "linux" | "windows" | "macos" | "android",
  "capabilities": { "shell": true, "files": true, "screen": true, "input": true, "uiTree": false },
  "tools": [ DeviceToolDescriptor ],            // only tools that are enabled AND supported right now
  "approvalMode": "confirm_risky" | "approve_all" | "full_trust" }
{ "type": "device_unregister", "deviceId": "uuid" }
{ "type": "device_attach", "deviceId": "uuid", "conversationId": "c_..." }
{ "type": "device_detach", "deviceId": "uuid", "conversationId": "c_..." }
{ "type": "device_tool_output", "requestId": "dreq_...", "stream": "stdout" | "stderr" | "log", "chunk": "..." }
{ "type": "device_tool_result", "requestId": "dreq_...", "ok": true,
  "content": [ { "type": "text", "text": "..." } | { "type": "image", "mimeType": "image/jpeg", "data": "<base64>" } ],
  "meta": { ... optional, tool-specific, e.g. exitCode, width/height/scale },
  "error": { "code": DeviceErrorCode, "message": "..." } }   // error present iff ok=false
```
The client re-sends `device_register` (and `device_attach` for each still-attached conversation) after every (re)connect and whenever settings, capabilities or the tool list change. Re-registering the same `deviceId` replaces the previous registration (latest socket wins).

### Server → client
```jsonc
{ "type": "device_registered", "deviceId": "uuid", "attachedConversationIds": ["c_..."] }
{ "type": "device_register_rejected", "deviceId": "uuid", "reason": "disabled_by_admin" | "unsupported_protocol" | "invalid" }
{ "type": "device_tool_call", "requestId": "dreq_...", "deviceId": "uuid", "conversationId": "c_...",
  "tool": "shell_exec", "args": { ... }, "timeoutMs": 120000 }
{ "type": "device_tool_cancel", "requestId": "dreq_...", "reason": "timeout" | "turn_cancelled" | "server_shutdown" }
{ "type": "device_state", "devices": [ { "deviceId", "name", "platform", "online": true, "attachedConversationIds": [] } ] }  // broadcastUser on every change
```
Server rules: a `device_tool_output`/`device_tool_result` is accepted only from the same socket and user that the request was sent to. Unknown `requestId`s are ignored. When the socket closes, every pending call on it rejects with `device_offline`. `device_attach` requires that the user owns the conversation.

### Error codes (`DeviceErrorCode`)
`denied_by_user`, `capability_disabled`, `not_supported`, `invalid_args`, `timeout`, `cancelled`, `execution_failed`, `device_offline`, `outside_scope`.

## Tool catalogue (canonical names; a device advertises the subset it supports)
`DeviceToolDescriptor = { name, description, inputSchema /* JSON Schema */, capability: "shell"|"files"|"screen"|"input"|"uiTree"|"apps"|"info", risk: "read"|"write"|"dangerous" }`

| Tool | Capability | Args | Result |
|---|---|---|---|
| `device_info` | info | `{}` | text JSON: OS, version, arch, hostname, screen size(s), working dir, shell, available tools |
| `shell_exec` | shell | `{command, cwd?, timeoutMs?, env?}` | streams stdout/stderr via `device_tool_output`; final text = combined tail (≤256 KB, truncated head with a marker); `meta.exitCode`. Linux/macOS `/bin/sh -lc` (or `$SHELL`); Windows `powershell -NoProfile -Command`; Android `/system/bin/sh -c` inside the app sandbox. |
| `fs_list` | files | `{path, depth?=1}` | text listing (name, type, size, mtime) |
| `fs_read` | files | `{path, offset?, length?, encoding?: "utf8"|"base64"}` | text, or base64 for binary (≤4 MB per call) |
| `fs_write` | files | `{path, content, encoding?: "utf8"|"base64", append?, mkdirs?=true}` | `meta.bytesWritten` |
| `fs_delete` | files | `{path, recursive?=false}` | ok |
| `fs_download` | files | `{url, path}` | downloads an http(s) URL to a path. When the URL is on the Ensemble server origin, attach the session cookie (lets the agent push build outputs from its container via `/api/conversations/:id/files/content`). `meta.bytes`, `meta.sha256` |
| `screen_capture` | screen | `{display?=0, maxWidth?=1600}` | image (JPEG); `meta: {width, height, scale, display}`. **All input coordinates use the coordinate space of the most recent `screen_capture`** and the device maps them back by `scale`. |
| `input_click` | input | `{x, y, button?="left", count?=1}` | ok |
| `input_type` | input | `{text}` | ok |
| `input_key` | input | `{keys}` e.g. `"ctrl+s"`, `"enter"`, Android `"back"|"home"|"recents"` | ok |
| `input_scroll` | input | `{x, y, dx, dy}` | ok |
| `input_drag` | input | `{x1, y1, x2, y2, durationMs?=300}` | ok |
| `ui_tree` | uiTree | `{maxDepth?=25, packageName?}` | text JSON of nodes `{id, class, text, desc, resourceId, bounds:[l,t,r,b] in screenshot space, clickable, editable, scrollable, children}` (Android required; desktop optional, `not_supported` is fine for v1) |
| `ui_action` | uiTree | `{nodeId, action: "click"|"long_click"|"set_text"|"scroll_forward"|"scroll_backward"|"focus", text?}` | ok |
| `app_launch` | apps | `{target}`: Android package name or URL; desktop executable/command or URL | ok |
| `app_install` | apps | `{path}` (Android only: APK path on device, e.g. from `fs_download`) | Android `PackageInstaller` session; the system confirmation is shown to the user. `meta.packageName` |

Output limits: text results are capped at 256 KB, images at about 1.5 MB (lower the JPEG quality or downscale to fit).

## Model exposure (server)
- **ACP mode:** built-in MCP endpoint `/api/mcp/device`, registered with `pushMcpEntry('device', '/api/mcp/device')` when the site setting is on and at least one device is attached to the conversation. Uses the existing per-conversation HMAC token.
- **Direct API mode:** append device tools to the tool list in `server/api-runner.ts` and run them through `callDeviceTool`. Stream chunks as `tool_call_update` `in_progress`.
- Tool names exposed to models: `device_<tool>` (e.g. `device_shell_exec`), plus `device_list`. Every tool takes an optional `device` argument (deviceId or name); it is required only when more than one device is attached. The input schema is the union of the attached devices' descriptors for that tool.
- Admin settings (site_settings + Admin Panel tab, per AGENTS.md): `device_control_enabled` (default **true**; devices still opt in), `device_tool_timeout_ms` (default 120000, max 900000), `device_allowed_tools` (JSON array; default = all).

## Client UI
1. **Settings → "Remote Control" tab:** master switch "Allow this device to be controlled"; device name; per-capability switches (Run commands, Files, Screen, Input/Accessibility, Apps); approval mode selector (3 modes, default `confirm_risky`); working directory picker (desktop; Android uses app storage); command allowlist editor (defaults: `ls, cat, pwd, echo, git, flutter, dart, npm, node, python, python3, pip, cargo, go, gradle, ./gradlew, adb, make, cmake, dotnet`); Android permission status rows with "Grant" buttons (Accessibility service, screen capture, install unknown apps, notifications); "Activity log" button; "Stop all" button.
2. **Composer toggle "Share this device"** pill (monitor/smartphone icon) next to the permission/mode pills. Visible only when the master switch is on and the device is registered. Sends attach/detach for the active conversation.
3. **Top banner while any conversation is attached** (same pattern as LiveCallBanner): "Remote control active · <current tool summary>" plus a **Stop** button. Android also shows an ongoing foreground-service notification with a Stop action.
4. **Approval dialog** (modal over the app; on Android also a heads-up notification with Allow/Deny when backgrounded): tool, conversation title, full command/args, cwd, three options, 120 s countdown.
5. **Activity log** view (dialog/panel): newest first, filter by conversation, clear button; persisted (cap 500 entries).

