import { useState } from 'react';
import { Check, Copy, GitCompareArrows } from 'lucide-react';
import type { WorkspaceGitDiffResult } from '../../shared/types';
import { copyToClipboard } from '../lib/clipboard';

interface WorkspaceGitDiffViewerProps {
  diffResult: WorkspaceGitDiffResult;
}

export function WorkspaceGitDiffViewer({ diffResult }: WorkspaceGitDiffViewerProps) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    const ok = await copyToClipboard(diffResult.diff);
    if (!ok) return;
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  if (!diffResult.diff.trim()) {
    return (
      <div className="flex h-full flex-col items-center justify-center p-6 text-center text-xs text-[var(--cgpt-text-muted)]">
        <GitCompareArrows className="mb-2 h-7 w-7 opacity-40" />
        <p>No {diffResult.staged ? 'staged ' : ''}diff changes for {diffResult.path || 'workspace'}.</p>
      </div>
    );
  }

  const lines = diffResult.diff.split(/\r?\n/);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]/45 px-3.5 py-2 text-xs">
        <div className="flex min-w-0 items-center gap-2">
          <GitCompareArrows className="h-3.5 w-3.5 shrink-0 text-[var(--cgpt-text-secondary)]" />
          <span className="truncate font-mono font-medium text-[var(--cgpt-text)]">
            {diffResult.path || 'All changes'}
          </span>
          <span className="shrink-0 rounded-full border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-2 py-0.5 text-[10px] font-medium text-[var(--cgpt-text-muted)]">
            {diffResult.staged ? 'Staged' : 'Working tree'}
          </span>
          {diffResult.truncated && (
            <span className="shrink-0 rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-400">
              Truncated
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={() => void handleCopy()}
          className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-2.5 py-1 text-[11px] font-medium text-[var(--cgpt-text-secondary)] hover:bg-[var(--cgpt-surface)] hover:text-[var(--cgpt-text)]"
        >
          {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
          <span>{copied ? 'Copied' : 'Copy diff'}</span>
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-auto bg-[var(--cgpt-bg)] py-2 font-mono text-[12px] leading-[1.55]">
        {lines.map((line, i) => {
          let rowClass = 'text-[var(--cgpt-text)]';
          if (line.startsWith('diff --git') || line.startsWith('index ') || line.startsWith('new file') || line.startsWith('deleted file')) {
            rowClass = 'bg-[var(--cgpt-surface)]/70 font-semibold text-[var(--cgpt-text-secondary)]';
          } else if (line.startsWith('@@')) {
            rowClass = 'bg-sky-500/10 text-sky-400';
          } else if (line.startsWith('+++') || line.startsWith('---')) {
            rowClass = 'bg-[var(--cgpt-surface)]/50 text-[var(--cgpt-text-muted)]';
          } else if (line.startsWith('+')) {
            rowClass = 'bg-emerald-500/12 text-emerald-500 dark:text-emerald-300';
          } else if (line.startsWith('-')) {
            rowClass = 'bg-rose-500/12 text-rose-500 dark:text-rose-300';
          }
          return (
            <div key={i} className={`flex whitespace-pre px-3 ${rowClass}`}>
              <span className="mr-3 w-9 shrink-0 select-none text-right text-[var(--cgpt-text-muted)]/60">
                {i + 1}
              </span>
              <span className="min-w-0 flex-1">{line || ' '}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
