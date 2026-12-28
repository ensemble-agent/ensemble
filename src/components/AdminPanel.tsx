import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, LayoutGroup, motion } from 'framer-motion';
import {
  BookOpen,
  Bot,
  Box,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Cpu,
  ExternalLink,
  Globe,
  KeyRound,
  Layers,
  Loader2,
  LogIn,
  LogOut,
  MonitorPlay,
  MonitorSmartphone,
  Network,
  Package,
  Plug,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  ScanSearch,
  Search,
  Settings2,
  ShieldCheck,
  Sparkles,
  Terminal,
  Trash2,
  Users,
  X,
  ScrollText,
} from 'lucide-react';
import { inferModelIcon } from '../../shared/model-providers';
import type {
  AcpAuthFlowState,
  AcpRegistryAgent,
  AdminUserSummary,
  AgentConfig,
  ApiFormat,
  CustomPrompt,
  CustomSkill,
  LiveVoicePreset,
  ManagedContainerInfo,
  McpServerConfig,
  ModelEntry,
  PermissionPolicy,
  PortForward,
  ProviderAccount,
  ProviderConfig,
  ProviderKind,
  SiteSettings,
  SpeechApiPreset,
  SpeechEngineMode,
} from '../../shared/types';
import {
  adminCompleteManualAccountAuth,
  adminDeleteAccount,
  adminDeleteForward,
  adminDeleteProvider,
  adminDiscoverAccountAuth,
  adminFetchAccounts,
  adminFetchAgents,
  adminFetchContainers,
  adminFetchForwards,
  adminFetchMcpServers,
  adminFetchModels,
  adminFetchPrompts,
  adminFetchProviders,
  adminFetchRegistry,
  adminFetchSettings,
  adminFetchSkills,
  adminFetchUsers,
  adminInstallRegistryAgent,
  adminLogoutAccount,
  adminPollAuthFlow,
  adminReapContainers,
  adminRemoveContainer,
  adminResetAccount,
  adminRespondAuthFlow,
  adminSaveAccount,
  adminSaveProvider,
  adminScanAccountModels,
  adminScanProviderModels,
  adminStartAccountLogin,
  adminStopContainer,
  adminTestLiveVoice,
  adminUninstallRegistryAgent,
  adminUpdateSettings,
  transcribeAudioBlob,
} from '../lib/api';
import { encodeWavPcm16 } from '../lib/audio';
import { copyToClipboard } from '../lib/clipboard';
import { useHorizontalWheelScroll } from '../lib/horizontalScroll';
import { notifySaved } from '../lib/toast';
import { speakTextWithMode, clearSpeechAudioCache, unlockSpeechAudio } from '../lib/tts';
import { AuthShellTerminal } from './AuthShellTerminal';
import { ConfirmDialog } from './ConfirmDialog';
import { ModelIcon } from './ModelIcon';
import { ThemedSelect } from './ThemedSelect';
import { AgentsTab } from './admin/AgentsTab';
import { BrowserTab } from './admin/BrowserTab';
import { McpServersTab } from './admin/McpServersTab';
import { LogsTab } from './admin/LogsTab';
import { ModelsTab } from './admin/ModelsTab';
import { PromptsTab } from './admin/PromptsTab';
import { RemoteDevicesTab } from './admin/RemoteDevicesTab';
import { SkillsTab } from './admin/SkillsTab';
import { UsersTab } from './admin/UsersTab';
import { WebSearchTab } from './admin/WebSearchTab';
import {
  ADMIN_BADGE,
  ADMIN_BTN,
  ADMIN_CARD,
  ADMIN_INPUT,
  ADMIN_TEXTAREA,
  ADMIN_WARNING,
  AdminSwitch,
  SpringCollapse,
  formatAuthMethodTypeLabel,
} from './admin/adminUi';

type AdminTab =
  | 'models'
  | 'agents'
  | 'prompts'
  | 'skills'
  | 'mcp'
  | 'providers'
  | 'accounts'
  | 'registry'
  | 'users'
  | 'containers'
  | 'forwards'
  | 'web'
  | 'browser'
  | 'devices'
  | 'logs'
  | 'settings';

