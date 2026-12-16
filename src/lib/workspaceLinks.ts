export interface ParsedWorkspaceLink {
  path: string;
  line?: number;
}

/**
 * Parses markdown/tool links pointing to isolated chat workspace files (e.g.
 * `file:///workspace/src/app.ts#L10-L20`, `/workspace/notes.txt:42`, or `./index.html`).
 * External URLs (`http://`, `https://`, `mailto:`, `/p/...`, `/api/...`, `#anchor`) return null.
 */
export function parseWorkspaceLinkHref(href?: string | null): ParsedWorkspaceLink | null {
  if (!href) return null;
  let raw = href.trim();
  if (!raw) return null;

  if (/^(https?:|mailto:|tel:|data:|javascript:|blob:)/i.test(raw)) {
    return null;
  }
  if (raw.startsWith('#') || raw.startsWith('/p/') || raw.startsWith('/api/')) {
    return null;
  }

  let isExplicitWorkspace = false;
  if (raw.startsWith('file://')) {
    raw = raw.slice('file://'.length);
    isExplicitWorkspace = true;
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

  raw = raw.replace(/\\/g, '/');

  if (raw === '/workspace' || raw === '/workspace/') {
    return { path: '', line };
  }
  if (raw.startsWith('/workspace/')) {
    isExplicitWorkspace = true;
    raw = raw.slice('/workspace/'.length);
  } else if (raw.startsWith('./')) {
    isExplicitWorkspace = true;
    raw = raw.slice(2);
  } else if (raw.startsWith('/')) {
    // Only treat root-relative non-/workspace paths as workspace if explicitly file://
    if (!isExplicitWorkspace) return null;
    raw = raw.replace(/^\/+/, '');
  }

  // Reject path traversal
  const parts = raw.split('/').filter(Boolean);
  if (parts.some((p) => p === '..')) return null;

  // For bare relative filenames like `notes.txt` or `src/app.ts`, require no scheme / reasonable filename
  const clean = parts.join('/');
  if (!clean) return isExplicitWorkspace ? { path: '', line } : null;
  if (!isExplicitWorkspace && !/^[a-zA-Z0-9._-]+(?:\/[a-zA-Z0-9._-]+)*$/.test(clean)) {
    return null;
  }

  return { path: clean, line };
}
