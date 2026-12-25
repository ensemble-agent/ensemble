import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ChevronRight,
  Download,
  FilePlus2,
  FileText,
  Folder,
  FolderPlus,
  Image as ImageIcon,
  Loader2,
  MessageSquare,
  Plus,
  RefreshCw,
  Save,
  Trash2,
  Upload,
} from 'lucide-react';
import type {
  Conversation,
  Project,
  UserModelOption,
  WorkspaceFileEntry,
} from '../../shared/types';
import {
  createProjectFolder,
  deleteProjectFile,
  fetchProjectFileContent,
  fetchProjectFiles,
  projectFileDownloadUrl,
  saveProject,
  saveProjectFileContent,
  uploadProjectFile,
} from '../lib/api';
import { notifySaved } from '../lib/toast';
import { useImageLightbox } from './ImageLightbox';
import { ConfirmDialog } from './ConfirmDialog';
import { ModelIcon } from './ModelIcon';
import {
  ADMIN_BADGE,
  ADMIN_BTN,
  ADMIN_CARD,
  ADMIN_INPUT,
  ADMIN_TEXTAREA,
} from './admin/adminUi';

interface ProjectViewProps {
  project: Project;
  conversations: Conversation[];
  models: UserModelOption[];
  maxUploadSizeMb: number;
  onBackToChat: () => void;
  onSelectConversation: (conversationId: string) => void;
  onNewChatInProject: (projectId: string) => void;
  onProjectUpdated: (project: Project) => void;
  onDeleteProject: (project: Project, deleteChats: boolean) => Promise<void>;
}

function isImagePath(filePath: string): boolean {
  return /\.(png|jpe?g|gif|webp|ico|bmp|svg)$/i.test(filePath);
}

