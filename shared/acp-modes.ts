import type { AcpModeOption, PermissionPolicy } from './types.js';

const FULL_AUTO_PERMISSION_MODES = new Set([
  'bypasspermissions',
  'bypass-permissions',
  'bypass',
  'dontask',
  'dont-ask',
  'yolo',
  'agent-full-access',
  'full-access',
]);

const KNOWN_PERMISSION_MODES = new Set([
  ...FULL_AUTO_PERMISSION_MODES,
  'accept-edits',
  'acceptedits',
  'auto',
  'autoedit',
  'auto-edit',
  'auto-approve',
  'read-only',
  'readonly',
  'suggest',
]);

/**
 * Returns true when an ACP harness's advertised session modes include a true full-bypass
 * mode (e.g. Claude's bypassPermissions or Codex's agent-full-access). Antigravity's
 * 'auto' mode prompts before irreversible actions, so it does not count as full-auto.
 */
export function hasFullAutoPermissionMode(modes?: AcpModeOption[] | null): boolean {
  if (!modes || modes.length === 0) return false;
  return modes.some((m) => FULL_AUTO_PERMISSION_MODES.has(m.id.trim().toLowerCase()));
}

/**
 * Returns true when an ACP harness's advertised session modes already control
 * tool approval / permission policy (e.g. Antigravity's default / accept-edits / auto / plan,
 * Claude's default / acceptEdits / bypassPermissions, or Codex's read-only / auto / agent-full-access).
 */
export function isAgentPermissionModeList(modes?: AcpModeOption[] | null): boolean {
  if (!modes || modes.length === 0) return false;
  const ids = modes.map((m) => m.id.trim().toLowerCase());
  if (ids.some((id) => KNOWN_PERMISSION_MODES.has(id))) {
    return true;
  }
  return ids.includes('default') && ids.includes('plan');
}

/**
 * Picks an initial agent permission mode matching Ensemble's saved permissionPolicy
 * when starting a session whose current mode is still the default/ask mode.
 */
export function resolveModeIdForPermissionPolicy(
  modes: AcpModeOption[] | null | undefined,
  policy: PermissionPolicy
): string | null {
  if (!modes || modes.length === 0 || policy !== 'auto-all') return null;
  const preferredOrder = [
    'bypasspermissions',
    'bypass-permissions',
    'bypass',
    'dontask',
    'dont-ask',
    'yolo',
    'agent-full-access',
    'full-access',
    'auto-approve',
    'auto',
  ];
  for (const target of preferredOrder) {
    const match = modes.find((m) => m.id.trim().toLowerCase() === target);
    if (match) return match.id;
  }
  return null;
}

/**
 * Maps an explicit user agent permission mode selection back to Ensemble's server-side
 * PermissionPolicy so Ensemble's permission handler never stays stuck on stale 'auto-all'
 * when the user picks Default / Accept Edits / Auto / Plan, and auto-approves true full-bypass modes.
 */
export function derivePermissionPolicyForMode(
  modeId: string,
  currentPolicy: PermissionPolicy
): PermissionPolicy {
  const lower = modeId.trim().toLowerCase();
  if (FULL_AUTO_PERMISSION_MODES.has(lower)) {
    return 'auto-all';
  }
  if (lower === 'plan' || lower === 'read-only' || lower === 'readonly') {
    return 'auto-read';
  }
  if (
    lower === 'default' ||
    lower === 'ask' ||
    lower === 'accept-edits' ||
    lower === 'acceptedits' ||
    lower === 'autoedit' ||
    lower === 'auto-edit' ||
    lower === 'auto' ||
    lower === 'auto-approve' ||
    lower === 'suggest'
  ) {
    return currentPolicy === 'auto-read' && lower === 'default' ? 'auto-read' : 'ask';
  }
  return currentPolicy;
}

/**
 * Returns true when Ensemble's separate Tool Permissions selector should remain visible
 * alongside session/agent modes: when no full-bypass mode exists (e.g. Antigravity's
 * 'auto' prompts before irreversible actions) or when the active agent mode's implied
 * policy differs from the stored permissionPolicy (e.g. Docker-forced Codex full-access).
 */
export function shouldShowPermissionPolicyControl(
  modes: AcpModeOption[] | null | undefined,
  currentModeId: string | null | undefined,
  permissionPolicy: PermissionPolicy
): boolean {
  if (!hasFullAutoPermissionMode(modes)) return true;
  if (!currentModeId) return true;
  return derivePermissionPolicyForMode(currentModeId, permissionPolicy) !== permissionPolicy;
}
