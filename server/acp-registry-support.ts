// Registry agents verified to work with Ensemble. Admins can override each one in the panel.
const TESTED_BY_DEFAULT = new Set([
  'opencode',
  'kiro',
  'github-copilot-cli',
  'antigravity-acp',
  'codex-acp',
]);

export function isTestedAgent(agentId: string, overrides: Map<string, boolean>): boolean {
  return overrides.get(agentId) ?? TESTED_BY_DEFAULT.has(agentId);
}
