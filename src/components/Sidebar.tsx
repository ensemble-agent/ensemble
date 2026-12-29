import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion, useMotionValue, useTransform } from 'framer-motion';
import {
  Archive,
  ArchiveRestore,
  ChevronRight,
  ChevronUp,
  Download,
  Folder,
  FolderOpen,
  FolderPlus,
  Keyboard,
  Loader2,
  LogOut,
  MailCheck,
  MailOpen,
  MessageSquare,
  Moon,
  PanelLeftClose,
  Pencil,
  PenLine,
  Pin,
  Plus,
  Search,
  Settings,
  Share2,
  ShieldCheck,
  SquarePen,
  Sun,
  Trash2,
  X,
} from 'lucide-react';
import type {
  Conversation,
  ConversationSearchResult,
  ModelIconKey,
  Project,
  UserModelOption,
  UserPublic,
} from '../../shared/types';
import { conversationExportUrl, searchConversations } from '../lib/api';
import { ModelIcon } from './ModelIcon';

interface SidebarProps {
  open: boolean;
  searchFocusToken?: number;
  user: UserPublic;
  models: UserModelOption[];
  conversations: Conversation[];
  projects: Project[];
  projectsEnabled: boolean;
  activeConversationId: string;
  activeProjectId: string | null;
  runningConversationIds?: Set<string>;
  activeMainTab: 'chat' | 'workspace' | 'project';
  darkMode: boolean;
  draftsByConversation?: Record<string, string>;
  newChatDraft?: { text: string; projectId: string | null } | null;
  isNewChatActive?: boolean;
  onSelectNewChatDraft?: () => void;
  onDiscardNewChatDraft?: () => void;
  onToggleTheme: () => void;
  onSelectConversation: (id: string) => void;
  onNewChat: (projectId?: string | null) => void;
  onSelectProject: (projectId: string) => void;
  onCreateProject: (name: string) => Promise<void>;
  onDeleteConversation: (id: string) => void;
  onTogglePin: (conv: Conversation) => void;
  onRenameConversation?: (conv: Conversation, newTitle: string) => Promise<void> | void;
  onToggleArchive?: (conv: Conversation) => Promise<void> | void;
  onSetConversationRead?: (conv: Conversation, unread: boolean) => Promise<void> | void;
  sharingEnabled?: boolean;
  chatCollaborationEnabled?: boolean;
  onShareConversation?: (conv: Conversation) => void;
  onOpenAdmin: () => void;
  onOpenSettings: () => void;
  onOpenShortcuts?: () => void;
  onLogout: () => void;
  onClose: () => void;
}

function groupConversations(items: Conversation[]) {
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfYesterday = startOfToday - 86_400_000;
  const startOfWeek = startOfToday - 6 * 86_400_000;

  const pinned: Conversation[] = [];
  const today: Conversation[] = [];
  const yesterday: Conversation[] = [];
  const week: Conversation[] = [];
  const older: Conversation[] = [];

  for (const c of items) {
    if (c.pinned) pinned.push(c);
    else if (c.updatedAt >= startOfToday) today.push(c);
    else if (c.updatedAt >= startOfYesterday) yesterday.push(c);
    else if (c.updatedAt >= startOfWeek) week.push(c);
    else older.push(c);
  }

  return [
    { label: 'Pinned', items: pinned },
    { label: 'Today', items: today },
    { label: 'Yesterday', items: yesterday },
    { label: 'Previous 7 Days', items: week },
    { label: 'Older', items: older },
  ].filter((g) => g.items.length > 0);
}

const DEFAULT_SIDEBAR_WIDTH_PX = 260;
const MIN_SIDEBAR_WIDTH_PX = 200;
const MAX_SIDEBAR_WIDTH_PX = 420;
const SIDEBAR_WIDTH_STORAGE_KEY = 'ensemble_sidebar_width_px';

function clampSidebarWidth(value: number): number {
  return Math.min(MAX_SIDEBAR_WIDTH_PX, Math.max(MIN_SIDEBAR_WIDTH_PX, Math.round(value)));
}

function readStoredSidebarWidth(): number {
  if (typeof window === 'undefined') return DEFAULT_SIDEBAR_WIDTH_PX;
  try {
    const raw = window.localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY);
    if (!raw) return DEFAULT_SIDEBAR_WIDTH_PX;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? clampSidebarWidth(parsed) : DEFAULT_SIDEBAR_WIDTH_PX;
  } catch {
    return DEFAULT_SIDEBAR_WIDTH_PX;
  }
}

function saveSidebarWidth(value: number): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, String(clampSidebarWidth(value)));
  } catch {
    // ignore storage failures
  }
}

