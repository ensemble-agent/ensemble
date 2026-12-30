import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  ArrowDownAZ,
  ArrowLeft,
  ArrowUpAZ,
  Check,
  ChevronRight,
  Code2,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  File as FileIcon,
  FileArchive,
  FileCode2,
  FilePlus2,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  GitBranch,
  Image as ImageIcon,
  Loader2,
  Music,
  Pencil,
  RefreshCw,
  Save,
  Search,
  Sparkles,
  Trash2,
  Upload,
  Video,
  WrapText,
  X,
} from 'lucide-react';
import type {
  ArtifactItem,
  Conversation,
  WorkspaceFileEntry,
  WorkspaceGitDiffResult,
  WorkspaceGitStatus,
  WorkspaceSearchResult,
} from '../../shared/types';
import {
  createWorkspaceFolder,
  deleteWorkspaceFile,
  fetchWorkspaceFileContent,
  fetchWorkspaceFiles,
  fetchWorkspaceGitDiff,
  fetchWorkspaceGitStatus,
  presentWorkspaceArtifact,
  renameWorkspaceFile,
  saveWorkspaceFileContent,
  searchWorkspaceFilesApi,
  uploadWorkspaceFile,
  workspaceDownloadUrl,
  workspaceZipUrl,
} from '../lib/api';
import { ConfirmDialog } from './ConfirmDialog';
import { MarkdownRenderer } from './MarkdownRenderer';
import { useImageLightbox } from './ImageLightbox';
import { ThemedSelect } from './ThemedSelect';
import { WorkspaceTerminal } from './WorkspaceTerminal';
import { WorkspaceCodeEditor } from './WorkspaceCodeEditor';
import { WorkspaceGitDiffViewer } from './WorkspaceGitDiffViewer';
import { notifySaved } from '../lib/toast';
import { useHorizontalWheelScroll } from '../lib/horizontalScroll';

interface WorkspacePanelProps {
  conversations: Conversation[];
  activeConversationId: string;
  onSelectConversation: (conversationId: string) => void;
  onBackToChat: () => void;
  artifactsEnabled: boolean;
  maxUploadSizeMb: number;
  requestedFile?: { path: string; line?: number; nonce: number } | null;
  onArtifactCreated?: (artifact: ArtifactItem) => void;
}

interface OpenFileState {
  path: string;
  name: string;
  size: number;
  mimeType: string;
  isBinary: boolean;
  tooLarge: boolean;
  content: string;
  savedContent: string;
  highlightLine?: number;
}

const DEFAULT_EXPLORER_WIDTH_PCT = 32;
const MIN_EXPLORER_WIDTH_PCT = 18;
const MAX_EXPLORER_WIDTH_PCT = 55;
const DEFAULT_TERMINAL_HEIGHT_PX = 280;
const MIN_TERMINAL_HEIGHT_PX = 140;
const EXPLORER_PCT_STORAGE_KEY = 'ensemble_workspace_explorer_pct';
const TERMINAL_PX_STORAGE_KEY = 'ensemble_workspace_terminal_px';

function clampNumber(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function readStoredNumber(key: string, fallback: number, min: number, max: number): number {
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? clampNumber(parsed, min, max) : fallback;
  } catch {
    return fallback;
  }
}

