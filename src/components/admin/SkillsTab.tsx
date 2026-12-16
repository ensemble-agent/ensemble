import { useEffect, useState } from 'react';
import { Globe, Lock, Pencil, Plus, Sparkles, Trash2 } from 'lucide-react';
import type { CustomSkill } from '../../../shared/types';
import { adminDeleteSkill, adminSaveSkill } from '../../lib/api';
import { notifySaved } from '../../lib/toast';
import { SkillEditorForm } from '../SkillEditorForm';
import { ADMIN_BADGE, ADMIN_BTN, ADMIN_CARD, SpringCollapse } from './adminUi';

interface SkillsTabProps {
  skills: CustomSkill[];
  onReload: () => Promise<void>;
  onConfirm: (opts: {
    title: string;
    description: string;
    label: string;
    run: () => Promise<void>;
  }) => void;
  onDirtyChange?: (dirty: boolean) => void;
}

export function SkillsTab({ skills, onReload, onConfirm, onDirtyChange }: SkillsTabProps) {
  const [editingId, setEditingId] = useState<string | 'new' | null>(null);

  useEffect(() => {
    onDirtyChange?.(Boolean(editingId));
    return () => onDirtyChange?.(false);
  }, [editingId, onDirtyChange]);

  const editingSkill =
    editingId && editingId !== 'new' ? skills.find((s) => s.id === editingId) ?? null : null;

  return (
    <div className="space-y-4">
      <div className={`${ADMIN_CARD} flex flex-wrap items-center justify-between gap-3`}>
        <div>
          <h3 className="text-xs font-semibold text-[var(--cgpt-text)]">
            Agent Skills ({skills.length})
          </h3>
          <p className="mt-0.5 text-[11px] text-[var(--cgpt-text-muted)]">
            Create reusable SKILL.md instruction packages. Server-wide skills are synced to user workspaces and agent context.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setEditingId(editingId === 'new' ? null : 'new')}
          className={ADMIN_BTN.primary}
        >
          <Plus className="h-3.5 w-3.5" />
          New Skill
        </button>
      </div>

      <SpringCollapse open={Boolean(editingId)} itemKey={editingId ?? undefined}>
        <SkillEditorForm
          key={editingId ?? 'closed'}
          initialSkill={editingSkill}
          isAdmin
          onSave={(payload) => adminSaveSkill(payload)}
          onCancel={() => setEditingId(null)}
          onChanged={onReload}
        />
      </SpringCollapse>

      {skills.length === 0 ? (
        <div className={`${ADMIN_CARD} py-10 text-center text-xs text-[var(--cgpt-text-muted)]`}>
          <Sparkles className="mx-auto mb-2 h-6 w-6 opacity-50" />
          No skills configured yet. Click New Skill to create a server-wide or personal skill.
        </div>
      ) : (
        <div className="space-y-2.5">
          {skills.map((sk) => (
            <div
              key={sk.id}
              className={`${ADMIN_CARD} flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between`}
            >
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-xs font-semibold text-[var(--cgpt-text)]">{sk.name}</span>
                  <span className={`${ADMIN_BADGE.neutral} font-mono`}>{sk.slug}</span>
                  {sk.isGlobal ? (
                    <span className={ADMIN_BADGE.info}>
                      <Globe className="h-3 w-3" />
                      {sk.accessScope === 'admin_only'
                        ? 'Admin Only'
                        : sk.accessScope === 'hidden'
                          ? 'Hidden'
                          : 'Server-Wide'}
                    </span>
                  ) : (
                    <span className={ADMIN_BADGE.neutral}>
                      <Lock className="h-3 w-3" />
                      Personal
                    </span>
                  )}
                  {!sk.enabled && <span className={ADMIN_BADGE.warning}>Disabled</span>}
                </div>
                {sk.description && (
                  <p className="text-[11px] text-[var(--cgpt-text-muted)]">{sk.description}</p>
                )}
                <p className="line-clamp-2 font-mono text-[11px] text-[var(--cgpt-text-secondary)]">
                  {sk.instructions}
                </p>
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setEditingId(editingId === sk.id ? null : sk.id)}
                  className={ADMIN_BTN.secondary}
                >
                  <Pencil className="h-3.5 w-3.5" />
                  Edit
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onConfirm({
                      title: `Delete skill "${sk.name}"?`,
                      description: 'This permanently deletes the skill.',
                      label: 'Delete',
                      run: async () => {
                        await adminDeleteSkill(sk.id);
                        if (editingId === sk.id) setEditingId(null);
                        await onReload();
                        notifySaved('Skill deleted');
                      },
                    })
                  }
                  className={ADMIN_BTN.iconDanger}
                  title="Delete skill"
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
