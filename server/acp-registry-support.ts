// Agents the Ensemble team has confirmed working. Deliberately not editable by site admins.
const TESTED_AGENTS = new Set([
  'opencode',
  'kiro',
  'github-copilot-cli',
  'antigravity-acp',
  'codex-acp',
]);

export function isTestedAgent(agentId: string): boolean {
  return TESTED_AGENTS.has(agentId);
}
