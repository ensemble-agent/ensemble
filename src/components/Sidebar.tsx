import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  ChevronUp,
  Loader2,
  LogOut,
  Moon,
  PanelLeftClose,
  Pin,
  Search,
  Settings,
  ShieldCheck,
  SquarePen,
  SquareTerminal,
  Sun,
  Trash2,
} from 'lucide-react';
import type { Conversation, ModelIconKey, UserModelOption, UserPublic } from '../../shared/types';
import { ModelIcon } from './ModelIcon';

interface SidebarProps {
  open: boolean;
  user: UserPublic;
  models: UserModelOption[];
  conversations: Conversation[];
  activeConversationId: string;
  runningConversationIds?: Set<string>;
  activeMainTab: 'chat' | 'workspace';
  workspaceExplorerEnabled: boolean;
  darkMode: boolean;
  onToggleTheme: () => void;
  onSelectConversation: (id: string) => void;
  onNewChat: () => void;
  onOpenWorkspace: () => void;
  onDeleteConversation: (id: string) => void;
  onTogglePin: (conv: Conversation) => void;
  onOpenAdmin: () => void;
  onOpenSettings: () => void;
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
  user,
  models,
  conversations,
  activeConversationId,
  runningConversationIds,
  activeMainTab,
  workspaceExplorerEnabled,
  darkMode,
  onToggleTheme,
  onSelectConversation,
  onNewChat,
  onOpenWorkspace,
  onDeleteConversation,
  onTogglePin,
  onOpenAdmin,
  onOpenSettings,
  onLogout,
  onClose,
}: SidebarProps) {
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const accountMenuRef = useRef<HTMLDivElement>(null);
  const touchSwipeRef = useRef<{ x: number; y: number } | null>(null);
  const wheelSwipeTriggeredRef = useRef(0);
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
    const mq = window.matchMedia('(max-width: 767px)');
    const update = () => setIsMobile(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return conversations;
    return conversations.filter((c) => c.title.toLowerCase().includes(q));
  }, [conversations, query]);

  const modelIconMap = useMemo(() => {
    const map = new Map<string, ModelIconKey>();
    for (const m of models) {
      map.set(m.id, m.iconKey);
    }
    return map;
  }, [models]);

  const groups = useMemo(() => groupConversations(filtered), [filtered]);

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
            className="flex items-center gap-2 rounded-lg px-1.5 py-1 text-left transition hover:bg-[var(--cgpt-surface-hover)]"
            title="Ensemble"
          >
            <ModelIcon iconKey="ensemble" className="h-5 w-5" />
            <span className="text-[14px] font-semibold tracking-tight text-[var(--cgpt-text)]">
              Ensemble
            </span>
          </button>
        </div>

        <div className="flex items-center gap-0.5">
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

        {workspaceExplorerEnabled && (
          <button
            type="button"
            onClick={() => {
              onOpenWorkspace();
              if (isMobile) onClose();
            }}
            className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2.5 text-[14px] transition ${
              activeMainTab === 'workspace'
                ? 'bg-[var(--cgpt-surface)] font-medium text-[var(--cgpt-text)]'
                : 'text-[var(--cgpt-text)] hover:bg-[var(--cgpt-surface-hover)]'
            }`}
          >
            <SquareTerminal className="h-4 w-4 text-[var(--cgpt-text-secondary)]" />
            <span>Files &amp; Terminal</span>
          </button>
        )}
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
                autoFocus
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search chats..."
                className="w-full bg-transparent text-[var(--cgpt-text)] placeholder-[var(--cgpt-text-muted)] outline-none"
              />
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <div className="flex-1 space-y-4 overflow-y-auto px-2 py-1">
        {groups.length === 0 ? (
          <div className="px-3 py-8 text-center text-xs text-[var(--cgpt-text-muted)]">
            No chats yet
          </div>
        ) : (
          groups.map((group) => (
            <div key={group.label}>
              <div className="mb-1 px-2.5 pt-1 text-[11.5px] font-medium text-[var(--cgpt-text-muted)]">
                {group.label}
              </div>
              <div className="space-y-0.5">
                {group.items.map((conv) => {
                  const isActive = activeMainTab === 'chat' && conv.id === activeConversationId;
                  const isRunning = Boolean(conv.isRunning || runningConversationIds?.has(conv.id));
                  return (
                    <div
                      key={conv.id}
                      className={`group relative flex items-center rounded-lg px-2.5 py-2 text-[14px] transition md:text-[13.5px] ${
                        isActive
                          ? 'bg-[var(--cgpt-surface)] font-medium text-[var(--cgpt-text)]'
                          : 'text-[var(--cgpt-text)] hover:bg-[var(--cgpt-surface-hover)]/70'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => onSelectConversation(conv.id)}
                        className="flex min-w-0 flex-1 items-center gap-2 py-0.5 text-left"
                      >
                        <ModelIcon
                          iconKey={modelIconMap.get(conv.modelEntryId) ?? 'ensemble'}
                          className="h-4 w-4 shrink-0"
                        />
                        <span className="min-w-0 flex-1 truncate">{conv.title}</span>
                        {isRunning && (
                          <Loader2
                            className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--cgpt-text-secondary)]"
                            aria-label="Running"
                          />
                        )}
                      </button>

                      <div
                        className={`ml-1 flex shrink-0 items-center gap-0.5 transition-opacity ${
                          isActive
                            ? 'opacity-100'
                            : 'opacity-80 md:opacity-0 md:group-hover:opacity-100'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => onTogglePin(conv)}
                          aria-label={conv.pinned ? 'Unpin' : 'Pin'}
                          className={`rounded-md p-1.5 hover:bg-black/10 dark:hover:bg-white/10 ${
                            conv.pinned ? 'text-[var(--cgpt-text)]' : 'text-[var(--cgpt-text-muted)]'
                          }`}
                        >
                          <Pin className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onDeleteConversation(conv.id)}
                          aria-label="Delete chat"
                          className="rounded-md p-1.5 text-[var(--cgpt-text-muted)] hover:bg-black/10 hover:text-rose-500 dark:hover:bg-white/10"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ))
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
              drag="x"
              dragDirectionLock
              dragConstraints={{ left: -300, right: 0 }}
              dragElastic={{ left: 0.08, right: 0 }}
              onDragEnd={(_e, info) => {
                if (info.offset.x < -55 || info.velocity.x < -220) {
                  onClose();
                }
              }}
              onTouchStart={handleSwipeTouchStart}
              onTouchEnd={handleSwipeTouchEnd}
              onWheel={handleSidebarWheel}
              transition={{ type: 'spring', stiffness: 400, damping: 38 }}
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
