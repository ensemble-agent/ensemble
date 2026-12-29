import type { NotificationEventPrefs } from '../lib/notifications';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, LayoutGroup, animate, motion, useMotionValue } from 'framer-motion';
import {
  BookOpen,
  Bot,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  FileText,
  Globe,
  KeyRound,
  Loader2,
  Lock,
  Mic,
  Moon,
  Pencil,
  Plug,
  Plus,
  RefreshCw,
  Save,
  Search,
  Settings,
  Share2,
  SlidersHorizontal,
  Sparkles,
  Store,
  Sun,
  Terminal,
  Trash2,
  Unplug,
  X,
} from 'lucide-react';
import { resolveModelProviderGroup } from '../../shared/model-providers';
import { isPermissionPolicyAllowed } from '../../shared/permissions';
import type {
  AgentConfig,
  Conversation,
  CustomPrompt,
  CustomSkill,
  McpMarketplaceItem,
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
  deleteUserPrompt,
  deleteUserPersonalMcpServer,
  deleteUserSkill,
  disconnectUserMcpServer,
  fetchUserAgents,
  fetchUserMcpServers,
  fetchUserModels,
  fetchUserPrompts,
  fetchUserSharedLinks,
  fetchUserSkills,
  installMarketplaceMcpServer,
  pollUserMcpOAuth,
  saveUserAgent,
  saveUserHiddenModels,
  saveUserMcpCredentials,
  saveUserModelPermission,
  saveUserPersonalMcpServer,
  saveUserPrompt,
  saveUserSkill,
  startUserMcpOAuth,
  testUserPersonalMcpServer,
  toggleUserHiddenModel,
  toggleUserMcpServer,
  toggleUserSkill,
  uninstallMarketplaceMcpServer,
  updateConversationShare,
  uploadUserAgentFile,
} from '../lib/api';
import { copyToClipboard } from '../lib/clipboard';
import { useHorizontalWheelScroll } from '../lib/horizontalScroll';
import { notifySaved } from '../lib/toast';
import { KEYBOARD_SHORTCUTS } from '../lib/shortcuts';
import { ConfirmDialog } from './ConfirmDialog';
import { ModelIcon } from './ModelIcon';
import { ThemedSelect } from './ThemedSelect';
import { PromptEditorForm } from './PromptEditorForm';
import { SkillEditorForm } from './SkillEditorForm';
import { UserVoiceSettingsTab } from './UserVoiceSettingsTab';
import { BiometricLockSettingsCard, MultiServerSwitcherCard } from './GeneralExtraCards';
import type { BiometricLockConfig } from '../lib/biometricLock';
import { AgentEditorForm } from './admin/AgentEditorForm';
import {
  ADMIN_BADGE,
  ADMIN_BTN,
  ADMIN_CARD,
  ADMIN_INPUT,
  AdminSwitch,
  SpringCollapse,
} from './admin/adminUi';

export type UserSettingsTab =
  | 'general'
  | 'voice'
  | 'agents'
  | 'prompts'
  | 'skills'
  | 'mcp'
  | 'models'
  | 'shares';

interface UserSettingsModalProps {
  open: boolean;
  initialTab?: UserSettingsTab;
  shortcutsFocusToken?: number;
  user: UserPublic;
  darkMode: boolean;
  onToggleDarkMode: () => void;
  permissionPolicy: PermissionPolicy;
  onChangePermissionPolicy: (policy: PermissionPolicy) => void;
  defaultModelId?: string | null;
  onChangeDefaultModelId?: (modelId: string | null) => void;
  notificationsEnabledByAdmin?: boolean;
  notificationsEnabled?: boolean;
  notificationEvents?: NotificationEventPrefs;
  onChangeNotificationEvents?: (next: NotificationEventPrefs) => void;
  onChangeNotificationsEnabled?: (enabled: boolean) => void;
  notificationSoundEnabled?: boolean;
  onChangeNotificationSoundEnabled?: (enabled: boolean) => void;
  markdownAutoFormatEnabled?: boolean;
  onChangeMarkdownAutoFormatEnabled?: (enabled: boolean) => void;
  onBiometricLockConfigChanged?: (config: BiometricLockConfig) => void;
  onLockNow?: () => void;
  onModelsUpdated: () => Promise<void>;
  onPromptsUpdated?: () => Promise<void>;
  onSkillsUpdated?: () => Promise<void>;
  onMcpUpdated?: () => Promise<void>;
  onConversationShareChanged?: (conversation: Conversation) => void;
  onClose: () => void;
}

function SmoothSettingsBody({ children }: { children: ReactNode }) {
  const outerRef = useRef<HTMLDivElement | null>(null);
  const innerRef = useRef<HTMLDivElement | null>(null);
  const [contentHeight, setContentHeight] = useState<number | null>(null);
  const [maxBodyHeight, setMaxBodyHeight] = useState<number | null>(null);

  useEffect(() => {
    const el = innerRef.current;
    if (!el) return;
    const update = () => {
      const next = el.scrollHeight;
      if (next > 0) setContentHeight(next);

      const modal = outerRef.current?.parentElement;
      if (modal) {
        // Only count chrome rendered before the body (grab handle, header, tabs).
        let chromeHeight = 0;
        for (const child of Array.from(modal.children)) {
          if (child === outerRef.current) break;
          chromeHeight += (child as HTMLElement).offsetHeight;
        }
        const viewportHeight = window.visualViewport?.height ?? window.innerHeight;
        const isDesktop = window.matchMedia('(min-width: 640px)').matches;
        const available = (isDesktop ? viewportHeight * 0.9 : viewportHeight) - chromeHeight - 2;
        setMaxBodyHeight(Math.max(160, available));
      }
    };
    update();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', update);
      return () => window.removeEventListener('resize', update);
    }
    const observer = new ResizeObserver(update);
    observer.observe(el);
    window.addEventListener('resize', update);
    window.visualViewport?.addEventListener('resize', update);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', update);
      window.visualViewport?.removeEventListener('resize', update);
    };
  }, []);

  const targetHeight =
    contentHeight === null
      ? null
      : maxBodyHeight === null
        ? contentHeight
        : Math.min(contentHeight, maxBodyHeight);
  const needsScroll =
    contentHeight !== null && maxBodyHeight !== null && contentHeight > maxBodyHeight + 0.5;

  return (
    <div ref={outerRef} className="min-h-0 flex-1 text-xs">
      <motion.div
        animate={targetHeight !== null ? { height: targetHeight } : undefined}
        transition={{ type: 'spring', stiffness: 360, damping: 34 }}
        className={needsScroll ? 'overflow-y-auto overscroll-contain' : 'overflow-hidden'}
      >
        <div
          ref={innerRef}
          className="p-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:p-5"
        >
          {children}
        </div>
      </motion.div>
    </div>
  );
}

