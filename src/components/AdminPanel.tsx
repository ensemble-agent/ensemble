import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, LayoutGroup, motion } from 'framer-motion';
import {
  Box,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Cpu,
  ExternalLink,
  KeyRound,
  Loader2,
  LogIn,
  LogOut,
  Network,
  Package,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  ScanSearch,
  Search,
  ShieldCheck,
  Terminal,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { resolveModelProviderGroup } from '../../shared/model-providers';
import type {
  AcpAuthFlowState,
  AcpRegistryAgent,
  ApiFormat,
  ManagedContainerInfo,
  ModelEntry,
  ModelIconKey,
  PortForward,
  ProviderAccount,
  ProviderConfig,
  ProviderKind,
  SiteSettings,
  ThinkingLevel,
  UserPublic,
  UserRole,
} from '../../shared/types';
import {
  adminCompleteManualAccountAuth,
  adminDeleteAccount,
  adminDeleteForward,
  adminDeleteModel,
  adminDeleteProvider,
  adminDiscoverAccountAuth,
  adminFetchAccounts,
  adminFetchContainers,
  adminFetchForwards,
  adminFetchModels,
  adminFetchProviders,
  adminFetchRegistry,
  adminFetchSettings,
  adminFetchUsers,
  adminInstallRegistryAgent,
  adminLogoutAccount,
  adminPollAuthFlow,
  adminRemoveContainer,
  adminResetAccount,
  adminRespondAuthFlow,
  adminSaveAccount,
  adminSaveModel,
  adminSaveProvider,
  adminScanAccountModels,
  adminScanProviderModels,
  adminStartAccountLogin,
  adminStopContainer,
  adminUninstallRegistryAgent,
  adminUpdateSettings,
  adminUpdateUserRole,
  previewFormattedModelName,
  previewModelIcon,
} from '../lib/api';
import { ModelIcon } from './ModelIcon';
import { copyToClipboard } from '../lib/clipboard';
import { ThemedSelect } from './ThemedSelect';
import { ConfirmDialog } from './ConfirmDialog';
import { AuthShellTerminal } from './AuthShellTerminal';
import { notifySaved } from '../lib/toast';

type AdminTab = 'providers' | 'registry' | 'accounts' | 'containers' | 'forwards' | 'users';

interface AdminPanelProps {
  open: boolean;
  onClose: () => void;
  onModelsUpdated: () => Promise<void>;
  onSettingsUpdated: () => Promise<void>;
}

const SEEDED_ACP_PLACEHOLDER_IDS = new Set([
  'antigravity-acp',
  'claude-code-acp',
  'opencode-acp',
  'codex-acp',
  'gemini-acp',
]);

function isProviderInstalledOrCustom(p: ProviderConfig): boolean {
  if (p.kind !== 'acp') return true;
  if (p.id === 'ensemble-sandbox') return true;
  if (p.registryAgentId || p.registryVersion || p.installedToolDir) return true;
  if (p.enabled) return true;
  return !SEEDED_ACP_PLACEHOLDER_IDS.has(p.id);
}

function SmoothModalBody({ children }: { children: ReactNode }) {
  const innerRef = useRef<HTMLDivElement | null>(null);
  const [height, setHeight] = useState<number | null>(null);

  useEffect(() => {
    const el = innerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const update = () => {
      const next = el.scrollHeight;
      if (next > 0) setHeight(next);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return (
    <motion.div
      animate={height !== null ? { height } : undefined}
      transition={{ type: 'spring', stiffness: 360, damping: 34 }}
      className="min-h-0 max-h-[66dvh] overflow-y-auto overflow-x-hidden"
    >
      <div ref={innerRef} className="space-y-3 px-5 py-4">
        {children}
      </div>
    </motion.div>
  );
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
  const [modelProviderGroup, setModelProviderGroup] = useState('');
  const [editingModel, setEditingModel] = useState<{
    id: string;
    displayName: string;
    iconKey: ModelIconKey;
    providerGroup: string;
  } | null>(null);
  const [modelSystemPrompt, setModelSystemPrompt] = useState('');
  const [modelTemperature, setModelTemperature] = useState('');
  const [modelThinkingLevels, setModelThinkingLevels] = useState<ThinkingLevel[]>(['low', 'medium', 'high']);
  const [modelDefaultThinking, setModelDefaultThinking] = useState<ThinkingLevel | ''>('medium');
  const [modelAccountId, setModelAccountId] = useState<string>('');
  const [scanning, setScanning] = useState(false);
  const [scanFeedback, setScanFeedback] = useState<string | null>(null);

  // Add account / API endpoint form
  const [accLabel, setAccLabel] = useState('');
  const [accPriority, setAccPriority] = useState(1);
  const [accApiFormat, setAccApiFormat] = useState<ApiFormat>('openai-compatible');
  const [accBaseUrl, setAccBaseUrl] = useState('');
  const [accApiKey, setAccApiKey] = useState('');
  const [accEnvText, setAccEnvText] = useState('');
  const [showManualCreds, setShowManualCreds] = useState(false);
  const [scanningAccountId, setScanningAccountId] = useState<string | null>(null);

  // ACP Registry state
  const [registryAgents, setRegistryAgents] = useState<AcpRegistryAgent[]>([]);
  const [registryQuery, setRegistryQuery] = useState('');
  const [registryLoading, setRegistryLoading] = useState(false);
  const [installingAgentId, setInstallingAgentId] = useState<string | null>(null);
  const [registryFeedback, setRegistryFeedback] = useState<string | null>(null);

  // Interactive ACP Login Flow state
  const [selectedAuthMethods, setSelectedAuthMethods] = useState<Record<string, string>>({});
  const [discoveringAccountId, setDiscoveringAccountId] = useState<string | null>(null);
  const [authFeedback, setAuthFeedback] = useState<string | null>(null);
  const [activeAuthFlow, setActiveAuthFlow] = useState<AcpAuthFlowState | null>(null);
  const [elicitationValues, setElicitationValues] = useState<Record<string, string>>({});
  const [authCodeInput, setAuthCodeInput] = useState('');
  const [submittingAuthInput, setSubmittingAuthInput] = useState(false);
  const [showFullAuthUrl, setShowFullAuthUrl] = useState(false);
  const [copiedAuthUrl, setCopiedAuthUrl] = useState(false);
  const authSwitchSeqRef = useRef(0);

  // Confirmations
  const [confirmAction, setConfirmAction] = useState<{
    title: string;
    description: string;
    label: string;
    secondaryLabel?: string;
    cancelLabel?: string;
    destructive?: boolean;
    run: () => Promise<void> | void;
    onSecondary?: () => Promise<void> | void;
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

  const visibleProviders = providers.filter(isProviderInstalledOrCustom);
  const currentProvider = creatingProvider
    ? null
    : visibleProviders.find((p) => p.id === selectedProviderId) ?? visibleProviders[0];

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
    notifySaved(`Provider "${saved.name}" saved`);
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
    const parsedTemp = modelTemperature.trim() === '' ? undefined : Number(modelTemperature);
    await adminSaveModel({
      rawModelId: rawModelId.trim(),
      providerId: currentProvider.id,
      accountId: currentProvider.id === 'ensemble-sandbox' ? modelAccountId || null : undefined,
      displayName: customDisplayName.trim() || undefined,
      iconKey: customIconKey === 'auto' ? undefined : customIconKey,
      providerGroup: modelProviderGroup.trim() || null,
      systemPrompt: modelSystemPrompt.trim() || undefined,
      temperature: Number.isFinite(parsedTemp) ? parsedTemp : undefined,
      thinkingLevels: modelThinkingLevels.length > 0 ? modelThinkingLevels : null,
      defaultThinkingLevel:
        modelDefaultThinking && modelThinkingLevels.includes(modelDefaultThinking)
          ? modelDefaultThinking
          : modelThinkingLevels[0] ?? null,
      source: 'manual',
      enabled: true,
    });
    setRawModelId('');
    setCustomDisplayName('');
    setCustomIconKey('auto');
    setModelProviderGroup('');
    setModelSystemPrompt('');
    setModelTemperature('');
    setModelAccountId('');
    await loadAll();
    await onModelsUpdated();
    notifySaved('Model saved');
  };

  const loadRegistry = useCallback(async (q = registryQuery) => {
    setRegistryLoading(true);
    setRegistryFeedback(null);
    try {
      const items = await adminFetchRegistry(q);
      setRegistryAgents(items);
    } catch (err) {
      setRegistryFeedback(err instanceof Error ? err.message : 'Failed to fetch ACP Registry.');
    } finally {
      setRegistryLoading(false);
    }
  }, [registryQuery]);

  useEffect(() => {
    if (open && tab === 'registry' && registryAgents.length === 0) {
      void loadRegistry('');
    }
  }, [open, tab, registryAgents.length, loadRegistry]);

  // Poll active ACP login flow until terminal state
  useEffect(() => {
    if (!activeAuthFlow) return;
    const activeMethod = activeAuthFlow.availableMethods?.find(
      (m) => m.id === activeAuthFlow.methodId
    );
    const isShellMode =
      Boolean(activeMethod?.isShellFallback) || activeAuthFlow.methodId === 'custom-cli-shell';
    if (isShellMode) return;
    if (activeAuthFlow.phase === 'completed' || activeAuthFlow.phase === 'failed') {
      void loadAll();
      if (activeAuthFlow.phase === 'completed') {
        notifySaved('Account connection saved');
        const prov = providers.find((p) => p.id === activeAuthFlow.providerId);
        if (prov?.autoScanModels) {
          void adminScanProviderModels(prov.id)
            .then(() => Promise.all([loadAll(), onModelsUpdated()]))
            .catch(() => {});
        }
      }
      return;
    }
    const timer = window.setInterval(async () => {
      try {
        const updated = await adminPollAuthFlow(activeAuthFlow.flowId);
        setActiveAuthFlow(updated);
      } catch {
        window.clearInterval(timer);
      }
    }, 1200);
    return () => window.clearInterval(timer);
  }, [activeAuthFlow, loadAll, providers, onModelsUpdated]);

  const handleInstallRegistryAgent = async (agentId: string) => {
    setInstallingAgentId(agentId);
    setRegistryFeedback(null);
    try {
      const res = await adminInstallRegistryAgent(agentId);
      setRegistryFeedback(
        `Installed "${res.provider.name}" (${res.scannedModels} model${res.scannedModels === 1 ? '' : 's'} discovered).`
      );
      await loadAll();
      await loadRegistry(registryQuery);
      await onModelsUpdated();
    } catch (err) {
      setRegistryFeedback(err instanceof Error ? err.message : 'Installation failed.');
    } finally {
      setInstallingAgentId(null);
    }
  };

  const handleDiscoverAuth = async (accountId: string) => {
    setDiscoveringAccountId(accountId);
    setAuthFeedback(null);
    try {
      const res = await adminDiscoverAccountAuth(accountId);
      setAuthFeedback(
        `Checked auth: ${res.authState} (${res.authMethods.length} method${res.authMethods.length === 1 ? '' : 's'} discovered).`
      );
      await loadAll();
    } catch (err) {
      setAuthFeedback(err instanceof Error ? err.message : 'Failed to probe ACP auth status.');
    } finally {
      setDiscoveringAccountId(null);
    }
  };

  const handleStartLogin = async (acc: ProviderAccount) => {
    setAuthFeedback(null);
    setElicitationValues({});
    setAuthCodeInput('');
    try {
      const methodId = selectedAuthMethods[acc.id] || acc.authMethods?.[0]?.id;
      const flow = await adminStartAccountLogin(acc.id, methodId);
      setActiveAuthFlow(flow);
    } catch (err) {
      setAuthFeedback(err instanceof Error ? err.message : 'Failed to start ACP login.');
    }
  };

  const handleSubmitAuthResponse = async (
    action: 'accept' | 'decline',
    overrides?: { callbackUrl?: string; input?: string }
  ) => {
    if (!activeAuthFlow) return;
    setSubmittingAuthInput(true);
    try {
      const updated = await adminRespondAuthFlow(activeAuthFlow.flowId, {
        action,
        values: activeAuthFlow.elicitationForm ? elicitationValues : undefined,
        input: overrides?.input ?? (activeAuthFlow.needsCodeInput ? authCodeInput : undefined),
        callbackUrl: overrides?.callbackUrl,
      });
      setActiveAuthFlow(updated);
      if (overrides?.callbackUrl || overrides?.input || activeAuthFlow.needsCodeInput) {
        setAuthCodeInput('');
      }
    } finally {
      setSubmittingAuthInput(false);
    }
  };

  const handleScanAccount = async (accountId: string, label?: string) => {
    setScanningAccountId(accountId);
    setAuthFeedback(null);
    try {
      const res = await adminScanAccountModels(accountId);
      if (res.error) {
        setAuthFeedback(`Scan failed${label ? ` for ${label}` : ''}: ${res.error}`);
      } else {
        setAuthFeedback(
          `Scanned ${res.added.length} model(s)${label ? ` from ${label}` : ''} and linked them to this API endpoint.`
        );
      }
      await loadAll();
      await onModelsUpdated();
    } catch (err) {
      setAuthFeedback(err instanceof Error ? err.message : 'Failed to scan API models.');
    } finally {
      setScanningAccountId(null);
    }
  };

  const handleAddAccount = async (startOAuth = false, scanAfter = false) => {
    if (!currentProvider) return;
    setAuthFeedback(null);
    const isEnsembleHarness = currentProvider.id === 'ensemble-sandbox';
    const defaultPrefix = isEnsembleHarness
      ? accApiFormat === 'anthropic'
        ? 'Anthropic API'
        : accApiFormat === 'gemini'
          ? 'Gemini API'
          : 'OpenAI-Compatible API'
      : currentProvider.kind === 'acp'
        ? 'OAuth Account'
        : 'Account';
    const label = accLabel.trim() || `${defaultPrefix} ${providerAccounts.length + 1}`;
    const env: Record<string, string> = {};
    for (const line of accEnvText.split('\n')) {
      const eq = line.indexOf('=');
      if (eq > 0) {
        env[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
      }
    }
    try {
      const defaultUrl =
        accApiFormat === 'anthropic'
          ? 'https://api.anthropic.com'
          : accApiFormat === 'gemini'
            ? 'https://generativelanguage.googleapis.com'
            : 'https://api.openai.com/v1';
      const created = await adminSaveAccount({
        providerId: currentProvider.id,
        label,
        priority: Number(accPriority) || 1,
        apiFormat: isEnsembleHarness ? accApiFormat : undefined,
        baseUrl: isEnsembleHarness ? accBaseUrl.trim() || defaultUrl : undefined,
        apiKey: accApiKey.trim() || undefined,
        env: Object.keys(env).length > 0 ? env : undefined,
        authState: isEnsembleHarness ? 'not_required' : undefined,
      });
      setAccLabel('');
      setAccPriority((p) => p + 1);
      setAccBaseUrl('');
      setAccApiKey('');
      setAccEnvText('');
      setShowManualCreds(false);
      await loadAll();
      if (isEnsembleHarness && scanAfter) {
        await handleScanAccount(created.id, created.label);
        notifySaved(`Account "${created.label}" saved`);
      } else if (startOAuth && currentProvider.kind === 'acp' && !isEnsembleHarness) {
        await handleStartLogin(created);
      } else {
        notifySaved(`Account "${created.label}" saved`);
      }
    } catch (err) {
      setAuthFeedback(err instanceof Error ? err.message : 'Failed to create or authenticate account.');
    }
  };

  const handleSaveSettings = async (patch: Partial<SiteSettings>) => {
    const updated = await adminUpdateSettings(patch);
    setSettings(updated);
    await onSettingsUpdated();
    notifySaved('Settings saved');
  };

  const tabs: Array<{ id: AdminTab; label: string; icon: typeof Cpu }> = [
    { id: 'providers', label: 'Providers & Models', icon: Cpu },
    { id: 'registry', label: 'ACP Registry', icon: Package },
    { id: 'accounts', label: 'Accounts & Limits', icon: KeyRound },
    { id: 'containers', label: 'Containers & Retention', icon: Box },
    { id: 'forwards', label: 'Port Forwarding', icon: Network },
    { id: 'users', label: 'Users & Security', icon: Users },
  ];

  const previewName = customDisplayName.trim() || previewFormattedModelName(rawModelId);
  const previewIcon = customIconKey === 'auto' ? previewModelIcon(rawModelId) : customIconKey;
  const previewGroup = resolveModelProviderGroup({
    displayName: previewName || rawModelId,
    rawModelId,
    iconKey: previewIcon,
    providerGroup: modelProviderGroup.trim() || null,
  });

  const providerModels = models.filter((m) => m.providerId === currentProvider?.id);
  const providerAccounts = accounts.filter((a) => a.providerId === currentProvider?.id);

  const requestCloseAdminPanel = () => {
    if (activeAuthFlow) {
      requestCloseAuthFlow();
      return;
    }
    setConfirmAction({
      title: 'Save or exit Admin Panel?',
      description:
        'You clicked outside the Admin Panel. Save any pending site settings before closing, or discard and exit?',
      label: 'Save & Exit',
      secondaryLabel: 'Discard & Exit',
      cancelLabel: 'Keep Open',
      destructive: false,
      run: async () => {
        if (settings) {
          await handleSaveSettings(settings);
        }
        onClose();
      },
      onSecondary: () => {
        onClose();
      },
    });
  };

  const requestCloseAuthFlow = () => {
    if (!activeAuthFlow || activeAuthFlow.phase === 'completed') {
      setActiveAuthFlow(null);
      return;
    }
    const flowSnapshot = activeAuthFlow;
    setConfirmAction({
      title: 'Save or exit account connection?',
      description:
        'Your authentication session may not be saved yet. Save the connection before exiting, or close without saving?',
      label: 'Save & Exit',
      secondaryLabel: 'Exit Without Saving',
      cancelLabel: 'Keep Open',
      destructive: false,
      run: async () => {
        const hasFilledElicitation = Boolean(
          flowSnapshot.elicitationForm &&
            Object.values(elicitationValues).some((v) => v.trim().length > 0)
        );
        if (hasFilledElicitation) {
          await adminRespondAuthFlow(flowSnapshot.flowId, {
            action: 'accept',
            values: elicitationValues,
          });
        } else {
          await adminCompleteManualAccountAuth(flowSnapshot.accountId);
        }
        const prov = providers.find((p) => p.id === flowSnapshot.providerId);
        if (prov?.autoScanModels) {
          await adminScanProviderModels(prov.id).catch(() => {});
          await onModelsUpdated();
        }
        await loadAll();
        setActiveAuthFlow(null);
        notifySaved('Account connection saved');
      },
      onSecondary: () => {
        setActiveAuthFlow(null);
      },
    });
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-0 backdrop-blur-sm sm:items-center sm:p-4"
          onClick={requestCloseAdminPanel}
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
                <ShieldCheck className="h-5 w-5 text-[var(--cgpt-text-secondary)]" />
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

            {/* Horizontal scrollable Admin Tab bar with shared spring pill transition (matches AI modes) */}
            <div className="flex shrink-0 gap-1 overflow-x-auto border-b border-[var(--cgpt-border)] bg-[var(--cgpt-sidebar)] px-3 py-2 sm:px-5">
              {tabs.map((t) => {
                const Icon = t.icon;
                const active = tab === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setTab(t.id)}
                    className={`relative inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-medium transition ${
                      active
                        ? 'text-[var(--cgpt-bg)]'
                        : 'text-[var(--cgpt-text-secondary)] hover:bg-[var(--cgpt-surface-hover)] hover:text-[var(--cgpt-text)]'
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="adminTabPill"
                        transition={{ type: 'spring', stiffness: 450, damping: 34 }}
                        className="absolute inset-0 rounded-xl bg-[var(--cgpt-text)]"
                      />
                    )}
                    <Icon className="relative z-10 h-3.5 w-3.5" />
                    <span className="relative z-10">{t.label}</span>
                  </button>
                );
              })}
            </div>

            {/* Body */}
            <div className="flex-1 overflow-y-auto p-4 sm:p-6">
              <AnimatePresence mode="wait">
                <motion.div
                  key={tab}
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -4 }}
                  transition={{ type: 'spring', stiffness: 420, damping: 34 }}
                >
              {(tab === 'providers' || tab === 'accounts') && (
                <div className="mb-5 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]/45 p-3">
                  <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                    <span className="text-xs font-semibold text-[var(--cgpt-text-secondary)]">
                      Provider:
                    </span>
                    {currentProvider && !creatingProvider && (
                      currentProvider.registryAgentId ? (
                        <img
                          src={`/api/registry/icon/${encodeURIComponent(currentProvider.registryAgentId)}`}
                          alt=""
                          className="h-5 w-5 shrink-0 object-contain"
                        />
                      ) : (
                        <ModelIcon
                          iconKey={previewModelIcon(`${currentProvider.id} ${currentProvider.name}`)}
                          className="h-5 w-5 shrink-0"
                        />
                      )
                    )}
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
                          ...visibleProviders.map((p) => ({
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
                          options={
                            creatingProvider
                              ? [{ value: 'acp', label: 'Official ACP Harness (stdio)' }]
                              : [
                                  { value: 'acp', label: 'Official ACP Harness (stdio)' },
                                  { value: 'openai-compatible', label: 'Legacy HTTP API' },
                                  { value: 'anthropic', label: 'Legacy Anthropic API' },
                                ]
                          }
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
                          {currentProvider.id === 'ensemble-sandbox' ? 'Scan All APIs' : 'Scan Models Now'}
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
                                { value: 'mistral', label: 'Mistral' },
                                { value: 'sandbox', label: 'Ensemble' },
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
                        <div className="mt-2.5 grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                          <input
                            value={modelSystemPrompt}
                            onChange={(e) => setModelSystemPrompt(e.target.value)}
                            placeholder="Optional system prompt (LibreChat modelSpec)"
                            className="rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-2.5 py-2 text-xs outline-none"
                          />
                          <input
                            value={modelProviderGroup}
                            onChange={(e) => setModelProviderGroup(e.target.value)}
                            placeholder={`Provider group (auto: ${previewGroup.label})`}
                            className="rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-2.5 py-2 text-xs outline-none"
                          />
                          <input
                            type="number"
                            min={0}
                            max={2}
                            step={0.1}
                            value={modelTemperature}
                            onChange={(e) => setModelTemperature(e.target.value)}
                            placeholder="Temperature (0.0 - 2.0)"
                            className="rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-2.5 py-2 text-xs outline-none"
                          />
                        </div>
                        {currentProvider.id === 'ensemble-sandbox' && (
                          <div className="mt-2.5">
                            <ThemedSelect
                              value={modelAccountId}
                              onChange={setModelAccountId}
                              options={[
                                {
                                  value: '',
                                  label: 'API Route: Auto (Priority & Rate-Limit Rotation)',
                                },
                                ...providerAccounts
                                  .filter((a) => a.baseUrl || a.hasApiKey)
                                  .map((a) => ({
                                    value: a.id,
                                    label: `API: ${a.label} (${a.apiFormat || 'openai-compatible'})`,
                                    description: a.baseUrl || undefined,
                                  })),
                              ]}
                            />
                          </div>
                        )}
                        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                            <span className="text-[var(--cgpt-text-secondary)]">Thinking levels:</span>
                            {(['off', 'minimal', 'low', 'medium', 'high', 'max'] as ThinkingLevel[]).map((lvl) => {
                              const checked = modelThinkingLevels.includes(lvl);
                              return (
                                <button
                                  key={lvl}
                                  type="button"
                                  onClick={() =>
                                    setModelThinkingLevels((prev) =>
                                      prev.includes(lvl)
                                        ? prev.filter((x) => x !== lvl)
                                        : [...prev, lvl]
                                    )
                                  }
                                  className={`rounded-full border px-2 py-0.5 capitalize transition ${
                                    checked
                                      ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-400'
                                      : 'border-[var(--cgpt-border)] text-[var(--cgpt-text-muted)] hover:bg-[var(--cgpt-surface)]'
                                  }`}
                                >
                                  {lvl}
                                </button>
                              );
                            })}
                          </div>
                          {modelThinkingLevels.length > 0 && (
                            <div className="w-40">
                              <ThemedSelect<ThinkingLevel>
                                value={
                                  modelDefaultThinking && modelThinkingLevels.includes(modelDefaultThinking)
                                    ? modelDefaultThinking
                                    : modelThinkingLevels[0]
                                }
                                onChange={(v) => setModelDefaultThinking(v)}
                                options={modelThinkingLevels.map((lvl) => ({
                                  value: lvl,
                                  label: `Default: ${lvl}`,
                                }))}
                              />
                            </div>
                          )}
                        </div>
                        {rawModelId.trim() && (
                          <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-[var(--cgpt-text-secondary)]">
                            <span>User Preview:</span>
                            <ModelIcon iconKey={previewIcon} className="h-3.5 w-3.5" />
                            <span className="font-medium text-[var(--cgpt-text)]">{previewName}</span>
                            <span className="rounded bg-[var(--cgpt-surface)] px-1.5 py-0.5 text-[10px] text-[var(--cgpt-text-muted)]">
                              Group: {previewGroup.label}
                            </span>
                          </div>
                        )}
                      </div>

                      <div className="space-y-1.5">
                        {providerModels.map((m) => {
                          const resolvedGroup = resolveModelProviderGroup(m);
                          const isEditing = editingModel?.id === m.id;
                          return (
                          <div
                            key={m.id}
                            className="rounded-xl border border-[var(--cgpt-border)] px-3 py-2.5 text-xs"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex min-w-0 items-center gap-2.5">
                                <ModelIcon iconKey={m.iconKey} className="h-4 w-4 shrink-0" />
                                <div className="min-w-0">
                                  <div className="flex flex-wrap items-center gap-1.5 font-medium text-[var(--cgpt-text)]">
                                    <span>{m.displayName}</span>
                                    <span className="rounded bg-[var(--cgpt-surface)] px-1.5 py-0.5 text-[10px] text-[var(--cgpt-text-secondary)]">
                                      {resolvedGroup.label}
                                    </span>
                                    {typeof m.temperature === 'number' && (
                                      <span className="rounded bg-[var(--cgpt-surface)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--cgpt-text-muted)]">
                                        temp {m.temperature}
                                      </span>
                                    )}
                                    {m.systemPrompt && (
                                      <span className="rounded bg-[var(--cgpt-surface)] px-1.5 py-0.5 text-[10px] text-[var(--cgpt-text-muted)]">
                                        systemPrompt
                                      </span>
                                    )}
                                    {m.thinkingLevels && m.thinkingLevels.length > 0 && (
                                      <span className="rounded bg-[var(--cgpt-surface)] px-1.5 py-0.5 text-[10px] text-[var(--cgpt-text-muted)]">
                                        thinking: {m.thinkingLevels.join('/')}
                                      </span>
                                    )}
                                    {m.accountId && (
                                      <span className="rounded bg-cyan-500/15 px-1.5 py-0.5 text-[10px] text-cyan-400">
                                        {accounts.find((a) => a.id === m.accountId)?.label || 'API Endpoint'}
                                      </span>
                                    )}
                                  </div>
                                  <div className="font-mono text-[11px] text-[var(--cgpt-text-muted)]">
                                    {m.rawModelId} • {m.source}
                                  </div>
                                </div>
                              </div>
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setEditingModel(
                                      isEditing
                                        ? null
                                        : {
                                            id: m.id,
                                            displayName: m.displayName,
                                            iconKey: m.iconKey,
                                            providerGroup: m.providerGroup ?? '',
                                          }
                                    )
                                  }
                                  title="Edit display name, icon, or provider group"
                                  className="rounded-lg p-1.5 text-[var(--cgpt-text-muted)] hover:bg-[var(--cgpt-surface)] hover:text-[var(--cgpt-text)]"
                                >
                                  <Pencil className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={async () => {
                                    await adminSaveModel({ ...m, enabled: !m.enabled });
                                    await loadAll();
                                    await onModelsUpdated();
                                    notifySaved(m.enabled ? 'Model hidden' : 'Model enabled');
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

                            {isEditing && editingModel && (
                              <div className="mt-2.5 flex flex-wrap items-center gap-2 border-t border-[var(--cgpt-border)]/70 pt-2.5">
                                <input
                                  value={editingModel.displayName}
                                  onChange={(e) =>
                                    setEditingModel({ ...editingModel, displayName: e.target.value })
                                  }
                                  placeholder="Display name"
                                  className="min-w-[160px] flex-1 rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-2.5 py-1.5 text-xs outline-none"
                                />
                                <div className="w-36">
                                  <ThemedSelect
                                    value={editingModel.iconKey}
                                    onChange={(v) =>
                                      setEditingModel({
                                        ...editingModel,
                                        iconKey: v as ModelIconKey,
                                      })
                                    }
                                    options={[
                                      { value: 'gemini', label: 'Gemini' },
                                      { value: 'openai', label: 'OpenAI' },
                                      { value: 'claude', label: 'Claude' },
                                      { value: 'deepseek', label: 'DeepSeek' },
                                      { value: 'qwen', label: 'Qwen' },
                                      { value: 'codex', label: 'Codex' },
                                      { value: 'opencode', label: 'OpenCode' },
                                      { value: 'llama', label: 'Llama' },
                                      { value: 'mistral', label: 'Mistral' },
                                      { value: 'sandbox', label: 'Ensemble' },
                                      { value: 'spark', label: 'Other' },
                                    ]}
                                  />
                                </div>
                                <input
                                  value={editingModel.providerGroup}
                                  onChange={(e) =>
                                    setEditingModel({
                                      ...editingModel,
                                      providerGroup: e.target.value,
                                    })
                                  }
                                  placeholder="Auto group (override optional)"
                                  className="min-w-[160px] flex-1 rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-2.5 py-1.5 text-xs outline-none"
                                />
                                <button
                                  type="button"
                                  onClick={async () => {
                                    await adminSaveModel({
                                      ...m,
                                      displayName: editingModel.displayName.trim() || m.displayName,
                                      iconKey: editingModel.iconKey,
                                      providerGroup: editingModel.providerGroup.trim() || null,
                                      source: 'manual',
                                    });
                                    setEditingModel(null);
                                    await loadAll();
                                    await onModelsUpdated();
                                    notifySaved('Model updated');
                                  }}
                                  className="rounded-full bg-[var(--cgpt-text)] px-3 py-1.5 text-[11px] font-semibold text-[var(--cgpt-bg)]"
                                >
                                  Save
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setEditingModel(null)}
                                  className="rounded-full border border-[var(--cgpt-border)] px-3 py-1.5 text-[11px] hover:bg-[var(--cgpt-surface)]"
                                >
                                  Cancel
                                </button>
                              </div>
                            )}
                          </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* TAB 2: ACP REGISTRY */}
              {tab === 'registry' && (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--cgpt-border)] p-4">
                    <div>
                      <h3 className="text-sm font-semibold">Official ACP Agent Registry</h3>
                      <p className="mt-0.5 text-xs text-[var(--cgpt-text-muted)]">
                        One-click install verified ACP harnesses (binary SHA-256 archives, npx, or uvx) and mount them read-only into isolated chat containers.
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <div className="relative">
                        <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--cgpt-text-muted)]" />
                        <input
                          value={registryQuery}
                          onChange={(e) => {
                            const val = e.target.value;
                            setRegistryQuery(val);
                            void loadRegistry(val);
                          }}
                          placeholder="Search ACP agents..."
                          className="rounded-xl border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] py-1.5 pl-8 pr-3 text-xs outline-none"
                        />
                      </div>
                      <button
                        type="button"
                        onClick={() => loadRegistry(registryQuery)}
                        disabled={registryLoading}
                        className="inline-flex items-center gap-1.5 rounded-full border border-[var(--cgpt-border)] px-3 py-1.5 text-xs font-medium hover:bg-[var(--cgpt-surface)] disabled:opacity-50"
                      >
                        {registryLoading ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <RefreshCw className="h-3.5 w-3.5" />
                        )}
                        Refresh
                      </button>
                    </div>
                  </div>

                  {registryFeedback && (
                    <div className="rounded-xl border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]/60 px-3.5 py-2.5 text-xs text-[var(--cgpt-text-secondary)]">
                      {registryFeedback}
                    </div>
                  )}

                  {registryLoading && registryAgents.length === 0 ? (
                    <div className="flex items-center justify-center py-12 text-xs text-[var(--cgpt-text-muted)]">
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      Fetching official ACP registry...
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                      {registryAgents.map((agent) => {
                        const installedProvider = providers.find((p) => p.registryAgentId === agent.id);
                        const isInstalling = installingAgentId === agent.id;
                        return (
                          <div
                            key={agent.id}
                            className="flex flex-col justify-between rounded-2xl border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]/30 p-4 text-xs"
                          >
                            <div>
                              <div className="flex items-start justify-between gap-2">
                                <div className="flex items-center gap-2.5">
                                  {agent.icon ? (
                                    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)] p-1.5">
                                      <img
                                        src={agent.icon}
                                        alt=""
                                        className="h-5 w-5 object-contain"
                                      />
                                    </div>
                                  ) : (
                                    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]">
                                      <ModelIcon iconKey={previewModelIcon(agent.id)} className="h-5 w-5" />
                                    </div>
                                  )}
                                  <div>
                                    <div className="flex items-center gap-1.5 font-semibold text-[var(--cgpt-text)]">
                                      <span>{agent.name}</span>
                                      <span className="rounded bg-[var(--cgpt-surface)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--cgpt-text-muted)]">
                                        v{agent.version}
                                      </span>
                                    </div>
                                    <div className="font-mono text-[10.5px] text-[var(--cgpt-text-muted)]">
                                      {agent.id} • {agent.distributionKinds.join(' / ')}
                                      {agent.license ? ` • ${agent.license}` : ''}
                                    </div>
                                  </div>
                                </div>
                                {agent.installedVersion && (
                                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-400">
                                    <CheckCircle2 className="h-3 w-3" />
                                    Installed
                                  </span>
                                )}
                              </div>
                              <p className="mt-2.5 line-clamp-2 text-[11.5px] leading-relaxed text-[var(--cgpt-text-secondary)]">
                                {agent.description}
                              </p>
                            </div>

                            <div className="mt-3 flex items-center justify-between border-t border-[var(--cgpt-border)] pt-3">
                              <div className="flex items-center gap-2 text-[11px] text-[var(--cgpt-text-muted)]">
                                {!agent.supportedOnCurrentPlatform && (
                                  <span className="text-amber-400">Unsupported arch</span>
                                )}
                                {agent.repository && (
                                  <a
                                    href={agent.repository}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="inline-flex items-center gap-1 hover:text-[var(--cgpt-text)]"
                                  >
                                    <ExternalLink className="h-3 w-3" />
                                    Repo
                                  </a>
                                )}
                              </div>
                              <div className="flex items-center gap-2">
                                {installedProvider ? (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setConfirmAction({
                                        title: `Uninstall ${agent.name}?`,
                                        description: `Remove installed binary/config for "${agent.name}" and its provider entry?`,
                                        label: 'Uninstall',
                                        run: async () => {
                                          await adminUninstallRegistryAgent(installedProvider.id);
                                          await loadAll();
                                          await loadRegistry(registryQuery);
                                          await onModelsUpdated();
                                        },
                                      })
                                    }
                                    className="inline-flex items-center gap-1 rounded-full border border-rose-500/40 px-3 py-1 text-[11px] font-medium text-rose-400 hover:bg-rose-500/10"
                                  >
                                    <Trash2 className="h-3 w-3" />
                                    Uninstall
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    disabled={isInstalling || !agent.supportedOnCurrentPlatform}
                                    onClick={() => handleInstallRegistryAgent(agent.id)}
                                    className="inline-flex items-center gap-1.5 rounded-full bg-[var(--cgpt-text)] px-3.5 py-1.5 text-[11px] font-semibold text-[var(--cgpt-bg)] disabled:opacity-50"
                                  >
                                    {isInstalling ? (
                                      <Loader2 className="h-3 w-3 animate-spin" />
                                    ) : (
                                      <Plus className="h-3 w-3" />
                                    )}
                                    {isInstalling ? 'Installing...' : 'Install'}
                                  </button>
                                )}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* TAB 3: ACCOUNTS & RATE-LIMIT ROTATION */}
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
                    <h3 className="mb-1 text-sm font-semibold">
                      {currentProvider.id === 'ensemble-sandbox'
                        ? `Ensemble Harness APIs & Endpoints (${providerAccounts.length})`
                        : `Configured Accounts for ${currentProvider.name} (${providerAccounts.length})`}
                    </h3>
                    {currentProvider.id === 'ensemble-sandbox' && (
                      <p className="mb-3 text-xs text-[var(--cgpt-text-muted)]">
                        Add any combination of OpenAI-compatible, Anthropic, Gemini, OpenRouter, or local Ollama URLs and keys. Ensemble executes models inside isolated per-chat containers with full workspace tools, port forwarding, and automatic rate-limit failover.
                      </p>
                    )}

                    {currentProvider.id === 'ensemble-sandbox' ? (
                      <div className="mb-4 space-y-2.5 rounded-xl border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]/40 p-3">
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                          <span className="text-[var(--cgpt-text-muted)]">Quick presets:</span>
                          {[
                            {
                              label: 'OpenCode Go',
                              apiFormat: 'openai-compatible' as ApiFormat,
                              baseUrl: 'https://opencode.ai/zen/go/v1',
                            },
                            {
                              label: 'OpenAI',
                              apiFormat: 'openai-compatible' as ApiFormat,
                              baseUrl: 'https://api.openai.com/v1',
                            },
                            {
                              label: 'Anthropic',
                              apiFormat: 'anthropic' as ApiFormat,
                              baseUrl: 'https://api.anthropic.com',
                            },
                            {
                              label: 'Gemini',
                              apiFormat: 'gemini' as ApiFormat,
                              baseUrl: 'https://generativelanguage.googleapis.com',
                            },
                          ].map((preset) => (
                            <button
                              key={preset.label}
                              type="button"
                              onClick={() => {
                                setAccLabel(preset.label);
                                setAccApiFormat(preset.apiFormat);
                                setAccBaseUrl(preset.baseUrl);
                              }}
                              className="rounded-full border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)]/70 px-2.5 py-0.5 text-[11px] font-medium text-[var(--cgpt-text-secondary)] hover:bg-[var(--cgpt-surface)] hover:text-[var(--cgpt-text)]"
                            >
                              {preset.label}
                            </button>
                          ))}
                        </div>
                        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                          <input
                            value={accLabel}
                            onChange={(e) => setAccLabel(e.target.value)}
                            placeholder="Label (e.g. OpenAI, OpenRouter, Local Ollama)"
                            className="rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-2.5 py-2 text-xs outline-none"
                          />
                          <ThemedSelect<ApiFormat>
                            value={accApiFormat}
                            onChange={setAccApiFormat}
                            options={[
                              { value: 'openai-compatible', label: 'OpenAI-Compatible (/v1)' },
                              { value: 'anthropic', label: 'Anthropic Messages' },
                              { value: 'gemini', label: 'Google Gemini' },
                            ]}
                          />
                          <input
                            type="number"
                            min={1}
                            value={accPriority}
                            onChange={(e) => setAccPriority(Number(e.target.value))}
                            placeholder="Priority (1 = first)"
                            className="rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-2.5 py-2 text-xs outline-none"
                          />
                        </div>
                        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                          <input
                            value={accBaseUrl}
                            onChange={(e) => setAccBaseUrl(e.target.value)}
                            placeholder={
                              accApiFormat === 'anthropic'
                                ? 'Base URL (default https://api.anthropic.com)'
                                : accApiFormat === 'gemini'
                                  ? 'Base URL (default https://generativelanguage.googleapis.com)'
                                  : 'Base URL (e.g. https://api.openai.com/v1 or http://host.docker.internal:11434/v1)'
                            }
                            className="rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-2.5 py-2 font-mono text-xs outline-none"
                          />
                          <input
                            type="password"
                            value={accApiKey}
                            onChange={(e) => setAccApiKey(e.target.value)}
                            placeholder="API key (optional for local Ollama/vLLM)"
                            className="rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-2.5 py-2 font-mono text-xs outline-none"
                          />
                        </div>
                        <div className="flex flex-wrap justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => handleAddAccount(false, false)}
                            className="inline-flex items-center gap-1.5 rounded-full border border-[var(--cgpt-border)] px-3.5 py-1.5 text-xs font-medium hover:bg-[var(--cgpt-surface)]"
                          >
                            <Plus className="h-3.5 w-3.5" />
                            Add API
                          </button>
                          <button
                            type="button"
                            onClick={() => handleAddAccount(false, true)}
                            className="inline-flex items-center gap-1.5 rounded-full bg-[var(--cgpt-text)] px-3.5 py-1.5 text-xs font-semibold text-[var(--cgpt-bg)]"
                          >
                            <ScanSearch className="h-3.5 w-3.5" />
                            Add & Scan Models
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="mb-4 space-y-3 rounded-xl border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]/40 p-3">
                        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                          <input
                            value={accLabel}
                            onChange={(e) => setAccLabel(e.target.value)}
                            placeholder={
                              currentProvider.kind === 'acp'
                                ? `Account label (e.g. OAuth Account ${providerAccounts.length + 1})`
                                : 'Account label (e.g. Primary Account)'
                            }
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
                          {currentProvider.kind !== 'acp' ? (
                            <input
                              type="password"
                              value={accApiKey}
                              onChange={(e) => setAccApiKey(e.target.value)}
                              placeholder="API key"
                              className="rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-2.5 py-2 font-mono text-xs outline-none"
                            />
                          ) : (
                            <button
                              type="button"
                              onClick={() => handleAddAccount(true)}
                              className="inline-flex items-center justify-center gap-1.5 rounded-full bg-[var(--cgpt-text)] px-3.5 py-2 text-xs font-semibold text-[var(--cgpt-bg)]"
                            >
                              <LogIn className="h-3.5 w-3.5" />
                              Add & Connect Account
                            </button>
                          )}
                        </div>

                        {currentProvider.kind === 'acp' && (
                          <div className="flex items-center justify-between text-[11px] text-[var(--cgpt-text-muted)]">
                            <span>
                              Connect via this server&apos;s OAuth, API key, CLI device auth, or the in-browser interactive shell inside an isolated account home.
                            </span>
                            <button
                              type="button"
                              onClick={() => setShowManualCreds((v) => !v)}
                              className="shrink-0 font-medium text-[var(--cgpt-text-secondary)] underline-offset-2 hover:underline"
                            >
                              {showManualCreds ? 'Hide manual key / env' : 'Use API key / env vars instead'}
                            </button>
                          </div>
                        )}

                        {(currentProvider.kind !== 'acp' || showManualCreds) && (
                          <div className="space-y-2 pt-1">
                            {currentProvider.kind === 'acp' && (
                              <input
                                type="password"
                                value={accApiKey}
                                onChange={(e) => setAccApiKey(e.target.value)}
                                placeholder="Optional API key / token"
                                className="w-full rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-2.5 py-2 font-mono text-xs outline-none"
                              />
                            )}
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
                                onClick={() => handleAddAccount(false)}
                                className="inline-flex items-center gap-1.5 rounded-full bg-[var(--cgpt-text)] px-3.5 py-1.5 text-xs font-semibold text-[var(--cgpt-bg)]"
                              >
                                <Plus className="h-3.5 w-3.5" />
                                Add Account
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    )}

                    <div className="space-y-2">
                      {authFeedback && (
                        <div className="mb-3 rounded-xl border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]/60 px-3 py-2 text-xs text-[var(--cgpt-text-secondary)]">
                          {authFeedback}
                        </div>
                      )}
                      {providerAccounts.length === 0 ? (
                        <p className="text-xs text-[var(--cgpt-text-muted)]">
                          No accounts added yet. Add 1 or more accounts to enable multi-account failover.
                        </p>
                      ) : (
                        providerAccounts.map((acc) => {
                          const authBadgeClass =
                            acc.authState === 'authenticated'
                              ? 'bg-emerald-500/15 text-emerald-400'
                              : acc.authState === 'not_required'
                                ? 'bg-sky-500/15 text-sky-400'
                                : acc.authState === 'unauthenticated'
                                  ? 'bg-rose-500/15 text-rose-400'
                                  : 'bg-[var(--cgpt-surface)] text-[var(--cgpt-text-muted)]';
                          return (
                            <div
                              key={acc.id}
                              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--cgpt-border)] p-3 text-xs"
                            >
                              <div>
                                <div className="flex flex-wrap items-center gap-2 font-medium">
                                  <span className="rounded bg-[var(--cgpt-surface)] px-1.5 py-0.5 font-mono text-[10px]">
                                    #{acc.priority}
                                  </span>
                                  <span>{acc.label}</span>
                                  {acc.apiFormat && (
                                    <span className="rounded bg-indigo-500/15 px-1.5 py-0.5 font-mono text-[10px] text-indigo-400">
                                      {acc.apiFormat}
                                    </span>
                                  )}
                                  <span
                                    className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                                      acc.status === 'active'
                                        ? 'bg-emerald-500/15 text-emerald-400'
                                        : 'bg-amber-500/15 text-amber-400'
                                    }`}
                                  >
                                    {acc.status}
                                  </span>
                                  {currentProvider.kind === 'acp' && currentProvider.id !== 'ensemble-sandbox' && (
                                    <span className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${authBadgeClass}`}>
                                      auth: {acc.authState || 'unknown'}
                                    </span>
                                  )}
                                </div>
                                <div className="mt-0.5 font-mono text-[11px] text-[var(--cgpt-text-muted)]">
                                  {acc.baseUrl ? `${acc.baseUrl} • ` : ''}
                                  {acc.apiKeyMasked
                                    ? `Key: ${acc.apiKeyMasked}`
                                    : acc.baseUrl
                                      ? 'No API key'
                                      : `Isolated home: ${acc.authSubdir || acc.id}`}
                                  {acc.authAccounts?.find((a) => a.active)?.label
                                    ? ` • Signed in as ${acc.authAccounts.find((a) => a.active)?.label}`
                                    : ''}
                                  {acc.rateLimitedUntil
                                    ? ` • Resets ${new Date(acc.rateLimitedUntil).toLocaleTimeString()}`
                                    : ''}
                                </div>
                              </div>

                              <div className="flex flex-wrap items-center gap-1.5">
                                {currentProvider.id === 'ensemble-sandbox' && (acc.baseUrl || acc.hasApiKey) && (
                                  <button
                                    type="button"
                                    disabled={scanningAccountId === acc.id}
                                    onClick={() => handleScanAccount(acc.id, acc.label)}
                                    className="inline-flex items-center gap-1 rounded-full border border-[var(--cgpt-border)] px-2.5 py-1 text-[11px] hover:bg-[var(--cgpt-surface)] disabled:opacity-50"
                                  >
                                    {scanningAccountId === acc.id ? (
                                      <Loader2 className="h-3 w-3 animate-spin" />
                                    ) : (
                                      <ScanSearch className="h-3 w-3" />
                                    )}
                                    Scan Models
                                  </button>
                                )}
                                {currentProvider.kind === 'acp' && currentProvider.id !== 'ensemble-sandbox' && (
                                  <>
                                    {acc.authMethods && acc.authMethods.length > 1 && (
                                      <div className="w-40">
                                        <ThemedSelect
                                          value={selectedAuthMethods[acc.id] || acc.authMethods[0].id}
                                          onChange={(val) =>
                                            setSelectedAuthMethods((prev) => ({ ...prev, [acc.id]: val }))
                                          }
                                          options={acc.authMethods.map((m) => ({
                                            value: m.id,
                                            label: m.name,
                                            description: m.type,
                                          }))}
                                        />
                                      </div>
                                    )}
                                    <button
                                      type="button"
                                      disabled={discoveringAccountId === acc.id}
                                      onClick={() => handleDiscoverAuth(acc.id)}
                                      className="inline-flex items-center gap-1 rounded-full border border-[var(--cgpt-border)] px-2.5 py-1 text-[11px] hover:bg-[var(--cgpt-surface)] disabled:opacity-50"
                                    >
                                      {discoveringAccountId === acc.id ? (
                                        <Loader2 className="h-3 w-3 animate-spin" />
                                      ) : (
                                        <ScanSearch className="h-3 w-3" />
                                      )}
                                      Check Auth
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => handleStartLogin(acc)}
                                      className="inline-flex items-center gap-1 rounded-full bg-[var(--cgpt-text)] px-2.5 py-1 text-[11px] font-semibold text-[var(--cgpt-bg)]"
                                    >
                                      <LogIn className="h-3 w-3" />
                                      {acc.authState === 'authenticated' ? 'Reconnect' : 'Connect'}
                                    </button>
                                    {acc.authState === 'authenticated' && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setConfirmAction({
                                            title: 'Sign out ACP account?',
                                            description: `Sign out "${acc.label}" from ${currentProvider.name}?`,
                                            label: 'Sign Out',
                                            run: async () => {
                                              await adminLogoutAccount(acc.id);
                                              await loadAll();
                                            },
                                          })
                                        }
                                        className="inline-flex items-center gap-1 rounded-full border border-[var(--cgpt-border)] px-2.5 py-1 text-[11px] text-[var(--cgpt-text-secondary)] hover:bg-[var(--cgpt-surface)]"
                                      >
                                        <LogOut className="h-3 w-3" />
                                        Sign Out
                                      </button>
                                    )}
                                  </>
                                )}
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
                          );
                        })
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
                      <label className="inline-flex cursor-pointer items-center gap-2">
                        <input
                          type="checkbox"
                          checked={settings.ensembleMcpEnabled}
                          onChange={(e) =>
                            handleSaveSettings({ ensembleMcpEnabled: e.target.checked })
                          }
                          className="h-4 w-4 rounded"
                        />
                        <span>Expose Ensemble MCP Port Forwarder Server to all ACP sessions</span>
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
                      <div className="flex items-center gap-2">
                        <span>Port exposure limit (hours, 0 = unlimited):</span>
                        <input
                          type="number"
                          min={0}
                          step={0.5}
                          value={settings.portForwardRetentionHours}
                          onChange={(e) =>
                            setSettings({
                              ...settings,
                              portForwardRetentionHours: Number(e.target.value),
                            })
                          }
                          className="w-20 rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-2.5 py-1 text-xs outline-none"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            handleSaveSettings({
                              portForwardRetentionHours: settings.portForwardRetentionHours,
                            })
                          }
                          className="rounded-full bg-[var(--cgpt-text)] px-3 py-1 text-xs font-semibold text-[var(--cgpt-bg)]"
                        >
                          Save
                        </button>
                      </div>
                    </div>
                    <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-[var(--cgpt-border)]/70 pt-3 text-xs">
                      <span className="text-[var(--cgpt-text-secondary)]">
                        Public Site URL (optional, blank = auto-detect from browser requests):
                      </span>
                      <input
                        value={settings.publicBaseUrl || ''}
                        onChange={(e) =>
                          setSettings({
                            ...settings,
                            publicBaseUrl: e.target.value,
                          })
                        }
                        placeholder="https://chat.example.com"
                        className="min-w-[220px] flex-1 rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-2.5 py-1 font-mono text-xs outline-none"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          handleSaveSettings({
                            publicBaseUrl: settings.publicBaseUrl,
                          })
                        }
                        className="rounded-full bg-[var(--cgpt-text)] px-3 py-1 text-xs font-semibold text-[var(--cgpt-bg)]"
                      >
                        Save URL
                      </button>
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
                                {f.expiresAt ? ` • expires ${new Date(f.expiresAt).toLocaleString()}` : ''}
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
                      <label className="inline-flex cursor-pointer items-center gap-2">
                        <input
                          type="checkbox"
                          checked={settings.modelPickerSplitByProvider}
                          onChange={(e) =>
                            handleSaveSettings({ modelPickerSplitByProvider: e.target.checked })
                          }
                          className="h-4 w-4 rounded"
                        />
                        <span>Split Model Selector by Provider (Gemini, DeepSeek, Qwen, GPT, etc.)</span>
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
                    <h3 className="text-sm font-semibold">Workspace Files, Terminal &amp; Artifacts</h3>
                    <p className="mt-0.5 text-xs text-[var(--cgpt-text-muted)]">
                      Control per-chat container terminal &amp; file explorer access, upload quotas, and Claude-style workspace Artifact previews.
                    </p>
                    <div className="mt-3 flex flex-wrap items-center gap-5 text-xs">
                      <label className="inline-flex cursor-pointer items-center gap-2">
                        <input
                          type="checkbox"
                          checked={settings.workspaceExplorerEnabled}
                          onChange={(e) =>
                            handleSaveSettings({ workspaceExplorerEnabled: e.target.checked })
                          }
                          className="h-4 w-4 rounded"
                        />
                        <span>Enable Files &amp; Terminal Tab</span>
                      </label>
                      <label className="inline-flex cursor-pointer items-center gap-2">
                        <input
                          type="checkbox"
                          checked={settings.artifactsEnabled}
                          onChange={(e) =>
                            handleSaveSettings({ artifactsEnabled: e.target.checked })
                          }
                          className="h-4 w-4 rounded"
                        />
                        <span>Enable Workspace Artifacts (MCP &amp; Side Viewer)</span>
                      </label>
                      <div className="flex items-center gap-2">
                        <span>Max file upload size (MB):</span>
                        <input
                          type="number"
                          min={1}
                          max={200}
                          value={settings.maxUploadSizeMb}
                          onChange={(e) =>
                            setSettings({
                              ...settings,
                              maxUploadSizeMb: Number(e.target.value),
                            })
                          }
                          className="w-20 rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-2.5 py-1 text-xs outline-none"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            handleSaveSettings({
                              maxUploadSizeMb: settings.maxUploadSizeMb,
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
                    <h3 className="text-sm font-semibold">Chat Title Generation</h3>
                    <p className="mt-0.5 text-xs text-[var(--cgpt-text-muted)]">
                      Automatically generate descriptive titles after the first exchange using the chat&apos;s own model or a dedicated fast model.
                    </p>
                    <div className="mt-3 flex flex-wrap items-center gap-4 text-xs">
                      <label className="inline-flex cursor-pointer items-center gap-2">
                        <input
                          type="checkbox"
                          checked={settings.titleGenerationEnabled}
                          onChange={(e) =>
                            handleSaveSettings({ titleGenerationEnabled: e.target.checked })
                          }
                          className="h-4 w-4 rounded"
                        />
                        <span>Enable Automatic Title Generation</span>
                      </label>
                      <div className="flex min-w-[240px] flex-1 items-center gap-2">
                        <span className="shrink-0 text-[var(--cgpt-text-secondary)]">Title Model:</span>
                        <div className="w-64 max-w-full">
                          <ThemedSelect
                            value={settings.titleGenerationModelId || '__same__'}
                            onChange={(val) =>
                              handleSaveSettings({
                                titleGenerationModelId: val === '__same__' ? null : val,
                              })
                            }
                            options={[
                              {
                                value: '__same__',
                                label: 'Same model as chat (Default)',
                                description: 'Uses whichever model the user is chatting with',
                              },
                              ...models
                                .filter((m) => m.enabled)
                                .map((m) => ({
                                  value: m.id,
                                  label: m.displayName,
                                  description: m.rawModelId,
                                })),
                            ]}
                          />
                        </div>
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
                </motion.div>
              </AnimatePresence>
            </div>
          </motion.div>

          <ConfirmDialog
            open={Boolean(confirmAction)}
            title={confirmAction?.title || ''}
            description={confirmAction?.description || ''}
            confirmLabel={confirmAction?.label || 'Confirm'}
            secondaryLabel={confirmAction?.secondaryLabel}
            cancelLabel={confirmAction?.cancelLabel || 'Cancel'}
            destructive={confirmAction?.destructive ?? true}
            secondaryDestructive={Boolean(confirmAction?.secondaryLabel)}
            onCancel={() => setConfirmAction(null)}
            onSecondary={
              confirmAction?.onSecondary
                ? async () => {
                    const fn = confirmAction.onSecondary;
                    setConfirmAction(null);
                    if (fn) await fn();
                  }
                : undefined
            }
            onConfirm={async () => {
              const fn = confirmAction?.run;
              setConfirmAction(null);
              if (fn) await fn();
            }}
          />

          {/* Interactive ACP Connect Dialog */}
          <AnimatePresence>
            {activeAuthFlow && (() => {
              const activeMethodInfo = activeAuthFlow.availableMethods?.find(
                (m) => m.id === activeAuthFlow.methodId
              );
              const showInteractiveShell =
                activeAuthFlow.phase !== 'completed' &&
                Boolean(activeMethodInfo?.isShellFallback || activeAuthFlow.methodId === 'custom-cli-shell');

              return (
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                className="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
                onClick={requestCloseAuthFlow}
              >
                <motion.div
                  initial={{ opacity: 0, scale: 0.96, y: 10 }}
                  animate={{ opacity: 1, scale: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.96, y: 8 }}
                  transition={{ type: 'spring', stiffness: 400, damping: 34 }}
                  onClick={(e) => e.stopPropagation()}
                  className="flex max-h-[90dvh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] text-xs text-[var(--cgpt-text)] shadow-2xl"
                >
                  <div className="flex shrink-0 items-center justify-between border-b border-[var(--cgpt-border)] px-5 pb-3 pt-4">
                    <div className="flex items-center gap-2">
                      <Terminal className="h-4 w-4 text-emerald-400" />
                      <div>
                        <h4 className="text-sm font-semibold">Connect ACP Account</h4>
                        <p className="font-mono text-[11px] text-[var(--cgpt-text-muted)]">
                          Method: {activeMethodInfo?.name || activeAuthFlow.methodId} • Phase: {activeAuthFlow.phase}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setActiveAuthFlow(null)}
                      className="rounded-lg p-1.5 text-[var(--cgpt-text-muted)] hover:bg-[var(--cgpt-surface)]"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>

                  {activeAuthFlow.availableMethods && activeAuthFlow.availableMethods.length > 1 && (
                    <LayoutGroup id="authMethodTabs">
                      <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-[var(--cgpt-border)]/70 px-5 py-2.5">
                        {activeAuthFlow.availableMethods.map((m) => {
                          const isCurrent = m.id === activeAuthFlow.methodId;
                          return (
                            <button
                              key={m.id}
                              type="button"
                              onClick={async () => {
                                if (m.id === activeAuthFlow.methodId) return;
                                const seq = ++authSwitchSeqRef.current;
                                setElicitationValues({});
                                setAuthCodeInput('');
                                // Optimistically move pill & swap view immediately with zero lag
                                const isOptimisticShell =
                                  Boolean(m.isShellFallback) || m.id === 'custom-cli-shell';
                                setActiveAuthFlow((prev) =>
                                  prev
                                    ? {
                                        ...prev,
                                        methodId: m.id,
                                        phase: isOptimisticShell
                                          ? 'waiting_user'
                                          : m.type === 'env_var'
                                            ? 'waiting_user'
                                            : 'starting',
                                        message: m.description || `Switching to ${m.name}...`,
                                        error: null,
                                        authorizationUrl: null,
                                        terminalOutput: '',
                                        elicitationForm:
                                          m.type === 'env_var'
                                            ? {
                                                elicitationId: `env_opt_${m.id}`,
                                                message: `${m.name} Environment Credentials`,
                                                fields: (m.envVarNames?.length
                                                  ? m.envVarNames
                                                  : ['API_KEY']
                                                ).map((name) => ({
                                                  name,
                                                  title: name,
                                                  type: 'string',
                                                  required: true,
                                                  secret: true,
                                                })),
                                              }
                                            : null,
                                      }
                                    : null
                                );
                                try {
                                  const nextFlow = await adminStartAccountLogin(
                                    activeAuthFlow.accountId,
                                    m.id
                                  );
                                  if (authSwitchSeqRef.current === seq) {
                                    setActiveAuthFlow(nextFlow);
                                  }
                                } catch (err) {
                                  if (authSwitchSeqRef.current === seq) {
                                    setActiveAuthFlow((prev) =>
                                      prev
                                        ? {
                                            ...prev,
                                            phase: 'failed',
                                            error:
                                              err instanceof Error
                                                ? err.message
                                                : 'Failed to switch auth method.',
                                          }
                                        : null
                                    );
                                  }
                                }
                              }}
                              className={`relative rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                                isCurrent
                                  ? 'border-emerald-500/60 text-emerald-200'
                                  : 'border-[var(--cgpt-border)] text-[var(--cgpt-text-secondary)] hover:bg-[var(--cgpt-surface)]'
                              }`}
                              title={m.description || m.name}
                            >
                              {isCurrent && (
                                <motion.span
                                  layoutId="authMethodPill"
                                  transition={{ type: 'spring', stiffness: 460, damping: 34 }}
                                  className="absolute inset-0 rounded-full bg-emerald-500/20"
                                />
                              )}
                              <span className="relative z-10">{m.name}</span>
                            </button>
                          );
                        })}
                      </div>
                    </LayoutGroup>
                  )}

                  <SmoothModalBody>
                    <AnimatePresence mode="wait" initial={false}>
                      <motion.div
                        key={`${activeAuthFlow.methodId}-${showInteractiveShell ? 'shell' : activeAuthFlow.phase === 'completed' ? 'done' : 'form'}`}
                        initial={{ opacity: 0, y: 4 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: -4 }}
                        transition={{ duration: 0.14, ease: 'easeOut' }}
                        className="space-y-3"
                      >
                        {activeAuthFlow.message && (
                          <p className="text-xs text-[var(--cgpt-text-secondary)]">
                            {activeAuthFlow.message}
                          </p>
                        )}

                        {showInteractiveShell ? (
                          <AuthShellTerminal
                            accountId={activeAuthFlow.accountId}
                            initialCommand={
                              activeMethodInfo?.shellCommand ||
                              activeAuthFlow.defaultShellCommand ||
                              'bash'
                            }
                            onSaved={async () => {
                              const prov = providers.find((p) => p.id === activeAuthFlow.providerId);
                              if (prov?.autoScanModels) {
                                await adminScanProviderModels(prov.id).catch(() => {});
                                await onModelsUpdated();
                              }
                              await loadAll();
                              setActiveAuthFlow((prev) =>
                                prev
                                  ? {
                                      ...prev,
                                      phase: 'completed',
                                      error: null,
                                      message: 'Authenticated and saved in the isolated account volume.',
                                    }
                                  : null
                              );
                            }}
                          />
                        ) : (
                          <>
                    {activeAuthFlow.authorizationUrl && (
                      <div className="space-y-2 rounded-xl border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]/40 p-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="truncate font-mono text-[11px] text-[var(--cgpt-text-secondary)]">
                            {(() => {
                              try {
                                const u = new URL(activeAuthFlow.authorizationUrl);
                                return `${u.origin}${u.pathname}`;
                              } catch {
                                return 'OAuth Sign-In URL';
                              }
                            })()}
                          </span>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              onClick={async () => {
                                if (!activeAuthFlow.authorizationUrl) return;
                                const ok = await copyToClipboard(activeAuthFlow.authorizationUrl);
                                if (!ok) return;
                                setCopiedAuthUrl(true);
                                setTimeout(() => setCopiedAuthUrl(false), 1800);
                              }}
                              className="inline-flex items-center gap-1 rounded-full border border-[var(--cgpt-border)] px-2.5 py-1 text-[11px] hover:bg-[var(--cgpt-surface)]"
                            >
                              {copiedAuthUrl ? (
                                <Check className="h-3 w-3 text-emerald-400" />
                              ) : (
                                <Copy className="h-3 w-3" />
                              )}
                              {copiedAuthUrl ? 'Copied' : 'Copy'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setShowFullAuthUrl((v) => !v)}
                              className="inline-flex items-center gap-1 rounded-full border border-[var(--cgpt-border)] px-2.5 py-1 text-[11px] hover:bg-[var(--cgpt-surface)]"
                            >
                              {showFullAuthUrl ? (
                                <ChevronUp className="h-3 w-3" />
                              ) : (
                                <ChevronDown className="h-3 w-3" />
                              )}
                              {showFullAuthUrl ? 'Hide URL' : 'Show URL'}
                            </button>
                            <a
                              href={activeAuthFlow.authorizationUrl}
                              target="_blank"
                              rel="noreferrer"
                              onClick={() => {
                                if (activeAuthFlow.requiresBrowserConsent) {
                                  void handleSubmitAuthResponse('accept');
                                }
                              }}
                              className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500 px-3 py-1 text-[11px] font-semibold text-black hover:opacity-90"
                            >
                              <ExternalLink className="h-3 w-3" />
                              Open OAuth Sign-In Page
                            </a>
                          </div>
                        </div>
                        {showFullAuthUrl && (
                          <div className="max-h-24 overflow-y-auto rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] p-2 font-mono text-[10.5px] break-all text-emerald-400">
                            {activeAuthFlow.authorizationUrl}
                          </div>
                        )}
                      </div>
                    )}

                    {activeAuthFlow.terminalOutput && (
                      <pre className="max-h-40 overflow-auto rounded-xl border border-[var(--cgpt-border)] bg-black/50 p-3 font-mono text-[11px] text-emerald-300">
                        {activeAuthFlow.terminalOutput}
                      </pre>
                    )}

                    {activeAuthFlow.elicitationForm && (
                      <div className="space-y-2.5 rounded-xl border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]/30 p-3">
                        <div className="font-medium text-[var(--cgpt-text)]">
                          {activeAuthFlow.elicitationForm.message}
                        </div>
                        {activeAuthFlow.elicitationForm.fields.map((field) => (
                          <div key={field.name}>
                            <label className="mb-1 block text-[11px] font-medium text-[var(--cgpt-text-secondary)]">
                              {field.title}
                              {field.required ? ' *' : ''}
                            </label>
                            <input
                              type={field.secret ? 'password' : 'text'}
                              value={elicitationValues[field.name] ?? ''}
                              onChange={(e) =>
                                setElicitationValues((prev) => ({
                                  ...prev,
                                  [field.name]: e.target.value,
                                }))
                              }
                              className="w-full rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-2.5 py-1.5 font-mono text-xs outline-none"
                            />
                          </div>
                        ))}
                        <div className="flex justify-end gap-2 pt-1">
                          <button
                            type="button"
                            disabled={submittingAuthInput}
                            onClick={() => handleSubmitAuthResponse('decline')}
                            className="rounded-full border border-[var(--cgpt-border)] px-3 py-1.5 text-[11px] font-medium hover:bg-[var(--cgpt-surface)]"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={submittingAuthInput}
                            onClick={() => handleSubmitAuthResponse('accept')}
                            className="rounded-full bg-[var(--cgpt-text)] px-3.5 py-1.5 text-[11px] font-semibold text-[var(--cgpt-bg)] disabled:opacity-50"
                          >
                            Submit Credentials
                          </button>
                        </div>
                      </div>
                    )}

                    {(activeAuthFlow.needsCodeInput || activeAuthFlow.needsCallbackRelay) &&
                      !activeAuthFlow.elicitationForm &&
                      activeAuthFlow.phase !== 'completed' && (
                        <div className="space-y-2 rounded-xl border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]/30 p-3">
                          <label className="block text-[11px] font-medium text-[var(--cgpt-text-secondary)]">
                            Paste OAuth callback URL (`http://localhost:...`), authorization code, or prompt input:
                          </label>
                          <div className="flex gap-2">
                            <input
                              value={authCodeInput}
                              onChange={(e) => setAuthCodeInput(e.target.value)}
                              placeholder="http://localhost:.../callback?code=... or auth code"
                              className="flex-1 rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-2.5 py-1.5 font-mono text-xs outline-none"
                            />
                            <button
                              type="button"
                              disabled={submittingAuthInput || !authCodeInput.trim()}
                              onClick={() => {
                                const trimmed = authCodeInput.trim();
                                const isLoopbackUrl = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//i.test(trimmed);
                                void handleSubmitAuthResponse(
                                  'accept',
                                  isLoopbackUrl ? { callbackUrl: trimmed } : { input: trimmed }
                                );
                              }}
                              className="rounded-full bg-[var(--cgpt-text)] px-3.5 py-1.5 text-[11px] font-semibold text-[var(--cgpt-bg)] disabled:opacity-50"
                            >
                              Complete OAuth
                            </button>
                          </div>
                        </div>
                      )}

                    {activeAuthFlow.error && (
                      <div className="space-y-2 rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                        <div>{activeAuthFlow.error}</div>
                        <button
                          type="button"
                          onClick={async () => {
                            const nextFlow = await adminStartAccountLogin(
                              activeAuthFlow.accountId,
                              'custom-cli-shell'
                            );
                            setActiveAuthFlow(nextFlow);
                          }}
                          className="inline-flex items-center gap-1.5 rounded-full border border-rose-400/40 bg-black/30 px-2.5 py-1 text-[11px] font-medium text-rose-100 hover:bg-black/50"
                        >
                          <Terminal className="h-3 w-3" />
                          Open Interactive CLI Shell Instead
                        </button>
                      </div>
                    )}

                    {(activeAuthFlow.phase === 'starting' || activeAuthFlow.phase === 'verifying') && (
                      <div className="flex items-center gap-2 text-xs text-[var(--cgpt-text-muted)]">
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        <span>Communicating with ACP harness...</span>
                      </div>
                    )}
                      </>
                    )}

                    {activeAuthFlow.phase === 'completed' && (
                      <div className="flex items-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">
                        <CheckCircle2 className="h-4 w-4 shrink-0" />
                        <span>Authenticated and persisted in the isolated account volume.</span>
                      </div>
                    )}
                      </motion.div>
                    </AnimatePresence>
                  </SmoothModalBody>

                  <div className="flex shrink-0 justify-end border-t border-[var(--cgpt-border)] px-5 pb-4 pt-3">
                    <button
                      type="button"
                      onClick={() => setActiveAuthFlow(null)}
                      className="rounded-full border border-[var(--cgpt-border)] px-4 py-1.5 text-xs font-medium hover:bg-[var(--cgpt-surface)]"
                    >
                      {activeAuthFlow.phase === 'completed' ? 'Done' : 'Close'}
                    </button>
                  </div>
                </motion.div>
              </motion.div>
              );
            })()}
          </AnimatePresence>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
