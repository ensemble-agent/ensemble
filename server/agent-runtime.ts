import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import type { AgentConfig } from '../shared/types.js';
import { getAgentFileHostPath, getUserWorkspaceDir, listAgentFiles } from './db.js';

const TEXT_MIME_PREFIXES = ['text/', 'application/json', 'application/xml', 'application/javascript'];
const MAX_INLINE_FILE_BYTES = 12 * 1024;
const MAX_INLINE_TOTAL_BYTES = 24 * 1024;

function isProbablyTextMime(mimeType: string, filename: string): boolean {
  if (TEXT_MIME_PREFIXES.some((p) => mimeType.startsWith(p))) return true;
  return /\.(md|txt|csv|tsv|json|ya?ml|xml|html?|css|js|jsx|ts|tsx|py|sh|sql|toml|ini|env)$/i.test(
    filename
  );
}

/**
 * Copies attached agent knowledge files into `/workspace/agent-files/<filename>` for a
 * conversation workspace (skipping files that are already up to date).
 */
export function syncAgentFilesToWorkspace(params: {
  agentId: string;
  userId: string;
  conversationId: string;
}): string[] {
  const files = listAgentFiles(params.agentId);
  if (files.length === 0) return [];
  const wsDir = getUserWorkspaceDir(params.userId, params.conversationId);
  const destRoot = resolve(wsDir, 'agent-files');
  mkdirSync(destRoot, { recursive: true });

  const containerPaths: string[] = [];
  for (const f of files) {
    const src = getAgentFileHostPath(f.id, params.agentId);
    if (!src) continue;
    const dest = resolve(destRoot, f.filename);
    try {
      const shouldCopy =
        !existsSync(dest) || statSync(src.hostPath).mtimeMs > statSync(dest).mtimeMs;
      if (shouldCopy) {
        copyFileSync(src.hostPath, dest);
      }
      containerPaths.push(`/workspace/agent-files/${f.filename}`);
    } catch {
      // ignore copy errors for individual files
    }
  }
  return containerPaths;
}

export function buildAgentContextAddon(params: {
  agent: AgentConfig;
  workspaceCwd: string;
}): string {
  const sections: string[] = [];
  const disabled: string[] = [];
  const tools = params.agent.enabledTools;
  if (!tools.workspaceRead) disabled.push('workspace file reading');
  if (!tools.workspaceWrite) disabled.push('workspace file writing/editing');
  if (!tools.terminal) disabled.push('terminal/shell execution');
  if (!tools.ports) disabled.push('port forwarding');
  if (!tools.artifacts) disabled.push('artifact publishing');
  if (disabled.length > 0) {
    sections.push(
      `Tool restrictions for this agent: ${disabled.join(', ')} ${disabled.length === 1 ? 'is' : 'are'} disabled.`
    );
  }

  const files = listAgentFiles(params.agent.id);
  if (files.length > 0) {
    const fileLines: string[] = [
      `Attached agent knowledge files (also mirrored in ${params.workspaceCwd}/agent-files/):`,
    ];
    let usedInlineBytes = 0;
    for (const f of files) {
      fileLines.push(`- ${params.workspaceCwd}/agent-files/${f.filename} (${f.size} bytes)`);
      if (
        usedInlineBytes < MAX_INLINE_TOTAL_BYTES &&
        f.size <= MAX_INLINE_FILE_BYTES &&
        isProbablyTextMime(f.mimeType, f.filename)
      ) {
        const src = getAgentFileHostPath(f.id, params.agent.id);
        if (src) {
          try {
            const content = readFileSync(src.hostPath, 'utf8');
            if (usedInlineBytes + content.length <= MAX_INLINE_TOTAL_BYTES) {
              usedInlineBytes += content.length;
              fileLines.push(`\`\`\`${f.filename}\n${content}\n\`\`\``);
            }
          } catch {
            // ignore
          }
        }
      }
    }
    sections.push(fileLines.join('\n'));
  }

  return sections.join('\n\n');
}
