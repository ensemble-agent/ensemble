import { useEffect, useMemo, useState } from 'react';
import { Bot, FileText, Pencil, Plus, Trash2 } from 'lucide-react';
import type { AgentConfig, McpServerConfig, ModelEntry } from '../../../shared/types';
import { adminDeleteAgent, adminDeleteAgentFile, adminSaveAgent, adminUploadAgentFile } from '../../lib/api';
import { notifySaved } from '../../lib/toast';
import { ModelIcon } from '../ModelIcon';
import { AgentEditorForm } from './AgentEditorForm';
import { ADMIN_BADGE, ADMIN_BTN, ADMIN_CARD, SpringCollapse } from './adminUi';

interface AgentsTabProps {
  agents: AgentConfig[];
  models: ModelEntry[];
  mcpServers: McpServerConfig[];
  onReload: () => Promise<void>;
  onModelsUpdated: () => Promise<void>;
  onConfirm: (opts: {
    title: string;
    description: string;
    label: string;
    run: () => Promise<void>;
  }) => void;
  onDirtyChange?: (dirty: boolean) => void;
}

export function AgentsTab({
  agents,
  models,
  mcpServers,
  onReload,
  onModelsUpdated,
  onConfirm,
  onDirtyChange,
}: AgentsTabProps) {
  const [editingId, setEditingId] = useState<string | 'new' | null>(null);

  useEffect(() => {
    onDirtyChange?.(Boolean(editingId));
    return () => onDirtyChange?.(false);
  }, [editingId, onDirtyChange]);

  const activeModels = useMemo(
    () =>
      models
        .filter((m) => m.accessScope !== 'hidden')
        .map((m) => ({
          id: m.id,
          displayName: m.displayName,
          iconKey: m.iconKey,
          providerGroup: m.providerGroup,
          thinkingLevels: m.thinkingLevels,
        })),
    [models]
  );

  const mcpOptions = useMemo(
    () =>
      mcpServers
        .filter((s) => s.accessScope !== 'hidden')
        .map((s) => ({ id: s.id, name: s.name, description: s.description })),
    [mcpServers]
  );

  const editingAgent =
    editingId && editingId !== 'new' ? agents.find((a) => a.id === editingId) ?? null : null;

  return (
    <div className="space-y-4">
      <div className={`${ADMIN_CARD} flex flex-wrap items-center justify-between gap-3`}>
        <div>
          <h3 className="text-xs font-semibold text-[var(--cgpt-text)]">
            Shared Admin Agents ({agents.length})
          </h3>
          <p className="mt-0.5 text-[11px] text-[var(--cgpt-text-muted)]">
            Create custom agents with tailored prompts, tool permissions, reasoning levels, and knowledge files, then expose them to all users or admins only.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setEditingId(editingId === 'new' ? null : 'new')}
          className={ADMIN_BTN.primary}
        >
          <Plus className="h-3.5 w-3.5" />
          New Global Agent
        </button>
      </div>

      <SpringCollapse open={Boolean(editingId)} itemKey={editingId ?? undefined}>
        <AgentEditorForm
          key={editingId ?? 'closed'}
          initialAgent={editingAgent}
          baseModels={activeModels}
          mcpOptions={mcpOptions}
          isAdmin
          onSave={(payload) => adminSaveAgent(payload)}
          onUploadFile={(agentId, file) => adminUploadAgentFile(agentId, file)}
          onDeleteFile={(agentId, fileId) => adminDeleteAgentFile(agentId, fileId)}
          onCancel={() => setEditingId(null)}
          onChanged={async () => {
            await onReload();
            await onModelsUpdated();
          }}
        />
      </SpringCollapse>

      {agents.length === 0 ? (
        <div className={`${ADMIN_CARD} py-10 text-center text-xs text-[var(--cgpt-text-muted)]`}>
          <Bot className="mx-auto mb-2 h-6 w-6 opacity-50" />
          No shared agents created yet.
        </div>
      ) : (
        <div className="space-y-2.5">
          {agents.map((ag) => (
            <div
              key={ag.id}
              className={`${ADMIN_CARD} flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between`}
            >
              <div className="flex min-w-0 items-start gap-2.5">
                <ModelIcon iconKey={ag.iconKey} className="mt-0.5 h-5 w-5 shrink-0" />
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="truncate text-xs font-semibold text-[var(--cgpt-text)]">
                      {ag.name}
                    </span>
                    <span
                      className={
                        ag.accessScope === 'all'
                          ? ADMIN_BADGE.success
                          : ag.accessScope === 'admin_only'
                            ? ADMIN_BADGE.info
                            : ADMIN_BADGE.neutral
                      }
                    >
                      {ag.accessScope === 'all'
                        ? 'All Users'
                        : ag.accessScope === 'admin_only'
                          ? 'Admins Only'
                          : 'Hidden'}
                    </span>
                    {ag.baseModelDisplayName && (
                      <span className={ADMIN_BADGE.neutral}>{ag.baseModelDisplayName}</span>
                    )}
                    {ag.defaultThinkingLevel && (
                      <span className={ADMIN_BADGE.neutral}>
                        {ag.defaultThinkingLevel === 'xhigh' ? 'XHigh' : ag.defaultThinkingLevel}
                      </span>
                    )}
                    {ag.defaultPermissionPolicy && (
                      <span className={ADMIN_BADGE.info}>
                        perm: {ag.defaultPermissionPolicy}
                      </span>
                    )}
                    {ag.maxPermissionPolicy && ag.maxPermissionPolicy !== 'auto-all' && (
                      <span className={ADMIN_BADGE.warning}>
                        max: {ag.maxPermissionPolicy}
                      </span>
                    )}
                    {(ag.files?.length ?? 0) > 0 && (
                      <span className={`${ADMIN_BADGE.neutral} inline-flex items-center gap-1`}>
                        <FileText className="h-3 w-3" />
                        {ag.files!.length} file{ag.files!.length === 1 ? '' : 's'}
                      </span>
                    )}
                  </div>
                  {ag.description && (
                    <p className="mt-0.5 line-clamp-1 text-[11px] text-[var(--cgpt-text-muted)]">
                      {ag.description}
                    </p>
                  )}
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setEditingId(editingId === ag.id ? null : ag.id)}
                  className={ADMIN_BTN.secondary}
                >
                  <Pencil className="h-3.5 w-3.5" />
                  Edit
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onConfirm({
                      title: 'Delete global agent?',
                      description: `Delete "${ag.name}" and its attached files for all users?`,
                      label: 'Delete',
                      run: async () => {
                        await adminDeleteAgent(ag.id);
                        if (editingId === ag.id) setEditingId(null);
                        await onReload();
                        await onModelsUpdated();
                        notifySaved('Agent deleted');
                      },
                    })
                  }
                  className={ADMIN_BTN.iconDanger}
                  title="Delete agent"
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
