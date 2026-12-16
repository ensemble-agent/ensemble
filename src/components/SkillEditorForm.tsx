import { useState } from 'react';
import { Loader2, Save, X } from 'lucide-react';
import type { CustomSkill, ModelAccessScope } from '../../shared/types';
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

interface SkillEditorFormProps {
  initialSkill?: CustomSkill | null;
  isAdmin?: boolean;
  onSave: (payload: {
    id?: string;
    isGlobal?: boolean;
    accessScope?: ModelAccessScope;
    name: string;
    slug?: string;
    description?: string;
    instructions: string;
    enabled?: boolean;
  }) => Promise<CustomSkill>;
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

export function SkillEditorForm({
  initialSkill,
  isAdmin = false,
  onSave,
  onCancel,
  onChanged,
}: SkillEditorFormProps) {
  const [name, setName] = useState(initialSkill?.name ?? '');
  const [slug, setSlug] = useState(initialSkill?.slug ?? '');
  const [slugTouched, setSlugTouched] = useState(Boolean(initialSkill));
  const [description, setDescription] = useState(initialSkill?.description ?? '');
  const [instructions, setInstructions] = useState(initialSkill?.instructions ?? '');
  const [isGlobal, setIsGlobal] = useState(initialSkill?.isGlobal ?? isAdmin);
  const [accessScope, setAccessScope] = useState<ModelAccessScope>(
    initialSkill?.accessScope ?? 'all'
  );
  const [enabled, setEnabled] = useState(initialSkill?.enabled ?? true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const effectiveSlug = slugTouched ? toSlugPreview(slug) : toSlugPreview(name);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !instructions.trim()) return;
    setSaving(true);
    setError(null);
    try {
      const saved = await onSave({
        id: initialSkill?.id,
        isGlobal: isAdmin ? isGlobal : false,
        accessScope: isAdmin && isGlobal ? accessScope : 'all',
        name: name.trim(),
        slug: effectiveSlug || undefined,
        description: description.trim(),
        instructions,
        enabled,
      });
      await onChanged();
      notifySaved(`Skill "${saved.name}" saved`);
      onCancel();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save skill');
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className={`${ADMIN_CARD} space-y-4`}>
      <div className="flex items-center justify-between border-b border-[var(--cgpt-border)] pb-3">
        <div>
          <h4 className="text-xs font-semibold text-[var(--cgpt-text)]">
            {initialSkill
              ? `Edit Skill: ${initialSkill.name}`
              : isAdmin
                ? 'New Skill'
                : 'New Personal Skill'}
          </h4>
          <p className="mt-0.5 text-[11px] text-[var(--cgpt-text-muted)]">
            Active skills are synced to <code className="font-mono">.agents/skills/{effectiveSlug || 'slug'}/SKILL.md</code> in sessions and provided to agents.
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
          Skill Name *
          <input
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Security Audit"
            className={`${ADMIN_INPUT} mt-1`}
          />
        </label>
        <label className="text-[11px] text-[var(--cgpt-text-secondary)]">
          Skill Slug
          <input
            value={slugTouched ? slug : effectiveSlug}
            onChange={(e) => {
              setSlugTouched(true);
              setSlug(e.target.value);
            }}
            placeholder="security-audit"
            className={`${ADMIN_INPUT} mt-1 font-mono`}
          />
        </label>
      </div>

      <label className="block text-[11px] text-[var(--cgpt-text-secondary)]">
        Description (when to trigger this skill)
        <input
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="Checklist and rules for auditing authentication, SQL queries, and file paths"
          className={`${ADMIN_INPUT} mt-1`}
        />
      </label>

      <label className="block text-[11px] text-[var(--cgpt-text-secondary)]">
        SKILL.md Instructions *
        <textarea
          required
          rows={6}
          value={instructions}
          onChange={(e) => setInstructions(e.target.value)}
          placeholder="# Security Audit&#10;1. Check tenant ownership on every route...&#10;2. Verify parameterized queries..."
          className={`${ADMIN_TEXTAREA} mt-1 font-mono`}
        />
      </label>

      {isAdmin && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <AdminSwitch
            checked={isGlobal}
            onChange={setIsGlobal}
            label="Server-Wide Skill"
            description={
              isGlobal
                ? 'Available to users according to visibility scope below'
                : 'Private to your own admin account only'
            }
          />
          <SpringCollapse open={isGlobal} itemKey="skill-scope">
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
        label="Skill Enabled"
        description="Disabled skills are not injected into chat sessions"
      />

      <div className="flex justify-end gap-2 border-t border-[var(--cgpt-border)] pt-3">
        <button type="button" onClick={onCancel} className={ADMIN_BTN.secondary}>
          Cancel
        </button>
        <button
          type="submit"
          disabled={saving || !name.trim() || !instructions.trim()}
          className={ADMIN_BTN.primary}
        >
          {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
          Save Skill
        </button>
      </div>
    </form>
  );
}
