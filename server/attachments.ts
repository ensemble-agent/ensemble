import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, posix } from 'node:path';
import type { AttachmentCategory, ChatAttachment } from '../shared/types.js';
import { mapContainerPathToHost } from './acp-manager.js';
import { getUserWorkspaceDir } from './db.js';
import { isAttachmentCategoryAttachedToContext, sniffImageMimeType } from './workspace-files.js';

const MAX_INLINE_TEXT_CHARS = 48_000;
const MAX_INLINE_IMAGE_BYTES = 12 * 1024 * 1024;
const MAX_INLINE_PDF_BYTES = 10 * 1024 * 1024;
const MAX_INLINE_VIDEO_BYTES = 20 * 1024 * 1024;

export interface PreparedAttachmentBinary {
  id: string;
  name: string;
  workspacePath: string;
  containerPath: string;
  mimeType: string;
  size: number;
  category: AttachmentCategory;
  base64Data?: string;
  extractedText?: string;
}

export interface PreparedAttachmentContext {
  textSection: string;
  binaries: PreparedAttachmentBinary[];
  estimatedTokens: number;
}

function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${Math.max(0, Math.round(bytes))} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function sanitizeAttachmentWorkspacePath(rawPath: string): string {
  const cleaned = (rawPath || '').replace(/\\/g, '/').trim().replace(/^\/+/, '');
  const normalized = posix.normalize(cleaned);
  if (!normalized || normalized === '.' || normalized.startsWith('..') || !normalized.startsWith('uploads/')) {
    throw new Error(`Invalid attachment path: ${rawPath}`);
  }
  return normalized;
}

function decodeXmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, code) => String.fromCharCode(Number(code) || 32))
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => String.fromCharCode(parseInt(hex, 16) || 32));
}

function xmlToPlainText(xml: string): string {
  const withBreaks = xml
    .replace(/<\/(w:p|text:p|p|a:p|row|si|tr)>/gi, '\n')
    .replace(/<(w:tab|tab)\b[^>]*\/?>/gi, '\t')
    .replace(/<(w:br|br)\b[^>]*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  return decodeXmlEntities(withBreaks)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/ {2,}/g, ' ')
    .trim();
}

export function extractOfficeDocumentText(hostPath: string, ext: string): string | null {
  try {
    const entriesRaw = execFileSync('unzip', ['-Z1', hostPath], {
      encoding: 'utf8',
      timeout: 5000,
      maxBuffer: 1024 * 1024,
    });
    const entries = entriesRaw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);

    let targetEntries: string[] = [];
    if (ext === '.docx') {
      targetEntries = entries.filter(
        (e) => e === 'word/document.xml' || /^word\/(header|footer)\d*\.xml$/i.test(e)
      );
    } else if (ext === '.xlsx') {
      targetEntries = entries
        .filter((e) => e === 'xl/sharedStrings.xml' || /^xl\/worksheets\/sheet\d+\.xml$/i.test(e))
        .slice(0, 6);
    } else if (ext === '.pptx') {
      targetEntries = entries
        .filter((e) => /^ppt\/slides\/slide\d+\.xml$/i.test(e))
        .sort((a, b) => {
          const na = Number(a.match(/slide(\d+)\.xml/i)?.[1] ?? 0);
          const nb = Number(b.match(/slide(\d+)\.xml/i)?.[1] ?? 0);
          return na - nb;
        })
        .slice(0, 30);
    } else if (ext === '.odt' || ext === '.ods' || ext === '.odp') {
      targetEntries = entries.filter((e) => e === 'content.xml');
    }

    if (targetEntries.length === 0) return null;

    const parts: string[] = [];
    let totalChars = 0;
    for (const entryName of targetEntries) {
      const xml = execFileSync('unzip', ['-p', hostPath, entryName], {
        encoding: 'utf8',
        timeout: 5000,
        maxBuffer: 2 * 1024 * 1024,
      });
      const text = xmlToPlainText(xml);
      if (!text) continue;
      parts.push(text);
      totalChars += text.length;
      if (totalChars >= MAX_INLINE_TEXT_CHARS) break;
    }

    const joined = parts.join('\n\n').trim();
    if (!joined) return null;
    if (joined.length > MAX_INLINE_TEXT_CHARS) {
      return `${joined.slice(0, MAX_INLINE_TEXT_CHARS)}\n...[truncated at ${MAX_INLINE_TEXT_CHARS} chars]`;
    }
    return joined;
  } catch {
    return null;
  }
}

