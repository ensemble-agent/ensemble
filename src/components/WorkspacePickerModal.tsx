import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { ArrowUp, Check, Folder, FolderOpen, X } from 'lucide-react';
import { listDirectories } from '../lib/api';

interface WorkspacePickerModalProps {
  open: boolean;
  currentPath: string;
  onSelect: (path: string) => void;
  onClose: () => void;
}

export function WorkspacePickerModal({
  open,
  currentPath,
  onSelect,
  onClose,
}: WorkspacePickerModalProps) {
  const [browsingPath, setBrowsingPath] = useState(currentPath);
  const [parentPath, setParentPath] = useState(currentPath);
  const [entries, setEntries] = useState<Array<{ name: string; path: string }>>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setBrowsingPath(currentPath);
    loadDir(currentPath);
  }, [open, currentPath]);

  const loadDir = async (target: string) => {
    setError(null);
    try {
      const data = await listDirectories(target);
      setBrowsingPath(data.current);
      setParentPath(data.parent);
      setEntries(data.entries);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to open directory');
    }
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-3 backdrop-blur-sm sm:p-4"
          onClick={onClose}
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.95, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 8 }}
            transition={{ type: 'spring', stiffness: 420, damping: 32 }}
            onClick={(e) => e.stopPropagation()}
            className="flex max-h-[85dvh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] text-[var(--cgpt-text)] shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-[var(--cgpt-border)] px-5 py-4">
              <div className="flex items-center gap-2.5">
                <FolderOpen className="h-5 w-5 text-[var(--cgpt-text-secondary)]" />
                <div>
                  <h3 className="text-sm font-semibold">ACP Session Workspace (cwd)</h3>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">
                    Scoping file reads, writes, and terminal tools for this conversation
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="rounded-xl p-1.5 text-zinc-400 transition hover:bg-black/5 hover:text-zinc-700 dark:hover:bg-white/10 dark:hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="p-4">
              <div className="mb-3 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => loadDir(parentPath)}
                  className="inline-flex items-center gap-1 rounded-xl border border-black/10 px-2.5 py-2 text-xs font-medium transition hover:bg-black/5 dark:border-white/10 dark:hover:bg-white/10"
                >
                  <ArrowUp className="h-3.5 w-3.5" />
                  Up
                </button>
                <input
                  value={browsingPath}
                  onChange={(e) => setBrowsingPath(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') loadDir(browsingPath);
                  }}
                  className="flex-1 rounded-xl border border-black/10 bg-black/[0.03] px-3 py-2 font-mono text-xs outline-none focus:border-orange-500 dark:border-white/10 dark:bg-white/[0.04]"
                />
                <button
                  type="button"
                  onClick={() => loadDir(browsingPath)}
                  className="rounded-xl bg-black/5 px-3 py-2 text-xs font-medium transition hover:bg-black/10 dark:bg-white/10 dark:hover:bg-white/15"
                >
                  Go
                </button>
              </div>

              {error && (
                <p className="mb-2 rounded-xl bg-rose-500/10 px-3 py-2 text-xs text-rose-500">{error}</p>
              )}

              <div className="max-h-64 space-y-1 overflow-y-auto rounded-2xl border border-black/8 p-1.5 dark:border-white/8">
                {entries.length === 0 ? (
                  <div className="py-8 text-center text-xs text-zinc-500">No subdirectories</div>
                ) : (
                  entries.map((entry) => (
                    <button
                      key={entry.path}
                      type="button"
                      onClick={() => loadDir(entry.path)}
                      className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-xs font-medium text-zinc-700 transition hover:bg-black/[0.04] dark:text-zinc-200 dark:hover:bg-white/[0.06]"
                    >
                      <Folder className="h-4 w-4 shrink-0 text-[var(--cgpt-text-secondary)]" />
                      <span className="truncate">{entry.name}</span>
                    </button>
                  ))
                )}
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-black/8 px-5 py-3.5 dark:border-white/8">
              <button
                type="button"
                onClick={onClose}
                className="rounded-xl px-3.5 py-2 text-xs font-medium text-zinc-600 transition hover:bg-black/5 dark:text-zinc-300 dark:hover:bg-white/10"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  onSelect(browsingPath);
                  onClose();
                }}
                className="inline-flex items-center gap-1.5 rounded-full bg-[var(--cgpt-text)] px-4 py-2 text-xs font-semibold text-[var(--cgpt-bg)] transition hover:opacity-85"
              >
                <Check className="h-3.5 w-3.5" />
                Use This Folder
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
