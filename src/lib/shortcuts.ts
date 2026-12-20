export type GlobalShortcutAction =
  | 'new_chat'
  | 'focus_search'
  | 'toggle_sidebar'
  | 'prev_chat'
  | 'next_chat'
  | 'edit_last_prompt'
  | 'open_settings'
  | 'focus_composer';

export interface KeyboardShortcutDescriptor {
  id: GlobalShortcutAction | 'paste_attachment' | 'edit_last_prompt_up';
  label: string;
  keys: string[];
}

export const KEYBOARD_SHORTCUTS: KeyboardShortcutDescriptor[] = [
  { id: 'new_chat', label: 'New chat', keys: ['Ctrl/Cmd', 'Shift', 'O'] },
  { id: 'focus_search', label: 'Search & switch chats', keys: ['Ctrl/Cmd', 'K'] },
  { id: 'toggle_sidebar', label: 'Toggle sidebar', keys: ['Ctrl/Cmd', 'B'] },
  { id: 'prev_chat', label: 'Previous chat', keys: ['Alt', '↑'] },
  { id: 'next_chat', label: 'Next chat', keys: ['Alt', '↓'] },
  { id: 'edit_last_prompt', label: 'Edit last prompt', keys: ['Ctrl/Cmd', 'Shift', 'E'] },
  { id: 'edit_last_prompt_up', label: 'Edit last prompt (empty input)', keys: ['↑'] },
  { id: 'focus_composer', label: 'Focus message box', keys: ['Shift', 'Esc'] },
  { id: 'open_settings', label: 'Open settings', keys: ['Ctrl/Cmd', ','] },
  { id: 'paste_attachment', label: 'Paste image or file as attachment', keys: ['Ctrl/Cmd', 'V'] },
];

export interface ShortcutKeyEventLike {
  key: string;
  code?: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  isComposing?: boolean;
  defaultPrevented?: boolean;
}

export function isEditableElement(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as {
    tagName?: string;
    isContentEditable?: boolean;
    closest?: (selector: string) => unknown;
  };
  const tag = (el.tagName || '').toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (el.isContentEditable) return true;
  if (typeof el.closest === 'function') {
    if (el.closest('[contenteditable="true"], .xterm')) return true;
  }
  return false;
}

/**
 * Matches global navigation keyboard shortcuts.
 * Returns null if the key event should be ignored or handled normally by text editing.
 */
export function matchGlobalShortcut(
  event: ShortcutKeyEventLike,
  opts: { inEditable: boolean; hasModalOpen: boolean }
): GlobalShortcutAction | null {
  if (event.defaultPrevented || event.isComposing) return null;

  const mod = event.ctrlKey || event.metaKey;
  const key = (event.key || '').toLowerCase();

  // Never trigger global shortcuts while a modal dialog (Settings/Admin/Confirm/Share) is open.
  if (opts.hasModalOpen) return null;

  // Ctrl/Cmd + K: Search & switch chats
  if (mod && !event.altKey && !event.shiftKey && key === 'k') {
    return 'focus_search';
  }

  // Ctrl/Cmd + B or Ctrl/Cmd + Shift + S: Toggle sidebar
  if (
    (mod && !event.altKey && !event.shiftKey && key === 'b') ||
    (mod && !event.altKey && event.shiftKey && key === 's')
  ) {
    return 'toggle_sidebar';
  }

  // Ctrl/Cmd + Shift + O or Alt + N: New chat
  if (
    (mod && !event.altKey && event.shiftKey && key === 'o') ||
    (!mod && event.altKey && !event.shiftKey && key === 'n')
  ) {
    return 'new_chat';
  }

  // Ctrl/Cmd + ,: Open settings
  if (mod && !event.altKey && !event.shiftKey && (key === ',' || event.code === 'Comma')) {
    return 'open_settings';
  }

  // Ctrl/Cmd + Shift + E: Edit last user prompt
  if (mod && !event.altKey && event.shiftKey && key === 'e') {
    return 'edit_last_prompt';
  }

  // Alt + ArrowUp / ArrowDown or Ctrl/Cmd + Shift + [ / ]: Switch chats
  if (!mod && event.altKey && !event.shiftKey && key === 'arrowup') {
    return 'prev_chat';
  }
  if (!mod && event.altKey && !event.shiftKey && key === 'arrowdown') {
    return 'next_chat';
  }
  if (mod && !event.altKey && event.shiftKey && (key === '[' || event.code === 'BracketLeft')) {
    return 'prev_chat';
  }
  if (mod && !event.altKey && event.shiftKey && (key === ']' || event.code === 'BracketRight')) {
    return 'next_chat';
  }

  // Shift + Escape: Focus composer from anywhere
  if (!mod && !event.altKey && event.shiftKey && key === 'escape') {
    return 'focus_composer';
  }

  // Single '/' outside inputs: Focus composer
  if (!opts.inEditable && !mod && !event.altKey && !event.shiftKey && key === '/') {
    return 'focus_composer';
  }

  return null;
}

/**
 * Returns the adjacent conversation id in `direction` (-1 = previous, 1 = next).
 * Respects pinned conversations appearing first in sidebar order.
 */
export function cycleConversationId<T extends { id: string; pinned?: boolean; updatedAt: number }>(
  conversations: T[],
  activeId: string,
  direction: -1 | 1
): string | null {
  if (conversations.length === 0) return null;
  const ordered = [...conversations].sort((a, b) => {
    const pinDiff = (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0);
    if (pinDiff !== 0) return pinDiff;
    return b.updatedAt - a.updatedAt;
  });

  const idx = ordered.findIndex((c) => c.id === activeId);
  if (idx === -1) {
    return direction === 1 ? ordered[0].id : ordered[ordered.length - 1].id;
  }
  const nextIdx = (idx + direction + ordered.length) % ordered.length;
  return ordered[nextIdx].id;
}
