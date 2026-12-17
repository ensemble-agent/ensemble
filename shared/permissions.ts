import type { PermissionPolicy } from './types.js';

export const PERMISSION_POLICY_RANK: Record<PermissionPolicy, number> = {
  ask: 0,
  'auto-read': 1,
  'auto-all': 2,
};

export function normalizePermissionPolicy(raw: unknown): PermissionPolicy | null {
  if (raw === 'ask' || raw === 'auto-read' || raw === 'auto-all') {
    return raw;
  }
  return null;
}

export function minPermissionPolicy(
  policies: Array<PermissionPolicy | null | undefined>
): PermissionPolicy {
  let best: PermissionPolicy = 'auto-all';
  for (const p of policies) {
    const norm = normalizePermissionPolicy(p);
    if (norm && PERMISSION_POLICY_RANK[norm] < PERMISSION_POLICY_RANK[best]) {
      best = norm;
    }
  }
  return best;
}

export function clampPermissionPolicy(
  policy: PermissionPolicy | null | undefined,
  maxPolicy: PermissionPolicy | null | undefined
): PermissionPolicy {
  const norm = normalizePermissionPolicy(policy) ?? 'ask';
  const maxNorm = normalizePermissionPolicy(maxPolicy) ?? 'auto-all';
  return PERMISSION_POLICY_RANK[norm] <= PERMISSION_POLICY_RANK[maxNorm] ? norm : maxNorm;
}

export function isPermissionPolicyAllowed(
  policy: PermissionPolicy,
  maxPolicy: PermissionPolicy | null | undefined
): boolean {
  const maxNorm = normalizePermissionPolicy(maxPolicy) ?? 'auto-all';
  return PERMISSION_POLICY_RANK[policy] <= PERMISSION_POLICY_RANK[maxNorm];
}

export function resolveEffectivePermissionSettings(input: {
  providerDefault?: PermissionPolicy | null;
  providerMax?: PermissionPolicy | null;
  modelDefault?: PermissionPolicy | null;
  modelMax?: PermissionPolicy | null;
  agentDefault?: PermissionPolicy | null;
  agentMax?: PermissionPolicy | null;
  userOverride?: PermissionPolicy | null;
}): {
  defaultPermissionPolicy: PermissionPolicy;
  maxPermissionPolicy: PermissionPolicy;
} {
  const maxPermissionPolicy = minPermissionPolicy([
    input.providerMax,
    input.modelMax,
    input.agentMax,
  ]);

  const rawDefault =
    normalizePermissionPolicy(input.userOverride) ??
    normalizePermissionPolicy(input.agentDefault) ??
    normalizePermissionPolicy(input.modelDefault) ??
    normalizePermissionPolicy(input.providerDefault) ??
    'ask';

  return {
    defaultPermissionPolicy: clampPermissionPolicy(rawDefault, maxPermissionPolicy),
    maxPermissionPolicy,
  };
}
