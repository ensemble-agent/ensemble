export interface ParsedWorkspaceLink {
  path: string;
  line?: number;
}

/**
 * Parses markdown/tool links pointing to isolated chat workspace files (e.g.
 * `file:///workspace/src/app.ts#L10-L20`, `/workspace/notes.txt:42`, or `./index.html`).
 * External URLs (`http://`, `https://`, `mailto:`, `/p/...`, `/api/...`, `#anchor`) return null.
 */
export function parseWorkspaceLinkHref(
  href?: string | null,
  basePath?: string | null
): ParsedWorkspaceLink | null {
  if (!href) return null;
  let raw = href.trim();
  if (!raw) return null;

  if (/^(https?:|mailto:|tel:|data:|javascript:|blob:)/i.test(raw)) {
    return null;
  }
  if (raw.startsWith('#') || /^\/(p|api|share)\//.test(raw)) {
    return null;
  }

  let isExplicitWorkspace = false;
  let isAbsoluteLike = false;
  const scheme = /^(sandbox:|file:(\/\/(localhost)?)?)/i.exec(raw);
  if (scheme) {
    raw = raw.slice(scheme[0].length);
    isExplicitWorkspace = true;
    isAbsoluteLike = true;
  }

  let line: number | undefined;
  const hashLineMatch = /#L(\d+)(?:-L?\d+)?$/i.exec(raw);
  if (hashLineMatch) {
    line = Number(hashLineMatch[1]);
    raw = raw.slice(0, hashLineMatch.index);
  } else {
    const colonLineMatch = /:(\d+)(?::\d+)?$/.exec(raw);
    if (colonLineMatch) {
      line = Number(colonLineMatch[1]);
      raw = raw.slice(0, colonLineMatch.index);
    }
  }

  // Markdown rendering percent-encodes spaces and non-ASCII characters.
  try {
    raw = decodeURIComponent(raw);
  } catch {
    // a literal % in the file name
  }

  raw = raw.replace(/\\/g, '/');

  if (raw === '/workspace' || raw === '/workspace/') {
    return { path: '', line };
  }
  if (raw.startsWith('/workspace/')) {
    isExplicitWorkspace = true;
    isAbsoluteLike = true;
    raw = raw.slice('/workspace/'.length);
  } else if (raw.startsWith('./')) {
    isExplicitWorkspace = true;
    raw = raw.slice(2);
  } else if (raw.startsWith('/')) {
    // Other absolute paths count only when they name a file; the server looks it up in the workspace.
    if (!isExplicitWorkspace && !/\.[A-Za-z0-9]{1,10}$/.test(raw)) return null;
    isExplicitWorkspace = true;
    isAbsoluteLike = true;
    raw = raw.replace(/^\/+/, '');
  }

  // Anything still carrying a URL scheme is not a file in the workspace.
  if (!isExplicitWorkspace && /^[a-z][a-z0-9+.-]*:/i.test(raw)) return null;

  // Resolve relative paths against basePath directory (e.g. markdown artifact at /workspace/docs/report.md)
  let baseDirParts: string[] = [];
  if (!isAbsoluteLike && basePath?.trim()) {
    let cleanBase = basePath.trim().replace(/\\/g, '/');
    const baseScheme = /^(sandbox:|file:(\/\/(localhost)?)?)/i.exec(cleanBase);
    if (baseScheme) cleanBase = cleanBase.slice(baseScheme[0].length);
    if (cleanBase.startsWith('/workspace/')) {
      cleanBase = cleanBase.slice('/workspace/'.length);
    } else {
      cleanBase = cleanBase.replace(/^\/+/, '');
    }
    const baseParts = cleanBase.split('/').filter(Boolean);
    if (baseParts.length > 0 && !basePath.trim().endsWith('/')) {
      baseParts.pop();
    }
    if (!baseParts.some((p) => p === '..')) {
      baseDirParts = baseParts;
    }
  }

  const stack = [...baseDirParts];
  for (const part of raw.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (stack.length === 0) return null;
      stack.pop();
      continue;
    }
    stack.push(part);
  }

  const clean = stack.join('/');
  if (!clean) return isExplicitWorkspace ? { path: '', line } : null;

  return { path: clean, line };
}
