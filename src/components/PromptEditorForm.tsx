import { useState } from 'react';
import { Loader2, Save, X } from 'lucide-react';
import type { CustomPrompt, ModelAccessScope } from '../../shared/types';
import { notifySaved } from '../lib/toast';
import { ThemedSelect } from './ThemedSelect';
import {
  ADMIN_BTN,
  ADMIN_CARD,
  ADMIN_INPUT,
  ADMIN_TEXTAREA,
  AdminSwitch,
  MODEL_ACCESS_OPTIONS,
  SpringCollapse,
} from './admin/adminUi';

interface PromptEditorFormProps {
  initialPrompt?: CustomPrompt | null;
  isAdmin?: boolean;
  onSave: (payload: {
    id?: string;
    isGlobal?: boolean;
    accessScope?: ModelAccessScope;
    name: string;
    slug?: string;
    description?: string;
    content: string;
    enabled?: boolean;
  }) => Promise<CustomPrompt>;
  onCancel: () => void;
  onChanged: () => Promise<void>;
}

function toSlugPreview(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^\/+/, '')
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

export function PromptEditorForm({
  initialPrompt,
  isAdmin = false,
  onSave,
  onCancel,
  onChanged,
}: PromptEditorFormProps) {
  const [name, setName] = useState(initialPrompt?.name ?? '');
  const [slug, setSlug] = useState(initialPrompt?.slug ?? '');
  const [slugTouched, setSlugTouched] = useState(Boolean(initialPrompt));
  const [description, setDescription] = useState(initialPrompt?.description ?? '');
  const [content, setContent] = useState(initialPrompt?.content ?? '');
  const [isGlobal, setIsGlobal] = useState(initialPrompt?.isGlobal ?? isAdmin);
  const [accessScope, setAccessScope] = useState<ModelAccessScope>(
    initialPrompt?.accessScope ?? 'all'
  );
  const [enabled, setEnabled] = useState(initialPrompt?.enabled ?? true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const effectiveSlug = slugTouched ? toSlugPreview(slug) : toSlugPreview(name);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !content.trim()) return;
    setSaving(true);
    setError(null);
    try {
      const saved = await onSave({
        id: initialPrompt?.id,
        isGlobal: isAdmin ? isGlobal : false,
        accessScope: isAdmin && isGlobal ? accessScope : 'all',
        name: name.trim(),
        slug: effectiveSlug || undefined,
        description: description.trim(),
        content,
        enabled,
      });
      await onChanged();
      notifySaved(`Prompt "${saved.name}" saved`);
      onCancel();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save prompt');
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className={`${ADMIN_CARD} space-y-4`}>
      <div className="flex items-center justify-between border-b border-[var(--cgpt-border)] pb-3">
        <div>
          <h4 className="text-xs font-semibold text-[var(--cgpt-text)]">
            {initialPrompt
              ? `Edit Prompt: ${initialPrompt.name}`
              : isAdmin
                ? 'New Custom Prompt'
                : 'New Personal Prompt'}
          </h4>
          <p className="mt-0.5 text-[11px] text-[var(--cgpt-text-muted)]">
            Invoke quickly via <code className="font-mono">/{effectiveSlug || 'slug'}</code> or the composer prompt picker. Use{' '}
            <code className="font-mono">{'{{input}}'}</code> to insert trailing command text.
          </p>
        </div>
        <button type="button" onClick={onCancel} className={ADMIN_BTN.icon}>
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-400">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="text-[11px] text-[var(--cgpt-text-secondary)]">
          Prompt Name *
          <input
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Code Review"
            className={`${ADMIN_INPUT} mt-1`}
          />
        </label>
        <label className="text-[11px] text-[var(--cgpt-text-secondary)]">
          Slash Command Slug
          <input
            value={slugTouched ? slug : effectiveSlug}
            onChange={(e) => {
              setSlugTouched(true);
              setSlug(e.target.value);
            }}
            placeholder="code-review"
            className={`${ADMIN_INPUT} mt-1 font-mono`}
          />
        </label>
      </div>

      <label className="block text-[11px] text-[var(--cgpt-text-secondary)]">
        Description (optional)
        <input
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="Short summary shown in slash menu and prompt picker"
          className={`${ADMIN_INPUT} mt-1`}
        />
      </label>

      <label className="block text-[11px] text-[var(--cgpt-text-secondary)]">
        Prompt Template *
        <textarea
          required
          rows={5}
          value={content}
          onChange={(e) => setContent(e.target.value)}
          placeholder="Review the changes carefully for bugs, edge cases, and security issues: {{input}}"
          className={`${ADMIN_TEXTAREA} mt-1 font-mono`}
        />
      </label>

      {isAdmin && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <AdminSwitch
            checked={isGlobal}
            onChange={setIsGlobal}
            label="Server-Wide Prompt"
            description={
              isGlobal
                ? 'Published based on visibility scope below'
                : 'Private to your own admin account only'
            }
          />
          <SpringCollapse open={isGlobal} itemKey="prompt-scope">
            <div className="text-[11px] text-[var(--cgpt-text-secondary)]">
              <div className="mb-1">Visibility Scope</div>
              <ThemedSelect
                size="sm"
                value={accessScope}
                onChange={(val) => setAccessScope(val as ModelAccessScope)}
                options={MODEL_ACCESS_OPTIONS}
              />
            </div>
          </SpringCollapse>
        </div>
      )}

      <AdminSwitch
        checked={enabled}
        onChange={setEnabled}
        label="Prompt Enabled"
        description="Disabled prompts are hidden from slash commands and prompt picker"
      />

      <div className="flex justify-end gap-2 border-t border-[var(--cgpt-border)] pt-3">
        <button type="button" onClick={onCancel} className={ADMIN_BTN.secondary}>
          Cancel
        </button>
        <button
          type="submit"
          disabled={saving || !name.trim() || !content.trim()}
          className={ADMIN_BTN.primary}
        >
          {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
          Save Prompt
        </button>
      </div>
    </form>
  );
}