export function UserSettingsModal({
  open,
  initialTab = 'general',
  shortcutsFocusToken = 0,
  user,
  darkMode,
  onToggleDarkMode,
  permissionPolicy,
  onChangePermissionPolicy,
  defaultModelId = null,
  onChangeDefaultModelId,
  notificationsEnabledByAdmin = true,
  notificationsEnabled = false,
  notificationEvents,
  onChangeNotificationEvents,
  onChangeNotificationsEnabled,
  notificationSoundEnabled = true,
  onChangeNotificationSoundEnabled,
  markdownAutoFormatEnabled = true,
  onChangeMarkdownAutoFormatEnabled,
  onBiometricLockConfigChanged,
  onLockNow,
  onModelsUpdated,
  onPromptsUpdated,
  onSkillsUpdated,
  onMcpUpdated,
  onConversationShareChanged,
  onClose,
}: UserSettingsModalProps) {
  const [tab, setTab] = useState<UserSettingsTab>(initialTab);
  const tabStripRef = useRef<HTMLDivElement>(null);
  useHorizontalWheelScroll(tabStripRef, open);

  // Agents state
  const [agents, setAgents] = useState<AgentConfig[]>([]);
  const [customAgentsEnabled, setCustomAgentsEnabled] = useState(true);
  const [editingAgentId, setEditingAgentId] = useState<string | 'new' | null>(null);

  // Prompts state
  const [prompts, setPrompts] = useState<CustomPrompt[]>([]);
  const [customPromptsEnabled, setCustomPromptsEnabled] = useState(true);
  const [editingPromptId, setEditingPromptId] = useState<string | 'new' | null>(null);

  // Skills state
  const [skills, setSkills] = useState<CustomSkill[]>([]);
  const [customSkillsEnabled, setCustomSkillsEnabled] = useState(true);
  const [editingSkillId, setEditingSkillId] = useState<string | 'new' | null>(null);

  // MCP state
  const [mcpServers, setMcpServers] = useState<UserMcpServerView[]>([]);
  const [mcpMarketplace, setMcpMarketplace] = useState<McpMarketplaceItem[]>([]);
  const [customMcpEnabled, setCustomMcpEnabled] = useState(true);
  const [mcpMarketplaceEnabled, setMcpMarketplaceEnabled] = useState(true);
  const [userCustomMcpEnabled, setUserCustomMcpEnabled] = useState(true);
  const [allowUserInternalMcpUrls, setAllowUserInternalMcpUrls] = useState(false);
  const [mcpSubtab, setMcpSubtab] = useState<'installed' | 'marketplace'>('installed');
  const [marketplaceQuery, setMarketplaceQuery] = useState('');
  const [marketplaceBusyId, setMarketplaceBusyId] = useState<string | null>(null);
  const [personalFormOpen, setPersonalFormOpen] = useState(false);
  const [personalEditingId, setPersonalEditingId] = useState<string | null>(null);
  const [personalName, setPersonalName] = useState('');
  const [personalDesc, setPersonalDesc] = useState('');
  const [personalTransport, setPersonalTransport] = useState<'http' | 'sse'>('http');
  const [personalUrl, setPersonalUrl] = useState('');
  const [personalToken, setPersonalToken] = useState('');
  const [personalBusy, setPersonalBusy] = useState(false);
  const [testingPersonalId, setTestingPersonalId] = useState<string | null>(null);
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

  // Shared links state
  const [sharedLinks, setSharedLinks] = useState<Conversation[]>([]);
  const [copiedShareId, setCopiedShareId] = useState<string | null>(null);

  // Confirmations
  const [confirmAction, setConfirmAction] = useState<{
    title: string;
    description: string;
    label: string;
    run: () => Promise<void>;
  } | null>(null);
  const shortcutsCardRef = useRef<HTMLDivElement | null>(null);
  const lastShortcutsFocusRef = useRef(shortcutsFocusToken);

  useEffect(() => {
    if (!open || shortcutsFocusToken === lastShortcutsFocusRef.current) return;
    lastShortcutsFocusRef.current = shortcutsFocusToken;
    setTab('general');
    const timer = window.setTimeout(() => {
      shortcutsCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 140);
    return () => window.clearTimeout(timer);
  }, [open, shortcutsFocusToken]);

  // Mobile swipe-down-to-dismiss state
  const modalY = useMotionValue(0);
  const swipeCloseRef = useRef<{
    active: boolean;
    fromHeader: boolean;
    startY: number;
    startTime: number;
    lastY: number;
    scrollEl: HTMLElement | null;
  } | null>(null);

  useEffect(() => {
    if (open) modalY.set(0);
  }, [open, modalY]);

  const isMobileViewport = () =>
    typeof window !== 'undefined' && window.innerWidth < 640;

  const beginModalTouch = (e: React.TouchEvent, fromHeader: boolean) => {
    if (!isMobileViewport() || e.touches.length !== 1) return;
    const target = e.target as HTMLElement | null;
    if (fromHeader && target?.closest('button, a, input')) return;
    const scrollEl = !fromHeader
      ? (target?.closest('[class*="overflow-y-auto"]') as HTMLElement | null)
      : null;
    swipeCloseRef.current = {
      active: fromHeader,
      fromHeader,
      startY: e.touches[0].clientY,
      startTime: performance.now(),
      lastY: e.touches[0].clientY,
      scrollEl,
    };
  };

  const moveModalTouch = (e: React.TouchEvent) => {
    const drag = swipeCloseRef.current;
    if (!drag || e.touches.length !== 1) return;
    const y = e.touches[0].clientY;
    const dy = y - drag.startY;
    drag.lastY = y;

    if (!drag.active) {
      if (dy > 10 && (!drag.scrollEl || drag.scrollEl.scrollTop <= 0)) {
        drag.active = true;
        drag.startY = y;
        drag.startTime = performance.now();
      } else {
        return;
      }
    }

    const offset = y - drag.startY;
    modalY.set(Math.max(0, Math.min(340, offset)));
  };

  const endModalTouch = () => {
    const drag = swipeCloseRef.current;
    swipeCloseRef.current = null;
    if (!drag || !drag.active) return;

    const offset = modalY.get();
    const dt = Math.max(16, performance.now() - drag.startTime);
    const velocity = (drag.lastY - drag.startY) / dt; // px/ms

    if (offset > 80 || velocity > 0.45) {
      onClose();
    } else {
      animate(modalY, 0, { type: 'spring', stiffness: 460, damping: 36 });
    }
  };

  // Allow vertical mouse-wheel scrolling to move the horizontal settings tab strip on desktop
  useEffect(() => {
    if (!open) return;
    const el = tabStripRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (el.scrollWidth <= el.clientWidth) return;
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        e.preventDefault();
        el.scrollLeft += e.deltaY;
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [open]);

  // Close on Escape unless a nested confirmation dialog is active
  useEffect(() => {
    if (!open || confirmAction) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, confirmAction, onClose]);

  const loadData = useCallback(async () => {
    const [modelsRes, agentsRes, promptsRes, skillsRes, mcpRes, sharesRes] = await Promise.all([
      fetchUserModels(true),
      fetchUserAgents(),
      fetchUserPrompts(),
      fetchUserSkills(),
      fetchUserMcpServers(),
      fetchUserSharedLinks().catch(() => []),
    ]);
    setSharedLinks(sharesRes);
    setAllModels(modelsRes);
    setAgents(agentsRes.agents);
    setCustomAgentsEnabled(agentsRes.customAgentsEnabled);
    setPrompts(promptsRes.prompts);
    setCustomPromptsEnabled(promptsRes.customPromptsEnabled);
    setSkills(skillsRes.skills);
    setCustomSkillsEnabled(skillsRes.customSkillsEnabled);
    setMcpServers(mcpRes.servers);
    setMcpMarketplace(mcpRes.marketplace ?? []);
    setCustomMcpEnabled(mcpRes.customMcpEnabled);
    setMcpMarketplaceEnabled(mcpRes.mcpMarketplaceEnabled ?? true);
    setUserCustomMcpEnabled(mcpRes.userCustomMcpEnabled ?? true);
    setAllowUserInternalMcpUrls(mcpRes.allowUserInternalMcpUrls ?? false);
  }, []);

  useEffect(() => {
    if (!open) return;
    setTab(initialTab);
    setEditingAgentId(null);
    setEditingPromptId(null);
    setEditingSkillId(null);
    setPersonalFormOpen(false);
    setPersonalEditingId(null);
    setMcpSubtab('installed');
    setCredSetupServerId(null);
    setOauthFlow(null);
    setMcpError(null);
    setCopiedShareId(null);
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
          maxPermissionPolicy: m.maxPermissionPolicy,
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
    { id: 'voice', label: 'Voice', icon: Mic },
    { id: 'agents', label: 'Your Agents', icon: Bot, badge: agents.length },
    { id: 'prompts', label: 'Prompts', icon: BookOpen, badge: prompts.length },
    { id: 'skills', label: 'Skills', icon: Sparkles, badge: skills.length },
    { id: 'mcp', label: 'MCP Servers', icon: Plug, badge: mcpServers.length },
    { id: 'models', label: 'Models', icon: Eye, badge: hiddenCount > 0 ? hiddenCount : undefined },
    { id: 'shares', label: 'Shared Links', icon: Share2, badge: sharedLinks.length },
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
      await onMcpUpdated?.();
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

  const handleChangeEntryPermission = async (
    entry: UserModelOption,
    policy: PermissionPolicy | ''
  ) => {
    setVisibilityBusyId(entry.id);
    try {
      const updated = await saveUserModelPermission(entry.id, policy || null);
      if (updated) {
        setAllModels((prev) => prev.map((m) => (m.id === entry.id ? updated : m)));
      }
      await onModelsUpdated();
      notifySaved(
        policy
          ? `Set ${entry.displayName} default permissions to ${policy}`
          : `Reset ${entry.displayName} permissions to default`
      );
    } finally {
      setVisibilityBusyId(null);
    }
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
          onClick={onClose}
          className="fixed inset-0 z-50 flex items-stretch justify-center bg-black/60 p-0 backdrop-blur-sm sm:items-center sm:p-4"
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.98, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.98, y: 8 }}
            style={{ y: modalY }}
            transition={{ type: 'spring', stiffness: 420, damping: 34, mass: 0.9 }}
            onClick={(e) => e.stopPropagation()}
            onTouchStart={(e) => beginModalTouch(e, false)}
            onTouchMove={moveModalTouch}
            onTouchEnd={endModalTouch}
            onTouchCancel={endModalTouch}
            className="flex h-full w-full flex-col overflow-hidden rounded-none border-0 bg-[var(--cgpt-bg)] pt-[env(safe-area-inset-top)] text-[var(--cgpt-text)] shadow-2xl sm:h-auto sm:max-h-[90dvh] sm:max-w-4xl sm:rounded-2xl sm:border sm:border-[var(--cgpt-border)] sm:pt-0"
          >
            {/* Mobile grab indicator */}
            <div
              onTouchStart={(e) => {
                e.stopPropagation();
                beginModalTouch(e, true);
              }}
              onTouchMove={(e) => {
                e.stopPropagation();
                moveModalTouch(e);
              }}
              onTouchEnd={(e) => {
                e.stopPropagation();
                endModalTouch();
              }}
              onTouchCancel={(e) => {
                e.stopPropagation();
                endModalTouch();
              }}
              className="flex shrink-0 touch-none justify-center pt-2 pb-0.5 sm:hidden"
            >
              <div className="h-1 w-10 rounded-full bg-[var(--cgpt-border)]" />
            </div>

            {/* Header */}
            <div
              onTouchStart={(e) => {
                e.stopPropagation();
                beginModalTouch(e, true);
              }}
              onTouchMove={(e) => {
                e.stopPropagation();
                moveModalTouch(e);
              }}
              onTouchEnd={(e) => {
                e.stopPropagation();
                endModalTouch();
              }}
              onTouchCancel={(e) => {
                e.stopPropagation();
                endModalTouch();
              }}
              className="flex shrink-0 items-center justify-between border-b border-[var(--cgpt-border)] px-5 py-3.5"
            >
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
              <div
                ref={tabStripRef}
                className="flex shrink-0 flex-nowrap gap-1 touch-pan-x overflow-x-auto overscroll-x-contain border-b border-[var(--cgpt-border)] bg-[var(--cgpt-sidebar)] px-3 py-2 [scrollbar-width:thin] sm:px-4"
              >
                {tabs.map((t) => {
                  const Icon = t.icon;
                  const active = tab === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setTab(t.id)}
                      className={`relative inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-xs font-medium transition-colors sm:px-3 ${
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
            <SmoothSettingsBody>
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
                      <div className={`${ADMIN_CARD} flex flex-wrap items-center justify-between gap-2`}>
                        <div className="min-w-0">
                          <div className="font-medium text-[var(--cgpt-text)]">Account</div>
                          <div className="mt-0.5 truncate text-[11px] text-[var(--cgpt-text-muted)]">
                            {user.username} • {user.email}
                          </div>
                        </div>
                        <span className={`${ADMIN_BADGE.neutral} shrink-0 capitalize`}>{user.role}</span>
                      </div>

                      <div className={`${ADMIN_CARD} flex flex-wrap items-center justify-between gap-2`}>
                        <div className="min-w-0">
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

                      {onChangeDefaultModelId && (
                        <div className={`${ADMIN_CARD} space-y-2`}>
                          <div>
                            <div className="font-medium text-[var(--cgpt-text)]">
                              Default Model (This Device)
                            </div>
                            <div className="mt-0.5 text-[11px] text-[var(--cgpt-text-muted)]">
                              New-chat default stored on this device.
                            </div>
                          </div>
                          <ThemedSelect<string>
                            size="sm"
                            value={
                              defaultModelId &&
                              allModels.some((m) => m.id === defaultModelId && !m.isHidden)
                                ? defaultModelId
                                : ''
                            }
                            onChange={(val) => onChangeDefaultModelId(val || null)}
                            options={[
                              {
                                value: '',
                                label: 'Automatic (first available model)',
                                description: 'Use the first visible model in the list',
                              },
                              ...allModels
                                .filter((m) => !m.isHidden)
                                .map((m) => ({
                                  value: m.id,
                                  label: m.displayName,
                                  description:
                                    resolveModelProviderGroup(m)?.label ||
                                    (m.kind === 'agent' ? 'Agent' : undefined),
                                  icon: <ModelIcon iconKey={m.iconKey} className="h-3.5 w-3.5" />,
                                })),
                            ]}
                          />
                        </div>
                      )}

                      <div className={`${ADMIN_CARD} space-y-2`}>
                        <div>
                          <div className="font-medium text-[var(--cgpt-text)]">
                            Default Tool Permission Policy
                          </div>
                          <div className="mt-0.5 text-[11px] text-[var(--cgpt-text-muted)]">
                            Default approval mode for new chats.
                          </div>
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

                      {notificationsEnabledByAdmin && onChangeNotificationsEnabled && (
                        <div className={`${ADMIN_CARD} space-y-3`}>
                          <div>
                            <div className="font-medium text-[var(--cgpt-text)]">
                              Notifications
                            </div>
                            <div className="mt-0.5 text-[11px] text-[var(--cgpt-text-muted)]">
                              Alerts when viewing another tab or chat.
                            </div>
                          </div>
                          <AdminSwitch
                            checked={notificationsEnabled}
                            onChange={(checked) => {
                              if (
                                checked &&
                                typeof Notification !== 'undefined' &&
                                Notification.permission === 'default'
                              ) {
                                void Notification.requestPermission().finally(() => {
                                  onChangeNotificationsEnabled(true);
                                });
                                return;
                              }
                              onChangeNotificationsEnabled(checked);
                            }}
                            label="Browser notifications"
                            description={
                              typeof Notification === 'undefined'
                                ? 'Not supported in this browser.'
                                : Notification.permission === 'denied'
                                  ? 'Blocked in browser site settings.'
                                  : 'Show alerts for the events below.'
                            }
                          />
                          {notificationEvents &&
                            onChangeNotificationEvents &&
                            (
                              [
                                ['response', 'Response finished'],
                                ['error', 'Response failed'],
                                ['permission', 'Permission needed'],
                              ] as const
                            ).map(([key, label]) => (
                              <AdminSwitch
                                key={key}
                                checked={notificationEvents[key]}
                                onChange={(checked) =>
                                  onChangeNotificationEvents({ ...notificationEvents, [key]: checked })
                                }
                                label={label}
                              />
                            ))}
                          {onChangeNotificationSoundEnabled && (
                            <AdminSwitch
                              checked={notificationSoundEnabled}
                              onChange={onChangeNotificationSoundEnabled}
                              label="Play notification chime"
                              description="Play a chime for selected events."
                            />
                          )}
                        </div>
                      )}

                      {onChangeMarkdownAutoFormatEnabled && (
                        <div className={`${ADMIN_CARD} space-y-3`}>
                          <div>
                            <div className="font-medium text-[var(--cgpt-text)]">
                              Prompt Editor
                            </div>
                            <div className="mt-0.5 text-[11px] text-[var(--cgpt-text-muted)]">
                              Smart formatting while typing.
                            </div>
                          </div>
                          <AdminSwitch
                            checked={markdownAutoFormatEnabled}
                            onChange={onChangeMarkdownAutoFormatEnabled}
                            label="Markdown auto-formatting"
                            description="Auto-close code blocks and continue lists/quotes on Enter."
                          />
                        </div>
                      )}

                      <div ref={shortcutsCardRef} className={`${ADMIN_CARD} space-y-2.5`}>
                        <div>
                          <div className="font-medium text-[var(--cgpt-text)]">
                            Keyboard Shortcuts
                          </div>
                          <div className="mt-0.5 text-[11px] text-[var(--cgpt-text-muted)]">
                            Ctrl/Cmd+/ or ? to open.
                          </div>
                        </div>
                        <div className="divide-y divide-[var(--cgpt-border)]/70">
                          {KEYBOARD_SHORTCUTS.map((shortcut) => (
                            <div
                              key={shortcut.id}
                              className="flex items-start justify-between gap-3 py-2"
                            >
                              <div className="min-w-0">
                                <div className="text-[12px] font-medium text-[var(--cgpt-text)]">
                                  {shortcut.label}
                                </div>
                                <div className="mt-0.5 text-[11px] text-[var(--cgpt-text-muted)]">
                                  {shortcut.description}
                                </div>
                              </div>
                              <span className="flex shrink-0 flex-wrap items-center justify-end gap-1 pt-0.5">
                                {shortcut.keys.map((keyLabel) => (
                                  <kbd
                                    key={keyLabel}
                                    className="rounded-md border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-1.5 py-0.5 font-mono text-[10px] font-medium text-[var(--cgpt-text)]"
                                  >
                                    {keyLabel}
                                  </kbd>
                                ))}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>

                      <BiometricLockSettingsCard
                        user={user}
                        onConfigChanged={onBiometricLockConfigChanged}
                        onLockNow={() => {
                          onClose();
                          onLockNow?.();
                        }}
                      />

                      <MultiServerSwitcherCard />
                    </>
                  )}

                  {tab === 'voice' && <UserVoiceSettingsTab />}

                  {tab === 'agents' && (
                    <div className="space-y-4">
                      <div className={`${ADMIN_CARD} flex items-center justify-between gap-3`}>
                        <div className="min-w-0 flex-1">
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
                            className={`${ADMIN_BTN.primary} whitespace-nowrap`}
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

                      <SpringCollapse open={Boolean(editingAgentId)} itemKey={editingAgentId ?? undefined}>
                        <AgentEditorForm
                          key={editingAgentId ?? 'closed'}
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
                      </SpringCollapse>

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
                                    {ag.defaultPermissionPolicy && (
                                      <span className={ADMIN_BADGE.info}>
                                        perm: {ag.defaultPermissionPolicy}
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

                  {tab === 'prompts' && (
                    <div className="space-y-4">
                      <div className={`${ADMIN_CARD} flex items-center justify-between gap-3`}>
                        <div className="min-w-0 flex-1">
                          <h3 className="text-xs font-semibold text-[var(--cgpt-text)]">
                            Custom Prompts ({prompts.length})
                          </h3>
                          <p className="mt-0.5 text-[11px] text-[var(--cgpt-text-muted)]">
                            Personal prompts belong only to your account. Server-wide prompts are shared by administrators.
                          </p>
                        </div>
                        {(customPromptsEnabled || user.role === 'admin') && (
                          <button
                            type="button"
                            onClick={() =>
                              setEditingPromptId(editingPromptId === 'new' ? null : 'new')
                            }
                            className={`${ADMIN_BTN.primary} whitespace-nowrap`}
                          >
                            <Plus className="h-3.5 w-3.5" />
                            New Prompt
                          </button>
                        )}
                      </div>

                      {!customPromptsEnabled && user.role !== 'admin' && (
                        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-300">
                          Custom prompts are currently disabled by an administrator.
                        </div>
                      )}

                      <SpringCollapse open={Boolean(editingPromptId)} itemKey={editingPromptId ?? undefined}>
                        <PromptEditorForm
                          key={editingPromptId ?? 'closed'}
                          initialPrompt={
                            editingPromptId && editingPromptId !== 'new'
                              ? prompts.find((p) => p.id === editingPromptId) ?? null
                              : null
                          }
                          isAdmin={false}
                          onSave={(payload) => saveUserPrompt(payload)}
                          onCancel={() => setEditingPromptId(null)}
                          onChanged={async () => {
                            await loadData();
                            if (onPromptsUpdated) await onPromptsUpdated();
                          }}
                        />
                      </SpringCollapse>

                      {prompts.length === 0 ? (
                        <div
                          className={`${ADMIN_CARD} py-10 text-center text-xs text-[var(--cgpt-text-muted)]`}
                        >
                          <BookOpen className="mx-auto mb-2 h-6 w-6 opacity-50" />
                          No custom prompts yet. Create one to invoke it via /slug or the composer prompt picker.
                        </div>
                      ) : (
                        <div className="space-y-2">
                          {prompts.map((p) => (
                            <div
                              key={p.id}
                              className={`${ADMIN_CARD} flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between`}
                            >
                              <div className="min-w-0 flex-1 space-y-1">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="text-xs font-semibold text-[var(--cgpt-text)]">
                                    {p.name}
                                  </span>
                                  <span className={`${ADMIN_BADGE.neutral} font-mono`}>
                                    /{p.slug}
                                  </span>
                                  {p.isGlobal ? (
                                    <span className={ADMIN_BADGE.info}>
                                      <Globe className="h-3 w-3" />
                                      Server-Wide
                                    </span>
                                  ) : (
                                    <span className={ADMIN_BADGE.neutral}>
                                      <Lock className="h-3 w-3" />
                                      Personal
                                    </span>
                                  )}
                                </div>
                                {p.description && (
                                  <p className="text-[11px] text-[var(--cgpt-text-muted)]">
                                    {p.description}
                                  </p>
                                )}
                                <p className="line-clamp-2 font-mono text-[11px] text-[var(--cgpt-text-secondary)]">
                                  {p.content}
                                </p>
                              </div>

                              {!p.isGlobal && (
                                <div className="flex shrink-0 items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setEditingPromptId(editingPromptId === p.id ? null : p.id)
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
                                        title: 'Delete personal prompt?',
                                        description: `Delete "${p.name}"?`,
                                        label: 'Delete',
                                        run: async () => {
                                          await deleteUserPrompt(p.id);
                                          if (editingPromptId === p.id) setEditingPromptId(null);
                                          await loadData();
                                          if (onPromptsUpdated) await onPromptsUpdated();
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
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {tab === 'skills' && (
                    <div className="space-y-4">
                      <div className={`${ADMIN_CARD} flex items-center justify-between gap-3`}>
                        <div className="min-w-0 flex-1">
                          <h3 className="text-xs font-semibold text-[var(--cgpt-text)]">
                            Agent Skills ({skills.length})
                          </h3>
                          <p className="mt-0.5 text-[11px] text-[var(--cgpt-text-muted)]">
                            Enabled skills sync into sessions (.agents/skills).
                          </p>
                        </div>
                        {(customSkillsEnabled || user.role === 'admin') && (
                          <button
                            type="button"
                            onClick={() =>
                              setEditingSkillId(editingSkillId === 'new' ? null : 'new')
                            }
                            className={`${ADMIN_BTN.primary} whitespace-nowrap`}
                          >
                            <Plus className="h-3.5 w-3.5" />
                            New Skill
                          </button>
                        )}
                      </div>

                      {!customSkillsEnabled && user.role !== 'admin' && (
                        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-300">
                          Custom skills are currently disabled by an administrator.
                        </div>
                      )}

                      <SpringCollapse open={Boolean(editingSkillId)} itemKey={editingSkillId ?? undefined}>
                        <SkillEditorForm
                          key={editingSkillId ?? 'closed'}
                          initialSkill={
                            editingSkillId && editingSkillId !== 'new'
                              ? skills.find((s) => s.id === editingSkillId) ?? null
                              : null
                          }
                          isAdmin={false}
                          onSave={(payload) => saveUserSkill(payload)}
                          onCancel={() => setEditingSkillId(null)}
                          onChanged={async () => {
                            await loadData();
                            if (onSkillsUpdated) await onSkillsUpdated();
                          }}
                        />
                      </SpringCollapse>

                      {skills.length === 0 ? (
                        <div
                          className={`${ADMIN_CARD} py-10 text-center text-xs text-[var(--cgpt-text-muted)]`}
                        >
                          <Sparkles className="mx-auto mb-2 h-6 w-6 opacity-50" />
                          No skills yet. Create a personal skill or enable server-wide skills shared by an administrator.
                        </div>
                      ) : (
                        <div className="space-y-2.5">
                          {skills.map((sk) => (
                            <div key={sk.id} className={`${ADMIN_CARD} space-y-2.5`}>
                              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                                <div className="min-w-0 flex-1 space-y-1">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <span className="text-xs font-semibold text-[var(--cgpt-text)]">
                                      {sk.name}
                                    </span>
                                    <span className={`${ADMIN_BADGE.neutral} font-mono`}>
                                      {sk.slug}
                                    </span>
                                    {sk.isGlobal ? (
                                      <span className={ADMIN_BADGE.info}>
                                        <Globe className="h-3 w-3" />
                                        Server-Wide
                                      </span>
                                    ) : (
                                      <span className={ADMIN_BADGE.neutral}>
                                        <Lock className="h-3 w-3" />
                                        Personal
                                      </span>
                                    )}
                                  </div>
                                  {sk.description && (
                                    <p className="text-[11px] text-[var(--cgpt-text-muted)]">
                                      {sk.description}
                                    </p>
                                  )}
                                </div>

                                {!sk.isGlobal && (
                                  <div className="flex shrink-0 items-center gap-1.5">
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setEditingSkillId(editingSkillId === sk.id ? null : sk.id)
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
                                          title: 'Delete personal skill?',
                                          description: `Delete "${sk.name}"?`,
                                          label: 'Delete',
                                          run: async () => {
                                            await deleteUserSkill(sk.id);
                                            if (editingSkillId === sk.id) setEditingSkillId(null);
                                            await loadData();
                                            if (onSkillsUpdated) await onSkillsUpdated();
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
                                )}
                              </div>

                              <AdminSwitch
                                checked={!sk.userDisabled}
                                onChange={async (checked) => {
                                  const next = await toggleUserSkill(sk.id, checked);
                                  setSkills(next);
                                  if (onSkillsUpdated) await onSkillsUpdated();
                                  notifySaved(
                                    `Skill "${sk.name}" ${checked ? 'enabled' : 'disabled'}`
                                  );
                                }}
                                label="Active in chat sessions"
                                description="Synced to .agents/skills and slash commands"
                              />
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {tab === 'mcp' && (
                    <div className="space-y-4">
                      <div className={ADMIN_CARD}>
                        <div className="flex items-center justify-between gap-3">
                          <div className="min-w-0 flex-1">
                            <h3 className="text-xs font-semibold text-[var(--cgpt-text)]">
                              MCP Servers &amp; Marketplace
                            </h3>
                            <p className="mt-0.5 text-[11px] text-[var(--cgpt-text-muted)]">
                              Connect remote MCP servers or install from the Marketplace.
                            </p>
                          </div>
                          {customMcpEnabled && (userCustomMcpEnabled || user.role === 'admin') && (
                            <button
                              type="button"
                              onClick={() => {
                                setPersonalEditingId(null);
                                setPersonalName('');
                                setPersonalDesc('');
                                setPersonalTransport('http');
                                setPersonalUrl('');
                                setPersonalToken('');
                                if (mcpSubtab === 'marketplace') {
                                  setMcpSubtab('installed');
                                  setPersonalFormOpen(true);
                                } else {
                                  setPersonalFormOpen((v) => !v);
                                }
                              }}
                              className={`${ADMIN_BTN.primary} whitespace-nowrap`}
                            >
                              <Plus className="h-3.5 w-3.5" />
                              Connect MCP
                            </button>
                          )}
                        </div>
                        <div className="mt-3 max-w-full overflow-x-auto border-t border-[var(--cgpt-border)] pt-3">
                          <LayoutGroup id="userMcpSubtabs">
                            <div className="inline-flex items-center gap-1 rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] p-0.5">
                              <button
                                type="button"
                                onClick={() => setMcpSubtab('installed')}
                                className={`relative h-7 shrink-0 whitespace-nowrap rounded-md px-2.5 text-[11.5px] font-medium transition-colors ${
                                  mcpSubtab === 'installed'
                                    ? 'text-[var(--cgpt-bg)]'
                                    : 'text-[var(--cgpt-text-secondary)] hover:text-[var(--cgpt-text)]'
                                }`}
                              >
                                {mcpSubtab === 'installed' && (
                                  <motion.span
                                    layoutId="userMcpSubtabPill"
                                    transition={{ type: 'spring', stiffness: 450, damping: 34 }}
                                    className="absolute inset-0 rounded-md bg-[var(--cgpt-text)]"
                                  />
                                )}
                                <span className="relative z-10">My Servers ({mcpServers.length})</span>
                              </button>
                              {mcpMarketplaceEnabled && (
                                <button
                                  type="button"
                                  onClick={() => setMcpSubtab('marketplace')}
                                  className={`relative inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2.5 text-[11.5px] font-medium transition-colors ${
                                    mcpSubtab === 'marketplace'
                                      ? 'text-[var(--cgpt-bg)]'
                                      : 'text-[var(--cgpt-text-secondary)] hover:text-[var(--cgpt-text)]'
                                  }`}
                                >
                                  {mcpSubtab === 'marketplace' && (
                                    <motion.span
                                      layoutId="userMcpSubtabPill"
                                      transition={{ type: 'spring', stiffness: 450, damping: 34 }}
                                      className="absolute inset-0 rounded-md bg-[var(--cgpt-text)]"
                                    />
                                  )}
                                  <Store className="relative z-10 h-3 w-3" />
                                  <span className="relative z-10">Marketplace ({mcpMarketplace.length})</span>
                                </button>
                              )}
                            </div>
                          </LayoutGroup>
                        </div>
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

                      <SpringCollapse
                        open={personalFormOpen && mcpSubtab === 'installed'}
                        itemKey={personalEditingId ?? 'new-personal-mcp'}
                      >
                        <form
                          onSubmit={async (e) => {
                            e.preventDefault();
                            if (!personalName.trim() || !personalUrl.trim()) return;
                            setPersonalBusy(true);
                            setMcpError(null);
                            try {
                              const res = await saveUserPersonalMcpServer({
                                id: personalEditingId || undefined,
                                name: personalName.trim(),
                                description: personalDesc.trim(),
                                transport: personalTransport,
                                url: personalUrl.trim(),
                                bearerToken: personalToken.trim() || undefined,
                              });
                              setMcpServers(res.servers);
                              setPersonalFormOpen(false);
                              setPersonalEditingId(null);
                              await onMcpUpdated?.();
                              notifySaved(`Saved "${res.server.name}"`);
                            } catch (err) {
                              setMcpError(
                                err instanceof Error ? err.message : 'Failed to save MCP server'
                              );
                            } finally {
                              setPersonalBusy(false);
                            }
                          }}
                          className={`${ADMIN_CARD} space-y-3`}
                        >
                          <div className="flex items-center justify-between border-b border-[var(--cgpt-border)] pb-2">
                            <span className="text-xs font-semibold text-[var(--cgpt-text)]">
                              {personalEditingId ? 'Edit Personal MCP Server' : 'Connect Personal MCP Server'}
                            </span>
                            <button
                              type="button"
                              onClick={() => setPersonalFormOpen(false)}
                              className={ADMIN_BTN.icon}
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </div>
                          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                            <label className="text-[11px] text-[var(--cgpt-text-secondary)]">
                              Server Name *
                              <input
                                required
                                value={personalName}
                                onChange={(e) => setPersonalName(e.target.value)}
                                placeholder="My Docs MCP"
                                className={`${ADMIN_INPUT} mt-1`}
                              />
                            </label>
                            <div className="text-[11px] text-[var(--cgpt-text-secondary)]">
                              <div className="mb-1">Transport</div>
                              <ThemedSelect
                                size="sm"
                                value={personalTransport}
                                onChange={(v) => setPersonalTransport(v as 'http' | 'sse')}
                                options={[
                                  { value: 'http', label: 'Streamable HTTP' },
                                  { value: 'sse', label: 'SSE / HTTP' },
                                ]}
                              />
                            </div>
                          </div>
                          <label className="block text-[11px] text-[var(--cgpt-text-secondary)]">
                            {allowUserInternalMcpUrls || user.role === 'admin'
                              ? 'Endpoint URL (External HTTPS/HTTP or Internal HTTP) *'
                              : 'Endpoint URL (External HTTPS/HTTP) *'}
                            <input
                              required
                              type="url"
                              value={personalUrl}
                              onChange={(e) => setPersonalUrl(e.target.value)}
                              placeholder={
                                allowUserInternalMcpUrls || user.role === 'admin'
                                  ? 'https://mcp.example.com/mcp or http://playwright-mcp:8931/mcp'
                                  : 'https://mcp.example.com/mcp'
                              }
                              className={`${ADMIN_INPUT} mt-1 font-mono`}
                            />
                          </label>
                          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                            <label className="text-[11px] text-[var(--cgpt-text-secondary)]">
                              Description (optional)
                              <input
                                value={personalDesc}
                                onChange={(e) => setPersonalDesc(e.target.value)}
                                placeholder="Private workspace tools"
                                className={`${ADMIN_INPUT} mt-1`}
                              />
                            </label>
                            <label className="text-[11px] text-[var(--cgpt-text-secondary)]">
                              Bearer Token (optional)
                              <input
                                type="password"
                                autoComplete="new-password"
                                value={personalToken}
                                onChange={(e) => setPersonalToken(e.target.value)}
                                placeholder={personalEditingId ? 'Leave blank to keep existing' : 'Paste token'}
                                className={`${ADMIN_INPUT} mt-1 font-mono`}
                              />
                            </label>
                          </div>
                          <div className="flex justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => setPersonalFormOpen(false)}
                              className={ADMIN_BTN.secondary}
                            >
                              Cancel
                            </button>
                            <button type="submit" disabled={personalBusy} className={ADMIN_BTN.primary}>
                              {personalBusy ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <Save className="h-3.5 w-3.5" />
                              )}
                              Save Server
                            </button>
                          </div>
                        </form>
                      </SpringCollapse>

                      <SpringCollapse open={Boolean(oauthFlow)} itemKey={oauthFlow?.serverId ?? 'oauth'}>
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
                      </SpringCollapse>

                      <AnimatePresence mode="wait" initial={false}>
                        <motion.div
                          key={mcpSubtab === 'marketplace' && mcpMarketplaceEnabled ? 'marketplace' : 'installed'}
                          initial={{ opacity: 0, y: 6 }}
                          animate={{ opacity: 1, y: 0 }}
                          exit={{ opacity: 0, y: -4 }}
                          transition={{ type: 'spring', stiffness: 420, damping: 34 }}
                        >
                      {mcpSubtab === 'marketplace' && mcpMarketplaceEnabled ? (
                        <div className="space-y-3">
                          <div className="relative">
                            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--cgpt-text-muted)]" />
                            <input
                              value={marketplaceQuery}
                              onChange={(e) => setMarketplaceQuery(e.target.value)}
                              placeholder="Search MCP Marketplace..."
                              className={`${ADMIN_INPUT} pl-8`}
                            />
                          </div>
                          {mcpMarketplace.filter((m) => {
                            const q = marketplaceQuery.trim().toLowerCase();
                            if (!q) return true;
                            return (
                              m.name.toLowerCase().includes(q) ||
                              m.description.toLowerCase().includes(q)
                            );
                          }).length === 0 ? (
                            <div
                              className={`${ADMIN_CARD} py-10 text-center text-xs text-[var(--cgpt-text-muted)]`}
                            >
                              <Store className="mx-auto mb-2 h-6 w-6 opacity-50" />
                              No MCP servers available in the Marketplace yet.
                            </div>
                          ) : (
                            <div className="space-y-2.5">
                              {mcpMarketplace
                                .filter((m) => {
                                  const q = marketplaceQuery.trim().toLowerCase();
                                  if (!q) return true;
                                  return (
                                    m.name.toLowerCase().includes(q) ||
                                    m.description.toLowerCase().includes(q)
                                  );
                                })
                                .map((item) => (
                                  <div
                                    key={item.id}
                                    className={`${ADMIN_CARD} flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between`}
                                  >
                                    <div className="min-w-0 flex-1 space-y-1">
                                      <div className="flex flex-wrap items-center gap-1.5">
                                        {item.transport === 'stdio' ? (
                                          <Terminal className="h-3.5 w-3.5 shrink-0 text-[var(--cgpt-text-secondary)]" />
                                        ) : (
                                          <Globe className="h-3.5 w-3.5 shrink-0 text-[var(--cgpt-text-secondary)]" />
                                        )}
                                        <span className="text-xs font-semibold text-[var(--cgpt-text)]">
                                          {item.name}
                                        </span>
                                        <span className={ADMIN_BADGE.neutral}>
                                          {item.authMode === 'pre_authenticated'
                                            ? 'Pre-Auth'
                                            : item.authMode === 'user_credentials'
                                              ? 'Key Setup'
                                              : item.authMode === 'user_oauth'
                                                ? 'OAuth'
                                                : 'No Auth'}
                                        </span>
                                        {item.tools.length > 0 && (
                                          <span className={ADMIN_BADGE.neutral}>
                                            {item.tools.length} tool{item.tools.length === 1 ? '' : 's'}
                                          </span>
                                        )}
                                        {item.installed && (
                                          <span className={ADMIN_BADGE.success}>Installed</span>
                                        )}
                                      </div>
                                      {item.description && (
                                        <p className="text-[11px] text-[var(--cgpt-text-muted)]">
                                          {item.description}
                                        </p>
                                      )}
                                    </div>
                                    <div className="flex shrink-0 items-center gap-1.5">
                                      {item.installed ? (
                                        <button
                                          type="button"
                                          disabled={marketplaceBusyId === item.id}
                                          onClick={async () => {
                                            setMarketplaceBusyId(item.id);
                                            try {
                                              const res = await uninstallMarketplaceMcpServer(item.id);
                                              setMcpServers(res.servers);
                                              setMcpMarketplace(res.marketplace);
                                              await onMcpUpdated?.();
                                              notifySaved(`Removed ${item.name}`);
                                            } finally {
                                              setMarketplaceBusyId(null);
                                            }
                                          }}
                                          className={ADMIN_BTN.secondary}
                                        >
                                          Remove
                                        </button>
                                      ) : (
                                        <button
                                          type="button"
                                          disabled={marketplaceBusyId === item.id}
                                          onClick={async () => {
                                            setMarketplaceBusyId(item.id);
                                            try {
                                              const res = await installMarketplaceMcpServer(item.id);
                                              setMcpServers(res.servers);
                                              setMcpMarketplace(res.marketplace);
                                              setMcpSubtab('installed');
                                              notifySaved(`Installed ${item.name} from Marketplace`);
                                            } finally {
                                              setMarketplaceBusyId(null);
                                            }
                                          }}
                                          className={ADMIN_BTN.primary}
                                        >
                                          {marketplaceBusyId === item.id ? (
                                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                          ) : (
                                            <Plus className="h-3.5 w-3.5" />
                                          )}
                                          Get
                                        </button>
                                      )}
                                    </div>
                                  </div>
                                ))}
                            </div>
                          )}
                        </div>
                      ) : mcpServers.length === 0 ? (
                        <div
                          className={`${ADMIN_CARD} space-y-2 py-10 text-center text-xs text-[var(--cgpt-text-muted)]`}
                        >
                          <Plug className="mx-auto h-6 w-6 opacity-50" />
                          <div>
                            No MCP servers connected yet. Connect your own HTTP/SSE MCP server or browse the Marketplace.
                          </div>
                          {mcpMarketplaceEnabled && mcpMarketplace.length > 0 && (
                            <button
                              type="button"
                              onClick={() => setMcpSubtab('marketplace')}
                              className={ADMIN_BTN.secondary}
                            >
                              <Store className="h-3.5 w-3.5" />
                              Browse Marketplace ({mcpMarketplace.length})
                            </button>
                          )}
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
                                      <span className={srv.isPersonal ? ADMIN_BADGE.neutral : ADMIN_BADGE.info}>
                                        {srv.isPersonal ? 'Personal' : 'Marketplace'}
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
                                          ? srv.isPersonal
                                            ? 'Configured'
                                            : 'Pre-Authenticated'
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
                                    {srv.isPersonal && srv.url && (
                                      <div className="truncate font-mono text-[11px] text-[var(--cgpt-text-muted)]">
                                        {srv.url}
                                      </div>
                                    )}
                                    {srv.description && (
                                      <p className="text-[11px] text-[var(--cgpt-text-muted)]">
                                        {srv.description}
                                      </p>
                                    )}
                                  </div>

                                  <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                                    {srv.isPersonal && (
                                      <>
                                        <button
                                          type="button"
                                          disabled={testingPersonalId === srv.id}
                                          onClick={async () => {
                                            setTestingPersonalId(srv.id);
                                            setMcpError(null);
                                            try {
                                              const res = await testUserPersonalMcpServer(srv.id);
                                              setMcpServers(res.servers);
                                              if (res.ok) {
                                                notifySaved(
                                                  `${srv.name}: ${res.tools.length} tool(s) discovered`
                                                );
                                              } else if (res.error) {
                                                setMcpError(res.error);
                                              }
                                            } finally {
                                              setTestingPersonalId(null);
                                            }
                                          }}
                                          className={ADMIN_BTN.secondary}
                                          title="Test connection"
                                        >
                                          <RefreshCw
                                            className={`h-3.5 w-3.5 ${testingPersonalId === srv.id ? 'animate-spin' : ''}`}
                                          />
                                          Test
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => {
                                            setPersonalEditingId(srv.id);
                                            setPersonalName(srv.name);
                                            setPersonalDesc(srv.description);
                                            setPersonalTransport(
                                              srv.transport === 'sse' ? 'sse' : 'http'
                                            );
                                            setPersonalUrl(srv.url || '');
                                            setPersonalToken('');
                                            setPersonalFormOpen(true);
                                          }}
                                          className={ADMIN_BTN.secondary}
                                        >
                                          <Pencil className="h-3.5 w-3.5" />
                                          Edit
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() =>
                                            setConfirmAction({
                                              title: 'Delete personal MCP server?',
                                              description: `Remove "${srv.name}" from your account?`,
                                              label: 'Delete',
                                              run: async () => {
                                                const res = await deleteUserPersonalMcpServer(srv.id);
                                                setMcpServers(res.servers);
                                                await onMcpUpdated?.();
                                                notifySaved('MCP server deleted');
                                              },
                                            })
                                          }
                                          className={ADMIN_BTN.iconDanger}
                                          title="Delete personal MCP server"
                                        >
                                          <Trash2 className="h-3.5 w-3.5" />
                                        </button>
                                      </>
                                    )}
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
                                          await onMcpUpdated?.();
                                          notifySaved(`Disconnected ${srv.name}`);
                                        }}
                                        className={ADMIN_BTN.iconDanger}
                                        title="Disconnect credentials"
                                      >
                                        <Unplug className="h-3.5 w-3.5" />
                                      </button>
                                    )}
                                    {!srv.isPersonal && (
                                      <button
                                        type="button"
                                        onClick={async () => {
                                          const res = await uninstallMarketplaceMcpServer(srv.id);
                                          setMcpServers(res.servers);
                                          setMcpMarketplace(res.marketplace);
                                          notifySaved(`Removed ${srv.name}`);
                                        }}
                                        className={ADMIN_BTN.iconDanger}
                                        title="Remove from My Servers"
                                      >
                                        <Trash2 className="h-3.5 w-3.5" />
                                      </button>
                                    )}
                                  </div>
                                </div>

                                <AdminSwitch
                                  checked={isEnabledForUser}
                                  onChange={async (checked) => {
                                    const next = await toggleUserMcpServer(srv.id, checked);
                                    setMcpServers(next);
                                    await onMcpUpdated?.();
                                    notifySaved(
                                      `${srv.name} ${checked ? 'enabled' : 'disabled'} by default`
                                    );
                                  }}
                                  label="Enabled by default in chats"
                                  description="Override per chat directly from the composer MCP menu"
                                />

                                <SpringCollapse open={credSetupServerId === srv.id} itemKey={`cred-${srv.id}`}>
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
                                </SpringCollapse>
                              </div>
                            );
                          })}
                        </div>
                      )}
                        </motion.div>
                      </AnimatePresence>
                    </div>
                  )}

                  {tab === 'models' && (
                    <div className="space-y-4">
                      <div className={`${ADMIN_CARD} flex items-center justify-between gap-3`}>
                        <div className="min-w-0 flex-1">
                          <h3 className="text-xs font-semibold text-[var(--cgpt-text)]">
                            Models &amp; Agent Permissions
                          </h3>
                          <p className="mt-0.5 text-[11px] text-[var(--cgpt-text-muted)]">
                            Set visibility and approval policy per model.
                          </p>
                        </div>
                        {hiddenCount > 0 && (
                          <button
                            type="button"
                            onClick={handleShowAllModels}
                            className={`${ADMIN_BTN.secondary} whitespace-nowrap`}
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
                          const maxPerm = entry.maxPermissionPolicy ?? 'auto-all';
                          const permOptions: Array<{
                            value: PermissionPolicy | '';
                            label: string;
                            description?: string;
                          }> = [
                            {
                              value: '',
                              label: `Default (${entry.defaultPermissionPolicy ?? 'ask'})`,
                              description: 'Use admin/agent default',
                            },
                            ...(
                              [
                                { value: 'ask' as const, label: 'Ask' },
                                { value: 'auto-read' as const, label: 'Auto reads' },
                                { value: 'auto-all' as const, label: 'Auto all' },
                              ] as const
                            ).filter((o) => isPermissionPolicyAllowed(o.value, maxPerm)),
                          ];
                          return (
                            <div
                              key={entry.id}
                              className="flex flex-col gap-2 rounded-xl border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]/25 px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-3"
                            >
                              <div className="flex min-w-0 items-center gap-2.5">
                                <ModelIcon
                                  iconKey={entry.iconKey}
                                  className={`h-4 w-4 shrink-0 ${isHidden ? 'opacity-40' : ''}`}
                                />
                                <div className="min-w-0">
                                  <div className="flex flex-wrap items-center gap-1.5">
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
                                    {maxPerm !== 'auto-all' && (
                                      <span className={ADMIN_BADGE.warning}>max: {maxPerm}</span>
                                    )}
                                  </div>
                                </div>
                              </div>

                              <div className="flex shrink-0 items-center justify-end gap-2">
                                <div className="w-40 max-w-full">
                                  <ThemedSelect<PermissionPolicy | ''>
                                    size="sm"
                                    ariaLabel={`Default permission policy for ${entry.displayName}`}
                                    disabled={visibilityBusyId === entry.id}
                                    value={entry.userPermissionPolicy ?? ''}
                                    onChange={(val) =>
                                      void handleChangeEntryPermission(
                                        entry,
                                        val as PermissionPolicy | ''
                                      )
                                    }
                                    options={permOptions}
                                  />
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
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {tab === 'shares' && (
                    <div className="space-y-4">
                      <div className={`${ADMIN_CARD} flex items-center justify-between gap-3`}>
                        <div className="min-w-0 flex-1">
                          <h3 className="text-xs font-semibold text-[var(--cgpt-text)]">
                            Shared Links
                          </h3>
                          <p className="mt-0.5 text-[11px] text-[var(--cgpt-text-muted)]">
                            All share links you have created. Removing a link immediately stops it
                            from working.
                          </p>
                        </div>
                        <span className={`${ADMIN_BADGE.neutral} shrink-0 whitespace-nowrap`}>
                          {sharedLinks.length} active
                        </span>
                      </div>

                      {sharedLinks.length === 0 ? (
                        <div className="rounded-xl border border-dashed border-[var(--cgpt-border)] px-4 py-10 text-center text-xs text-[var(--cgpt-text-muted)]">
                          You have no shared chat links yet.
                        </div>
                      ) : (
                        <div className="space-y-2.5">
                          {sharedLinks.map((conv) => {
                            const url = `${window.location.origin}/share/${conv.shareToken}`;
                            const expired = Boolean(
                              conv.shareExpiresAt && conv.shareExpiresAt <= Date.now()
                            );
                            const copied = copiedShareId === conv.id;
                            return (
                              <div key={conv.id} className={`${ADMIN_CARD} space-y-2.5`}>
                                <div className="flex flex-wrap items-start justify-between gap-2">
                                  <div className="min-w-0">
                                    <div className="truncate text-xs font-semibold text-[var(--cgpt-text)]">
                                      {conv.title}
                                    </div>
                                    <div className="mt-1 flex flex-wrap items-center gap-1">
                                      <span className={ADMIN_BADGE.neutral}>
                                        {conv.shareMode === 'public' ? (
                                          <>
                                            <Globe className="h-3 w-3" />
                                            Anyone with link
                                          </>
                                        ) : (
                                          <>
                                            <Lock className="h-3 w-3" />
                                            Registered users
                                          </>
                                        )}
                                      </span>
                                      {conv.shareOneTime && (
                                        <span className={ADMIN_BADGE.warning}>
                                          <Clock className="h-3 w-3" />
                                          One-time
                                        </span>
                                      )}
                                      {expired ? (
                                        <span className={ADMIN_BADGE.danger}>Expired</span>
                                      ) : conv.shareExpiresAt ? (
                                        <span className={ADMIN_BADGE.info}>
                                          <Clock className="h-3 w-3" />
                                          Expires {new Date(conv.shareExpiresAt).toLocaleString()}
                                        </span>
                                      ) : (
                                        <span className={ADMIN_BADGE.neutral}>Never expires</span>
                                      )}
                                    </div>
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setConfirmAction({
                                        title: 'Remove shared link?',
                                        description: `The share link for "${
                                          conv.title
                                        }" will stop working immediately${
                                          conv.shareOneTime ? ' and will be deleted.' : '.'
                                        }`,
                                        label: 'Remove Link',
                                        run: async () => {
                                          const updated = await updateConversationShare(conv.id, 'off');
                                          setSharedLinks((prev) =>
                                            prev.filter((item) => item.id !== conv.id)
                                          );
                                          onConversationShareChanged?.(updated);
                                          notifySaved('Shared link removed');
                                        },
                                      })
                                    }
                                    className={ADMIN_BTN.danger}
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                    Remove
                                  </button>
                                </div>

                                <div className="flex items-center gap-2">
                                  <input
                                    readOnly
                                    value={url}
                                    onFocus={(e) => e.currentTarget.select()}
                                    aria-label={`Share URL for ${conv.title}`}
                                    className={`${ADMIN_INPUT} min-w-0 flex-1 font-mono`}
                                  />
                                  <button
                                    type="button"
                                    onClick={async () => {
                                      const ok = await copyToClipboard(url);
                                      if (!ok) return;
                                      setCopiedShareId(conv.id);
                                      window.setTimeout(
                                        () =>
                                          setCopiedShareId((cur) =>
                                            cur === conv.id ? null : cur
                                          ),
                                        1600
                                      );
                                    }}
                                    className={ADMIN_BTN.secondary}
                                    title="Copy share link"
                                  >
                                    {copied ? (
                                      <>
                                        <Check className="h-3.5 w-3.5" />
                                        Copied
                                      </>
                                    ) : (
                                      <>
                                        <Copy className="h-3.5 w-3.5" />
                                        Copy
                                      </>
                                    )}
                                  </button>
                                  <a
                                    href={url}
                                    target="_blank"
                                    rel="noreferrer"
                                    className={ADMIN_BTN.icon}
                                    title="Open share link"
                                    aria-label={`Open share link for ${conv.title}`}
                                  >
                                    <ExternalLink className="h-3.5 w-3.5" />
                                  </a>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </motion.div>
              </AnimatePresence>
            </SmoothSettingsBody>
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
