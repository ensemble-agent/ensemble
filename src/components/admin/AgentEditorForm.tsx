import { useMemo, useRef, useState } from 'react';
import { FileText, Loader2, Plus, Save, Trash2, Upload, X } from 'lucide-react';
import { MODEL_ICON_OPTIONS } from '../../../shared/model-providers';
import type {
  AgentConfig,
  AgentToolsConfig,
  ModelAccessScope,
  ModelIconKey,
  PermissionPolicy,
  ThinkingLevel,
} from '../../../shared/types';
import { isPermissionPolicyAllowed } from '../../../shared/permissions';
import { notifySaved } from '../../lib/toast';
import { ModelIcon } from '../ModelIcon';
import { ThemedSelect } from '../ThemedSelect';
import {
  ADMIN_BADGE,
  ADMIN_BTN,
  ADMIN_CARD,
  ADMIN_INPUT,
  ADMIN_TEXTAREA,
  AdminCheckbox,
  AdminSwitch,
  MODEL_ACCESS_OPTIONS,
  formatBytes,
} from './adminUi';

const ALL_THINKING_LEVELS: ThinkingLevel[] = [
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
];

export interface BaseModelOption {
  id: string;
  displayName: string;
  iconKey: ModelIconKey;
  providerGroup?: string | null;
  thinkingLevels?: ThinkingLevel[] | null;
  maxPermissionPolicy?: PermissionPolicy | null;
}

export interface AvailableMcpOption {
  id: string;
  name: string;
  description?: string;
}

interface AgentEditorFormProps {
  initialAgent?: AgentConfig | null;
  baseModels: BaseModelOption[];
  mcpOptions: AvailableMcpOption[];
  isAdmin?: boolean;
  onSave: (payload: {
    id?: string;
    name: string;
    description: string;
    iconKey: ModelIconKey;
    providerGroup?: string | null;
    accessScope?: ModelAccessScope;
    baseModelId: string;
    systemPrompt: string;
    temperature: number | null;
    defaultThinkingLevel: ThinkingLevel | null;
    defaultPermissionPolicy?: PermissionPolicy | null;
    maxPermissionPolicy?: PermissionPolicy | null;
    enabledTools: AgentToolsConfig;
    enabled: boolean;
  }) => Promise<AgentConfig>;
  onUploadFile: (agentId: string, file: File) => Promise<unknown>;
  onDeleteFile: (agentId: string, fileId: string) => Promise<unknown>;
  onCancel: () => void;
  onChanged: () => Promise<void>;
}