interface AdminPanelProps {
  open: boolean;
  onClose: () => void;
  onModelsUpdated: () => Promise<void>;
  onSettingsUpdated: () => Promise<void>;
  onPromptsUpdated?: () => Promise<void>;
  onSkillsUpdated?: () => Promise<void>;
  currentUserId?: string;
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
  onPromptsUpdated,
  onSkillsUpdated,
  currentUserId,
}: AdminPanelProps) {
  const [tab, setTab] = useState<AdminTab>('models');
  const [providers, setProviders] = useState<ProviderConfig[]>([]);
  const [models, setModels] = useState<ModelEntry[]>([]);
  const [agents, setAgents] = useState<AgentConfig[]>([]);
  const [prompts, setPrompts] = useState<CustomPrompt[]>([]);
  const [skills, setSkills] = useState<CustomSkill[]>([]);
  const [mcpServers, setMcpServers] = useState<McpServerConfig[]>([]);
  const [accounts, setAccounts] = useState<ProviderAccount[]>([]);
  const [containers, setContainers] = useState<ManagedContainerInfo[]>([]);
  const [forwards, setForwards] = useState<PortForward[]>([]);
  const [users, setUsers] = useState<AdminUserSummary[]>([]);
  const [settings, setSettings] = useState<SiteSettings | null>(null);
  const [savedSettingsSnapshot, setSavedSettingsSnapshot] = useState<SiteSettings | null>(null);
  const [enforcementWarning, setEnforcementWarning] = useState<string | null>(null);
  const [subTabDirty, setSubTabDirty] = useState(false);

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
  const [pContextWindow, setPContextWindow] = useState('');
  const [pDefaultPermission, setPDefaultPermission] = useState<PermissionPolicy | ''>('');
  const [pMaxPermission, setPMaxPermission] = useState<PermissionPolicy | ''>('');

  // Add account / API endpoint form
  const [accLabel, setAccLabel] = useState('');
  const [accPriority, setAccPriority] = useState(1);
  const [accApiFormat, setAccApiFormat] = useState<ApiFormat>('openai-compatible');
  const [accBaseUrl, setAccBaseUrl] = useState('');
  const [accApiKey, setAccApiKey] = useState('');
  const [accEnvText, setAccEnvText] = useState('');
  const [showManualCreds, setShowManualCreds] = useState(false);
  const [scanningAccountId, setScanningAccountId] = useState<string | null>(null);

  // Official ACP Registry
  const [registryAgents, setRegistryAgents] = useState<AcpRegistryAgent[]>([]);
  const [registryQuery, setRegistryQuery] = useState('');
  const [registryLoading, setRegistryLoading] = useState(false);
  const [installingAgentId, setInstallingAgentId] = useState<string | null>(null);
  const [registryFeedback, setRegistryFeedback] = useState<string | null>(null);

  // ACP account authentication state
  const [selectedAuthMethods, setSelectedAuthMethods] = useState<Record<string, string>>({});
  const [discoveringAccountId, setDiscoveringAccountId] = useState<string | null>(null);
  const [authFeedback, setAuthFeedback] = useState<string | null>(null);
  const [activeAuthFlow, setActiveAuthFlow] = useState<AcpAuthFlowState | null>(null);
  const [elicitationValues, setElicitationValues] = useState<Record<string, string>>({});
  const [authCodeInput, setAuthCodeInput] = useState('');
  const [submittingAuthInput, setSubmittingAuthInput] = useState(false);
  const [showFullAuthUrl, setShowFullAuthUrl] = useState(false);
  const [copiedAuthUrl, setCopiedAuthUrl] = useState(false);
  const [sttApiKeyInput, setSttApiKeyInput] = useState('');
  const [ttsApiKeyInput, setTtsApiKeyInput] = useState('');
  const [liveVoiceApiKeyInput, setLiveVoiceApiKeyInput] = useState('');
  const [testingTts, setTestingTts] = useState(false);
  const [testingStt, setTestingStt] = useState(false);
  const [testingLiveVoice, setTestingLiveVoice] = useState(false);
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
    const [p, m, ag, pr, sk, mcp, a, c, f, u, s] = await Promise.all([
      adminFetchProviders(),
      adminFetchModels(),
      adminFetchAgents(),
      adminFetchPrompts(),
      adminFetchSkills(),
      adminFetchMcpServers(),
      adminFetchAccounts(),
      adminFetchContainers(),
      adminFetchForwards(),
      adminFetchUsers(),
      adminFetchSettings(),
    ]);
    setProviders(p);
    setModels(m);
    setAgents(ag);
    setPrompts(pr);
    setSkills(sk);
    setMcpServers(mcp);
    setAccounts(a);
    setContainers(c);
    setForwards(f);
    setUsers(u);
    setSettings(s);
    setSavedSettingsSnapshot(s);
  }, []);

  useEffect(() => {
    if (open) loadAll().catch(() => {});
  }, [open, loadAll]);

  const visibleProviders = providers.filter(isProviderInstalledOrCustom);
  const currentProvider = creatingProvider
    ? null
    : visibleProviders.find((p) => p.id === selectedProviderId) ?? visibleProviders[0];

  useEffect(() => {
    setAccApiKey('');
    setAccEnvText('');
    setShowManualCreds(false);
  }, [currentProvider?.id]);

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
      setPContextWindow(
        currentProvider.contextWindowTokens ? String(currentProvider.contextWindowTokens) : ''
      );
      setPDefaultPermission(currentProvider.defaultPermissionPolicy ?? '');
      setPMaxPermission(currentProvider.maxPermissionPolicy ?? '');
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
    setPContextWindow('');
    setPDefaultPermission('');
    setPMaxPermission('');
  };

  const handleSaveProvider = async () => {
    const parsedCtx = pContextWindow.trim() === '' ? null : Number(pContextWindow);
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
      contextWindowTokens:
        parsedCtx !== null && Number.isFinite(parsedCtx) && parsedCtx > 0
          ? Math.round(parsedCtx)
          : null,
      defaultPermissionPolicy: pDefaultPermission || null,
      maxPermissionPolicy: pMaxPermission || null,
      enabled: pEnabled,
    });
    setCreatingProvider(false);
    setSelectedProviderId(saved.id);
    await loadAll();
    await onModelsUpdated();
    notifySaved(`Provider "${saved.name}" saved`);
  };

  const loadRegistry = useCallback(
    async (q = registryQuery) => {
      setRegistryLoading(true);
      setRegistryFeedback(null);
      try {
        const items = await adminFetchRegistry(q);
        setRegistryAgents(items);
      } catch (err) {
        setRegistryFeedback(
          err instanceof Error ? err.message : 'Failed to fetch ACP Registry.'
        );
      } finally {
        setRegistryLoading(false);
      }
    },
    [registryQuery]
  );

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
      setAuthFeedback(
        err instanceof Error ? err.message : 'Failed to probe ACP auth status.'
      );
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

  const providerAccounts = accounts.filter((a) => a.providerId === currentProvider?.id);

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
        apiKey:
          isEnsembleHarness || currentProvider.kind !== 'acp' || showManualCreds
            ? accApiKey.trim() || undefined
            : undefined,
        env:
          (isEnsembleHarness || currentProvider.kind !== 'acp' || showManualCreds) &&
          Object.keys(env).length > 0
            ? env
            : undefined,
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
      setAuthFeedback(
        err instanceof Error ? err.message : 'Failed to create or authenticate account.'
      );
    }
  };

  const handleSaveSettings = async (patch: Partial<SiteSettings>) => {
    const result = await adminUpdateSettings(patch);
    const updated = result.settings;
    setSettings(updated);
    setSavedSettingsSnapshot(updated);
    if (patch.allowAntigravityAppArmorUnconfined === true) {
      setEnforcementWarning(null);
    }
    if (result.enforcement?.failed?.length) {
      const details = result.enforcement.failed
        .map((failure) => `${failure.target}: ${failure.error}`)
        .join('; ');
      const warning = `Settings saved, but ${result.enforcement.failed.length} Antigravity AppArmor cleanup task(s) failed (${details}). Antigravity will fail closed and cleanup retries automatically.`;
      setEnforcementWarning(warning);
      notifySaved(warning, 'info');
    } else if (result.enforcement) {
      setEnforcementWarning(null);
    }
    clearSpeechAudioCache();
    await onSettingsUpdated();
    if (!result.enforcement?.failed?.length) {
      notifySaved('Settings saved');
    }
  };

  const saveVoiceSettings = async () => {
    if (!settings) return;
    await handleSaveSettings({
      sttMode: settings.sttMode,
      sttPreset: settings.sttPreset,
      sttBaseUrl: settings.sttBaseUrl,
      sttModel: settings.sttModel,
      ...(sttApiKeyInput.trim() ? { sttApiKey: sttApiKeyInput.trim() } : {}),
      ttsMode: settings.ttsMode,
      ttsPreset: settings.ttsPreset,
      ttsBaseUrl: settings.ttsBaseUrl,
      ttsModel: settings.ttsModel,
      ttsVoice: settings.ttsVoice,
      ...(ttsApiKeyInput.trim() ? { ttsApiKey: ttsApiKeyInput.trim() } : {}),
      liveVoiceEnabled: settings.liveVoiceEnabled,
      liveVoiceCameraEnabled: settings.liveVoiceCameraEnabled,
      liveVoiceAutoApprovePermissions: settings.liveVoiceAutoApprovePermissions,
      liveVoicePreset: settings.liveVoicePreset,
      liveVoiceBaseUrl: settings.liveVoiceBaseUrl,
      liveVoiceModel: settings.liveVoiceModel,
      liveVoiceVoice: settings.liveVoiceVoice,
      ...(liveVoiceApiKeyInput.trim() ? { liveVoiceApiKey: liveVoiceApiKeyInput.trim() } : {}),
    });
    setSttApiKeyInput('');
    setTtsApiKeyInput('');
    setLiveVoiceApiKeyInput('');
  };

  const tabs: Array<{
    id: AdminTab;
    label: string;
    subtitle: string;
    icon: typeof Cpu;
    badge?: number;
  }> = [
    {
      id: 'models',
      label: 'Models',
      subtitle: 'Group models by lab, assign icons, configure permissions & bulk-edit settings',
      icon: Layers,
      badge: models.length,
    },
    {
      id: 'agents',
      label: 'Agents',
      subtitle: 'Create shared custom agents with prompts, tools, reasoning levels & files',
      icon: Bot,
      badge: agents.length,
    },
    {
      id: 'prompts',
      label: 'Prompts',
      subtitle: 'Create personal or server-wide slash prompts for your users',
      icon: BookOpen,
      badge: prompts.length,
    },
    {
      id: 'skills',
      label: 'Skills',
      subtitle: 'Create reusable SKILL.md instruction packages synced into sessions',
      icon: Sparkles,
      badge: skills.length,
    },
    {
      id: 'mcp',
      label: 'MCP Servers',
      subtitle: 'Connect shared pre-authenticated or per-user credential & OAuth MCP servers',
      icon: Plug,
      badge: mcpServers.length,
    },
    {
      id: 'providers',
      label: 'Providers',
      subtitle: 'Configure official ACP harnesses and local sandbox endpoints',
      icon: Cpu,
      badge: visibleProviders.length,
    },
    {
      id: 'accounts',
      label: 'Accounts',
      subtitle: 'Manage API keys, ACP OAuth sessions, and automatic rate-limit failover',
      icon: KeyRound,
      badge: accounts.length,
    },
    {
      id: 'registry',
      label: 'ACP Registry',
      subtitle: 'One-click install official ACP agents into isolated workspace mounts',
      icon: Package,
    },
    {
      id: 'users',
      label: 'Users',
      subtitle: 'Manage accounts, roles, password resets, disk usage, containers & user chats',
      icon: Users,
      badge: users.length,
    },
    {
      id: 'containers',
      label: 'Containers',
      subtitle: 'Per-chat container resource policies, retention & active instances',
      icon: Box,
      badge: containers.length,
    },
    {
      id: 'forwards',
      label: 'Port Forwards',
      subtitle: 'Configure container preview proxying limits and revoke active tunnels',
      icon: Network,
      badge: forwards.length,
    },
    {
      id: 'web',
      label: 'Web Search',
      subtitle: 'Built-in web search fallback chain, scraper limits, Jina fallback & API keys',
      icon: Globe,
    },
    {
      id: 'browser',
      label: 'Browser',
      subtitle: 'Per-chat Playwright sidecar containers, idle timeout, concurrency & egress policy',
      icon: MonitorPlay,
    },
    {
      id: 'devices',
      label: 'Remote Devices',
      subtitle: 'Configure remote device bridge policies, tool allowlist & view online user devices',
      icon: MonitorSmartphone,
    },
    {
      id: 'logs',
      label: 'Logs',
      subtitle: 'Server, container and client events, retention and recorded level',
      icon: ScrollText,
    },
    {
      id: 'settings',
      label: 'Settings',
      subtitle: 'Site registration, model selector layout, workspace upload limits & title generation',
      icon: Settings2,
    },
  ];

  const activeTabMeta = tabs.find((t) => t.id === tab) ?? tabs[0];

  const settingsDirty = Boolean(
    settings &&
      savedSettingsSnapshot &&
      JSON.stringify(settings) !== JSON.stringify(savedSettingsSnapshot)
  );

  const providerDirty = Boolean(
    tab === 'providers' &&
      (creatingProvider ||
        (currentProvider &&
          (pName !== currentProvider.name ||
            pKind !== currentProvider.kind ||
            pDesc !== currentProvider.description ||
            pCmd !== (currentProvider.command ?? '') ||
            pArgs !== (currentProvider.args ?? []).join(' ') ||
            pBaseUrl !== (currentProvider.baseUrl ?? '') ||
            pAutoScan !== currentProvider.autoScanModels ||
            pDelaySec !== currentProvider.rateLimitSwitchDelaySeconds ||
            pEnabled !== currentProvider.enabled ||
            pContextWindow !==
              (currentProvider.contextWindowTokens
                ? String(currentProvider.contextWindowTokens)
                : ''))))
  );

  const hasUnsavedAdminChanges = settingsDirty || providerDirty || subTabDirty;

  const requestCloseAdminPanel = useCallback(() => {
    if (activeAuthFlow) {
      requestCloseAuthFlow();
      return;
    }
    if (!hasUnsavedAdminChanges) {
      onClose();
      return;
    }
    const pendingItems: string[] = [];
    if (settingsDirty) pendingItems.push('site or container settings');
    if (providerDirty) pendingItems.push('provider configuration');
    if (subTabDirty) pendingItems.push('the open editor form');
    const summary = pendingItems.join(', ');

    if (settingsDirty || providerDirty) {
      setConfirmAction({
        title: 'Save or discard admin changes?',
        description: `You have unsaved changes to ${summary}. Save before exiting, or discard and close?`,
        label: 'Save & Exit',
        secondaryLabel: 'Discard & Exit',
        cancelLabel: 'Keep Open',
        destructive: false,
        run: async () => {
          if (settingsDirty && settings) {
            await handleSaveSettings(settings);
          }
          if (providerDirty) {
            await handleSaveProvider();
          }
          setSubTabDirty(false);
          onClose();
        },
        onSecondary: () => {
          if (savedSettingsSnapshot) setSettings(savedSettingsSnapshot);
          setCreatingProvider(false);
          setSubTabDirty(false);
          onClose();
        },
      });
      return;
    }

    setConfirmAction({
      title: 'Discard unsaved editor changes?',
      description: `You have an open editor in the Admin Panel (${summary}). Discard your changes and exit?`,
      label: 'Discard & Exit',
      cancelLabel: 'Keep Editing',
      destructive: true,
      run: () => {
        setSubTabDirty(false);
        onClose();
      },
    });
  }, [
    activeAuthFlow,
    hasUnsavedAdminChanges,
    settingsDirty,
    providerDirty,
    subTabDirty,
    settings,
    savedSettingsSnapshot,
    onClose,
  ]);

  useEffect(() => {
    if (!open || confirmAction) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        requestCloseAdminPanel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, confirmAction, requestCloseAdminPanel]);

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

  const mobileTabStripRef = useRef<HTMLDivElement | null>(null);
  useHorizontalWheelScroll(mobileTabStripRef, open);

  const renderProviderSelectorBar = () => (
    <div className={`${ADMIN_CARD} mb-4 flex flex-wrap items-center justify-between gap-3`}>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2.5">
        <span className="text-xs font-medium text-[var(--cgpt-text-secondary)]">Provider:</span>
        {currentProvider &&
          !creatingProvider &&
          (currentProvider.registryAgentId ? (
            <img
              src={`/api/registry/icon/${encodeURIComponent(currentProvider.registryAgentId)}`}
              alt=""
              className="h-5 w-5 shrink-0 object-contain"
            />
          ) : (
            <ModelIcon
              iconKey={inferModelIcon(`${currentProvider.id} ${currentProvider.name}`)}
              className="h-5 w-5 shrink-0"
            />
          ))}
        <div className="w-72 max-w-full">
          <ThemedSelect
            size="sm"
            value={creatingProvider ? '__new__' : currentProvider?.id || ''}
            onChange={(val) => {
              if (val === '__new__') startNewProvider();
              else {
                setCreatingProvider(false);
                setSelectedProviderId(val);
              }
            }}
            options={visibleProviders.map((p) => ({
              value: p.id,
              label: `${p.name}${p.enabled ? '' : ' (Disabled)'}`,
              description:
                p.kind === 'acp'
                  ? `${p.command ?? ''} ${(p.args ?? []).join(' ')}`.trim()
                  : p.baseUrl,
            }))}
          />
        </div>
      </div>

      {tab === 'providers' && (
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setTab('models')}
            className={ADMIN_BTN.secondary}
          >
            <Layers className="h-3.5 w-3.5" />
            Manage Models
          </button>
          <button
            type="button"
            onClick={startNewProvider}
            className={ADMIN_BTN.primary}
          >
            <Plus className="h-3.5 w-3.5" />
            New Provider
          </button>
        </div>
      )}
    </div>
  );

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 z-50 flex items-stretch justify-center bg-black/60 p-0 backdrop-blur-sm sm:items-center sm:p-4"
          onClick={requestCloseAdminPanel}
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.98, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.98, y: 8 }}
            transition={{ type: 'spring', stiffness: 420, damping: 34 }}
            onClick={(e) => e.stopPropagation()}
            className="flex h-full w-full flex-col overflow-hidden rounded-none border-0 bg-[var(--cgpt-bg)] pb-[env(safe-area-inset-bottom)] pt-[env(safe-area-inset-top)] text-[var(--cgpt-text)] shadow-2xl sm:h-[88dvh] sm:max-w-6xl sm:rounded-2xl sm:border sm:border-[var(--cgpt-border)] sm:pb-0 sm:pt-0"
          >
            {/* Header */}
            <div className="flex shrink-0 items-center justify-between border-b border-[var(--cgpt-border)] px-4 py-3 sm:px-5">
              <div className="flex min-w-0 items-center gap-2.5">
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]">
                  <ShieldCheck className="h-4 w-4 text-[var(--cgpt-text-secondary)]" />
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <h2 className="text-sm font-semibold">Admin Console</h2>
                    <span className={ADMIN_BADGE.neutral}>{activeTabMeta.label}</span>
                  </div>
                  <p className="truncate text-[11px] text-[var(--cgpt-text-muted)]">
                    {activeTabMeta.subtitle}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={requestCloseAdminPanel}
                aria-label="Close Admin Panel"
                className={ADMIN_BTN.icon}
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Mobile horizontal tab strip */}
            <LayoutGroup id="adminTabsMobileGroup">
              <div
                ref={mobileTabStripRef}
                className="flex shrink-0 gap-1 overflow-x-auto border-b border-[var(--cgpt-border)] bg-[var(--cgpt-sidebar)] px-3 py-2 [scrollbar-width:thin] md:hidden"
              >
                {tabs.map((t) => {
                  const Icon = t.icon;
                  const active = tab === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setTab(t.id)}
                      className={`relative inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition ${
                        active
                          ? 'text-[var(--cgpt-bg)]'
                          : 'text-[var(--cgpt-text-secondary)] hover:bg-[var(--cgpt-surface-hover)] hover:text-[var(--cgpt-text)]'
                      }`}
                    >
                      {active && (
                        <motion.span
                          layoutId="adminTabPillMobile"
                          transition={{ type: 'spring', stiffness: 450, damping: 34 }}
                          className="absolute inset-0 rounded-lg bg-[var(--cgpt-text)]"
                        />
                      )}
                      <Icon className="relative z-10 h-3.5 w-3.5" />
                      <span className="relative z-10">{t.label}</span>
                    </button>
                  );
                })}
              </div>
            </LayoutGroup>

            {/* Desktop sidebar rail + scrollable workspace */}
            <div className="flex min-h-0 flex-1">
              <LayoutGroup id="adminTabsDesktopGroup">
                <aside className="hidden w-52 shrink-0 flex-col gap-1 overflow-y-auto border-r border-[var(--cgpt-border)] bg-[var(--cgpt-sidebar)] p-3 md:flex">
                  {tabs.map((t) => {
                    const Icon = t.icon;
                    const active = tab === t.id;
                    return (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => setTab(t.id)}
                        className={`relative flex h-9 w-full items-center justify-between gap-2 rounded-lg px-2.5 text-xs font-medium transition ${
                          active
                            ? 'text-[var(--cgpt-bg)]'
                            : 'text-[var(--cgpt-text-secondary)] hover:bg-[var(--cgpt-surface-hover)] hover:text-[var(--cgpt-text)]'
                        }`}
                      >
                        {active && (
                          <motion.span
                            layoutId="adminTabPill"
                            transition={{ type: 'spring', stiffness: 450, damping: 34 }}
                            className="absolute inset-0 rounded-lg bg-[var(--cgpt-text)]"
                          />
                        )}
                        <span className="relative z-10 flex items-center gap-2">
                          <Icon className="h-3.5 w-3.5" />
                          <span>{t.label}</span>
                        </span>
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
                </aside>
              </LayoutGroup>

              <div className="min-w-0 flex-1 overflow-y-auto p-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:p-6">
                <AnimatePresence mode="wait" initial={false}>
                  <motion.div
                    key={tab}
                    initial={{ opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -4 }}
                    transition={{ type: 'spring', stiffness: 420, damping: 34 }}
                  >
                    {/* TAB: MODELS */}
                    {tab === 'models' && (
                      <ModelsTab
                        providers={visibleProviders}
                        models={models}
                        accounts={accounts}
                        onReload={loadAll}
                        onModelsUpdated={onModelsUpdated}
                        onDirtyChange={setSubTabDirty}
                        onConfirm={({ title, description, label, run }) =>
                          setConfirmAction({
                            title,
                            description,
                            label,
                            run,
                          })
                        }
                      />
                    )}

                    {/* TAB: SHARED AGENTS */}
                    {tab === 'agents' && (
                      <AgentsTab
                        agents={agents}
                        models={models}
                        mcpServers={mcpServers}
                        onReload={loadAll}
                        onModelsUpdated={onModelsUpdated}
                        onDirtyChange={setSubTabDirty}
                        onConfirm={({ title, description, label, run }) =>
                          setConfirmAction({
                            title,
                            description,
                            label,
                            run,
                          })
                        }
                      />
                    )}

                    {/* TAB: CUSTOM PROMPTS */}
                    {tab === 'prompts' && (
                      <PromptsTab
                        prompts={prompts}
                        onReload={async () => {
                          await loadAll();
                          if (onPromptsUpdated) await onPromptsUpdated();
                        }}
                        onDirtyChange={setSubTabDirty}
                        onConfirm={({ title, description, label, run }) =>
                          setConfirmAction({
                            title,
                            description,
                            label,
                            run,
                          })
                        }
                      />
                    )}

                    {/* TAB: SKILLS */}
                    {tab === 'skills' && (
                      <SkillsTab
                        skills={skills}
                        onReload={async () => {
                          await loadAll();
                          if (onSkillsUpdated) await onSkillsUpdated();
                        }}
                        onDirtyChange={setSubTabDirty}
                        onConfirm={({ title, description, label, run }) =>
                          setConfirmAction({
                            title,
                            description,
                            label,
                            run,
                          })
                        }
                      />
                    )}

                    {/* TAB: CUSTOM MCP SERVERS */}
                    {tab === 'mcp' && (
                      <McpServersTab
                        servers={mcpServers}
                        onReload={loadAll}
                        onDirtyChange={setSubTabDirty}
                        onConfirm={({ title, description, label, run }) =>
                          setConfirmAction({
                            title,
                            description,
                            label,
                            run,
                          })
                        }
                      />
                    )}

                    {/* TAB: PROVIDERS */}
                    {tab === 'providers' && (
                      <div>
                        {renderProviderSelectorBar()}

                        <div className={`${ADMIN_CARD} space-y-4`}>
                          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                            <div>
                              <label className="mb-1 block text-[11px] font-medium text-[var(--cgpt-text-secondary)]">
                                Provider Name
                              </label>
                              <input
                                value={pName}
                                onChange={(e) => setPName(e.target.value)}
                                className={ADMIN_INPUT}
                              />
                            </div>
                            <div>
                              <label className="mb-1 block text-[11px] font-medium text-[var(--cgpt-text-secondary)]">
                                Kind
                              </label>
                              <ThemedSelect<ProviderKind>
                                size="sm"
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
                                  <label className="mb-1 block text-[11px] font-medium text-[var(--cgpt-text-secondary)]">
                                    Command (e.g. agy, opencode, npx)
                                  </label>
                                  <input
                                    value={pCmd}
                                    onChange={(e) => setPCmd(e.target.value)}
                                    className={`${ADMIN_INPUT} font-mono`}
                                  />
                                </div>
                                <div>
                                  <label className="mb-1 block text-[11px] font-medium text-[var(--cgpt-text-secondary)]">
                                    Arguments
                                  </label>
                                  <input
                                    value={pArgs}
                                    onChange={(e) => setPArgs(e.target.value)}
                                    className={`${ADMIN_INPUT} font-mono`}
                                  />
                                </div>
                              </>
                            ) : (
                              <div className="sm:col-span-2">
                                <label className="mb-1 block text-[11px] font-medium text-[var(--cgpt-text-secondary)]">
                                  Base URL
                                </label>
                                <input
                                  value={pBaseUrl}
                                  onChange={(e) => setPBaseUrl(e.target.value)}
                                  className={`${ADMIN_INPUT} font-mono`}
                                />
                              </div>
                            )}

                            <div>
                              <label className="mb-1 block text-[11px] font-medium text-[var(--cgpt-text-secondary)]">
                                Description
                              </label>
                              <input
                                value={pDesc}
                                onChange={(e) => setPDesc(e.target.value)}
                                className={ADMIN_INPUT}
                              />
                            </div>
                            <div>
                              <label className="mb-1 block text-[11px] font-medium text-[var(--cgpt-text-secondary)]">
                                Context Window Override (tokens, optional)
                              </label>
                              <input
                                type="number"
                                min={1024}
                                step={1024}
                                value={pContextWindow}
                                onChange={(e) => setPContextWindow(e.target.value)}
                                placeholder="Use default harness setting"
                                className={ADMIN_INPUT}
                              />
                            </div>
                            <div>
                              <label className="mb-1 block text-[11px] font-medium text-[var(--cgpt-text-secondary)]">
                                Default Tool Permissions
                              </label>
                              <ThemedSelect<PermissionPolicy | ''>
                                size="sm"
                                value={pDefaultPermission}
                                onChange={(v) => setPDefaultPermission(v as PermissionPolicy | '')}
                                options={[
                                  {
                                    value: '',
                                    label: 'Default (Ask)',
                                    description: 'Prompt before running tools or edits',
                                  },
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
                            <div>
                              <label className="mb-1 block text-[11px] font-medium text-[var(--cgpt-text-secondary)]">
                                Max Allowed Permission Policy
                              </label>
                              <ThemedSelect<PermissionPolicy | ''>
                                size="sm"
                                value={pMaxPermission}
                                onChange={(v) => setPMaxPermission(v as PermissionPolicy | '')}
                                options={[
                                  {
                                    value: '',
                                    label: 'Unrestricted (Auto all)',
                                    description: 'Users may choose up to Auto all',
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
                                    description: 'Require approval for every tool call',
                                  },
                                ]}
                              />
                            </div>
                          </div>

                          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                            <AdminSwitch
                              checked={pEnabled}
                              onChange={setPEnabled}
                              label="Provider Enabled"
                              description="Allow this harness to serve assigned models"
                            />
                            <AdminSwitch
                              checked={pAutoScan}
                              onChange={setPAutoScan}
                              label="Auto-Scan New Models"
                              description="Automatically detect new models after login or schedule"
                            />
                          </div>

                          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[var(--cgpt-border)] pt-3">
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
                                      notifySaved('Provider deleted');
                                    },
                                  })
                                }
                                className={ADMIN_BTN.danger}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                                Delete Provider
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={handleSaveProvider}
                              className={ADMIN_BTN.primary}
                            >
                              <Save className="h-3.5 w-3.5" />
                              Save Provider
                            </button>
                          </div>
                        </div>
                      </div>
                    )}

                    {/* TAB: ACCOUNTS */}
                    {tab === 'accounts' && (
                      <div>
                        {renderProviderSelectorBar()}
                        {currentProvider && (
                          <div className="space-y-4">
                            <div className={`${ADMIN_CARD} flex flex-wrap items-end justify-between gap-3`}>
                              <div className="min-w-0 flex-1">
                                <h3 className="text-xs font-semibold text-[var(--cgpt-text)]">
                                  Rate-Limit Rotation Policy
                                </h3>
                                <p className="mt-0.5 text-[11px] text-[var(--cgpt-text-muted)]">
                                  Wait duration before activating backup accounts after a rate limit to avoid suspension.
                                </p>
                              </div>
                              <div className="flex items-end gap-2">
                                <label className="text-[11px] text-[var(--cgpt-text-secondary)]">
                                  Switch Delay (sec)
                                  <input
                                    type="number"
                                    min={0}
                                    max={300}
                                    value={pDelaySec}
                                    onChange={(e) => setPDelaySec(Number(e.target.value))}
                                    className={`${ADMIN_INPUT} mt-1 w-28`}
                                  />
                                </label>
                                <button
                                  type="button"
                                  onClick={handleSaveProvider}
                                  className={ADMIN_BTN.primary}
                                >
                                  Save Delay
                                </button>
                              </div>
                            </div>

                            <div className={`${ADMIN_CARD} space-y-4`}>
                              <div>
                                <h3 className="text-xs font-semibold text-[var(--cgpt-text)]">
                                  {currentProvider.id === 'ensemble-sandbox'
                                    ? `Ensemble Harness APIs & Endpoints (${providerAccounts.length})`
                                    : `Configured Accounts for ${currentProvider.name} (${providerAccounts.length})`}
                                </h3>
                                {currentProvider.id === 'ensemble-sandbox' && (
                                  <p className="mt-0.5 text-[11px] text-[var(--cgpt-text-muted)]">
                                    Configure OpenAI-compatible, Anthropic, Gemini, OpenRouter, or local Ollama endpoints for sandboxed chats.
                                  </p>
                                )}
                              </div>

                              {currentProvider.id === 'ensemble-sandbox' ? (
                                <div className="space-y-2.5 rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)]/60 p-3">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <span className="text-[11px] text-[var(--cgpt-text-muted)]">
                                      Quick presets:
                                    </span>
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
                                        className={ADMIN_BTN.secondary}
                                      >
                                        {preset.label}
                                      </button>
                                    ))}
                                  </div>
                                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                                    <input
                                      value={accLabel}
                                      onChange={(e) => setAccLabel(e.target.value)}
                                      placeholder="Label (e.g. OpenAI, Local Ollama)"
                                      className={ADMIN_INPUT}
                                    />
                                    <ThemedSelect<ApiFormat>
                                      size="sm"
                                      value={accApiFormat}
                                      onChange={setAccApiFormat}
                                      options={[
                                        {
                                          value: 'openai-compatible',
                                          label: 'OpenAI-Compatible (/v1)',
                                        },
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
                                      className={ADMIN_INPUT}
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
                                            : 'Base URL (e.g. https://api.openai.com/v1)'
                                      }
                                      className={`${ADMIN_INPUT} font-mono`}
                                    />
                                    <input
                                      type="password"
                                      name="ensemble_api_key"
                                      autoComplete="new-password"
                                      data-lpignore="true"
                                      data-1p-ignore="true"
                                      value={accApiKey}
                                      onChange={(e) => setAccApiKey(e.target.value)}
                                      placeholder="API key (optional for local Ollama/vLLM)"
                                      className={`${ADMIN_INPUT} font-mono`}
                                    />
                                  </div>
                                  <div className="flex flex-wrap justify-end gap-2">
                                    <button
                                      type="button"
                                      onClick={() => handleAddAccount(false, false)}
                                      className={ADMIN_BTN.secondary}
                                    >
                                      <Plus className="h-3.5 w-3.5" />
                                      Add API
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => handleAddAccount(false, true)}
                                      className={ADMIN_BTN.primary}
                                    >
                                      <ScanSearch className="h-3.5 w-3.5" />
                                      Add &amp; Scan Models
                                    </button>
                                  </div>
                                </div>
                              ) : (
                                <div className="space-y-2.5 rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)]/60 p-3">
                                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                                    <input
                                      value={accLabel}
                                      onChange={(e) => setAccLabel(e.target.value)}
                                      placeholder={
                                        currentProvider.kind === 'acp'
                                          ? `Account label (e.g. OAuth Account ${providerAccounts.length + 1})`
                                          : 'Account label (e.g. Primary Account)'
                                      }
                                      className={ADMIN_INPUT}
                                    />
                                    <input
                                      type="number"
                                      min={1}
                                      value={accPriority}
                                      onChange={(e) => setAccPriority(Number(e.target.value))}
                                      placeholder="Priority (1 = first)"
                                      className={ADMIN_INPUT}
                                    />
                                    {currentProvider.kind !== 'acp' ? (
                                      <input
                                        type="password"
                                        name="ensemble_provider_api_key"
                                        autoComplete="new-password"
                                        data-lpignore="true"
                                        data-1p-ignore="true"
                                        value={accApiKey}
                                        onChange={(e) => setAccApiKey(e.target.value)}
                                        placeholder="API key"
                                        className={`${ADMIN_INPUT} font-mono`}
                                      />
                                    ) : (
                                      <button
                                        type="button"
                                        onClick={() => handleAddAccount(true)}
                                        className={ADMIN_BTN.primary}
                                      >
                                        <LogIn className="h-3.5 w-3.5" />
                                        Add &amp; Connect Account
                                      </button>
                                    )}
                                  </div>

                                  {currentProvider.kind === 'acp' && (
                                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--cgpt-text-muted)]">
                                      <span>
                                        Sign in via OAuth, API key, device flow, or interactive shell inside an isolated account home.
                                      </span>
                                      <button
                                        type="button"
                                        onClick={() => setShowManualCreds((v) => !v)}
                                        className="font-medium text-[var(--cgpt-text-secondary)] underline-offset-2 hover:underline"
                                      >
                                        {showManualCreds
                                          ? 'Hide manual key / env'
                                          : 'Use API key / env vars instead'}
                                      </button>
                                    </div>
                                  )}

                                  {(currentProvider.kind !== 'acp' || showManualCreds) && (
                                    <div className="space-y-2 pt-1">
                                      {currentProvider.kind === 'acp' && (
                                        <input
                                          type="password"
                                          name="ensemble_acp_api_key"
                                          autoComplete="new-password"
                                          data-lpignore="true"
                                          data-1p-ignore="true"
                                          value={accApiKey}
                                          onChange={(e) => setAccApiKey(e.target.value)}
                                          placeholder="Optional API key / token"
                                          className={`${ADMIN_INPUT} font-mono`}
                                        />
                                      )}
                                      <textarea
                                        rows={2}
                                        value={accEnvText}
                                        onChange={(e) => setAccEnvText(e.target.value)}
                                        placeholder="Optional env vars (KEY=VALUE per line)"
                                        className={`${ADMIN_TEXTAREA} font-mono`}
                                      />
                                      <div className="flex justify-end">
                                        <button
                                          type="button"
                                          onClick={() => handleAddAccount(false)}
                                          className={ADMIN_BTN.primary}
                                        >
                                          <Plus className="h-3.5 w-3.5" />
                                          Add Account
                                        </button>
                                      </div>
                                    </div>
                                  )}
                                </div>
                              )}

                              {authFeedback && (
                                <div className="rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-3 py-2 text-xs text-[var(--cgpt-text-secondary)]">
                                  {authFeedback}
                                </div>
                              )}

                              <div className="space-y-2">
                                {providerAccounts.length === 0 ? (
                                  <p className="py-2 text-xs text-[var(--cgpt-text-muted)]">
                                    No accounts added yet. Add 1 or more accounts to enable multi-account failover.
                                  </p>
                                ) : (
                                  providerAccounts.map((acc) => {
                                    const authBadgeTone =
                                      acc.authState === 'authenticated'
                                        ? ADMIN_BADGE.success
                                        : acc.authState === 'not_required'
                                          ? ADMIN_BADGE.info
                                          : acc.authState === 'unauthenticated'
                                            ? ADMIN_BADGE.danger
                                            : ADMIN_BADGE.neutral;
                                    const activeIdentity = acc.authAccounts?.find((a) => a.active)?.label;
                                    const isAcpAccount =
                                      currentProvider.kind === 'acp' &&
                                      currentProvider.id !== 'ensemble-sandbox';

                                    return (
                                      <div
                                        key={acc.id}
                                        className="flex flex-col gap-3 rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] p-3 md:flex-row md:items-center md:justify-between"
                                      >
                                        <div className="min-w-0 flex-1 space-y-1">
                                          <div className="flex flex-wrap items-center gap-1.5">
                                            <span className={`${ADMIN_BADGE.neutral} font-mono`}>
                                              #{acc.priority}
                                            </span>
                                            <span className="truncate text-xs font-semibold text-[var(--cgpt-text)]">
                                              {acc.label}
                                            </span>
                                            {acc.apiFormat && (
                                              <span className={`${ADMIN_BADGE.info} font-mono`}>
                                                {acc.apiFormat}
                                              </span>
                                            )}
                                            <span
                                              className={
                                                acc.status === 'active'
                                                  ? ADMIN_BADGE.success
                                                  : ADMIN_BADGE.neutral
                                              }
                                            >
                                              {acc.status}
                                            </span>
                                            {isAcpAccount && (
                                              <span className={authBadgeTone}>
                                                auth: {acc.authState || 'unknown'}
                                              </span>
                                            )}
                                          </div>
                                          <div className="truncate font-mono text-[11px] text-[var(--cgpt-text-muted)]">
                                            {acc.baseUrl
                                              ? `${acc.baseUrl}${acc.hasApiKey ? '' : ' · No API key'}`
                                              : `Isolated home: ${acc.authSubdir || acc.id}`}
                                            {activeIdentity ? ` · ${activeIdentity}` : ''}
                                            {acc.rateLimitedUntil
                                              ? ` · Resets ${new Date(acc.rateLimitedUntil).toLocaleTimeString()}`
                                              : ''}
                                          </div>
                                        </div>

                                        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                                          {currentProvider.id === 'ensemble-sandbox' &&
                                            (acc.baseUrl || acc.hasApiKey) && (
                                              <button
                                                type="button"
                                                disabled={scanningAccountId === acc.id}
                                                onClick={() => handleScanAccount(acc.id, acc.label)}
                                                className={ADMIN_BTN.secondary}
                                              >
                                                {scanningAccountId === acc.id ? (
                                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                                ) : (
                                                  <ScanSearch className="h-3.5 w-3.5" />
                                                )}
                                                Scan Models
                                              </button>
                                            )}

                                          {isAcpAccount && (
                                            <>
                                              {acc.authMethods && acc.authMethods.length > 1 && (
                                                <div className="w-48">
                                                  <ThemedSelect
                                                    size="sm"
                                                    value={
                                                      selectedAuthMethods[acc.id] ||
                                                      acc.authMethods[0].id
                                                    }
                                                    onChange={(val) =>
                                                      setSelectedAuthMethods((prev) => ({
                                                        ...prev,
                                                        [acc.id]: val,
                                                      }))
                                                    }
                                                    options={acc.authMethods.map((m) => ({
                                                      value: m.id,
                                                      label: m.name,
                                                    }))}
                                                  />
                                                </div>
                                              )}
                                              <button
                                                type="button"
                                                disabled={discoveringAccountId === acc.id}
                                                onClick={() => handleDiscoverAuth(acc.id)}
                                                className={ADMIN_BTN.secondary}
                                              >
                                                {discoveringAccountId === acc.id ? (
                                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                                ) : (
                                                  <ScanSearch className="h-3.5 w-3.5" />
                                                )}
                                                Check Auth
                                              </button>
                                              <button
                                                type="button"
                                                onClick={() => handleStartLogin(acc)}
                                                className={ADMIN_BTN.primary}
                                              >
                                                <LogIn className="h-3.5 w-3.5" />
                                                {acc.authState === 'authenticated'
                                                  ? 'Reconnect'
                                                  : 'Connect'}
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
                                                        notifySaved('Signed out');
                                                      },
                                                    })
                                                  }
                                                  className={ADMIN_BTN.secondary}
                                                >
                                                  <LogOut className="h-3.5 w-3.5" />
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
                                                notifySaved('Account reset to active');
                                              }}
                                              className={ADMIN_BTN.secondary}
                                            >
                                              <RotateCcw className="h-3.5 w-3.5" />
                                              Reset
                                            </button>
                                          )}

                                          <button
                                            type="button"
                                            title="Delete account"
                                            onClick={() =>
                                              setConfirmAction({
                                                title: 'Delete account?',
                                                description: `Remove account "${acc.label}" from ${currentProvider.name}?`,
                                                label: 'Delete',
                                                run: async () => {
                                                  await adminDeleteAccount(acc.id);
                                                  await loadAll();
                                                  notifySaved('Account deleted');
                                                },
                                              })
                                            }
                                            className={ADMIN_BTN.iconDanger}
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
                      </div>
                    )}

                    {/* TAB: ACP REGISTRY */}
                    {tab === 'registry' && (
                      <div className="space-y-4">
                        <div className={`${ADMIN_CARD} flex flex-wrap items-center justify-between gap-3`}>
                          <div className="min-w-0 flex-1">
                            <h3 className="text-xs font-semibold text-[var(--cgpt-text)]">
                              Official ACP Agent Registry
                            </h3>
                            <p className="mt-0.5 text-[11px] text-[var(--cgpt-text-muted)]">
                              Install verified ACP harnesses and mount them read-only inside isolated chat containers.
                            </p>
                          </div>
                          <div className="flex items-center gap-2">
                            <div className="relative w-52">
                              <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--cgpt-text-muted)]" />
                              <input
                                value={registryQuery}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setRegistryQuery(val);
                                  void loadRegistry(val);
                                }}
                                placeholder="Search ACP agents..."
                                className={`${ADMIN_INPUT} pl-8`}
                              />
                            </div>
                            <button
                              type="button"
                              onClick={() => loadRegistry(registryQuery)}
                              disabled={registryLoading}
                              className={ADMIN_BTN.secondary}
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
                          <div className="rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]/50 px-3 py-2 text-xs text-[var(--cgpt-text-secondary)]">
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
                            {[...registryAgents]
                              .sort((a, b) => Number(b.tested ?? false) - Number(a.tested ?? false))
                              .map((agent) => {
                              const installedProvider = providers.find(
                                (p) => p.registryAgentId === agent.id
                              );
                              const isInstalling = installingAgentId === agent.id;
                              return (
                                <div
                                  key={agent.id}
                                  className={`${ADMIN_CARD} flex flex-col justify-between gap-3`}
                                >
                                  <div>
                                    <div className="flex items-start justify-between gap-2">
                                      <div className="flex min-w-0 items-center gap-2.5">
                                        {agent.icon ? (
                                          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] p-1.5">
                                            <img
                                              src={agent.icon}
                                              alt=""
                                              className="h-5 w-5 object-contain"
                                            />
                                          </div>
                                        ) : (
                                          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)]">
                                            <ModelIcon
                                              iconKey={inferModelIcon(agent.id)}
                                              className="h-5 w-5"
                                            />
                                          </div>
                                        )}
                                        <div className="min-w-0">
                                          <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--cgpt-text)]">
                                            <span className="truncate">{agent.name}</span>
                                            <span className={`${ADMIN_BADGE.neutral} font-mono`}>
                                              v{agent.version}
                                            </span>
                                          </div>
                                          <div className="truncate font-mono text-[10.5px] text-[var(--cgpt-text-muted)]">
                                            {agent.id} · {agent.distributionKinds.join(' / ')}
                                            {agent.license ? ` · ${agent.license}` : ''}
                                          </div>
                                        </div>
                                      </div>
                                      {agent.installedVersion && (
                                        <span className={ADMIN_BADGE.success}>
                                          <CheckCircle2 className="h-3 w-3" />
                                          Installed
                                        </span>
                                      )}
                                    </div>
                                    <p className="mt-2 line-clamp-2 text-[11.5px] leading-relaxed text-[var(--cgpt-text-secondary)]">
                                      {agent.description}
                                    </p>
                                    <p className="mt-2 text-[11px] leading-relaxed text-[var(--cgpt-text-muted)]">
                                      {agent.tested
                                        ? 'Confirmed by the Ensemble team to work out of the box with no known issues.'
                                        : 'Not confirmed by the Ensemble team. It may work or not, may have breaking issues, or may need a manual CLI login.'}
                                    </p>
                                  </div>

                                  <div className="flex items-center justify-between border-t border-[var(--cgpt-border)] pt-2.5">
                                    <div className="flex items-center gap-2 text-[11px] text-[var(--cgpt-text-muted)]">
                                      <span
                                        className={agent.tested ? ADMIN_BADGE.success : ADMIN_BADGE.neutral}
                                      >
                                        {agent.tested ? 'Tested' : 'Untested'}
                                      </span>
                                      {!agent.supportedOnCurrentPlatform && (
                                        <span className={ADMIN_BADGE.danger}>Unsupported arch</span>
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
                                    <div>
                                      {installedProvider ? (
                                        <button
                                          type="button"
                                          onClick={() =>
                                            setConfirmAction({
                                              title: `Uninstall ${agent.name}?`,
                                              description: `Remove installed binary/config for "${agent.name}" and its provider entry?`,
                                              label: 'Uninstall',
                                              run: async () => {
                                                await adminUninstallRegistryAgent(
                                                  installedProvider.id
                                                );
                                                await loadAll();
                                                await loadRegistry(registryQuery);
                                                await onModelsUpdated();
                                                notifySaved(`${agent.name} uninstalled`);
                                              },
                                            })
                                          }
                                          className={ADMIN_BTN.danger}
                                        >
                                          <Trash2 className="h-3.5 w-3.5" />
                                          Uninstall
                                        </button>
                                      ) : (
                                        <button
                                          type="button"
                                          disabled={isInstalling || !agent.supportedOnCurrentPlatform}
                                          onClick={() => handleInstallRegistryAgent(agent.id)}
                                          className={ADMIN_BTN.primary}
                                        >
                                          {isInstalling ? (
                                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                          ) : (
                                            <Plus className="h-3.5 w-3.5" />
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

                    {/* TAB: USERS */}
                    {tab === 'users' && (
                      <UsersTab
                        users={users}
                        currentUserId={currentUserId}
                        onReloadUsers={loadAll}
                        onConfirm={({ title, description, label, run }) =>
                          setConfirmAction({ title, description, label, run })
                        }
                      />
                    )}

                    {/* TAB: CONTAINERS */}
                    {tab === 'containers' && settings && (
                      <div className="space-y-4">
                        <div className={`${ADMIN_CARD} space-y-3`}>
                          <div>
                            <h3 className="text-xs font-semibold text-[var(--cgpt-text)]">
                              Per-Chat Container Isolation &amp; Retention
                            </h3>
                            <p className="mt-0.5 text-[11px] text-[var(--cgpt-text-muted)]">
                              Each chat runs in its own isolated container. Stopped containers are cleaned up after retention while persistent workspace files remain.
                            </p>
                          </div>
                          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                            <label className="text-[11px] text-[var(--cgpt-text-secondary)]">
                              Default Session Image
                              <input
                                value={settings.defaultContainerImage}
                                onChange={(e) =>
                                  setSettings({ ...settings, defaultContainerImage: e.target.value })
                                }
                                className={`${ADMIN_INPUT} mt-1 font-mono`}
                              />
                            </label>
                            <label className="text-[11px] text-[var(--cgpt-text-secondary)]">
                              Memory Limit
                              <input
                                value={settings.defaultContainerMemory}
                                onChange={(e) =>
                                  setSettings({ ...settings, defaultContainerMemory: e.target.value })
                                }
                                className={`${ADMIN_INPUT} mt-1 font-mono`}
                              />
                            </label>
                            <label className="text-[11px] text-[var(--cgpt-text-secondary)]">
                              CPU Limit
                              <input
                                value={settings.defaultContainerCpus}
                                onChange={(e) =>
                                  setSettings({ ...settings, defaultContainerCpus: e.target.value })
                                }
                                className={`${ADMIN_INPUT} mt-1 font-mono`}
                              />
                            </label>
                            <label className="text-[11px] text-[var(--cgpt-text-secondary)]">
                              Idle Auto-Stop (mins)
                              <input
                                type="number"
                                min={0}
                                step={5}
                                title="Minutes of inactivity before a chat container automatically stops (0 = never)"
                                value={settings.containerIdleTimeoutMinutes}
                                onChange={(e) =>
                                  setSettings({
                                    ...settings,
                                    containerIdleTimeoutMinutes: Number(e.target.value),
                                  })
                                }
                                className={`${ADMIN_INPUT} mt-1`}
                              />
                            </label>
                            <label className="text-[11px] text-[var(--cgpt-text-secondary)]">
                              Remove Stopped After (hrs)
                              <input
                                type="number"
                                min={0}
                                step={0.5}
                                title="Hours to keep a stopped container before removing it (0 = remove immediately when stopped)"
                                value={settings.containerRetentionHours}
                                onChange={(e) =>
                                  setSettings({
                                    ...settings,
                                    containerRetentionHours: Number(e.target.value),
                                  })
                                }
                                className={`${ADMIN_INPUT} mt-1`}
                              />
                            </label>
                            <label className="text-[11px] text-[var(--cgpt-text-secondary)]">
                              Clean Inactive Workspaces (days)
                              <input
                                type="number"
                                min={0}
                                step={1}
                                title="Days without opening a chat before removing its container and workspace files while keeping messages (0 = never)"
                                value={settings.inactiveChatDataRetentionDays}
                                onChange={(e) =>
                                  setSettings({
                                    ...settings,
                                    inactiveChatDataRetentionDays: Number(e.target.value),
                                  })
                                }
                                className={`${ADMIN_INPUT} mt-1`}
                              />
                            </label>
                            <label className="text-[11px] text-[var(--cgpt-text-secondary)]">
                              Delete Inactive Chats (days)
                              <input
                                type="number"
                                min={0}
                                step={1}
                                title="Days without opening an unpinned chat before permanently deleting the chat, workspace, and container (0 = never)"
                                value={settings.inactiveChatDeleteAfterDays}
                                onChange={(e) =>
                                  setSettings({
                                    ...settings,
                                    inactiveChatDeleteAfterDays: Number(e.target.value),
                                  })
                                }
                                className={`${ADMIN_INPUT} mt-1`}
                              />
                            </label>
                          </div>
                          <div className="pt-1">
                            {enforcementWarning && (
                              <div className={`${ADMIN_WARNING} mb-2`} role="status">
                                {enforcementWarning}
                              </div>
                            )}
                            <AdminSwitch
                              checked={settings.allowAntigravityAppArmorUnconfined}
                              onChange={(checked) =>
                                handleSaveSettings({
                                  allowAntigravityAppArmorUnconfined: checked,
                                })
                              }
                              label="Allow AppArmor relaxation for Antigravity sandbox"
                              description="On AppArmor-enabled Docker hosts (e.g. Ubuntu/Debian), pass --security-opt apparmor=unconfined only to Antigravity containers so sbox can mount a private /proc in its user namespace. Seccomp, cap-drop ALL, no-new-privileges, read-only rootfs, /sys/firmware masking, and UID 10001 remain enforced. When off, Antigravity fails closed on AppArmor hosts."
                            />
                          </div>
                          <div className="flex flex-wrap items-center justify-end gap-2">
                            <button
                              type="button"
                              onClick={async () => {
                                try {
                                  const res = await adminReapContainers();
                                  setContainers(res.containers);
                                  notifySaved(
                                    res.affected > 0
                                      ? `Cleaned up ${res.affected} expired container/chat item(s)`
                                      : 'No expired containers or inactive chats due for cleanup',
                                    res.affected > 0 ? 'success' : 'info'
                                  );
                                } catch (err) {
                                  notifySaved(
                                    err instanceof Error ? err.message : 'Cleanup failed',
                                    'info'
                                  );
                                }
                              }}
                              className={ADMIN_BTN.secondary}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              Run Cleanup Now
                            </button>
                            <button
                              type="button"
                              onClick={() => handleSaveSettings(settings)}
                              className={ADMIN_BTN.primary}
                            >
                              <Save className="h-3.5 w-3.5" />
                              Save Container Policy
                            </button>
                          </div>
                        </div>

                        <div className={`${ADMIN_CARD} space-y-3`}>
                          <div className="flex items-center justify-between">
                            <h3 className="text-xs font-semibold text-[var(--cgpt-text)]">
                              Managed Chat Containers ({containers.length})
                            </h3>
                            <button
                              type="button"
                              onClick={loadAll}
                              className={ADMIN_BTN.secondary}
                            >
                              <RefreshCw className="h-3.5 w-3.5" />
                              Refresh
                            </button>
                          </div>
                          <div className="space-y-2">
                            {containers.length === 0 ? (
                              <p className="text-xs text-[var(--cgpt-text-muted)]">
                                No chat containers currently created.
                              </p>
                            ) : (
                              containers.map((c) => (
                                <div
                                  key={c.name}
                                  className="flex flex-col gap-2.5 rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] p-3 sm:flex-row sm:items-center sm:justify-between"
                                >
                                  <div className="min-w-0">
                                    <div className="flex items-center gap-2">
                                      <span className="truncate font-mono text-xs font-semibold text-[var(--cgpt-text)]">
                                        {c.name}
                                      </span>
                                      <span
                                        className={
                                          c.status === 'running'
                                            ? ADMIN_BADGE.success
                                            : ADMIN_BADGE.neutral
                                        }
                                      >
                                        {c.status}
                                      </span>
                                    </div>
                                    <div className="text-[11px] text-[var(--cgpt-text-muted)]">
                                      user {c.userId}
                                      {c.removeAfterAt
                                        ? ` · removes ${new Date(c.removeAfterAt).toLocaleString()}`
                                        : ''}
                                    </div>
                                  </div>
                                  <div className="flex shrink-0 items-center gap-1.5">
                                    <button
                                      type="button"
                                      onClick={async () => {
                                        await adminStopContainer(c.name);
                                        await loadAll();
                                        notifySaved('Container stopped');
                                      }}
                                      className={ADMIN_BTN.secondary}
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
                                            notifySaved('Container removed');
                                          },
                                        })
                                      }
                                      className={ADMIN_BTN.danger}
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

                    {/* TAB: PORT FORWARDS */}
                    {tab === 'forwards' && settings && (
                      <div className="space-y-4">
                        <div className={`${ADMIN_CARD} space-y-3`}>
                          <h3 className="text-xs font-semibold text-[var(--cgpt-text)]">
                            Domain Port Forwarding Settings
                          </h3>
                          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                            <AdminSwitch
                              checked={settings.portForwardingEnabled}
                              onChange={(checked) =>
                                handleSaveSettings({ portForwardingEnabled: checked })
                              }
                              label="Enable Container Port Forwarding (/p/:id)"
                              description="Allow users and agents to expose container ports via web proxy"
                            />
                            <AdminSwitch
                              checked={settings.ensembleMcpEnabled}
                              onChange={(checked) =>
                                handleSaveSettings({ ensembleMcpEnabled: checked })
                              }
                              label="Expose Ensemble MCP Server to ACP Sessions"
                              description="Provide port forwarding, artifacts, and cross-chat tools to agents"
                            />
                            <AdminSwitch
                              checked={settings.chatCollaborationEnabled}
                              onChange={(checked) =>
                                handleSaveSettings({ chatCollaborationEnabled: checked })
                              }
                              label="Enable Chat Reading & Cross-Chat Agent Tools"
                              description="Let users drag/attach chats for reference and let agents read, message, or create user chats"
                            />
                            <AdminSwitch
                              checked={settings.notificationsEnabled}
                              onChange={(checked) =>
                                handleSaveSettings({ notificationsEnabled: checked })
                              }
                              label="Enable Chat Notifications"
                              description="Allow users to receive browser/native notifications and chimes for finished, failed and approval-pending responses"
                            />
                          </div>
                          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                            <label className="text-[11px] text-[var(--cgpt-text-secondary)]">
                              Max Active Forwards / User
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
                                className={`${ADMIN_INPUT} mt-1`}
                              />
                            </label>
                            <label className="text-[11px] text-[var(--cgpt-text-secondary)]">
                              Exposure Limit (hrs, 0 = ∞)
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
                                className={`${ADMIN_INPUT} mt-1`}
                              />
                            </label>
                            <label className="text-[11px] text-[var(--cgpt-text-secondary)]">
                              Public Site URL (optional)
                              <input
                                value={settings.publicBaseUrl || ''}
                                onChange={(e) =>
                                  setSettings({
                                    ...settings,
                                    publicBaseUrl: e.target.value,
                                  })
                                }
                                placeholder="https://chat.example.com"
                                className={`${ADMIN_INPUT} mt-1 font-mono`}
                              />
                            </label>
                          </div>
                          <div>
                            <label className="text-[11px] text-[var(--cgpt-text-secondary)]">
                              Blocked Internal Ports (comma-separated)
                              <input
                                value={settings.blockedPortForwards || '18080, 22'}
                                onChange={(e) =>
                                  setSettings({
                                    ...settings,
                                    blockedPortForwards: e.target.value,
                                  })
                                }
                                placeholder="18080, 22"
                                className={`${ADMIN_INPUT} mt-1 font-mono`}
                              />
                              <span className="mt-1 block text-[10.5px] text-[var(--cgpt-text-muted)]">
                                Internal ACP harness, root/system daemon, and gateway (18080) ports are always hidden and blocked from exposure.
                              </span>
                            </label>
                          </div>
                          <div className="flex justify-end">
                            <button
                              type="button"
                              onClick={() =>
                                handleSaveSettings({
                                  maxPortForwardsPerUser: settings.maxPortForwardsPerUser,
                                  portForwardRetentionHours: settings.portForwardRetentionHours,
                                  publicBaseUrl: settings.publicBaseUrl,
                                  blockedPortForwards: settings.blockedPortForwards,
                                })
                              }
                              className={ADMIN_BTN.primary}
                            >
                              <Save className="h-3.5 w-3.5" />
                              Save Port Settings
                            </button>
                          </div>
                        </div>

                        <div className={`${ADMIN_CARD} space-y-3`}>
                          <div className="flex items-center justify-between">
                            <h3 className="text-xs font-semibold text-[var(--cgpt-text)]">
                              All Active Port Forwards ({forwards.length})
                            </h3>
                            <button
                              type="button"
                              onClick={loadAll}
                              className={ADMIN_BTN.secondary}
                            >
                              <RefreshCw className="h-3.5 w-3.5" />
                              Refresh
                            </button>
                          </div>
                          <div className="space-y-2">
                            {forwards.length === 0 ? (
                              <p className="text-xs text-[var(--cgpt-text-muted)]">
                                No port forwards created yet.
                              </p>
                            ) : (
                              forwards.map((f) => (
                                <div
                                  key={f.id}
                                  className="flex flex-col gap-2 rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] p-3 sm:flex-row sm:items-center sm:justify-between"
                                >
                                  <div className="min-w-0">
                                    <div className="flex items-center gap-2 text-xs font-medium text-[var(--cgpt-text)]">
                                      <span>{f.label}</span>
                                      <span className={`${ADMIN_BADGE.neutral} font-mono`}>
                                        :{f.containerPort}
                                      </span>
                                      <span
                                        className={
                                          f.publicAccess ? ADMIN_BADGE.info : ADMIN_BADGE.neutral
                                        }
                                      >
                                        {f.publicAccess ? 'Public' : 'Private'}
                                      </span>
                                    </div>
                                    <div className="truncate font-mono text-[11px] text-[var(--cgpt-text-muted)]">
                                      /p/{f.id}/ · {f.containerName || 'local'}
                                      {f.expiresAt
                                        ? ` · expires ${new Date(f.expiresAt).toLocaleString()}`
                                        : ''}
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
                                          notifySaved('Port forward revoked');
                                        },
                                      })
                                    }
                                    className={ADMIN_BTN.danger}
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

                    {/* TAB: WEB SEARCH */}
                    {tab === 'web' && settings && (
                      <WebSearchTab
                        settings={settings}
                        onSaveSettings={handleSaveSettings}
                      />
                    )}

                    {/* TAB: BROWSER */}
                    {tab === 'browser' && settings && (
                      <BrowserTab
                        settings={settings}
                        onSaveSettings={handleSaveSettings}
                      />
                    )}

                    {/* TAB: REMOTE DEVICES */}
                    {tab === 'devices' && (
                      <RemoteDevicesTab
                        settings={settings}
                        onReloadSettings={async () => {
                          await loadAll();
                          await onSettingsUpdated();
                        }}
                      />
                    )}

                    {tab === 'logs' && settings && (
                      <LogsTab
                        settings={settings}
                        onSaveSettings={(patch) => void handleSaveSettings(patch)}
                      />
                    )}

                    {/* TAB: SITE SETTINGS */}
                    {tab === 'settings' && settings && (
                      <div className="space-y-4">
                        <div className={`${ADMIN_CARD} space-y-3`}>
                          <h3 className="text-xs font-semibold text-[var(--cgpt-text)]">
                            Site Access &amp; Automation
                          </h3>
                          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                            <AdminSwitch
                              checked={settings.allowRegistration}
                              onChange={(checked) =>
                                handleSaveSettings({ allowRegistration: checked })
                              }
                              label="Allow New User Registration"
                              description="Let visitors sign up with a new account"
                            />
                            <AdminSwitch
                              checked={settings.protectEditedModels}
                              onChange={(checked) =>
                                handleSaveSettings({ protectEditedModels: checked })
                              }
                              label="Protect Edited Models From Scans"
                              description="Model scans leave models you have edited unchanged"
                            />
                            <AdminSwitch
                              checked={settings.modelPickerSplitByProvider}
                              onChange={(checked) =>
                                handleSaveSettings({ modelPickerSplitByProvider: checked })
                              }
                              label="Split Model Selector by Lab"
                              description="Group models into lab tabs (Anthropic, OpenAI, Google, etc.)"
                            />
                            <AdminSwitch
                              checked={settings.customAgentsEnabled}
                              onChange={(checked) =>
                                handleSaveSettings({ customAgentsEnabled: checked })
                              }
                              label="Allow Personal Custom Agents"
                              description="Let signed-in users build private agents under Your Agents"
                            />
                            <AdminSwitch
                              checked={settings.customPromptsEnabled}
                              onChange={(checked) =>
                                handleSaveSettings({ customPromptsEnabled: checked })
                              }
                              label="Allow Personal Custom Prompts"
                              description="Let signed-in users create private slash prompts and view server-wide prompts"
                            />
                            <AdminSwitch
                              checked={settings.customSkillsEnabled}
                              onChange={(checked) =>
                                handleSaveSettings({ customSkillsEnabled: checked })
                              }
                              label="Allow Personal Custom Skills"
                              description="Let signed-in users create personal skills and enable server-wide skills"
                            />
                            <AdminSwitch
                              checked={settings.projectsEnabled}
                              onChange={(checked) =>
                                handleSaveSettings({ projectsEnabled: checked })
                              }
                              label="Enable Projects & Folders"
                              description="Let users organize chats in project folders with shared context and files"
                            />
                            <AdminSwitch
                              checked={settings.customMcpEnabled}
                              onChange={(checked) =>
                                handleSaveSettings({ customMcpEnabled: checked })
                              }
                              label="Enable Custom MCP Servers"
                              description="Master toggle for custom MCP tool server integration"
                            />
                            <AdminSwitch
                              checked={settings.mcpMarketplaceEnabled}
                              onChange={(checked) =>
                                handleSaveSettings({ mcpMarketplaceEnabled: checked })
                              }
                              label="Enable MCP Marketplace"
                              description="Allow users to browse and install admin-published MCP servers"
                            />
                            <AdminSwitch
                              checked={settings.userCustomMcpEnabled}
                              onChange={(checked) =>
                                handleSaveSettings({ userCustomMcpEnabled: checked })
                              }
                              label="Allow User Personal MCP Servers"
                              description="Let users connect their own HTTP/SSE MCP servers"
                            />
                            <AdminSwitch
                              checked={settings.allowUserInternalMcpUrls}
                              onChange={(checked) =>
                                handleSaveSettings({ allowUserInternalMcpUrls: checked })
                              }
                              label="Allow Users to Connect Internal / LAN MCP URLs"
                              description="Permit non-admin personal MCP connections to localhost, Docker internal hostnames, and private LAN IPs"
                            />
                            <AdminSwitch
                              checked={settings.tasksEnabled}
                              onChange={(checked) =>
                                handleSaveSettings({ tasksEnabled: checked })
                              }
                              label="Show Harness Task Progress"
                              description="Display live task checklists and progress bars exposed by ACP harnesses"
                            />
                            <AdminSwitch
                              checked={settings.voiceInputEnabled}
                              onChange={(checked) =>
                                handleSaveSettings({ voiceInputEnabled: checked })
                              }
                              label="Enable Voice Input (Microphone)"
                              description="Show microphone dictation button on the prompt bar"
                            />
                            <AdminSwitch
                              checked={settings.ttsEnabled}
                              onChange={(checked) =>
                                handleSaveSettings({ ttsEnabled: checked })
                              }
                              label="Enable Text-to-Speech (Read Aloud)"
                              description="Show speaker button under assistant responses"
                            />
                            <AdminSwitch
                              checked={settings.draftsEnabled}
                              onChange={(checked) =>
                                handleSaveSettings({ draftsEnabled: checked })
                              }
                              label="Save Unsent Prompt Drafts"
                              description="Persist half-written prompts across refreshes and highlight drafts in sidebar"
                            />
                            <AdminSwitch
                              checked={settings.chatSharingEnabled}
                              onChange={(checked) =>
                                handleSaveSettings({ chatSharingEnabled: checked })
                              }
                              label="Enable Chat Sharing"
                              description="Let signed-in users create read-only share links for their conversations"
                            />
                            <AdminSwitch
                              checked={settings.allowPublicChatSharing}
                              disabled={!settings.chatSharingEnabled}
                              onChange={(checked) =>
                                handleSaveSettings({ allowPublicChatSharing: checked })
                              }
                              label="Allow Public (No-Account) Share Links"
                              description="When off, shared chats can only be opened by registered users who sign in to this site"
                            />
                          </div>
                          <div className="grid grid-cols-1 gap-3 pt-1 sm:grid-cols-3">
                            <label className="text-[11px] text-[var(--cgpt-text-secondary)]">
                              Auto-Scan Interval (minutes)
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
                                className={`${ADMIN_INPUT} mt-1`}
                              />
                            </label>
                            <label className="text-[11px] text-[var(--cgpt-text-secondary)]">
                              Default Rate-Limit Switch Delay (sec)
                              <input
                                type="number"
                                min={0}
                                value={settings.rateLimitSwitchDelaySeconds}
                                onChange={(e) =>
                                  setSettings({
                                    ...settings,
                                    rateLimitSwitchDelaySeconds: Number(e.target.value),
                                  })
                                }
                                className={`${ADMIN_INPUT} mt-1`}
                              />
                            </label>
                            <label className="text-[11px] text-[var(--cgpt-text-secondary)]">
                              Account Reset Poll (minutes)
                              <input
                                type="number"
                                min={1}
                                value={settings.accountResetCheckMinutes}
                                onChange={(e) =>
                                  setSettings({
                                    ...settings,
                                    accountResetCheckMinutes: Number(e.target.value),
                                  })
                                }
                                className={`${ADMIN_INPUT} mt-1`}
                              />
                            </label>
                          </div>
                          <div className="flex justify-end">
                            <button
                              type="button"
                              onClick={() =>
                                handleSaveSettings({
                                  autoScanIntervalMinutes: settings.autoScanIntervalMinutes,
                                  rateLimitSwitchDelaySeconds:
                                    settings.rateLimitSwitchDelaySeconds,
                                  accountResetCheckMinutes: settings.accountResetCheckMinutes,
                                })
                              }
                              className={ADMIN_BTN.primary}
                            >
                              <Save className="h-3.5 w-3.5" />
                              Save Automation Settings
                            </button>
                          </div>
                        </div>

                        <div className={`${ADMIN_CARD} space-y-3`}>
                          <div>
                            <h3 className="text-xs font-semibold text-[var(--cgpt-text)]">
                              Workspace Files, Terminal &amp; Artifacts
                            </h3>
                            <p className="mt-0.5 text-[11px] text-[var(--cgpt-text-muted)]">
                              Control per-chat file explorer access, upload size quotas, and side-panel Artifact previews.
                            </p>
                          </div>
                          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                            <AdminSwitch
                              checked={settings.workspaceExplorerEnabled}
                              onChange={(checked) =>
                                handleSaveSettings({ workspaceExplorerEnabled: checked })
                              }
                              label="Enable Files & Terminal Drawer"
                              description="Expose workspace browser and PTY terminal per chat"
                            />
                            <AdminSwitch
                              checked={settings.artifactsEnabled}
                              onChange={(checked) =>
                                handleSaveSettings({ artifactsEnabled: checked })
                              }
                              label="Enable Workspace Artifacts"
                              description="Allow agents to present live artifacts via present_artifact"
                            />
                            <AdminSwitch
                              checked={settings.fileUploadsEnabled}
                              onChange={(checked) =>
                                handleSaveSettings({ fileUploadsEnabled: checked })
                              }
                              label="Enable Chat File Uploads"
                              description="Allow attaching images, videos, docs, text, and databases into /workspace/uploads"
                            />
                          </div>
                          <div className="flex flex-wrap items-end justify-between gap-3 pt-1">
                            <label className="w-56 text-[11px] text-[var(--cgpt-text-secondary)]">
                              Max File Upload Size (MB)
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
                                className={`${ADMIN_INPUT} mt-1`}
                              />
                            </label>
                            <button
                              type="button"
                              onClick={() =>
                                handleSaveSettings({
                                  maxUploadSizeMb: settings.maxUploadSizeMb,
                                })
                              }
                              className={ADMIN_BTN.primary}
                            >
                              <Save className="h-3.5 w-3.5" />
                              Save Limit
                            </button>
                          </div>
                        </div>

                        <div className={`${ADMIN_CARD} space-y-3`}>
                          <div>
                            <h3 className="text-xs font-semibold text-[var(--cgpt-text)]">
                              Context Window &amp; Auto-Compaction
                            </h3>
                            <p className="mt-0.5 text-[11px] text-[var(--cgpt-text-muted)]">
                              Configure the default harness context window size and automatic compaction threshold (overridable per provider or per model).
                            </p>
                          </div>
                          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                            <AdminSwitch
                              checked={settings.contextIndicatorEnabled}
                              onChange={(checked) =>
                                handleSaveSettings({ contextIndicatorEnabled: checked })
                              }
                              label="Show Context Usage Indicator"
                              description="Display the circular context meter and breakdown popover on the prompt bar"
                            />
                            <AdminSwitch
                              checked={settings.autoCompactEnabled}
                              onChange={(checked) =>
                                handleSaveSettings({ autoCompactEnabled: checked })
                              }
                              label="Auto-Compact Context at Threshold"
                              description="Automatically summarize older turns once context usage reaches the configured threshold"
                            />
                          </div>
                          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                            <label className="text-[11px] text-[var(--cgpt-text-secondary)]">
                              Default Context Window (tokens)
                              <input
                                type="number"
                                min={1024}
                                step={1024}
                                value={settings.defaultContextWindowTokens}
                                onChange={(e) =>
                                  setSettings({
                                    ...settings,
                                    defaultContextWindowTokens: Number(e.target.value),
                                  })
                                }
                                className={`${ADMIN_INPUT} mt-1`}
                              />
                            </label>
                            <label className="text-[11px] text-[var(--cgpt-text-secondary)]">
                              Auto-Compact Threshold (%)
                              <input
                                type="number"
                                min={10}
                                max={99}
                                value={settings.autoCompactThresholdPercent}
                                onChange={(e) =>
                                  setSettings({
                                    ...settings,
                                    autoCompactThresholdPercent: Number(e.target.value),
                                  })
                                }
                                className={`${ADMIN_INPUT} mt-1`}
                              />
                            </label>
                          </div>
                          <div className="flex justify-end">
                            <button
                              type="button"
                              onClick={() =>
                                handleSaveSettings({
                                  defaultContextWindowTokens: settings.defaultContextWindowTokens,
                                  autoCompactThresholdPercent: settings.autoCompactThresholdPercent,
                                })
                              }
                              className={ADMIN_BTN.primary}
                            >
                              <Save className="h-3.5 w-3.5" />
                              Save Context Settings
                            </button>
                          </div>
                        </div>

                        <div className={`${ADMIN_CARD} space-y-3`}>
                          <div>
                            <h3 className="text-xs font-semibold text-[var(--cgpt-text)]">
                              Voice: STT, TTS &amp; Live Call (Realtime)
                            </h3>
                            <p className="mt-0.5 text-[11px] text-[var(--cgpt-text-muted)]">
                              Configure browser/API dictation (STT), read-aloud synthesis (TTS), and full-duplex Live Voice calls layered on top of any chat model.
                            </p>
                          </div>

                          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                            <div className="space-y-2.5 rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)]/50 p-3">
                              <div className="text-[11.5px] font-semibold text-[var(--cgpt-text)]">
                                Speech-to-Text (STT)
                              </div>
                              <div>
                                <label className="mb-1 block text-[11px] text-[var(--cgpt-text-secondary)]">
                                  STT Engine
                                </label>
                                <ThemedSelect<SpeechEngineMode>
                                  size="sm"
                                  value={settings.sttMode}
                                  onChange={(val) =>
                                    setSettings({ ...settings, sttMode: val })
                                  }
                                  options={[
                                    { value: 'web', label: 'Web Browser (SpeechRecognition)' },
                                    { value: 'openai', label: 'OpenAI-Compatible API' },
                                  ]}
                                />
                              </div>

                              <SpringCollapse open={settings.sttMode === 'openai'}>
                                <div className="space-y-2.5 pt-1">
                                  <div>
                                    <label className="mb-1 block text-[11px] text-[var(--cgpt-text-secondary)]">
                                      Provider Preset
                                    </label>
                                    <ThemedSelect<SpeechApiPreset>
                                      size="sm"
                                      value={settings.sttPreset}
                                      onChange={(preset) => {
                                        const defaults: Record<
                                          SpeechApiPreset,
                                          { baseUrl: string; model: string }
                                        > = {
                                          groqcloud: {
                                            baseUrl: 'https://api.groq.com/openai/v1',
                                            model: 'whisper-large-v3-turbo',
                                          },
                                          openrouter: {
                                            baseUrl: 'https://openrouter.ai/api/v1',
                                            model: 'openai/whisper-large-v3',
                                          },
                                          custom: {
                                            baseUrl: settings.sttBaseUrl || 'https://api.openai.com/v1',
                                            model: settings.sttModel || 'whisper-1',
                                          },
                                        };
                                        setSettings({
                                          ...settings,
                                          sttPreset: preset,
                                          sttBaseUrl: defaults[preset].baseUrl,
                                          sttModel: defaults[preset].model,
                                        });
                                      }}
                                      options={[
                                        { value: 'groqcloud', label: 'GroqCloud' },
                                        { value: 'openrouter', label: 'OpenRouter' },
                                        { value: 'custom', label: 'Custom OpenAI-Compatible' },
                                      ]}
                                    />
                                  </div>
                                  <label className="block text-[11px] text-[var(--cgpt-text-secondary)]">
                                    API Base URL
                                    <input
                                      value={settings.sttBaseUrl}
                                      onChange={(e) =>
                                        setSettings({ ...settings, sttBaseUrl: e.target.value })
                                      }
                                      placeholder={
                                        settings.sttPreset === 'openrouter'
                                          ? 'https://openrouter.ai/api/v1'
                                          : settings.sttPreset === 'groqcloud'
                                            ? 'https://api.groq.com/openai/v1'
                                            : 'https://api.openai.com/v1'
                                      }
                                      className={`${ADMIN_INPUT} mt-1 font-mono`}
                                    />
                                  </label>
                                  <label className="block text-[11px] text-[var(--cgpt-text-secondary)]">
                                    STT Model
                                    <input
                                      value={settings.sttModel}
                                      onChange={(e) =>
                                        setSettings({ ...settings, sttModel: e.target.value })
                                      }
                                      placeholder={
                                        settings.sttPreset === 'openrouter'
                                          ? 'openai/whisper-large-v3'
                                          : settings.sttPreset === 'groqcloud'
                                            ? 'whisper-large-v3-turbo'
                                            : 'whisper-1'
                                      }
                                      className={`${ADMIN_INPUT} mt-1 font-mono`}
                                    />
                                  </label>
                                  <div>
                                    <label className="block text-[11px] text-[var(--cgpt-text-secondary)]">
                                      API Key {settings.sttHasApiKey ? '(configured)' : ''}
                                      <div className="mt-1 flex gap-1.5">
                                        <input
                                          type="password"
                                          value={sttApiKeyInput}
                                          onChange={(e) => setSttApiKeyInput(e.target.value)}
                                          placeholder={
                                            settings.sttHasApiKey
                                              ? '•••••••• (leave blank to keep)'
                                              : 'sk-... / gsk_... (optional for local)'
                                          }
                                          className={`${ADMIN_INPUT} font-mono`}
                                        />
                                        {settings.sttHasApiKey && (
                                          <button
                                            type="button"
                                            onClick={async () => {
                                              await handleSaveSettings({ sttApiKey: '__CLEAR__' });
                                              setSttApiKeyInput('');
                                            }}
                                            className={ADMIN_BTN.danger}
                                          >
                                            Clear
                                          </button>
                                        )}
                                      </div>
                                    </label>
                                  </div>
                                </div>
                              </SpringCollapse>
                            </div>

                            <div className="space-y-2.5 rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)]/50 p-3">
                              <div className="text-[11.5px] font-semibold text-[var(--cgpt-text)]">
                                Text-to-Speech (TTS)
                              </div>
                              <div>
                                <label className="mb-1 block text-[11px] text-[var(--cgpt-text-secondary)]">
                                  TTS Engine
                                </label>
                                <ThemedSelect<SpeechEngineMode>
                                  size="sm"
                                  value={settings.ttsMode}
                                  onChange={(val) =>
                                    setSettings({ ...settings, ttsMode: val })
                                  }
                                  options={[
                                    { value: 'web', label: 'Web Browser (SpeechSynthesis)' },
                                    { value: 'openai', label: 'OpenAI-Compatible API' },
                                  ]}
                                />
                              </div>

                              <SpringCollapse open={settings.ttsMode === 'openai'}>
                                <div className="space-y-2.5 pt-1">
                                  <div>
                                    <label className="mb-1 block text-[11px] text-[var(--cgpt-text-secondary)]">
                                      Provider Preset
                                    </label>
                                    <ThemedSelect<SpeechApiPreset>
                                      size="sm"
                                      value={settings.ttsPreset}
                                      onChange={(preset) => {
                                        const defaults: Record<
                                          SpeechApiPreset,
                                          { baseUrl: string; model: string; voice: string }
                                        > = {
                                          groqcloud: {
                                            baseUrl: 'https://api.groq.com/openai/v1',
                                            model: 'canopylabs/orpheus-v1-english',
                                            voice: 'troy',
                                          },
                                          openrouter: {
                                            baseUrl: 'https://openrouter.ai/api/v1',
                                            model: 'google/gemini-3.8-flash-lite-tts',
                                            voice: 'zephyr',
                                          },
                                          custom: {
                                            baseUrl: settings.ttsBaseUrl || 'https://api.openai.com/v1',
                                            model: settings.ttsModel || 'tts-1',
                                            voice: settings.ttsVoice || 'alloy',
                                          },
                                        };
                                        setSettings({
                                          ...settings,
                                          ttsPreset: preset,
                                          ttsBaseUrl: defaults[preset].baseUrl,
                                          ttsModel: defaults[preset].model,
                                          ttsVoice: defaults[preset].voice,
                                        });
                                      }}
                                      options={[
                                        { value: 'groqcloud', label: 'GroqCloud' },
                                        { value: 'openrouter', label: 'OpenRouter' },
                                        { value: 'custom', label: 'Custom OpenAI-Compatible' },
                                      ]}
                                    />
                                  </div>
                                  <label className="block text-[11px] text-[var(--cgpt-text-secondary)]">
                                    API Base URL
                                    <input
                                      value={settings.ttsBaseUrl}
                                      onChange={(e) =>
                                        setSettings({ ...settings, ttsBaseUrl: e.target.value })
                                      }
                                      placeholder={
                                        settings.ttsPreset === 'openrouter'
                                          ? 'https://openrouter.ai/api/v1'
                                          : settings.ttsPreset === 'groqcloud'
                                            ? 'https://api.groq.com/openai/v1'
                                            : 'https://api.openai.com/v1'
                                      }
                                      className={`${ADMIN_INPUT} mt-1 font-mono`}
                                    />
                                  </label>
                                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                                    <label className="block text-[11px] text-[var(--cgpt-text-secondary)]">
                                      TTS Model
                                      <input
                                        value={settings.ttsModel}
                                        onChange={(e) =>
                                          setSettings({ ...settings, ttsModel: e.target.value })
                                        }
                                        placeholder={
                                          settings.ttsPreset === 'openrouter'
                                            ? 'google/gemini-3.8-flash-lite-tts'
                                            : settings.ttsPreset === 'groqcloud'
                                              ? 'canopylabs/orpheus-v1-english'
                                              : 'tts-1'
                                        }
                                        className={`${ADMIN_INPUT} mt-1 font-mono`}
                                      />
                                    </label>
                                    <label className="block text-[11px] text-[var(--cgpt-text-secondary)]">
                                      Voice
                                      <input
                                        value={settings.ttsVoice}
                                        onChange={(e) =>
                                          setSettings({ ...settings, ttsVoice: e.target.value })
                                        }
                                        placeholder={
                                          settings.ttsPreset === 'openrouter'
                                            ? 'zephyr'
                                            : settings.ttsPreset === 'groqcloud'
                                              ? 'troy'
                                              : 'alloy'
                                        }
                                        className={`${ADMIN_INPUT} mt-1 font-mono`}
                                      />
                                    </label>
                                  </div>
                                  <div>
                                    <label className="block text-[11px] text-[var(--cgpt-text-secondary)]">
                                      API Key {settings.ttsHasApiKey ? '(configured)' : ''}
                                      <div className="mt-1 flex gap-1.5">
                                        <input
                                          type="password"
                                          value={ttsApiKeyInput}
                                          onChange={(e) => setTtsApiKeyInput(e.target.value)}
                                          placeholder={
                                            settings.ttsHasApiKey
                                              ? '•••••••• (leave blank to keep)'
                                              : 'sk-... / gsk_... (optional for local)'
                                          }
                                          className={`${ADMIN_INPUT} font-mono`}
                                        />
                                        {settings.ttsHasApiKey && (
                                          <button
                                            type="button"
                                            onClick={async () => {
                                              await handleSaveSettings({ ttsApiKey: '__CLEAR__' });
                                              setTtsApiKeyInput('');
                                            }}
                                            className={ADMIN_BTN.danger}
                                          >
                                            Clear
                                          </button>
                                        )}
                                      </div>
                                    </label>
                                  </div>
                                  </div>
                                </SpringCollapse>
                              </div>
                            </div>

                            <div className="space-y-2.5 rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)]/50 p-3">
                              <div>
                                <div className="text-[11.5px] font-semibold text-[var(--cgpt-text)]">
                                  Live Voice Call (Realtime WebSocket)
                                </div>
                                <p className="text-[11px] text-[var(--cgpt-text-muted)]">
                                  When the prompt box is empty, users get a Call button that connects to this live model and delegates workspace/coding tasks to the selected chat model.
                                </p>
                              </div>

                              <AdminSwitch
                                checked={settings.liveVoiceEnabled}
                                onChange={(checked) =>
                                  setSettings({ ...settings, liveVoiceEnabled: checked })
                                }
                                label="Enable Live Voice Call Button"
                              />

                              <SpringCollapse open={settings.liveVoiceEnabled}>
                                <div className="space-y-2.5 pt-1">
                                  <AdminSwitch
                                    checked={settings.liveVoiceCameraEnabled}
                                    onChange={(checked) =>
                                      setSettings({ ...settings, liveVoiceCameraEnabled: checked })
                                    }
                                    label="Allow Front & Back Camera Sharing During Live Calls"
                                  />
                                  <AdminSwitch
                                    checked={settings.liveVoiceAutoApprovePermissions}
                                    onChange={(checked) =>
                                      setSettings({
                                        ...settings,
                                        liveVoiceAutoApprovePermissions: checked,
                                      })
                                    }
                                    label="Switch Main LLM to All Permissions During Live Calls"
                                  />
                                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                                    <div>
                                      <label className="mb-1 block text-[11px] text-[var(--cgpt-text-secondary)]">
                                        Provider Preset
                                      </label>
                                      <ThemedSelect<LiveVoicePreset>
                                        size="sm"
                                        value={settings.liveVoicePreset}
                                        onChange={(preset) => {
                                          const defaults: Record<
                                            LiveVoicePreset,
                                            { baseUrl: string; model: string; voice: string }
                                          > = {
                                            openrouter: {
                                              baseUrl: 'https://openrouter.ai/api/alpha/realtime',
                                              model: 'google/gemini-live-1',
                                              voice: 'alloy',
                                            },
                                            openai: {
                                              baseUrl: 'wss://api.openai.com/v1/realtime',
                                              model: 'gpt-realtime',
                                              voice: 'alloy',
                                            },
                                            custom: {
                                              baseUrl:
                                                settings.liveVoiceBaseUrl ||
                                                'wss://api.openai.com/v1/realtime',
                                              model: settings.liveVoiceModel || 'gpt-realtime',
                                              voice: settings.liveVoiceVoice || 'alloy',
                                            },
                                          };
                                          setSettings({
                                            ...settings,
                                            liveVoicePreset: preset,
                                            liveVoiceBaseUrl: defaults[preset].baseUrl,
                                            liveVoiceModel: defaults[preset].model,
                                            liveVoiceVoice: defaults[preset].voice,
                                          });
                                        }}
                                        options={[
                                          { value: 'openrouter', label: 'OpenRouter Realtime' },
                                          { value: 'openai', label: 'OpenAI Realtime' },
                                          { value: 'custom', label: 'Custom Realtime WebSocket' },
                                        ]}
                                      />
                                    </div>
                                    <label className="block text-[11px] text-[var(--cgpt-text-secondary)]">
                                      Realtime Endpoint URL
                                      <input
                                        value={settings.liveVoiceBaseUrl}
                                        onChange={(e) =>
                                          setSettings({ ...settings, liveVoiceBaseUrl: e.target.value })
                                        }
                                        placeholder={
                                          settings.liveVoicePreset === 'openrouter'
                                            ? 'https://openrouter.ai/api/alpha/realtime'
                                            : 'wss://api.openai.com/v1/realtime'
                                        }
                                        className={`${ADMIN_INPUT} mt-1 font-mono`}
                                      />
                                    </label>
                                  </div>
                                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                                    <label className="block text-[11px] text-[var(--cgpt-text-secondary)]">
                                      Live Model
                                      <input
                                        value={settings.liveVoiceModel}
                                        onChange={(e) =>
                                          setSettings({ ...settings, liveVoiceModel: e.target.value })
                                        }
                                        placeholder={
                                          settings.liveVoicePreset === 'openrouter'
                                            ? 'google/gemini-live-1'
                                            : 'gpt-realtime'
                                        }
                                        className={`${ADMIN_INPUT} mt-1 font-mono`}
                                      />
                                    </label>
                                    <label className="block text-[11px] text-[var(--cgpt-text-secondary)]">
                                      Voice
                                      <input
                                        value={settings.liveVoiceVoice}
                                        onChange={(e) =>
                                          setSettings({ ...settings, liveVoiceVoice: e.target.value })
                                        }
                                        placeholder="alloy"
                                        className={`${ADMIN_INPUT} mt-1 font-mono`}
                                      />
                                    </label>
                                    <label className="block text-[11px] text-[var(--cgpt-text-secondary)]">
                                      API Key {settings.liveVoiceHasApiKey ? '(configured)' : ''}
                                      <div className="mt-1 flex gap-1.5">
                                        <input
                                          type="password"
                                          value={liveVoiceApiKeyInput}
                                          onChange={(e) => setLiveVoiceApiKeyInput(e.target.value)}
                                          placeholder={
                                            settings.liveVoiceHasApiKey
                                              ? '•••••••• (leave blank to keep)'
                                              : 'sk-or-... / sk-...'
                                          }
                                          className={`${ADMIN_INPUT} font-mono`}
                                        />
                                        {settings.liveVoiceHasApiKey && (
                                          <button
                                            type="button"
                                            onClick={async () => {
                                              await handleSaveSettings({
                                                liveVoiceApiKey: '__CLEAR__',
                                              });
                                              setLiveVoiceApiKeyInput('');
                                            }}
                                            className={ADMIN_BTN.danger}
                                          >
                                            Clear
                                          </button>
                                        )}
                                      </div>
                                    </label>
                                  </div>
                                </div>
                              </SpringCollapse>
                            </div>

                          <div className="flex flex-wrap items-center justify-end gap-2">
                            {settings.liveVoiceEnabled && (
                              <button
                                type="button"
                                disabled={testingLiveVoice}
                                onClick={async () => {
                                  setTestingLiveVoice(true);
                                  try {
                                    await saveVoiceSettings();
                                    const res = await adminTestLiveVoice();
                                    notifySaved(
                                      `Live Voice connected (${res.model})`,
                                      'success'
                                    );
                                  } catch (err) {
                                    notifySaved(
                                      err instanceof Error ? err.message : 'Live Voice test failed',
                                      'info'
                                    );
                                  } finally {
                                    setTestingLiveVoice(false);
                                  }
                                }}
                                className={ADMIN_BTN.secondary}
                              >
                                {testingLiveVoice ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <Sparkles className="h-3.5 w-3.5" />
                                )}
                                Test Live Call
                              </button>
                            )}
                            {settings.sttMode === 'openai' && (
                              <button
                                type="button"
                                disabled={testingStt}
                                onClick={async () => {
                                  setTestingStt(true);
                                  try {
                                    await saveVoiceSettings();
                                    const samples = new Float32Array(16_000 * 0.4);
                                    const wav = encodeWavPcm16(samples, 16_000);
                                    const resText = await transcribeAudioBlob(
                                      new Blob([wav], { type: 'audio/wav' })
                                    );
                                    notifySaved(
                                      resText ? `STT verified: "${resText}"` : 'STT endpoint verified (200 OK)',
                                      'success'
                                    );
                                  } catch (err) {
                                    notifySaved(err instanceof Error ? err.message : 'STT test failed', 'info');
                                  } finally {
                                    setTestingStt(false);
                                  }
                                }}
                                className={ADMIN_BTN.secondary}
                              >
                                {testingStt ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <Sparkles className="h-3.5 w-3.5" />
                                )}
                                Test STT
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={testingTts}
                              onClick={async () => {
                                unlockSpeechAudio();
                                setTestingTts(true);
                                try {
                                  await saveVoiceSettings();
                                  await speakTextWithMode(
                                    'Ensemble text to speech is working.',
                                    settings.ttsMode,
                                    {
                                      bypassCache: true,
                                      onError: (msg) => notifySaved(msg, 'info'),
                                    }
                                  );
                                } finally {
                                  setTestingTts(false);
                                }
                              }}
                              className={ADMIN_BTN.secondary}
                            >
                              {testingTts ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <Sparkles className="h-3.5 w-3.5" />
                              )}
                              Test TTS
                            </button>
                            <button
                              type="button"
                              onClick={() => void saveVoiceSettings()}
                              className={ADMIN_BTN.primary}
                            >
                              <Save className="h-3.5 w-3.5" />
                              Save Voice Settings
                            </button>
                          </div>
                        </div>

                        <div className={`${ADMIN_CARD} space-y-3`}>
                          <div>
                            <h3 className="text-xs font-semibold text-[var(--cgpt-text)]">
                              Chat Title Generation
                            </h3>
                            <p className="mt-0.5 text-[11px] text-[var(--cgpt-text-muted)]">
                              Automatically summarize the first exchange into a concise conversation title.
                            </p>
                          </div>
                          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                            <AdminSwitch
                              checked={settings.titleGenerationEnabled}
                              onChange={(checked) =>
                                handleSaveSettings({ titleGenerationEnabled: checked })
                              }
                              label="Enable Automatic Title Generation"
                            />
                            <div className="text-[11px] text-[var(--cgpt-text-secondary)]">
                              <div className="mb-1">Title Generation Model</div>
                              <ThemedSelect
                                size="sm"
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
                                  },
                                  ...models
                                    .filter((m) => m.accessScope !== 'hidden')
                                    .map((m) => ({
                                      value: m.id,
                                      label: m.displayName,
                                      icon: <ModelIcon iconKey={m.iconKey} className="h-3.5 w-3.5" />,
                                    })),
                                ]}
                              />
                            </div>
                          </div>
                        </div>
                      </div>
                    )}
                  </motion.div>
                </AnimatePresence>
              </div>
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
            {activeAuthFlow &&
              (() => {
                const activeMethodInfo = activeAuthFlow.availableMethods?.find(
                  (m) => m.id === activeAuthFlow.methodId
                );
                const showInteractiveShell =
                  activeAuthFlow.phase !== 'completed' &&
                  Boolean(
                    activeMethodInfo?.isShellFallback ||
                      activeAuthFlow.methodId === 'custom-cli-shell'
                  );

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
                        <div className="flex items-center gap-2.5">
                          <Terminal className="h-4 w-4 text-emerald-500" />
                          <div>
                            <h4 className="text-sm font-semibold">Connect ACP Account</h4>
                            <p className="font-mono text-[11px] text-[var(--cgpt-text-muted)]">
                              {activeMethodInfo?.name || activeAuthFlow.methodId}
                              {activeMethodInfo
                                ? ` (${formatAuthMethodTypeLabel(activeMethodInfo.type)})`
                                : ''}{' '}
                              · {activeAuthFlow.phase}
                            </p>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={requestCloseAuthFlow}
                          className={ADMIN_BTN.icon}
                        >
                          <X className="h-4 w-4" />
                        </button>
                      </div>

                      {activeAuthFlow.availableMethods &&
                        activeAuthFlow.availableMethods.length > 1 && (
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
                                    className={`relative inline-flex h-8 items-center rounded-lg border px-2.5 text-xs font-medium transition-colors ${
                                      isCurrent
                                        ? 'border-[var(--cgpt-text)] text-[var(--cgpt-bg)]'
                                        : 'border-[var(--cgpt-border)] text-[var(--cgpt-text-secondary)] hover:bg-[var(--cgpt-surface-hover)]'
                                    }`}
                                    title={m.description || m.name}
                                  >
                                    {isCurrent && (
                                      <motion.span
                                        layoutId="authMethodPill"
                                        transition={{ type: 'spring', stiffness: 460, damping: 34 }}
                                        className="absolute inset-0 rounded-lg bg-[var(--cgpt-text)]"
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
                                  const prov = providers.find(
                                    (p) => p.id === activeAuthFlow.providerId
                                  );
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
                                          message:
                                            'Authenticated and saved in the isolated account volume.',
                                        }
                                      : null
                                  );
                                }}
                              />
                            ) : (
                              <>
                                {activeAuthFlow.authorizationUrl && (
                                  <div className="space-y-2 rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]/40 p-3">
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
                                            const ok = await copyToClipboard(
                                              activeAuthFlow.authorizationUrl
                                            );
                                            if (!ok) return;
                                            setCopiedAuthUrl(true);
                                            setTimeout(() => setCopiedAuthUrl(false), 1800);
                                          }}
                                          className={ADMIN_BTN.secondary}
                                        >
                                          {copiedAuthUrl ? (
                                            <Check className="h-3.5 w-3.5 text-emerald-500" />
                                          ) : (
                                            <Copy className="h-3.5 w-3.5" />
                                          )}
                                          {copiedAuthUrl ? 'Copied' : 'Copy'}
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => setShowFullAuthUrl((v) => !v)}
                                          className={ADMIN_BTN.secondary}
                                        >
                                          {showFullAuthUrl ? (
                                            <ChevronUp className="h-3.5 w-3.5" />
                                          ) : (
                                            <ChevronDown className="h-3.5 w-3.5" />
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
                                          className={ADMIN_BTN.primary}
                                        >
                                          <ExternalLink className="h-3.5 w-3.5" />
                                          Open OAuth Sign-In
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
                                  <pre className="max-h-40 overflow-auto rounded-lg border border-[var(--cgpt-border)] bg-black/50 p-3 font-mono text-[11px] text-emerald-300">
                                    {activeAuthFlow.terminalOutput}
                                  </pre>
                                )}

                                {activeAuthFlow.elicitationForm && (
                                  <div className="space-y-2.5 rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]/30 p-3">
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
                                          autoComplete={field.secret ? 'new-password' : 'off'}
                                          data-lpignore="true"
                                          data-1p-ignore="true"
                                          value={elicitationValues[field.name] ?? ''}
                                          onChange={(e) =>
                                            setElicitationValues((prev) => ({
                                              ...prev,
                                              [field.name]: e.target.value,
                                            }))
                                          }
                                          className={`${ADMIN_INPUT} font-mono`}
                                        />
                                      </div>
                                    ))}
                                    <div className="flex justify-end gap-2 pt-1">
                                      <button
                                        type="button"
                                        disabled={submittingAuthInput}
                                        onClick={() => handleSubmitAuthResponse('decline')}
                                        className={ADMIN_BTN.secondary}
                                      >
                                        Cancel
                                      </button>
                                      <button
                                        type="button"
                                        disabled={submittingAuthInput}
                                        onClick={() => handleSubmitAuthResponse('accept')}
                                        className={ADMIN_BTN.primary}
                                      >
                                        Submit Credentials
                                      </button>
                                    </div>
                                  </div>
                                )}

                                {(activeAuthFlow.needsCodeInput ||
                                  activeAuthFlow.needsCallbackRelay) &&
                                  !activeAuthFlow.elicitationForm &&
                                  activeAuthFlow.phase !== 'completed' && (
                                    <div className="space-y-2 rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]/30 p-3">
                                      <label className="block text-[11px] font-medium text-[var(--cgpt-text-secondary)]">
                                        Paste OAuth callback URL (`http://localhost:...`), authorization code, or prompt input:
                                      </label>
                                      <div className="flex gap-2">
                                        <input
                                          value={authCodeInput}
                                          onChange={(e) => setAuthCodeInput(e.target.value)}
                                          placeholder="http://localhost:.../callback?code=... or auth code"
                                          className={`${ADMIN_INPUT} flex-1 font-mono`}
                                        />
                                        <button
                                          type="button"
                                          disabled={submittingAuthInput || !authCodeInput.trim()}
                                          onClick={() => {
                                            const trimmed = authCodeInput.trim();
                                            const isLoopbackUrl =
                                              /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//i.test(
                                                trimmed
                                              );
                                            void handleSubmitAuthResponse(
                                              'accept',
                                              isLoopbackUrl
                                                ? { callbackUrl: trimmed }
                                                : { input: trimmed }
                                            );
                                          }}
                                          className={ADMIN_BTN.primary}
                                        >
                                          Complete OAuth
                                        </button>
                                      </div>
                                    </div>
                                  )}

                                {activeAuthFlow.error && (
                                  <div className="space-y-2 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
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
                                      className={ADMIN_BTN.secondary}
                                    >
                                      <Terminal className="h-3.5 w-3.5" />
                                      Open Interactive CLI Shell Instead
                                    </button>
                                  </div>
                                )}

                                {(activeAuthFlow.phase === 'starting' ||
                                  activeAuthFlow.phase === 'verifying') && (
                                  <div className="flex items-center gap-2 text-xs text-[var(--cgpt-text-muted)]">
                                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                    <span>Communicating with ACP harness...</span>
                                  </div>
                                )}
                              </>
                            )}

                            {activeAuthFlow.phase === 'completed' && (
                              <div className="flex items-center gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-400">
                                <CheckCircle2 className="h-4 w-4 shrink-0" />
                                <span>
                                  Authenticated and persisted in the isolated account volume.
                                </span>
                              </div>
                            )}
                          </motion.div>
                        </AnimatePresence>
                      </SmoothModalBody>

                      <div className="flex shrink-0 justify-end border-t border-[var(--cgpt-border)] px-5 pb-4 pt-3">
                        <button
                          type="button"
                          onClick={() => setActiveAuthFlow(null)}
                          className={ADMIN_BTN.secondary}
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
