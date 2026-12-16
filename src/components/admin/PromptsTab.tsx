import { useEffect, useState } from 'react';
import { BookOpen, Globe, Lock, Pencil, Plus, Trash2 } from 'lucide-react';
import type { CustomPrompt } from '../../../shared/types';
import { adminDeletePrompt, adminSavePrompt } from '../../lib/api';
import { notifySaved } from '../../lib/toast';
import { PromptEditorForm } from '../PromptEditorForm';
import { ADMIN_BADGE, ADMIN_BTN, ADMIN_CARD, SpringCollapse } from './adminUi';

interface PromptsTabProps {
  prompts: CustomPrompt[];
  onReload: () => Promise<void>;
  onConfirm: (opts: {
    title: string;
    description: string;
    label: string;
    run: () => Promise<void>;
  }) => void;
  onDirtyChange?: (dirty: boolean) => void;
}

export function PromptsTab({ prompts, onReload, onConfirm, onDirtyChange }: PromptsTabProps) {
  const [editingId, setEditingId] = useState<string | 'new' | null>(null);

  useEffect(() => {
    onDirtyChange?.(Boolean(editingId));
    return () => onDirtyChange?.(false);
  }, [editingId, onDirtyChange]);

  const editingPrompt =
    editingId && editingId !== 'new' ? prompts.find((p) => p.id === editingId) ?? null : null;

  return (
    <div className="space-y-4">
      <div className={`${ADMIN_CARD} flex flex-wrap items-center justify-between gap-3`}>
        <div>
          <h3 className="text-xs font-semibold text-[var(--cgpt-text)]">
            Custom Prompts ({prompts.length})
          </h3>
          <p className="mt-0.5 text-[11px] text-[var(--cgpt-text-muted)]">
            Create reusable slash prompts. Mark prompts Server-Wide to share them with users, or keep them private to your account.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setEditingId(editingId === 'new' ? null : 'new')}
          className={ADMIN_BTN.primary}
        >
          <Plus className="h-3.5 w-3.5" />
          New Prompt
        </button>
      </div>

      <SpringCollapse open={Boolean(editingId)} itemKey={editingId ?? undefined}>
        <PromptEditorForm
          key={editingId ?? 'closed'}
          initialPrompt={editingPrompt}
          isAdmin
          onSave={(payload) => adminSavePrompt(payload)}
          onCancel={() => setEditingId(null)}
          onChanged={onReload}
        />
      </SpringCollapse>

      {prompts.length === 0 ? (
        <div className={`${ADMIN_CARD} py-10 text-center text-xs text-[var(--cgpt-text-muted)]`}>
          <BookOpen className="mx-auto mb-2 h-6 w-6 opacity-50" />
          No custom prompts yet. Click New Prompt to create a server-wide or personal template.
        </div>
      ) : (
        <div className="space-y-2.5">
          {prompts.map((p) => (
            <div
              key={p.id}
              className={`${ADMIN_CARD} flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between`}
            >
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-xs font-semibold text-[var(--cgpt-text)]">{p.name}</span>
                  <span className={`${ADMIN_BADGE.neutral} font-mono`}>/{p.slug}</span>
                  {p.isGlobal ? (
                    <span className={ADMIN_BADGE.info}>
                      <Globe className="h-3 w-3" />
                      {p.accessScope === 'admin_only'
                        ? 'Admin Only'
                        : p.accessScope === 'hidden'
                          ? 'Hidden'
                          : 'Server-Wide'}
                    </span>
                  ) : (
                    <span className={ADMIN_BADGE.neutral}>
                      <Lock className="h-3 w-3" />
                      Personal
                    </span>
                  )}
                  {!p.enabled && <span className={ADMIN_BADGE.warning}>Disabled</span>}
                </div>
                {p.description && (
                  <p className="text-[11px] text-[var(--cgpt-text-muted)]">{p.description}</p>
                )}
                <p className="line-clamp-2 font-mono text-[11px] text-[var(--cgpt-text-secondary)]">
                  {p.content}
                </p>
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setEditingId(editingId === p.id ? null : p.id)}
                  className={ADMIN_BTN.secondary}
                >
                  <Pencil className="h-3.5 w-3.5" />
                  Edit
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onConfirm({
                      title: `Delete prompt "${p.name}"?`,
                      description: 'This permanently deletes the prompt template.',
                      label: 'Delete',
                      run: async () => {
                        await adminDeletePrompt(p.id);
                        if (editingId === p.id) setEditingId(null);
                        await onReload();
                        notifySaved('Prompt deleted');
                      },
                    })
                  }
                  className={ADMIN_BTN.iconDanger}
                  title="Delete prompt"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