export function ProjectView({
  project,
  conversations,
  models,
  maxUploadSizeMb,
  onBackToChat,
  onSelectConversation,
  onNewChatInProject,
  onProjectUpdated,
  onDeleteProject,
}: ProjectViewProps) {
  const { openImage } = useImageLightbox();
  const [name, setName] = useState(project.name);
  const [description, setDescription] = useState(project.description);
  const [instructions, setInstructions] = useState(project.instructions);
  const [savingMeta, setSavingMeta] = useState(false);

  const [currentDir, setCurrentDir] = useState('');
  const [entries, setEntries] = useState<WorkspaceFileEntry[]>([]);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [selectedFile, setSelectedFile] = useState<{
    path: string;
    name: string;
    mimeType: string;
    isBinary: boolean;
    tooLarge: boolean;
    content: string;
  } | null>(null);
  const [editorDraft, setEditorDraft] = useState('');
  const [savingFile, setSavingFile] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);

  const [creatingKind, setCreatingKind] = useState<'file' | 'folder' | null>(null);
  const [creatingName, setCreatingName] = useState('');
  const [confirmDeleteFile, setConfirmDeleteFile] = useState<WorkspaceFileEntry | null>(null);
  const [confirmDeleteProj, setConfirmDeleteProj] = useState(false);
  const uploadInputRef = useRef<HTMLInputElement>(null);

  const modelMap = new Map(models.map((m) => [m.id, m]));
  const projectChats = conversations.filter((c) => c.projectId === project.id);

  useEffect(() => {
    setName(project.name);
    setDescription(project.description);
    setInstructions(project.instructions);
    setCurrentDir('');
    setSelectedFile(null);
    setFileError(null);
  }, [project.id, project.name, project.description, project.instructions]);

  const loadFiles = useCallback(
    async (dir = currentDir) => {
      setLoadingFiles(true);
      setFileError(null);
      try {
        const res = await fetchProjectFiles(project.id, dir);
        setCurrentDir(res.path);
        setEntries(res.entries);
      } catch (err) {
        setFileError(err instanceof Error ? err.message : 'Failed to load project files');
      } finally {
        setLoadingFiles(false);
      }
    },
    [project.id, currentDir]
  );

  useEffect(() => {
    void loadFiles('');
  }, [project.id]);

  const metaDirty =
    name !== project.name ||
    description !== project.description ||
    instructions !== project.instructions;

  const handleSaveMeta = async () => {
    if (!name.trim()) return;
    setSavingMeta(true);
    try {
      const updated = await saveProject({
        id: project.id,
        name: name.trim(),
        description: description.trim(),
        instructions,
      });
      onProjectUpdated(updated);
      notifySaved('Project updated');
    } finally {
      setSavingMeta(false);
    }
  };

  const handleOpenEntry = async (entry: WorkspaceFileEntry) => {
    if (entry.isDirectory) {
      await loadFiles(entry.path);
      return;
    }
    setFileError(null);
    try {
      const data = await fetchProjectFileContent(project.id, entry.path);
      setSelectedFile(data);
      setEditorDraft(data.content);
    } catch (err) {
      setFileError(err instanceof Error ? err.message : 'Failed to read file');
    }
  };

  const handleSaveSelectedFile = async () => {
    if (!selectedFile) return;
    setSavingFile(true);
    setFileError(null);
    try {
      await saveProjectFileContent(project.id, selectedFile.path, editorDraft);
      setSelectedFile((prev) => (prev ? { ...prev, content: editorDraft } : null));
      await loadFiles(currentDir);
      notifySaved(`Saved ${selectedFile.name}`);
    } catch (err) {
      setFileError(err instanceof Error ? err.message : 'Failed to save file');
    } finally {
      setSavingFile(false);
    }
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = creatingName.trim();
    if (!clean) return;
    const targetPath = currentDir ? `${currentDir}/${clean}` : clean;
    setFileError(null);
    try {
      if (creatingKind === 'folder') {
        await createProjectFolder(project.id, targetPath);
        await loadFiles(currentDir);
      } else if (creatingKind === 'file') {
        const starter = clean.endsWith('.md') ? `# ${clean.replace(/\.md$/i, '')}\n\n` : '';
        await saveProjectFileContent(project.id, targetPath, starter);
        await loadFiles(currentDir);
        const data = await fetchProjectFileContent(project.id, targetPath);
        setSelectedFile(data);
        setEditorDraft(data.content);
      }
      setCreatingKind(null);
      setCreatingName('');
    } catch (err) {
      setFileError(err instanceof Error ? err.message : 'Failed to create item');
    }
  };

  const handleUploadFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setFileError(null);
    for (const file of Array.from(files)) {
      if (file.size > maxUploadSizeMb * 1024 * 1024) {
        setFileError(`"${file.name}" exceeds max upload limit (${maxUploadSizeMb} MB).`);
        continue;
      }
      try {
        await uploadProjectFile(project.id, currentDir, file);
      } catch (err) {
        setFileError(err instanceof Error ? err.message : `Failed to upload ${file.name}`);
      }
    }
    await loadFiles(currentDir);
    notifySaved('Uploaded to project');
  };

  const breadcrumbs = currentDir ? currentDir.split('/').filter(Boolean) : [];
  const fileDirty = Boolean(selectedFile && !selectedFile.isBinary && editorDraft !== selectedFile.content);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 py-5 sm:px-6">
      <div className="mx-auto w-full max-w-5xl space-y-5">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <button
              type="button"
              onClick={onBackToChat}
              className={ADMIN_BTN.secondary}
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Back
            </button>
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]">
              <Folder className="h-4 w-4 text-[var(--cgpt-text-secondary)]" />
            </div>
            <div className="min-w-0">
              <h2 className="truncate text-base font-semibold text-[var(--cgpt-text)]">
                {project.name}
              </h2>
              <p className="text-[11px] text-[var(--cgpt-text-muted)]">
                Mounted read-write at <code className="font-mono">/workspace/project</code> across all project chats
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => onNewChatInProject(project.id)}
              className={ADMIN_BTN.primary}
            >
              <Plus className="h-3.5 w-3.5" />
              New Chat in Project
            </button>
            <button
              type="button"
              onClick={() => setConfirmDeleteProj(true)}
              className={ADMIN_BTN.danger}
            >
              <Trash2 className="h-3.5 w-3.5" />
              Delete Project
            </button>
          </div>
        </div>

        {/* Project Details & Context Instructions */}
        <div className={`${ADMIN_CARD} space-y-3`}>
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold text-[var(--cgpt-text)]">
              Project Context &amp; Instructions
            </h3>
            <button
              type="button"
              disabled={!metaDirty || savingMeta || !name.trim()}
              onClick={handleSaveMeta}
              className={ADMIN_BTN.primary}
            >
              {savingMeta ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
              Save Context
            </button>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="text-[11px] text-[var(--cgpt-text-secondary)]">
              Project Name
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                className={`${ADMIN_INPUT} mt-1`}
              />
            </label>
            <label className="text-[11px] text-[var(--cgpt-text-secondary)]">
              Description (optional)
              <input
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Goals, repository, or client scope"
                className={`${ADMIN_INPUT} mt-1`}
              />
            </label>
          </div>

          <label className="block text-[11px] text-[var(--cgpt-text-secondary)]">
            Shared Project Context (automatically provided to agents in all chats inside this folder)
            <textarea
              rows={4}
              value={instructions}
              onChange={(e) => setInstructions(e.target.value)}
              placeholder="Add architecture notes, design constraints, references, or instructions for agents working in this project..."
              className={`${ADMIN_TEXTAREA} mt-1`}
            />
          </label>
        </div>

        {/* Project Files, Images & Plans */}
        <div className={`${ADMIN_CARD} space-y-3`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-xs font-semibold text-[var(--cgpt-text)]">
                Project Files, Images &amp; Plans
              </h3>
              <p className="mt-0.5 text-[11px] text-[var(--cgpt-text-muted)]">
                Upload references, images, or create markdown plans. Agents can read and edit files here directly.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <input
                ref={uploadInputRef}
                type="file"
                multiple
                className="hidden"
                onChange={(e) => {
                  void handleUploadFiles(e.target.files);
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                onClick={() => uploadInputRef.current?.click()}
                className={ADMIN_BTN.secondary}
              >
                <Upload className="h-3.5 w-3.5" />
                Upload
              </button>
              <button
                type="button"
                onClick={() => {
                  setCreatingKind('file');
                  setCreatingName('plan.md');
                }}
                className={ADMIN_BTN.secondary}
              >
                <FilePlus2 className="h-3.5 w-3.5" />
                New File / Plan
              </button>
              <button
                type="button"
                onClick={() => {
                  setCreatingKind('folder');
                  setCreatingName('');
                }}
                className={ADMIN_BTN.secondary}
              >
                <FolderPlus className="h-3.5 w-3.5" />
                New Folder
              </button>
              <button
                type="button"
                onClick={() => void loadFiles(currentDir)}
                className={ADMIN_BTN.icon}
                title="Refresh files"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loadingFiles ? 'animate-spin' : ''}`} />
              </button>
            </div>
          </div>

          {fileError && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-400">
              {fileError}
            </div>
          )}

          {creatingKind && (
            <form
              onSubmit={handleCreateSubmit}
              className="flex flex-wrap items-center gap-2 rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] p-2.5"
            >
              <input
                autoFocus
                value={creatingName}
                onChange={(e) => setCreatingName(e.target.value)}
                placeholder={creatingKind === 'folder' ? 'Folder name (e.g. designs)' : 'File name (e.g. plan.md)'}
                className={`${ADMIN_INPUT} flex-1 font-mono`}
              />
              <button type="submit" className={ADMIN_BTN.primary}>
                Create
              </button>
              <button
                type="button"
                onClick={() => setCreatingKind(null)}
                className={ADMIN_BTN.secondary}
              >
                Cancel
              </button>
            </form>
          )}

          {/* Breadcrumb */}
          <div className="flex flex-wrap items-center gap-1 text-[11px] text-[var(--cgpt-text-muted)]">
            <button
              type="button"
              onClick={() => void loadFiles('')}
              className="rounded px-1.5 py-0.5 font-mono hover:bg-[var(--cgpt-surface-hover)] hover:text-[var(--cgpt-text)]"
            >
              /workspace/project
            </button>
            {breadcrumbs.map((seg, idx) => {
              const target = breadcrumbs.slice(0, idx + 1).join('/');
              return (
                <span key={target} className="inline-flex items-center gap-1">
                  <ChevronRight className="h-3 w-3" />
                  <button
                    type="button"
                    onClick={() => void loadFiles(target)}
                    className="rounded px-1.5 py-0.5 font-mono hover:bg-[var(--cgpt-surface-hover)] hover:text-[var(--cgpt-text)]"
                  >
                    {seg}
                  </button>
                </span>
              );
            })}
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            {/* File list */}
            <div className="space-y-1 rounded-xl border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] p-2 lg:col-span-5">
              {entries.length === 0 ? (
                <div className="py-8 text-center text-xs text-[var(--cgpt-text-muted)]">
                  Empty folder. Upload files, images, or create a plan.md.
                </div>
              ) : (
                entries.map((entry) => {
                  const isSelected = selectedFile?.path === entry.path;
                  const isImg = !entry.isDirectory && isImagePath(entry.path);
                  return (
                    <div
                      key={entry.path}
                      className={`group flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-xs transition ${
                        isSelected
                          ? 'bg-[var(--cgpt-surface)] font-medium text-[var(--cgpt-text)]'
                          : 'text-[var(--cgpt-text-secondary)] hover:bg-[var(--cgpt-surface-hover)] hover:text-[var(--cgpt-text)]'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => void handleOpenEntry(entry)}
                        className="flex min-w-0 flex-1 items-center gap-2 text-left"
                      >
                        {entry.isDirectory ? (
                          <Folder className="h-3.5 w-3.5 shrink-0 text-[var(--cgpt-text-secondary)]" />
                        ) : isImg ? (
                          <ImageIcon className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                        ) : (
                          <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--cgpt-text-muted)]" />
                        )}
                        <span className="truncate">{entry.name}</span>
                      </button>
                      <div className="flex shrink-0 items-center gap-1 opacity-75 group-hover:opacity-100">
                        {!entry.isDirectory && (
                          <a
                            href={projectFileDownloadUrl(project.id, entry.path, false)}
                            className="rounded p-1 hover:bg-[var(--cgpt-surface)]"
                            title="Download"
                          >
                            <Download className="h-3 w-3" />
                          </a>
                        )}
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteFile(entry)}
                          className="rounded p-1 hover:bg-rose-500/15 hover:text-rose-400"
                          title="Delete"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* File viewer / editor */}
            <div className="rounded-xl border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] p-3 lg:col-span-7">
              {!selectedFile ? (
                <div className="flex h-full min-h-[180px] items-center justify-center text-xs text-[var(--cgpt-text-muted)]">
                  Select a file or image to preview or edit.
                </div>
              ) : isImagePath(selectedFile.path) && !selectedFile.path.toLowerCase().endsWith('.svg') ? (
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-xs font-medium text-[var(--cgpt-text)]">
                    <span className="truncate font-mono">{selectedFile.path}</span>
                    <a
                      href={projectFileDownloadUrl(project.id, selectedFile.path, false)}
                      className={ADMIN_BTN.secondary}
                    >
                      <Download className="h-3.5 w-3.5" />
                      Download
                    </a>
                  </div>
                  <div className="flex max-h-80 items-center justify-center overflow-hidden rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]/40 p-2">
                    <button
                      type="button"
                      onClick={() =>
                        openImage({
                          src: projectFileDownloadUrl(project.id, selectedFile.path, true),
                          alt: selectedFile.name,
                          filename: selectedFile.name,
                          downloadUrl: projectFileDownloadUrl(project.id, selectedFile.path, false),
                        })
                      }
                      title="Click to zoom image"
                      className="flex max-h-72 max-w-full cursor-zoom-in items-center justify-center rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cgpt-text-muted)]"
                    >
                      <img
                        src={projectFileDownloadUrl(project.id, selectedFile.path, true)}
                        alt={selectedFile.name}
                        className="max-h-72 max-w-full rounded object-contain"
                      />
                    </button>
                  </div>
                </div>
              ) : selectedFile.isBinary || selectedFile.tooLarge ? (
                <div className="flex min-h-[180px] flex-col items-center justify-center gap-2 text-xs text-[var(--cgpt-text-muted)]">
                  <span>
                    {selectedFile.tooLarge
                      ? 'File is too large for inline editing.'
                      : 'Binary file cannot be edited inline.'}
                  </span>
                  <a
                    href={projectFileDownloadUrl(project.id, selectedFile.path, false)}
                    className={ADMIN_BTN.secondary}
                  >
                    <Download className="h-3.5 w-3.5" />
                    Download {selectedFile.name}
                  </a>
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-mono text-xs font-medium text-[var(--cgpt-text)]">
                      {selectedFile.path}
                    </span>
                    <button
                      type="button"
                      disabled={!fileDirty || savingFile}
                      onClick={handleSaveSelectedFile}
                      className={ADMIN_BTN.primary}
                    >
                      {savingFile ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Save className="h-3.5 w-3.5" />
                      )}
                      Save File
                    </button>
                  </div>
                  <textarea
                    rows={12}
                    value={editorDraft}
                    onChange={(e) => setEditorDraft(e.target.value)}
                    className={`${ADMIN_TEXTAREA} font-mono text-xs`}
                  />
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Chats inside this project */}
        <div className={`${ADMIN_CARD} space-y-3`}>
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold text-[var(--cgpt-text)]">
              Chats in {project.name} ({projectChats.length})
            </h3>
            <button
              type="button"
              onClick={() => onNewChatInProject(project.id)}
              className={ADMIN_BTN.secondary}
            >
              <Plus className="h-3.5 w-3.5" />
              New Chat
            </button>
          </div>
          {projectChats.length === 0 ? (
            <p className="py-4 text-center text-xs text-[var(--cgpt-text-muted)]">
              No chats in this project yet. Start one so an agent can work with these files.
            </p>
          ) : (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {projectChats.map((c) => {
                const mIcon = modelMap.get(c.modelEntryId)?.iconKey ?? 'ensemble';
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => onSelectConversation(c.id)}
                    className="flex items-center justify-between gap-2 rounded-xl border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-3 py-2.5 text-left text-xs transition hover:bg-[var(--cgpt-surface-hover)]"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <ModelIcon iconKey={mIcon} className="h-4 w-4 shrink-0" />
                      <span className="truncate font-medium text-[var(--cgpt-text)]">{c.title}</span>
                    </div>
                    <span className={ADMIN_BADGE.neutral}>
                      <MessageSquare className="h-3 w-3" />
                      {c.messageCount ?? 0}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={Boolean(confirmDeleteFile)}
        title={`Delete "${confirmDeleteFile?.name}"?`}
        description="This permanently removes this file or folder from the project."
        confirmLabel="Delete"
        destructive
        onCancel={() => setConfirmDeleteFile(null)}
        onConfirm={async () => {
          const target = confirmDeleteFile;
          setConfirmDeleteFile(null);
          if (!target) return;
          await deleteProjectFile(project.id, target.path);
          if (selectedFile?.path === target.path) setSelectedFile(null);
          await loadFiles(currentDir);
          notifySaved('Deleted project item');
        }}
      />

      <ConfirmDialog
        open={confirmDeleteProj}
        title={`Delete project "${project.name}"?`}
        description="Removes the project folder and its files. You can choose to keep its chats as regular unassigned chats or delete them too."
        confirmLabel="Delete Project (Keep Chats)"
        secondaryLabel="Delete Project & Chats"
        secondaryDestructive
        destructive
        onCancel={() => setConfirmDeleteProj(false)}
        onConfirm={async () => {
          setConfirmDeleteProj(false);
          await onDeleteProject(project, false);
        }}
        onSecondary={async () => {
          setConfirmDeleteProj(false);
          await onDeleteProject(project, true);
        }}
      />
    </div>
  );
}
