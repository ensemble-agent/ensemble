import { useCallback, useEffect, useMemo, useState } from 'react';
import { AnimatePresence, LayoutGroup, motion } from 'framer-motion';
import {
  Bot,
  CheckCircle2,
  ExternalLink,
  Eye,
  EyeOff,
  FileText,
  Globe,
  KeyRound,
  Loader2,
  Moon,
  Pencil,
  Plug,
  Plus,
  Search,
  Settings,
  SlidersHorizontal,
  Sun,
  Terminal,
  Trash2,
  Unplug,
  X,
} from 'lucide-react';
import { resolveModelProviderGroup } from '../../shared/model-providers';
import type {
  AgentConfig,
  McpOAuthFlowState,
  PermissionPolicy,
  UserMcpServerView,
  UserModelOption,
  UserPublic,
} from '../../shared/types';
import {
  completeUserMcpOAuth,
  deleteUserAgent,
  deleteUserAgentFile,
  disconnectUserMcpServer,
  fetchUserAgents,
  fetchUserMcpServers,
  fetchUserModels,
  pollUserMcpOAuth,
  saveUserAgent,
  saveUserHiddenModels,
  saveUserMcpCredentials,
  startUserMcpOAuth,
  toggleUserHiddenModel,
  toggleUserMcpServer,
  uploadUserAgentFile,
} from '../lib/api';
import { notifySaved } from '../lib/toast';
import { ConfirmDialog } from './ConfirmDialog';
import { ModelIcon } from './ModelIcon';
import { ThemedSelect } from './ThemedSelect';
import { AgentEditorForm } from './admin/AgentEditorForm';
import {
  ADMIN_BADGE,
  ADMIN_BTN,
  ADMIN_CARD,
  ADMIN_INPUT,
  AdminSwitch,
} from './admin/adminUi';

export type UserSettingsTab = 'general' | 'agents' | 'mcp' | 'models';

interface UserSettingsModalProps {
  open: boolean;
  initialTab?: UserSettingsTab;
  user: UserPublic;
  darkMode: boolean;
  onToggleDarkMode: () => void;
  permissionPolicy: PermissionPolicy;
  onChangePermissionPolicy: (policy: PermissionPolicy) => void;
  onModelsUpdated: () => Promise<void>;
  onClose: () => void;
  onRequestBackdropClose: () => void;
}