export function AgentEditorForm({
  initialAgent,
  baseModels,
  mcpOptions,
  isAdmin = false,
  onSave,
  onUploadFile,
  onDeleteFile,
  onCancel,
  onChanged,
}: AgentEditorFormProps) {
  const [savedAgent, setSavedAgent] = useState<AgentConfig | null>(initialAgent ?? null);
  const [name, setName] = useState(initialAgent?.name ?? '');
  const [description, setDescription] = useState(initialAgent?.description ?? '');
  const [iconKey, setIconKey] = useState<ModelIconKey>(initialAgent?.iconKey ?? 'agent');
  const [providerGroup, setProviderGroup] = useState(initialAgent?.providerGroup ?? '');
  const [accessScope, setAccessScope] = useState<ModelAccessScope>(
    initialAgent?.accessScope ?? 'all'
  );
  const [baseModelId, setBaseModelId] = useState(
    initialAgent?.baseModelId || baseModels[0]?.id || ''
  );
  const [systemPrompt, setSystemPrompt] = useState(initialAgent?.systemPrompt ?? '');
  const [temperature, setTemperature] = useState(
    typeof initialAgent?.temperature === 'number' ? String(initialAgent.temperature) : ''
  );
  const [defaultThinkingLevel, setDefaultThinkingLevel] = useState<ThinkingLevel | ''>(
    initialAgent?.defaultThinkingLevel ?? ''
  );
  const [defaultPermissionPolicy, setDefaultPermissionPolicy] = useState<PermissionPolicy | ''>(
    initialAgent?.defaultPermissionPolicy ?? ''
  );
  const [maxPermissionPolicy, setMaxPermissionPolicy] = useState<PermissionPolicy | ''>(
    initialAgent?.maxPermissionPolicy ?? ''
  );
  const [enabledTools, setEnabledTools] = useState<AgentToolsConfig>(
    initialAgent?.enabledTools ?? {
      workspaceRead: true,
      workspaceWrite: true,
      terminal: true,
      ports: true,
      artifacts: true,
      web: true,
      browser: true,
      mcpServerIds: null,
    }
  );
  const [enabled, setEnabled] = useState(initialAgent?.enabled ?? true);
  const [pendingFiles, setPendingFiles] = useState<File[]>([]);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const selectedBaseModel = useMemo(
    () => baseModels.find((m) => m.id === baseModelId) ?? baseModels[0],
    [baseModels, baseModelId]
  );

  const thinkingChoices = useMemo(() => {
    const modelLvls = selectedBaseModel?.thinkingLevels;
    return modelLvls && modelLvls.length > 0 ? modelLvls : ALL_THINKING_LEVELS;
  }, [selectedBaseModel]);

  const iconOptions = useMemo(
    () =>
      MODEL_ICON_OPTIONS.map((o) => ({
        value: o.value,
        label: o.label,
        icon: <ModelIcon iconKey={o.value} className="h-3.5 w-3.5" />,
      })),
    []
  );

  const useCustomMcpSubset = Array.isArray(enabledTools.mcpServerIds);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !baseModelId) {
      setError('Agent name and base model are required.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const parsedTemp = temperature.trim() ? Number(temperature) : null;
      const saved = await onSave({
        id: savedAgent?.id,
        name: name.trim(),
        description: description.trim(),
        iconKey,
        ...(isAdmin
          ? {
              providerGroup: providerGroup.trim() || null,
              accessScope,
              maxPermissionPolicy: maxPermissionPolicy || null,
            }
          : {}),
        baseModelId,
        systemPrompt,
        temperature: parsedTemp !== null && Number.isFinite(parsedTemp) ? parsedTemp : null,
        defaultThinkingLevel: defaultThinkingLevel || null,
        defaultPermissionPolicy: defaultPermissionPolicy || null,
        enabledTools,
        enabled,
      });

      if (pendingFiles.length > 0) {
        for (const f of pendingFiles) {
          await onUploadFile(saved.id, f);
        }
        setPendingFiles([]);
      }

      setSavedAgent(saved);
      await onChanged();
      notifySaved(`Agent "${saved.name}" saved`);
      onCancel();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save agent');
    } finally {
      setSaving(false);
    }
  };

  const handleFilePick = async (filesList: FileList | null) => {
    if (!filesList || filesList.length === 0) return;
    const files = Array.from(filesList);
    if (!savedAgent?.id) {
      setPendingFiles((prev) => [...prev, ...files]);
      return;
    }
    setUploading(true);
    setError(null);
    try {
      for (const f of files) {
        await onUploadFile(savedAgent.id, f);
      }
      await onChanged();
      notifySaved(`Uploaded ${files.length} file${files.length === 1 ? '' : 's'}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'File upload failed');
    } finally {
      setUploading(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className={`${ADMIN_CARD} space-y-4`}>
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ModelIcon iconKey={iconKey} className="h-4 w-4 shrink-0" />
          <h4 className="text-xs font-semibold text-[var(--cgpt-text)]">
            {savedAgent ? `Edit Agent: ${savedAgent.name}` : isAdmin ? 'Create Shared Agent' : 'Create Personal Agent'}
          </h4>
        </div>
        <button type="button" onClick={onCancel} className={ADMIN_BTN.icon} title="Close">
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-400">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <label className="text-[11px] font-medium text-[var(--cgpt-text-secondary)]">
          Agent Name
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Security Reviewer"
            className={`${ADMIN_INPUT} mt-1`}
          />
        </label>

        <div className="text-[11px] font-medium text-[var(--cgpt-text-secondary)]">
          <div className="mb-1">Base Model</div>
          <ThemedSelect
            size="sm"
            value={baseModelId}
            onChange={setBaseModelId}
            options={baseModels.map((m) => ({
              value: m.id,
              label: m.displayName,
              description: m.providerGroup || undefined,
              icon: <ModelIcon iconKey={m.iconKey} className="h-3.5 w-3.5" />,
            }))}
          />
        </div>

        <div className="text-[11px] font-medium text-[var(--cgpt-text-secondary)]">
          <div className="mb-1">Icon</div>
          <ThemedSelect<ModelIconKey>
            size="sm"
            value={iconKey}
            onChange={setIconKey}
            options={iconOptions}
          />
        </div>

        <label className="text-[11px] font-medium text-[var(--cgpt-text-secondary)] sm:col-span-2">
          Description
          <input
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Short summary shown in the model selector"
            className={`${ADMIN_INPUT} mt-1`}
          />
        </label>

        <div className="text-[11px] font-medium text-[var(--cgpt-text-secondary)]">
          <div className="mb-1">Reasoning Level</div>
          <ThemedSelect<string>
            size="sm"
            value={defaultThinkingLevel || '__model_default__'}
            onChange={(v) =>
              setDefaultThinkingLevel(v === '__model_default__' ? '' : (v as ThinkingLevel))
            }
            options={[
              { value: '__model_default__', label: 'Model Default' },
              ...thinkingChoices.map((lvl) => ({
                value: lvl,
                label: lvl === 'xhigh' ? 'XHigh (Extra)' : lvl.toUpperCase(),
              })),
            ]}
          />
        </div>

        <label className="text-[11px] font-medium text-[var(--cgpt-text-secondary)]">
          Temperature (optional)
          <input
            type="number"
            min={0}
            max={2}
            step={0.1}
            value={temperature}
            onChange={(e) => setTemperature(e.target.value)}
            placeholder="Default"
            className={`${ADMIN_INPUT} mt-1`}
          />
        </label>

        {isAdmin && (
          <>
            <div className="text-[11px] font-medium text-[var(--cgpt-text-secondary)]">
              <div className="mb-1">Visibility &amp; Exposure</div>
              <ThemedSelect<ModelAccessScope>
                size="sm"
                value={accessScope}
                onChange={setAccessScope}
                options={MODEL_ACCESS_OPTIONS}
              />
            </div>

            <label className="text-[11px] font-medium text-[var(--cgpt-text-secondary)]">
              Group Label (optional)
              <input
                value={providerGroup}
                onChange={(e) => setProviderGroup(e.target.value)}
                placeholder="Shared Agents"
                className={`${ADMIN_INPUT} mt-1`}
              />
            </label>
          </>
        )}

        <div className="text-[11px] font-medium text-[var(--cgpt-text-secondary)]">
          <div className="mb-1">Default Tool Permissions</div>
          <ThemedSelect<PermissionPolicy | ''>
            size="sm"
            value={defaultPermissionPolicy}
            onChange={(v) => setDefaultPermissionPolicy(v as PermissionPolicy | '')}
            options={[
              {
                value: '',
                label: 'Inherit from Base Model',
                description: 'Use base model / harness default policy',
              },
              ...(
                [
                  {
                    value: 'ask' as const,
                    label: 'Ask',
                    description: 'Prompt before running tools or edits',
                  },
                  {
                    value: 'auto-read' as const,
                    label: 'Auto reads',
                    description: 'Allow reads; ask for writes',
                  },
                  {
                    value: 'auto-all' as const,
                    label: 'Auto all',
                    description: 'Auto-approve tool requests',
                  },
                ] as const
              ).filter((opt) =>
                isAdmin
                  ? isPermissionPolicyAllowed(opt.value, maxPermissionPolicy || 'auto-all')
                  : isPermissionPolicyAllowed(
                      opt.value,
                      selectedBaseModel?.maxPermissionPolicy ?? 'auto-all'
                    )
              ),
            ]}
          />
        </div>

        {isAdmin && (
          <div className="text-[11px] font-medium text-[var(--cgpt-text-secondary)]">
            <div className="mb-1">Max Allowed Permission Policy</div>
            <ThemedSelect<PermissionPolicy | ''>
              size="sm"
              value={maxPermissionPolicy}
              onChange={(v) => setMaxPermissionPolicy(v as PermissionPolicy | '')}
              options={[
                {
                  value: '',
                  label: 'Unrestricted (Inherit)',
                  description: 'Inherit base model / provider cap',
                },
                {
                  value: 'auto-all',
                  label: 'Up to Auto all',
                  description: 'Allow full tool auto-approval',
                },
                {
                  value: 'auto-read',
                  label: 'Cap at Auto reads',
                  description: 'Block Auto all; writes always ask',
                },
                {
                  value: 'ask',
                  label: 'Force Ask only',
                  description: 'Always prompt for tool approvals',
                },
              ]}
            />
          </div>
        )}
      </div>

      <label className="block text-[11px] font-medium text-[var(--cgpt-text-secondary)]">
        System Prompt / Instructions
        <textarea
          rows={4}
          value={systemPrompt}
          onChange={(e) => setSystemPrompt(e.target.value)}
          placeholder="Instructions, persona, rules, and output formatting for this agent..."
          className={`${ADMIN_TEXTAREA} mt-1 font-mono`}
        />
      </label>

      {/* Enabled Tools */}
      <div className="space-y-2.5 rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)]/50 p-3">
        <div className="text-[11px] font-semibold text-[var(--cgpt-text)]">
          Enabled Built-in Tools
        </div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {(
            [
              ['workspaceRead', 'Read Workspace Files'],
              ['workspaceWrite', 'Write / Edit Files'],
              ['terminal', 'Run Terminal Commands'],
              ['ports', 'Port Forwarding Tools'],
              ['artifacts', 'Present Artifacts'],
              ['web', 'Web Search & Scrape'],
              ['browser', 'Browser Automation (Playwright)'],
            ] as const
          ).map(([key, label]) => (
            <label key={key} className="flex cursor-pointer items-center gap-2 text-xs text-[var(--cgpt-text-secondary)]">
              <AdminCheckbox
                checked={enabledTools[key]}
                onChange={() =>
                  setEnabledTools((prev) => ({ ...prev, [key]: !prev[key] }))
                }
              />
              <span>{label}</span>
            </label>
          ))}
        </div>

        {/* Custom MCP Server Selection */}
        {mcpOptions.length > 0 && (
          <div className="border-t border-[var(--cgpt-border)]/70 pt-2.5">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-[var(--cgpt-text)]">
                Custom MCP Servers
              </span>
              <label className="flex cursor-pointer items-center gap-2 text-[11px] text-[var(--cgpt-text-secondary)]">
                <AdminCheckbox
                  checked={!useCustomMcpSubset}
                  onChange={() =>
                    setEnabledTools((prev) => ({
                      ...prev,
                      mcpServerIds: Array.isArray(prev.mcpServerIds)
                        ? null
                        : mcpOptions.map((m) => m.id),
                    }))
                  }
                />
                <span>Inherit user&apos;s enabled MCP servers</span>
              </label>
            </div>
            {useCustomMcpSubset && (
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                {mcpOptions.map((srv) => {
                  const active = (enabledTools.mcpServerIds ?? []).includes(srv.id);
                  return (
                    <label
                      key={srv.id}
                      className="flex cursor-pointer items-center gap-2 rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]/30 px-2.5 py-1.5 text-xs text-[var(--cgpt-text)]"
                    >
                      <AdminCheckbox
                        checked={active}
                        onChange={() =>
                          setEnabledTools((prev) => {
                            const cur = new Set(prev.mcpServerIds ?? []);
                            if (cur.has(srv.id)) cur.delete(srv.id);
                            else cur.add(srv.id);
                            return { ...prev, mcpServerIds: Array.from(cur) };
                          })
                        }
                      />
                      <span className="truncate font-medium">{srv.name}</span>
                    </label>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Attached Knowledge Files */}
      <div className="space-y-2 rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)]/50 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-[11px] font-semibold text-[var(--cgpt-text)]">
              Attached Knowledge Files
            </div>
            <div className="text-[11px] text-[var(--cgpt-text-muted)]">
              Seeded automatically into /workspace/agent-files/ and agent context
            </div>
          </div>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => {
              void handleFilePick(e.target.files);
              e.target.value = '';
            }}
          />
          <button
            type="button"
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
            className={ADMIN_BTN.secondary}
          >
            {uploading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Upload className="h-3.5 w-3.5" />
            )}
            Attach Files
          </button>
        </div>

        {(savedAgent?.files?.length ?? 0) === 0 && pendingFiles.length === 0 ? (
          <div className="text-[11px] text-[var(--cgpt-text-muted)]">
            No files attached yet.
          </div>
        ) : (
          <div className="space-y-1.5">
            {savedAgent?.files?.map((f) => (
              <div
                key={f.id}
                className="flex items-center justify-between gap-2 rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]/30 px-2.5 py-1.5 text-xs"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--cgpt-text-secondary)]" />
                  <span className="truncate font-mono text-[11px]">{f.filename}</span>
                  <span className={ADMIN_BADGE.neutral}>{formatBytes(f.size)}</span>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    await onDeleteFile(savedAgent.id, f.id);
                    await onChanged();
                  }}
                  className={ADMIN_BTN.iconDanger}
                  title="Remove file"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
            {pendingFiles.map((f, idx) => (
              <div
                key={`${f.name}-${idx}`}
                className="flex items-center justify-between gap-2 rounded-lg border border-dashed border-[var(--cgpt-border)] px-2.5 py-1.5 text-xs"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <Plus className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                  <span className="truncate font-mono text-[11px]">{f.name}</span>
                  <span className={ADMIN_BADGE.info}>Pending save · {formatBytes(f.size)}</span>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    setPendingFiles((prev) => prev.filter((_, i) => i !== idx))
                  }
                  className={ADMIN_BTN.iconDanger}
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
        <AdminSwitch
          checked={enabled}
          onChange={setEnabled}
          label="Agent Enabled"
          description="Available for starting new chats"
        />
        <div className="flex items-center gap-2">
          <button type="button" onClick={onCancel} className={ADMIN_BTN.secondary}>
            Cancel
          </button>
          <button type="submit" disabled={saving} className={ADMIN_BTN.primary}>
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
            Save Agent
          </button>
        </div>
      </div>
    </form>
  );
}
