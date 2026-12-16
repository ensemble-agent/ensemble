import { useCallback, useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Box,
  Cpu,
  KeyRound,
  Loader2,
  Network,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  ScanSearch,
  ShieldCheck,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import type {
  ManagedContainerInfo,
  ModelEntry,
  ModelIconKey,
  PortForward,
  ProviderAccount,
  ProviderConfig,
  ProviderKind,
  SiteSettings,
  UserPublic,
  UserRole,
} from '../../shared/types';
import {
  adminDeleteAccount,
  adminDeleteForward,
  adminDeleteModel,
  adminDeleteProvider,
  adminFetchAccounts,
  adminFetchContainers,
  adminFetchForwards,
  adminFetchModels,
  adminFetchProviders,
  adminFetchSettings,
  adminFetchUsers,
  adminRemoveContainer,
  adminResetAccount,
  adminSaveAccount,
  adminSaveModel,
  adminSaveProvider,
  adminScanProviderModels,
  adminStopContainer,
  adminUpdateSettings,
  adminUpdateUserRole,
  previewFormattedModelName,
  previewModelIcon,
} from '../lib/api';
import { ModelIcon } from './ModelIcon';
import { ThemedSelect } from './ThemedSelect';
import { ConfirmDialog } from './ConfirmDialog';

type AdminTab = 'providers' | 'accounts' | 'containers' | 'forwards' | 'users';

interface AdminPanelProps {
  open: boolean;
  onClose: () => void;
  onModelsUpdated: () => Promise<void>;
  onSettingsUpdated: () => Promise<void>;
}

export function AdminPanel({
  open,
  onClose,
  onModelsUpdated,
  onSettingsUpdated,
}: AdminPanelProps) {
  const [tab, setTab] = useState<AdminTab>('providers');
  const [providers, setProviders] = useState<ProviderConfig[]>([]);
  const [models, setModels] = useState<ModelEntry[]>([]);
  const [accounts, setAccounts] = useState<ProviderAccount[]>([]);
  const [containers, setContainers] = useState<ManagedContainerInfo[]>([]);
  const [forwards, setForwards] = useState<PortForward[]>([]);
  const [users, setUsers] = useState<UserPublic[]>([]);
  const [settings, setSettings] = useState<SiteSettings | null>(null);

  const [selectedProviderId, setSelectedProviderId] = useState('ensemble-sandbox');
  const [creatingProvider, setCreatingProvider] = useState(false);

  // Provider form
  const [pName, setPName] = useState('');
  const [pKind, setPKind] = useState<ProviderKind>('acp');
  const [pDesc, setPDesc] = useState('');
  const [pCmd, setPCmd] = useState('');
  const [pArgs, setPArgs] = useState('');
  const [pBaseUrl, setPBaseUrl] = useState('');
  const [pAutoScan, setPAutoScan] = useState(true);
  const [pDelaySec, setPDelaySec] = useState(20);
  const [pEnabled, setPEnabled] = useState(true);

  // Add model form
  const [rawModelId, setRawModelId] = useState('');
  const [customDisplayName, setCustomDisplayName] = useState('');
  const [customIconKey, setCustomIconKey] = useState<ModelIconKey | 'auto'>('auto');
  const [scanning, setScanning] = useState(false);
  const [scanFeedback, setScanFeedback] = useState<string | null>(null);

  // Add account form
  const [accLabel, setAccLabel] = useState('');
  const [accPriority, setAccPriority] = useState(1);
  const [accApiKey, setAccApiKey] = useState('');
  const [accEnvText, setAccEnvText] = useState('');

  // Confirmations
  const [confirmAction, setConfirmAction] = useState<{
    title: string;
    description: string;
    label: string;
    run: () => Promise<void>;
  } | null>(null);

  const loadAll = useCallback(async () => {
    const [p, m, a, c, f, u, s] = await Promise.all([
      adminFetchProviders(),
      adminFetchModels(),
      adminFetchAccounts(),
      adminFetchContainers(),
      adminFetchForwards(),
      adminFetchUsers(),
      adminFetchSettings(),
    ]);
    setProviders(p);
    setModels(m);
    setAccounts(a);
    setContainers(c);
    setForwards(f);
    setUsers(u);
    setSettings(s);
  }, []);

  useEffect(() => {
    if (open) loadAll().catch(() => {});
  }, [open, loadAll]);

  const currentProvider = creatingProvider
    ? null
    : providers.find((p) => p.id === selectedProviderId) ?? providers[0];

  useEffect(() => {
    if (!creatingProvider && currentProvider) {
      setPName(currentProvider.name);
      setPKind(currentProvider.kind);
      setPDesc(currentProvider.description);
      setPCmd(currentProvider.command ?? '');
      setPArgs((currentProvider.args ?? []).join(' '));
      setPBaseUrl(currentProvider.baseUrl ?? '');
      setPAutoScan(currentProvider.autoScanModels);
      setPDelaySec(currentProvider.rateLimitSwitchDelaySeconds);
      setPEnabled(currentProvider.enabled);
    }
  }, [creatingProvider, currentProvider?.id, currentProvider?.updatedAt]);

  const startNewProvider = () => {
    setCreatingProvider(true);
    setPName('Custom ACP Provider');
    setPKind('acp');
    setPDesc('Official ACP harness provider');
    setPCmd('');
    setPArgs('');
    setPBaseUrl('');
    setPAutoScan(true);
    setPDelaySec(20);
    setPEnabled(true);
  };

  const handleSaveProvider = async () => {
    const saved = await adminSaveProvider({
      id: creatingProvider ? undefined : currentProvider?.id,
      name: pName.trim() || 'Provider',
      kind: pKind,
      description: pDesc,
      command: pKind === 'acp' ? pCmd.trim() : undefined,
      args: pKind === 'acp' ? pArgs.split(/\s+/).filter(Boolean) : undefined,
      baseUrl: pKind !== 'acp' ? pBaseUrl.trim() : undefined,
      autoScanModels: pAutoScan,
      rateLimitSwitchDelaySeconds: Number(pDelaySec) || 20,
      enabled: pEnabled,
    });
    setCreatingProvider(false);
    setSelectedProviderId(saved.id);
    await loadAll();
    await onModelsUpdated();
  };

  const handleScanModels = async () => {
    if (!currentProvider) return;
    setScanning(true);
    setScanFeedback(null);
    try {
      const res = await adminScanProviderModels(currentProvider.id);
      if (res.error) {
        setScanFeedback(`Scan note: ${res.error}`);
      } else {
        setScanFeedback(`Scanned ${res.added.length} model(s) and updated display names/icons.`);
      }
      await loadAll();
      await onModelsUpdated();
    } finally {
      setScanning(false);
    }
  };

  const handleAddModel = async () => {
    if (!currentProvider || !rawModelId.trim()) return;
    await adminSaveModel({
      rawModelId: rawModelId.trim(),
      providerId: currentProvider.id,
      displayName: customDisplayName.trim() || undefined,
      iconKey: customIconKey === 'auto' ? undefined : customIconKey,
      source: 'manual',
      enabled: true,
    });
    setRawModelId('');
    setCustomDisplayName('');
    setCustomIconKey('auto');
    await loadAll();
    await onModelsUpdated();
  };

  const handleAddAccount = async () => {
    if (!currentProvider || !accLabel.trim()) return;
    const env: Record<string, string> = {};
    for (const line of accEnvText.split('\n')) {
      const eq = line.indexOf('=');
      if (eq > 0) {
        env[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
      }
    }
    await adminSaveAccount({
      providerId: currentProvider.id,
      label: accLabel.trim(),
      priority: Number(accPriority) || 1,
      apiKey: accApiKey.trim() || undefined,
      env: Object.keys(env).length > 0 ? env : undefined,
    });
    setAccLabel('');
    setAccPriority((p) => p + 1);
    setAccApiKey('');
    setAccEnvText('');
    await loadAll();
  };

  const handleSaveSettings = async (patch: Partial<SiteSettings>) => {
    const updated = await adminUpdateSettings(patch);
    setSettings(updated);
    await onSettingsUpdated();
  };

  const tabs: Array<{ id: AdminTab; label: string; icon: typeof Cpu }> = [
    { id: 'providers', label: 'Providers & Models', icon: Cpu },
    { id: 'accounts', label: 'Accounts & Limits', icon: KeyRound },
    { id: 'containers', label: 'Containers & Retention', icon: Box },
    { id: 'forwards', label: 'Port Forwarding', icon: Network },
    { id: 'users', label: 'Users & Security', icon: Users },
  ];

  const previewName = customDisplayName.trim() || previewFormattedModelName(rawModelId);
  const previewIcon = customIconKey === 'auto' ? previewModelIcon(rawModelId) : customIconKey;

  const providerModels = models.filter((m) => m.providerId === currentProvider?.id);
  const providerAccounts = accounts.filter((a) => a.providerId === currentProvider?.id);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-0 backdrop-blur-sm sm:items-center sm:p-4"
          onClick={onClose}
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.96, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 8 }}
            transition={{ type: 'spring', stiffness: 420, damping: 34 }}
            onClick={(e) => e.stopPropagation()}
            className="flex h-[94dvh] w-full max-w-5xl flex-col overflow-hidden rounded-t-2xl border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] text-[var(--cgpt-text)] shadow-2xl sm:h-[86vh] sm:rounded-2xl"
          >
            {/* Header */}
            <div className="flex items-center justify-between border-b border-[var(--cgpt-border)] px-4 py-3.5 sm:px-6">
              <div className="flex items-center gap-2.5">
                <ShieldCheck className="h-5 w-5 text-emerald-500" />
                <div>
                  <h2 className="text-[15px] font-semibold">Admin Panel</h2>
                  <p className="text-[11.5px] text-[var(--cgpt-text-muted)]">
                    Configure ACP providers, model scanning, account rotation, container retention & port forwarding
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close Admin Panel"
                className="rounded-xl p-2 text-[var(--cgpt-text-secondary)] hover:bg-[var(--cgpt-surface)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Horizontal scrollable Admin Tab bar */}
            <div className="flex shrink-0 gap-1 overflow-x-auto border-b border-[var(--cgpt-border)] bg-[var(--cgpt-sidebar)] px-3 py-2 sm:px-5">
              {tabs.map((t) => {
                const Icon = t.icon;
                const active = tab === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setTab(t.id)}
                    className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-medium transition ${
                      active
                        ? 'bg-[var(--cgpt-text)] text-[var(--cgpt-bg)]'
                        : 'text-[var(--cgpt-text-secondary)] hover:bg-[var(--cgpt-surface-hover)] hover:text-[var(--cgpt-text)]'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    <span>{t.label}</span>
                  </button>
                );
              })}
            </div>

            {/* Body */}
            <div className="flex-1 overflow-y-auto p-4 sm:p-6">
              {(tab === 'providers' || tab === 'accounts') && (
                <div className="mb-5 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]/45 p-3">
                  <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                    <span className="text-xs font-semibold text-[var(--cgpt-text-secondary)]">
                      Provider:
                    </span>
                    <div className="w-64 max-w-full">
                      <ThemedSelect
                        value={creatingProvider ? '__new__' : currentProvider?.id || ''}
                        onChange={(val) => {
                          if (val === '__new__') startNewProvider();
                          else {
                            setCreatingProvider(false);
                            setSelectedProviderId(val);
                          }
                        }}
                        options={[
                          ...providers.map((p) => ({
                            value: p.id,
                            label: `${p.name}${p.enabled ? '' : ' (Disabled)'}`,
                            description: p.kind === 'acp' ? `${p.command ?? ''} ${(p.args ?? []).join(' ')}` : p.baseUrl,
                          })),
                        ]}
                      />
                    </div>
                  </div>
                  {tab === 'providers' && (
                    <button
                      type="button"
                      onClick={startNewProvider}
                      className="inline-flex items-center gap-1.5 rounded-full bg-[var(--cgpt-text)] px-3.5 py-1.5 text-xs font-semibold text-[var(--cgpt-bg)] hover:opacity-85"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      New Provider
                    </button>
                  )}
                </div>
              )}

              {/* TAB 1: PROVIDERS & MODELS */}
              {tab === 'providers' && (
                <div className="space-y-6">
                  <div className="rounded-2xl border border-[var(--cgpt-border)] p-4">
                    <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                      <div>
                        <label className="mb-1 block text-xs font-medium text-[var(--cgpt-text-secondary)]">
                          Provider Name
                        </label>
                        <input
                          value={pName}
                          onChange={(e) => setPName(e.target.value)}
                          className="w-full rounded-xl border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-3 py-2 text-xs outline-none"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-medium text-[var(--cgpt-text-secondary)]">
                          Kind
                        </label>
                        <ThemedSelect<ProviderKind>
                          value={pKind}
                          disabled={!creatingProvider}
                          onChange={setPKind}
                          options={[
                            { value: 'acp', label: 'Official ACP Harness (stdio)' },
                            { value: 'openai-compatible', label: 'OpenAI-Compatible / Ollama / LiteLLM' },
                            { value: 'anthropic', label: 'Anthropic Messages API' },
                          ]}
                        />
                      </div>

                      {pKind === 'acp' ? (
                        <>
                          <div>
                            <label className="mb-1 block text-xs font-medium text-[var(--cgpt-text-secondary)]">
                              Command (e.g. agy, opencode, npx)
                            </label>
                            <input
                              value={pCmd}
                              onChange={(e) => setPCmd(e.target.value)}
                              className="w-full rounded-xl border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-3 py-2 font-mono text-xs outline-none"
                            />
                          </div>
                          <div>
                            <label className="mb-1 block text-xs font-medium text-[var(--cgpt-text-secondary)]">
                              Arguments
                            </label>
                            <input
                              value={pArgs}
                              onChange={(e) => setPArgs(e.target.value)}
                              className="w-full rounded-xl border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-3 py-2 font-mono text-xs outline-none"
                            />
                          </div>
                        </>
                      ) : (
                        <div className="sm:col-span-2">
                          <label className="mb-1 block text-xs font-medium text-[var(--cgpt-text-secondary)]">
                            Base URL
                          </label>
                          <input
                            value={pBaseUrl}
                            onChange={(e) => setPBaseUrl(e.target.value)}
                            className="w-full rounded-xl border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-3 py-2 font-mono text-xs outline-none"
                          />
                        </div>
                      )}
                    </div>

                    <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
                      <div className="flex flex-wrap items-center gap-4 text-xs">
                        <label className="inline-flex cursor-pointer items-center gap-2">
                          <input
                            type="checkbox"
                            checked={pEnabled}
                            onChange={(e) => setPEnabled(e.target.checked)}
                            className="h-4 w-4 rounded"
                          />
                          <span>Provider Enabled</span>
                        </label>
                        <label className="inline-flex cursor-pointer items-center gap-2">
                          <input
                            type="checkbox"
                            checked={pAutoScan}
                            onChange={(e) => setPAutoScan(e.target.checked)}
                            className="h-4 w-4 rounded"
                          />
                          <span>Auto-Scan New Models</span>
                        </label>
                      </div>

                      <div className="flex items-center gap-2">
                        {!creatingProvider && currentProvider && !currentProvider.builtIn && (
                          <button
                            type="button"
                            onClick={() =>
                              setConfirmAction({
                                title: 'Delete provider?',
                                description: `Delete "${currentProvider.name}" and its assigned models?`,
                                label: 'Delete',
                                run: async () => {
                                  await adminDeleteProvider(currentProvider.id);
                                  setSelectedProviderId('ensemble-sandbox');
                                  await loadAll();
                                  await onModelsUpdated();
                                },
                              })
                            }
                            className="rounded-full px-3 py-1.5 text-xs text-rose-400 hover:bg-rose-500/10"
                          >
                            Delete
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={handleSaveProvider}
                          className="inline-flex items-center gap-1.5 rounded-full bg-[var(--cgpt-text)] px-4 py-1.5 text-xs font-semibold text-[var(--cgpt-bg)] hover:opacity-85"
                        >
                          <Save className="h-3.5 w-3.5" />
                          Save Provider
                        </button>
                      </div>
                    </div>
                  </div>

                  {!creatingProvider && currentProvider && (
                    <div className="rounded-2xl border border-[var(--cgpt-border)] p-4">
                      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <h3 className="text-sm font-semibold">
                            Assigned Models ({providerModels.length})
                          </h3>
                          <p className="text-[11.5px] text-[var(--cgpt-text-muted)]">
                            Users only see the formatted model names & icons below — never raw harness IDs.
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={handleScanModels}
                          disabled={scanning}
                          className="inline-flex items-center gap-1.5 rounded-full border border-[var(--cgpt-border)] px-3.5 py-1.5 text-xs font-medium hover:bg-[var(--cgpt-surface)]"
                        >
                          {scanning ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <ScanSearch className="h-3.5 w-3.5" />
                          )}
                          Scan Models Now
                        </button>
                      </div>

                      {scanFeedback && (
                        <div className="mb-3 rounded-xl bg-[var(--cgpt-surface)] px-3 py-2 text-xs text-[var(--cgpt-text-secondary)]">
                          {scanFeedback}
                        </div>
                      )}

                      {/* Add model row with live formatted preview */}
                      <div className="mb-4 rounded-xl border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]/40 p-3">
                        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                          <input
                            value={rawModelId}
                            onChange={(e) => setRawModelId(e.target.value)}
                            placeholder="Model ID (e.g. gemini-4-hydrogen)"
                            className="rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-2.5 py-2 font-mono text-xs outline-none"
                          />
                          <input
                            value={customDisplayName}
                            onChange={(e) => setCustomDisplayName(e.target.value)}
                            placeholder={previewName || 'Auto-formatted display name'}
                            className="rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-2.5 py-2 text-xs outline-none"
                          />
                          <div className="flex gap-2">
                            <ThemedSelect
                              value={customIconKey}
                              onChange={(v) => setCustomIconKey(v as ModelIconKey | 'auto')}
                              options={[
                                { value: 'auto', label: `Auto Icon (${previewIcon})` },
                                { value: 'gemini', label: 'Gemini' },
                                { value: 'claude', label: 'Claude' },
                                { value: 'openai', label: 'OpenAI' },
                                { value: 'codex', label: 'Codex' },
                                { value: 'opencode', label: 'OpenCode' },
                                { value: 'deepseek', label: 'DeepSeek' },
                                { value: 'qwen', label: 'Qwen' },
                                { value: 'llama', label: 'Llama' },
                                { value: 'sandbox', label: 'Sandbox' },
                              ]}
                            />
                            <button
                              type="button"
                              onClick={handleAddModel}
                              className="shrink-0 rounded-full bg-[var(--cgpt-text)] px-3.5 py-2 text-xs font-semibold text-[var(--cgpt-bg)]"
                            >
                              Add
                            </button>
                          </div>
                        </div>
                        {rawModelId.trim() && (
                          <div className="mt-2 flex items-center gap-2 text-xs text-[var(--cgpt-text-secondary)]">
                            <span>User Preview:</span>
                            <ModelIcon iconKey={previewIcon} className="h-3.5 w-3.5" />
                            <span className="font-medium text-[var(--cgpt-text)]">{previewName}</span>
                          </div>
                        )}
                      </div>

                      <div className="space-y-1.5">
                        {providerModels.map((m) => (
                          <div
                            key={m.id}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--cgpt-border)] px-3 py-2.5 text-xs"
                          >
                            <div className="flex min-w-0 items-center gap-2.5">
                              <ModelIcon iconKey={m.iconKey} className="h-4 w-4 shrink-0" />
                              <div className="min-w-0">
                                <div className="font-medium text-[var(--cgpt-text)]">{m.displayName}</div>
                                <div className="font-mono text-[11px] text-[var(--cgpt-text-muted)]">
                                  {m.rawModelId} • {m.source}
                                </div>
                              </div>
                            </div>
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={async () => {
                                  await adminSaveModel({ ...m, enabled: !m.enabled });
                                  await loadAll();
                                  await onModelsUpdated();
                                }}
                                className={`rounded-full px-2.5 py-1 text-[11px] font-medium ${
                                  m.enabled
                                    ? 'bg-emerald-500/15 text-emerald-400'
                                    : 'bg-[var(--cgpt-surface)] text-[var(--cgpt-text-muted)]'
                                }`}
                              >
                                {m.enabled ? 'Enabled' : 'Hidden'}
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setConfirmAction({
                                    title: 'Remove model?',
                                    description: `Remove "${m.displayName}" from user model selection?`,
                                    label: 'Remove',
                                    run: async () => {
                                      await adminDeleteModel(m.id);
                                      await loadAll();
                                      await onModelsUpdated();
                                    },
                                  })
                                }
                                className="rounded-lg p-1.5 text-[var(--cgpt-text-muted)] hover:text-rose-400"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* TAB 2: ACCOUNTS & RATE-LIMIT ROTATION */}
              {tab === 'accounts' && currentProvider && (
                <div className="space-y-5">
                  <div className="rounded-2xl border border-[var(--cgpt-border)] p-4">
                    <h3 className="text-sm font-semibold">Rate-Limit Rotation Policy</h3>
                    <p className="mt-0.5 text-xs text-[var(--cgpt-text-muted)]">
                      When Account 1 hits a rate limit, Ensemble waits the switch delay before activating Account 2 to avoid account suspension, and switches back to Account 1 automatically once its limit resets.
                    </p>
                    <div className="mt-3 flex flex-wrap items-end gap-3">
                      <div>
                        <label className="mb-1 block text-xs font-medium text-[var(--cgpt-text-secondary)]">
                          Switch Delay (seconds)
                        </label>
                        <input
                          type="number"
                          min={0}
                          max={300}
                          value={pDelaySec}
                          onChange={(e) => setPDelaySec(Number(e.target.value))}
                          className="w-36 rounded-xl border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-3 py-2 text-xs outline-none"
                        />
                      </div>
                      <button
                        type="button"
                        onClick={handleSaveProvider}
                        className="rounded-full bg-[var(--cgpt-text)] px-4 py-2 text-xs font-semibold text-[var(--cgpt-bg)]"
                      >
                        Save Delay
                      </button>
                    </div>
                  </div>

                  <div className="rounded-2xl border border-[var(--cgpt-border)] p-4">
                    <h3 className="mb-3 text-sm font-semibold">
                      Configured Accounts for {currentProvider.name} ({providerAccounts.length})
                    </h3>
                    <div className="mb-4 space-y-2 rounded-xl border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]/40 p-3">
                      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                        <input
                          value={accLabel}
                          onChange={(e) => setAccLabel(e.target.value)}
                          placeholder="Account label (e.g. Primary Account)"
                          className="rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-2.5 py-2 text-xs outline-none"
                        />
                        <input
                          type="number"
                          min={1}
                          value={accPriority}
                          onChange={(e) => setAccPriority(Number(e.target.value))}
                          placeholder="Priority (1 = first)"
                          className="rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-2.5 py-2 text-xs outline-none"
                        />
                        <input
                          type="password"
                          value={accApiKey}
                          onChange={(e) => setAccApiKey(e.target.value)}
                          placeholder="API key / token (optional)"
                          className="rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-2.5 py-2 font-mono text-xs outline-none"
                        />
                      </div>
                      <textarea
                        rows={2}
                        value={accEnvText}
                        onChange={(e) => setAccEnvText(e.target.value)}
                        placeholder="Optional env vars (KEY=VALUE per line)"
                        className="w-full rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-2.5 py-2 font-mono text-xs outline-none"
                      />
                      <div className="flex justify-end">
                        <button
                          type="button"
                          onClick={handleAddAccount}
                          className="inline-flex items-center gap-1.5 rounded-full bg-[var(--cgpt-text)] px-3.5 py-1.5 text-xs font-semibold text-[var(--cgpt-bg)]"
                        >
                          <Plus className="h-3.5 w-3.5" />
                          Add Account
                        </button>
                      </div>
                    </div>

                    <div className="space-y-2">
                      {providerAccounts.length === 0 ? (
                        <p className="text-xs text-[var(--cgpt-text-muted)]">
                          No accounts added yet. Add 1 or more accounts to enable multi-account failover.
                        </p>
                      ) : (
                        providerAccounts.map((acc) => (
                          <div
                            key={acc.id}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--cgpt-border)] p-3 text-xs"
                          >
                            <div>
                              <div className="flex items-center gap-2 font-medium">
                                <span className="rounded bg-[var(--cgpt-surface)] px-1.5 py-0.5 font-mono text-[10px]">
                                  #{acc.priority}
                                </span>
                                <span>{acc.label}</span>
                                <span
                                  className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                                    acc.status === 'active'
                                      ? 'bg-emerald-500/15 text-emerald-400'
                                      : 'bg-amber-500/15 text-amber-400'
                                  }`}
                                >
                                  {acc.status}
                                </span>
                              </div>
                              <div className="mt-0.5 font-mono text-[11px] text-[var(--cgpt-text-muted)]">
                                {acc.apiKeyMasked ? `Key: ${acc.apiKeyMasked}` : 'Isolated auth volume'}
                                {acc.rateLimitedUntil
                                  ? ` • Resets ${new Date(acc.rateLimitedUntil).toLocaleTimeString()}`
                                  : ''}
                              </div>
                            </div>

                            <div className="flex items-center gap-1.5">
                              {acc.status !== 'active' && (
                                <button
                                  type="button"
                                  onClick={async () => {
                                    await adminResetAccount(acc.id);
                                    await loadAll();
                                  }}
                                  className="inline-flex items-center gap-1 rounded-full border border-[var(--cgpt-border)] px-2.5 py-1 text-[11px]"
                                >
                                  <RotateCcw className="h-3 w-3" />
                                  Reset
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() =>
                                  setConfirmAction({
                                    title: 'Delete account?',
                                    description: `Remove account "${acc.label}" from ${currentProvider.name}?`,
                                    label: 'Delete',
                                    run: async () => {
                                      await adminDeleteAccount(acc.id);
                                      await loadAll();
                                    },
                                  })
                                }
                                className="rounded-lg p-1.5 text-[var(--cgpt-text-muted)] hover:text-rose-400"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* TAB 3: CONTAINERS & RETENTION */}
              {tab === 'containers' && settings && (
                <div className="space-y-5">
                  <div className="rounded-2xl border border-[var(--cgpt-border)] p-4">
                    <h3 className="text-sm font-semibold">Per-Chat Container Isolation & Retention</h3>
                    <p className="mt-0.5 text-xs text-[var(--cgpt-text-muted)]">
                      Each chat runs in its own isolated container with zero host access. When a chat ends, its container is stopped immediately and automatically removed after the retention window (workspace data persists).
                    </p>
                    <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-4">
                      <div className="sm:col-span-2">
                        <label className="mb-1 block text-xs font-medium text-[var(--cgpt-text-secondary)]">
                          Default Session Image
                        </label>
                        <input
                          value={settings.defaultContainerImage}
                          onChange={(e) =>
                            setSettings({ ...settings, defaultContainerImage: e.target.value })
                          }
                          className="w-full rounded-xl border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-3 py-2 font-mono text-xs outline-none"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-medium text-[var(--cgpt-text-secondary)]">
                          Memory Limit
                        </label>
                        <input
                          value={settings.defaultContainerMemory}
                          onChange={(e) =>
                            setSettings({ ...settings, defaultContainerMemory: e.target.value })
                          }
                          className="w-full rounded-xl border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-3 py-2 font-mono text-xs outline-none"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-medium text-[var(--cgpt-text-secondary)]">
                          Retention After End (hours)
                        </label>
                        <input
                          type="number"
                          min={0}
                          step={0.5}
                          value={settings.containerRetentionHours}
                          onChange={(e) =>
                            setSettings({
                              ...settings,
                              containerRetentionHours: Number(e.target.value),
                            })
                          }
                          className="w-full rounded-xl border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-3 py-2 text-xs outline-none"
                        />
                      </div>
                    </div>
                    <div className="mt-4 flex justify-end">
                      <button
                        type="button"
                        onClick={() => handleSaveSettings(settings)}
                        className="rounded-full bg-[var(--cgpt-text)] px-4 py-2 text-xs font-semibold text-[var(--cgpt-bg)]"
                      >
                        Save Container Policy
                      </button>
                    </div>
                  </div>

                  <div className="rounded-2xl border border-[var(--cgpt-border)] p-4">
                    <div className="mb-3 flex items-center justify-between">
                      <h3 className="text-sm font-semibold">Managed Chat Containers ({containers.length})</h3>
                      <button
                        type="button"
                        onClick={loadAll}
                        className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs text-[var(--cgpt-text-secondary)] hover:bg-[var(--cgpt-surface)]"
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                        Refresh
                      </button>
                    </div>
                    <div className="space-y-2">
                      {containers.length === 0 ? (
                        <p className="text-xs text-[var(--cgpt-text-muted)]">No chat containers currently created.</p>
                      ) : (
                        containers.map((c) => (
                          <div
                            key={c.name}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--cgpt-border)] p-3 text-xs"
                          >
                            <div className="min-w-0">
                              <div className="truncate font-mono font-semibold">{c.name}</div>
                              <div className="text-[11px] text-[var(--cgpt-text-muted)]">
                                {c.status} • user {c.userId}
                                {c.removeAfterAt
                                  ? ` • removes ${new Date(c.removeAfterAt).toLocaleString()}`
                                  : ''}
                              </div>
                            </div>
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={async () => {
                                  await adminStopContainer(c.name);
                                  await loadAll();
                                }}
                                className="rounded-full border border-[var(--cgpt-border)] px-3 py-1 text-[11px]"
                              >
                                Stop
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setConfirmAction({
                                    title: 'Remove container?',
                                    description: `Remove container "${c.name}"? Persistent workspace files are preserved.`,
                                    label: 'Remove',
                                    run: async () => {
                                      await adminRemoveContainer(c.name);
                                      await loadAll();
                                    },
                                  })
                                }
                                className="rounded-full px-3 py-1 text-[11px] text-rose-400 hover:bg-rose-500/10"
                              >
                                Remove
                              </button>
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* TAB 4: PORT FORWARDING */}
              {tab === 'forwards' && settings && (
                <div className="space-y-5">
                  <div className="rounded-2xl border border-[var(--cgpt-border)] p-4">
                    <h3 className="text-sm font-semibold">Domain Port Forwarding Settings</h3>
                    <div className="mt-3 flex flex-wrap items-center gap-5 text-xs">
                      <label className="inline-flex cursor-pointer items-center gap-2">
                        <input
                          type="checkbox"
                          checked={settings.portForwardingEnabled}
                          onChange={(e) =>
                            handleSaveSettings({ portForwardingEnabled: e.target.checked })
                          }
                          className="h-4 w-4 rounded"
                        />
                        <span>Enable Container Port Forwarding (/p/:id)</span>
                      </label>
                      <div className="flex items-center gap-2">
                        <span>Max active forwards per user:</span>
                        <input
                          type="number"
                          min={1}
                          max={50}
                          value={settings.maxPortForwardsPerUser}
                          onChange={(e) =>
                            setSettings({
                              ...settings,
                              maxPortForwardsPerUser: Number(e.target.value),
                            })
                          }
                          className="w-20 rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-2.5 py-1 text-xs outline-none"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            handleSaveSettings({
                              maxPortForwardsPerUser: settings.maxPortForwardsPerUser,
                            })
                          }
                          className="rounded-full bg-[var(--cgpt-text)] px-3 py-1 text-xs font-semibold text-[var(--cgpt-bg)]"
                        >
                          Save
                        </button>
                      </div>
                    </div>
                  </div>

                  <div className="rounded-2xl border border-[var(--cgpt-border)] p-4">
                    <h3 className="mb-3 text-sm font-semibold">All Active Port Forwards ({forwards.length})</h3>
                    <div className="space-y-2">
                      {forwards.length === 0 ? (
                        <p className="text-xs text-[var(--cgpt-text-muted)]">No port forwards created yet.</p>
                      ) : (
                        forwards.map((f) => (
                          <div
                            key={f.id}
                            className="flex items-center justify-between gap-2 rounded-xl border border-[var(--cgpt-border)] p-3 text-xs"
                          >
                            <div className="min-w-0">
                              <div className="font-medium">
                                {f.label} <span className="font-mono text-[11px]">(:{f.containerPort})</span>
                              </div>
                              <div className="truncate font-mono text-[11px] text-[var(--cgpt-text-muted)]">
                                /p/{f.id}/ • {f.containerName || 'local'} • {f.publicAccess ? 'Public' : 'Private'}
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() =>
                                setConfirmAction({
                                  title: 'Revoke port forward?',
                                  description: `Stop proxying /p/${f.id}/ (port ${f.containerPort})?`,
                                  label: 'Revoke',
                                  run: async () => {
                                    await adminDeleteForward(f.id);
                                    await loadAll();
                                  },
                                })
                              }
                              className="rounded-full px-3 py-1 text-[11px] text-rose-400 hover:bg-rose-500/10"
                            >
                              Revoke
                            </button>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* TAB 5: USERS & SECURITY */}
              {tab === 'users' && settings && (
                <div className="space-y-5">
                  <div className="rounded-2xl border border-[var(--cgpt-border)] p-4">
                    <h3 className="text-sm font-semibold">Site Access & Automation</h3>
                    <div className="mt-3 flex flex-wrap items-center gap-5 text-xs">
                      <label className="inline-flex cursor-pointer items-center gap-2">
                        <input
                          type="checkbox"
                          checked={settings.allowRegistration}
                          onChange={(e) =>
                            handleSaveSettings({ allowRegistration: e.target.checked })
                          }
                          className="h-4 w-4 rounded"
                        />
                        <span>Allow New User Registration</span>
                      </label>
                      <div className="flex items-center gap-2">
                        <span>Auto-scan interval (minutes):</span>
                        <input
                          type="number"
                          min={0}
                          value={settings.autoScanIntervalMinutes}
                          onChange={(e) =>
                            setSettings({
                              ...settings,
                              autoScanIntervalMinutes: Number(e.target.value),
                            })
                          }
                          className="w-20 rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-2.5 py-1 text-xs outline-none"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            handleSaveSettings({
                              autoScanIntervalMinutes: settings.autoScanIntervalMinutes,
                            })
                          }
                          className="rounded-full bg-[var(--cgpt-text)] px-3 py-1 text-xs font-semibold text-[var(--cgpt-bg)]"
                        >
                          Save
                        </button>
                      </div>
                    </div>
                  </div>

                  <div className="rounded-2xl border border-[var(--cgpt-border)] p-4">
                    <h3 className="mb-3 text-sm font-semibold">Registered Users ({users.length})</h3>
                    <div className="space-y-2">
                      {users.map((u) => (
                        <div
                          key={u.id}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--cgpt-border)] p-3 text-xs"
                        >
                          <div>
                            <div className="font-semibold">{u.username}</div>
                            <div className="text-[11px] text-[var(--cgpt-text-muted)]">{u.email}</div>
                          </div>
                          <div className="w-32">
                            <ThemedSelect<UserRole>
                              value={u.role}
                              onChange={async (role) => {
                                await adminUpdateUserRole(u.id, role);
                                await loadAll();
                              }}
                              options={[
                                { value: 'admin', label: 'Admin' },
                                { value: 'user', label: 'User' },
                              ]}
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )}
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