export function UserSettingsModal({
  open,
  initialTab = 'general',
  user,
  darkMode,
  onToggleDarkMode,
  permissionPolicy,
  onChangePermissionPolicy,
  onModelsUpdated,
  onClose,
  onRequestBackdropClose,
}: UserSettingsModalProps) {
  const [tab, setTab] = useState<UserSettingsTab>(initialTab);

  // Agents state
  const [agents, setAgents] = useState<AgentConfig[]>([]);
  const [customAgentsEnabled, setCustomAgentsEnabled] = useState(true);
  const [editingAgentId, setEditingAgentId] = useState<string | 'new' | null>(null);

  // MCP state
  const [mcpServers, setMcpServers] = useState<UserMcpServerView[]>([]);
  const [customMcpEnabled, setCustomMcpEnabled] = useState(true);
  const [credSetupServerId, setCredSetupServerId] = useState<string | null>(null);
  const [credValues, setCredValues] = useState<Record<string, string>>({});
  const [credLabel, setCredLabel] = useState('');
  const [credBusy, setCredBusy] = useState(false);
  const [mcpError, setMcpError] = useState<string | null>(null);
  const [oauthFlow, setOauthFlow] = useState<McpOAuthFlowState | null>(null);
  const [oauthCallbackInput, setOauthCallbackInput] = useState('');
  const [oauthBusy, setOauthBusy] = useState(false);

  // Model visibility state
  const [allModels, setAllModels] = useState<UserModelOption[]>([]);
  const [modelSearch, setModelSearch] = useState('');
  const [visibilityBusyId, setVisibilityBusyId] = useState<string | null>(null);

  // Confirmations
  const [confirmAction, setConfirmAction] = useState<{
    title: string;
    description: string;
    label: string;
    run: () => Promise<void>;
  } | null>(null);

  const loadData = useCallback(async () => {
    const [modelsRes, agentsRes, mcpRes] = await Promise.all([
      fetchUserModels(true),
      fetchUserAgents(),
      fetchUserMcpServers(),
    ]);
    setAllModels(modelsRes);
    setAgents(agentsRes.agents);
    setCustomAgentsEnabled(agentsRes.customAgentsEnabled);
    setMcpServers(mcpRes.servers);
    setCustomMcpEnabled(mcpRes.customMcpEnabled);
  }, []);

  useEffect(() => {
    if (!open) return;
    setTab(initialTab);
    setEditingAgentId(null);
    setCredSetupServerId(null);
    setOauthFlow(null);
    setMcpError(null);
    loadData().catch(() => {});
  }, [open, initialTab, loadData]);

  // Poll active user MCP OAuth flow
  useEffect(() => {
    if (!oauthFlow || oauthFlow.phase === 'completed' || oauthFlow.phase === 'failed') {
      return;
    }
    const timer = window.setInterval(async () => {
      try {
        const updated = await pollUserMcpOAuth(oauthFlow.flowId);
        setOauthFlow(updated);
        if (updated.phase === 'completed') {
          await loadData();
          notifySaved(`Connected to ${updated.serverName}`);
        }
      } catch {
        window.clearInterval(timer);
      }
    }, 1200);
    return () => window.clearInterval(timer);
  }, [oauthFlow, loadData]);

  const baseModels = useMemo(
    () =>
      allModels
        .filter((m) => m.kind !== 'agent')
        .map((m) => ({
          id: m.id,
          displayName: m.displayName,
          iconKey: m.iconKey,
          providerGroup: m.providerGroup,
          thinkingLevels: m.thinkingLevels,
        })),
    [allModels]
  );

  const mcpOptionsForAgents = useMemo(
    () => mcpServers.map((s) => ({ id: s.id, name: s.name, description: s.description })),
    [mcpServers]
  );

  const filteredVisibilityModels = useMemo(() => {
    const q = modelSearch.trim().toLowerCase();
    if (!q) return allModels;
    return allModels.filter((m) => {
      const groupLabel = resolveModelProviderGroup(m).label.toLowerCase();
      return (
        m.displayName.toLowerCase().includes(q) ||
        groupLabel.includes(q) ||
        (m.description?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [allModels, modelSearch]);

  const hiddenCount = useMemo(
    () => allModels.filter((m) => m.isHidden).length,
    [allModels]
  );

  const tabs: Array<{ id: UserSettingsTab; label: string; icon: typeof Settings; badge?: number }> = [
    { id: 'general', label: 'General', icon: SlidersHorizontal },
    { id: 'agents', label: 'Your Agents', icon: Bot, badge: agents.length },
    { id: 'mcp', label: 'MCP Servers', icon: Plug, badge: mcpServers.length },
    { id: 'models', label: 'Models', icon: Eye, badge: hiddenCount > 0 ? hiddenCount : undefined },
  ];

  const handleOpenCredSetup = (srv: UserMcpServerView) => {
    setMcpError(null);
    setOauthFlow(null);
    setCredSetupServerId(credSetupServerId === srv.id ? null : srv.id);
    setCredValues({});
    setCredLabel(srv.accountLabel || '');
  };

  const handleSaveCreds = async (srv: UserMcpServerView, e: React.FormEvent) => {
    e.preventDefault();
    setCredBusy(true);
    setMcpError(null);
    try {
      const next = await saveUserMcpCredentials(srv.id, credValues, credLabel.trim() || undefined);
      setMcpServers(next);
      setCredSetupServerId(null);
      setCredValues({});
      notifySaved(`${srv.name} credentials saved`);
    } catch (err) {
      setMcpError(err instanceof Error ? err.message : 'Failed to save credentials');
    } finally {
      setCredBusy(false);
    }
  };

  const handleStartOAuth = async (srv: UserMcpServerView) => {
    setMcpError(null);
    setCredSetupServerId(null);
    setOauthCallbackInput('');
    setOauthBusy(true);
    try {
      const flow = await startUserMcpOAuth(srv.id);
      setOauthFlow(flow);
    } catch (err) {
      setMcpError(err instanceof Error ? err.message : 'Failed to start OAuth sign-in');
    } finally {
      setOauthBusy(false);
    }
  };

  const handleCompleteOAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!oauthFlow || !oauthCallbackInput.trim()) return;
    setOauthBusy(true);
    setMcpError(null);
    try {
      const raw = oauthCallbackInput.trim();
      const isUrl = /^https?:\/\//i.test(raw);
      const res = await completeUserMcpOAuth(
        oauthFlow.flowId,
        isUrl ? { callbackUrl: raw } : { code: raw }
      );
      setOauthFlow(res.flow);
      setMcpServers(res.servers);
      setOauthCallbackInput('');
      notifySaved(`Connected to ${oauthFlow.serverName}`);
    } catch (err) {
      setMcpError(err instanceof Error ? err.message : 'OAuth completion failed');
    } finally {
      setOauthBusy(false);
    }
  };

  const handleToggleHidden = async (entry: UserModelOption) => {
    const nextHidden = !entry.isHidden;
    setVisibilityBusyId(entry.id);
    try {
      await toggleUserHiddenModel(entry.id, nextHidden);
      setAllModels((prev) =>
        prev.map((m) => (m.id === entry.id ? { ...m, isHidden: nextHidden } : m))
      );
      await onModelsUpdated();
      notifySaved(nextHidden ? `Hidden "${entry.displayName}"` : `Restored "${entry.displayName}"`);
    } finally {
      setVisibilityBusyId(null);
    }
  };

  const handleShowAllModels = async () => {
    await saveUserHiddenModels([]);
    setAllModels((prev) => prev.map((m) => ({ ...m, isHidden: false })));
    await onModelsUpdated();
    notifySaved('All models visible');
  };

  const editingAgent =
    editingAgentId && editingAgentId !== 'new'
      ? agents.find((a) => a.id === editingAgentId) ?? null
      : null;

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={onRequestBackdropClose}
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-0 backdrop-blur-sm sm:items-center sm:p-4"
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.96, y: 10 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 8 }}
            transition={{ type: 'spring', stiffness: 420, damping: 34 }}
            onClick={(e) => e.stopPropagation()}
            className="flex max-h-[90dvh] w-full max-w-2xl flex-col overflow-hidden rounded-t-2xl border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] text-[var(--cgpt-text)] shadow-2xl sm:rounded-2xl"
          >
            {/* Header */}
            <div className="flex shrink-0 items-center justify-between border-b border-[var(--cgpt-border)] px-5 py-3.5">
              <div className="flex items-center gap-2">
                <Settings className="h-4 w-4 text-[var(--cgpt-text-secondary)]" />
                <h2 className="text-[15px] font-semibold">Settings</h2>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close Settings"
                className={ADMIN_BTN.icon}
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Segmented Tab Bar */}
            <LayoutGroup id="userSettingsTabsGroup">
              <div className="flex shrink-0 gap-1 overflow-x-auto border-b border-[var(--cgpt-border)] bg-[var(--cgpt-sidebar)] px-4 py-2">
                {tabs.map((t) => {
                  const Icon = t.icon;
                  const active = tab === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setTab(t.id)}
                      className={`relative inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-3 text-xs font-medium transition-colors ${
                        active
                          ? 'text-[var(--cgpt-bg)]'
                          : 'text-[var(--cgpt-text-secondary)] hover:bg-[var(--cgpt-surface-hover)] hover:text-[var(--cgpt-text)]'
                      }`}
                    >
                      {active && (
                        <motion.span
                          layoutId="userSettingsTabPill"
                          transition={{ type: 'spring', stiffness: 450, damping: 34 }}
                          className="absolute inset-0 rounded-lg bg-[var(--cgpt-text)]"
                        />
                      )}
                      <Icon className="relative z-10 h-3.5 w-3.5" />
                      <span className="relative z-10">{t.label}</span>
                      {typeof t.badge === 'number' && (
                        <span
                          className={`relative z-10 rounded-md px-1.5 py-0.5 text-[10px] font-medium ${
                            active
                              ? 'bg-[var(--cgpt-bg)]/15 text-[var(--cgpt-bg)]'
                              : 'bg-[var(--cgpt-surface)] text-[var(--cgpt-text-muted)]'
                          }`}
                        >
                          {t.badge}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </LayoutGroup>

            {/* Body */}
            <div className="min-h-0 flex-1 overflow-y-auto p-5 text-xs">
              <AnimatePresence mode="wait" initial={false}>
                <motion.div
                  key={tab}
                  initial={{ opacity: 0, y: 4 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -4 }}
                  transition={{ type: 'spring', stiffness: 420, damping: 34 }}
                  className="space-y-4"
                >
                  {tab === 'general' && (
                    <>
                      <div className={`${ADMIN_CARD} flex items-center justify-between`}>
                        <div>
                          <div className="font-medium text-[var(--cgpt-text)]">Account</div>
                          <div className="mt-0.5 text-[11px] text-[var(--cgpt-text-muted)]">
                            {user.username} • {user.email}
                          </div>
                        </div>
                        <span className={`${ADMIN_BADGE.neutral} capitalize`}>{user.role}</span>
                      </div>

                      <div className={`${ADMIN_CARD} flex items-center justify-between`}>
                        <div>
                          <div className="font-medium text-[var(--cgpt-text)]">Appearance</div>
                          <div className="mt-0.5 text-[11px] text-[var(--cgpt-text-muted)]">
                            Switch between dark and light theme
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={onToggleDarkMode}
                          className={ADMIN_BTN.secondary}
                        >
                          {darkMode ? (
                            <Sun className="h-3.5 w-3.5" />
                          ) : (
                            <Moon className="h-3.5 w-3.5" />
                          )}
                          <span>{darkMode ? 'Dark' : 'Light'}</span>
                        </button>
                      </div>

                      <div className={`${ADMIN_CARD} space-y-2`}>
                        <div className="font-medium text-[var(--cgpt-text)]">
                          Tool Permission Policy
                        </div>
                        <ThemedSelect<PermissionPolicy>
                          size="sm"
                          value={permissionPolicy}
                          onChange={onChangePermissionPolicy}
                          options={[
                            {
                              value: 'ask',
                              label: 'Ask',
                              description: 'Prompt before running tools or edits',
                            },
                            {
                              value: 'auto-read',
                              label: 'Auto reads',
                              description: 'Allow reads; ask for writes',
                            },
                            {
                              value: 'auto-all',
                              label: 'Auto all',
                              description: 'Auto-approve tool requests',
                            },
                          ]}
                        />
                      </div>
                    </>
                  )}

                  {tab === 'agents' && (
                    <div className="space-y-4">
                      <div className={`${ADMIN_CARD} flex flex-wrap items-center justify-between gap-3`}>
                        <div>
                          <h3 className="text-xs font-semibold text-[var(--cgpt-text)]">
                            Your Personal Agents ({agents.length})
                          </h3>
                          <p className="mt-0.5 text-[11px] text-[var(--cgpt-text-muted)]">
                            Build private agents with custom system prompts, base models, reasoning levels, tool permissions, and attached files. They appear under &ldquo;Your Agents&rdquo; in the model picker.
                          </p>
                        </div>
                        {(customAgentsEnabled || user.role === 'admin') && (
                          <button
                            type="button"
                            onClick={() =>
                              setEditingAgentId(editingAgentId === 'new' ? null : 'new')
                            }
                            className={ADMIN_BTN.primary}
                          >
                            <Plus className="h-3.5 w-3.5" />
                            New Agent
                          </button>
                        )}
                      </div>

                      {!customAgentsEnabled && user.role !== 'admin' && (
                        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-300">
                          Personal custom agents are currently disabled by an administrator.
                        </div>
                      )}

                      {editingAgentId && (
                        <AgentEditorForm
                          key={editingAgentId}
                          initialAgent={editingAgent}
                          baseModels={baseModels}
                          mcpOptions={mcpOptionsForAgents}
                          isAdmin={false}
                          onSave={(payload) => saveUserAgent(payload)}
                          onUploadFile={(agentId, file) => uploadUserAgentFile(agentId, file)}
                          onDeleteFile={(agentId, fileId) => deleteUserAgentFile(agentId, fileId)}
                          onCancel={() => setEditingAgentId(null)}
                          onChanged={async () => {
                            await loadData();
                            await onModelsUpdated();
                          }}
                        />
                      )}

                      {agents.length === 0 ? (
                        <div
                          className={`${ADMIN_CARD} py-10 text-center text-xs text-[var(--cgpt-text-muted)]`}
                        >
                          <Bot className="mx-auto mb-2 h-6 w-6 opacity-50" />
                          No personal agents yet. Create one to customize prompts, tools, and files.
                        </div>
                      ) : (
                        <div className="space-y-2.5">
                          {agents.map((ag) => (
                            <div
                              key={ag.id}
                              className={`${ADMIN_CARD} flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between`}
                            >
                              <div className="flex min-w-0 items-start gap-2.5">
                                <ModelIcon
                                  iconKey={ag.iconKey}
                                  className="mt-0.5 h-5 w-5 shrink-0"
                                />
                                <div className="min-w-0">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <span className="truncate text-xs font-semibold text-[var(--cgpt-text)]">
                                      {ag.name}
                                    </span>
                                    {!ag.enabled && (
                                      <span className={ADMIN_BADGE.neutral}>Disabled</span>
                                    )}
                                    {ag.baseModelDisplayName && (
                                      <span className={ADMIN_BADGE.neutral}>
                                        {ag.baseModelDisplayName}
                                      </span>
                                    )}
                                    {ag.defaultThinkingLevel && (
                                      <span className={ADMIN_BADGE.info}>
                                        {ag.defaultThinkingLevel === 'xhigh'
                                          ? 'XHigh'
                                          : ag.defaultThinkingLevel}
                                      </span>
                                    )}
                                    {(ag.files?.length ?? 0) > 0 && (
                                      <span className={ADMIN_BADGE.neutral}>
                                        <FileText className="h-3 w-3" />
                                        {ag.files!.length}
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
                                  onClick={() =>
                                    setEditingAgentId(editingAgentId === ag.id ? null : ag.id)
                                  }
                                  className={ADMIN_BTN.secondary}
                                >
                                  <Pencil className="h-3.5 w-3.5" />
                                  Edit
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setConfirmAction({
                                      title: 'Delete personal agent?',
                                      description: `Delete "${ag.name}" and its attached files?`,
                                      label: 'Delete',
                                      run: async () => {
                                        await deleteUserAgent(ag.id);
                                        if (editingAgentId === ag.id) setEditingAgentId(null);
                                        await loadData();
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
                  )}

                  {tab === 'mcp' && (
                    <div className="space-y-4">
                      <div className={ADMIN_CARD}>
                        <h3 className="text-xs font-semibold text-[var(--cgpt-text)]">
                          Custom MCP Servers ({mcpServers.length})
                        </h3>
                        <p className="mt-0.5 text-[11px] text-[var(--cgpt-text-muted)]">
                          Enable or authenticate external MCP tool servers for your chats and custom agents.
                        </p>
                      </div>

                      {!customMcpEnabled && (
                        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-300">
                          Custom MCP servers are currently disabled by an administrator.
                        </div>
                      )}

                      {mcpError && (
                        <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-400">
                          {mcpError}
                        </div>
                      )}

                      {oauthFlow && (
                        <div className={`${ADMIN_CARD} space-y-3 border-sky-500/35`}>
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <KeyRound className="h-4 w-4 text-sky-400" />
                              <div>
                                <div className="text-xs font-semibold text-[var(--cgpt-text)]">
                                  Connect {oauthFlow.serverName}
                                </div>
                                <div className="text-[11px] text-[var(--cgpt-text-muted)]">
                                  Status: {oauthFlow.phase}
                                  {oauthFlow.message ? ` · ${oauthFlow.message}` : ''}
                                </div>
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => setOauthFlow(null)}
                              className={ADMIN_BTN.icon}
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </div>

                          {oauthFlow.authorizationUrl && oauthFlow.phase !== 'completed' && (
                            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] p-2.5">
                              <span className="truncate font-mono text-[11px] text-[var(--cgpt-text-secondary)]">
                                {(() => {
                                  try {
                                    const u = new URL(oauthFlow.authorizationUrl);
                                    return `${u.origin}${u.pathname}`;
                                  } catch {
                                    return 'OAuth Authorization URL';
                                  }
                                })()}
                              </span>
                              <a
                                href={oauthFlow.authorizationUrl}
                                target="_blank"
                                rel="noreferrer"
                                className={ADMIN_BTN.primary}
                              >
                                <ExternalLink className="h-3.5 w-3.5" />
                                Open Sign-In
                              </a>
                            </div>
                          )}

                          {oauthFlow.phase === 'completed' ? (
                            <div className="flex items-center gap-2 rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-400">
                              <CheckCircle2 className="h-4 w-4 shrink-0" />
                              <span>Authenticated and ready to use in your chats.</span>
                            </div>
                          ) : (
                            <form onSubmit={handleCompleteOAuth} className="space-y-2">
                              <label className="block text-[11px] text-[var(--cgpt-text-secondary)]">
                                If automatic redirect doesn&apos;t finish, paste the callback URL or authorization code:
                              </label>
                              <div className="flex gap-2">
                                <input
                                  value={oauthCallbackInput}
                                  onChange={(e) => setOauthCallbackInput(e.target.value)}
                                  placeholder="https://.../api/mcp/oauth/callback?code=... or code"
                                  className={`${ADMIN_INPUT} flex-1 font-mono`}
                                />
                                <button
                                  type="submit"
                                  disabled={oauthBusy || !oauthCallbackInput.trim()}
                                  className={ADMIN_BTN.primary}
                                >
                                  {oauthBusy ? (
                                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                  ) : (
                                    'Complete'
                                  )}
                                </button>
                              </div>
                            </form>
                          )}
                        </div>
                      )}

                      {mcpServers.length === 0 ? (
                        <div
                          className={`${ADMIN_CARD} py-10 text-center text-xs text-[var(--cgpt-text-muted)]`}
                        >
                          <Plug className="mx-auto mb-2 h-6 w-6 opacity-50" />
                          No custom MCP servers have been enabled by an administrator yet.
                        </div>
                      ) : (
                        <div className="space-y-2.5">
                          {mcpServers.map((srv) => {
                            const isEnabledForUser = !srv.userDisabled;
                            const isNeedsAuth =
                              srv.authMode === 'user_credentials' || srv.authMode === 'user_oauth';
                            const isConnected =
                              srv.userStatus === 'connected' || srv.userStatus === 'ready_shared';

                            return (
                              <div key={srv.id} className={`${ADMIN_CARD} space-y-3`}>
                                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                                  <div className="min-w-0 flex-1 space-y-1">
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      {srv.transport === 'stdio' ? (
                                        <Terminal className="h-3.5 w-3.5 shrink-0 text-[var(--cgpt-text-secondary)]" />
                                      ) : (
                                        <Globe className="h-3.5 w-3.5 shrink-0 text-[var(--cgpt-text-secondary)]" />
                                      )}
                                      <span className="text-xs font-semibold text-[var(--cgpt-text)]">
                                        {srv.name}
                                      </span>
                                      <span
                                        className={
                                          srv.userStatus === 'ready_shared' ||
                                          srv.userStatus === 'connected'
                                            ? ADMIN_BADGE.success
                                            : srv.userStatus === 'needs_setup'
                                              ? ADMIN_BADGE.warning
                                              : ADMIN_BADGE.danger
                                        }
                                      >
                                        {srv.userStatus === 'ready_shared'
                                          ? 'Pre-Authenticated'
                                          : srv.userStatus === 'connected'
                                            ? srv.accountLabel
                                              ? `Connected (${srv.accountLabel})`
                                              : 'Connected'
                                            : srv.userStatus === 'needs_setup'
                                              ? 'Setup Required'
                                              : srv.userStatus === 'expired'
                                                ? 'Expired'
                                                : 'Error'}
                                      </span>
                                      {srv.tools.length > 0 && (
                                        <span className={ADMIN_BADGE.neutral}>
                                          {srv.tools.length} tool{srv.tools.length === 1 ? '' : 's'}
                                        </span>
                                      )}
                                    </div>
                                    {srv.description && (
                                      <p className="text-[11px] text-[var(--cgpt-text-muted)]">
                                        {srv.description}
                                      </p>
                                    )}
                                  </div>

                                  <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                                    {srv.authMode === 'user_credentials' && (
                                      <button
                                        type="button"
                                        onClick={() => handleOpenCredSetup(srv)}
                                        className={
                                          srv.userStatus === 'needs_setup'
                                            ? ADMIN_BTN.primary
                                            : ADMIN_BTN.secondary
                                        }
                                      >
                                        <KeyRound className="h-3.5 w-3.5" />
                                        {srv.userStatus === 'connected' ? 'Update Keys' : 'Setup'}
                                      </button>
                                    )}
                                    {srv.authMode === 'user_oauth' && (
                                      <button
                                        type="button"
                                        disabled={oauthBusy}
                                        onClick={() => handleStartOAuth(srv)}
                                        className={
                                          srv.userStatus === 'connected'
                                            ? ADMIN_BTN.secondary
                                            : ADMIN_BTN.primary
                                        }
                                      >
                                        <ExternalLink className="h-3.5 w-3.5" />
                                        {srv.userStatus === 'connected' ? 'Reconnect' : 'Sign In'}
                                      </button>
                                    )}
                                    {isNeedsAuth && isConnected && (
                                      <button
                                        type="button"
                                        onClick={async () => {
                                          const next = await disconnectUserMcpServer(srv.id);
                                          setMcpServers(next);
                                          notifySaved(`Disconnected ${srv.name}`);
                                        }}
                                        className={ADMIN_BTN.iconDanger}
                                        title="Disconnect credentials"
                                      >
                                        <Unplug className="h-3.5 w-3.5" />
                                      </button>
                                    )}
                                  </div>
                                </div>

                                <AdminSwitch
                                  checked={isEnabledForUser}
                                  onChange={async (checked) => {
                                    const next = await toggleUserMcpServer(srv.id, checked);
                                    setMcpServers(next);
                                    notifySaved(
                                      `${srv.name} ${checked ? 'enabled' : 'disabled'}`
                                    );
                                  }}
                                  label="Active in new & resumed sessions"
                                  description="Agents can also override this per agent"
                                />

                                {credSetupServerId === srv.id && (
                                  <form
                                    onSubmit={(e) => handleSaveCreds(srv, e)}
                                    className="space-y-2.5 rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)]/60 p-3"
                                  >
                                    <label className="block text-[11px] font-medium text-[var(--cgpt-text-secondary)]">
                                      Connection Label (optional)
                                      <input
                                        value={credLabel}
                                        onChange={(e) => setCredLabel(e.target.value)}
                                        placeholder="e.g. Work Account"
                                        className={`${ADMIN_INPUT} mt-1`}
                                      />
                                    </label>
                                    {(srv.credentialFields.length > 0
                                      ? srv.credentialFields
                                      : [
                                          {
                                            key: 'bearerToken',
                                            label: 'API Key / Bearer Token',
                                            target: 'bearer' as const,
                                            secret: true,
                                            placeholder: 'Paste your token',
                                            required: true,
                                          },
                                        ]
                                    ).map((field) => (
                                      <label
                                        key={field.key}
                                        className="block text-[11px] font-medium text-[var(--cgpt-text-secondary)]"
                                      >
                                        {field.label}
                                        {field.required ? ' *' : ''}
                                        <input
                                          type={field.secret ? 'password' : 'text'}
                                          autoComplete={field.secret ? 'new-password' : 'off'}
                                          data-lpignore="true"
                                          data-1p-ignore="true"
                                          required={field.required}
                                          value={credValues[field.key] ?? ''}
                                          onChange={(e) =>
                                            setCredValues((prev) => ({
                                              ...prev,
                                              [field.key]: e.target.value,
                                            }))
                                          }
                                          placeholder={field.placeholder || ''}
                                          className={`${ADMIN_INPUT} mt-1 font-mono`}
                                        />
                                      </label>
                                    ))}
                                    <div className="flex justify-end gap-2">
                                      <button
                                        type="button"
                                        onClick={() => setCredSetupServerId(null)}
                                        className={ADMIN_BTN.secondary}
                                      >
                                        Cancel
                                      </button>
                                      <button
                                        type="submit"
                                        disabled={credBusy}
                                        className={ADMIN_BTN.primary}
                                      >
                                        {credBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                                        Save Credentials
                                      </button>
                                    </div>
                                  </form>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}

                  {tab === 'models' && (
                    <div className="space-y-4">
                      <div className={`${ADMIN_CARD} flex flex-wrap items-center justify-between gap-2`}>
                        <div>
                          <h3 className="text-xs font-semibold text-[var(--cgpt-text)]">
                            Model &amp; Agent Visibility
                          </h3>
                          <p className="mt-0.5 text-[11px] text-[var(--cgpt-text-muted)]">
                            Hide models or agents you do not use from your model selector.
                          </p>
                        </div>
                        {hiddenCount > 0 && (
                          <button
                            type="button"
                            onClick={handleShowAllModels}
                            className={ADMIN_BTN.secondary}
                          >
                            <Eye className="h-3.5 w-3.5" />
                            Show All ({hiddenCount} hidden)
                          </button>
                        )}
                      </div>

                      <div className="relative">
                        <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[var(--cgpt-text-muted)]" />
                        <input
                          value={modelSearch}
                          onChange={(e) => setModelSearch(e.target.value)}
                          placeholder="Filter models or agents..."
                          className={`${ADMIN_INPUT} pl-8`}
                        />
                      </div>

                      <div className="space-y-1.5">
                        {filteredVisibilityModels.map((entry) => {
                          const group = resolveModelProviderGroup(entry);
                          const isHidden = Boolean(entry.isHidden);
                          return (
                            <div
                              key={entry.id}
                              className="flex items-center justify-between gap-3 rounded-xl border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]/25 px-3 py-2"
                            >
                              <div className="flex min-w-0 items-center gap-2.5">
                                <ModelIcon
                                  iconKey={entry.iconKey}
                                  className={`h-4 w-4 shrink-0 ${isHidden ? 'opacity-40' : ''}`}
                                />
                                <div className="min-w-0">
                                  <div className="flex items-center gap-1.5">
                                    <span
                                      className={`truncate text-xs font-medium ${
                                        isHidden
                                          ? 'text-[var(--cgpt-text-muted)] line-through'
                                          : 'text-[var(--cgpt-text)]'
                                      }`}
                                    >
                                      {entry.displayName}
                                    </span>
                                    <span className={ADMIN_BADGE.neutral}>{group.label}</span>
                                  </div>
                                </div>
                              </div>

                              <button
                                type="button"
                                disabled={visibilityBusyId === entry.id}
                                onClick={() => handleToggleHidden(entry)}
                                className={isHidden ? ADMIN_BTN.secondary : ADMIN_BTN.icon}
                                title={isHidden ? 'Show in model picker' : 'Hide from model picker'}
                              >
                                {isHidden ? (
                                  <>
                                    <Eye className="h-3.5 w-3.5" />
                                    <span>Show</span>
                                  </>
                                ) : (
                                  <EyeOff className="h-3.5 w-3.5" />
                                )}
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </motion.div>
              </AnimatePresence>
            </div>
          </motion.div>

          <ConfirmDialog
            open={Boolean(confirmAction)}
            title={confirmAction?.title || ''}
            description={confirmAction?.description || ''}
            confirmLabel={confirmAction?.label || 'Confirm'}
            destructive
            onCancel={() => setConfirmAction(null)}
            onConfirm={async () => {
              const fn = confirmAction?.run;
              setConfirmAction(null);
              if (fn) await fn();
            }}
          />
        </motion.div>
      )}
    </AnimatePresence>
  );
}