export function Sidebar({
  open,
  searchFocusToken = 0,
  user,
  models,
  conversations,
  projects,
  projectsEnabled,
  activeConversationId,
  activeProjectId,
  runningConversationIds,
  activeMainTab,
  darkMode,
  draftsByConversation,
  newChatDraft,
  isNewChatActive = false,
  onSelectNewChatDraft,
  onDiscardNewChatDraft,
  onToggleTheme,
  onSelectConversation,
  onNewChat,
  onSelectProject,
  onCreateProject,
  onDeleteConversation,
  onTogglePin,
  onRenameConversation,
  onToggleArchive,
  onSetConversationRead,
  sharingEnabled = false,
  chatCollaborationEnabled = true,
  onShareConversation,
  onOpenAdmin,
  onOpenSettings,
  onOpenShortcuts,
  onLogout,
  onClose,
}: SidebarProps) {
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [creatingProjectOpen, setCreatingProjectOpen] = useState(false);
  const [newProjectName, setNewProjectName] = useState('');
  const [creatingProjectBusy, setCreatingProjectBusy] = useState(false);
  const [expandedProjectIds, setExpandedProjectIds] = useState<Set<string>>(new Set());
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [archivedExpanded, setArchivedExpanded] = useState(false);
  const [editingConvId, setEditingConvId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');
  const [editingBusy, setEditingBusy] = useState(false);
  const [contextMenu, setContextMenu] = useState<{
    conv: Conversation;
    x: number;
    y: number;
  } | null>(null);
  const [ftsResults, setFtsResults] = useState<ConversationSearchResult[] | null>(null);
  const [ftsLoading, setFtsLoading] = useState(false);
  const accountMenuRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const contextMenuRef = useRef<HTMLDivElement>(null);
  const touchSwipeRef = useRef<{ x: number; y: number } | null>(null);
  const wheelSwipeTriggeredRef = useRef(0);
  const rawDrawerX = useMotionValue(0);
  const clampedDrawerX = useTransform(rawDrawerX, (v) => Math.min(0, v));
  const lastSearchFocusRef = useRef(searchFocusToken);
  const [isMobile, setIsMobile] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 768 : false
  );
  const [sidebarWidthPx, setSidebarWidthPx] = useState<number>(readStoredSidebarWidth);
  const [draggingWidth, setDraggingWidth] = useState(false);

  const startResize = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0 || isMobile) return;
      e.preventDefault();
      e.stopPropagation();

      setDraggingWidth(true);
      const prevCursor = document.body.style.cursor;
      const prevUserSelect = document.body.style.userSelect;
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';

      let latestWidth = sidebarWidthPx;

      const onPointerMove = (moveEvent: PointerEvent) => {
        latestWidth = clampSidebarWidth(moveEvent.clientX);
        setSidebarWidthPx(latestWidth);
      };

      const onPointerUp = () => {
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', onPointerUp);
        window.removeEventListener('pointercancel', onPointerUp);
        document.body.style.cursor = prevCursor;
        document.body.style.userSelect = prevUserSelect;
        setDraggingWidth(false);
        saveSidebarWidth(latestWidth);
      };

      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', onPointerUp);
      window.addEventListener('pointercancel', onPointerUp);
    },
    [isMobile, sidebarWidthPx]
  );

  const handleSwipeTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length !== 1) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('input, textarea')) return;
    touchSwipeRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
  };

  const handleSwipeTouchEnd = (e: React.TouchEvent) => {
    const start = touchSwipeRef.current;
    touchSwipeRef.current = null;
    if (!start || e.changedTouches.length !== 1) return;
    const dx = e.changedTouches[0].clientX - start.x;
    const dy = e.changedTouches[0].clientY - start.y;
    if (dx < -44 && Math.abs(dx) > Math.abs(dy) * 1.15) {
      onClose();
    }
  };

  const handleSidebarWheel = (e: React.WheelEvent) => {
    if (e.deltaX > 36 && Math.abs(e.deltaX) > Math.abs(e.deltaY) * 1.8) {
      const now = Date.now();
      if (now - wheelSwipeTriggeredRef.current > 450) {
        wheelSwipeTriggeredRef.current = now;
        onClose();
      }
    }
  };

  useEffect(() => {
    if (!accountMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (accountMenuRef.current && !accountMenuRef.current.contains(e.target as Node)) {
        setAccountMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setAccountMenuOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [accountMenuOpen]);

  useEffect(() => {
    if (searchFocusToken === lastSearchFocusRef.current) return;
    lastSearchFocusRef.current = searchFocusToken;
    setSearchOpen(true);
    const id = window.requestAnimationFrame(() => {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    });
    return () => window.cancelAnimationFrame(id);
  }, [searchFocusToken]);

  useEffect(() => {
    if (open) rawDrawerX.set(0);
  }, [open, rawDrawerX]);

  useEffect(() => {
    const mq = window.matchMedia('(max-width: 767px)');
    const update = () => setIsMobile(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);

  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    const onDown = (e: MouseEvent) => {
      if (contextMenuRef.current && !contextMenuRef.current.contains(e.target as Node)) {
        close();
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  }, [contextMenu]);

  useEffect(() => {
    if (!editingConvId) return;
    const raf = window.requestAnimationFrame(() => {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [editingConvId]);

  useEffect(() => {
    const trimmed = query.trim();
    if (!searchOpen || trimmed.length < 2) {
      setFtsResults(null);
      setFtsLoading(false);
      return;
    }
    let cancelled = false;
    setFtsLoading(true);
    const timer = window.setTimeout(async () => {
      try {
        const res = await searchConversations(trimmed, true);
        if (!cancelled) setFtsResults(res);
      } catch {
        if (!cancelled) setFtsResults(null);
      } finally {
        if (!cancelled) setFtsLoading(false);
      }
    }, 220);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query, searchOpen]);

  const startRename = (conv: Conversation) => {
    setContextMenu(null);
    setEditingConvId(conv.id);
    setEditingTitle(conv.title);
  };

  const commitRename = async (conv: Conversation) => {
    const next = editingTitle.trim();
    setEditingConvId(null);
    if (!next || next === conv.title || editingBusy) return;
    setEditingBusy(true);
    try {
      await onRenameConversation?.(conv, next);
    } finally {
      setEditingBusy(false);
    }
  };

  const triggerExport = (conv: Conversation, format: 'md' | 'json') => {
    setContextMenu(null);
    const url = conversationExportUrl(conv.id, format);
    const a = document.createElement('a');
    a.href = url;
    a.download = '';
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  const openContextMenu = (e: React.MouseEvent, conv: Conversation) => {
    e.preventDefault();
    e.stopPropagation();
    const menuWidth = 212;
    const menuHeight = 320;
    const x = Math.max(8, Math.min(e.clientX, window.innerWidth - menuWidth - 8));
    const y = Math.max(8, Math.min(e.clientY, window.innerHeight - menuHeight - 8));
    setContextMenu({ conv, x, y });
  };

  const activeConversations = useMemo(
    () => conversations.filter((c) => !c.archived),
    [conversations]
  );
  const archivedConversations = useMemo(
    () => conversations.filter((c) => c.archived),
    [conversations]
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return activeConversations;
    return activeConversations.filter((c) => c.title.toLowerCase().includes(q));
  }, [activeConversations, query]);

  const ftsByConvId = useMemo(() => {
    const map = new Map<string, ConversationSearchResult>();
    if (ftsResults) {
      for (const r of ftsResults) map.set(r.conversation.id, r);
    }
    return map;
  }, [ftsResults]);

  const renderHighlightedSnippet = (snippet: string, needle: string) => {
    const q = needle.trim();
    if (!q || !snippet) return snippet;
    const idx = snippet.toLowerCase().indexOf(q.toLowerCase());
    if (idx === -1) return snippet;
    return (
      <>
        {snippet.slice(0, idx)}
        <mark className="rounded bg-amber-400/25 px-0.5 text-[var(--cgpt-text)]">
          {snippet.slice(idx, idx + q.length)}
        </mark>
        {snippet.slice(idx + q.length)}
      </>
    );
  };

  const projectIdSet = useMemo(() => new Set(projects.map((p) => p.id)), [projects]);
  const unassignedConversations = useMemo(
    () => filtered.filter((c) => !c.projectId || !projectIdSet.has(c.projectId)),
    [filtered, projectIdSet]
  );

  const modelIconMap = useMemo(() => {
    const map = new Map<string, ModelIconKey>();
    for (const m of models) {
      map.set(m.id, m.iconKey);
    }
    return map;
  }, [models]);

  const groups = useMemo(() => groupConversations(unassignedConversations), [unassignedConversations]);

  const toggleProjectExpanded = (projectId: string) => {
    setExpandedProjectIds((prev) => {
      const next = new Set(prev);
      if (next.has(projectId)) next.delete(projectId);
      else next.add(projectId);
      return next;
    });
  };

  const hasNewChatDraft = Boolean(
    newChatDraft?.text?.trim() &&
      (!query.trim() || newChatDraft.text.toLowerCase().includes(query.trim().toLowerCase()))
  );
  const newChatDraftProjectMatched = Boolean(
    hasNewChatDraft && newChatDraft?.projectId && projectIdSet.has(newChatDraft.projectId)
  );

  const renderNewChatDraftRow = () => {
    if (!hasNewChatDraft || !newChatDraft) return null;
    const snippet = newChatDraft.text.trim().replace(/\s+/g, ' ');
    return (
      <div
        key="unsent-new-chat-draft"
        className={`group relative flex items-center rounded-lg border px-2.5 py-2 text-[13.5px] transition ${
          isNewChatActive
            ? 'border-[var(--cgpt-border)] bg-[var(--cgpt-surface)] font-medium text-[var(--cgpt-text)]'
            : 'border-[var(--cgpt-border)]/75 bg-[var(--cgpt-surface)]/45 text-[var(--cgpt-text)] hover:bg-[var(--cgpt-surface-hover)]'
        }`}
      >
        <button
          type="button"
          onClick={() => onSelectNewChatDraft?.()}
          className="flex min-w-0 flex-1 items-start gap-2 py-0.5 text-left"
        >
          <PenLine className="mt-0.5 h-4 w-4 shrink-0 text-amber-500/75" />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <span className="truncate font-medium">Unsent Draft</span>
              <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)]/60 px-1.5 py-0.5 text-[10px] font-medium text-[var(--cgpt-text-secondary)]">
                <span className="h-1.5 w-1.5 rounded-full bg-amber-500/70" />
                Draft
              </span>
            </div>
            <div className="truncate text-[11.5px] text-[var(--cgpt-text-secondary)]">
              {snippet}
            </div>
          </div>
        </button>
        {onDiscardNewChatDraft && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onDiscardNewChatDraft();
            }}
            aria-label="Discard draft"
            title="Discard draft"
            className="ml-1 shrink-0 rounded-md p-1.5 text-[var(--cgpt-text-muted)] opacity-80 transition hover:bg-black/10 hover:text-rose-500 dark:hover:bg-white/10 md:opacity-0 md:group-hover:opacity-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
    );
  };

  const renderConversationRow = (conv: Conversation, searchMatch?: ConversationSearchResult) => {
    const isActive = activeMainTab === 'chat' && conv.id === activeConversationId;
    const isRunning = Boolean(conv.isRunning || runningConversationIds?.has(conv.id));
    const unread = !isActive && (conv.unreadCount ?? 0) > 0 ? conv.unreadCount ?? 0 : 0;
    const isEditing = editingConvId === conv.id;
    const draftText = draftsByConversation?.[conv.id]?.trim() ?? '';
    const hasDraft = draftText.length > 0;
    return (
      <div
        key={conv.id}
        draggable={chatCollaborationEnabled && !isEditing}
        onContextMenu={(e) => openContextMenu(e, conv)}
        onDragStart={(e) => {
          if (!chatCollaborationEnabled || isEditing) return;
          e.dataTransfer.setData(
            'application/x-ensemble-chat-ref',
            JSON.stringify({ id: conv.id, title: conv.title })
          );
          e.dataTransfer.setData('text/plain', `@chat:${conv.title}`);
          e.dataTransfer.effectAllowed = 'copyLink';
        }}
        title={
          chatCollaborationEnabled && !isEditing
            ? 'Click to open, right-click for actions, or drag to prompt bar to reference'
            : undefined
        }
        className={`group relative flex items-center rounded-lg px-2.5 py-2 text-[14px] transition md:text-[13.5px] ${
          chatCollaborationEnabled && !isEditing ? 'cursor-grab active:cursor-grabbing' : ''
        } ${
          hasDraft
            ? isActive
              ? 'border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)] font-medium text-[var(--cgpt-text)]'
              : 'border border-[var(--cgpt-border)]/75 bg-[var(--cgpt-surface)]/45 text-[var(--cgpt-text)] hover:bg-[var(--cgpt-surface-hover)]'
            : isActive
              ? 'bg-[var(--cgpt-surface)] font-medium text-[var(--cgpt-text)]'
              : 'text-[var(--cgpt-text)] hover:bg-[var(--cgpt-surface-hover)]/70'
        }`}
      >
        {isEditing ? (
          <div className="flex min-w-0 flex-1 items-center gap-2 py-0.5">
            <ModelIcon
              iconKey={modelIconMap.get(conv.modelEntryId) ?? 'ensemble'}
              className="h-4 w-4 shrink-0"
            />
            <input
              ref={renameInputRef}
              value={editingTitle}
              onChange={(e) => setEditingTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void commitRename(conv);
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  setEditingConvId(null);
                }
              }}
              onBlur={() => void commitRename(conv)}
              className="min-w-0 flex-1 rounded-md border border-[var(--cgpt-text-muted)] bg-[var(--cgpt-bg)] px-1.5 py-0.5 text-[13px] text-[var(--cgpt-text)] outline-none"
            />
          </div>
        ) : (
          <button
            type="button"
            onClick={() => onSelectConversation(conv.id)}
            onDoubleClick={(e) => {
              if (!onRenameConversation) return;
              e.preventDefault();
              startRename(conv);
            }}
            className={`flex min-w-0 flex-1 items-start gap-2 py-0.5 text-left ${
              sharingEnabled && onShareConversation
                ? 'md:group-hover:pr-[6.75rem] md:group-focus-within:pr-[6.75rem]'
                : 'md:group-hover:pr-[4.5rem] md:group-focus-within:pr-[4.5rem]'
            }`}
          >
            <ModelIcon
              iconKey={modelIconMap.get(conv.modelEntryId) ?? 'ensemble'}
              className="mt-0.5 h-4 w-4 shrink-0"
            />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5">
                <span className="min-w-0 flex-1 truncate">{conv.title}</span>
                {unread > 0 && (
                  <span
                    className="inline-flex h-4 min-w-[16px] shrink-0 items-center justify-center rounded-full bg-sky-500 px-1 text-[10px] font-semibold text-white"
                    aria-label={`${unread} unread`}
                  >
                    {unread > 99 ? '99+' : unread}
                  </span>
                )}
                {hasDraft && (
                  <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)]/60 px-1.5 py-0.5 text-[9.5px] font-medium text-[var(--cgpt-text-secondary)]">
                    <span className="h-1.5 w-1.5 rounded-full bg-amber-500/70" />
                    Draft
                  </span>
                )}
                {isRunning && (
                  <Loader2
                    className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--cgpt-text-secondary)]"
                    aria-label="Running"
                  />
                )}
              </div>
              {searchMatch?.snippet ? (
                <div className="mt-0.5 line-clamp-2 text-[11px] leading-snug text-[var(--cgpt-text-muted)]">
                  {renderHighlightedSnippet(searchMatch.snippet, query)}
                </div>
              ) : hasDraft ? (
                <div className="truncate text-[11px] text-[var(--cgpt-text-secondary)]">
                  {draftText.replace(/\s+/g, ' ')}
                </div>
              ) : null}
            </div>
          </button>
        )}

        {!isEditing && (
          <div
            className={`ml-2 flex shrink-0 items-center gap-0.5 rounded-r-lg transition-opacity md:pointer-events-none md:absolute md:inset-y-0 md:right-0 md:ml-0 md:pr-1.5 md:pl-6 md:opacity-0 md:group-focus-within:pointer-events-auto md:group-focus-within:opacity-100 md:group-hover:pointer-events-auto md:group-hover:opacity-100 ${
              isActive
                ? 'opacity-100 md:bg-gradient-to-l md:from-[var(--cgpt-surface)] md:via-[var(--cgpt-surface)] md:to-transparent'
                : 'opacity-80 md:bg-gradient-to-l md:from-[var(--cgpt-surface-hover)] md:via-[var(--cgpt-surface-hover)] md:to-transparent'
            }`}
          >
            <button
              type="button"
              onClick={() => onTogglePin(conv)}
              aria-label={conv.pinned ? 'Unpin' : 'Pin'}
              title={conv.pinned ? 'Unpin' : 'Pin'}
              className={`rounded-md p-1.5 hover:bg-black/10 dark:hover:bg-white/10 ${
                conv.pinned ? 'text-[var(--cgpt-text)]' : 'text-[var(--cgpt-text-muted)]'
              }`}
            >
              <Pin className="h-3.5 w-3.5" />
            </button>
            {sharingEnabled && onShareConversation && (
              <button
                type="button"
                onClick={() => onShareConversation(conv)}
                aria-label={conv.shareMode ? 'Manage chat sharing' : 'Share chat'}
                title={
                  conv.shareMode === 'public'
                    ? 'Shared with anyone with link'
                    : conv.shareMode === 'registered'
                      ? 'Shared with registered users only'
                      : 'Share chat'
                }
                className={`rounded-md p-1.5 hover:bg-black/10 dark:hover:bg-white/10 ${
                  conv.shareMode
                    ? 'text-sky-500 dark:text-sky-400'
                    : 'text-[var(--cgpt-text-muted)]'
                }`}
              >
                <Share2 className="h-3.5 w-3.5" />
              </button>
            )}
            <button
              type="button"
              onClick={() => onDeleteConversation(conv.id)}
              aria-label="Delete chat"
              title="Delete chat"
              className="rounded-md p-1.5 text-[var(--cgpt-text-muted)] hover:bg-black/10 hover:text-rose-500 dark:hover:bg-white/10"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </div>
    );
  };

  const sidebarContent = (
    <div className="flex h-full w-full flex-col pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]">
      <div className="flex h-14 items-center justify-between px-3">
        <div className="flex min-w-0 items-center gap-1.5">
          <button
            type="button"
            onClick={onClose}
            aria-label="Close sidebar"
            className="flex h-10 w-10 items-center justify-center rounded-lg text-[var(--cgpt-text-secondary)] transition hover:bg-[var(--cgpt-surface-hover)] hover:text-[var(--cgpt-text)]"
          >
            <PanelLeftClose className="h-5 w-5" />
          </button>
          <button
            type="button"
            onClick={() => {
              onNewChat();
              if (isMobile) onClose();
            }}
            className="flex shrink-0 items-center gap-2 overflow-hidden rounded-lg px-1.5 py-1 text-left transition hover:bg-[var(--cgpt-surface-hover)]"
            title="Ensemble"
            aria-label="Ensemble"
          >
            <ModelIcon iconKey="ensemble" className="h-5 w-5 shrink-0" />
            {(isMobile || sidebarWidthPx >= 252) && (
              <span className="whitespace-nowrap text-[14px] font-semibold tracking-tight text-[var(--cgpt-text)]">
                Ensemble
              </span>
            )}
          </button>
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            onClick={() => {
              setSearchOpen((v) => !v);
              if (searchOpen) setQuery('');
            }}
            aria-label="Search chats"
            className="flex h-10 w-10 items-center justify-center rounded-lg text-[var(--cgpt-text-secondary)] transition hover:bg-[var(--cgpt-surface-hover)] hover:text-[var(--cgpt-text)]"
          >
            <Search className="h-[18px] w-[18px]" />
          </button>
          <button
            type="button"
            onClick={() => {
              onNewChat();
              if (isMobile) onClose();
            }}
            aria-label="New chat"
            className="flex h-10 w-10 items-center justify-center rounded-lg text-[var(--cgpt-text-secondary)] transition hover:bg-[var(--cgpt-surface-hover)] hover:text-[var(--cgpt-text)]"
          >
            <SquarePen className="h-[18px] w-[18px]" />
          </button>
        </div>
      </div>

      <div className="space-y-0.5 px-2 pb-2">
        <button
          type="button"
          onClick={() => {
            onNewChat();
            if (isMobile) onClose();
          }}
          className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2.5 text-[14px] text-[var(--cgpt-text)] transition hover:bg-[var(--cgpt-surface-hover)]"
        >
          <SquarePen className="h-4 w-4 text-[var(--cgpt-text-secondary)]" />
          <span>New chat</span>
        </button>
      </div>

      <AnimatePresence initial={false}>
        {searchOpen && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ type: 'spring', stiffness: 420, damping: 34 }}
            className="overflow-hidden px-2.5 pb-2"
          >
            <div className="flex items-center gap-2 rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-2.5 py-2 text-[13.5px]">
              <Search className="h-3.5 w-3.5 text-[var(--cgpt-text-muted)]" />
              <input
                ref={searchInputRef}
                autoFocus
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.stopPropagation();
                    setQuery('');
                    setSearchOpen(false);
                  }
                }}
                placeholder="Search titles & messages..."
                className="w-full bg-transparent text-[var(--cgpt-text)] placeholder-[var(--cgpt-text-muted)] outline-none"
              />
              {ftsLoading && <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--cgpt-text-muted)]" />}
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  aria-label="Clear search"
                  className="rounded p-0.5 text-[var(--cgpt-text-muted)] hover:text-[var(--cgpt-text)]"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <div className="flex-1 space-y-4 overflow-y-auto px-2 py-1">
        {(projectsEnabled || projects.length > 0) && (
          <div>
            <div className="mb-1 flex items-center justify-between px-2.5 pt-1">
              <span className="text-[11.5px] font-medium text-[var(--cgpt-text-muted)]">
                Projects
              </span>
              {projectsEnabled && (
                <button
                  type="button"
                  onClick={() => setCreatingProjectOpen((v) => !v)}
                  title="New project folder"
                  className="rounded-md p-1 text-[var(--cgpt-text-muted)] transition hover:bg-[var(--cgpt-surface-hover)] hover:text-[var(--cgpt-text)]"
                >
                  <FolderPlus className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            <AnimatePresence initial={false}>
              {creatingProjectOpen && (
                <motion.form
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: 'auto', opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={{ type: 'spring', stiffness: 420, damping: 34 }}
                  onSubmit={async (e) => {
                    e.preventDefault();
                    const trimmed = newProjectName.trim();
                    if (!trimmed || creatingProjectBusy) return;
                    setCreatingProjectBusy(true);
                    try {
                      await onCreateProject(trimmed);
                      setNewProjectName('');
                      setCreatingProjectOpen(false);
                    } finally {
                      setCreatingProjectBusy(false);
                    }
                  }}
                  className="mb-1.5 overflow-hidden px-1"
                >
                  <div className="flex items-center gap-1.5 rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-2 py-1.5">
                    <input
                      autoFocus
                      value={newProjectName}
                      onChange={(e) => setNewProjectName(e.target.value)}
                      placeholder="Project name..."
                      className="min-w-0 flex-1 bg-transparent text-xs text-[var(--cgpt-text)] placeholder-[var(--cgpt-text-muted)] outline-none"
                    />
                    <button
                      type="submit"
                      disabled={creatingProjectBusy || !newProjectName.trim()}
                      className="rounded-md bg-[var(--cgpt-text)] px-2 py-0.5 text-[11px] font-medium text-[var(--cgpt-bg)] disabled:opacity-40"
                    >
                      Add
                    </button>
                  </div>
                </motion.form>
              )}
            </AnimatePresence>

            {projects.length === 0 ? (
              <div className="px-2.5 py-1.5 text-[11.5px] text-[var(--cgpt-text-muted)]">
                No projects yet
              </div>
            ) : (
              <div className="space-y-0.5">
                {projects.map((proj) => {
                  const projChats = filtered.filter((c) => c.projectId === proj.id);
                  const containsActive = projChats.some((c) => c.id === activeConversationId);
                  const containsNewDraft =
                    hasNewChatDraft && newChatDraft?.projectId === proj.id;
                  const isExpanded =
                    expandedProjectIds.has(proj.id) ||
                    (query.trim().length > 0 && projChats.length > 0) ||
                    containsActive ||
                    containsNewDraft;
                  const isProjViewActive =
                    activeMainTab === 'project' && activeProjectId === proj.id;

                  return (
                    <div key={proj.id}>
                      <div
                        className={`group flex items-center rounded-lg px-1.5 py-1.5 text-[13.5px] transition ${
                          isProjViewActive
                            ? 'bg-[var(--cgpt-surface)] font-medium text-[var(--cgpt-text)]'
                            : 'text-[var(--cgpt-text)] hover:bg-[var(--cgpt-surface-hover)]/70'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => toggleProjectExpanded(proj.id)}
                          aria-label={isExpanded ? 'Collapse folder' : 'Expand folder'}
                          className="rounded p-1 text-[var(--cgpt-text-muted)] hover:text-[var(--cgpt-text)]"
                        >
                          <motion.span
                            animate={{ rotate: isExpanded ? 90 : 0 }}
                            transition={{ type: 'spring', stiffness: 450, damping: 32 }}
                            className="inline-block"
                          >
                            <ChevronRight className="h-3.5 w-3.5" />
                          </motion.span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            onSelectProject(proj.id);
                            if (isMobile) onClose();
                          }}
                          className="flex min-w-0 flex-1 items-center gap-2 py-0.5 text-left"
                        >
                          {isExpanded ? (
                            <FolderOpen className="h-4 w-4 shrink-0 text-[var(--cgpt-text-secondary)]" />
                          ) : (
                            <Folder className="h-4 w-4 shrink-0 text-[var(--cgpt-text-secondary)]" />
                          )}
                          <span className="min-w-0 flex-1 truncate">{proj.name}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setExpandedProjectIds((prev) => new Set(prev).add(proj.id));
                            onNewChat(proj.id);
                            if (isMobile) onClose();
                          }}
                          title="New chat in project"
                          className="rounded-md p-1 text-[var(--cgpt-text-muted)] opacity-80 transition hover:bg-black/10 hover:text-[var(--cgpt-text)] dark:hover:bg-white/10 md:opacity-0 md:group-hover:opacity-100"
                        >
                          <Plus className="h-3.5 w-3.5" />
                        </button>
                      </div>

                      <AnimatePresence initial={false}>
                        {isExpanded && (
                          <motion.div
                            initial={{ height: 0, opacity: 0 }}
                            animate={{ height: 'auto', opacity: 1 }}
                            exit={{ height: 0, opacity: 0 }}
                            transition={{ type: 'spring', stiffness: 400, damping: 34 }}
                            className="ml-4 space-y-0.5 overflow-hidden border-l border-[var(--cgpt-border)] pl-2"
                          >
                            {containsNewDraft && renderNewChatDraftRow()}
                            {projChats.length === 0 && !containsNewDraft ? (
                              <div className="px-2 py-1 text-[11px] text-[var(--cgpt-text-muted)]">
                                Empty folder
                              </div>
                            ) : (
                              projChats.map((c) => renderConversationRow(c))
                            )}
                          </motion.div>
                        )}
                      </AnimatePresence>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {hasNewChatDraft && !newChatDraftProjectMatched && (
          <div>
            <div className="mb-1 px-2.5 pt-1 text-[11.5px] font-medium text-[var(--cgpt-text-muted)]">
              Draft
            </div>
            <div className="space-y-0.5">{renderNewChatDraftRow()}</div>
          </div>
        )}

        {searchOpen && query.trim().length >= 2 && ftsResults !== null ? (
          <div>
            <div className="mb-1 flex items-center justify-between px-2.5 pt-1 text-[11.5px] font-medium text-[var(--cgpt-text-muted)]">
              <span>Search results</span>
              <span>{ftsResults.length}</span>
            </div>
            {ftsResults.length === 0 ? (
              <div className="px-3 py-8 text-center text-xs text-[var(--cgpt-text-muted)]">
                No matching chats or messages
              </div>
            ) : (
              <div className="space-y-0.5">
                {ftsResults.map((res) => renderConversationRow(res.conversation, res))}
              </div>
            )}
          </div>
        ) : groups.length === 0 && projects.length === 0 && !hasNewChatDraft && archivedConversations.length === 0 ? (
          <div className="px-3 py-8 text-center text-xs text-[var(--cgpt-text-muted)]">
            {query.trim() ? 'No matching chats' : 'No chats yet'}
          </div>
        ) : (
          groups.map((group) => (
            <div key={group.label}>
              <div className="mb-1 px-2.5 pt-1 text-[11.5px] font-medium text-[var(--cgpt-text-muted)]">
                {group.label}
              </div>
              <div className="space-y-0.5">
                {group.items.map((c) => renderConversationRow(c, ftsByConvId.get(c.id)))}
              </div>
            </div>
          ))
        )}

        {(!searchOpen || query.trim().length < 2) && archivedConversations.length > 0 && (
          <div className="pt-1">
            <button
              type="button"
              onClick={() => setArchivedExpanded((v) => !v)}
              className="mb-1 flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-[11.5px] font-medium text-[var(--cgpt-text-muted)] transition hover:bg-[var(--cgpt-surface-hover)] hover:text-[var(--cgpt-text)]"
            >
              <span className="flex items-center gap-1.5">
                <Archive className="h-3.5 w-3.5" />
                <span>Archived ({archivedConversations.length})</span>
              </span>
              <motion.span
                animate={{ rotate: archivedExpanded ? 90 : 0 }}
                transition={{ type: 'spring', stiffness: 450, damping: 32 }}
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </motion.span>
            </button>
            <AnimatePresence initial={false}>
              {archivedExpanded && (
                <motion.div
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: 'auto', opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={{ type: 'spring', stiffness: 400, damping: 34 }}
                  className="space-y-0.5 overflow-hidden"
                >
                  {archivedConversations.map((c) => renderConversationRow(c))}
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        )}
      </div>

      {/* Bottom Left Account Button + Popover Menu (Settings, Admin, Theme, Sign Out) */}
      <div ref={accountMenuRef} className="relative border-t border-[var(--cgpt-border)] p-2">
        <AnimatePresence>
          {accountMenuOpen && (
            <motion.div
              initial={{ opacity: 0, y: 8, scale: 0.97 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 6, scale: 0.97 }}
              transition={{ type: 'spring', stiffness: 450, damping: 34 }}
              className="absolute inset-x-2 bottom-full z-50 mb-2 overflow-hidden rounded-2xl border border-[var(--cgpt-border)] bg-[var(--cgpt-popover)] p-1.5 shadow-2xl shadow-black/25"
            >
              <div className="border-b border-[var(--cgpt-border)] px-3 py-2">
                <div className="truncate text-[13px] font-semibold text-[var(--cgpt-text)]">
                  {user.username}
                </div>
                <div className="truncate text-[11px] text-[var(--cgpt-text-muted)]">
                  {user.email}
                </div>
              </div>

              <div className="mt-1 space-y-0.5">
                <button
                  type="button"
                  onClick={() => {
                    setAccountMenuOpen(false);
                    onOpenSettings();
                    if (isMobile) onClose();
                  }}
                  className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[13px] text-[var(--cgpt-text)] transition hover:bg-[var(--cgpt-surface-hover)]"
                >
                  <Settings className="h-4 w-4 text-[var(--cgpt-text-secondary)]" />
                  <span>Settings</span>
                </button>
                {onOpenShortcuts && (
                  <button
                    type="button"
                    onClick={() => {
                      setAccountMenuOpen(false);
                      onOpenShortcuts();
                      if (isMobile) onClose();
                    }}
                    className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[13px] text-[var(--cgpt-text)] transition hover:bg-[var(--cgpt-surface-hover)]"
                  >
                    <Keyboard className="h-4 w-4 text-[var(--cgpt-text-secondary)]" />
                    <span>Keyboard Shortcuts</span>
                  </button>
                )}

                {user.role === 'admin' && (
                  <button
                    type="button"
                    onClick={() => {
                      setAccountMenuOpen(false);
                      onOpenAdmin();
                      if (isMobile) onClose();
                    }}
                    className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[13px] text-[var(--cgpt-text)] transition hover:bg-[var(--cgpt-surface-hover)]"
                  >
                    <ShieldCheck className="h-4 w-4 text-[var(--cgpt-text-secondary)]" />
                    <span>Admin Panel</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => {
                    onToggleTheme();
                    setAccountMenuOpen(false);
                  }}
                  className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[13px] text-[var(--cgpt-text)] transition hover:bg-[var(--cgpt-surface-hover)]"
                >
                  {darkMode ? (
                    <Sun className="h-4 w-4 text-[var(--cgpt-text-secondary)]" />
                  ) : (
                    <Moon className="h-4 w-4 text-[var(--cgpt-text-secondary)]" />
                  )}
                  <span>{darkMode ? 'Light mode' : 'Dark mode'}</span>
                </button>

                <div className="my-1 border-t border-[var(--cgpt-border)]" />

                <button
                  type="button"
                  onClick={() => {
                    setAccountMenuOpen(false);
                    onLogout();
                  }}
                  className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[13px] text-rose-400 transition hover:bg-rose-500/10"
                >
                  <LogOut className="h-4 w-4" />
                  <span>Sign out</span>
                </button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        <button
          type="button"
          onClick={() => setAccountMenuOpen((v) => !v)}
          aria-expanded={accountMenuOpen}
          className="flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left transition hover:bg-[var(--cgpt-surface-hover)]"
        >
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--cgpt-surface)] text-xs font-semibold text-[var(--cgpt-text)]">
              {user.username.charAt(0).toUpperCase()}
            </div>
            <div className="min-w-0">
              <div className="truncate text-[13px] font-medium text-[var(--cgpt-text)]">
                {user.username}
              </div>
              <div className="truncate text-[11px] capitalize text-[var(--cgpt-text-muted)]">
                {user.role}
              </div>
            </div>
          </div>
          <ChevronUp
            className={`h-4 w-4 shrink-0 text-[var(--cgpt-text-muted)] transition-transform duration-200 ${
              accountMenuOpen ? 'rotate-180' : ''
            }`}
          />
        </button>
      </div>

      {typeof document !== 'undefined' &&
        createPortal(
          <AnimatePresence>
            {contextMenu && (
              <motion.div
                ref={contextMenuRef}
                initial={{ opacity: 0, scale: 0.96 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.96 }}
                transition={{ type: 'spring', stiffness: 480, damping: 34 }}
                style={{ left: contextMenu.x, top: contextMenu.y }}
                className="fixed z-[110] w-[212px] overflow-hidden rounded-xl border border-[var(--cgpt-border)] bg-[var(--cgpt-popover)] p-1 shadow-2xl shadow-black/30"
              >
                <button
                  type="button"
                  onClick={() => {
                    const c = contextMenu.conv;
                    setContextMenu(null);
                    onSelectConversation(c.id);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-[var(--cgpt-text)] transition hover:bg-[var(--cgpt-surface-hover)]"
                >
                  <MessageSquare className="h-3.5 w-3.5 text-[var(--cgpt-text-secondary)]" />
                  <span>Open chat</span>
                </button>
                {onRenameConversation && (
                  <button
                    type="button"
                    onClick={() => startRename(contextMenu.conv)}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-[var(--cgpt-text)] transition hover:bg-[var(--cgpt-surface-hover)]"
                  >
                    <Pencil className="h-3.5 w-3.5 text-[var(--cgpt-text-secondary)]" />
                    <span>Rename</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    const c = contextMenu.conv;
                    setContextMenu(null);
                    onTogglePin(c);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-[var(--cgpt-text)] transition hover:bg-[var(--cgpt-surface-hover)]"
                >
                  <Pin className="h-3.5 w-3.5 text-[var(--cgpt-text-secondary)]" />
                  <span>{contextMenu.conv.pinned ? 'Unpin' : 'Pin'}</span>
                </button>
                {onSetConversationRead && (
                  <button
                    type="button"
                    onClick={() => {
                      const c = contextMenu.conv;
                      setContextMenu(null);
                      void onSetConversationRead(c, !((c.unreadCount ?? 0) > 0));
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-[var(--cgpt-text)] transition hover:bg-[var(--cgpt-surface-hover)]"
                  >
                    {(contextMenu.conv.unreadCount ?? 0) > 0 ? (
                      <>
                        <MailCheck className="h-3.5 w-3.5 text-[var(--cgpt-text-secondary)]" />
                        <span>Mark as read</span>
                      </>
                    ) : (
                      <>
                        <MailOpen className="h-3.5 w-3.5 text-[var(--cgpt-text-secondary)]" />
                        <span>Mark as unread</span>
                      </>
                    )}
                  </button>
                )}
                {onToggleArchive && (
                  <button
                    type="button"
                    onClick={() => {
                      const c = contextMenu.conv;
                      setContextMenu(null);
                      void onToggleArchive(c);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-[var(--cgpt-text)] transition hover:bg-[var(--cgpt-surface-hover)]"
                  >
                    {contextMenu.conv.archived ? (
                      <>
                        <ArchiveRestore className="h-3.5 w-3.5 text-[var(--cgpt-text-secondary)]" />
                        <span>Unarchive</span>
                      </>
                    ) : (
                      <>
                        <Archive className="h-3.5 w-3.5 text-[var(--cgpt-text-secondary)]" />
                        <span>Archive</span>
                      </>
                    )}
                  </button>
                )}
                {sharingEnabled && onShareConversation && (
                  <button
                    type="button"
                    onClick={() => {
                      const c = contextMenu.conv;
                      setContextMenu(null);
                      onShareConversation(c);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-[var(--cgpt-text)] transition hover:bg-[var(--cgpt-surface-hover)]"
                  >
                    <Share2 className="h-3.5 w-3.5 text-[var(--cgpt-text-secondary)]" />
                    <span>{contextMenu.conv.shareMode ? 'Manage share' : 'Share chat'}</span>
                  </button>
                )}
                <div className="my-1 border-t border-[var(--cgpt-border)]" />
                <button
                  type="button"
                  onClick={() => triggerExport(contextMenu.conv, 'md')}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-[var(--cgpt-text)] transition hover:bg-[var(--cgpt-surface-hover)]"
                >
                  <Download className="h-3.5 w-3.5 text-[var(--cgpt-text-secondary)]" />
                  <span>Export Markdown</span>
                </button>
                <button
                  type="button"
                  onClick={() => triggerExport(contextMenu.conv, 'json')}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-[var(--cgpt-text)] transition hover:bg-[var(--cgpt-surface-hover)]"
                >
                  <Download className="h-3.5 w-3.5 text-[var(--cgpt-text-secondary)]" />
                  <span>Export JSON</span>
                </button>
                <div className="my-1 border-t border-[var(--cgpt-border)]" />
                <button
                  type="button"
                  onClick={() => {
                    const c = contextMenu.conv;
                    setContextMenu(null);
                    onDeleteConversation(c.id);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-rose-500 transition hover:bg-rose-500/10 dark:text-rose-400"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Delete chat</span>
                </button>
              </motion.div>
            )}
          </AnimatePresence>,
          document.body
        )}
    </div>
  );

  if (isMobile) {
    return (
      <AnimatePresence>
        {open && (
          <>
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={onClose}
              onTouchStart={handleSwipeTouchStart}
              onTouchEnd={handleSwipeTouchEnd}
              className="fixed inset-0 z-40 bg-black/55 backdrop-blur-[2px]"
            />
            <motion.aside
              initial={{ x: '-100%' }}
              animate={{ x: 0 }}
              exit={{ x: '-100%' }}
              style={{ x: clampedDrawerX }}
              drag="x"
              dragDirectionLock
              dragConstraints={{ left: -280, right: 0 }}
              dragElastic={{ left: 0.06, right: 0 }}
              onDrag={(_e, info) => {
                if (rawDrawerX.get() > 0) {
                  rawDrawerX.set(0);
                } else if (info.offset.x > 0) {
                  rawDrawerX.set(0);
                }
              }}
              onDragEnd={(_e, info) => {
                if (info.offset.x < -55 || info.velocity.x < -220) {
                  onClose();
                } else {
                  rawDrawerX.set(0);
                }
              }}
              onTouchStart={handleSwipeTouchStart}
              onTouchEnd={handleSwipeTouchEnd}
              onWheel={handleSidebarWheel}
              transition={{ type: 'spring', stiffness: 420, damping: 42 }}
              className="touch-pan-y fixed inset-y-0 left-0 z-50 flex w-[280px] max-w-[82vw] flex-col bg-[var(--cgpt-sidebar)] shadow-2xl dark:border-r dark:border-white/[0.06]"
            >
              {sidebarContent}
            </motion.aside>
          </>
        )}
      </AnimatePresence>
    );
  }

  return (
    <AnimatePresence initial={false}>
      {open && (
        <motion.aside
          initial={{ width: 0, opacity: 0 }}
          animate={{ width: sidebarWidthPx, opacity: 1 }}
          exit={{ width: 0, opacity: 0 }}
          transition={
            draggingWidth
              ? { duration: 0 }
              : { type: 'spring', stiffness: 400, damping: 38 }
          }
          onTouchStart={handleSwipeTouchStart}
          onTouchEnd={handleSwipeTouchEnd}
          onWheel={handleSidebarWheel}
          className={`relative z-40 flex h-full shrink-0 flex-col overflow-hidden bg-[var(--cgpt-sidebar)] dark:border-r dark:border-white/[0.04] ${
            draggingWidth ? 'select-none' : ''
          }`}
        >
          <div className="h-full shrink-0" style={{ width: sidebarWidthPx }}>
            {sidebarContent}
          </div>

          {/* Right-edge desktop resize handle */}
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize sidebar width"
            title="Drag to resize sidebar (double-click to reset)"
            onPointerDown={startResize}
            onDoubleClick={() => {
              setSidebarWidthPx(DEFAULT_SIDEBAR_WIDTH_PX);
              saveSidebarWidth(DEFAULT_SIDEBAR_WIDTH_PX);
            }}
            className="group absolute inset-y-0 right-0 z-20 flex w-2 cursor-col-resize touch-none select-none items-center justify-center"
          >
            <div
              className={`rounded-full transition-all duration-150 ${
                draggingWidth
                  ? 'h-14 w-1 bg-[var(--cgpt-text)]'
                  : 'h-10 w-0.5 bg-transparent group-hover:h-12 group-hover:bg-[var(--cgpt-text-secondary)]/70'
              }`}
            />
          </div>
        </motion.aside>
      )}
    </AnimatePresence>
  );
}
