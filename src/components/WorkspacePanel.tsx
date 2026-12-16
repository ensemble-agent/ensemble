import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  ArrowLeft,
  Check,
  ChevronRight,
  Code2,
  Download,
  Eye,
  File as FileIcon,
  FileCode2,
  FilePlus2,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  Image as ImageIcon,
  Loader2,
  RefreshCw,
  Save,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import type { ArtifactItem, Conversation, WorkspaceFileEntry } from '../../shared/types';
import {
  createWorkspaceFolder,
  deleteWorkspaceFile,
  fetchWorkspaceFileContent,
  fetchWorkspaceFiles,
  presentWorkspaceArtifact,
  saveWorkspaceFileContent,
  uploadWorkspaceFile,
  workspaceDownloadUrl,
} from '../lib/api';
import { ConfirmDialog } from './ConfirmDialog';
import { MarkdownRenderer } from './MarkdownRenderer';
import { ThemedSelect } from './ThemedSelect';
import { WorkspaceTerminal } from './WorkspaceTerminal';
import { notifySaved } from '../lib/toast';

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

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function entryIcon(entry: WorkspaceFileEntry) {
  if (entry.isDirectory) return Folder;
  const lower = entry.name.toLowerCase();
  if (/\.(png|jpe?g|gif|webp|svg|ico)$/.test(lower)) return ImageIcon;
  if (/\.(md|txt|log|pdf|csv)$/.test(lower)) return FileText;
  if (/\.(html?|jsx?|tsx?|css|json|py|sh|ya?ml|rs|go|c|cpp)$/.test(lower)) return FileCode2;
  return FileIcon;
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
  const [terminalExpanded, setTerminalExpanded] = useState(false);
  const [mobilePane, setMobilePane] = useState<'files' | 'editor' | 'terminal'>('files');

  const uploadInputRef = useRef<HTMLInputElement>(null);
  const editorTextareaRef = useRef<HTMLTextAreaElement>(null);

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
    },
    [activeConversationId]
  );

  // Reset and load root directory when active conversation changes
  useEffect(() => {
    setOpenFile(null);
    setCurrentDir('');
    if (activeConversationId) {
      void loadDirectory('');
    }
  }, [activeConversationId, loadDirectory]);

  // Open linked file requested from chat markdown or artifact viewer
  useEffect(() => {
    if (!requestedFile || !activeConversationId) return;
    const clean = requestedFile.path.replace(/^\/+/, '');
    if (!clean) {
      void loadDirectory('');
      setMobilePane('files');
      return;
    }
    const parts = clean.split('/');
    const parent = parts.length > 1 ? parts.slice(0, -1).join('/') : '';
    void loadDirectory(parent);
    void loadFile(clean, requestedFile.line);
  }, [requestedFile, activeConversationId, loadDirectory, loadFile]);

  const isDirty = Boolean(openFile && openFile.content !== openFile.savedContent);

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
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]/45 px-3 py-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onBackToChat}
            className="inline-flex items-center gap-1.5 rounded-full border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-3 py-1.5 text-xs font-medium text-[var(--cgpt-text)] transition hover:bg-[var(--cgpt-surface-hover)]"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Back to Chat</span>
          </button>

          <div className="flex items-center gap-1.5 text-xs text-[var(--cgpt-text-secondary)]">
            <span className="hidden sm:inline">Workspace:</span>
            <div className="w-52 max-w-[60vw]">
              <ThemedSelect
                variant="pill"
                ariaLabel="Select chat workspace"
                value={activeConversationId}
                onChange={onSelectConversation}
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
        <div className="inline-flex items-center gap-0.5 rounded-full border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] p-0.5 lg:hidden">
          {(['files', 'editor', 'terminal'] as const).map((pane) => {
            const active = mobilePane === pane;
            return (
              <button
                key={pane}
                type="button"
                onClick={() => setMobilePane(pane)}
                className={`relative rounded-full px-3 py-1 text-[11.5px] font-medium capitalize transition ${
                  active ? 'text-[var(--cgpt-bg)]' : 'text-[var(--cgpt-text-secondary)]'
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="workspaceMobilePanePill"
                    transition={{ type: 'spring', stiffness: 450, damping: 34 }}
                    className="absolute inset-0 rounded-full bg-[var(--cgpt-text)]"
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

      {/* Main Split Grid */}
      <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 lg:grid-cols-12">
        {/* LEFT: File Explorer */}
        <div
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
          className={`relative flex min-h-0 flex-col overflow-hidden rounded-2xl border bg-[var(--cgpt-surface)]/30 transition lg:col-span-4 ${
            dragOver ? 'border-emerald-500 bg-emerald-500/5' : 'border-[var(--cgpt-border)]'
          } ${mobilePane === 'files' ? 'flex' : 'hidden lg:flex'}`}
        >
          {/* Explorer Header */}
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--cgpt-border)] px-3 py-2.5">
            <div className="flex min-w-0 items-center gap-1 overflow-x-auto text-xs font-medium">
              <button
                type="button"
                onClick={() => void loadDirectory('')}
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
                    onClick={() => void loadDirectory(bc.path)}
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
                onClick={() => {
                  setCreatingKind((cur) => (cur === 'file' ? null : 'file'));
                  setNewEntryName('');
                }}
                title="New file"
                className="rounded-lg p-1.5 text-[var(--cgpt-text-secondary)] hover:bg-[var(--cgpt-surface)] hover:text-[var(--cgpt-text)]"
              >
                <FilePlus2 className="h-4 w-4" />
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
                <FolderPlus className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => uploadInputRef.current?.click()}
                disabled={uploading}
                title={`Upload files (max ${maxUploadSizeMb} MB)`}
                className="rounded-lg p-1.5 text-[var(--cgpt-text-secondary)] hover:bg-[var(--cgpt-surface)] hover:text-[var(--cgpt-text)] disabled:opacity-40"
              >
                {uploading ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Upload className="h-4 w-4" />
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
                onClick={() => void loadDirectory(currentDir)}
                title="Refresh files"
                className="rounded-lg p-1.5 text-[var(--cgpt-text-secondary)] hover:bg-[var(--cgpt-surface)] hover:text-[var(--cgpt-text)]"
              >
                <RefreshCw className={`h-4 w-4 ${loadingDir ? 'animate-spin' : ''}`} />
              </button>
            </div>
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
                    className="rounded-full bg-[var(--cgpt-text)] px-3 py-1 text-[11px] font-semibold text-[var(--cgpt-bg)]"
                  >
                    Create
                  </button>
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          {/* File Entries List */}
          <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
            {currentDir && (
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

            {entries.length === 0 && !loadingDir ? (
              <div className="flex flex-col items-center justify-center px-4 py-12 text-center text-xs text-[var(--cgpt-text-muted)]">
                <FolderOpen className="mb-2 h-7 w-7 opacity-40" />
                <p>No files in this directory yet.</p>
                <p className="mt-1 text-[11px]">Drag & drop files here or click Upload.</p>
              </div>
            ) : (
              entries.map((entry) => {
                const Icon = entryIcon(entry);
                const selected = openFile?.path === entry.path;
                return (
                  <div
                    key={entry.path}
                    className={`group flex items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-xs transition ${
                      selected
                        ? 'bg-[var(--cgpt-surface)] font-medium text-[var(--cgpt-text)]'
                        : 'text-[var(--cgpt-text)] hover:bg-[var(--cgpt-surface-hover)]/70'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        if (entry.isDirectory) {
                          void loadDirectory(entry.path);
                        } else {
                          void loadFile(entry.path);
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
                      <span className="truncate">{entry.name}</span>
                    </button>

                    <div className="flex shrink-0 items-center gap-1">
                      {!entry.isDirectory && (
                        <span className="text-[10.5px] text-[var(--cgpt-text-muted)] group-hover:hidden">
                          {formatBytes(entry.size)}
                        </span>
                      )}
                      {!entry.isDirectory && (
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
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* RIGHT: File Editor/Viewer + Bash Terminal */}
        <div
          className={`flex min-h-0 flex-col gap-3 lg:col-span-8 ${
            mobilePane === 'files' ? 'hidden lg:flex' : 'flex'
          }`}
        >
          {/* File Viewer / Editor Card */}
          {!terminalExpanded && (
            <div
              className={`flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]/25 ${
                mobilePane === 'editor' ? 'flex' : 'hidden lg:flex'
              }`}
            >
              {loadingFile ? (
                <div className="flex flex-1 items-center justify-center gap-2 text-xs text-[var(--cgpt-text-muted)]">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Loading file...</span>
                </div>
              ) : !openFile ? (
                <div className="flex flex-1 flex-col items-center justify-center px-6 text-center text-xs text-[var(--cgpt-text-muted)]">
                  <FileCode2 className="mb-2 h-8 w-8 opacity-35" />
                  <p className="font-medium text-[var(--cgpt-text-secondary)]">
                    Select a file to view or edit
                  </p>
                  <p className="mt-1 max-w-sm text-[11px]">
                    Edit code, preview HTML/Markdown/SVG, upload assets, or run commands directly in your isolated container below.
                  </p>
                </div>
              ) : (
                <>
                  <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--cgpt-border)] px-3.5 py-2 text-xs">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="truncate font-mono font-medium text-[var(--cgpt-text)]">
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
                        <div className="inline-flex items-center gap-0.5 rounded-full border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] p-0.5">
                          {(['edit', 'preview'] as const).map((mode) => {
                            const active = editorMode === mode;
                            return (
                              <button
                                key={mode}
                                type="button"
                                onClick={() => setEditorMode(mode)}
                                className={`relative inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium transition ${
                                  active
                                    ? 'text-[var(--cgpt-bg)]'
                                    : 'text-[var(--cgpt-text-secondary)]'
                                }`}
                              >
                                {active && (
                                  <motion.span
                                    layoutId="workspaceEditorModePill"
                                    transition={{ type: 'spring', stiffness: 450, damping: 34 }}
                                    className="absolute inset-0 rounded-full bg-[var(--cgpt-text)]"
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
                          className="inline-flex items-center gap-1 rounded-full border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-2.5 py-1 text-[11px] font-medium text-[var(--cgpt-text-secondary)] hover:bg-[var(--cgpt-surface)] hover:text-[var(--cgpt-text)]"
                        >
                          <Sparkles className="h-3 w-3" />
                          <span>Artifact</span>
                        </button>
                      )}

                      {!openFile.isBinary && !openFile.tooLarge && (
                        <button
                          type="button"
                          disabled={savingFile || !isDirty}
                          onClick={() => void handleSaveFile()}
                          className="inline-flex items-center gap-1 rounded-full bg-[var(--cgpt-text)] px-3 py-1 text-[11px] font-semibold text-[var(--cgpt-bg)] transition hover:opacity-85 disabled:cursor-not-allowed disabled:opacity-40"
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
                        className="inline-flex items-center gap-1 rounded-full border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-2.5 py-1 text-[11px] font-medium text-[var(--cgpt-text-secondary)] hover:bg-[var(--cgpt-surface)] hover:text-[var(--cgpt-text)]"
                      >
                        <Download className="h-3 w-3" />
                        <span>Download</span>
                      </a>
                    </div>
                  </div>

                  <div className="min-h-0 flex-1 overflow-auto bg-[var(--cgpt-bg)]">
                    {openFile.mimeType.startsWith('image/') && !openFile.mimeType.includes('svg') ? (
                      <div className="flex h-full items-center justify-center p-6">
                        <img
                          src={workspaceDownloadUrl(activeConversationId, openFile.path, true)}
                          alt={openFile.name}
                          className="max-h-full max-w-full rounded-xl border border-[var(--cgpt-border)] object-contain shadow-sm"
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
                          className="inline-flex items-center gap-1.5 rounded-full bg-[var(--cgpt-text)] px-4 py-1.5 text-xs font-semibold text-[var(--cgpt-bg)]"
                        >
                          <Download className="h-3.5 w-3.5" />
                          Download {openFile.name}
                        </a>
                      </div>
                    ) : editorMode === 'preview' ? (
                      openFile.path.toLowerCase().endsWith('.svg') ? (
                        <div className="flex h-full items-center justify-center p-6">
                          <img
                            src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(openFile.content)}`}
                            alt={openFile.name}
                            className="max-h-full max-w-full"
                          />
                        </div>
                      ) : /\.(html?|htm)$/i.test(openFile.path) ? (
                        <iframe
                          title={openFile.name}
                          sandbox="allow-scripts allow-modals"
                          srcDoc={openFile.content}
                          className="h-full w-full border-0 bg-white"
                        />
                      ) : (
                        <div className="mx-auto max-w-3xl p-5">
                          <MarkdownRenderer content={openFile.content} />
                        </div>
                      )
                    ) : (
                      <textarea
                        ref={editorTextareaRef}
                        value={openFile.content}
                        spellCheck={false}
                        onChange={(e) =>
                          setOpenFile((prev) =>
                            prev ? { ...prev, content: e.target.value } : null
                          )
                        }
                        onKeyDown={(e) => {
                          if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
                            e.preventDefault();
                            void handleSaveFile();
                          }
                        }}
                        data-no-swipe="true"
                        className="h-full w-full resize-none bg-transparent p-4 font-mono text-[13px] leading-relaxed text-[var(--cgpt-text)] outline-none"
                      />
                    )}
                  </div>
                </>
              )}
            </div>
          )}

          {/* Bash Terminal */}
          <div
            className={`${
              terminalExpanded
                ? 'min-h-0 flex-1'
                : 'h-[260px] shrink-0 sm:h-[290px]'
            } ${mobilePane === 'terminal' ? 'flex-1 min-h-0 flex' : 'hidden lg:block'}`}
          >
            {activeConversationId && (
              <WorkspaceTerminal
                conversationId={activeConversationId}
                expanded={terminalExpanded}
                onToggleExpand={() => setTerminalExpanded((v) => !v)}
                onCommandComplete={() => void loadDirectory(currentDir)}
              />
            )}
          </div>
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
    </div>
  );
}
