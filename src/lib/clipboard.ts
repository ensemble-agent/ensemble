/**
 * Copies text to the clipboard using the async Clipboard API when available
 * in a secure context, falling back to a hidden textarea + execCommand('copy')
 * so copying works over plain HTTP origins as well.
 */
export async function copyToClipboard(text: string): Promise<boolean> {
  if (!text) return false;

  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall back to execCommand when clipboard API is blocked or unavailable
    }
  }

  if (typeof document === 'undefined') return false;

  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.top = '-9999px';
  textarea.style.left = '-9999px';
  textarea.style.opacity = '0';
  textarea.style.fontSize = '16px';
  document.body.appendChild(textarea);

  const activeEl = document.activeElement as HTMLElement | null;
  textarea.focus();
  textarea.select();
  textarea.setSelectionRange(0, text.length);

  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  } finally {
    document.body.removeChild(textarea);
    activeEl?.focus?.();
  }

  return ok;
}

const MIME_TO_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
  'image/bmp': 'bmp',
  'image/avif': 'avif',
  'image/heic': 'heic',
  'image/heif': 'heif',
  'application/pdf': 'pdf',
  'text/plain': 'txt',
  'text/markdown': 'md',
  'text/csv': 'csv',
  'application/json': 'json',
};

const GENERIC_CLIPBOARD_NAMES = new Set(['', 'image', 'image.png', 'image.jpg', 'image.jpeg', 'blob', 'file']);

function formatTimestampSuffix(now: number): string {
  const d = new Date(now);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(
    d.getMinutes()
  )}${pad(d.getSeconds())}`;
}

function normalizeClipboardFileName(file: File, index: number, now: number): string {
  const rawName = (file.name || '').trim();
  const isGeneric = GENERIC_CLIPBOARD_NAMES.has(rawName.toLowerCase());
  if (!isGeneric) return rawName;

  const mime = (file.type || '').toLowerCase();
  const rawExt = rawName.includes('.') ? rawName.split('.').pop()?.toLowerCase() : '';
  const ext = MIME_TO_EXT[mime] || rawExt || (mime.startsWith('image/') ? 'png' : 'bin');
  const prefix = mime.startsWith('image/') ? 'pasted-image' : 'pasted-file';
  const suffix = index > 0 ? `-${index + 1}` : '';
  return `${prefix}-${formatTimestampSuffix(now)}${suffix}.${ext}`;
}

function ensureNamedClipboardFile(file: File, index: number, now: number): File {
  const nextName = normalizeClipboardFileName(file, index, now);
  if (nextName === file.name) return file;
  if (typeof File === 'function') {
    return new File([file], nextName, {
      type: file.type || 'application/octet-stream',
      lastModified: file.lastModified || now,
    });
  }
  return file;
}

/**
 * Extracts image or file attachments from a paste event's DataTransfer object.
 * Checks both `clipboardData.items` (needed for screenshots and rich pastes in
 * Chromium/Safari/Firefox) and `clipboardData.files`, deduplicates them, and
 * assigns descriptive unique names to generic clipboard items (e.g. `image.png`).
 */
export function extractClipboardFiles(
  data: DataTransfer | null | undefined,
  now = Date.now()
): File[] {
  if (!data) return [];

  const rawFiles: File[] = [];
  const seen = new Set<string>();

  const pushFile = (file: File | null | undefined) => {
    if (!file) return;
    const key = `${file.name}\0${file.size}\0${file.type}\0${file.lastModified}`;
    if (seen.has(key)) return;
    seen.add(key);
    rawFiles.push(file);
  };

  if (data.items && data.items.length > 0) {
    for (let i = 0; i < data.items.length; i++) {
      const item = data.items[i];
      if (item && item.kind === 'file') {
        pushFile(item.getAsFile());
      }
    }
  }

  if (data.files && data.files.length > 0) {
    for (let i = 0; i < data.files.length; i++) {
      pushFile(data.files[i]);
    }
  }

  return rawFiles.map((file, idx) => ensureNamedClipboardFile(file, idx, now));
}