export function estimateAttachmentTokens(attachments?: ChatAttachment[]): number {
  if (!attachments || attachments.length === 0) return 0;
  let total = 0;
  for (const att of attachments) {
    if (!att.attachedToContext) {
      total += 24;
      continue;
    }
    if (att.category === 'image') {
      total += 768;
    } else if (att.category === 'video') {
      total += 2048;
    } else {
      total += Math.min(12000, Math.max(96, Math.ceil((att.size || 0) / 4)));
    }
  }
  return total;
}

export function prepareAttachmentContextForPrompt(params: {
  userId: string;
  conversationId: string;
  attachments?: ChatAttachment[];
}): PreparedAttachmentContext {
  const attachments = params.attachments;
  if (!attachments || attachments.length === 0) {
    return { textSection: '', binaries: [], estimatedTokens: 0 };
  }

  const workspaceHostDir = getUserWorkspaceDir(params.userId, params.conversationId);
  const summaryLines: string[] = [];
  const inlineTextSections: string[] = [];
  const binaries: PreparedAttachmentBinary[] = [];
  let estimatedChars = 0;

  for (const att of attachments) {
    let relPath: string;
    try {
      relPath = sanitizeAttachmentWorkspacePath(att.workspacePath);
    } catch {
      continue;
    }
    const containerPath = `/workspace/${relPath}`;
    let hostPath: string;
    try {
      hostPath = mapContainerPathToHost('/workspace', workspaceHostDir, containerPath);
    } catch {
      continue;
    }

    const exists = existsSync(hostPath);
    const actualSize = exists ? statSync(hostPath).size : att.size;
    const attachContext = Boolean(att.attachedToContext) && isAttachmentCategoryAttachedToContext(att.category);

    if (!attachContext || !exists) {
      summaryLines.push(
        `- \`${att.name}\` (${att.category}, ${formatByteSize(actualSize)}) -> saved at \`${containerPath}\` (available on disk in workspace; raw binary/database contents omitted from prompt context)`
      );
      continue;
    }

    if (att.category === 'text') {
      const raw = readFileSync(hostPath, 'utf8');
      const clipped =
        raw.length > MAX_INLINE_TEXT_CHARS
          ? `${raw.slice(0, MAX_INLINE_TEXT_CHARS)}\n...[truncated at ${MAX_INLINE_TEXT_CHARS} chars; full file is at ${containerPath}]`
          : raw;
      const ext = extname(att.name).replace(/^\./, '');
      summaryLines.push(
        `- \`${att.name}\` (text, ${formatByteSize(actualSize)}) -> saved at \`${containerPath}\` (attached inline)`
      );
      inlineTextSections.push(
        `### Attached Text File: ${att.name} (\`${containerPath}\`)\n\`\`\`${ext}\n${clipped}\n\`\`\``
      );
      binaries.push({
        id: att.id,
        name: att.name,
        workspacePath: relPath,
        containerPath,
        mimeType: att.mimeType,
        size: actualSize,
        category: att.category,
        extractedText: clipped,
      });
      estimatedChars += clipped.length;
      continue;
    }

    if (att.category === 'doc') {
      const ext = extname(att.name).toLowerCase();
      if (ext === '.pdf' || att.mimeType === 'application/pdf') {
        if (actualSize <= MAX_INLINE_PDF_BYTES) {
          const base64Data = readFileSync(hostPath).toString('base64');
          summaryLines.push(
            `- \`${att.name}\` (PDF document, ${formatByteSize(actualSize)}) -> saved at \`${containerPath}\` (attached to context)`
          );
          binaries.push({
            id: att.id,
            name: att.name,
            workspacePath: relPath,
            containerPath,
            mimeType: 'application/pdf',
            size: actualSize,
            category: att.category,
            base64Data,
          });
        } else {
          summaryLines.push(
            `- \`${att.name}\` (PDF document, ${formatByteSize(actualSize)}) -> saved at \`${containerPath}\` (exceeds ${formatByteSize(MAX_INLINE_PDF_BYTES)} inline context limit; inspect directly in workspace)`
          );
        }
        continue;
      }

      const extracted = extractOfficeDocumentText(hostPath, ext);
      if (extracted) {
        summaryLines.push(
          `- \`${att.name}\` (document, ${formatByteSize(actualSize)}) -> saved at \`${containerPath}\` (extracted text attached)`
        );
        inlineTextSections.push(
          `### Attached Document: ${att.name} (\`${containerPath}\`)\n${extracted}`
        );
        binaries.push({
          id: att.id,
          name: att.name,
          workspacePath: relPath,
          containerPath,
          mimeType: att.mimeType,
          size: actualSize,
          category: att.category,
          extractedText: extracted,
        });
        estimatedChars += extracted.length;
      } else {
        summaryLines.push(
          `- \`${att.name}\` (document, ${formatByteSize(actualSize)}) -> saved at \`${containerPath}\` (could not extract inline text; available on disk in workspace)`
        );
      }
      continue;
    }

    if (att.category === 'image') {
      if (actualSize <= MAX_INLINE_IMAGE_BYTES) {
        const data = readFileSync(hostPath);
        const mimeType = sniffImageMimeType(data) ?? (att.mimeType || 'image/png');
        const base64Data = data.toString('base64');
        summaryLines.push(
          `- \`${att.name}\` (image, ${mimeType}, ${formatByteSize(actualSize)}) -> saved at \`${containerPath}\` (attached to context)`
        );
        binaries.push({
          id: att.id,
          name: att.name,
          workspacePath: relPath,
          containerPath,
          mimeType,
          size: actualSize,
          category: att.category,
          base64Data,
        });
      } else {
        summaryLines.push(
          `- \`${att.name}\` (image, ${formatByteSize(actualSize)}) -> saved at \`${containerPath}\` (exceeds ${formatByteSize(MAX_INLINE_IMAGE_BYTES)} inline context limit; available in workspace)`
        );
      }
      continue;
    }

    if (att.category === 'video') {
      if (actualSize <= MAX_INLINE_VIDEO_BYTES) {
        const base64Data = readFileSync(hostPath).toString('base64');
        summaryLines.push(
          `- \`${att.name}\` (video, ${att.mimeType}, ${formatByteSize(actualSize)}) -> saved at \`${containerPath}\` (attached to context)`
        );
        binaries.push({
          id: att.id,
          name: att.name,
          workspacePath: relPath,
          containerPath,
          mimeType: att.mimeType || 'video/mp4',
          size: actualSize,
          category: att.category,
          base64Data,
        });
      } else {
        summaryLines.push(
          `- \`${att.name}\` (video, ${formatByteSize(actualSize)}) -> saved at \`${containerPath}\` (exceeds ${formatByteSize(MAX_INLINE_VIDEO_BYTES)} inline context limit; available in workspace)`
        );
      }
      continue;
    }
  }

  const sections: string[] = [];
  if (summaryLines.length > 0) {
    sections.push(`[Attached Files in Workspace]\n${summaryLines.join('\n')}`);
  }
  if (inlineTextSections.length > 0) {
    sections.push(inlineTextSections.join('\n\n'));
  }

  return {
    textSection: sections.join('\n\n'),
    binaries,
    estimatedTokens:
      Math.ceil(estimatedChars / 4) +
      binaries.filter((b) => b.category === 'image').length * 768 +
      binaries.filter((b) => b.category === 'video').length * 2048 +
      binaries.filter((b) => b.category === 'doc' && Boolean(b.base64Data)).length * 1024,
  };
}