function persistSplitValue(key: string, value: number): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(key, String(Math.round(value * 10) / 10));
  } catch {
    // ignore storage failures
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function entryIcon(entry: WorkspaceFileEntry) {
  if (entry.isDirectory) return Folder;
  const lower = entry.name.toLowerCase();
  if (/\.(png|jpe?g|gif|webp|svg|ico|avif|bmp)$/.test(lower)) return ImageIcon;
  if (/\.(mp4|webm|mov|m4v|mkv|avi)$/.test(lower)) return Video;
  if (/\.(mp3|wav|ogg|m4a|flac)$/.test(lower)) return Music;
  if (/\.(zip|tar|gz|tgz|bz2|7z)$/.test(lower)) return FileArchive;
  if (/\.(md|txt|log|pdf|csv)$/.test(lower)) return FileText;
  if (/\.(html?|jsx?|tsx?|css|json|py|sh|ya?ml|rs|go|c|cpp)$/.test(lower)) return FileCode2;
  return FileIcon;
}

function isMediaOrPdfPreviewable(mimeType: string): 'pdf' | 'video' | 'audio' | null {
  const m = mimeType.toLowerCase();
  if (m === 'application/pdf') return 'pdf';
  if (m.startsWith('video/')) return 'video';
  if (m.startsWith('audio/')) return 'audio';
  return null;
}

function isPreviewableFile(path: string, mimeType: string): boolean {
  const lower = path.toLowerCase();
  return (
    /\.(html?|md|markdown|svg)$/.test(lower) ||
    (mimeType.startsWith('image/') && !mimeType.includes('svg'))
  );
}

export function WorkspacePanel({
  conversations,
  activeConversationId,
  onSelectConversation,
  onBackToChat,
  artifactsEnabled,
  maxUploadSizeMb,
  requestedFile,
  onArtifactCreated,
}: WorkspacePanelProps) {
  const { openImage } = useImageLightbox();
  const [currentDir, setCurrentDir] = useState('');
  const [entries, setEntries] = useState<WorkspaceFileEntry[]>([]);
  const [loadingDir, setLoadingDir] = useState(false);
  const [openFile, setOpenFile] = useState<OpenFileState | null>(null);
  const [loadingFile, setLoadingFile] = useState(false);
  const [savingFile, setSavingFile] = useState(false);
  const [justSaved, setJustSaved] = useState(false);
  const [editorMode, setEditorMode] = useState<'edit' | 'preview'>('edit');
  const [error, setError] = useState<string | null>(null);

  const [creatingKind, setCreatingKind] = useState<'file' | 'folder' | null>(null);
  const [newEntryName, setNewEntryName] = useState('');
  const [uploading, setUploading] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<WorkspaceFileEntry | null>(null);
  const [pendingUnsavedAction, setPendingUnsavedAction] = useState<(() => void) | null>(null);
  const [editorWrap, setEditorWrap] = useState(false);

  // Explorer tabs, search, sort, hidden, rename
  const [explorerTab, setExplorerTab] = useState<'files' | 'git'>('files');
  const [fileQuery, setFileQuery] = useState('');
  const [searchResults, setSearchResults] = useState<WorkspaceSearchResult[] | null>(null);
  const [searchingFiles, setSearchingFiles] = useState(false);
  const [showHidden, setShowHidden] = useState(false);
  const [sortBy, setSortBy] = useState<'name' | 'size' | 'modified'>('name');
  const [sortAsc, setSortAsc] = useState(true);
  const [renamingEntry, setRenamingEntry] = useState<WorkspaceFileEntry | null>(null);
  const [renameValue, setRenameValue] = useState('');

  // Git status & diff
  const [gitStatus, setGitStatus] = useState<WorkspaceGitStatus | null>(null);
  const [loadingGit, setLoadingGit] = useState(false);
  const [activeDiff, setActiveDiff] = useState<WorkspaceGitDiffResult | null>(null);
  const [loadingDiff, setLoadingDiff] = useState(false);

  const [terminalExpanded, setTerminalExpanded] = useState(false);
  const [mobilePane, setMobilePane] = useState<'files' | 'editor' | 'terminal'>('files');
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(min-width: 1024px)').matches : true
  );
  const [explorerWidthPct, setExplorerWidthPct] = useState(() =>
    readStoredNumber(
      EXPLORER_PCT_STORAGE_KEY,
      DEFAULT_EXPLORER_WIDTH_PCT,
      MIN_EXPLORER_WIDTH_PCT,
      MAX_EXPLORER_WIDTH_PCT
    )
  );
  const [terminalHeightPx, setTerminalHeightPx] = useState(() =>
    readStoredNumber(TERMINAL_PX_STORAGE_KEY, DEFAULT_TERMINAL_HEIGHT_PX, MIN_TERMINAL_HEIGHT_PX, 720)
  );
  const [rightPaneHeight, setRightPaneHeight] = useState(0);
  const [draggingSplit, setDraggingSplit] = useState<'vertical' | 'horizontal' | null>(null);

  const uploadInputRef = useRef<HTMLInputElement>(null);
  const editorTextareaRef = useRef<HTMLTextAreaElement>(null);
  const splitContainerRef = useRef<HTMLDivElement>(null);
  const rightPaneRef = useRef<HTMLDivElement>(null);
  const breadcrumbStripRef = useRef<HTMLDivElement>(null);
  useHorizontalWheelScroll(breadcrumbStripRef);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(min-width: 1024px)');
    const sync = () => setIsDesktop(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  useEffect(() => {
    const el = rightPaneRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const updateHeight = () => {
      const h = el.clientHeight;
      if (h > 0) setRightPaneHeight(h);
    };
    updateHeight();
    const observer = new ResizeObserver(updateHeight);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const startSplitDrag = useCallback(
    (kind: 'vertical' | 'horizontal', e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      if (kind === 'horizontal' && terminalExpanded) return;
      e.preventDefault();

      const containerEl = kind === 'vertical' ? splitContainerRef.current : rightPaneRef.current;
      if (!containerEl) return;

      setDraggingSplit(kind);
      const prevCursor = document.body.style.cursor;
      const prevUserSelect = document.body.style.userSelect;
      document.body.style.cursor = kind === 'vertical' ? 'col-resize' : 'row-resize';
      document.body.style.userSelect = 'none';

      let latestValue = kind === 'vertical' ? explorerWidthPct : terminalHeightPx;

      const onPointerMove = (moveEvent: PointerEvent) => {
        const rect = containerEl.getBoundingClientRect();
        if (kind === 'vertical') {
          const pct = ((moveEvent.clientX - rect.left) / Math.max(1, rect.width)) * 100;
          latestValue = clampNumber(pct, MIN_EXPLORER_WIDTH_PCT, MAX_EXPLORER_WIDTH_PCT);
          setExplorerWidthPct(latestValue);
        } else {
          const maxTerminalHeight = Math.max(MIN_TERMINAL_HEIGHT_PX + 40, rect.height - 140);
          const heightPx = rect.bottom - moveEvent.clientY;
          latestValue = clampNumber(heightPx, MIN_TERMINAL_HEIGHT_PX, maxTerminalHeight);
          setTerminalHeightPx(latestValue);
        }
      };

      const onPointerUp = () => {
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', onPointerUp);
        window.removeEventListener('pointercancel', onPointerUp);
        document.body.style.cursor = prevCursor;
        document.body.style.userSelect = prevUserSelect;
        setDraggingSplit(null);
        persistSplitValue(
          kind === 'vertical' ? EXPLORER_PCT_STORAGE_KEY : TERMINAL_PX_STORAGE_KEY,
          latestValue
        );
      };

      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', onPointerUp);
      window.addEventListener('pointercancel', onPointerUp);
    },
    [explorerWidthPct, terminalExpanded, terminalHeightPx]
  );

  const loadDirectory = useCallback(
    async (dirPath: string) => {
      if (!activeConversationId) return;
      setLoadingDir(true);
      setError(null);
      try {
        const res = await fetchWorkspaceFiles(activeConversationId, dirPath);
        setCurrentDir(res.path);
        setEntries(res.entries);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to list workspace files.');
      } finally {
        setLoadingDir(false);
      }
    },
    [activeConversationId]
  );

  const loadFile = useCallback(
    async (filePath: string, highlightLine?: number) => {
      if (!activeConversationId || !filePath) return;
      setLoadingFile(true);
      setError(null);
      let resolvedPath: string | null = null;
      try {
        const file = await fetchWorkspaceFileContent(activeConversationId, filePath);
        setOpenFile({
          path: file.path,
          name: file.name,
          size: file.size,
          mimeType: file.mimeType,
          isBinary: file.isBinary,
          tooLarge: file.tooLarge,
          content: file.content,
          savedContent: file.content,
          highlightLine,
        });
        resolvedPath = file.path;
        setEditorMode(
          file.mimeType.startsWith('image/') && !file.mimeType.includes('svg') ? 'preview' : 'edit'
        );
        setMobilePane('editor');
        if (highlightLine && editorTextareaRef.current) {
          requestAnimationFrame(() => {
            const ta = editorTextareaRef.current;
            if (!ta) return;
            const lines = file.content.split('\n');
            const targetIdx = Math.max(0, Math.min(lines.length - 1, highlightLine - 1));
            const offset = lines.slice(0, targetIdx).join('\n').length + (targetIdx > 0 ? 1 : 0);
            ta.focus();
            ta.setSelectionRange(offset, offset + (lines[targetIdx]?.length ?? 0));
          });
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to open file.');
      } finally {
        setLoadingFile(false);
      }
      return resolvedPath;
    },
    [activeConversationId]
  );

  // Reset and load root directory when active conversation changes
  useEffect(() => {
    setOpenFile(null);
    setActiveDiff(null);
    setGitStatus(null);
    setCurrentDir('');
    setFileQuery('');
    setSearchResults(null);
    if (activeConversationId) {
      void loadDirectory('');
    }
  }, [activeConversationId, loadDirectory]);

  const loadGitStatus = useCallback(async () => {
    if (!activeConversationId) return;
    setLoadingGit(true);
    try {
      const status = await fetchWorkspaceGitStatus(activeConversationId);
      setGitStatus(status);
    } catch {
      setGitStatus(null);
    } finally {
      setLoadingGit(false);
    }
  }, [activeConversationId]);

  useEffect(() => {
    if (activeConversationId) {
      void loadGitStatus();
    }
  }, [activeConversationId, loadGitStatus]);

  // Debounced recursive workspace file search
  useEffect(() => {
    const q = fileQuery.trim();
    if (!activeConversationId || q.length < 2) {
      setSearchResults(null);
      setSearchingFiles(false);
      return;
    }
    let cancelled = false;
    setSearchingFiles(true);
    const timer = window.setTimeout(async () => {
      try {
        const res = await searchWorkspaceFilesApi(activeConversationId, q, showHidden);
        if (!cancelled) setSearchResults(res);
      } catch {
        if (!cancelled) setSearchResults(null);
      } finally {
        if (!cancelled) setSearchingFiles(false);
      }
    }, 200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [activeConversationId, fileQuery, showHidden]);

  // Open linked file requested from chat markdown or artifact viewer
  useEffect(() => {
    if (!requestedFile || !activeConversationId) return;
    const clean = requestedFile.path.replace(/^\/+/, '');
    if (!clean) {
      void loadDirectory('');
      setMobilePane('files');
      return;
    }
    // The server may find the file in another folder than the link says, so list that one.
    void loadFile(clean, requestedFile.line).then((found) => {
      if (found) void loadDirectory(found.split('/').slice(0, -1).join('/'));
    });
  }, [requestedFile, activeConversationId, loadDirectory, loadFile]);

  const isDirty = Boolean(openFile && openFile.content !== openFile.savedContent);

  useEffect(() => {
    if (!isDirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [isDirty]);

  const guardUnsaved = useCallback(
    (action: () => void) => {
      if (isDirty) {
        setPendingUnsavedAction(() => action);
      } else {
        action();
      }
    },
    [isDirty]
  );

  const openGitDiff = useCallback(
    async (filePath: string, staged: boolean) => {
      if (!activeConversationId) return;
      setLoadingDiff(true);
      setOpenFile(null);
      setMobilePane('editor');
      try {
        const diff = await fetchWorkspaceGitDiff(activeConversationId, filePath, staged);
        setActiveDiff(diff);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load git diff.');
      } finally {
        setLoadingDiff(false);
      }
    },
    [activeConversationId]
  );

  const handleRenameSubmit = async () => {
    if (!renamingEntry || !activeConversationId) return;
    const trimmed = renameValue.trim().replace(/^\/+|\/+$/g, '');
    const entry = renamingEntry;
    setRenamingEntry(null);
    if (!trimmed || trimmed === entry.name) return;
    const parent = entry.path.includes('/') ? entry.path.split('/').slice(0, -1).join('/') : '';
    const toPath = parent ? `${parent}/${trimmed}` : trimmed;
    setError(null);
    try {
      const updated = await renameWorkspaceFile(activeConversationId, entry.path, toPath);
      if (openFile && openFile.path === entry.path) {
        setOpenFile((prev) =>
          prev ? { ...prev, path: updated.path, name: updated.name } : null
        );
      }
      notifySaved(`Renamed to ${updated.name}`);
      await loadDirectory(currentDir);
      void loadGitStatus();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Rename failed.');
    }
  };

  const visibleEntries = useMemo(() => {
    const base = fileQuery.trim().length >= 2 && searchResults !== null ? searchResults : entries;
    const filtered = base.filter((e) => {
      if (!showHidden && e.name.startsWith('.')) return false;
      if (fileQuery.trim().length === 1) {
        return e.name.toLowerCase().includes(fileQuery.trim().toLowerCase());
      }
      return true;
    });
    const sorted = [...filtered].sort((a, b) => {
      if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
      let cmp = 0;
      if (sortBy === 'name') {
        cmp = a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
      } else if (sortBy === 'size') {
        cmp = a.size - b.size;
      } else {
        cmp = a.modifiedAt - b.modifiedAt;
      }
      return sortAsc ? cmp : -cmp;
    });
    return sorted;
  }, [entries, searchResults, fileQuery, showHidden, sortBy, sortAsc]);

  const handleSaveFile = useCallback(async () => {
    if (!activeConversationId || !openFile || openFile.isBinary || openFile.tooLarge) return;
    setSavingFile(true);
    setError(null);
    try {
      const { entry } = await saveWorkspaceFileContent(
        activeConversationId,
        openFile.path,
        openFile.content
      );
      setOpenFile((prev) =>
        prev ? { ...prev, size: entry.size, savedContent: prev.content } : null
      );
      setJustSaved(true);
      notifySaved(`Saved ${openFile.name}`);
      setTimeout(() => setJustSaved(false), 1600);
      await loadDirectory(currentDir);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save file.');
    } finally {
      setSavingFile(false);
    }
  }, [activeConversationId, openFile, currentDir, loadDirectory]);

  const handleCreateEntry = async () => {
    const name = newEntryName.trim().replace(/^\/+|\/+$/g, '');
    if (!name || !activeConversationId) return;
    const targetPath = currentDir ? `${currentDir}/${name}` : name;
    setError(null);
    try {
      if (creatingKind === 'folder') {
        await createWorkspaceFolder(activeConversationId, targetPath);
        setCreatingKind(null);
        setNewEntryName('');
        await loadDirectory(currentDir);
      } else if (creatingKind === 'file') {
        await saveWorkspaceFileContent(activeConversationId, targetPath, '');
        setCreatingKind(null);
        setNewEntryName('');
        await loadDirectory(currentDir);
        await loadFile(targetPath);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create entry.');
    }
  };

  const handleUploadFiles = async (files: FileList | File[]) => {
    const list = Array.from(files);
    if (list.length === 0 || !activeConversationId) return;
    setUploading(true);
    setError(null);
    try {
      for (const file of list) {
        if (file.size > maxUploadSizeMb * 1024 * 1024) {
          throw new Error(`"${file.name}" exceeds max upload size (${maxUploadSizeMb} MB).`);
        }
        await uploadWorkspaceFile(activeConversationId, currentDir, file);
      }
      await loadDirectory(currentDir);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed.');
    } finally {
      setUploading(false);
      if (uploadInputRef.current) uploadInputRef.current.value = '';
    }
  };

  const handleConfirmDelete = async () => {
    if (!pendingDelete || !activeConversationId) return;
    const target = pendingDelete;
    setPendingDelete(null);
    setError(null);
    try {
      await deleteWorkspaceFile(activeConversationId, target.path);
      if (
        openFile &&
        (openFile.path === target.path || openFile.path.startsWith(`${target.path}/`))
      ) {
        setOpenFile(null);
      }
      await loadDirectory(currentDir);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed.');
    }
  };

  const handleOpenAsArtifact = async () => {
    if (!activeConversationId || !openFile) return;
    setError(null);
    try {
      if (isDirty) {
        await handleSaveFile();
      }
      const artifact = await presentWorkspaceArtifact(activeConversationId, {
        path: openFile.path,
        title: openFile.name,
      });
      onArtifactCreated?.(artifact);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to open as Artifact.');
    }
  };

  const breadcrumbs = useMemo(() => {
    if (!currentDir) return [];
    const parts = currentDir.split('/').filter(Boolean);
    return parts.map((label, idx) => ({
      label,
      path: parts.slice(0, idx + 1).join('/'),
    }));
  }, [currentDir]);

  const showPreviewToggle = Boolean(
    openFile && !openFile.tooLarge && isPreviewableFile(openFile.path, openFile.mimeType)
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 px-3 pb-3 pt-1 sm:px-4 sm:pb-4">
      {/* Sub-header toolbar */}
      <div className="flex flex-col gap-2 rounded-2xl border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]/45 px-2.5 py-2 sm:px-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={() => guardUnsaved(onBackToChat)}
            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-2.5 text-xs font-medium text-[var(--cgpt-text)] transition hover:bg-[var(--cgpt-surface-hover)] sm:px-3"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span className="hidden xs:inline sm:inline">Back to Chat</span>
            <span className="xs:hidden sm:hidden">Chat</span>
          </button>

          <div className="flex min-w-0 flex-1 items-center gap-1.5 text-xs text-[var(--cgpt-text-secondary)]">
            <span className="hidden shrink-0 sm:inline">Workspace:</span>
            <div className="min-w-0 flex-1 lg:w-64 lg:flex-none">
              <ThemedSelect
                variant="field"
                size="sm"
                ariaLabel="Select chat workspace"
                value={activeConversationId}
                onChange={(nextId) => guardUnsaved(() => onSelectConversation(nextId))}
                options={conversations.map((c) => ({
                  value: c.id,
                  label: c.title || 'New chat',
                  description: `/workspace (${c.containerStatus})`,
                }))}
              />
            </div>
          </div>
        </div>

        {/* Mobile pane switcher */}
        <div className="flex h-8 w-full items-center gap-0.5 rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] p-0.5 lg:hidden">
          {(['files', 'editor', 'terminal'] as const).map((pane) => {
            const active = mobilePane === pane;
            return (
              <button
                key={pane}
                type="button"
                onClick={() => setMobilePane(pane)}
                className={`relative inline-flex h-full flex-1 items-center justify-center rounded-md px-3 text-center text-[12px] font-medium capitalize leading-none transition ${
                  active ? 'text-[var(--cgpt-bg)]' : 'text-[var(--cgpt-text-secondary)]'
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="workspaceMobilePanePill"
                    transition={{ type: 'spring', stiffness: 450, damping: 34 }}
                    className="absolute inset-0 rounded-md bg-[var(--cgpt-text)]"
                  />
                )}
                <span className="relative z-10">{pane}</span>
              </button>
            );
          })}
        </div>
      </div>

      <AnimatePresence initial={false}>
        {error && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ type: 'spring', stiffness: 400, damping: 34 }}
            className="overflow-hidden"
          >
            <div className="flex items-center justify-between gap-2 rounded-xl border border-rose-500/40 bg-rose-500/10 px-3.5 py-2 text-xs text-rose-400">
              <span>{error}</span>
              <button
                type="button"
                onClick={() => setError(null)}
                className="text-[11px] underline hover:opacity-80"
              >
                Dismiss
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Main Split Panes */}
      <div
        ref={splitContainerRef}
        className="flex min-h-0 flex-1 flex-col lg:flex-row"
      >
        {/* LEFT: File Explorer */}
        <motion.div
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            if (e.dataTransfer.files?.length) {
              void handleUploadFiles(e.dataTransfer.files);
            }
          }}
          animate={isDesktop ? { width: `${explorerWidthPct}%` } : { width: '100%' }}
          transition={
            draggingSplit === 'vertical'
              ? { duration: 0 }
              : { type: 'spring', stiffness: 420, damping: 36 }
          }
          className={`relative flex min-h-0 shrink-0 flex-col overflow-hidden rounded-2xl border bg-[var(--cgpt-surface)]/30 transition-colors ${
            dragOver ? 'border-emerald-500 bg-emerald-500/5' : 'border-[var(--cgpt-border)]'
          } ${mobilePane === 'files' ? 'flex-1 lg:flex-none flex' : 'hidden lg:flex'} ${
            draggingSplit ? 'select-none' : ''
          }`}
        >
          {/* Explorer Mode Tabs (Files | Git) */}
          <div className="flex shrink-0 items-center gap-1 border-b border-[var(--cgpt-border)] px-2.5 py-2">
            <div className="inline-flex flex-1 items-center gap-0.5 rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] p-0.5">
              {(['files', 'git'] as const).map((t) => {
                const active = explorerTab === t;
                const gitCount = gitStatus?.files.length ?? 0;
                return (
                  <button
                    key={t}
                    type="button"
                    onClick={() => {
                      setExplorerTab(t);
                      if (t === 'git') void loadGitStatus();
                    }}
                    className={`relative flex flex-1 items-center justify-center gap-1.5 rounded-md px-2.5 py-1 text-[11.5px] font-medium transition ${
                      active ? 'text-[var(--cgpt-bg)]' : 'text-[var(--cgpt-text-secondary)] hover:text-[var(--cgpt-text)]'
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="workspaceExplorerTabPill"
                        transition={{ type: 'spring', stiffness: 450, damping: 34 }}
                        className="absolute inset-0 rounded-md bg-[var(--cgpt-text)]"
                      />
                    )}
                    <span className="relative z-10 inline-flex items-center gap-1.5">
                      {t === 'files' ? (
                        <>
                          <Folder className="h-3.5 w-3.5" />
                          <span>Files</span>
                        </>
                      ) : (
                        <>
                          <GitBranch className="h-3.5 w-3.5" />
                          <span>Git</span>
                          {gitStatus?.isGitRepo && gitCount > 0 && (
                            <span
                              className={`rounded-full px-1.5 text-[10px] font-semibold ${
                                active
                                  ? 'bg-[var(--cgpt-bg)]/20 text-[var(--cgpt-bg)]'
                                  : 'bg-amber-500/20 text-amber-400'
                              }`}
                            >
                              {gitCount}
                            </span>
                          )}
                        </>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
            <a
              href={workspaceZipUrl(activeConversationId, currentDir, showHidden)}
              download
              title={`Download ${currentDir ? currentDir.split('/').pop() : 'workspace'} as ZIP`}
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] text-[var(--cgpt-text-secondary)] transition hover:bg-[var(--cgpt-surface-hover)] hover:text-[var(--cgpt-text)]"
            >
              <FileArchive className="h-3.5 w-3.5" />
            </a>
          </div>

          {explorerTab === 'git' ? (
            <div className="flex min-h-0 flex-1 flex-col">
              <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--cgpt-border)] px-3 py-2 text-xs">
                <div className="flex min-w-0 items-center gap-1.5">
                  <GitBranch className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                  <span className="truncate font-mono font-medium text-[var(--cgpt-text)]">
                    {gitStatus?.isGitRepo ? gitStatus.branch : 'Not a git repo'}
                  </span>
                  {gitStatus?.isGitRepo && (gitStatus.ahead > 0 || gitStatus.behind > 0) && (
                    <span className="shrink-0 text-[10.5px] text-[var(--cgpt-text-muted)]">
                      {gitStatus.ahead > 0 ? `↑${gitStatus.ahead}` : ''}
                      {gitStatus.behind > 0 ? `↓${gitStatus.behind}` : ''}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1">
                  {gitStatus?.isGitRepo && !gitStatus.clean && (
                    <button
                      type="button"
                      onClick={() => guardUnsaved(() => void openGitDiff('', false))}
                      className="rounded-md border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-2 py-1 text-[10.5px] font-medium text-[var(--cgpt-text-secondary)] hover:bg-[var(--cgpt-surface-hover)] hover:text-[var(--cgpt-text)]"
                    >
                      All diff
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void loadGitStatus()}
                    title="Refresh git status"
                    className="rounded-lg p-1 text-[var(--cgpt-text-secondary)] hover:bg-[var(--cgpt-surface)] hover:text-[var(--cgpt-text)]"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${loadingGit ? 'animate-spin' : ''}`} />
                  </button>
                </div>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
                {loadingGit && !gitStatus ? (
                  <div className="flex items-center justify-center gap-2 py-10 text-xs text-[var(--cgpt-text-muted)]">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>Checking git status…</span>
                  </div>
                ) : !gitStatus?.isGitRepo ? (
                  <div className="px-4 py-10 text-center text-xs text-[var(--cgpt-text-muted)]">
                    This workspace is not a Git repository yet.
                  </div>
                ) : gitStatus.files.length === 0 ? (
                  <div className="px-4 py-10 text-center text-xs text-[var(--cgpt-text-muted)]">
                    Working tree clean — no modified or untracked files.
                  </div>
                ) : (
                  gitStatus.files.map((gf) => {
                    const isStaged = gf.category === 'staged';
                    const badge =
                      gf.category === 'untracked'
                        ? 'U'
                        : isStaged
                          ? gf.indexStatus
                          : gf.worktreeStatus;
                    const badgeColor =
                      gf.category === 'untracked' || badge === 'A'
                        ? 'text-emerald-400'
                        : badge === 'D'
                          ? 'text-rose-400'
                          : gf.category === 'conflicted'
                            ? 'text-amber-400'
                            : 'text-sky-400';
                    const isSelected = activeDiff?.path === gf.path && activeDiff?.staged === isStaged;
                    return (
                      <button
                        key={`${gf.category}:${gf.path}`}
                        type="button"
                        onClick={() => guardUnsaved(() => void openGitDiff(gf.path, isStaged))}
                        className={`flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-xs transition ${
                          isSelected
                            ? 'bg-[var(--cgpt-surface)] font-medium text-[var(--cgpt-text)]'
                            : 'text-[var(--cgpt-text)] hover:bg-[var(--cgpt-surface-hover)]/70'
                        }`}
                      >
                        <span className={`w-4 shrink-0 text-center font-mono text-[11px] font-bold ${badgeColor}`}>
                          {badge}
                        </span>
                        <span className="min-w-0 flex-1 truncate font-mono text-[11.5px]">
                          {gf.path}
                        </span>
                        {isStaged && (
                          <span className="shrink-0 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[9.5px] font-medium text-emerald-400">
                            staged
                          </span>
                        )}
                      </button>
                    );
                  })
                )}
              </div>
            </div>
          ) : (
            <>
          {/* Explorer Header */}
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--cgpt-border)] px-3 py-2">
            <div
              ref={breadcrumbStripRef}
              className="flex min-w-0 items-center gap-1 overflow-x-auto text-xs font-medium [scrollbar-width:thin]"
            >
              <button
                type="button"
                onClick={() => {
                  setFileQuery('');
                  void loadDirectory('');
                }}
                className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 font-mono text-[11.5px] text-[var(--cgpt-text)] hover:bg-[var(--cgpt-surface)]"
              >
                <FolderOpen className="h-3.5 w-3.5 text-amber-400" />
                <span>/workspace</span>
              </button>
              {breadcrumbs.map((bc) => (
                <div key={bc.path} className="flex shrink-0 items-center">
                  <ChevronRight className="h-3 w-3 text-[var(--cgpt-text-muted)]" />
                  <button
                    type="button"
                    onClick={() => {
                      setFileQuery('');
                      void loadDirectory(bc.path);
                    }}
                    className="rounded-md px-1.5 py-0.5 font-mono text-[11.5px] text-[var(--cgpt-text-secondary)] hover:bg-[var(--cgpt-surface)] hover:text-[var(--cgpt-text)]"
                  >
                    {bc.label}
                  </button>
                </div>
              ))}
            </div>

            <div className="flex shrink-0 items-center gap-0.5">
              <button
                type="button"
                onClick={() => setShowHidden((v) => !v)}
                title={showHidden ? 'Hide dotfiles' : 'Show hidden dotfiles'}
                className={`rounded-lg p-1.5 transition ${
                  showHidden
                    ? 'bg-[var(--cgpt-surface)] text-[var(--cgpt-text)]'
                    : 'text-[var(--cgpt-text-secondary)] hover:bg-[var(--cgpt-surface)] hover:text-[var(--cgpt-text)]'
                }`}
              >
                {showHidden ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
              </button>
              <button
                type="button"
                onClick={() => {
                  setCreatingKind((cur) => (cur === 'file' ? null : 'file'));
                  setNewEntryName('');
                }}
                title="New file"
                className="rounded-lg p-1.5 text-[var(--cgpt-text-secondary)] hover:bg-[var(--cgpt-surface)] hover:text-[var(--cgpt-text)]"
              >
                <FilePlus2 className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setCreatingKind((cur) => (cur === 'folder' ? null : 'folder'));
                  setNewEntryName('');
                }}
                title="New folder"
                className="rounded-lg p-1.5 text-[var(--cgpt-text-secondary)] hover:bg-[var(--cgpt-surface)] hover:text-[var(--cgpt-text)]"
              >
                <FolderPlus className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => uploadInputRef.current?.click()}
                disabled={uploading}
                title={`Upload files (max ${maxUploadSizeMb} MB)`}
                className="rounded-lg p-1.5 text-[var(--cgpt-text-secondary)] hover:bg-[var(--cgpt-surface)] hover:text-[var(--cgpt-text)] disabled:opacity-40"
              >
                {uploading ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Upload className="h-3.5 w-3.5" />
                )}
              </button>
              <input
                ref={uploadInputRef}
                type="file"
                multiple
                className="hidden"
                onChange={(e) => {
                  if (e.target.files) void handleUploadFiles(e.target.files);
                }}
              />
              <button
                type="button"
                onClick={() => {
                  void loadDirectory(currentDir);
                  void loadGitStatus();
                }}
                title="Refresh files"
                className="rounded-lg p-1.5 text-[var(--cgpt-text-secondary)] hover:bg-[var(--cgpt-surface)] hover:text-[var(--cgpt-text)]"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loadingDir ? 'animate-spin' : ''}`} />
              </button>
            </div>
          </div>

          {/* Search & Sort Controls */}
          <div className="flex shrink-0 items-center gap-1.5 border-b border-[var(--cgpt-border)] px-2.5 py-1.5">
            <div className="relative flex min-w-0 flex-1 items-center">
              <Search className="pointer-events-none absolute left-2 h-3.5 w-3.5 text-[var(--cgpt-text-muted)]" />
              <input
                value={fileQuery}
                onChange={(e) => setFileQuery(e.target.value)}
                placeholder="Search files..."
                className="h-7 w-full rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] pl-7 pr-6 text-xs text-[var(--cgpt-text)] placeholder-[var(--cgpt-text-muted)] outline-none"
              />
              {searchingFiles && (
                <Loader2 className="absolute right-2 h-3 w-3 animate-spin text-[var(--cgpt-text-muted)]" />
              )}
              {!searchingFiles && fileQuery && (
                <button
                  type="button"
                  onClick={() => setFileQuery('')}
                  aria-label="Clear file search"
                  className="absolute right-1.5 rounded p-0.5 text-[var(--cgpt-text-muted)] hover:text-[var(--cgpt-text)]"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
            <div className="w-[92px] shrink-0">
              <ThemedSelect
                variant="field"
                size="sm"
                ariaLabel="Sort files"
                value={sortBy}
                onChange={(v) => setSortBy(v as 'name' | 'size' | 'modified')}
                options={[
                  { value: 'name', label: 'Name' },
                  { value: 'size', label: 'Size' },
                  { value: 'modified', label: 'Date' },
                ]}
              />
            </div>
            <button
              type="button"
              onClick={() => setSortAsc((v) => !v)}
              title={sortAsc ? 'Sort ascending' : 'Sort descending'}
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] text-[var(--cgpt-text-secondary)] hover:bg-[var(--cgpt-surface-hover)] hover:text-[var(--cgpt-text)]"
            >
              {sortAsc ? <ArrowDownAZ className="h-3.5 w-3.5" /> : <ArrowUpAZ className="h-3.5 w-3.5" />}
            </button>
          </div>

          {/* Inline New File / Folder Form */}
          <AnimatePresence initial={false}>
            {creatingKind && (
              <motion.div
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: 'auto', opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                transition={{ type: 'spring', stiffness: 420, damping: 34 }}
                className="overflow-hidden border-b border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]/40"
              >
                <div className="flex items-center gap-1.5 p-2 text-xs">
                  <input
                    autoFocus
                    value={newEntryName}
                    onChange={(e) => setNewEntryName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void handleCreateEntry();
                      } else if (e.key === 'Escape') {
                        setCreatingKind(null);
                      }
                    }}
                    placeholder={creatingKind === 'folder' ? 'folder-name' : 'filename.txt'}
                    className="min-w-0 flex-1 rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-2.5 py-1.5 font-mono text-xs outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => void handleCreateEntry()}
                    className="inline-flex h-8 shrink-0 items-center justify-center rounded-lg bg-[var(--cgpt-text)] px-3 text-[11px] font-semibold text-[var(--cgpt-bg)]"
                  >
                    Create
                  </button>
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          {/* File Entries List */}
          <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
            {currentDir && fileQuery.trim().length < 2 && (
              <button
                type="button"
                onClick={() => {
                  const parent = currentDir.split('/').slice(0, -1).join('/');
                  void loadDirectory(parent);
                }}
                className="mb-0.5 flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-xs text-[var(--cgpt-text-secondary)] hover:bg-[var(--cgpt-surface-hover)]"
              >
                <Folder className="h-4 w-4 text-[var(--cgpt-text-muted)]" />
                <span className="font-mono">..</span>
              </button>
            )}

            {visibleEntries.length === 0 && !loadingDir && !searchingFiles ? (
              <div className="flex flex-col items-center justify-center px-4 py-12 text-center text-xs text-[var(--cgpt-text-muted)]">
                <FolderOpen className="mb-2 h-7 w-7 opacity-40" />
                <p>{fileQuery.trim() ? 'No matching files found.' : 'No files in this directory yet.'}</p>
                {!fileQuery.trim() && (
                  <p className="mt-1 text-[11px]">Drag & drop files here or click Upload.</p>
                )}
              </div>
            ) : (
              visibleEntries.map((entry) => {
                const Icon = entryIcon(entry);
                const selected = openFile?.path === entry.path;
                const isRenaming = renamingEntry?.path === entry.path;
                const showRelSub = fileQuery.trim().length >= 2 && entry.path.includes('/');
                return (
                  <div
                    key={entry.path}
                    className={`group flex items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-xs transition ${
                      selected
                        ? 'bg-[var(--cgpt-surface)] font-medium text-[var(--cgpt-text)]'
                        : 'text-[var(--cgpt-text)] hover:bg-[var(--cgpt-surface-hover)]/70'
                    }`}
                  >
                    {isRenaming ? (
                      <div className="flex min-w-0 flex-1 items-center gap-2 py-0.5">
                        <Icon className="h-4 w-4 shrink-0 text-[var(--cgpt-text-secondary)]" />
                        <input
                          autoFocus
                          value={renameValue}
                          onChange={(e) => setRenameValue(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              void handleRenameSubmit();
                            } else if (e.key === 'Escape') {
                              setRenamingEntry(null);
                            }
                          }}
                          onBlur={() => void handleRenameSubmit()}
                          className="min-w-0 flex-1 rounded-md border border-[var(--cgpt-text-muted)] bg-[var(--cgpt-bg)] px-1.5 py-0.5 font-mono text-xs outline-none"
                        />
                      </div>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            if (entry.isDirectory) {
                              setFileQuery('');
                              void loadDirectory(entry.path);
                            } else {
                              guardUnsaved(() => {
                                setActiveDiff(null);
                                void loadFile(entry.path);
                              });
                            }
                          }}
                          className="flex min-w-0 flex-1 items-center gap-2 py-0.5 text-left"
                        >
                          <Icon
                            className={`h-4 w-4 shrink-0 ${
                              entry.isDirectory
                                ? 'text-amber-400'
                                : 'text-[var(--cgpt-text-secondary)]'
                            }`}
                          />
                          <div className="min-w-0 flex-1">
                            <div className="truncate">{entry.name}</div>
                            {showRelSub && (
                              <div className="truncate font-mono text-[10px] text-[var(--cgpt-text-muted)]">
                                {entry.path}
                              </div>
                            )}
                          </div>
                        </button>

                        <div className="flex shrink-0 items-center gap-0.5">
                          {!entry.isDirectory && (
                            <span className="text-[10.5px] text-[var(--cgpt-text-muted)] group-hover:hidden">
                              {formatBytes(entry.size)}
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              setRenamingEntry(entry);
                              setRenameValue(entry.name);
                            }}
                            title={`Rename ${entry.name}`}
                            className="rounded-md p-1 text-[var(--cgpt-text-muted)] opacity-80 transition hover:bg-black/10 hover:text-[var(--cgpt-text)] sm:opacity-0 sm:group-hover:opacity-100 dark:hover:bg-white/10"
                          >
                            <Pencil className="h-3 w-3" />
                          </button>
                          {entry.isDirectory ? (
                            <a
                              href={workspaceZipUrl(activeConversationId, entry.path, showHidden)}
                              download
                              title="Download folder as ZIP"
                              className="rounded-md p-1 text-[var(--cgpt-text-muted)] opacity-80 transition hover:bg-black/10 hover:text-[var(--cgpt-text)] sm:opacity-0 sm:group-hover:opacity-100 dark:hover:bg-white/10"
                            >
                              <FileArchive className="h-3.5 w-3.5" />
                            </a>
                          ) : (
                            <a
                              href={workspaceDownloadUrl(activeConversationId, entry.path)}
                              download={entry.name}
                              title="Download file"
                              className="rounded-md p-1 text-[var(--cgpt-text-muted)] opacity-80 transition hover:bg-black/10 hover:text-[var(--cgpt-text)] sm:opacity-0 sm:group-hover:opacity-100 dark:hover:bg-white/10"
                            >
                              <Download className="h-3.5 w-3.5" />
                            </a>
                          )}
                          <button
                            type="button"
                            onClick={() => setPendingDelete(entry)}
                            title={`Delete ${entry.name}`}
                            className="rounded-md p-1 text-[var(--cgpt-text-muted)] opacity-80 transition hover:bg-rose-500/10 hover:text-rose-400 sm:opacity-0 sm:group-hover:opacity-100"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                );
              })
            )}
          </div>
            </>
          )}
        </motion.div>

        {/* Vertical Split Resize Handle */}
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize workspace file explorer and editor panes"
          title="Drag to resize panes (double-click to reset)"
          onPointerDown={(e) => startSplitDrag('vertical', e)}
          onDoubleClick={() => {
            setExplorerWidthPct(DEFAULT_EXPLORER_WIDTH_PCT);
            persistSplitValue(EXPLORER_PCT_STORAGE_KEY, DEFAULT_EXPLORER_WIDTH_PCT);
          }}
          className="group hidden w-3 shrink-0 cursor-col-resize touch-none select-none items-center justify-center lg:flex"
        >
          <div
            className={`rounded-full transition-all duration-150 ${
              draggingSplit === 'vertical'
                ? 'h-14 w-1.5 bg-[var(--cgpt-text)]'
                : 'h-10 w-1 bg-[var(--cgpt-border)] group-hover:h-12 group-hover:bg-[var(--cgpt-text-secondary)]'
            }`}
          />
        </div>

        {/* RIGHT: File Editor/Viewer + Bash Terminal */}
        <div
          ref={rightPaneRef}
          className={`flex min-h-0 min-w-0 flex-1 flex-col ${
            mobilePane === 'files' ? 'hidden lg:flex' : 'flex'
          }`}
        >
          {/* File Viewer / Editor Card */}
          <motion.div
            animate={
              isDesktop
                ? {
                    opacity: terminalExpanded ? 0 : 1,
                    scale: terminalExpanded ? 0.985 : 1,
                  }
                : { opacity: 1, scale: 1 }
            }
            transition={{ type: 'spring', stiffness: 380, damping: 34 }}
            aria-hidden={isDesktop && terminalExpanded}
            className={`min-h-0 flex-1 flex-col overflow-hidden ${
              mobilePane === 'editor' ? 'flex' : 'hidden lg:flex'
            } ${isDesktop && terminalExpanded ? 'pointer-events-none' : ''}`}
          >
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]/25">
              {loadingFile || loadingDiff ? (
                <div className="flex flex-1 items-center justify-center gap-2 text-xs text-[var(--cgpt-text-muted)]">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>{loadingDiff ? 'Loading diff...' : 'Loading file...'}</span>
                </div>
              ) : activeDiff && !openFile ? (
                <WorkspaceGitDiffViewer diffResult={activeDiff} />
              ) : !openFile ? (
                <div className="flex flex-1 flex-col items-center justify-center px-6 text-center text-xs text-[var(--cgpt-text-muted)]">
                  <FileCode2 className="mb-2 h-8 w-8 opacity-35" />
                  <p className="font-medium text-[var(--cgpt-text-secondary)]">
                    Select a file to view or edit
                  </p>
                  <p className="mt-1 max-w-sm text-[11px]">
                    Edit code, preview media & PDFs, inspect git diffs, or run commands below.
                  </p>
                </div>
              ) : (
                <>
                  <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--cgpt-border)] px-3 py-2 text-xs sm:px-3.5">
                    <div className="flex min-w-0 flex-1 items-center gap-2">
                      <span className="min-w-0 truncate font-mono font-medium text-[var(--cgpt-text)]">
                        /workspace/{openFile.path}
                      </span>
                      {openFile.highlightLine && (
                        <span className="shrink-0 rounded-full bg-amber-500/15 px-2 py-0.5 font-mono text-[10.5px] text-amber-400">
                          L{openFile.highlightLine}
                        </span>
                      )}
                      {isDirty && (
                        <span className="shrink-0 rounded-full bg-amber-500/20 px-2 py-0.5 text-[10.5px] font-medium text-amber-400">
                          Unsaved
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {showPreviewToggle && (
                        <div className="inline-flex h-8 items-center gap-0.5 rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] p-0.5">
                          {(['edit', 'preview'] as const).map((mode) => {
                            const active = editorMode === mode;
                            return (
                              <button
                                key={mode}
                                type="button"
                                onClick={() => setEditorMode(mode)}
                                className={`relative inline-flex h-full items-center justify-center gap-1 rounded-md px-2.5 text-[11px] font-medium leading-none transition ${
                                  active
                                    ? 'text-[var(--cgpt-bg)]'
                                    : 'text-[var(--cgpt-text-secondary)]'
                                }`}
                              >
                                {active && (
                                  <motion.span
                                    layoutId="workspaceEditorModePill"
                                    transition={{ type: 'spring', stiffness: 450, damping: 34 }}
                                    className="absolute inset-0 rounded-md bg-[var(--cgpt-text)]"
                                  />
                                )}
                                <span className="relative z-10 inline-flex items-center gap-1">
                                  {mode === 'preview' ? (
                                    <>
                                      <Eye className="h-3 w-3" />
                                      <span>Preview</span>
                                    </>
                                  ) : (
                                    <>
                                      <Code2 className="h-3 w-3" />
                                      <span>Edit</span>
                                    </>
                                  )}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      )}

                      {artifactsEnabled && !openFile.isBinary && !openFile.tooLarge && (
                        <button
                          type="button"
                          onClick={() => void handleOpenAsArtifact()}
                          title="Open in side-by-side Artifact viewer"
                          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-2.5 text-[11px] font-medium leading-none text-[var(--cgpt-text-secondary)] hover:bg-[var(--cgpt-surface)] hover:text-[var(--cgpt-text)]"
                        >
                          <Sparkles className="h-3 w-3" />
                          <span>Artifact</span>
                        </button>
                      )}

                      {!openFile.isBinary && !openFile.tooLarge && editorMode === 'edit' && (
                        <button
                          type="button"
                          onClick={() => setEditorWrap((v) => !v)}
                          title={editorWrap ? 'Disable word wrap' : 'Enable word wrap'}
                          aria-pressed={editorWrap}
                          className={`inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--cgpt-border)] transition ${
                            editorWrap
                              ? 'bg-[var(--cgpt-text)] text-[var(--cgpt-bg)]'
                              : 'bg-[var(--cgpt-bg)] text-[var(--cgpt-text-secondary)] hover:bg-[var(--cgpt-surface)] hover:text-[var(--cgpt-text)]'
                          }`}
                        >
                          <WrapText className="h-3.5 w-3.5" />
                        </button>
                      )}

                      {!openFile.isBinary && !openFile.tooLarge && (
                        <button
                          type="button"
                          disabled={savingFile || !isDirty}
                          onClick={() => void handleSaveFile()}
                          className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--cgpt-text)] px-3 text-[11px] font-semibold leading-none text-[var(--cgpt-bg)] transition hover:opacity-85 disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          {savingFile ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : justSaved ? (
                            <Check className="h-3 w-3" />
                          ) : (
                            <Save className="h-3 w-3" />
                          )}
                          <span>{justSaved ? 'Saved' : 'Save'}</span>
                        </button>
                      )}

                      <a
                        href={workspaceDownloadUrl(activeConversationId, openFile.path)}
                        download={openFile.name}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-2.5 text-[11px] font-medium leading-none text-[var(--cgpt-text-secondary)] hover:bg-[var(--cgpt-surface)] hover:text-[var(--cgpt-text)]"
                      >
                        <Download className="h-3 w-3" />
                        <span>Download</span>
                      </a>
                    </div>
                  </div>

                  <div
                    className={`min-h-0 flex-1 overflow-auto bg-[var(--cgpt-bg)] ${
                      draggingSplit ? 'pointer-events-none' : ''
                    }`}
                  >
                    {openFile.mimeType.startsWith('image/') && !openFile.mimeType.includes('svg') ? (
                      <div className="flex h-full items-center justify-center p-6">
                        <button
                          type="button"
                          onClick={() =>
                            openImage({
                              src: workspaceDownloadUrl(activeConversationId, openFile.path, true),
                              alt: openFile.name,
                              filename: openFile.name,
                              downloadUrl: workspaceDownloadUrl(activeConversationId, openFile.path),
                            })
                          }
                          title="Click to zoom image"
                          className="flex max-h-full max-w-full cursor-zoom-in items-center justify-center rounded-xl focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cgpt-text-muted)]"
                        >
                          <img
                            src={workspaceDownloadUrl(activeConversationId, openFile.path, true)}
                            alt={openFile.name}
                            className="max-h-full max-w-full rounded-xl border border-[var(--cgpt-border)] object-contain shadow-sm"
                          />
                        </button>
                      </div>
                    ) : isMediaOrPdfPreviewable(openFile.mimeType) === 'pdf' ? (
                      <div className="flex h-full flex-col">
                        <div className="flex shrink-0 items-center justify-between border-b border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]/40 px-3 py-1.5 text-[11px] text-[var(--cgpt-text-muted)]">
                          <span>PDF Preview</span>
                          <a
                            href={workspaceDownloadUrl(activeConversationId, openFile.path, true)}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 font-medium text-[var(--cgpt-text-secondary)] hover:text-[var(--cgpt-text)]"
                          >
                            <ExternalLink className="h-3 w-3" />
                            <span>Open in tab</span>
                          </a>
                        </div>
                        <iframe
                          title={openFile.name}
                          src={workspaceDownloadUrl(activeConversationId, openFile.path, true)}
                          className="min-h-0 flex-1 w-full border-0 bg-white"
                        />
                      </div>
                    ) : isMediaOrPdfPreviewable(openFile.mimeType) === 'video' ? (
                      <div className="flex h-full items-center justify-center bg-black/90 p-4">
                        <video
                          controls
                          playsInline
                          preload="metadata"
                          src={workspaceDownloadUrl(activeConversationId, openFile.path, true)}
                          className="max-h-full max-w-full rounded-xl shadow-lg"
                        />
                      </div>
                    ) : isMediaOrPdfPreviewable(openFile.mimeType) === 'audio' ? (
                      <div className="flex h-full flex-col items-center justify-center gap-4 p-8 text-center">
                        <div className="flex h-16 w-16 items-center justify-center rounded-2xl border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]">
                          <Music className="h-8 w-8 text-sky-400" />
                        </div>
                        <div>
                          <div className="text-sm font-medium text-[var(--cgpt-text)]">{openFile.name}</div>
                          <div className="mt-0.5 text-[11px] text-[var(--cgpt-text-muted)]">
                            {openFile.mimeType} · {formatBytes(openFile.size)}
                          </div>
                        </div>
                        <audio
                          controls
                          preload="metadata"
                          src={workspaceDownloadUrl(activeConversationId, openFile.path, true)}
                          className="w-full max-w-md"
                        />
                      </div>
                    ) : openFile.tooLarge || openFile.isBinary ? (
                      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-xs text-[var(--cgpt-text-muted)]">
                        <FileIcon className="h-8 w-8 opacity-40" />
                        <p>
                          {openFile.tooLarge
                            ? `File is too large for inline editing (${formatBytes(openFile.size)}).`
                            : `Binary file (${openFile.mimeType}, ${formatBytes(openFile.size)}).`}
                        </p>
                        <a
                          href={workspaceDownloadUrl(activeConversationId, openFile.path)}
                          download={openFile.name}
                          className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--cgpt-text)] px-4 text-xs font-semibold text-[var(--cgpt-bg)]"
                        >
                          <Download className="h-3.5 w-3.5" />
                          Download {openFile.name}
                        </a>
                      </div>
                    ) : editorMode === 'preview' ? (
                      openFile.path.toLowerCase().endsWith('.svg') ? (() => {
                        const svgSrc = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(openFile.content)}`;
                        return (
                          <div className="flex h-full items-center justify-center p-6">
                            <button
                              type="button"
                              onClick={() =>
                                openImage({
                                  src: svgSrc,
                                  alt: openFile.name,
                                  filename: openFile.name,
                                  downloadUrl: workspaceDownloadUrl(activeConversationId, openFile.path),
                                })
                              }
                              title="Click to zoom SVG"
                              className="flex max-h-full max-w-full cursor-zoom-in items-center justify-center rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cgpt-text-muted)]"
                            >
                              <img
                                src={svgSrc}
                                alt={openFile.name}
                                className="max-h-full max-w-full"
                              />
                            </button>
                          </div>
                        );
                      })() : /\.(html?|htm)$/i.test(openFile.path) ? (
                        <iframe
                          title={openFile.name}
                          sandbox="allow-scripts allow-modals"
                          srcDoc={openFile.content}
                          className="h-full w-full border-0 bg-white"
                        />
                      ) : (
                        <div className="mx-auto max-w-3xl p-5">
                          <MarkdownRenderer
                            content={openFile.content}
                            conversationId={activeConversationId}
                            basePath={openFile.path}
                            onOpenWorkspaceFile={(filePath, line) => void loadFile(filePath, line)}
                          />
                        </div>
                      )
                    ) : (
                      <WorkspaceCodeEditor
                        value={openFile.content}
                        filePath={openFile.path}
                        highlightLine={openFile.highlightLine}
                        wordWrap={editorWrap}
                        textareaRef={editorTextareaRef}
                        onChange={(nextContent) =>
                          setOpenFile((prev) =>
                            prev ? { ...prev, content: nextContent } : null
                          )
                        }
                        onSave={() => void handleSaveFile()}
                      />
                    )}
                  </div>
                </>
              )}
            </div>
          </motion.div>

          {/* Horizontal Split Resize Handle */}
          <motion.div
            role="separator"
            aria-orientation="horizontal"
            aria-label="Resize workspace editor and terminal panes"
            title="Drag to resize terminal (double-click to reset)"
            onPointerDown={(e) => startSplitDrag('horizontal', e)}
            onDoubleClick={() => {
              if (terminalExpanded) return;
              setTerminalHeightPx(DEFAULT_TERMINAL_HEIGHT_PX);
              persistSplitValue(TERMINAL_PX_STORAGE_KEY, DEFAULT_TERMINAL_HEIGHT_PX);
            }}
            animate={{
              height: terminalExpanded ? 0 : 12,
              opacity: terminalExpanded ? 0 : 1,
            }}
            transition={{ type: 'spring', stiffness: 380, damping: 34 }}
            className={`group hidden shrink-0 cursor-row-resize touch-none select-none items-center justify-center overflow-hidden lg:flex ${
              terminalExpanded ? 'pointer-events-none' : ''
            }`}
          >
            <div
              className={`rounded-full transition-all duration-150 ${
                draggingSplit === 'horizontal'
                  ? 'h-1.5 w-14 bg-[var(--cgpt-text)]'
                  : 'h-1 w-10 bg-[var(--cgpt-border)] group-hover:w-12 group-hover:bg-[var(--cgpt-text-secondary)]'
              }`}
            />
          </motion.div>

          {/* Bash Terminal */}
          <motion.div
            animate={
              isDesktop
                ? {
                    height: terminalExpanded
                      ? Math.max(240, rightPaneHeight || 560)
                      : rightPaneHeight > 0
                        ? clampNumber(
                            terminalHeightPx,
                            MIN_TERMINAL_HEIGHT_PX,
                            Math.max(MIN_TERMINAL_HEIGHT_PX + 40, rightPaneHeight - 140)
                          )
                        : terminalHeightPx,
                  }
                : { height: '100%' }
            }
            transition={
              draggingSplit === 'horizontal'
                ? { duration: 0 }
                : { type: 'spring', stiffness: 380, damping: 34 }
            }
            className={`shrink-0 overflow-hidden ${
              mobilePane === 'terminal' ? 'flex-1 min-h-0 flex flex-col' : 'hidden lg:flex lg:flex-col'
            } ${draggingSplit ? 'pointer-events-none select-none' : ''}`}
          >
            {activeConversationId && (
              <WorkspaceTerminal
                conversationId={activeConversationId}
                expanded={terminalExpanded}
                onToggleExpand={() => setTerminalExpanded((v) => !v)}
                onCommandComplete={() => void loadDirectory(currentDir)}
              />
            )}
          </motion.div>
        </div>
      </div>

      <ConfirmDialog
        open={Boolean(pendingDelete)}
        title={`Delete ${pendingDelete?.isDirectory ? 'folder' : 'file'}?`}
        description={`Permanently delete "/workspace/${pendingDelete?.path}"? This cannot be undone.`}
        confirmLabel="Delete"
        destructive
        onCancel={() => setPendingDelete(null)}
        onConfirm={() => void handleConfirmDelete()}
      />

      <ConfirmDialog
        open={Boolean(pendingUnsavedAction)}
        title="Unsaved changes"
        description={`You have unsaved edits in "/workspace/${openFile?.path}". Discard them and continue?`}
        confirmLabel="Discard changes"
        cancelLabel="Keep editing"
        destructive
        onCancel={() => setPendingUnsavedAction(null)}
        onConfirm={() => {
          const run = pendingUnsavedAction;
          setPendingUnsavedAction(null);
          run?.();
        }}
      />
    </div>
  );
}
